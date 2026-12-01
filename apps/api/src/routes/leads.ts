import { Router } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../lib/supabase.js';
import { emailClient } from '../lib/resend.js';
import { config } from '../config.js';
import { asuntoBienvenida, htmlBienvenida } from '../emails/bienvenida.js';
import { sendLeadIntake } from '../sf/leads.js';
import { maybeDispararSaleIntake } from '../sf/saleIntakeTrigger.js';
import { registrarSfSync } from '../sf/syncLog.js';

export const leadsRouter = Router();

// Shape del payload esperado desde la landing: SOLO los campos mínimos para
// obtener el sfLeadId desde SF /leads (nombre + apellido + DNI) + email para
// mandar el magic link. El resto de datos (teléfono, fecha de nacimiento,
// domicilio, CP) se completa después en el portal, para el /enrich.
const PayloadLead = z.object({
  tipo: z.enum(['plan', 'producto']),
  itemId: z.string().min(1),
  itemNombre: z.string().min(1),
  nombre: z.string().min(2),
  apellido: z.string().min(2),
  email: z.string().email(),
  // Teléfono: 8-15 dígitos. Lo pedimos ya en el alta de la landing para
  // propagarlo como user_metadata.telefono y tenerlo listo en el perfil
  // sin pedírselo de nuevo. Opcional para no romper clientes viejos que
  // no mandaban el campo — hasta que el frontend migre a v2 del payload.
  telefono: z.string().regex(/^\+?\d{8,15}$/).optional(),
  dni: z.string().regex(/^\d{7,8}$/),
  // true = no hacer POST a Salesforce /leads. Lo usa el /onboarding (vendedores
  // en calle) para que el ensayo no inyecte leads crudos en la cuenta SF
  // mientras la integracion esta en pruebas. Default false: canal landing
  // sigue mandando a SF como siempre.
  skipSf: z.boolean().optional(),
  // Trazabilidad: canal de origen del lead ('landing' | 'onboarding' | …) y
  // vendedor que atribuyó la venta (si vino con ?ref= en /onboarding). Ambos
  // opcionales — se persisten como-son en v3.leads para la ficha admin.
  canal: z.string().min(1).optional(),
  // Acepta UUID de v3.vendedores o código corto (6 chars A-Z0-9). Si viene
  // código corto, se resuelve al UUID antes del insert.
  vendedorId: z.string().regex(/^[0-9a-f-]{36}$|^[A-Z0-9]{6}$/i).optional(),
  // Marketing attribution. Se capturan del URL de la landing (utm_*) y del
  // referrer del browser. Son `.optional()` para no romper callers que no los
  // mandan (ej. /onboarding manual). Cada campo es libre porque los valores
  // vienen del ad platform — no hay enum chico que valide.
  utmSource: z.string().max(200).optional(),
  utmMedium: z.string().max(200).optional(),
  utmCampaign: z.string().max(200).optional(),
  utmTerm: z.string().max(200).optional(),
  utmContent: z.string().max(200).optional(),
  fbclid: z.string().max(500).optional(),
  gclid: z.string().max(500).optional(),
  referer: z.string().max(500).optional(),
  landingUrl: z.string().max(500).optional(),
});

type PayloadLead = z.infer<typeof PayloadLead>;

