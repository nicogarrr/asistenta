/**
 * Ficheros del navegador: descargas acotadas y subidas cercadas.
 *
 * Descargar: el nombre lo propone la página (tercero no confiable), así que
 * nunca se usa tal cual como ruta: se queda el nombre base, sin separadores,
 * sin caracteres de control, sin punto inicial y con tope de longitud. Los
 * ejecutables y scripts no se guardan: un trámite baja un PDF, no un .exe, y
 * dejar un ejecutable en disco por un clic es justo lo que un sitio hostil
 * querría. El destino es siempre la carpeta de descargas de Asistenta, nunca
 * una ruta que dé el modelo.
 *
 * Subir: la misma cerca que los adjuntos de correo (`mirarAdjunto`):
 * Documentos/Escritorio/Descargas o lo creado por Asistenta; nada oculto,
 * nada de claves/bóvedas, nada del estado interno. Y lo que se aprobó es lo
 * que sube: si el fichero cambió desde la pregunta de aprobación (la foto
 * que guarda `lineasAdjuntos`), no sube nada.
 */
import { basename } from 'node:path';
import { adjuntoComoAprobado, lineasAdjuntos, mirarAdjunto } from '../mail/adjuntos.js';

export const DOWNLOAD_MAX_BYTES = 50 * 1024 * 1024;
export const UPLOAD_MAX_BYTES = 50 * 1024 * 1024;

/** Extensiones que nunca se guardan desde una página. */
const BLOCKED_DOWNLOAD =
  /\.(?:exe|msi|com|scr|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|jar|apk|dmg|pkg|deb|rpm|sh|bash|zsh|dll|sys|reg|lnk|url|scf|gadget|application|xbap|ins|isp|cpl|msc|msp|mst|pif|run|bin|elf|so|dylib)$/i;

/**
 * Nombre seguro para guardar una descarga, o null si no se debe guardar
 * (ejecutable/script o nombre inutilizable).
 */
export function safeDownloadName(suggested: string): string | null {
  // El nombre puede venir con ruta de otro sistema («..\..\x.pdf», «/etc/x»).
  const base = basename(suggested.replace(/\\/g, '/'));
  const clean = base
    // Caracteres de control, invisibles y los que Windows prohíbe en nombres.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: quitarlos es justo el trabajo
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\ufeff<>:"|?*]/g, '')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim();
  if (!clean || clean === '.' || clean === '..') return null;
  if (BLOCKED_DOWNLOAD.test(clean)) return null;
  // Doble extensión («factura.pdf.exe» ya cae arriba; «factura.exe.pdf» es un
  // PDF con nombre engañoso: se renombra para que no parezca otra cosa).
  const name = clean.replace(/\.(exe|msi|bat|cmd|ps1|scr|com|jar|sh)\./i, '-$1.');
  if (name.length <= 120) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot, dot + 16) : '';
  return `${name.slice(0, 120 - ext.length)}${ext}`;
}

export type UploadCheck =
  | { ok: true; name: string; path: string; size: number }
  | { ok: false; why: string };

/**
 * ¿Puede subir este fichero? Misma cerca que el correo + tope de tamaño.
 * No lee el contenido: solo mira dónde está y cuánto pesa.
 */
export function checkUpload(ref: string): UploadCheck {
  const seen = mirarAdjunto(ref);
  if (!seen.ok) return { ok: false, why: seen.why };
  if (seen.size > UPLOAD_MAX_BYTES) {
    return {
      ok: false,
      why: `pesa ${Math.round(seen.size / (1024 * 1024))} MB y el tope para subir es ${UPLOAD_MAX_BYTES / (1024 * 1024)} MB`,
    };
  }
  return { ok: true, name: seen.name, path: seen.path, size: seen.size };
}

/**
 * La línea que ve Nico en la pregunta de aprobación de una subida, con la
 * foto (tamaño+fecha) que luego se contrasta antes de subir. Reutiliza la
 * de adjuntos de correo para que la cerca y el texto no puedan divergir.
 */
export function uploadApprovalLine(ref: string): string {
  return lineasAdjuntos([ref]);
}

/**
 * Contraste anti-cambio: gasta la foto de la aprobación y exige que el
 * fichero siga siendo el enseñado (tamaño y fecha). Sin aprobación previa
 * no hay subida: la herramienta no se salta la pregunta llamándose directa.
 */
export function uploadStillAsApproved(ref: string): UploadCheck {
  const seen = adjuntoComoAprobado(ref);
  if (!seen.ok) return { ok: false, why: seen.why };
  if (seen.size > UPLOAD_MAX_BYTES) {
    return {
      ok: false,
      why: `pesa más del tope de ${UPLOAD_MAX_BYTES / (1024 * 1024)} MB para subir`,
    };
  }
  return { ok: true, name: seen.name, path: seen.path, size: seen.size };
}
