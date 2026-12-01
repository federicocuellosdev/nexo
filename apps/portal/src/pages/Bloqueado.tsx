import { ShieldAlert } from 'lucide-react';

interface BloqueadoProps {
  motivo?: 'edad' | 'nacionalidad' | 'ambos' | 'desconocido';
}

/**
 * Pantalla terminal cuando el lead no pasa las reglas de contratación.
 * Copy minimalista: un titular corto, sin exponer el motivo exacto, con un
 * único link de contacto. El PortalLayout además fuerza este estado en
 * cualquier ruta cuando `sesion.bloqueado=true`.
 */
export function Bloqueado(_props: BloqueadoProps) {
  return (
    <div className="mx-auto flex max-w-[480px] flex-col items-center gap-5 py-20 text-center lg:py-28">
      <span className="inline-flex size-14 items-center justify-center rounded-pill bg-ink-100 text-ink-500">
        <ShieldAlert size={24} aria-hidden="true" />
      </span>
      <h1 className="font-display text-2xl text-ink-800">
        No podemos ofrecerte esta cobertura
      </h1>
      <p className="text-sm text-ink-600">
        Si creés que es un error, escribinos a{' '}
        <a
          href="mailto:atencion@previncasalud.com.ar"
          className="font-medium text-ink-700 underline underline-offset-2 hover:text-ink-900"
        >
          atencion@previncasalud.com.ar
        </a>
        .
      </p>
    </div>
  );
}
