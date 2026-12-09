/**
 * Proxy de reenvio local que cierra el DNS rebinding del navegador.
 *
 * La guarda SSRF resolvia el nombre en Node, pero Chromium lo resuelve por su cuenta al
 * conectar: un dominio que parece publico para una y cae en 127.0.0.1 para la otra
 * llegaba al propio PC. Aqui el nombre se resuelve UNA vez, en Node; todas las IP deben
 * ser publicas (isPublicIp) y la conexion sale a esa IP concreta. Sin segunda resolucion
 * no hay carrera. Chromium va por este proxy con --proxy-server.
 *
 * - Solo escucha en 127.0.0.1 (puerto efimero) y rechaza clientes de otra direccion.
 * - HTTP normal y CONNECT (HTTPS/WebSocket): el TLS va de punta a punta, no se descifra.
 * - Un destino con alguna IP privada, o que no resuelve, se rechaza con 403 antes de
 *   abrir ninguna conexion saliente.
 * PA_BROWSER_GUARD_PROXY=0 lo apaga (interruptor por si rompe la navegacion).
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import {
  type ClientRequest,
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
} from 'node:http';
import { type AddressInfo, connect, type Socket } from 'node:net';
import { log } from '../log.js';
import { isPublicIp } from '../tools/fetch.js';

export type ProxyResolver = (host: string) => Promise<string[]>;

/** Puertos permitidos por defecto para túneles CONNECT (HTTP/HTTPS/WebSocket). */
export const DEFAULT_CONNECT_PORTS: readonly number[] = [80, 443, 8080, 8443];
/** Tiempo máximo para establecer conexión TCP saliente (ms). */
export const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
/** Tiempo máximo de inactividad en un túnel o petición saliente (ms). */
export const DEFAULT_IDLE_TIMEOUT_MS = 60_000;

const defaultResolver: ProxyResolver = async (host) =>
  (await dnsLookup(host, { all: true })).map((a) => a.address);

export function guardProxyEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(0|off|false|no)$/i.test(env.PA_BROWSER_GUARD_PROXY?.trim() ?? '');
}

