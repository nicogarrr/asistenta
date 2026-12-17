/**
 * Arranque del señuelo en el daemon (fase 2). Apagado salvo PA_SENUELO=1.
 *
 * - El puerto sale de PA_SENUELO_PORT (vacío = el sistema elige uno libre) y el host de
 *   PA_SENUELO_HOST (vacío = 127.0.0.1). Fuera de loopback el señuelo se niega: aquí nunca
 *   se pasa la opción lan.
 * - El aviso va al chat privado del dueño por el envío que ya usa el daemon, como mucho uno
 *   por hora; la marca de hora vive en `<estado>/senuelo-aviso.json`. Sin dueño conocido no
 *   hay aviso (solo registro).
 * - Un fallo al arrancar se registra y nunca tumba el daemon.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { writeFileReplacing } from './fs-tmp.js';
import { type SenueloHandle, senueloActivo, startSenuelo } from './senuelo/index.js';

export const SENUELO_AVISO_FILE = 'senuelo-aviso.json';

export interface ArranqueSenueloOpts {
  env: Record<string, string | undefined>;
  /** Ruta de `senuelo-aviso.json` en el directorio de estado. */
  marcaPath: string;
  /** Id del chat privado del dueño, o null si no se conoce. */
  ownerChatId: number | null;
  /** Manda un texto a ese chat. */
  enviar: (chatId: string, texto: string) => Promise<unknown>;
  log: (nivel: 'info' | 'warn', msg: string, campos?: Record<string, unknown>) => void;
}

function puertoDe(v: string | undefined): number | null {
  const t = v?.trim();
  if (!t) return 0;
  if (!/^\d{1,5}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= 65535 ? n : null;
}

function leeMarca(path: string): number | null {
  try {
    const v = (JSON.parse(readFileSync(path, 'utf8')) as { ultimoAviso?: unknown }).ultimoAviso;
    return typeof v === 'number' ? v : null;
  } catch {
    return null;
  }
}

export async function arrancaSenuelo(o: ArranqueSenueloOpts): Promise<SenueloHandle | null> {
  if (!senueloActivo(o.env)) return null;
  const port = puertoDe(o.env.PA_SENUELO_PORT);
  if (port === null) {
    o.log('warn', 'senuelo not started', { reason: 'PA_SENUELO_PORT no vale' });
    return null;
  }
  const host = o.env.PA_SENUELO_HOST?.trim() || undefined;
  const owner = o.ownerChatId;
  try {
    const h = await startSenuelo({
      env: o.env,
      port,
      ...(host ? { host } : {}),
      ...(owner !== null
        ? {
            aviso: {
              enviar: (texto) => o.enviar(String(owner), texto).then(() => undefined),
              leerMarca: () => leeMarca(o.marcaPath),
              escribirMarca: (ms) => {
                mkdirSync(dirname(o.marcaPath), { recursive: true });
                writeFileReplacing(o.marcaPath, JSON.stringify({ ultimoAviso: ms }));
              },
            },
          }
        : {}),
    });
    if (h)
      o.log('info', 'senuelo listening', { host: h.host, port: h.port, aviso: owner !== null });
    return h;
  } catch (err) {
    o.log('warn', 'senuelo not started', { err: String(err) });
    return null;
  }
}
