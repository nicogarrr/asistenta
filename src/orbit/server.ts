import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { WebSocketServer } from 'ws';
import { CanvasStore } from '../canvas/store.js';
import { createServer } from '../node-http.js';
import {
  canvasPresentOrbit,
  ORBIT_ACCION_ABRIR,
  type OrbitTool,
  orbitToolsPorDefecto,
  planOrbit,
  runOrbit,
} from './core.js';
import { type MediapipeDeps, mediapipeFichero } from './mediapipe.js';
import { orbitPage } from './page.js';
import { type PanelVozLive, puenteVozLive, type SocketVozLive } from './voz-live.js';

export interface OrbitServer {
  port: number;
  token: string;
  close: () => Promise<void>;
}

export interface OrbitServerOpts {
  port?: number;
  tools?: OrbitTool[];
  token?: string;
  mediapipe?: MediapipeDeps;
  /** Panel para el puente de voz en vivo; sin él, Hablar usa el dictado del navegador. */
  vozLive?: PanelVozLive;
}

function tokenOk(dado: string | null, esperado: string): boolean {
  if (!dado) return false;
  const a = Buffer.from(dado);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

// CSP local siempre: la página, MediaPipe (JS/WASM/modelo same-origin) y el
// WebSocket de voz viven en este origen. Ningún script de terceros convive
// con los datos de los conectores.
function cspLocal(html: string): string {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
  const hash = createHash('sha256').update(script.replace(/\r\n?/g, '\n')).digest('base64');
  return (
    `default-src 'none'; script-src 'sha256-${hash}' 'self' 'wasm-unsafe-eval'; ` +
    `style-src 'unsafe-inline'; connect-src 'self'; worker-src 'self' blob:; ` +
    `media-src blob:; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
  );
}

async function leerJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const trozos: Buffer[] = [];
  let bytes = 0;
  for await (const trozo of req) {
    bytes += trozo.length;
    if (bytes > maxBytes) throw new Error('cuerpo demasiado largo');
    trozos.push(trozo);
  }
  return JSON.parse(Buffer.concat(trozos).toString('utf8'));
}

async function leerOrden(req: IncomingMessage): Promise<string> {
  const dato = (await leerJson(req, 8192)) as { orden?: unknown } | null;
  if (!dato || typeof dato.orden !== 'string' || Object.keys(dato).length !== 1) {
    throw new Error('orden no válida');
  }
  return dato.orden;
}

/**
 * Servidor Orbit solo en loopback y con token propio por sesión.
 * «Cerrar todo» descarta también las lecturas en vuelo de esa sesión.
 */
export async function startOrbitServer(opts: OrbitServerOpts = {}): Promise<OrbitServer> {
  const token = opts.token ?? randomBytes(24).toString('hex');
  const tools = opts.tools ?? orbitToolsPorDefecto();
  let ciclo = new AbortController();
  // Canvas A2UI de la sesión Orbit: revisión monótona y acciones declaradas
  // con idempotencia (CanvasStore). Las URL no viajan en A2UI: viven aquí.
  const canvas = new CanvasStore();
  let revisionCanvas = 0;
  const urlsCanvas = new Map<string, string>();

  const cookieMediapipe = (req: IncomingMessage): string | null => {
    const match = /(?:^|;\s*)orbit-mediapipe=([^;]+)/.exec(req.headers.cookie ?? '');
    return match?.[1] ? decodeURIComponent(match[1]) : null;
  };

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
    // MediaPipe se pide con rutas limpias (FilesetResolver añade el nombre
    // del fichero): la cookie HttpOnly de la página hace de token ahí.
    const esMediapipe = url.pathname.startsWith('/mediapipe/');
    const autorizado = esMediapipe
      ? tokenOk(url.searchParams.get('t'), token) || tokenOk(cookieMediapipe(req), token)
      : tokenOk(url.searchParams.get('t'), token);
    if (!autorizado) {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Token no válido.');
      return;
    }
    if (req.method === 'GET' && url.pathname === '/') {
      const pagina = orbitPage({ vozLive: Boolean(opts.vozLive) });
      res.setHeader('content-security-policy', cspLocal(pagina));
      res.setHeader(
        'set-cookie',
        `orbit-mediapipe=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/mediapipe`,
      );
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pagina);
      return;
    }
    if (req.method === 'GET' && esMediapipe) {
      const ruta = decodeURIComponent(url.pathname.slice('/mediapipe/'.length));
      const fichero = await mediapipeFichero(ruta, opts.mediapipe);
      if (!fichero.ok) {
        res.writeHead(fichero.status, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: fichero.error }));
        return;
      }
      res.writeHead(200, {
        'content-type': fichero.mime,
        'content-length': fichero.bytes.length,
      });
      res.end(fichero.bytes);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/orbit/canvas/action') {
      const cuerpo = (await leerJson(req, 16_384)) as Record<string, unknown> | null;
      if (!cuerpo || typeof cuerpo !== 'object') throw new Error('acción no válida');
      const resultado = canvas.dispatchAction({
        type: 'canvas.action',
        version: 1,
        sessionKey: 'agent:main:orbit',
        canvasId: cuerpo.canvasId,
        panelId: cuerpo.panelId,
        actionId: cuerpo.actionId,
        eventId: cuerpo.eventId,
        ...(cuerpo.payload !== undefined ? { payload: cuerpo.payload } : {}),
      });
      if (!resultado.ok) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: resultado.error }));
        return;
      }
      const { event } = resultado;
      const destino =
        event.action.id === ORBIT_ACCION_ABRIR ? urlsCanvas.get(event.panelId) : undefined;
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          duplicate: resultado.duplicate === true,
          ...(destino ? { url: destino } : {}),
        }),
      );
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
    let r: unknown = { paneles: [], cerrarTodo: true, resumen: 'Cierro todo.' };
    if (!signal.aborted && resultado) {
      const present = canvasPresentOrbit(resultado.paneles, ++revisionCanvas);
      if (present) {
        canvas.apply(present);
        urlsCanvas.clear();
        for (const p of resultado.paneles) if (p.url) urlsCanvas.set(p.id, p.url);
      }
      r = { ...resultado, ...(present ? { canvas: present } : {}) };
    }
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

  // Voz en vivo: la página abre /api/voz/live contra Orbit (same-origin,
  // CSP connect-src 'self') y el puente habla con el panel.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const host = `127.0.0.1:${(socket as import('node:net').Socket).localPort}`;
    if (
      url.pathname !== '/api/voz/live' ||
      !opts.vozLive ||
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== `http://${host}`) ||
      !tokenOk(url.searchParams.get('t'), token)
    ) {
      socket.destroy();
      return;
    }
    const panel = opts.vozLive;
    wss.handleUpgrade(req, socket, head, (ws) => {
      void puenteVozLive(ws as unknown as SocketVozLive, { panel });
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
        for (const cliente of wss.clients) cliente.terminate();
        wss.close();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
