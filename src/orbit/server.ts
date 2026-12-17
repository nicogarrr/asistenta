import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from '../node-http.js';
import { type OrbitTool, orbitToolsPorDefecto, planOrbit, runOrbit } from './core.js';
import { orbitPage } from './page.js';

export interface OrbitServer {
  port: number;
  token: string;
  close: () => Promise<void>;
}

function tokenOk(dado: string | null, esperado: string): boolean {
  if (!dado) return false;
  const a = Buffer.from(dado);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Los datos del tablero no conviven con scripts servidos por terceros. El
// script y el estilo incrustados son de la propia página (sin gestos CDN).
function cspLocal(html: string): string {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
  const hash = createHash('sha256').update(script.replace(/\r\n?/g, '\n')).digest('base64');
  return `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'self'; media-src blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
}

async function leerOrden(req: IncomingMessage): Promise<string> {
  const trozos: Buffer[] = [];
  let bytes = 0;
  for await (const trozo of req) {
    bytes += trozo.length;
    if (bytes > 8192) throw new Error('orden demasiado larga');
    trozos.push(trozo);
  }
  const dato = JSON.parse(Buffer.concat(trozos).toString('utf8'));
  if (!dato || typeof dato.orden !== 'string' || Object.keys(dato).length !== 1) {
    throw new Error('orden no válida');
  }
  return dato.orden;
}

/**
 * Servidor Orbit solo en loopback y con token propio por sesión.
 * «Cerrar todo» descarta también las lecturas en vuelo de esa sesión.
 */
export async function startOrbitServer(
  opts: { port?: number; tools?: OrbitTool[]; token?: string } = {},
): Promise<OrbitServer> {
  const token = opts.token ?? randomBytes(24).toString('hex');
  const tools = opts.tools ?? orbitToolsPorDefecto();
  let ciclo = new AbortController();
  async function responder(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const host = `127.0.0.1:${req.socket.localPort}`;
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== `http://${host}`)
    ) {
      res.writeHead(403).end();
      return;
    }
    if (!tokenOk(url.searchParams.get('t'), token)) {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Token no válido.');
      return;
    }
    if (req.method === 'GET' && url.pathname === '/') {
      const pagina = orbitPage();
      if (tools.some((t) => t.soloLocal))
        res.setHeader('content-security-policy', cspLocal(pagina));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pagina);
      return;
    }
    if (req.method !== 'POST' || url.pathname !== '/api/orbit/orden') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('No encontrado.');
      return;
    }
    const conexion = new AbortController();
    res.once('close', () => conexion.abort());
    const signal = AbortSignal.any([conexion.signal, ciclo.signal]);
    const orden = await leerOrden(req);
    if (planOrbit(orden).includes('cerrar') && !signal.aborted) {
      ciclo.abort();
      ciclo = new AbortController();
    }
    const resultado = signal.aborted ? null : await runOrbit(orden, tools, signal);
    if (res.destroyed) return;
    const r = signal.aborted
      ? { paneles: [], cerrarTodo: true, resumen: 'Cierro todo.' }
      : resultado;
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r));
  }
  const server: Server = createServer((req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-frame-options', 'DENY');
    void responder(req, res).catch(() => {
      if (res.destroyed || res.headersSent) return;
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'orden no válida' }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 8791, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : (opts.port ?? 8791);
  return {
    port,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        ciclo.abort();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
