import { useState } from 'react';
import { useNavigate } from 'react-router';
import { setSession, useSession } from '@/mock/session';
import { formatearFecha } from '@/features/cobertura/contrataciones';
import { finalizarBaja } from '@/lib/api';
import { clasesBoton } from '@/ui/Button';

/**
 * Aviso de cancelación: se muestra en /inicio, /planes y /coberturas para
 * que el usuario tenga la misma señal estés donde estés dentro del portal.
 *
 * Dos estados:
 *   1. `cancelRequestedAt` + `coberturaHasta` futura  → banner amarillo
 *      (la cobertura sigue corriendo hasta esa fecha).
 *   2. `cancelRequestedAt` + `coberturaHasta` pasada → bloque gris + CTA
 *      "Contratar de nuevo" (el usuario perdió acceso y hay que empezar
 *      de nuevo).
 *
 * Sin `cancelRequestedAt` → `null` (no renderiza nada). Reusable en
 * cualquier página del portal: cada caller decide dónde colocarlo.
 */
export function AvisoCancelacion() {
  const sesion = useSession();
  const navigate = useNavigate();
  const [finalizando, setFinalizando] = useState(false);
  const cancel = sesion.cancelRequestedAt;
  const hasta = sesion.coberturaHasta;
  if (!cancel || !hasta) return null;

  // Fecha "hoy" en zona Argentina (UTC-3, sin DST) → YYYY-MM-DD para comparar
  // contra `coberturaHasta` que es calendar date.
  const hoyISO = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const vigente = hasta >= hoyISO;

  if (vigente) {
    return (
      <div
        role="status"
        className="flex flex-col gap-1 rounded-card bg-warn-50 px-4 py-3 text-sm text-warn-700 ring-1 ring-warn-500/40"
      >
        <p className="font-medium">
          Baja pedida — mantenés cobertura hasta el {formatearFecha(hasta)}
        </p>
        <p className="text-warn-700/90">
          Después de esa fecha dejás de tener acceso a las prestaciones. Si cambiás de
          opinión, podés contratar de nuevo cuando quieras.
        </p>
      </div>
    );
  }

  // Cobertura vencida post-cancelación. CTA fuerte para re-contratar: antes
  // de ir a /planes, llamamos POST /finalizar-baja para resetear los flags
  // del lead (mp_status, preapproval_id, cancel_*, cobertura_hasta) así la
  // contratación nueva arranca limpia.
  async function onContratarDeNuevo() {
    if (finalizando) return;
    setFinalizando(true);
    try {
      if (sesion.leadId) {
        await finalizarBaja(sesion.leadId);
      }
      // Limpiamos los flags locales también — si no, el aviso seguiría
      // apareciendo hasta el próximo mount del PortalLayout.
      setSession({
        cancelRequestedAt: null,
        coberturaHasta: null,
        ordenes: [],
      });
      navigate('/planes');
    } catch (err) {
      console.error('[AvisoCancelacion] finalizarBaja error', err);
      // Fallback: aunque haya fallado el backend, dejamos al user avanzar
      // a /planes — el banner podría quedar fantasma una navegación, pero
      // es mejor UX que trabarlo acá.
      navigate('/planes');
    } finally {
      setFinalizando(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-3 rounded-card bg-ink-100 px-5 py-5 ring-1 ring-ink-200">
      <p className="text-sm font-medium text-ink-900">
        Tu cobertura venció el {formatearFecha(hasta)}
      </p>
      <p className="text-sm text-ink-600">
        Para volver a acceder a las prestaciones, podés contratar nuevamente el plan.
      </p>
      <button
        type="button"
        onClick={() => void onContratarDeNuevo()}
        disabled={finalizando}
        className={clasesBoton({ tamano: 'sm' })}
      >
        {finalizando ? 'Preparando…' : 'Contratar de nuevo'}
      </button>
    </div>
  );
}