leadsRouter.post('/leads', async (req, res) => {
  const parsed = PayloadLead.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: 'payload_invalido',
      detalles: parsed.error.flatten().fieldErrors,
    });
  }
  const datos = parsed.data;

  // Si el `vendedorId` no es UUID, es un código corto: lo resolvemos antes
  // de insertar. Si no matchea ningún vendedor registrado, lo tratamos como
  // ausente (el admin lo verá en la ficha como "Sin atribución").
  let vendedorIdResuelto: string | undefined;
  if (datos.vendedorId) {
    if (/^[0-9a-f-]{36}$/i.test(datos.vendedorId)) {
      vendedorIdResuelto = datos.vendedorId;
    } else {
      const { data: vendedorRow } = await supabaseAdmin
        .schema('v3')
        .from('vendedores')
        .select('id')
        .eq('codigo_corto', datos.vendedorId.toUpperCase())
        .maybeSingle();
      vendedorIdResuelto = vendedorRow?.id;
    }
  }

  // 0. UPSERT por (email, dni): si ya existe un titular con ese par, no
  //    duplicamos — actualizamos los campos editables y reusamos el leadId.
  //    Evita que un reintento del vendedor tras un fallo intermedio (Resend
  //    503, MP 502, red lenta) termine creando 2 leads para el mismo cliente.
  //    Reglas:
  //      · `mp_status === 'authorized'` → el cliente ya pagó. Error específico
  //        para que el front muestre "este cliente ya tiene cobertura".
  //      · `mp_preapproval_id` seteado y `mp_status !== 'authorized'` → hay
  //        una preapproval zombie pendiente. La cancelamos en MP antes de
  //        seguir, así el POST /subscriptions siguiente puede crear una nueva
  //        sin chocar con la vieja. (resuelve también el riesgo preapproval
  //        zombie documentado en docs/riesgos-aceptados.md).
  const emailLower = datos.email.toLowerCase();
  const { data: existente } = await supabaseAdmin
    .schema('v3')
    .from('leads')
    .select('id, sf_lead_id, mp_preapproval_id, mp_status')
    .eq('email', emailLower)
    .eq('dni', datos.dni)
    .eq('es_beneficiario', false)
    .maybeSingle();

  if (existente) {
    if (existente.mp_status === 'authorized') {
      return res.status(409).json({
        ok: false,
        error: 'cliente_ya_contratado',
        leadId: existente.id,
      });
    }

    // Cancelar preapproval zombie si existe.
    if (existente.mp_preapproval_id && config.mp.accessToken) {
      try {
        const r = await fetch(`https://api.mercadopago.com/preapproval/${existente.mp_preapproval_id}`, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${config.mp.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ status: 'cancelled' }),
        });
        if (!r.ok) {
          // Preapproval ya cancelada / terminal: no bloquea.
          console.warn('[POST /leads] no se pudo cancelar preapproval zombie', existente.mp_preapproval_id, r.status);
        }
      } catch (err) {
        console.warn('[POST /leads] excepción cancelando preapproval zombie', err);
      }
    }

    // UPDATE de los campos que pueden haber cambiado + reseteo mp_* para que
    // el POST /subscriptions siguiente arranque limpio.
    const { error: errorUpdate } = await supabaseAdmin
      .schema('v3')
      .from('leads')
      .update({
        nombre: datos.nombre,
        apellido: datos.apellido,
        ...(datos.telefono ? { telefono: datos.telefono } : {}),
        item_tipo: datos.tipo,
        item_id: datos.itemId,
        item_nombre: datos.itemNombre,
        ...(datos.canal ? { canal: datos.canal } : {}),
        ...(vendedorIdResuelto ? { vendedor_id: vendedorIdResuelto } : {}),
        mp_preapproval_id: null,
        mp_status: null,
      })
      .eq('id', existente.id);

    if (errorUpdate) {
      console.error('[POST /leads] db update error (reuso)', errorUpdate);
      return res.status(500).json({ ok: false, error: 'db_update_error' });
    }

    // Regenerar magic link (el anterior pudo haber expirado) + re-enviar email.
    const { data: linkDataReuso, error: errorLinkReuso } = await supabaseAdmin.auth.admin.generateLink({
      type: 'magiclink',
      email: emailLower,
      options: {
        data: {
          nombre: datos.nombre,
          apellido: datos.apellido,
          dni: datos.dni,
          ...(datos.telefono ? { telefono: datos.telefono } : {}),
        },
        redirectTo:
          `${config.portalUrl}/auth/callback` +
          `?leadId=${existente.id}` +
          `&planTipo=${encodeURIComponent(datos.tipo)}` +
          `&planId=${encodeURIComponent(datos.itemId)}`,
      },
    });

    const magicLinkReuso = linkDataReuso?.properties?.action_link ?? '';
    if (errorLinkReuso || !magicLinkReuso) {
      console.warn('[POST /leads] magic link falló en reuso', errorLinkReuso);
    } else {
      try {
        await emailClient.enviar({
          to: emailLower,
          subject: asuntoBienvenida(datos.itemNombre),
          html: htmlBienvenida({
            nombre: datos.nombre,
            magicLink: magicLinkReuso,
            logoUrl: config.emailLogoUrl,
            nombrePlan: datos.itemNombre,
          }),
        });
        await supabaseAdmin
          .schema('v3')
          .from('leads')
          .update({ magic_link_sent_at: new Date().toISOString() })
          .eq('id', existente.id);
      } catch (err) {
        console.warn('[POST /leads] email send falló en reuso (no bloquea)', err);
      }
    }

    return res.status(200).json({
      ok: true,
      leadId: existente.id,
      sfLeadId: existente.sf_lead_id,
      sfMock: false,
      reused: true,
    });
  }

  // 1. Insertamos el lead en v3.leads. Usamos service_role → se salta RLS.
  //    El select('id') recupera el ID autogenerado para después asociarlo al
  //    magic link.
  const { data: leadInsertado, error: errorInsert } = await supabaseAdmin
    .schema('v3')
    .from('leads')
    .insert({
      item_tipo: datos.tipo,
      item_id: datos.itemId,
      item_nombre: datos.itemNombre,
      nombre: datos.nombre,
      apellido: datos.apellido,
      email: datos.email.toLowerCase(),
      dni: datos.dni,
      ...(datos.telefono ? { telefono: datos.telefono } : {}),
      // Persistimos el flag en la fila para que cualquier disparo posterior
      // de SF (sale_intake desde el webhook de pago, additional-sale desde
      // /familiares, etc.) también lo respete sin tener que pasarlo cada vez.
      skip_sf: datos.skipSf ?? false,
      // Trazabilidad opcional.
      ...(datos.canal ? { canal: datos.canal } : {}),
      ...(vendedorIdResuelto ? { vendedor_id: vendedorIdResuelto } : {}),
      // Marketing attribution. Guardo cada campo solo si vino, para que la
      // columna siga en NULL en casos sin data (evitamos la ambigüedad entre
      // "no se capturó" y "string vacío").
      ...(datos.utmSource ? { utm_source: datos.utmSource } : {}),
      ...(datos.utmMedium ? { utm_medium: datos.utmMedium } : {}),
      ...(datos.utmCampaign ? { utm_campaign: datos.utmCampaign } : {}),
      ...(datos.utmTerm ? { utm_term: datos.utmTerm } : {}),
      ...(datos.utmContent ? { utm_content: datos.utmContent } : {}),
      ...(datos.fbclid ? { fbclid: datos.fbclid } : {}),
      ...(datos.gclid ? { gclid: datos.gclid } : {}),
      ...(datos.referer ? { referer: datos.referer } : {}),
      ...(datos.landingUrl ? { landing_url: datos.landingUrl } : {}),
    })
    .select('id')
    .single();

  if (errorInsert || !leadInsertado) {
    console.error('[POST /leads] db insert error', errorInsert);
    return res.status(500).json({ ok: false, error: 'db_insert_error' });
  }

  // 2. Envío a Salesforce. Si viene skipSf=true (caller /onboarding) o si
  //    SF_ENABLED=false, salteamos el POST y devolvemos un sfLeadId null
  //    con mock=true. Si no, hace el POST real y propaga el id devuelto.
  const sfResult = datos.skipSf
    ? { ok: true as const, mock: true, sfLeadId: null, status: 0, response: null, error: null, payload: { messageId: 'skipped' } }
    : await sendLeadIntake({
        id: leadInsertado.id,
        firstName: datos.nombre,
        lastName: datos.apellido,
        email: datos.email.toLowerCase(),
        documentNumber: datos.dni,
      });

  if (sfResult.sfLeadId) {
    const { error: errorUpdateSf } = await supabaseAdmin
      .schema('v3')
      .from('leads')
      .update({
        sf_lead_id: sfResult.sfLeadId,
        sf_sent_at: new Date().toISOString(),
      })
      .eq('id', leadInsertado.id);
    if (errorUpdateSf) {
      // No hace fallar el request: el lead ya está en DB, el sfLeadId
      // puede resincronizarse después. Lo registramos para auditoría.
      console.error('[POST /leads] no se pudo actualizar sf_lead_id', errorUpdateSf);
    }
  } else if (!sfResult.ok) {
    console.warn('[POST /leads] SF devolvió error, el lead queda sin sfLeadId:', sfResult.error);
  }

  // Auditoría completa en v3.sf_sync: payload + ack + status. Lead-Intake vive
  // en el v1/ de los contratos SF, por eso sigue cayendo en la tabla legacy
  // `sf_sync` en vez de una dedicada como las de v2 (sale/additional/order).
  // Fire-and-forget: si falla el log no hace rebotar el alta.
  // No logueamos en sf_sync si skipSf=true (vendedor onboarding) para no
  // ensuciar la tabla con rows 'skipped' que nunca van a reintentar.
  if (!datos.skipSf) {
    await registrarSfSync({
      leadId: leadInsertado.id,
      operation: 'lead_intake',
      endpoint: '/leads',
      messageId: sfResult.payload.messageId,
      payload: sfResult.payload,
      httpStatus: sfResult.status,
      status: sfResult.ok ? 'success' : 'failed',
      response: sfResult.response,
      errorCode: sfResult.error ?? null,
      sfLeadId: sfResult.sfLeadId,
    });
  }

  // 3. Generamos el magic link vía Supabase Auth. `type: 'magiclink'` crea el
  //    usuario si no existía (shouldCreateUser default true en magiclink).
  //    El `redirectTo` es a dónde cae el usuario tras clickear el link.
  //    `data` → raw_user_meta_data del usuario Supabase: así nombre/apellido/
  //    dni viajan en `data.session.user.user_metadata` y el portal puede
  //    hidratar `sesion.usuario` sin tener que ir a v3.leads (lo que fallaba
  //    para usuarios declientados cuya fila fue borrada).
  const { data: linkData, error: errorLink } = await supabaseAdmin.auth.admin.generateLink({
    type: 'magiclink',
    email: datos.email.toLowerCase(),
    options: {
      data: {
        nombre: datos.nombre,
        apellido: datos.apellido,
        dni: datos.dni,
        ...(datos.telefono ? { telefono: datos.telefono } : {}),
      },
      // En staging/prod el portal vive como subpath `/app` del dominio único
      // nexo-front (landing + portal sirviéndose juntos). En dev local, el
      // portal corre en su propio Vite en 5174: PORTAL_URL puede incluir
      // `/app` o no según el entorno, por eso no lo hardcodeamos acá.
      //
      // `planTipo` + `planId` viajan para que el portal arme el `intent` con
      // el slug real del plan (ej. "nexo-1") y no con el leadId: así
      // `/inicio` puede renderizar el plan elegido con sus coberturas y el
      // CTA "Terminar de pagar" sin tener que consultar al backend.
      redirectTo:
        `${config.portalUrl}/auth/callback` +
        `?leadId=${leadInsertado.id}` +
        `&planTipo=${encodeURIComponent(datos.tipo)}` +
        `&planId=${encodeURIComponent(datos.itemId)}`,
    },
  });

  if (errorLink || !linkData.properties?.action_link) {
    console.error('[POST /leads] magic link error', errorLink);
    // El lead quedó persistido: respondemos ok parcial para que el front no
    // vuelva a crear el lead y el usuario pueda reintentar el email después.
    return res.status(502).json({
      ok: false,
      error: 'magic_link_error',
      leadId: leadInsertado.id,
    });
  }

  const magicLink = linkData.properties.action_link;

  // Upsert explicito del user_metadata: `generateLink({ data })` solo lo
  // setea cuando crea un user nuevo. Para users existentes (re-altas, re-
  // logins) el `data` se ignora. updateUserById merge-ea sobre lo que ya
  // esta y asi el portal siempre lee nombre/apellido/dni/telefono frescos
  // desde user_metadata post-login, sin consultar v3.leads.
  const userId = linkData.user?.id;
  if (userId) {
    const { error: errorMeta } = await supabaseAdmin.auth.admin.updateUserById(userId, {
      user_metadata: {
        nombre: datos.nombre,
        apellido: datos.apellido,
        dni: datos.dni,
        ...(datos.telefono ? { telefono: datos.telefono } : {}),
      },
    });
    if (errorMeta) {
      console.warn('[POST /leads] no se pudo upsertar user_metadata', errorMeta);
    }
  }

  // 4. Mandamos el email con la plantilla propia (no el default de Supabase)
  //    para controlar branding + contenido.
  try {
    await emailClient.enviar({
      to: datos.email,
      subject: asuntoBienvenida(datos.itemNombre),
      html: htmlBienvenida({
        nombre: datos.nombre,
        magicLink,
        logoUrl: config.emailLogoUrl,
        nombrePlan: datos.itemNombre,
      }),
    });

    await supabaseAdmin
      .schema('v3')
      .from('leads')
      .update({ magic_link_sent_at: new Date().toISOString() })
      .eq('id', leadInsertado.id);
  } catch (err) {
    console.error('[POST /leads] email send error', err);
    return res.status(502).json({
      ok: false,
      error: 'email_send_error',
      leadId: leadInsertado.id,
    });
  }

  return res.status(201).json({
    ok: true,
    leadId: leadInsertado.id,
    sfLeadId: sfResult.sfLeadId,
    sfMock: sfResult.mock,
  });
});

