import { useState } from 'react';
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

/**
 * Wizard pre-pago (reglas de negocio, nov 2026): antes de generar la
 * suscripción en MP el usuario pasa por 3 pasos en un mismo popup:
 *
 *   1. Fecha de nacimiento.
 *   2. Nacionalidad (argentino sí/no).
 *   3. Email de MercadoPago — SOLO si (1) y (2) aprueban edad [18,55] +
 *      argentino=sí. Si falla, el modal cierra y el caller redirige a
 *      /bloqueado con el motivo que devolvió el backend.
 *
 * Validación: POST /api/leads/:id/validacion-cobertura con fecha +
 * nacionalidad. Backend es fuente de verdad (calcula edad y persiste
 * bloqueo + lista_negra). El paso 3 solo captura el email y arma el
 * payload final — NO llama a MP acá; el caller dispara crearSuscripcion.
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
  const [fechaNacimiento, setFechaNacimiento] = useState(fechaNacimientoInicial);
  const [esArgentino, setEsArgentino] = useState<boolean | undefined>(undefined);
  const [emailMp, setEmailMp] = useState(emailMpInicial);
  const [error, setError] = useState<string | undefined>();
  const [enviando, setEnviando] = useState(false);

  function volver() {
    setError(undefined);
    if (paso === 'nacionalidad') setPaso('fecha');
    else if (paso === 'email') setPaso('nacionalidad');
  }

  function siguientePaso1(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    setError(undefined);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaNacimiento)) {
      setError('Ingresá tu fecha de nacimiento');
      return;
    }
    setPaso('nacionalidad');
  }

  // Paso 2: dispara la validación en el backend. Si aprueba, salta al paso
  // 3; si no, el caller se encarga de redirigir a /bloqueado.
  async function siguientePaso2(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    setError(undefined);
    if (esArgentino === undefined) {
      setError('Seleccioná si sos argentino');
      return;
    }
    setEnviando(true);
    try {
      const res = await validarCobertura(leadId, { fechaNacimiento, esArgentino });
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
    onAprobado({ fechaNacimiento, emailMp: limpio });
  }

  const totalPasos = 3;
  const numeroPaso = paso === 'fecha' ? 1 : paso === 'nacionalidad' ? 2 : 3;

  return (
    <RadixDialog.Root
      open
      onOpenChange={(abierto) => {
        if (!abierto && !enviando) onCerrar();
      }}
    >
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-ink-950/40 transition-opacity duration-200 ease-out-quart starting:opacity-0" />
        <RadixDialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-card bg-white p-6 shadow-flotante transition-[opacity,transform] duration-250 ease-out-expo starting:opacity-0 motion-safe:starting:scale-95 motion-reduce:transition-[opacity] max-h-[85dvh]">
          <RadixDialog.Close
            aria-label="Cerrar"
            disabled={enviando}
            className="absolute right-4 top-4 inline-flex size-8 cursor-pointer items-center justify-center rounded-pill text-ink-500 transition-colors duration-200 hover:bg-ink-100 hover:text-ink-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-marca-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X size={18} aria-hidden="true" />
          </RadixDialog.Close>

          <div className="mb-5 flex flex-col items-center gap-3 text-center">
            <span className="inline-flex size-14 items-center justify-center rounded-pill bg-marca-50 text-marca-700">
              <ShieldCheck size={26} aria-hidden="true" />
            </span>
            <RadixDialog.Title className="font-display text-xl text-ink-950">
              {paso === 'email' ? 'Pagar con Mercado Pago' : 'Antes de continuar'}
            </RadixDialog.Title>
            <RadixDialog.Description className="text-sm text-ink-600">
              {paso === 'fecha'
                ? 'Primero necesitamos tu fecha de nacimiento.'
                : paso === 'nacionalidad'
                  ? 'Ahora, contanos tu nacionalidad.'
                  : 'Brindanos el email asociado a tu cuenta de Mercado Pago para generar la suscripción.'}
            </RadixDialog.Description>
            <p className="text-xs text-ink-500">
              Paso {numeroPaso} de {totalPasos}
            </p>
          </div>

          {paso === 'fecha' ? (
            <form onSubmit={siguientePaso1} noValidate className="flex flex-col gap-5">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="validacion-fecha-nacimiento" className="text-sm font-medium text-ink-900">
                  Fecha de nacimiento
                </label>
                <Input
                  id="validacion-fecha-nacimiento"
                  type="date"
                  autoFocus
                  value={fechaNacimiento}
                  onChange={(evento) => {
                    setFechaNacimiento(evento.target.value);
                    if (error) setError(undefined);
                  }}
                  max={new Date().toISOString().slice(0, 10)}
                />
              </div>
              {error ? (
                <p role="alert" className="rounded-campo bg-danger-50 px-3 py-2 text-xs text-danger-700 ring-1 ring-danger-200">
                  {error}
                </p>
              ) : null}
              <Button type="submit" ancho="full" tamano="lg">
                Siguiente
              </Button>
            </form>
          ) : paso === 'nacionalidad' ? (
            <form onSubmit={siguientePaso2} noValidate className="flex flex-col gap-5">
              <fieldset className="flex flex-col gap-2">
                <legend className="text-sm font-medium text-ink-900">¿Sos argentino?</legend>
                <div className="flex gap-2">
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
              </fieldset>
              {error ? (
                <p role="alert" className="rounded-campo bg-danger-50 px-3 py-2 text-xs text-danger-700 ring-1 ring-danger-200">
                  {error}
                </p>
              ) : null}
              <div className="flex flex-col gap-2">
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
            <form onSubmit={siguientePaso3} noValidate className="flex flex-col gap-5">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="validacion-email-mp" className="text-sm font-medium text-ink-900">
                  Email de Mercado Pago
                </label>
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
              <div className="flex flex-col gap-2">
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