export interface GuardProxy {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

/** IP validada para un host, o null si no es publico / no resuelve. */
async function pinned(host: string, resolve: ProxyResolver): Promise<string | null> {
  const bare = host.replace(/^\[(.*)\]$/, '$1');
  try {
    const addrs = isIPLiteral(bare) ? [bare] : await resolve(bare);
    if (addrs.length === 0 || !addrs.every(isPublicIp)) return null;
    return addrs[0] ?? null;
  } catch {
    return null;
  }
}

function isIPLiteral(host: string): boolean {
  return /^[0-9.]+$/.test(host) || host.includes(':');
}

function isLoopbackPeer(addr: string | undefined): boolean {
  return addr === '127.0.0.1' || addr === '::ffff:127.0.0.1' || addr === '::1';
}

export async function startGuardProxy(
  opts: {
    resolve?: ProxyResolver;
    allowPrivate?: boolean;
    /** Puertos permitidos en CONNECT (por defecto: 80, 443, 8080, 8443). */
    allowedConnectPorts?: readonly number[];
    /** Timeout de conexión saliente en ms (por defecto 15000). */
    connectTimeoutMs?: number;
    /** Timeout de inactividad del socket saliente en ms (por defecto 60000). */
    idleTimeoutMs?: number;
    /** El proceso puede terminar aunque el proxy siga abierto (uso compartido, p. ej. yt-dlp). */
    unref?: boolean;
    /** Solo pruebas: abre la conexion saliente (ya validada) hacia otro sitio, p. ej. un fixture local. */
    dial?: (ip: string, port: number) => Socket;
  } = {},
): Promise<GuardProxy> {
  const resolve = opts.resolve ?? defaultResolver;
  const allowedConnectPorts = new Set(opts.allowedConnectPorts ?? DEFAULT_CONNECT_PORTS);
  const connectTimeoutMs = Math.max(100, opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS);
  const idleTimeoutMs = Math.max(100, opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS);
  const sockets = new Set<Socket>();
  // Peticiones HTTP salientes en vuelo: close() las destruye (un destino mudo no las suelta solo).
  // Es el UNICO camino de cierre desde el proxy: asi el test mata el mutante «omitir destroy».
  const salientes = new Set<ClientRequest>();
  let cerrado = false;
  const server: Server = createServer();

  server.on('connection', (socket) => {
    if (!isLoopbackPeer(socket.remoteAddress)) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
  });

  // HTTP en claro: la URL llega absoluta.
  server.on('request', (req: IncomingMessage, res) => {
    void (async () => {
      let target: URL;
      try {
        target = new URL(req.url ?? '');
      } catch {
        res.writeHead(400).end();
        return;
      }
      if (target.protocol !== 'http:') {
        res.writeHead(400).end();
        return;
      }
      const ip = opts.allowPrivate ? target.hostname : await pinned(target.hostname, resolve);
      if (!ip) {
        log.warn('guard proxy refused a local or private destination', { host: target.hostname });
        res.writeHead(403).end('destino local o privado');
        return;
      }
      if (cerrado) {
        res.destroy();
        return;
      }
      const headers = { ...req.headers };
      delete headers['proxy-connection'];
      const out = httpRequest(
        {
          host: ip.replace(/^\[(.*)\]$/, '$1'),
          port: target.port || 80,
          timeout: idleTimeoutMs,
          ...(opts.dial
            ? {
                createConnection: () =>
                  (opts.dial as NonNullable<typeof opts.dial>)(ip, Number(target.port || 80)),
              }
            : {}),
          method: req.method,
          path: `${target.pathname}${target.search}`,
          headers,
        },
        (r) => {
          res.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(res);
        },
      );
      salientes.add(out);
      out.setTimeout(idleTimeoutMs, () => {
        out.destroy(new Error('upstream idle timeout'));
      });
      out.on('close', () => salientes.delete(out));
      out.on('error', () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.pipe(out);
    })();
  });

  // HTTPS y WebSocket: CONNECT host:puerto, tunel sin descifrar.
  server.on('connect', (req, clientSocket, head) => {
    void (async () => {
      const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? '');
      if (!m) {
        clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
      const host = m[1] ?? '';
      const port = Number(m[2]);
      if (!Number.isInteger(port) || (!opts.allowPrivate && !allowedConnectPorts.has(port))) {
        log.warn('guard proxy refused CONNECT to disallowed port', { host, port });
        clientSocket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      const ip = opts.allowPrivate ? host : await pinned(host, resolve);
      if (!ip) {
        log.warn('guard proxy refused CONNECT to a local or private destination', { host });
        clientSocket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      if (cerrado) {
        clientSocket.destroy();
        return;
      }
      let connected = false;
      const upstream = opts.dial
        ? opts.dial(ip, port)
        : connect({ host: ip.replace(/^\[(.*)\]$/, '$1'), port });
      const connectTimer = setTimeout(() => {
        if (connected) return;
        log.warn('guard proxy upstream CONNECT timed out', { host, port, connectTimeoutMs });
        upstream.destroy();
        if (!clientSocket.destroyed) {
          clientSocket.end('HTTP/1.1 504 Gateway Timeout\r\n\r\n');
        }
      }, connectTimeoutMs);
      connectTimer.unref?.();
      const onUp = (): void => {
        connected = true;
        clearTimeout(connectTimer);
        upstream.setTimeout(idleTimeoutMs, () => {
          upstream.destroy();
          clientSocket.destroy();
        });
        (clientSocket as unknown as Socket).setTimeout(idleTimeoutMs, () => {
          upstream.destroy();
          clientSocket.destroy();
        });
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      };
      upstream.once('connect', onUp);
      sockets.add(upstream);
      upstream.on('close', () => {
        clearTimeout(connectTimer);
        sockets.delete(upstream);
      });
      upstream.on('error', () => {
        clearTimeout(connectTimer);
        clientSocket.destroy();
      });
      clientSocket.on('error', () => {
        clearTimeout(connectTimer);
        upstream.destroy();
      });
    })();
  });

  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => ok());
  });
  if (opts.unref) server.unref();
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    close: () =>
      new Promise<void>((ok) => {
        cerrado = true;
        for (const o of salientes) o.destroy();
        salientes.clear();
        for (const s of sockets) s.destroy();
        server.close(() => ok());
      }),
  };
}
