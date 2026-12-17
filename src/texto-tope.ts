/**
 * Lectura acotada de un fichero de texto del dueño: nunca lee más de `maxBytes`
 * (más 4 de margen para no partir un carácter) aunque el fichero pese gigas.
 */
import { closeSync, openSync, readSync, statSync } from 'node:fs';

export interface TextoAcotado {
  /** Texto ya recortado a `maxBytes` bytes UTF-8 como mucho, sin carácter partido. */
  text: string;
  /** Tamaño real del fichero en bytes. */
  bytes: number;
  truncated: boolean;
}

/** Recorta a `maxBytes` bytes UTF-8 sin dejar un carácter a medias. */
export function recortarBytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  // 0b10xxxxxx es continuación: retrocede hasta el inicio del carácter cortado.
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8').trimEnd();
}

/** null si no existe, no es fichero o no se puede leer. */
export function leerAcotado(file: string, maxBytes: number): TextoAcotado | null {
  try {
    const st = statSync(file);
    if (!st.isFile()) return null;
    const fd = openSync(file, 'r');
    try {
      const want = Math.min(st.size, maxBytes + 4);
      const buf = Buffer.alloc(want);
      const n = readSync(fd, buf, 0, want, 0);
      const raw = buf.subarray(0, n).toString('utf8');
      return {
        text: recortarBytes(raw.replace(/^\uFEFF/, ''), maxBytes),
        bytes: st.size,
        truncated: st.size > maxBytes,
      };
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}
