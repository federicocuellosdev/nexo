import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import * as RadixDialog from '@radix-ui/react-dialog';
import { ShieldCheck, X } from 'lucide-react';
import { Input } from '@/ui/Input';
import { Button } from '@/ui/Button';
import { validarCobertura } from '@/lib/api';

export interface ValidacionCoberturaModalProps {
  leadId: string;
  fechaNacimientoInicial?: string;
  emailMpInicial?: string;
  onCerrar: () => void;
  /** El usuario pasó las 3 pantallas. Recibe la fecha de nacimiento (ya
   *  validada) y el email de MP para disparar el checkout. */
  onAprobado: (datos: { fechaNacimiento: string; emailMp: string }) => void;
  onRechazado: (motivo: 'edad' | 'nacionalidad' | 'ambos' | 'desconocido') => void;
}

type Paso = 'fecha' | 'nacionalidad' | 'email';

const MESES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

/** `2026-05-15` → { dia: '15', mes: '05', anio: '2026' } */
function partirFecha(iso: string): { dia: string; mes: string; anio: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return { dia: '', mes: '', anio: '' };
  const [anio, mes, dia] = iso.split('-');
  return { dia: dia ?? '', mes: mes ?? '', anio: anio ?? '' };
}

function armarFecha(dia: string, mes: string, anio: string): string | null {
  if (!dia || !mes || !anio) return null;
  const d = Number(dia);
  const m = Number(mes);
  const y = Number(anio);
  if (!Number.isInteger(d) || !Number.isInteger(m) || !Number.isInteger(y)) return null;
  // Validación calendar: new Date de UTC comparado contra los componentes
  // detecta "31 de febrero" → se vuelve 3 de marzo, descartamos.
  const fecha = new Date(Date.UTC(y, m - 1, d));
  if (
    fecha.getUTCFullYear() !== y ||
    fecha.getUTCMonth() !== m - 1 ||
    fecha.getUTCDate() !== d
  ) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Wizard pre-pago (reglas nov 2026): 3 preguntas sencillas antes de generar
 * la preapproval en MP.
 *
 *   1. ¿Cuál es tu fecha de nacimiento? — día/mes/año en 3 selects separados.
 *   2. ¿Cuál es tu nacionalidad?         — argentino sí/no.
 *   3. ¿Cuál es tu email de Mercado Pago? — solo si (1) y (2) aprueban edad
 *                                           [18,55] + argentino.
 *
 * Backend es fuente de verdad: calcula edad y persiste bloqueo + lista_negra.
 * Si rechaza, cerramos y el caller redirige a /bloqueado con copy genérico.
 */
export function ValidacionCoberturaModal({
  leadId,
  fechaNacimientoInicial = '',
  emailMpInicial = '',
  onCerrar,
  onAprobado,
  onRechazado,
}: ValidacionCoberturaModalProps) {
  const [paso, setPaso] = useState<Paso>('fecha');
  const inicial = partirFecha(fechaNacimientoInicial);
  const [dia, setDia] = useState(inicial.dia);
  const [mes, setMes] = useState(inicial.mes);
  const [anio, setAnio] = useState(inicial.anio);
  const [esArgentino, setEsArgentino] = useState<boolean | undefined>(undefined);
  const [emailMp, setEmailMp] = useState(emailMpInicial);
  const [error, setError] = useState<string | undefined>();
  const [enviando, setEnviando] = useState(false);

  // Rango razonable: hasta 100 años atrás. Más chico que eso en la UI
  // confunde (nadie espera opciones hasta 1900), pero no filtramos acá —
  // la validación de edad [18,55] la hace el backend al confirmar.
  const anios = useMemo(() => {
    const actual = new Date().getFullYear();
    const lista: string[] = [];
    for (let y = actual; y >= actual - 100; y -= 1) lista.push(String(y));
    return lista;
  }, []);

  const dias = useMemo(() => {
    const lista: string[] = [];
    for (let d = 1; d <= 31; d += 1) lista.push(String(d).padStart(2, '0'));
    return lista;
  }, []);

  function volver() {
    setError(undefined);
    if (paso === 'nacionalidad') setPaso('fecha');
    else if (paso === 'email') setPaso('nacionalidad');
  }

  function siguientePaso1(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    setError(undefined);
    const fechaIso = armarFecha(dia, mes, anio);
    if (!fechaIso) {
      setError('Elegí día, mes y año.');
      return;
    }
    setPaso('nacionalidad');
  }

  async function siguientePaso2(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    setError(undefined);
    if (esArgentino === undefined) {
      setError('Elegí una opción.');
      return;
    }
    const fechaIso = armarFecha(dia, mes, anio);
    if (!fechaIso) {
      // Defensa: no debería pasar — si pasó, volvemos al paso 1.
      setError('Volvé al paso anterior para corregir la fecha.');
      setPaso('fecha');
      return;
    }
    setEnviando(true);
    try {
      const res = await validarCobertura(leadId, { fechaNacimiento: fechaIso, esArgentino });
      if (res.ok) {
        setPaso('email');
      } else {
        onRechazado(res.motivo ?? 'desconocido');
      }
    } catch (err) {
      console.error('[ValidacionCoberturaModal] validar', err);
      setError('No pudimos validar tus datos. Reintentá en un momento.');
    } finally {
      setEnviando(false);
    }
  }

  function siguientePaso3(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    setError(undefined);
    const limpio = emailMp.trim();
    if (limpio === '') {
      setError('Ingresá tu email de Mercado Pago');
      return;
    }
    if (!/^\S+@\S+\.\S+$/.test(limpio)) {
      setError('Revisá el formato del email');
      return;
    }
    const fechaIso = armarFecha(dia, mes, anio);
    if (!fechaIso) return;
    onAprobado({ fechaNacimiento: fechaIso, emailMp: limpio });
  }

  const totalPasos = 3;
  const numeroPaso = paso === 'fecha' ? 1 : paso === 'nacionalidad' ? 2 : 3;

  const pregunta =
    paso === 'fecha'
      ? '¿Cuál es tu fecha de nacimiento?'
      : paso === 'nacionalidad'
        ? '¿Sos argentino?'
        : '¿Cuál es tu email de Mercado Pago?';

  // Estilo compartido para los <select> de día/mes/año. Mantiene la misma
  // altura (h-11) e identidad visual que `<Input>` para no romper la
  // consistencia del formulario.
  const claseSelect =
    'h-11 w-full rounded-campo border border-ink-200 bg-white px-3 text-base text-ink-900 transition-colors duration-200 ease-out-quart hover:border-ink-300 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-marca-500 disabled:cursor-not-allowed disabled:opacity-50';

  return (
    <RadixDialog.Root
      open
      onOpenChange={(abierto) => {
        if (!abierto && !enviando) onCerrar();
      }}
    >
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-ink-950/40 transition-opacity duration-200 ease-out-quart starting:opacity-0" />
        <RadixDialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-card bg-white shadow-flotante transition-[opacity,transform] duration-250 ease-out-expo starting:opacity-0 motion-safe:starting:scale-95 motion-reduce:transition-[opacity] max-h-[85dvh]">
          <RadixDialog.Close
            aria-label="Cerrar"
            disabled={enviando}
            className="absolute right-4 top-4 inline-flex size-8 cursor-pointer items-center justify-center rounded-pill text-ink-500 transition-colors duration-200 hover:bg-ink-100 hover:text-ink-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-marca-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X size={18} aria-hidden="true" />
          </RadixDialog.Close>

          {/* Header con separador inferior: bloque visual propio donde vive
              el icono, la pregunta y el contador de paso. La línea divisoria
              hace que el formulario de abajo lea como una sección distinta. */}
          <div className="flex flex-col items-center gap-3 border-b border-ink-100 px-6 pt-8 pb-6 text-center">
            <span className="inline-flex size-14 items-center justify-center rounded-pill bg-marca-50 text-marca-700">
              <ShieldCheck size={26} aria-hidden="true" />
            </span>
            <RadixDialog.Title className="font-display text-xl text-ink-950">
              {pregunta}
            </RadixDialog.Title>
            <RadixDialog.Description className="sr-only">
              Paso {numeroPaso} de {totalPasos}.
            </RadixDialog.Description>
            <span className="inline-flex items-center rounded-pill bg-ink-50 px-2.5 py-0.5 text-xs font-medium text-ink-600 ring-1 ring-ink-200">
              Paso {numeroPaso} de {totalPasos}
            </span>
          </div>

          {paso === 'fecha' ? (
            <form onSubmit={siguientePaso1} noValidate className="flex flex-col">
              {/* Cuerpo: grid asimétrico — Mes ocupa el doble que Día y Año
                  porque sus opciones ('Septiembre', 'Noviembre') son las
                  más largas y en 1fr quedaba cortado. */}
              <div className="flex flex-col gap-5 px-6 py-6">
                <div className="grid grid-cols-[1fr_2fr_1.2fr] gap-3">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="val-dia" className="text-xs font-medium text-ink-700">
                      Día
                    </label>
                    <select
                      id="val-dia"
                      value={dia}
                      onChange={(e) => {
                        setDia(e.target.value);
                        if (error) setError(undefined);
                      }}
                      className={claseSelect}
                    >
                      <option value="">Día</option>
                      {dias.map((d) => (
                        <option key={d} value={d}>{Number(d)}</option>
                      ))}
                    </select>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="val-mes" className="text-xs font-medium text-ink-700">
                      Mes
                    </label>
                    <select
                      id="val-mes"
                      value={mes}
                      onChange={(e) => {
                        setMes(e.target.value);
                        if (error) setError(undefined);
                      }}
                      className={claseSelect}
                    >
                      <option value="">Mes</option>
                      {MESES.map((nombre, idx) => (
                        <option key={nombre} value={String(idx + 1).padStart(2, '0')}>
                          {nombre}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="val-anio" className="text-xs font-medium text-ink-700">
                      Año
                    </label>
                    <select
                      id="val-anio"
                      value={anio}
                      onChange={(e) => {
                        setAnio(e.target.value);
                        if (error) setError(undefined);
                      }}
                      className={claseSelect}
                    >
                      <option value="">Año</option>
                      {anios.map((y) => (
                        <option key={y} value={y}>{y}</option>
                      ))}
                    </select>
                  </div>
                </div>
                {error ? (
                  <p role="alert" className="rounded-campo bg-danger-50 px-3 py-2 text-xs text-danger-700 ring-1 ring-danger-200">
                    {error}
                  </p>
                ) : null}
              </div>
              {/* Footer de acciones: separador superior + background sutil
                  para distinguir la zona de botones del formulario. */}
              <div className="flex flex-col gap-2 border-t border-ink-100 bg-ink-50/40 px-6 py-5">
                <Button type="submit" ancho="full" tamano="lg">
                  Siguiente
                </Button>
              </div>
            </form>
          ) : paso === 'nacionalidad' ? (
            <form onSubmit={siguientePaso2} noValidate className="flex flex-col">
              <div className="flex flex-col gap-5 px-6 py-6">
                <div className="flex gap-3">
                  {[
                    { label: 'Sí', valor: true },
                    { label: 'No', valor: false },
                  ].map((opcion) => {
                    const seleccionado = esArgentino === opcion.valor;
                    return (
                      <button
                        key={String(opcion.valor)}
                        type="button"
                        onClick={() => {
                          setEsArgentino(opcion.valor);
                          if (error) setError(undefined);
                        }}
                        aria-pressed={seleccionado}
                        className={
                          seleccionado
                            ? 'flex-1 cursor-pointer rounded-campo border-2 border-marca-600 bg-marca-50 px-4 py-3 text-sm font-semibold text-marca-800 transition-colors'
                            : 'flex-1 cursor-pointer rounded-campo border border-ink-200 bg-white px-4 py-3 text-sm font-medium text-ink-700 transition-colors hover:border-ink-300 hover:bg-ink-50'
                        }
                      >
                        {opcion.label}
                      </button>
                    );
                  })}
                </div>
                {error ? (
                  <p role="alert" className="rounded-campo bg-danger-50 px-3 py-2 text-xs text-danger-700 ring-1 ring-danger-200">
                    {error}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-col gap-2 border-t border-ink-100 bg-ink-50/40 px-6 py-5">
                <Button type="submit" ancho="full" tamano="lg" disabled={enviando}>
                  {enviando ? 'Validando…' : 'Siguiente'}
                </Button>
                <button
                  type="button"
                  onClick={volver}
                  disabled={enviando}
                  className="text-sm text-ink-500 underline-offset-2 hover:underline disabled:opacity-50"
                >
                  Volver
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={siguientePaso3} noValidate className="flex flex-col">
              <div className="flex flex-col gap-5 px-6 py-6">
                <div className="flex flex-col gap-1.5">
                  <Input
                    id="validacion-email-mp"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    autoFocus
                    placeholder="tu-email@example.com"
                    value={emailMp}
                    invalido={error !== undefined}
                    onChange={(evento) => {
                      setEmailMp(evento.target.value);
                      if (error) setError(undefined);
                    }}
                  />
                </div>
                {error ? (
                  <p role="alert" className="rounded-campo bg-danger-50 px-3 py-2 text-xs text-danger-700 ring-1 ring-danger-200">
                    {error}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-col gap-2 border-t border-ink-100 bg-ink-50/40 px-6 py-5">
                <Button type="submit" ancho="full" tamano="lg">
                  Continuar al pago
                </Button>
                <button
                  type="button"
                  onClick={volver}
                  className="text-sm text-ink-500 underline-offset-2 hover:underline"
                >
                  Volver
                </button>
              </div>
            </form>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
