import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createServer, type Server } from 'node:https';
import { type RawData, WebSocketServer } from 'ws';
import { makeSelfSignedCert } from './cert.js';
import { AimEngine, type AimInput, type AimSink } from './engine.js';
import { aimPage } from './page.js';

const PRIVATE =
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|127\.|::1$|fe80:|::ffff:(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.))/i;

/** Solo la red de casa: nadie de fuera puede mover el ratón. */
export function isLanAddress(addr: string | undefined): boolean {
  return !!addr && PRIVATE.test(addr);
}

export const AIM_MSG_MAX = 512;
export const AIM_MAX_FAILURES = 5;
/** Un bloqueo por IP dura esto desde el primer fallo de la racha; luego se olvida. */
export const AIM_LOCK_WINDOW_MS = 5 * 60_000;
/** Tope de IPs recordadas: con la red de casa sobra y no crece sin limite. */
const AIM_MAX_TRACKED_IPS = 256;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const triple = (v: unknown): [number, number, number] | null => {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const a = num(v[0]);
  const b = num(v[1]);
  const c = num(v[2]);
  return a === null || b === null || c === null ? null : [a, b, c];
};

/** Valida un mensaje del móvil; lo que no encaja se descarta (nunca llega al ratón). */
export function parseAimMessage(raw: string): AimInput | null {
  if (raw.length > AIM_MSG_MAX) return null;
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof o !== 'object' || o === null) return null;
  const m = o as Record<string, unknown>;
  switch (m.k) {
    case 'm': {
      const t = num(m.t);
      const g = triple(m.g);
      const r = triple(m.r);
      return t === null || !g || !r ? null : { k: 'm', t, g, r };
    }
    case 'down':
    case 'up': {
      const t = num(m.t);
      return t === null ? null : { k: m.k, t };
    }
    case 'scroll': {
      const dy = num(m.dy);
      return dy === null ? null : { k: 'scroll', dy };
    }
    case 'right':
    case 'center':
      return { k: m.k };
    case 'pause':
      return typeof m.on === 'boolean' ? { k: 'pause', on: m.on } : null;
    case 'invert': {
      const out: AimInput = { k: 'invert' };
      if (typeof m.el === 'boolean') out.el = m.el;
      if (typeof m.az === 'boolean') out.az = m.az;
      return out;
    }
    default:
      return null;
  }
}

export interface AimServerOptions {
  sink: AimSink;
  /** IPs LAN del PC (van al certificado). */
  ips: string[];
  port?: number;
  token?: string;
  host?: string;
  log?: (line: string) => void;
  /** Pruebas: tope de IPs recordadas (por defecto 256). */
  maxTrackedIps?: number;
  /** Pruebas: reloj inyectable para la caida del bloqueo. */
  now?: () => number;
}

export interface AimServer {
  port: number;
  token: string;
  server: Server;
  engine: AimEngine;
  close(): Promise<void>;
}

export const AIM_PAGE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "connect-src 'self' wss:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function safeParseUrl(raw: string | undefined): URL | null {
  try {
    return new URL(raw ?? '/', 'https://x');
  } catch {
    return null;
  }
}

function tokenOk(given: string | null, token: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function startAimServer(opts: AimServerOptions): Promise<AimServer> {
  const token = opts.token ?? randomBytes(24).toString('hex');
  const log = opts.log ?? (() => {});
  const { cert, key } = makeSelfSignedCert(opts.ips);
  const engine = new AimEngine(opts.sink);
  // Fallos por IP (no globales): un dispositivo de la wifi que prueba claves no puede
  // dejar fuera al movil del dueño. Cada IP cae en bloqueo a los 5 fallos y se perdona a
  // los 5 min del primero de la racha.
  const now = opts.now ?? Date.now;
  const maxIps = opts.maxTrackedIps ?? AIM_MAX_TRACKED_IPS;
  const failures = new Map<string, { n: number; since: number }>();
  let active: import('ws').WebSocket | null = null;

  // Hueco para una IP nueva: primero las rachas caducadas, luego las que aun no llegan al
  // bloqueo (la mas antigua). Un bloqueo vigente NUNCA se expulsa.
  const makeRoom = (t: number): void => {
    for (const [k, r] of failures) if (t - r.since >= AIM_LOCK_WINDOW_MS) failures.delete(k);
    if (failures.size < maxIps) return;
    for (const [k, r] of failures) {
      if (r.n < AIM_MAX_FAILURES) {
        failures.delete(k);
        return;
      }
    }
  };

  const check = (req: IncomingMessage): boolean => {
    const ip = req.socket.remoteAddress ?? '';
    if (!isLanAddress(ip)) return false;
    const t = now();
    let rec = failures.get(ip);
    if (rec && t - rec.since >= AIM_LOCK_WINDOW_MS) {
      failures.delete(ip);
      rec = undefined;
    }
    if (rec && rec.n >= AIM_MAX_FAILURES) return false;
    const url = safeParseUrl(req.url);
    if (!url) return false;
    const ok = tokenOk(url.searchParams.get('t'), token);
    if (!ok) {
      if (!rec && failures.size >= maxIps) makeRoom(t);
      if (rec || failures.size < maxIps) {
        const next = rec ?? { n: 0, since: t };
        next.n += 1;
        failures.set(ip, next);
        log(`Intento con clave incorrecta desde ${ip} (${next.n}/${AIM_MAX_FAILURES}).`);
      } else {
        // Tabla llena de bloqueos vigentes: no se expulsa ninguno (seria perdonar a un
        // atacante). La IP nueva se rechaza igual por la clave mala, solo que sin anotar.
        log(`Intento con clave incorrecta desde ${ip} (tabla de IPs llena, sin anotar).`);
      }
    }
    return ok;
  };

  const server = createServer({ cert, key }, (req, res) => {
    const url = safeParseUrl(req.url);
    if (!url || url.pathname !== '/' || !check(req)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('No');
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy': AIM_PAGE_CSP,
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
    });
    res.end(aimPage());
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: AIM_MSG_MAX });
  server.on('upgrade', (req, socket, head) => {
    const url = safeParseUrl(req.url);
    if (!url || url.pathname !== '/ws' || !check(req) || active) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      active = ws;
      log('Móvil conectado.');
      ws.on('message', (data: RawData) => {
        const msg = parseAimMessage(data.toString());
        if (msg) engine.handle(msg);
      });
      ws.on('close', () => {
        engine.stop();
        active = null;
        log('Móvil desconectado.');
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // Bind 0.0.0.0 A PROPOSITO (revision del R2 de la auditoria 12-oct): la
    // pagina del puntero la abre Safari en el iPhone, que alcanza el PC por su
    // IP de la wifi - con bind a 127.0.0.1 el movil no podria conectar y la
    // funcion entera moriria. La defensa real no es el bind sino las tres
    // capas de `check`: solo IPs de LAN (isLanAddress), token aleatorio de
    // 24 bytes en la URL y bloqueo por IP a los 5 fallos. Este servidor lo
    // arranca `pa aim` a mano, no el daemon: no esta expuesto 24/7.
    server.listen(opts.port ?? 8443, opts.host ?? '0.0.0.0', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? 8443);
  return {
    port,
    token,
    server,
    engine,
    close: () =>
      new Promise<void>((resolve) => {
        engine.stop();
        active?.terminate();
        wss.close();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
