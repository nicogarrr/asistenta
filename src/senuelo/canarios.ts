/**
 * Canarios del señuelo: claves falsas que solo existen dentro de las respuestas del señuelo.
 * Si alguien las presenta (cabecera o URL), es que leyó el señuelo: es una alarma.
 * Un canario NUNCA autoriza nada: el señuelo responde igual lo presente o no.
 */
import { createHash } from 'node:crypto';

export const PREFIJO_CANARIO = 'pa-canary-';
const LARGO = 12;
const PATRON = new RegExp(`${PREFIJO_CANARIO}[0-9a-f]{${LARGO}}`);

/** Canario de una ruta: igual siempre para la misma ruta. */
export function canarioPara(ruta: string): string {
  const h = createHash('sha256')
    .update(`canario|${ruta.slice(0, 200)}`)
    .digest('hex');
  return `${PREFIJO_CANARIO}${h.slice(0, LARGO)}`;
}

/** Primer canario que aparece en el texto, o null. */
export function buscaCanario(texto: string | undefined): string | null {
  if (!texto) return null;
  return PATRON.exec(texto)?.[0] ?? null;
}

export interface EventoSenuelo {
  tipo: 'canario';
  canario: string;
  ruta: string;
  ip: string;
}
