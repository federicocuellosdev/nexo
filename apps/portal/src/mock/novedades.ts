import type { LucideIcon } from 'lucide-react';
import { Glasses, Gift, Stethoscope } from 'lucide-react';
import type { Tono } from '@/ui/tipos';

export interface Novedad {
  id: string;
  titulo: string;
  texto: string;
  icono: LucideIcon;
  tono: Tono;
  /** Acción opcional que el consumidor resuelve (p.ej. abrir diálogo de
   *  invitación). Si está, la novedad renderiza un botón al lado del icono. */
  cta?: { label: string; action: 'invitar' };
}

/** Contenido ficticio de demostración. A futuro se personaliza por perfil. */
export const NOVEDADES: Novedad[] = [
  {
    id: 'optica',
    titulo: 'Tu par de anteojos al año',
    texto: 'Retiralos en cualquiera de las 4 sucursales de Rosario Visión con tu credencial.',
    icono: Glasses,
    tono: 'marca',
  },
  {
    id: 'doc24',
    titulo: 'Telemedicina 24 horas',
    texto: 'Teleconsulta médica sin cargo desde la app de Doc24, sin turno previo.',
    icono: Stethoscope,
    tono: 'ok',
  },
  {
    id: 'referidos',
    titulo: 'Traé a alguien y ganás',
    texto: 'Programa de referidos en preparación. Te avisamos cuando esté disponible.',
    icono: Gift,
    tono: 'warn',
    cta: { label: '+ Invitar', action: 'invitar' },
  },
];