/**
 * Perfil + beneficiarios del lead. Lo postea el portal desde el wizard de
 * `/perfil/completar` para que el backend pueda (a) mostrar datos consolidados
 * y (b) chequear `esPerfilCompleto` al recibir el webhook de MP y así disparar
 * automáticamente `sale_intake` cuando el pago se autorice.
 *
 * Valida con schemas laxos a propósito: el contrato final con SF se valida más
 * tarde; acá solo garantizamos tipos y campos mínimos para no quemar la fila.
 */
const PerfilDomicilio = z.object({
  calle: z.string().min(1),
  numero: z.string().min(1),
  piso: z.string().optional(),
  departamento: z.string().optional(),
  torre: z.string().optional(),
  localidad: z.string().min(1),
  provincia: z.string().min(1),
  cp: z.string().min(1),
  pais: z.string().min(1),
});

const PerfilPayload = z.object({
  tipoDocumento: z.enum(['DNI', 'Pasaporte']),
  numeroDocumento: z.string().min(5),
  sexo: z.enum(['F', 'M', 'X']),
  fechaNacimiento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  domicilio: PerfilDomicilio,
  // tieneObraSocial / obraSocial / tipoContratacion quedaron fuera del payload:
  // SF no consume ninguno (ni Lead-Intake ni Sale-Intake del folder
  // nexo-integracion-salesforce). El wizard del portal dejó de preguntarlos y
  // acá los aceptamos opcionales por compat con callers viejos: cualquier valor
  // que llegue se ignora.
  tieneObraSocial: z.boolean().optional(),
  obraSocial: z.string().optional(),
  tipoContratacion: z.enum(['beneficiario', 'tomador', 'tomador-beneficiario']).optional(),
});

