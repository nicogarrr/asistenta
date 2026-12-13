/**
 * Avisos al dueño cuando algo falla: castellano llano, sin texto técnico
 * ni rutas. Movido tal cual desde la cola de cli.ts (fase 1).
 */

import { BackupMirrorError, backupMirrorNotice } from '../backup.js';
import { BackupVerifyError, backupVerifyNotice } from '../backup-verify.js';
import { friendlyError } from '../channels/formatters.js';
import { SttError } from '../voice/stt.js';

/**
 * Respuesta de «no he podido …» para el chat: conserva un error ya en castellano, dice claro
 * si falta un programa en el PC y nunca pega salida técnica (ffmpeg, rutas, JSON, pilas).
 */
/** Qué no se pudo hacer, por sitio de cli.ts que antes pegaba err.message crudo. */
export const OWNER_FAIL_WHAT = {
  clip: 'No he podido grabar el clip',
  perfil: 'No lo he guardado',
  skill: 'No he podido instalarla',
  directo: 'No he podido abrir la vista en directo',
  camaraMicro: 'No he podido grabar cámara y micrófono',
} as const;

/** Aviso al dueño en castellano: conserva motivos en castellano, oculta texto técnico. */
export function ownerFailNote(kind: keyof typeof OWNER_FAIL_WHAT, err: unknown): string {
  return failedReply(OWNER_FAIL_WHAT[kind], err);
}

/**
 * Errores de archivo de Node (ENOENT, EACCES…) en castellano y sin la ruta entera:
 * antes la respuesta al dueño era «ENOENT: no such file or directory, open 'C:\\…'».
 */
function fileErrorReason(raw: string): string | null {
  const m = /\b(ENOENT|EACCES|EPERM|EBUSY)\b[^']*'([^']+)'/.exec(raw);
  if (!m) return null;
  const name = (m[2] ?? '').split(/[\\/]/).pop() || 'un archivo';
  if (m[1] === 'ENOENT') return `falta el archivo «${name}» en el PC.`;
  if (m[1] === 'EBUSY')
    return `«${name}» está en uso por otro programa; ciérralo y prueba otra vez.`;
  return `Windows no me deja abrir «${name}» (permiso denegado o lo tiene otro programa).`;
}

/**
 * Lo que llega al modelo de una nota de voz: marcada como transcrita (una palabra mal
 * oída no es algo que el dueño escribió) y, si es un reenvío, marcada como de otra
 * persona; sin esa marca, el audio reenviado de un amigo parecía una orden del dueño.
/**
 * Nota para el modelo cuando un audio enviado como archivo no se transcribe: antes
 * llevaba el `err.message` crudo (inglés, rutas) y el modelo lo repetía al dueño.
 */
export function forwardedAudioFailNote(label: string, err: unknown): string {
  return `[Audio reenviado: ${label}. ${failedReply('No se pudo transcribir', err)}]`;
}

export function failedReply(what: string, err: unknown): string {
  // Los fallos de la voz ya vienen en castellano: sin el «SttError:» que añadía friendlyError.
  if (err instanceof SttError) return `${what}: ${err.message}`;
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const missing = /\bspawn (\S+) ENOENT\b/.exec(raw)?.[1];
  if (missing) return `${what}: no encuentro «${missing.split(/[\\/]/).pop()}» instalado en el PC.`;
  const fsReason = fileErrorReason(raw);
  if (fsReason) return `${what}: ${fsReason}`;
  const friendly = friendlyError(err, `${what}: `);
  if (friendly.startsWith(`${what}: `)) return friendly;
  if (/^(?:Algo ha fallado|Se me ha roto algo)/.test(friendly)) {
    return `${what}. Algo ha fallado por mi parte; vuelve a intentarlo en un momento.`;
  }
  return `${what}. ${friendly}`;
}

/** Aviso al dueño cuando falla la copia de seguridad diaria: motivo en castellano, sin texto técnico. */
export function backupFailedNotice(err: unknown): string {
  if (err instanceof BackupMirrorError) return backupMirrorNotice(err);
  if (err instanceof BackupVerifyError) return backupVerifyNotice(err);
  const base = 'No he podido hacer la copia de seguridad de hoy';
  const retry = 'Lo reintento en unos minutos.';
  const code = (err as { code?: unknown } | null)?.code;
  const probe = `${err instanceof Error ? err.message : String(err ?? '')} ${typeof code === 'string' ? code : ''}`;
  if (/\bENOSPC\b/.test(probe))
    return `${base}: el disco está lleno. Libera espacio; lo reintento en unos minutos.`;
  if (/\b(?:EACCES|EPERM)\b/.test(probe)) {
    return `${base}: no tengo permiso para escribir en la carpeta de copias. ${retry}`;
  }
  if (/\bEBUSY\b/.test(probe)) return `${base}: había un archivo en uso. ${retry}`;
  const friendly = failedReply(base, err);
  if (friendly.startsWith(`${base}: `)) return `${friendly.replace(/\.?$/, '.')} ${retry}`;
  return `${base}: algo ha fallado por mi parte. ${retry}`;
}
