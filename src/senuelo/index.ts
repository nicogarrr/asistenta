/**
 * Señuelo (fase 2, pieza 1): un listener propio que no comparte nada con el resto de Asistenta.
 *
 * Aislamiento por construcción, no por buena conducta:
 *  - solo importa node:crypto y createServer de ../node-http.js (node:http por
 *    require, sin fachada ESM; lo vigila test/senuelo-nucleo.test.ts);
 *  - no abre conexiones salientes, no lee disco, entorno ni datos del dueño;
 *  - respuestas deterministas y con tope de bytes;
 *  - apagado salvo PA_SENUELO=1, y solo en loopback salvo que se pida lan de forma explícita.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from '../node-http.js';
import { Avisador, type AvisoOpts } from './aviso.js';
import { buscaCanario, type EventoSenuelo } from './canarios.js';
import { type EntradaRegistro, Registro } from './registro.js';
import { respuestaSenuelo } from './rutas.js';
import {
  clampRetardo,
  LIMITES_POR_DEFECTO,
  Limites,
  type LimitesOpts,
  TIEMPO_CONEXION_MS,
} from './tarpit.js';

export const SENUELO_MAX_BYTES = 4096;
const LOOPBACK = '127.0.0.1';

export type SenueloEnv = Record<string, string | undefined>;

export interface SenueloOpts {
  /** Entorno inyectado: el módulo nunca lee el del proceso. */
  env: SenueloEnv;
  host?: string;
  /** Solo para una pieza posterior: permite escuchar fuera de loopback. */
  lan?: boolean;
  port?: number;
  /** Retraso por respuesta en ms (tope 2000). Por defecto 0. */
  retardoMs?: number;
  limites?: LimitesOpts;
  /** Tiempo máximo para recibir una petición completa, en ms. Por defecto 5000. */
  peticionMs?: number;
  /** Se llama si alguien presenta un canario. Sin él, solo se responde. Nunca autoriza nada. */
  onEvento?: (e: EventoSenuelo) => void | Promise<void>;
  /** Tiempo máximo de una conexión en ms. */
  tiempoMs?: number;
  /** Aviso a Nico por una interfaz inyectada: como mucho uno por hora. Sin él, solo se registra. */
  aviso?: AvisoOpts;
}

export interface SenueloHandle {
  host: string;
  port: number;
  /** Lo que ha tocado el señuelo (anillo de 200, sin cuerpos). */
  registro(): EntradaRegistro[];
  close(): Promise<void>;
}

/** Solo el valor exacto «1» lo enciende. */
export function senueloActivo(env: SenueloEnv): boolean {
  return env.PA_SENUELO === '1';
}

function headerTexto(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v.join(' ') : v;
}

function atender(
  retardoMs: number,
  onEvento: ((e: EventoSenuelo) => void | Promise<void>) | undefined,
  alVer: (e: EntradaRegistro) => void,
) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const metodo = req.method ?? '';
    const ruta = req.url ?? '/';
    const canario =
      buscaCanario(req.headers.authorization) ??
      buscaCanario(headerTexto(req.headers['x-api-key'])) ??
      buscaCanario(ruta);
    try {
      alVer({
        tipo: canario ? 'canario' : 'visita',
        ip: req.socket.remoteAddress ?? '?',
        ruta,
        ts: Date.now(),
        ...(canario ? { canario } : {}),
      });
    } catch {
      // el registro y el aviso nunca cambian la respuesta
    }
    if (canario && onEvento) {
      try {
        const hecho = onEvento({
          tipo: 'canario',
          canario,
          ruta: ruta.slice(0, 200),
          ip: req.socket.remoteAddress ?? '?',
        });
        // un aviso asíncrono que rechaza tampoco puede tumbar el proceso (unhandledRejection)
        if (hecho && typeof hecho.then === 'function') hecho.then(undefined, () => {});
      } catch {
        // un aviso que falla no puede tumbar el señuelo ni cambiar la respuesta
      }
    }
    if (metodo !== 'GET' && metodo !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD', 'content-length': '0', connection: 'close' });
      res.end();
      return;
    }
    const r = respuestaSenuelo(ruta);
    const cuerpo = Buffer.from(r.body);
    const responder = () => {
      if (res.destroyed) return;
      res.writeHead(r.status, {
        'content-type': r.type,
        'content-length': String(cuerpo.length),
        'cache-control': 'no-store',
        connection: 'close',
      });
      res.end(metodo === 'HEAD' ? undefined : cuerpo);
    };
    if (retardoMs <= 0) {
      responder();
      return;
    }
    const t = setTimeout(responder, retardoMs);
    res.once('close', () => clearTimeout(t));
  };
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
  const registro = new Registro();
  const avisador = opts.aviso ? new Avisador(opts.aviso) : null;
  const alVer = (e: EntradaRegistro): void => {
    registro.anota(e);
    void avisador?.visita(e);
  };
  const server = createServer(
    { connectionsCheckingInterval: 100 },
    atender(clampRetardo(opts.retardoMs ?? 0), opts.onEvento, alVer),
  );
  const limites = new Limites(opts.limites ?? LIMITES_POR_DEFECTO);
  const tiempoMs = opts.tiempoMs ?? TIEMPO_CONEXION_MS;
  server.on('connection', (sock) => {
    const salir = limites.entrar(sock.remoteAddress ?? '?');
    if (!salir) {
      sock.destroy();
      return;
    }
    sock.once('close', salir);
    sock.setTimeout(tiempoMs, () => sock.destroy());
  });
  server.headersTimeout = opts.peticionMs ?? 5_000;
  server.requestTimeout = opts.peticionMs ?? 5_000;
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
    registro: () => registro.entradas(),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