const BeneficiarioPayload = z.object({
  nombre: z.string().min(1),
  apellido: z.string().min(1),
  tipoDocumento: z.enum(['DNI', 'Pasaporte']),
  numeroDocumento: z.string().min(5),
  sexo: z.enum(['F', 'M', 'X']),
  fechaNacimiento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  relacion: z.enum(['conyuge', 'hijo', 'padre', 'madre', 'otro']),
});

const PayloadPerfilCompleto = z.object({
  perfil: PerfilPayload,
  beneficiarios: z.array(BeneficiarioPayload).default([]),
  familiaresCount: z.number().int().min(0).max(10),
});

leadsRouter.post('/leads/:id/perfil', async (req, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ ok: false, error: 'id_invalido' });
  }

  const parsed = PayloadPerfilCompleto.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: 'payload_invalido',
      detalles: parsed.error.flatten().fieldErrors,
    });
  }
  const datos = parsed.data;

  // Además del JSON `perfil`, sincronizamos las columnas top-level `dni` y
  // `fecha_nacimiento`: el admin las usa para distinguir "pagó" vs
  // "pagó + con cobertura" (ver `esAfiliado` en portal/lib/api.ts).
  const { data: leadRow, error } = await supabaseAdmin
    .schema('v3')
    .from('leads')
    .update({
      perfil: datos.perfil,
      beneficiarios: datos.beneficiarios,
      familiares_count: datos.familiaresCount,
      dni: datos.perfil.numeroDocumento,
      fecha_nacimiento: datos.perfil.fechaNacimiento,
      perfil_updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select('id, nombre, apellido, email, dni, telefono, sf_lead_id')
    .single();

  if (error || !leadRow) {
    console.error('[POST /leads/:id/perfil] db update error', error);
    return res.status(500).json({ ok: false, error: 'db_update_error' });
  }

  // Enriquecimiento final del lead en SF con el perfil completo (fecha de
  // nacimiento + domicilio). SF Lead-Intake es upsert via sfLeadId, así que
  // esta llamada actualiza el prospecto que creamos en el alta. Si falla no
  // bloquea: sale_intake trae estos mismos datos y crea Account igual.
  const enrichResult = await sendLeadIntake({
    id: leadRow.id,
    firstName: leadRow.nombre,
    lastName: leadRow.apellido,
    email: leadRow.email,
    documentNumber: leadRow.dni,
    mobilePhone: leadRow.telefono ?? undefined,
    birthdate: datos.perfil.fechaNacimiento,
    address: {
      street: `${datos.perfil.domicilio.calle} ${datos.perfil.domicilio.numero}`.trim(),
      city: datos.perfil.domicilio.localidad,
      postalCode: datos.perfil.domicilio.cp,
    },
    sfLeadId: leadRow.sf_lead_id,
  });
  await registrarSfSync({
    leadId: leadRow.id,
    operation: 'lead_intake',
    endpoint: '/leads',
    messageId: enrichResult.payload.messageId,
    payload: enrichResult.payload,
    httpStatus: enrichResult.status,
    status: enrichResult.ok ? 'success' : 'failed',
    response: enrichResult.response,
    errorCode: enrichResult.error ?? null,
    sfLeadId: enrichResult.sfLeadId ?? leadRow.sf_lead_id,
  });

  // Si el pago ya estaba autorizado (el usuario pagó primero y después
  // completó el perfil), este es el momento de disparar sale_intake.
  // La función revisa mp_status + sale_sent_at para no re-disparar.
  await maybeDispararSaleIntake(id);

  return res.status(200).json({ ok: true });
});

