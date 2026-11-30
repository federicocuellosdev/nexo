import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { UserPlus, Users } from 'lucide-react';
import { resetSession, setSession, useSession } from '@/mock/session';
import { supabase } from '@/lib/supabase';
import { BORRADOR_INICIAL, desdePerfil, type PasoPerfil } from '@/features/perfil/validacion';
import { PerfilWizard, type DatosDelWizard } from '@/features/perfil/PerfilWizard';
import { Card } from '@/ui/Card';
import { Button, clasesBoton } from '@/ui/Button';
import { Dialog } from '@/ui/Dialog';
import { Field } from '@/ui/Field';
import { Input } from '@/ui/Input';
import { iniciales, nombreVisible } from '@/lib/identidad';
import { landingUrl } from '@/lib/urls';
import { cancelarCobertura } from '@/lib/api';

/**
 * Doble confirmación para acciones destructivas (cerrar sesión, cancelar
 * cobertura). Primer confirm advierte; segundo pide confirmación explícita
 * del "estás seguro". Devuelve true solo si ambas pasaron.
 */
function confirmarDoble(primerTitulo: string, segundoTitulo: string): boolean {
  if (!window.confirm(primerTitulo)) return false;
  if (!window.confirm(`¿Estás seguro? ${segundoTitulo}`)) return false;
  return true;
}

const ETIQUETA_SEXO: Record<'F' | 'M' | 'X', string> = {
  F: 'Femenino',
  M: 'Masculino',
  X: 'X',
};

function Seccion({
  titulo,
  onEditar,
  children,
}: {
  titulo: string;
  onEditar?: () => void;
  children: ReactNode;
}) {
  return (
    <section aria-label={titulo}>
      <Card className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-medium text-ink-900">{titulo}</h2>
          {onEditar ? (
            <Button variante="fantasma" tamano="sm" onClick={onEditar}>
              Editar
            </Button>
          ) : null}
        </div>
        {children}
      </Card>
    </section>
  );
}

/**
 * Fila etiqueta/valor para los bloques de solo lectura.
 *
 * Cada Dato lleva su propio `border-t`, y los que caen en la última fila
 * (identificados por `nth-last-child(-n+2)` en grid 2-col) suman `border-b`.
 * Como el grid tiene `gap-x-6` entre columnas, cada borde se dibuja SOLO
 * dentro de su celda — resultado: cada columna lleva sus líneas hasta su
 * propio ancho (la mitad del contenedor), no de borde a borde.
 */
function Dato({ etiqueta, valor }: { etiqueta: string; valor: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-t border-ink-100 py-3 [&:nth-last-child(-n+2)]:border-b">
      <dt className="text-ink-500">{etiqueta}</dt>
      <dd className="text-right text-ink-900">{valor}</dd>
    </div>
  );
}

