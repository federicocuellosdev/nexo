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
  onCerrar: () => void;
  onAprobado: (fechaNacimiento: string) => void;
  onRechazado: (motivo: 'edad' | 'nacionalidad' | 'ambos' | 'desconocido') => void;
}

/**
 * Gate pre-pago (nueva regla de negocio, nov 2026): antes de generar la
 * suscripción en MP el usuario tiene que confirmar fecha de nacimiento y
 * nacionalidad. Reglas:
 *   - Edad: 18 ≤ edad ≤ 55 (inclusive)
 *   - Nacionalidad: argentino (sí)
 *
 * El modal POST contra `/api/leads/:id/validacion-cobertura`. Si aprueba,
 * dispara `onAprobado(fechaNacimiento)` — el caller sigue al checkout. Si
 * rechaza, dispara `onRechazado(motivo)` — el caller redirige a /bloqueado.
 *
 * El backend es la fuente de verdad: calcula edad y persiste bloqueo +
 * lista_negra. El modal no asume nada: lee `ok` y `motivo` del response.
 */
export function ValidacionCoberturaModal({
  leadId,
  fechaNacimientoInicial = '',
  onCerrar,
  onAprobado,
  onRechazado,
}: ValidacionCoberturaModalProps) {
  const [fechaNacimiento, setFechaNacimiento] = useState(fechaNacimientoInicial);
  const [esArgentino, setEsArgentino] = useState<boolean | undefined>(undefined);
  const [error, setError] = useState<string | undefined>();
  const [enviando, setEnviando] = useState(false);

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    setError(undefined);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaNacimiento)) {
      setError('Ingresá tu fecha de nacimiento');
      return;
    }
    if (esArgentino === undefined) {
      setError('Seleccioná si sos argentino');
      return;
    }

    setEnviando(true);
    try {
      const res = await validarCobertura(leadId, { fechaNacimiento, esArgentino });
      if (res.ok) {
        onAprobado(fechaNacimiento);
      } else {
        onRechazado(res.motivo ?? 'desconocido');
      }
    } catch (err) {
      console.error('[ValidacionCoberturaModal]', err);
      setError('No pudimos validar tus datos. Reintentá en un momento.');
    } finally {
      setEnviando(false);
    }
  }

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

          <form onSubmit={enviar} noValidate className="flex flex-col gap-5">
            <div className="flex flex-col items-center gap-3 text-center">
              <span className="inline-flex size-14 items-center justify-center rounded-pill bg-marca-50 text-marca-700">
                <ShieldCheck size={26} aria-hidden="true" />
              </span>
              <RadixDialog.Title className="font-display text-xl text-ink-950">
                Antes de continuar
              </RadixDialog.Title>
              <RadixDialog.Description className="text-sm text-ink-600">
                Confirmamos algunos datos para habilitar tu cobertura.
              </RadixDialog.Description>
            </div>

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

            <Button type="submit" ancho="full" tamano="lg" disabled={enviando}>
              {enviando ? 'Validando…' : 'Continuar'}
            </Button>
          </form>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