/**
 * Enriquecimiento incremental del perfil — se dispara al avanzar cada paso
 * del wizard de /perfil/completar. A diferencia del endpoint full de arriba,
 * acepta un subconjunto de los campos y:
 *
 *   - Hace merge en `v3.leads.perfil` (jsonb_merge via lectura previa).
 *   - Dispara `sendLeadIntake` a SF con todo lo que haya acumulado en el
 *     perfil hasta ahora, re-usando el `sf_lead_id` existente. SF trata la
 *     llamada como UPSERT (ver aprendizajes §1): escribe los campos nuevos
 *     y mantiene los viejos.
 *   - Loggea el ack en `v3.sf_sync` (operation=lead_intake).
 *   - NO dispara sale_intake. La sale solo arranca cuando el perfil está
 *     completo Y el pago autorizado — ambos checks los hace el endpoint
 *     full `/perfil` + el webhook de MP.
 *
 * Diseñado para fire-and-forget desde el wizard: un 500 acá no bloquea al
 * usuario, el POST final de `/perfil` tiene la última palabra y vuelve a
 * empujar todo.
 */
const PerfilDomicilioParcial = PerfilDomicilio.partial();
const PerfilParcialPayload = PerfilPayload.partial().extend({
  domicilio: PerfilDomicilioParcial.optional(),
});

leadsRouter.post('/leads/:id/perfil-paso', async (req, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ ok: false, error: 'id_invalido' });
  }

  const parsed = PerfilParcialPayload.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: 'payload_invalido',
      detalles: parsed.error.flatten().fieldErrors,
    });
  }
  const parcial = parsed.data;

  // Leemos la fila para armar el merge del perfil y conocer el sfLeadId.
  const { data: leadRow, error: errorLee } = await supabaseAdmin
    .schema('v3')
    .from('leads')
    .select('id, nombre, apellido, email, dni, telefono, sf_lead_id, perfil')
    .eq('id', id)
    .maybeSingle();

  if (errorLee || !leadRow) {
    return res.status(404).json({ ok: false, error: 'lead_no_encontrado' });
  }

  // Merge superficial del perfil con lo que haya acumulado. `domicilio` se
  // mergea aparte porque es un objeto anidado y el spread a un nivel lo
  // pisaría entero si viniera parcial.
  const perfilActual = (leadRow.perfil as Record<string, unknown> | null) ?? {};
  const domicilioActual = (perfilActual.domicilio as Record<string, unknown> | undefined) ?? {};
  const perfilMergeado = {
    ...perfilActual,
    ...parcial,
    ...(parcial.domicilio ? { domicilio: { ...domicilioActual, ...parcial.domicilio } } : {}),
  };

  // Sincronizamos columnas top-level `dni` y `fecha_nacimiento` cuando el
  // paso las trae, para que el admin vea "con cobertura" apenas se hayan
  // cargado (misma razón que en el POST /perfil completo).
  const syncColumnas: Record<string, string> = {};
  if (typeof perfilMergeado.numeroDocumento === 'string' && perfilMergeado.numeroDocumento) {
    syncColumnas.dni = perfilMergeado.numeroDocumento;
  }
  if (typeof perfilMergeado.fechaNacimiento === 'string' && perfilMergeado.fechaNacimiento) {
    syncColumnas.fecha_nacimiento = perfilMergeado.fechaNacimiento;
  }

  const { error: errorUpdate } = await supabaseAdmin
    .schema('v3')
    .from('leads')
    .update({ perfil: perfilMergeado, perfil_updated_at: new Date().toISOString(), ...syncColumnas })
    .eq('id', id);

  if (errorUpdate) {
    console.error('[POST /leads/:id/perfil-paso] db update error', errorUpdate);
    return res.status(500).json({ ok: false, error: 'db_update_error' });
  }

  // Armamos lo que sepamos para SF. Si todavía no hay fecha o domicilio
  // completos, los omitimos — SF igual acepta payloads parciales.
  const dom = perfilMergeado.domicilio as Record<string, string> | undefined;
  const domicilioCompleto =
    dom?.calle && dom.numero && dom.localidad && dom.cp
      ? {
          street: `${dom.calle} ${dom.numero}`.trim(),
          city: dom.localidad,
          postalCode: dom.cp,
        }
      : undefined;
  const fechaNac = typeof perfilMergeado.fechaNacimiento === 'string'
    ? perfilMergeado.fechaNacimiento
    : undefined;

  const result = await sendLeadIntake({
    id: leadRow.id,
    firstName: leadRow.nombre,
    lastName: leadRow.apellido,
    email: leadRow.email,
    documentNumber: leadRow.dni,
    mobilePhone: leadRow.telefono ?? undefined,
    birthdate: fechaNac,
    address: domicilioCompleto,
    sfLeadId: leadRow.sf_lead_id,
  });
  await registrarSfSync({
    leadId: leadRow.id,
    operation: 'lead_intake',
    endpoint: '/leads',
    messageId: result.payload.messageId,
    payload: result.payload,
    httpStatus: result.status,
    status: result.ok ? 'success' : 'failed',
    response: result.response,
    errorCode: result.error ?? null,
    sfLeadId: result.sfLeadId ?? leadRow.sf_lead_id,
  });

  return res.status(200).json({ ok: true, sfOk: result.ok });
});

