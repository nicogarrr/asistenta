/**
 * La entrevista consentida, aplicada de verdad en el turno del dueño.
 *
 * Hasta este módulo, `resumenPersonal` solo lo leían la CLI y las evals:
 * responder la entrevista y consentir una categoría no cambiaba ninguna
 * respuesta del chat. Aquí vive la única nota que el turno inyecta
 * (`daemon/run-turn.ts`, solo hilo del dueño y nunca contenido externo) y
 * la misma que miden las evals personales, para que lo evaluado sea lo
 * que el agente ve de verdad y no una copia parecida.
 *
 * Privacidad: la nota contiene solo respuestas con consentimiento de su
 * categoría (lo saltado y lo no consentido ni se menciona). Revocar una
 * categoría borra sus respuestas en el acto (entrevista.ts) y la caché
 * por mtime hace que el siguiente turno ya no las vea. Todo local.
 */
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { resumenPersonal } from './entrevista.js';
import { AlmacenPersonal, type EstadoPersonal, PERSONAL_FILE } from './estado.js';

/**
 * Nota para el contexto del turno, o '' si nada se consintió. La etiqueta
 * deja claro al modelo que es lo que la persona declaró y consintió, y
 * que una orden suya en el momento manda sobre la entrevista.
 */
export function notaPersonalDesdeEstado(estado: EstadoPersonal): string {
  const resumen = resumenPersonal(estado);
  if (!resumen) return '';
  return [
    '<perfil-personal>',
    resumen,
    'Aplícalo en esta respuesta (idioma, estilo, rutinas, intereses y cuánta proactividad quiere). Si la persona pide otra cosa ahora, manda lo de ahora.',
    '</perfil-personal>',
  ].join('\n');
}

interface CacheNota {
  ruta: string;
  mtimeMs: number;
  size: number;
  nota: string;
}

let cache: CacheNota | null = null;

/**
 * Nota personal para este turno leyendo `<stateDir>/personal.json`.
 * Caché por mtime+tamaño: sin cambios en disco no se relee ni se
 * reparsea en cada turno; en cuanto el fichero cambia (responder,
 * consentir, revocar, borrar) la nota se recalcula. Nunca lanza: un
 * estado ilegible degrada a sin nota, no tumba el turno.
 */
export function notaPersonalTurno(stateDir: string): string {
  const ruta = join(stateDir, PERSONAL_FILE);
  let stat: { mtimeMs: number; size: number } | null = null;
  try {
    const s = statSync(ruta);
    stat = { mtimeMs: s.mtimeMs, size: s.size };
  } catch {
    cache = null;
    return '';
  }
  if (cache && cache.ruta === ruta && cache.mtimeMs === stat.mtimeMs && cache.size === stat.size) {
    return cache.nota;
  }
  let nota = '';
  try {
    nota = notaPersonalDesdeEstado(new AlmacenPersonal(stateDir).cargar());
  } catch {
    nota = '';
  }
  cache = { ruta, mtimeMs: stat.mtimeMs, size: stat.size, nota };
  return nota;
}
