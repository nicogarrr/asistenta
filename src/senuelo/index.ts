/**
 * Señuelo (fase 2, pieza 1): un listener propio que no comparte nada con el resto de Asistenta.
 *
 * Aislamiento por construcción, no por buena conducta:
 *  - solo importa node:http y node:crypto (lo vigila test/senuelo-nucleo.test.ts);
 *  - no abre conexiones salientes, no lee disco, entorno ni datos del dueño;
 *  - respuestas deterministas y con tope de bytes;
 *  - apagado salvo PA_SENUELO=1, y solo en loopback salvo que se pida lan de forma explícita.
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

export const SENUELO_MAX_BYTES = 4096;
const LOOPBACK = '127.0.0.1';
const MAX_RUTA = 200;

export type SenueloEnv = Record<string, string | undefined>;

export interface SenueloOpts {
  /** Entorno inyectado: el módulo nunca lee el del proceso. */
  env: SenueloEnv;
  host?: string;
  /** Solo para una pieza posterior: permite escuchar fuera de loopback. */
  lan?: boolean;
  port?: number;
}

export interface SenueloHandle {
  host: string;
  port: number;
  close(): Promise<void>;
}

/** Solo el valor exacto «1» lo enciende. */
export function senueloActivo(env: SenueloEnv): boolean {
  return env.PA_SENUELO === '1';
}

/** Cuerpo falso, siempre igual para la misma ruta y nunca mayor que el tope. */
export function cuerpoSenuelo(ruta: string): string {
  const huella = createHash('sha256').update(ruta.slice(0, MAX_RUTA)).digest('hex').slice(0, 16);
  return `<!doctype html><title>404</title><p>No encontrado (ref ${huella})</p>\n`;
}

function atender(req: IncomingMessage, res: ServerResponse): void {
  const metodo = req.method ?? '';
  if (metodo !== 'GET' && metodo !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD', 'content-length': '0', connection: 'close' });
    res.end();
    return;
  }
  const cuerpo = Buffer.from(cuerpoSenuelo(req.url ?? '/'));
  res.writeHead(404, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': String(cuerpo.length),
    'cache-control': 'no-store',
    connection: 'close',
  });
  res.end(metodo === 'HEAD' ? undefined : cuerpo);
}

/** Abre el señuelo, o devuelve null si PA_SENUELO no vale 1 (entonces no se abre ningún puerto). */
export async function startSenuelo(opts: SenueloOpts): Promise<SenueloHandle | null> {
  if (!senueloActivo(opts.env)) return null;
  const host = opts.host ?? LOOPBACK;
  if (host !== LOOPBACK && !opts.lan) {
    throw new Error(
      `el señuelo solo escucha en loopback (${LOOPBACK}); ${host} pide la opción lan`,
    );
  }
  const server = createServer(atender);
  server.headersTimeout = 5_000;
  server.requestTimeout = 5_000;
  server.maxHeadersCount = 50;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('el señuelo no obtuvo puerto');
  return {
    host,
    port: addr.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