/**
 * Alta de beneficiarios (adherentes) asociados a un titular. Cada uno queda
 * como su propia fila en `v3.leads` con `es_beneficiario=true` y
 * `titular_lead_id` apuntando al titular. Si la tanda vino con un
 * `mp_preapproval_id` (la sub nueva que paga ese grupo), lo persistimos en
 * cada fila así después podemos correlacionar beneficiarios ↔ pago desde la
 * tabla `v3.pagos` por `mp_preapproval_id`.
 */
const BeneficiarioPayloadDb = z.object({
  nombre: z.string().min(1),
  apellido: z.string().min(1),
  tipoDocumento: z.enum(['DNI', 'Pasaporte']),
  numeroDocumento: z.string().min(5),
  sexo: z.enum(['F', 'M', 'X']),
  fechaNacimiento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  relacion: z.enum(['conyuge', 'hijo', 'padre', 'madre', 'otro']),
});

const PayloadBeneficiarios = z.object({
  beneficiarios: z.array(BeneficiarioPayloadDb).min(1).max(10),
  /** Opcional: id de la preapproval MP que paga esta tanda. Si llega, se
   *  guarda en `mp_preapproval_id` de cada fila para correlación futura. */
  mpPreapprovalId: z.string().optional(),
});

leadsRouter.post('/leads/:id/beneficiarios', async (req, res) => {
  const titularId = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(titularId)) {
    return res.status(400).json({ ok: false, error: 'id_invalido' });
  }

  const parsed = PayloadBeneficiarios.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: 'payload_invalido',
      detalles: parsed.error.flatten().fieldErrors,
    });
  }
  const { beneficiarios, mpPreapprovalId } = parsed.data;

  // Hidratamos del titular los campos que un beneficiario "hereda": plan,
  // email (los adherentes no loguean con su propio email, así que el único
  // sensato es el del titular para no romper constraints no-null).
  const { data: titular, error: errorTitular } = await supabaseAdmin
    .schema('v3')
    .from('leads')
    .select('item_tipo, item_id, item_nombre, email')
    .eq('id', titularId)
    .maybeSingle();

  if (errorTitular || !titular) {
    console.error('[POST /leads/:id/beneficiarios] titular no encontrado', titularId, errorTitular);
    return res.status(404).json({ ok: false, error: 'titular_no_encontrado' });
  }

  const filas = beneficiarios.map((b) => ({
    item_tipo: titular.item_tipo,
    item_id: titular.item_id,
    item_nombre: titular.item_nombre,
    nombre: b.nombre.trim(),
    apellido: b.apellido.trim(),
    email: titular.email,
    dni: b.numeroDocumento.trim(),
    es_beneficiario: true,
    titular_lead_id: titularId,
    // Datos específicos del adherente que no tienen columna propia viajan
    // dentro del `perfil` jsonb — mismo patrón que los titulares.
    perfil: {
      tipoDocumento: b.tipoDocumento,
      numeroDocumento: b.numeroDocumento.trim(),
      sexo: b.sexo,
      fechaNacimiento: b.fechaNacimiento,
      relacion: b.relacion,
    },
    ...(mpPreapprovalId ? { mp_preapproval_id: mpPreapprovalId } : {}),
  }));

  const { data: insertados, error: errorInsert } = await supabaseAdmin
    .schema('v3')
    .from('leads')
    .insert(filas)
    .select('id, nombre, apellido, dni');

  if (errorInsert || !insertados) {
    console.error('[POST /leads/:id/beneficiarios] db insert error', errorInsert);
    return res.status(500).json({ ok: false, error: 'db_insert_error' });
  }

  // Para CADA beneficiario: creamos su propio Prospecto en SF. SF no soporta
  // "agregar beneficiario a una cuenta existente" en v1/v2 del contrato (I-6
  // está sin entregar por Nespon), así que la vía viable con los contratos
  // actuales es tratar a cada adherente como su propia Account. El Lead-Intake
  // de este paso lo guarda; el /sales lo dispara después el webhook de MP
  // cuando la preapproval queda `authorized`.
  //
  // Sin email ni teléfono en este POST: el schema Person no los requiere y
  // los adherentes no tienen cuenta MP ni email propio en el modelo. Birthdate
  // del wizard viaja para que SF pueda cargar la edad.
  const beneficiariosConSf: Array<{ id: string; sfLeadId: string | null }> = [];
  for (let i = 0; i < insertados.length; i++) {
    const row = insertados[i];
    const datos = beneficiarios[i];
    if (!row || !datos) continue; // defensive: insertados.length === beneficiarios.length por invariante
    const sfResult = await sendLeadIntake({
      id: row.id,
      firstName: row.nombre,
      lastName: row.apellido,
      email: titular.email, // email del titular — es el único que tenemos
      documentNumber: row.dni,
      birthdate: datos.fechaNacimiento,
    });
    await registrarSfSync({
      leadId: row.id,
      operation: 'lead_intake',
      endpoint: '/leads',
      messageId: sfResult.payload.messageId,
      payload: sfResult.payload,
      httpStatus: sfResult.status,
      status: sfResult.ok ? 'success' : 'failed',
      response: sfResult.response,
      errorCode: sfResult.error ?? null,
      sfLeadId: sfResult.sfLeadId,
    });
    if (sfResult.sfLeadId) {
      await supabaseAdmin
        .schema('v3')
        .from('leads')
        .update({ sf_lead_id: sfResult.sfLeadId, sf_sent_at: new Date().toISOString() })
        .eq('id', row.id);
    }
    beneficiariosConSf.push({ id: row.id, sfLeadId: sfResult.sfLeadId });
  }

  return res.status(201).json({
    ok: true,
    titularLeadId: titularId,
    beneficiarios: beneficiariosConSf,
  });
});

