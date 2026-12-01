import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { setSession, useSession, type TipoItem } from '@/mock/session';
import { ApiError, crearSuscripcion } from '@/lib/api';
import { DialogoEmailMercadoPago } from '@/features/pago/DialogoEmailMercadoPago';
import { ValidacionCoberturaModal } from '@/features/pago/ValidacionCoberturaModal';

export interface ItemAContratar {
  tipo: TipoItem;
  id: string;
  nombre: string;
  monto: number;
}

/**
 * Flujo de inicio de pago unificado (/inicio PlanPendienteCard, /planes
 * grilla PlanCard, /pago botón "Pagar con MP"). Encapsula:
 *
 *   - Guard de bloqueo → `/bloqueado` si el lead está marcado.
 *   - Modal wizard (3 pasos: fecha + nacionalidad + email MP) si
 *     `validacionCoberturaOk` es falso.
 *   - Popup email MP si ya validó pero no tiene email cargado.
 *   - POST /subscriptions + redirect a MP checkout.
 *
 * Callers consumen `{ iniciarPago(item), modales }` y no se ocupan
 * del estado interno. Evita duplicar la lógica en 3 pantallas y garantiza
 * que la validación nueva aplique uniformemente.
 */
export function usePagoFlow(): {
  iniciarPago: (item: ItemAContratar) => void;
  iniciando: boolean;
  modales: ReactNode;
} {
  const sesion = useSession();
  const navigate = useNavigate();
  const [itemPendiente, setItemPendiente] = useState<ItemAContratar | null>(null);
  const [validando, setValidando] = useState(false);
  const [pidiendoEmail, setPidiendoEmail] = useState(false);
  const [generando, setGenerando] = useState(false);

  async function irAlCheckout(item: ItemAContratar, emailMp: string) {
    setGenerando(true);
    try {
      const { preapprovalId, initPoint } = await crearSuscripcion({
        planId: item.id,
        planNombre: item.nombre,
        monto: item.monto,
        emailMp,
        leadId: sesion.leadId,
      });
      window.open(initPoint, '_blank', 'noopener,noreferrer');
      setSession({
        pagoPendiente: {
          preapprovalId,
          tipo: item.tipo,
          itemId: item.id,
          nombre: item.nombre,
          monto: item.monto,
          emailMp,
          checkoutUrl: initPoint,
        },
      });
      navigate('/pago');
    } catch (err) {
      console.warn('[usePagoFlow] crearSuscripcion fallo', err);
      // 403 validacion_requerida: sessionStorage stale (admin reseteó el
      // lead). Abrimos el wizard con el item que iba a contratar.
      if (err instanceof ApiError && err.cuerpo?.error === 'validacion_requerida') {
        setSession({ validacionCoberturaOk: undefined });
        setValidando(true);
        return;
      }
      if (err instanceof ApiError && err.cuerpo?.error === 'lead_bloqueado') {
        setSession({ bloqueado: true });
        navigate('/bloqueado');
        return;
      }
      // Fallback silencioso: caemos a /pago para que el usuario vea el
      // estado actual sin bloqueo.
      navigate('/pago');
    } finally {
      setGenerando(false);
    }
  }

  function iniciarPago(item: ItemAContratar) {
    if (sesion.bloqueado) {
      navigate('/bloqueado');
      return;
    }
    // Validación pendiente → wizard (incluye fecha + nacionalidad + email).
    if (sesion.leadId && !sesion.validacionCoberturaOk) {
      setItemPendiente(item);
      setValidando(true);
      return;
    }
    // Ya validó y tiene email → directo al checkout.
    if (sesion.emailPago) {
      void irAlCheckout(item, sesion.emailPago);
      return;
    }
    // Ya validó pero falta email → popup corto.
    setItemPendiente(item);
    setPidiendoEmail(true);
  }

  const modales = (
    <>
      {pidiendoEmail && itemPendiente ? (
        <DialogoEmailMercadoPago
          onCerrar={() => setPidiendoEmail(false)}
          onConfirmar={(email) => {
            setSession({ emailPago: email });
            setPidiendoEmail(false);
            const item = itemPendiente;
            void irAlCheckout(item, email);
          }}
        />
      ) : null}

      {validando && itemPendiente && sesion.leadId ? (
        <ValidacionCoberturaModal
          leadId={sesion.leadId}
          emailMpInicial={sesion.emailPago ?? ''}
          onCerrar={() => setValidando(false)}
          onAprobado={({ emailMp }) => {
            setValidando(false);
            setSession({ validacionCoberturaOk: true, emailPago: emailMp });
            const item = itemPendiente;
            void irAlCheckout(item, emailMp);
          }}
          onRechazado={(motivo) => {
            setValidando(false);
            setSession({ bloqueado: true, motivoBloqueo: motivo });
            navigate('/bloqueado');
          }}
        />
      ) : null}
    </>
  );

  return { iniciarPago, iniciando: generando, modales };
}
