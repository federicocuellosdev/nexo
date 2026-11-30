import { ShieldAlert } from 'lucide-react';
import { Card } from '@/ui/Card';

interface BloqueadoProps {
  /** Motivo recibido del backend. Determina qué copy mostrar. */
  motivo?: 'edad' | 'nacionalidad' | 'ambos' | 'desconocido';
}

const MENSAJES: Record<NonNullable<BloqueadoProps['motivo']>, { titulo: string; detalle: string }> = {
  edad: {
    titulo: 'La cobertura no está disponible para tu edad',
    detalle: 'El plan Previnca Nexo se contrata entre los 18 y los 55 años.',
  },
  nacionalidad: {
    titulo: 'La cobertura está disponible solo para residentes argentinos',
    detalle: 'Hoy el plan Previnca Nexo se contrata únicamente con nacionalidad argentina.',
  },
  ambos: {
    titulo: 'No podemos ofrecerte esta cobertura',
    detalle: 'El plan Previnca Nexo se contrata entre los 18 y 55 años, y solo para residentes argentinos.',
  },
  desconocido: {
    titulo: 'No podemos ofrecerte esta cobertura',
    detalle: 'Si creés que es un error, escribinos y lo revisamos.',
  },
};

/**
 * Pantalla de bloqueo: usuario que no cumple los criterios de contratación
 * (edad 18-55, argentino) queda frenado acá. La UI es intencionalmente gris
 * (sin marca, sin CTAs activos) para comunicar que es un estado terminal, no
 * un paso más del onboarding.
 *
 * El motivo viene del backend (`leads.motivo_bloqueo`) o del response del
 * modal. El PortalLayout también fuerza este estado para cualquier lead con
 * `bloqueado=true` para que no puedan volver al flujo de pago por URL directa.
 */
export function Bloqueado({ motivo = 'desconocido' }: BloqueadoProps) {
  const copy = MENSAJES[motivo];
  return (
    <div className="mx-auto flex max-w-[560px] flex-col items-center gap-6 py-16 text-center text-ink-700 lg:py-24">
      <span className="inline-flex size-16 items-center justify-center rounded-pill bg-ink-100 text-ink-500">
        <ShieldAlert size={28} aria-hidden="true" />
      </span>

      <div className="flex flex-col gap-3">
        <h1 className="font-display text-3xl text-ink-800">{copy.titulo}</h1>
        <p className="text-base text-ink-600">{copy.detalle}</p>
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