// ============================================================================
// Validación pre-pago: edad [18, 55] + nacionalidad argentina.
// Gate obligatorio entre "clickear Pagar" y "crear preapproval en MP".
// Guarda fecha_nacimiento + es_argentino en el lead siempre; si no cumple,
// marca `bloqueado=true` y registra en v3.lista_negra para auditoría.
// ============================================================================

const EDAD_MIN = 18;
const EDAD_MAX = 55; // inclusive

const PayloadValidacion = z.object({
  fechaNacimiento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  esArgentino: z.boolean(),
});

function calcularEdad(fechaIso: string): number {
  const partes = fechaIso.split('-').map(Number) as [number, number, number];
  const [y, m, d] = partes;
  const hoy = new Date();
  let edad = hoy.getFullYear() - y;
  const antesDelCumple =
    hoy.getMonth() + 1 < m || (hoy.getMonth() + 1 === m && hoy.getDate() < d);
  if (antesDelCumple) edad -= 1;
  return edad;
}

leadsRouter.post('/leads/:id/validacion-cobertura', async (req, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ ok: false, error: 'id_invalido' });
  }

  const parsed = PayloadValidacion.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: 'payload_invalido',
      detalles: parsed.error.flatten().fieldErrors,
    });
  }
  const { fechaNacimiento, esArgentino } = parsed.data;

  const edad = calcularEdad(fechaNacimiento);
  const edadValida = edad >= EDAD_MIN && edad <= EDAD_MAX;
  const nacionalidadValida = esArgentino === true;
  const aprueba = edadValida && nacionalidadValida;

  // Motivo del bloqueo (si aplica) — útil para auditar y para el mensaje UI.
  let motivo: 'edad' | 'nacionalidad' | 'ambos' | null = null;
  if (!aprueba) {
    motivo = !edadValida && !nacionalidadValida ? 'ambos' : !edadValida ? 'edad' : 'nacionalidad';
  }

  // Siempre guardamos fecha_nacimiento + es_argentino en la ficha. El flag
  // `bloqueado` solo se setea si aprueba=false (y no re-escribe si ya estaba
  // bloqueado — es append-only efectivo).
  const updatePayload: Record<string, unknown> = {
    fecha_nacimiento: fechaNacimiento,
    es_argentino: esArgentino,
  };
  if (!aprueba) {
    updatePayload.bloqueado = true;
    updatePayload.bloqueado_at = new Date().toISOString();
    updatePayload.motivo_bloqueo = motivo;
  }

  const { data: leadRow, error: errorUpdate } = await supabaseAdmin
    .schema('v3')
    .from('leads')
    .update(updatePayload)
    .eq('id', id)
    .select('id, email, dni, bloqueado')
    .single();

  if (errorUpdate || !leadRow) {
    console.error('[POST /leads/:id/validacion-cobertura] db update error', errorUpdate);
    return res.status(500).json({ ok: false, error: 'db_update_error' });
  }

  if (!aprueba) {
    // Append-only: cada intento bloqueado genera una fila. Útil si el usuario
    // intentó varias veces con distintas fechas.
    const { error: errorInsert } = await supabaseAdmin
      .schema('v3')
      .from('lista_negra')
      .insert({
        lead_id: leadRow.id,
        motivo,
        edad,
        es_argentino: esArgentino,
        fecha_nacimiento: fechaNacimiento,
        email: leadRow.email,
        dni: leadRow.dni,
      });
    if (errorInsert) {
      // No bloqueamos la respuesta: el lead ya quedó marcado `bloqueado=true`
      // (que es lo que gatilla la UI grisada). La lista_negra es solo audit.
      console.error('[POST /leads/:id/validacion-cobertura] insert lista_negra error', errorInsert);
    }
    return res.status(200).json({ ok: false, motivo, edad });
  }

  return res.status(200).json({ ok: true, edad });
});

