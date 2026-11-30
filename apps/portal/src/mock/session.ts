import { useSyncExternalStore } from 'react';
import { PERFIL_DEMO, USUARIO_DEMO } from '@/mock/usuarios';
import { derivarEstado } from '@/lib/estado';
import { PRIMER_NUMERO_AFILIADO } from '@/lib/credencial';

export interface Usuario {
  nombre: string;
  apellido: string;
  email: string;
  telefono: string;
}

export interface Domicilio {
  calle: string;
  numero: string;
  piso?: string;
  departamento?: string;
  torre?: string;
  localidad: string;
  provincia: string;
  cp: string;
  pais: string;
}

export type TipoDocumento = 'DNI' | 'Pasaporte';
export type Sexo = 'F' | 'M' | 'X';
/** Legacy: ya no se usa (el wizard no pregunta tipo de contratación porque
 *  SF no lo contempla). Se exporta vacío por si algún archivo importado
 *  todavía referencia el símbolo durante una transición. */
export type TipoContratacion = 'beneficiario' | 'tomador' | 'tomador-beneficiario';

export type RelacionBeneficiario = 'conyuge' | 'hijo' | 'padre' | 'madre' | 'otro';

/** Datos mínimos por beneficiario adicional del plan (familiar adherente). */
export interface Beneficiario {
  nombre: string;
  apellido: string;
  tipoDocumento: TipoDocumento;
  numeroDocumento: string;
  sexo: Sexo;
  fechaNacimiento: string;
  relacion: RelacionBeneficiario;
}

/** Esquema de perfil validado por Previnca (ver docs/CONTEXTO.md). */
export interface PerfilPrevinca {
  tipoDocumento: TipoDocumento;
  numeroDocumento: string;
  sexo: Sexo;
  fechaNacimiento: string;
  domicilio: Domicilio;
  /** Beneficiarios adicionales. Largo = sesion.familiares; se completan en el
   *  wizard junto con los datos del titular y forman parte del payload /sales
   *  que mandamos a SF. */
  beneficiarios?: Beneficiario[];
}

export type TipoItem = 'plan' | 'producto';

/** Lo que el usuario venía a contratar cuando llegó desde la landing. */
export interface Intent {
  tipo: TipoItem;
  id: string;
}

export interface Orden {
  id: string;
  fecha: string;
  tipo: TipoItem;
  itemId: string;
  concepto: string;
  monto: number;
  estado: 'pagada' | 'pendiente' | 'devuelta';
}

