import { log } from '../log.js';

/**
 * Un token pegado en el chat (C2b). Los tokens de las cuentas conectadas se dan SOLO por la
 * terminal (`pa conexiones conectar …`): uno que llega por el chat ya está en los servidores del
 * chat y hay que darlo por filtrado. Aquí se reconoce por su forma, y quien llama (onMessage)
 * corta el mensaje ANTES de registrarlo, de guardarlo en la conversación o de dárselo al modelo.
 * El aviso es texto fijo por tipo: nunca repite el mensaje ni parte del token.
 */
export type TipoToken = 'GitHub' | 'Google' | 'otro';

const PATRONES: ReadonlyArray<readonly [RegExp, TipoToken]> = [
  [/(?:^|[^A-Za-z0-9_])github_pat_[A-Za-z0-9_]{20,}/, 'GitHub'],
  [/(?:^|[^A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{20,}/, 'GitHub'],
  [/(?:^|[^A-Za-z0-9_])ya29\.[A-Za-z0-9._-]{20,}/, 'Google'],
  [/(?:^|[^A-Za-z0-9_])1\/\/[A-Za-z0-9_-]{30,}/, 'Google'],
  [/(?:^|[^A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/, 'Google'],
  [/(?:^|[^A-Za-z0-9])(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}/, 'otro'],
  [/(?:^|[^A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{10,}/, 'otro'],
  [/(?:^|[^A-Za-z0-9])AKIA[0-9A-Z]{16}/, 'otro'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'otro'],
];

/** El tipo de token que parece haber en el texto, o null. Solo mira los primeros 20 000 caracteres. */
export function detectarTokenPegado(texto: string): TipoToken | null {
  const t = texto.slice(0, 20_000);
  for (const [re, tipo] of PATRONES) if (re.test(t)) return tipo;
  return null;
}

export function avisoTokenPegado(tipo: TipoToken): string {
  const que = tipo === 'otro' ? 'una clave o un token' : `un token de ${tipo}`;
  const dondeRevocar =
    tipo === 'GitHub'
      ? 'En GitHub: Ajustes > Developer settings > Personal access tokens, bórralo y crea otro.'
      : tipo === 'Google'
        ? 'En tu cuenta de Google: Seguridad > Accesos de terceros, quita el acceso y vuelve a conectarlo.'
        : 'Revócalo en la web de donde lo sacaste y crea otro.';
  return [
    `Ese mensaje lleva ${que}. No lo he leído ni guardado, y he intentado borrarlo del chat (comprueba que ya no está; si sigue, bórralo tú).`,
    `Como pasó por el chat, dalo por filtrado: ${dondeRevocar}`,
    'Para conectar una cuenta sin pegar nada aquí, en el PC: pa conexiones conectar github dueño/repo',
  ].join('\n');
}

/**
 * Si el mensaje lleva un token: lo borra del chat (si se puede), avisa al dueño con un texto fijo
 * y devuelve true (quien llama no lo procesa más: ni logs, ni historial, ni modelo).
 * Un fallo al borrar o al avisar solo deja un aviso en el log SIN texto del mensaje.
 */
export async function manejarTokenPegado(o: {
  texto: string;
  borrar: () => Promise<void>;
  avisar: (texto: string) => Promise<void>;
}): Promise<boolean> {
  const tipo = detectarTokenPegado(o.texto);
  if (tipo === null) return false;
  try {
    await o.borrar();
  } catch {
    log.warn('conexiones: no se pudo borrar un mensaje con un token');
  }
  try {
    await o.avisar(avisoTokenPegado(tipo));
  } catch {
    log.warn('conexiones: no se pudo avisar de un token pegado');
  }
  log.warn('conexiones: token pegado en el chat, mensaje descartado', { tipo });
  return true;
}