// ============================================================================
// Cancelación de cobertura: cancela la preapproval en MP, deja constancia de
// la fecha de pedido y calcula hasta cuándo corre la cobertura ya paga.
// El cliente conserva acceso hasta `cobertura_hasta` (= next_payment_date de
// MP, que es la fecha del cobro que ya NO va a pasar pero cubre el período
// anterior porque se paga por adelantado).
// ============================================================================

leadsRouter.post('/leads/:id/cancelar-cobertura', async (req, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ ok: false, error: 'id_invalido' });
  }

  const { data: lead, error: errorLee } = await supabaseAdmin
    .schema('v3')
    .from('leads')
    .select('id, mp_preapproval_id, cancel_requested_at, cobertura_hasta')
    .eq('id', id)
    .maybeSingle();

  if (errorLee || !lead) {
    return res.status(404).json({ ok: false, error: 'lead_no_encontrado' });
  }
  if (!lead.mp_preapproval_id) {
    return res.status(400).json({ ok: false, error: 'sin_preapproval' });
  }
  // Idempotente: si ya tiene cancel_requested_at, devolvemos lo que había
  // sin volver a pegarle a MP.
  if (lead.cancel_requested_at) {
    return res.status(200).json({
      ok: true,
      cancelRequestedAt: lead.cancel_requested_at,
      coberturaHasta: lead.cobertura_hasta,
      yaEstaba: true,
    });
  }

  if (!config.mp.accessToken) {
    return res.status(503).json({ ok: false, error: 'mp_no_configurado' });
  }

  // 1) Cancela en MP. Usamos PUT status=cancelled sobre la preapproval.
  let coberturaHasta: string | null = null;
  try {
    const mpRes = await fetch(`https://api.mercadopago.com/preapproval/${lead.mp_preapproval_id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.mp.accessToken}`,
      },
      body: JSON.stringify({ status: 'cancelled' }),
    });
    if (!mpRes.ok) {
      const crudo = await mpRes.text();
      console.error('[POST /leads/:id/cancelar-cobertura] MP devolvió error', mpRes.status, crudo);
      return res.status(502).json({ ok: false, error: 'mp_error', status: mpRes.status });
    }
    const mpBody = (await mpRes.json()) as { next_payment_date?: string | null };
    if (mpBody.next_payment_date) {
      // Nos quedamos con la fecha calendario (YYYY-MM-DD). MP devuelve ISO
      // con hora — no nos interesa, la cobertura se mide por día.
      coberturaHasta = mpBody.next_payment_date.slice(0, 10);
    }
  } catch (err) {
    console.error('[POST /leads/:id/cancelar-cobertura] network error', err);
    return res.status(502).json({ ok: false, error: 'mp_network_error' });
  }

  // 2) Persistimos: cancel_requested_at + cobertura_hasta (si MP la devolvió).
  const nowIso = new Date().toISOString();
  const updatePayload: Record<string, unknown> = {
    cancel_requested_at: nowIso,
    mp_status: 'cancelled',
  };
  if (coberturaHasta) updatePayload.cobertura_hasta = coberturaHasta;

  const { error: errorUpd } = await supabaseAdmin
    .schema('v3')
    .from('leads')
    .update(updatePayload)
    .eq('id', id);

  if (errorUpd) {
    console.error('[POST /leads/:id/cancelar-cobertura] db update error', errorUpd);
    return res.status(500).json({ ok: false, error: 'db_update_error' });
  }

  return res.status(200).json({
    ok: true,
    cancelRequestedAt: nowIso,
    coberturaHasta,
  });
});

// ============================================================================
// Finalizar baja: limpia los flags de cancelación cuando el usuario vuelve a
// contratar después de que vencio la cobertura. Resetea mp_status, preapproval,
// cancel_requested_at y cobertura_hasta — así el flujo de alta nueva arranca
// limpio y el frontend deja de mostrar el banner "contratá de nuevo".
// ============================================================================

leadsRouter.post('/leads/:id/finalizar-baja', async (req, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ ok: false, error: 'id_invalido' });
  }

  const { error } = await supabaseAdmin
    .schema('v3')
    .from('leads')
    .update({
      cancel_requested_at: null,
      cobertura_hasta: null,
      mp_status: null,
      mp_preapproval_id: null,
    })
    .eq('id', id);

  if (error) {
    console.error('[POST /leads/:id/finalizar-baja] db update error', error);
    return res.status(500).json({ ok: false, error: 'db_update_error' });
  }
  return res.status(200).json({ ok: true });
});