export interface Session {
  usuario?: Usuario;
  perfil?: PerfilPrevinca;
  intent?: Intent;
  ordenes: Orden[];
  /**
   * Email de la cuenta de MercadoPago sobre la que se emiten las facturas y por
   * el que llegan los avisos de cobro. Se separa de `usuario.email` a propósito:
   * mucha gente usa un email para contacto y otro para su billetera de MP.
   */
  emailPago?: string;
  /**
   * Cantidad de familiares adicionales que entran en la cobertura, además del
   * Tomador. Mapea a `beneficiaries.length` del /sales de Salesforce — no al
   * `declaredMembersCount`, que incluye al Tomador. Se guarda en la sesión y no
   * en `PerfilPrevinca` porque es un dato del plan, no del Tomador.
   */
  familiares?: number;
  /**
   * N° de afiliado. Es el ÚNICO dato de la credencial que se guarda: todo lo
   * demás se deriva (el estado de `derivarEstado`, la vigencia de la última
   * orden pagada, el N° de farmacia del propio número). Se guarda porque un
   * correlativo global no se puede derivar del contenido de la sesión.
   *
   * Se asigna una sola vez, al pasar a `activo`, y NUNCA se regenera: es el
   * mismo contrato que la guarda `affiliate_number is null` del trigger del 2.0.
   */
  numeroAfiliado?: string;
  /**
   * DNI capturado en el alta del landing (vive en `v3.leads.dni`). Se precarga
   * acá al entrar al portal para mostrarlo en /cuenta y en el PerfilWizard sin
   * pedirlo de nuevo. Una vez que el wizard se guarda, el DNI oficial pasa a
   * `perfil.numeroDocumento` y este campo queda como "último vista" solamente.
   */
  dniLead?: string;
  /**
   * Suscripción MP recién creada, pendiente de confirmación. Se guarda apenas
   * se abre el checkout de MP así cualquier pantalla puede recuperar el estado
   * de espera y hacer polling del status: /pago lo usa para hidratar su estado
   * `esperando` cuando se llega desde otra pantalla o tras un refresh, y
   * /inicio lo usa para detectar el pago aunque la pestaña de /pago se haya
   * cerrado. Se borra en cuanto el polling detecta `authorized` y se registra
   * la orden correspondiente.
   */
  pagoPendiente?: PagoPendiente;
  /**
   * UUID del lead en `v3.leads`. Lo set-ea `AuthCallback` al validar el magic
   * link (viene en el query param `leadId` del redirect). Habilita al portal
   * a POST-ear el perfil completo al backend en `POST /api/leads/:id/perfil`
   * y así disparar `sale_intake` automáticamente cuando corresponda.
   */
  leadId?: string;
  /**
   * Flag de bloqueo por reglas de contratación (edad fuera de rango o no
   * argentino). Lo setea el modal pre-pago al recibir `ok:false` del backend.
   * El PortalLayout lo mira para redirigir cualquier navegación a /bloqueado
   * y evitar que un usuario bloqueado vuelva al flujo de pago por URL directa.
   * Fuente de verdad: `v3.leads.bloqueado` (el backend es el único que puede
   * setearlo a true; el cliente se entera via la respuesta del endpoint).
   */
  bloqueado?: boolean;
  motivoBloqueo?: 'edad' | 'nacionalidad' | 'ambos' | 'desconocido';
  /** El lead ya pasó la validación pre-pago (edad + nacionalidad). Se setea
   *  después de un ok:true del endpoint y se hidrata desde el backend al
   *  entrar al portal. Si es true, el modal no se muestra de vuelta. */
  validacionCoberturaOk?: boolean;
  /** Pedido de baja. Si está seteado y `coberturaHasta` es futura, el /inicio
   *  muestra banner amarillo; si `coberturaHasta` ya pasó, muestra CTA de
   *  re-contratación. Lo setea el POST /cancelar-cobertura y lo hidrata el
   *  PortalLayout desde v3.leads en cada mount. */
  cancelRequestedAt?: string | null;
  coberturaHasta?: string | null;
}

export interface PagoPendiente {
  preapprovalId: string;
  tipo: TipoItem;
  itemId: string;
  nombre: string;
  monto: number;
  emailMp: string;
  checkoutUrl: string;
}

export type PresetDemo = 'nuevo-con-intent' | 'activo';

export const CLAVE_SESION = 'nexo3.session';

// Fábrica en vez de constante compartida: cada llamada devuelve un objeto (y un
// array `ordenes`) nuevos, así ningún consumidor que mute un snapshot en el
// lugar (`.push`, `.sort`, etc.) puede corromper la base vacía para siempre.
function sesionVacia(): Session {
  return { ordenes: [] };
}

function leerDeStorage(): Session {
  try {
    const crudo = localStorage.getItem(CLAVE_SESION);
    if (crudo === null) return sesionVacia();
    const parseado: unknown = JSON.parse(crudo);
    if (typeof parseado !== 'object' || parseado === null) return sesionVacia();
    // Cast sin validar campo por campo: la maqueta confía en que el único
    // escritor de esta clave es `escribirEnStorage`, así que la validación
    // shallow (solo chequear `ordenes`) alcanza para este mock.
    const guardada = parseado as Partial<Session>;
    return {
      ...sesionVacia(),
      ...guardada,
      // Normalizar: una sesión vieja o a medio escribir no tiene por qué dejar
      // `ordenes` undefined y hacer explotar cada `.map` del portal.
      ordenes: Array.isArray(guardada.ordenes) ? guardada.ordenes : [],
    };
  } catch {
    return sesionVacia();
  }
}