function Interruptor({ id, label }: { id: string; label: string }) {
  const [activo, setActivo] = useState(true);
  return (
    <div className="flex items-center justify-between gap-3">
      <label htmlFor={id} className="text-sm text-ink-700">
        {label}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={activo}
        onClick={() => setActivo((previo) => !previo)}
        className={`inline-flex h-6 w-11 shrink-0 items-center rounded-pill p-0.5 transition-colors duration-200 ${
          activo ? 'bg-marca-500' : 'bg-ink-200'
        }`}
      >
        <span
          className={`size-5 rounded-pill bg-white shadow-suave transition-transform duration-200 ease-out-quart ${
            activo ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}

/**
 * Diálogo para editar sólo el email de MercadoPago.
 *
 * No vive en PerfilWizard porque `emailPago` no pertenece a `PerfilPrevinca` ni
 * al borrador de Previnca: es un dato del cobro, no de la póliza.
 */
function DialogoEmailPago({
  valorInicial,
  onGuardar,
  onCerrar,
}: {
  valorInicial: string;
  onGuardar: (email: string) => void;
  onCerrar: () => void;
}) {
  const [valor, setValor] = useState(valorInicial);
  const [error, setError] = useState<string | undefined>();

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const limpio = valor.trim();
    if (limpio === '') {
      setError('Ingresá un email');
      return;
    }
    // Validación mínima: hay un @ con algo a cada lado. No se replica el regex
    // de RFC completo porque la verificación real la hace MercadoPago cuando
    // vincule la cuenta.
    if (!/^\S+@\S+\.\S+$/.test(limpio)) {
      setError('Revisá el formato del email');
      return;
    }
    onGuardar(limpio);
  }

  return (
    <Dialog
      abierto
      onCambio={(abierto) => {
        if (!abierto) onCerrar();
      }}
      titulo="Email de facturación"
      descripcion="Es la cuenta de MercadoPago sobre la que se cobran las cuotas."
    >
      <form onSubmit={enviar} noValidate className="flex flex-col gap-4">
        <Field label="Email de MercadoPago" htmlFor="facturacion-email" error={error} requerido>
          <Input
            id="facturacion-email"
            type="email"
            autoComplete="email"
            value={valor}
            invalido={error !== undefined}
            onChange={(evento) => {
              setValor(evento.target.value);
              if (error) setError(undefined);
            }}
          />
        </Field>
        <div className="mt-2 flex flex-col gap-3 sm:flex-row-reverse">
          <Button type="submit" ancho="full" tamano="lg" className="sm:w-auto">
            Guardar cambios
          </Button>
          <Button
            type="button"
            variante="secundario"
            ancho="full"
            tamano="lg"
            className="sm:w-auto"
            onClick={onCerrar}
          >
            Cancelar
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Card de perfil: avatar grande, nombre, apellido y familiares a cubrir. */
function TarjetaPerfil({
  usuario,
  familiares,
}: {
  usuario: ReturnType<typeof useSession>['usuario'];
  familiares: number | undefined;
}) {
  const [nombre, apellido] = [usuario?.nombre?.trim() ?? '', usuario?.apellido?.trim() ?? ''];
  const sinNombre = nombre === '' && apellido === '';

  return (
    <section aria-label="Perfil" className="lg:sticky lg:top-6 lg:self-start">
      <Card className="flex flex-col items-center gap-4 text-center">
        <span
          aria-hidden="true"
          className="inline-flex size-24 items-center justify-center rounded-pill bg-marca-600 text-2xl font-semibold text-white shadow-suave"
        >
          {iniciales(usuario)}
        </span>
        <div className="flex flex-col gap-1">
          {sinNombre ? (
            <p className="text-lg font-medium text-ink-900">{nombreVisible(usuario) || '—'}</p>
          ) : (
            <>
              <p className="text-lg font-medium text-ink-900">{nombre || '—'}</p>
              <p className="text-base text-ink-700">{apellido || '—'}</p>
            </>
          )}
          {usuario?.email ? <p className="text-xs text-ink-500">{usuario.email}</p> : null}
        </div>
        <div className="mt-2 flex w-full flex-col gap-1 border-t border-ink-100 pt-4">
          <div className="flex items-center justify-center gap-2 text-sm text-ink-700">
            <Users aria-hidden="true" className="size-4 text-ink-500" />
            <span>Familiares</span>
          </div>
          <p className="text-2xl font-semibold text-ink-950">{familiares ?? 0}</p>
          <p className="text-xs text-ink-500">adherentes al plan</p>
        </div>
      </Card>
    </section>
  );
}

export function Cuenta() {
  const sesion = useSession();
  const perfil = sesion.perfil;
  const usuario = sesion.usuario;
  const emailPago = sesion.emailPago;
  const familiares = sesion.familiares;
  const dniLead = sesion.dniLead;
  const [pasoEditado, setPasoEditado] = useState<PasoPerfil | null>(null);
  const [completandoPerfil, setCompletandoPerfil] = useState(false);
  const [editandoEmailPago, setEditandoEmailPago] = useState(false);

  function guardar({ perfil: actualizado, identidad }: DatosDelWizard) {
    // El nombre viaja a `usuario` y el resto a `perfil`: son dos destinos
    // distintos del store. Editar "Datos personales" desde acá ahora también
    // corrige el nombre, que es justo lo que le falta a quien entró por login.
    setSession({ perfil: actualizado, ...(usuario ? { usuario: { ...usuario, ...identidad } } : {}) });
    setPasoEditado(null);
    setCompletandoPerfil(false);
  }

  // Borrador precargado con los datos que ya tenemos del alta (nombre,
  // apellido y DNI). Default de tipoDocumento = DNI porque es lo que viaja
  // en la captura del landing. Así el wizard arranca a mitad de camino.
  const borradorPrecargado = {
    ...BORRADOR_INICIAL,
    nombre: usuario?.nombre?.trim() ?? '',
    apellido: usuario?.apellido?.trim() ?? '',
    ...(dniLead ? { tipoDocumento: 'DNI' as const, numeroDocumento: dniLead } : {}),
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl text-ink-950">Mi cuenta</h1>
        <p className="mt-1 text-sm text-ink-600">Tus datos, tu domicilio y tu facturación.</p>
      </div>

      {/* Banner de alta cuando el perfil está vacío. Mismo tratamiento
          jerárquico que las Cards de /inicio: bg-brand-oscurecido (gradient
          + overlay) + ring marca + shadow elevada. CTA invertido (fondo
          blanco, texto marca) para contrastar sobre el gradient. */}
      {!perfil ? (
        <Card className="flex flex-col gap-3 !bg-brand-oscurecido !shadow-elevada !ring-marca-300 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="inline-flex size-10 shrink-0 items-center justify-center rounded-pill bg-white/15 text-white ring-1 ring-white/30"
            >
              <UserPlus size={18} strokeWidth={1.75} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-white">Completá tu perfil</p>
              <p className="text-sm text-white/85">
                Cargá documento, domicilio y preferencia de contratación — toma menos de 2 minutos.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setCompletandoPerfil(true)}
            className="inline-flex h-11 shrink-0 cursor-pointer items-center justify-center rounded-pill bg-white px-5 text-base font-medium text-marca-700 shadow-suave transition-colors duration-200 ease-out-expo hover:bg-ink-50 motion-safe:active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            Completar perfil
          </button>
        </Card>
      ) : null}

      {/* Columna de perfil + columna de datos. En mobile se apilan. */}
      <div className="grid gap-6 lg:grid-cols-[320px_1fr] lg:items-start">
        <TarjetaPerfil usuario={usuario} familiares={familiares} />

        <div className="flex flex-col gap-6">
          <Seccion titulo="Datos personales" onEditar={perfil ? () => setPasoEditado(2) : undefined}>
            <dl className="grid grid-cols-1 gap-x-6 text-sm sm:grid-cols-2">
              <Dato etiqueta="Nombre" valor={usuario?.nombre ?? '—'} />
              <Dato etiqueta="Apellido" valor={usuario?.apellido ?? '—'} />
              <Dato etiqueta="Sexo" valor={perfil ? ETIQUETA_SEXO[perfil.sexo] : '—'} />
              <Dato etiqueta="Fecha de nacimiento" valor={perfil?.fechaNacimiento ?? '—'} />
            </dl>
          </Seccion>

          <Seccion titulo="Documento" onEditar={perfil ? () => setPasoEditado(1) : undefined}>
            <dl className="grid grid-cols-1 gap-x-6 text-sm sm:grid-cols-2">
              {/* Fallback a los datos del lead: si todavía no hay perfil
                  guardado, mostramos el DNI capturado en el alta (siempre
                  es tipo DNI en el flujo del landing). */}
              <Dato etiqueta="Tipo de documento" valor={perfil?.tipoDocumento ?? (dniLead ? 'DNI' : '—')} />
              <Dato etiqueta="N°" valor={perfil?.numeroDocumento ?? dniLead ?? '—'} />
            </dl>
          </Seccion>

          <Seccion titulo="Contacto">
            <dl className="grid grid-cols-1 gap-x-6 text-sm sm:grid-cols-2">
              <Dato etiqueta="Email" valor={usuario?.email ?? '—'} />
              <Dato etiqueta="Teléfono" valor={usuario?.telefono ?? '—'} />
            </dl>
          </Seccion>

          <Seccion titulo="Datos de domicilio" onEditar={perfil ? () => setPasoEditado(3) : undefined}>
            <dl className="grid grid-cols-1 gap-x-6 text-sm sm:grid-cols-2">
              <Dato etiqueta="Calle" valor={perfil?.domicilio.calle ?? '—'} />
              <Dato etiqueta="Número" valor={perfil?.domicilio.numero ?? '—'} />
              <Dato etiqueta="Piso" valor={perfil?.domicilio.piso ?? '—'} />
              <Dato etiqueta="Departamento" valor={perfil?.domicilio.departamento ?? '—'} />
              <Dato etiqueta="Torre" valor={perfil?.domicilio.torre ?? '—'} />
              <Dato etiqueta="Localidad" valor={perfil?.domicilio.localidad ?? '—'} />
              <Dato etiqueta="Provincia" valor={perfil?.domicilio.provincia ?? '—'} />
              <Dato etiqueta="Código postal" valor={perfil?.domicilio.cp ?? '—'} />
              <Dato etiqueta="País" valor={perfil?.domicilio.pais ?? '—'} />
            </dl>
          </Seccion>

          <Seccion titulo="Datos de facturación" onEditar={() => setEditandoEmailPago(true)}>
            {/* Un único dato, pero ocupa TODO el ancho del grid (col-span-2)
                para que las líneas separadoras se extiendan completas y el
                valor quede alineado a la derecha como en los demás bloques.
                `border-y` dibuja arriba y abajo para igualar el tratamiento
                de las otras secciones. */}
            <dl className="grid grid-cols-1 gap-x-6 text-sm sm:grid-cols-2">
              <div className="flex justify-between gap-4 border-y border-ink-100 py-3 sm:col-span-2">
                <dt className="text-ink-500">Email de MercadoPago</dt>
                <dd className="text-right text-ink-900">{emailPago ?? '—'}</dd>
              </div>
            </dl>
          </Seccion>

          {/* "Otros datos" (obra social) removido: SF no consume ese dato
              y el wizard dejó de pedirlo. Si se necesita volver a pedirlo
              a futuro, agregar un paso al PerfilWizard y restaurar esta
              Seccion acá. */}
        </div>
      </div>

      <Seccion titulo="Notificaciones">
        {/* Mismo patrón que los bloques de datos: border-t + py-3 entre
            interruptores. El primer hijo se queda sin línea para no pegar el
            divisor al título de la Seccion. */}
        <div className="flex flex-col">
          <div className="border-t border-ink-100 py-3 first:border-t-0">
            <Interruptor id="notif-email" label="Avisos por email" />
          </div>
          <div className="border-t border-ink-100 py-3 first:border-t-0">
            <Interruptor id="notif-push" label="Recordatorio de vencimiento" />
          </div>
        </div>
      </Seccion>

      <Seccion titulo="Sesión">
        <div className="flex flex-col gap-3 sm:flex-row">
          <a
            href={landingUrl()}
            onClick={(evento) => {
              evento.preventDefault();
              if (!confirmarDoble('¿Cerrar sesión?', 'Vas a volver a la página principal. ¿Confirmás?')) {
                return;
              }
              // Primero cortamos la sesión Supabase para que el JWT salga de
              // localStorage; después limpiamos el mock y navegamos al landing.
              void (async () => {
                if (supabase) {
                  try {
                    await supabase.auth.signOut();
                  } catch (err) {
                    console.warn('[Cuenta] signOut error', err);
                  }
                }
                resetSession();
                window.location.href = landingUrl();
              })();
            }}
            className={clasesBoton({ variante: 'peligro', tamano: 'sm' })}
          >
            Cerrar sesión
          </a>
          <button
            type="button"
            onClick={() => {
              if (!sesion.leadId) {
                window.alert('No encontramos tu suscripción. Reintentá en unos minutos.');
                return;
              }
              if (
                !confirmarDoble(
                  '¿Cancelar cobertura?',
                  'La suscripción se da de baja en Mercado Pago, pero mantenés acceso hasta el final del período ya pagado. ¿Confirmás?',
                )
              ) {
                return;
              }
              void (async () => {
                try {
                  const res = await cancelarCobertura(sesion.leadId!);
                  // Persistimos localmente lo que devolvió el backend así el
                  // /inicio muestra el banner amarillo al próximo render sin
                  // esperar al remount del layout.
                  setSession({
                    cancelRequestedAt: res.cancelRequestedAt,
                    coberturaHasta: res.coberturaHasta,
                  });
                  window.alert(
                    res.coberturaHasta
                      ? `Baja registrada. Mantenés cobertura hasta el ${res.coberturaHasta}.`
                      : 'Baja registrada.',
                  );
                } catch (err) {
                  console.error('[Cuenta] cancelar error', err);
                  window.alert('No pudimos procesar la baja. Reintentá en unos minutos.');
                }
              })();
            }}
            className={clasesBoton({ variante: 'peligro', tamano: 'sm' })}
          >
            Cancelar cobertura
          </button>
        </div>
      </Seccion>

      {pasoEditado !== null && perfil ? (
        <Dialog
          abierto
          onCambio={(abierto) => {
            if (!abierto) setPasoEditado(null);
          }}
          titulo="Editar tus datos"
        >
          <PerfilWizard
            pasoInicial={pasoEditado}
            borradorInicial={desdePerfil(perfil, usuario)}
            soloEstePaso
            onGuardar={guardar}
          />
        </Dialog>
      ) : null}

      {editandoEmailPago ? (
        <DialogoEmailPago
          valorInicial={emailPago ?? ''}
          onCerrar={() => setEditandoEmailPago(false)}
          onGuardar={(nuevo) => {
            setSession({ emailPago: nuevo });
            setEditandoEmailPago(false);
          }}
        />
      ) : null}

      {/* Wizard completo (4 pasos secuenciales): se abre desde el banner de
          alta. Reusa el mismo PerfilWizard que la edición de secciones; la
          diferencia es que acá NO pasamos `soloEstePaso`, así corre los 4
          pasos uno tras otro. Si el DNI ya vino precargado del lead,
          arrancamos en el paso 2 (datos personales) para no pedir dos veces
          lo que la persona ya dio en el alta. */}
      {completandoPerfil ? (
        <Dialog
          abierto
          onCambio={(abierto) => {
            if (!abierto) setCompletandoPerfil(false);
          }}
          titulo="Completá tu perfil"
          descripcion="Documento, domicilio y preferencia de contratación."
        >
          {/* `key` incluye el dniLead para forzar el remount del wizard si
              el DNI llega DESPUÉS de abrir el diálogo (el hidratado desde
              /leads/by-email es async). Sin esto, el PerfilWizard mantiene
              su `useState(borradorInicial)` original y nunca refleja el DNI
              recién hidratado. */}
          <PerfilWizard
            key={dniLead ?? 'sin-dni'}
            borradorInicial={borradorPrecargado}
            pasoInicial={dniLead ? 2 : 1}
            onGuardar={guardar}
          />
        </Dialog>
      ) : null}
    </div>
  );
}
