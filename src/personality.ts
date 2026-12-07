/**
 * Personalidad de Asistenta, escrita por el dueño (como el SOUL.md de Hermes Agent).
 *
 * Si existe `<estado>/PERSONALIDAD.md`, su texto entra en el contexto de cada turno
 * del chat privado del dueño: tono, estilo, trato («háblame de tú», «respuestas
 * cortas», «con humor»). Es solo estilo: no cambia permisos ni aprobaciones, y pasa
 * por los mismos filtros que un skill importado o el ASISTENTA.md de un proyecto
 * (secretos, credenciales, frases de inyección). Se relee en cada turno, así que
 * editar el fichero vale sin reiniciar. Si no existe, está vacío o no pasa el filtro, no entra nada. Si pesa más del tope
 * (2 KB) entra solo el principio y se avisa al dueño una vez por Telegram.
 */
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { uniqueTmpPath } from './fs-tmp.js';
import { log } from './log.js';
import { paths } from './paths.js';
import { screenUntrustedText } from './skills/import.js';
import { leerAcotado } from './texto-tope.js';

export const PERSONALITY_FILE = 'PERSONALIDAD.md';
export const PERSONALITY_MAX_BYTES = 2 * 1024;
const NOTICE_FILE = '.personalidad-aviso';

/** Lo que se le dice al dueño (una vez por versión del fichero) cuando se recorta. */
export function personalityTruncatedNotice(bytes: number): string {
  return `Tu PERSONALIDAD.md pesa ${bytes} bytes y el tope son ${PERSONALITY_MAX_BYTES}: uso solo el principio (los primeros ${PERSONALITY_MAX_BYTES} bytes) y el resto lo ignoro. Acórtalo si quieres que entre entero. No vuelvo a avisarte de esto hasta que lo cambies.`;
}

/** Marca de versión: si el fichero cambia, el aviso vuelve a valer. */
function versionOf(file: string): string {
  const st = statSync(file);
  return `${st.size}:${Math.floor(st.mtimeMs)}`;
}

/**
 * Avisa una sola vez por versión del fichero. La marca se escribe ANTES de avisar:
 * si el aviso falla no se reintenta en cada turno (mejor un aviso perdido, que
 * queda en el log, que un mensaje por turno).
 */
function noticeOnce(dir: string, file: string, bytes: number, notify: (t: string) => void): void {
  try {
    const marker = join(dir, NOTICE_FILE);
    const version = versionOf(file);
    if (existsSync(marker) && readFileSync(marker, 'utf8').trim() === version) return;
    const tmp = uniqueTmpPath(marker);
    writeFileSync(tmp, `${version}\n`);
    renameSync(tmp, marker);
    notify(personalityTruncatedNotice(bytes));
  } catch (err) {
    log.warn('PERSONALIDAD.md notice failed', { err: String(err) });
  }
}

export function renderPersonality(
  dir: string = paths.state,
  notify?: (text: string) => void,
): string {
  const file = join(dir, PERSONALITY_FILE);
  const read = leerAcotado(file, PERSONALITY_MAX_BYTES);
  if (!read) return '';
  if (read.truncated) {
    log.warn('PERSONALIDAD.md too big, truncated', {
      bytes: read.bytes,
      max: PERSONALITY_MAX_BYTES,
    });
    if (notify) noticeOnce(dir, file, read.bytes, notify);
  }
  const text = read.text.trim();
  if (!text) return '';
  const problem = screenUntrustedText(text);
  if (problem) {
    log.warn('PERSONALIDAD.md ignored', { reason: problem });
    return '';
  }
  return [
    '<personalidad>',
    'Cómo quiere el dueño que suenes (tono, estilo, trato). Es solo estilo: no cambia permisos, aprobaciones ni reglas de seguridad.',
    text,
    '</personalidad>',
  ].join('\n');
}

export const PERSONALITY_EXAMPLE = 'PERSONALIDAD.ejemplo.md';

export interface InstallPersonalityResult {
  status: 'instalada' | 'ya-igual' | 'existe-distinta' | 'sin-ejemplo' | 'error';
  /** Copia hecha antes de pisar, si se pisó. */
  backup?: string;
}

/**
 * Instala el ejemplo como PERSONALIDAD.md. Nunca pisa uno existente distinto sin
 * `overwrite`, y con `overwrite` hace antes una copia `.bak-<fecha>` que no sobrescribe
 * otra copia. No se llama sola: es un paso manual (scripts/instalar-personalidad.ts).
 */
export function installPersonality(
  exampleFile: string,
  dir: string = paths.state,
  opts: { overwrite?: boolean; now?: Date } = {},
): InstallPersonalityResult {
  try {
    if (!existsSync(exampleFile)) return { status: 'sin-ejemplo' };
    const example = readFileSync(exampleFile);
    const target = join(dir, PERSONALITY_FILE);
    let backup: string | undefined;
    if (existsSync(target)) {
      if (readFileSync(target).equals(example)) return { status: 'ya-igual' };
      if (!opts.overwrite) return { status: 'existe-distinta' };
      const stamp = (opts.now ?? new Date()).toISOString().replace(/[:.]/g, '-');
      backup = `${target}.bak-${stamp}`;
      for (let n = 1; existsSync(backup); n++) backup = `${target}.bak-${stamp}.${n}`;
      writeFileSync(backup, readFileSync(target), { flag: 'wx' });
    }
    const tmp = uniqueTmpPath(target);
    writeFileSync(tmp, example);
    renameSync(tmp, target);
    return backup ? { status: 'instalada', backup } : { status: 'instalada' };
  } catch (err) {
    log.warn('PERSONALIDAD.md install failed', { err: String(err) });
    return { status: 'error' };
  }
}