function escribirEnStorage(sesion: Session): void {
  try {
    localStorage.setItem(CLAVE_SESION, JSON.stringify(sesion));
  } catch {
    // Storage bloqueado (modo privado): la maqueta sigue andando en memoria.
  }
}

/**
 * Contador del correlativo, en su PROPIA clave de storage.
 *
 * Vive fuera de la sesión a propósito: `resetSession()` borra la sesión pero no
 * el contador, así que recorrer el alta dos veces da 1500 y después 1501, que es
 * el comportamiento que hay que poder mostrar. Si viviera adentro, cada reset
 * devolvería 1500 y el correlativo no se vería nunca.
 *
 * LO QUE ESTE MOCK NO PUEDE HONRAR: el correlativo real es GLOBAL y único entre
 * todos los afiliados; éste es por navegador. Dos personas abriendo la maqueta
 * en paralelo sacan las dos el 1500. Eso no se arregla en el frontend — se
 * arregla cuando el número lo asigne la base, que es justo el punto donde el
 * 2.0 tiene el bug de concurrencia (`max()+1` sin lock) que hay que corregir.
 */
export const CLAVE_CONTADOR = 'nexo3.ultimoAfiliado';

function proximoNumeroDeAfiliado(): string {
  let ultimo = PRIMER_NUMERO_AFILIADO - 1;
  try {
    const crudo = localStorage.getItem(CLAVE_CONTADOR);
    const leido = crudo === null ? Number.NaN : Number.parseInt(crudo, 10);
    if (Number.isInteger(leido) && leido >= ultimo) ultimo = leido;
  } catch {
    // Storage bloqueado: se arranca de nuevo desde el primero.
  }

  const siguiente = ultimo + 1;
  try {
    localStorage.setItem(CLAVE_CONTADOR, String(siguiente));
  } catch {
    // Ídem. El número igual se devuelve; sin storage no hay serie que sostener.
  }
  return String(siguiente);
}

/**
 * Asigna el número si —y sólo si— la cuenta acaba de quedar activa y todavía no
 * tiene uno. Las dos guardas son las del trigger del 2.0, en el mismo orden:
 *
 *   1. `numeroAfiliado !== undefined` → NUNCA se regenera. Es lo que protege el
 *      número histórico de alguien que se da de baja y vuelve.
 *   2. `derivarEstado !== 'activo'` → nunca se asigna en pendiente. Ésta es la
 *      decisión de negocio importante del 2.0: asignar antes de que el pago
 *      esté confirmado quema números en gente que nunca paga.
 */
function conNumeroDeAfiliado(sesion: Session): Session {
  if (sesion.numeroAfiliado !== undefined) return sesion;
  if (derivarEstado(sesion) !== 'activo') return sesion;
  return { ...sesion, numeroAfiliado: proximoNumeroDeAfiliado() };
}

let estado: Session = leerDeStorage();

// Backfill: una sesión que ya venía activa de antes de que la credencial
// existiera no tiene número. Se le asigna al cargar, que es lo que haría una
// migración en la base real. Sin `emitir()`: todavía no hay suscriptores.
{
  const migrada = conNumeroDeAfiliado(estado);
  if (migrada !== estado) {
    estado = migrada;
    escribirEnStorage(estado);
  }
}

const oyentes = new Set<() => void>();

function emitir(): void {
  for (const oyente of oyentes) oyente();
}

function suscribir(oyente: () => void): () => void {
  oyentes.add(oyente);
  return () => {
    oyentes.delete(oyente);
  };
}

export function getSession(): Session {
  return estado;
}

/**
 * Único camino de escritura del store (salvo `resetSession`, que borra).
 *
 * Existe para que la asignación del número NO dependa de que cada pantalla se
 * acuerde de pedirla. Las dos transiciones que activan una cuenta están en
 * archivos distintos —`Pago` agrega la orden, `PerfilCompletar` guarda el
 * perfil— y cuál de las dos completa la activación depende del camino que haya
 * hecho el usuario. Con la regla acá adentro, da igual: cualquier escritura que
 * deje la sesión activa asigna el número.
 */
