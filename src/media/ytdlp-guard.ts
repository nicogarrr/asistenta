/**
 * yt-dlp pasa por el proxy guardian local (pentest vector 19).
 *
 * La URL inicial se valida y las redirecciones se resuelven salto a salto antes de
 * llamar a yt-dlp, pero yt-dlp sigue por su cuenta manifiestos (HLS/DASH) y redirecciones
 * internas y resuelve los nombres el mismo: un enlace publico podia hacerle conectar a
 * 127.0.0.1 o a la red de casa. Con `--proxy` cada conexion de yt-dlp sale por el proxy,
 * que resuelve una vez y solo conecta a IP publicas.
 * PA_YTDLP_GUARD_PROXY=0 lo apaga (interruptor por si rompe una descarga).
 */
import { type GuardProxy, startGuardProxy } from '../browser/guard-proxy.js';

let shared: Promise<GuardProxy> | null = null;

export function ytdlpGuardEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(0|off|false|no)$/i.test(env.PA_YTDLP_GUARD_PROXY?.trim() ?? '');
}

/** Argumentos `--proxy` para yt-dlp; vacio si el interruptor esta apagado. */
export async function ytdlpProxyArgs(env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  if (!ytdlpGuardEnabled(env)) return [];
  shared ??= startGuardProxy({ unref: true });
  try {
    return ['--proxy', (await shared).url];
  } catch (err) {
    shared = null;
    throw err;
  }
}

/** Solo pruebas: cierra el proxy compartido. */
export async function closeYtdlpGuard(): Promise<void> {
  const p = shared;
  shared = null;
  await (await p?.catch(() => null))?.close();
}
