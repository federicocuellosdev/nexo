import { useMemo, useState, type ReactNode } from 'react';
import type { FormEvent } from 'react';
import * as RadixDialog from '@radix-ui/react-dialog';
import * as RadixSelect from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronUp, ShieldCheck, X } from 'lucide-react';
import { Input } from '@/ui/Input';
import { Button } from '@/ui/Button';
import { validarCobertura } from '@/lib/api';

export interface ValidacionCoberturaModalProps {
  leadId: string;
  fechaNacimientoInicial?: string;
  emailMpInicial?: string;
  onCerrar: () => void;
  onAprobado: (datos: { fechaNacimiento: string; emailMp: string }) => void;
  onRechazado: (motivo: 'edad' | 'nacionalidad' | 'ambos' | 'desconocido') => void;
}

type Paso = 'fecha' | 'nacionalidad' | 'email';

const MESES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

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
 * Dropdown con el look del design system — mismo h-11, borde ink-200, hover
 * ink-300 y focus marca-500 que `<Input>`. Usa Radix Select para evitar la UI
 * nativa del browser (que no se puede estilar y rompe el diseño del modal).
 */
interface SelectDesplegableProps {
  valor: string;
  onValor: (v: string) => void;
  placeholder: string;
  'aria-label'?: string;
  children: ReactNode;
}
function SelectDesplegable({ valor, onValor, placeholder, children, ...resto }: SelectDesplegableProps) {
  return (
    <RadixSelect.Root value={valor} onValueChange={onValor}>
      <RadixSelect.Trigger
        aria-label={resto['aria-label']}
        className="flex h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-campo border border-ink-200 bg-white px-3 text-base text-ink-900 transition-colors duration-200 ease-out-quart hover:border-ink-300 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-marca-500 data-[placeholder]:text-ink-400"
      >
        <RadixSelect.Value placeholder={placeholder} />
        <RadixSelect.Icon className="text-ink-500">
          <ChevronDown size={16} aria-hidden="true" />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          position="popper"
          sideOffset={6}
          className="z-[60] overflow-hidden rounded-card border border-ink-200 bg-white shadow-flotante"
        >
          <RadixSelect.ScrollUpButton className="flex h-6 cursor-default items-center justify-center bg-white text-ink-500">
            <ChevronUp size={14} aria-hidden="true" />
          </RadixSelect.ScrollUpButton>
          <RadixSelect.Viewport className="max-h-[260px] p-1">
            {children}
          </RadixSelect.Viewport>
          <RadixSelect.ScrollDownButton className="flex h-6 cursor-default items-center justify-center bg-white text-ink-500">
            <ChevronDown size={14} aria-hidden="true" />
          </RadixSelect.ScrollDownButton>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}

function ItemSelect({ value, children }: { value: string; children: ReactNode }) {
  return (
    <RadixSelect.Item
      value={value}
      className="relative flex cursor-pointer select-none items-center rounded-campo px-7 py-2 text-sm text-ink-900 outline-none data-[highlighted]:bg-marca-50 data-[highlighted]:text-marca-800 data-[state=checked]:font-semibold"
    >
      <RadixSelect.ItemText>{children}</RadixSelect.ItemText>
      <RadixSelect.ItemIndicator className="absolute left-2 inline-flex items-center justify-center">
        <Check size={14} aria-hidden="true" />
      </RadixSelect.ItemIndicator>
    </RadixSelect.Item>
  );
}

/**
 * Wizard pre-pago: 3 preguntas simples antes de generar la preapproval.
 *
 *   1. ¿Cuál es tu fecha de nacimiento?   — día/mes/año en selects custom.
 *   2. ¿Sos argentino?                    — sí/no.
 *   3. ¿Cuál es tu email de Mercado Pago? — solo si (1) y (2) aprueban.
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

  // Clase compartida para botones secundarios "Volver" alineados con el
  // primario. Mismo h-11 que el Button de design system.
  const claseSecundario =
    'inline-flex h-11 flex-1 cursor-pointer items-center justify-center rounded-pill border border-ink-200 bg-white px-5 text-base font-medium text-ink-700 transition-colors hover:border-ink-300 hover:bg-ink-50 disabled:cursor-not-allowed disabled:opacity-50';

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
              <div className="flex flex-col gap-5 px-6 py-6">
                <div className="grid grid-cols-[1fr_2fr_1.2fr] gap-3">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-ink-700">Día</label>
                    <SelectDesplegable valor={dia} onValor={(v) => { setDia(v); if (error) setError(undefined); }} placeholder="Día" aria-label="Día">
                      {dias.map((d) => <ItemSelect key={d} value={d}>{Number(d)}</ItemSelect>)}
                    </SelectDesplegable>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-ink-700">Mes</label>
                    <SelectDesplegable valor={mes} onValor={(v) => { setMes(v); if (error) setError(undefined); }} placeholder="Mes" aria-label="Mes">
                      {MESES.map((nombre, idx) => (
                        <ItemSelect key={nombre} value={String(idx + 1).padStart(2, '0')}>{nombre}</ItemSelect>
                      ))}
                    </SelectDesplegable>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-ink-700">Año</label>
                    <SelectDesplegable valor={anio} onValor={(v) => { setAnio(v); if (error) setError(undefined); }} placeholder="Año" aria-label="Año">
                      {anios.map((y) => <ItemSelect key={y} value={y}>{y}</ItemSelect>)}
                    </SelectDesplegable>
                  </div>
                </div>
                {error ? (
                  <p role="alert" className="rounded-campo bg-danger-50 px-3 py-2 text-xs text-danger-700 ring-1 ring-danger-200">
                    {error}
                  </p>
                ) : null}
              </div>
              <div className="flex gap-2 border-t border-ink-100 bg-ink-50/40 px-6 py-5">
                <Button type="submit" ancho="full" tamano="lg">Siguiente</Button>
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
              <div className="flex gap-2 border-t border-ink-100 bg-ink-50/40 px-6 py-5">
                <button type="button" onClick={volver} disabled={enviando} className={claseSecundario}>
                  Volver
                </button>
                <Button type="submit" ancho="full" tamano="lg" disabled={enviando}>
                  {enviando ? 'Validando…' : 'Siguiente'}
                </Button>
              </div>
            </form>
          ) : (
            <form onSubmit={siguientePaso3} noValidate className="flex flex-col">
              <div className="flex flex-col gap-5 px-6 py-6">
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
                {error ? (
                  <p role="alert" className="rounded-campo bg-danger-50 px-3 py-2 text-xs text-danger-700 ring-1 ring-danger-200">
                    {error}
                  </p>
                ) : null}
              </div>
              <div className="flex gap-2 border-t border-ink-100 bg-ink-50/40 px-6 py-5">
                <button type="button" onClick={volver} className={claseSecundario}>
                  Volver
                </button>
                <Button type="submit" ancho="full" tamano="lg">
                  Continuar al pago
                </Button>
              </div>
            </form>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