function comprometer(siguiente: Session): void {
  estado = conNumeroDeAfiliado(siguiente);
  escribirEnStorage(estado);
  emitir();
}

/** Aplica un parche superficial. El objeto se reemplaza entero para que `useSyncExternalStore` detecte el cambio por identidad. */
export function setSession(patch: Partial<Session>): void {
  comprometer({ ...estado, ...patch });
}

export function resetSession(): void {
  estado = sesionVacia();
  try {
    localStorage.removeItem(CLAVE_SESION);
  } catch {
    // Ver comentario de escribirEnStorage.
  }
  emitir();
}

/**
 * "Declientar" al usuario: sigue logueado y conserva los datos de onboarding
 * (usuario, perfil, DNI, email de MP) pero se va todo lo que lo ata a un plan
 * vigente — ordenes, intent, pagoPendiente, familiares, numero de afiliado y
 * leadId. El resultado deja la sesion en `conCuentaSinPago`: el portal pinta
 * el EmptyState "Elegí un plan" y, cuando el usuario arme uno nuevo, no tiene
 * que rehacer el wizard de perfil (es la diferencia con `resetSession`).
 *
 * Se dispara cuando v3.leads no reconoce mas al titular — por ejemplo porque
 * su lead fue borrado en un cleanup de staging, o porque la vigencia expiro
 * en el backend.
 */
export function declientar(): void {
  // Por cada orden pagada generamos UNA fila nueva de devolucion (asi en
  // /movimientos se ve el cobro original + el refund como dos lineas, como
  // en cualquier app financiera). Las pagadas se preservan sin tocar, las
  // pendientes se descartan (no se cobraron nunca, no hay que reembolsar).
  const pagadas = estado.ordenes.filter((o) => o.estado === 'pagada');
  const hoyIso = new Date().toISOString().slice(0, 10);
  const devoluciones: Orden[] = pagadas.map((o) => ({
    id: `dev-${o.id}`,
    fecha: hoyIso,
    tipo: o.tipo,
    itemId: o.itemId,
    concepto: `Devolución · ${o.concepto}`,
    monto: o.monto,
    estado: 'devuelta' as const,
  }));
  comprometer({
    ...estado,
    ordenes: [...devoluciones, ...pagadas],
    intent: undefined,
    pagoPendiente: undefined,
    familiares: undefined,
    numeroAfiliado: undefined,
    leadId: undefined,
  });
}

export function agregarOrden(orden: Orden): void {
  comprometer({ ...estado, ordenes: [orden, ...estado.ordenes] });
}

const ORDENES_DEMO: Orden[] = [
  {
    id: 'ord-1002',
    fecha: '2026-09-01',
    tipo: 'plan',
    itemId: 'nexo-2',
    concepto: 'Nexo II · cuota mensual',
    monto: 12000,
    estado: 'pagada',
  },
  {
    id: 'ord-1001',
    fecha: '2026-08-01',
    tipo: 'plan',
    itemId: 'nexo-2',
    concepto: 'Nexo II · cuota mensual',
    monto: 12000,
    estado: 'pagada',
  },
];

/** Atajos para la presentación: saltar a un estado sin recorrer todo el flujo. */
export function seedDemo(preset: PresetDemo): void {
  comprometer(
    preset === 'nuevo-con-intent'
      ? { usuario: USUARIO_DEMO, intent: { tipo: 'plan', id: 'nexo-2' }, ordenes: [] }
      : {
          usuario: USUARIO_DEMO,
          perfil: PERFIL_DEMO,
          intent: { tipo: 'plan', id: 'nexo-2' },
          ordenes: ORDENES_DEMO,
          // Número fijo y a mitad de la serie a propósito: si el preset saliera
          // del contador mostraría 1500, que se lee como marcador de posición.
          // 1547 se lee como un afiliado real.
          numeroAfiliado: '1547',
          emailPago: 'camila.perez@ejemplo.com',
          familiares: 2,
        },
  );
}

export function useSession(): Session {
  return useSyncExternalStore(suscribir, getSession, getSession);
}
