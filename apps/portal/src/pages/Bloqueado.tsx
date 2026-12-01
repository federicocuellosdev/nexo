import { ShieldAlert } from 'lucide-react';
import { Card } from '@/ui/Card';

interface BloqueadoProps {
  /** Motivo recibido del backend (edad/nacionalidad/ambos). Hoy no se usa en
   *  el copy visible (mensaje único), pero se mantiene en la prop por si en
   *  el futuro Previnca pide mensajes diferenciados. */
  motivo?: 'edad' | 'nacionalidad' | 'ambos' | 'desconocido';
}

/**
 * Pantalla de bloqueo: usuario que no cumple los criterios de contratación
 * (reglas pre-pago) queda frenado acá. Copy único y genérico — intencional:
 * no detallamos el motivo para no exponer la regla (edad [18,55] + argentino)
 * y evitar que alguien re-intente adivinando valores.
 *
 * UI gris (sin marca, sin CTAs activos) para comunicar que es estado terminal.
 * El PortalLayout además fuerza este estado en cualquier ruta cuando
 * `sesion.bloqueado=true`, para que no se vuelva al flujo de pago por URL
 * directa.
 */
export function Bloqueado(_props: BloqueadoProps) {
  return (
    <div className="mx-auto flex max-w-[560px] flex-col items-center gap-6 py-16 text-center text-ink-700 lg:py-24">
      <span className="inline-flex size-16 items-center justify-center rounded-pill bg-ink-100 text-ink-500">
        <ShieldAlert size={28} aria-hidden="true" />
      </span>

      <div className="flex flex-col gap-3">
        <h1 className="font-display text-3xl text-ink-800">No podemos ofrecerte esta cobertura</h1>
        <p className="text-base text-ink-600">
          Los datos que ingresaste no cumplen con los requisitos de contratación
          vigentes. Si creés que es un error, escribinos y lo revisamos.
        </p>
      </div>

      <Card className="w-full bg-ink-50 ring-ink-200 text-left">
        <p className="text-sm text-ink-600">
          Cualquier consulta sobre tu caso podés escribirnos a{' '}
          <a
            href="mailto:atencion@previncasalud.com.ar"
            className="font-medium text-ink-700 underline underline-offset-2 hover:text-ink-900"
          >
            atencion@previncasalud.com.ar
          </a>
          {' '}y te vamos a responder.
        </p>
      </Card>
    </div>
  );
}
