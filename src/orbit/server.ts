import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { WebSocketServer } from 'ws';
import { CanvasStore } from '../canvas/store.js';
import { createServer } from '../node-http.js';
import { type OrbitAsistenteBridge, panelDesdeRespuestaAsistente } from './asistente.js';
import {
  canvasDePanel,
  canvasPresentOrbit,
  ORBIT_ACCION_ABRIR,
  type OrbitPanel,
  type OrbitTool,
  orbitToolsPorDefecto,
  planOrbit,
  runOrbit,
} from './core.js';
import { type MediapipeDeps, mediapipeFichero } from './mediapipe.js';
import { orbitPage } from './page.js';
import type { OrbitStardiveBridge } from './stardive.js';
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
  asistente?: OrbitAsistenteBridge;
  stardive?: OrbitStardiveBridge;
  conectoresActivos?: boolean;
}

class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// Orbit solo resuelve una vez o deniega: «siempre»/sesión no se conceden desde
// esta superficie (ni por voz ni por POST directo), exigen el Gate.
const DECISIONES_APROBACION = new Set(['once', 'deny']);
const PLATAFORMAS_STARDIVE = new Set(['iphone', 'android']);
const ACCIONES_STARDIVE = new Set(['estado', 'leer', 'pantalla']);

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
    `media-src blob: data:; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
  );
}

function enviarJson(res: ServerResponse, status: number, datos: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(datos));
}

async function leerRaw(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const trozos: Buffer[] = [];
  let bytes = 0;
  for await (const trozo of req) {
    bytes += trozo.length;
    if (bytes > maxBytes) throw new HttpStatusError(413, 'cuerpo demasiado largo');
    trozos.push(trozo);
  }
  return Buffer.concat(trozos);
}

async function leerJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const buf = await leerRaw(req, maxBytes);
  return JSON.parse(buf.toString('utf8'));
}

function leerObjetoEstricto(
  dato: unknown,
  claves: number,
  msgError: string,
): Record<string, unknown> {
  if (!dato || typeof dato !== 'object' || Array.isArray(dato)) {
    throw new HttpStatusError(400, msgError);
  }
  const obj = dato as Record<string, unknown>;
  if (Object.keys(obj).length !== claves) {
    throw new HttpStatusError(400, msgError);
  }
  return obj;
}

async function leerOrden(req: IncomingMessage): Promise<string> {
  const obj = leerObjetoEstricto(await leerJson(req, 8192), 1, 'orden no válida');
  if (typeof obj.orden !== 'string') throw new HttpStatusError(400, 'orden no válida');
  return obj.orden;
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

  const aplicarCanvas = (paneles: OrbitPanel[]) => {
    const present = canvasPresentOrbit(paneles, ++revisionCanvas);
    if (present) {
      canvas.apply(present);
      urlsCanvas.clear();
      for (const p of paneles) if (p.url) urlsCanvas.set(p.id, p.url);
    }
    return present;
  };

  const signalDePeticion = (res: ServerResponse): AbortSignal => {
    const conexion = new AbortController();
    res.once('close', () => conexion.abort());
    return AbortSignal.any([conexion.signal, ciclo.signal]);
  };

  const cookieMediapipe = (req: IncomingMessage): string | null => {
    const match = /(?:^|;\s*)orbit-mediapipe=([^;]+)/.exec(req.headers.cookie ?? '');
    return match?.[1] ? decodeURIComponent(match[1]) : null;
  };

  async function manejarCanvasAccion(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const cuerpo = (await leerJson(req, 16_384)) as Record<string, unknown> | null;
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      throw new HttpStatusError(400, 'acción no válida');
    }
    if (typeof cuerpo.canvasId === 'string' && cuerpo.canvasId !== 'orbit' && opts.asistente) {
      const signal = signalDePeticion(res);
      const r = await opts.asistente.canvasAccion(cuerpo, signal);
      if (res.destroyed) return;
      enviarJson(res, r.ok ? 200 : r.status >= 400 ? r.status : 502, {
        ok: r.ok,
        ...(r.data !== undefined ? { data: r.data } : {}),
        ...(r.error ? { error: r.error } : {}),
      });
      return;
    }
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
      enviarJson(res, 400, { error: resultado.error });
      return;
    }
    const { event } = resultado;
    const destino =
      event.action.id === ORBIT_ACCION_ABRIR ? urlsCanvas.get(event.panelId) : undefined;
    enviarJson(res, 200, {
      ok: true,
      duplicate: resultado.duplicate === true,
      ...(destino ? { url: destino } : {}),
    });
  }

  async function manejarEstado(res: ServerResponse): Promise<void> {
    const signal = signalDePeticion(res);
    const [asistente, stardive] = await Promise.all([
      opts.asistente
        ? opts.asistente.estado(signal).catch(() => undefined)
        : Promise.resolve(undefined),
      opts.stardive
        ? opts.stardive.estado(signal).catch(() => undefined)
        : Promise.resolve(undefined),
    ]);
    if (res.destroyed) return;
    enviarJson(res, 200, {
      ok: true,
      vozLive: Boolean(opts.vozLive),
      asistenteDisponible: Boolean(opts.asistente),
      conectores: Boolean(opts.conectoresActivos),
      ...(asistente !== undefined ? { asistente } : {}),
      ...(stardive !== undefined ? { stardive } : {}),
    });
  }

  async function manejarChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const obj = leerObjetoEstricto(await leerJson(req, 16_384), 1, 'petición no válida');
    if (typeof obj.texto !== 'string' || obj.texto.trim().length === 0) {
      throw new HttpStatusError(400, 'Falta el texto del mensaje.');
    }
    if (!opts.asistente) {
      enviarJson(res, 503, { error: 'Asistenta no disponible en este Orbit.' });
      return;
    }
    const signal = signalDePeticion(res);
    const r = await opts.asistente.chat(obj.texto, signal);
    if (res.destroyed) return;
    if (signal.aborted) {
      enviarJson(res, 200, { paneles: [], cerrarTodo: true, resumen: 'Cierro todo.' });
      return;
    }
    if (!r.ok) {
      enviarJson(res, r.status === 401 || r.status === 403 ? r.status : 502, { error: r.error });
      return;
    }
    const { panel, resumen } = panelDesdeRespuestaAsistente(obj.texto, r);
    const present = aplicarCanvas([panel]);
    enviarJson(res, 200, {
      paneles: [panel],
      cerrarTodo: false,
      resumen,
      ...(present ? { canvas: present } : {}),
      ...(r.outage ? { outage: true } : {}),
    });
  }

  async function manejarChatStream(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const obj = leerObjetoEstricto(await leerJson(req, 16_384), 1, 'petición no válida');
    if (typeof obj.texto !== 'string' || obj.texto.trim().length === 0) {
      throw new HttpStatusError(400, 'Falta el texto del mensaje.');
    }
    if (!opts.asistente) {
      enviarJson(res, 503, { error: 'Asistenta no disponible en este Orbit.' });
      return;
    }
    const signal = signalDePeticion(res);
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
    });
    const onDelta = (delta: string): void => {
      if (res.destroyed || signal.aborted) return;
      res.write(`${JSON.stringify({ type: 'delta', delta })}\n`);
    };
    try {
      const r = opts.asistente.chatStream
        ? await opts.asistente.chatStream(obj.texto, onDelta, signal)
        : await opts.asistente.chat(obj.texto, signal);
      if (res.destroyed) return;
      if (signal.aborted) {
        res.write(
          `${JSON.stringify({ type: 'done', paneles: [], cerrarTodo: true, resumen: 'Cierro todo.' })}\n`,
        );
      } else if (!r.ok) {
        res.write(`${JSON.stringify({ type: 'error', error: r.error, status: r.status })}\n`);
      } else {
        const { panel, resumen } = panelDesdeRespuestaAsistente(obj.texto, r);
        const present = aplicarCanvas([panel]);
        res.write(
          `${JSON.stringify({
            type: 'done',
            paneles: [panel],
            cerrarTodo: false,
            resumen,
            ...(present ? { canvas: present } : {}),
            ...(r.outage ? { outage: true } : {}),
          })}\n`,
        );
      }
      res.end();
    } catch {
      if (!res.destroyed) {
        res.write(
          `${JSON.stringify({ type: 'error', error: 'Error al hablar con Asistenta.', status: 502 })}\n`,
        );
        res.end();
      }
    }
  }

  async function manejarVoz(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const mime = String(req.headers['content-type'] ?? '')
      .split(';')[0]
      ?.trim()
      .toLowerCase();
    if (!mime?.startsWith('audio/')) {
      enviarJson(res, 415, { error: 'Se esperaba contenido audio/*.' });
      return;
    }
    const buf = await leerRaw(req, 8 * 1024 * 1024);
    if (buf.length === 0) {
      enviarJson(res, 400, { error: 'Audio vacío.' });
      return;
    }
    if (!opts.asistente) {
      enviarJson(res, 503, { error: 'Asistenta no disponible en este Orbit.' });
      return;
    }
    const signal = signalDePeticion(res);
    const r = await opts.asistente.voz(buf, mime, signal);
    if (res.destroyed) return;
    if (signal.aborted) {
      enviarJson(res, 200, { paneles: [], cerrarTodo: true, resumen: 'Cierro todo.' });
      return;
    }
    if (!r.ok) {
      enviarJson(res, r.status === 401 || r.status === 403 ? r.status : 502, { error: r.error });
      return;
    }
    const { panel, resumen } = panelDesdeRespuestaAsistente(r.oido || 'Mensaje de voz', r);
    const present = aplicarCanvas([panel]);
    enviarJson(res, 200, {
      oido: r.oido,
      text: r.text,
      ...(r.audio ? { audio: r.audio } : {}),
      paneles: [panel],
      cerrarTodo: false,
      resumen,
      ...(present ? { canvas: present } : {}),
    });
  }

  async function manejarAprobar(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const obj = leerObjetoEstricto(await leerJson(req, 8192), 2, 'aprobación no válida');
    if (
      typeof obj.id !== 'string' ||
      obj.id.trim().length === 0 ||
      typeof obj.decision !== 'string' ||
      !DECISIONES_APROBACION.has(obj.decision)
    ) {
      throw new HttpStatusError(400, 'aprobación no válida');
    }
    if (!opts.asistente) {
      enviarJson(res, 503, { error: 'Asistenta no disponible en este Orbit.' });
      return;
    }
    const signal = signalDePeticion(res);
    const r = await opts.asistente.aprobar(
      obj.id,
      obj.decision as 'once' | 'deny',
      signal,
    );
    if (res.destroyed) return;
    const status = r.ok
      ? 200
      : r.status === 401 || r.status === 403 || r.status === 404 || r.status === 409
        ? r.status
        : 502;
    enviarJson(res, status, { ok: r.ok, ...(r.error ? { error: r.error } : {}) });
  }

  async function manejarStardive(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const obj = leerObjetoEstricto(await leerJson(req, 4096), 2, 'petición Stardive no válida');
    if (
      typeof obj.plataforma !== 'string' ||
      !PLATAFORMAS_STARDIVE.has(obj.plataforma) ||
      typeof obj.accion !== 'string' ||
      !ACCIONES_STARDIVE.has(obj.accion)
    ) {
      throw new HttpStatusError(400, 'petición Stardive no válida');
    }
    if (!opts.stardive) {
      enviarJson(res, 503, { error: 'Stardive no está configurado en este Orbit.' });
      return;
    }
    const signal = signalDePeticion(res);
    const r = await opts.stardive.leer(
      obj.plataforma as 'iphone' | 'android',
      obj.accion as 'estado' | 'leer' | 'pantalla',
      signal,
    );
    if (res.destroyed) return;
    if (signal.aborted) {
      enviarJson(res, 200, { paneles: [], cerrarTodo: true, resumen: 'Cierro todo.' });
      return;
    }
    const present = aplicarCanvas([r.panel]);
    enviarJson(res, 200, {
      paneles: [r.panel],
      cerrarTodo: false,
      resumen: r.resumen,
      ...(present ? { canvas: present } : {}),
    });
  }

  async function manejarOrden(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const signal = signalDePeticion(res);
    const orden = await leerOrden(req);
    const plan = planOrbit(orden);
    if (plan.includes('cerrar') && !signal.aborted) {
      ciclo.abort();
      ciclo = new AbortController();
      enviarJson(res, 200, { paneles: [], cerrarTodo: true, resumen: 'Cierro todo.' });
      return;
    }
    if (plan.length === 0 && opts.asistente && !signal.aborted) {
      const chatRes = await opts.asistente.chat(orden, signal);
      if (res.destroyed) return;
      if (signal.aborted) {
        enviarJson(res, 200, { paneles: [], cerrarTodo: true, resumen: 'Cierro todo.' });
        return;
      }
      if (chatRes.ok) {
        const { panel, resumen } = panelDesdeRespuestaAsistente(orden, chatRes);
        const present = aplicarCanvas([panel]);
        enviarJson(res, 200, {
          paneles: [panel],
          cerrarTodo: false,
          resumen,
          ...(present ? { canvas: present } : {}),
        });
        return;
      }
      const panelError: OrbitPanel = {
        id: 'asistente',
        intent: 'asistente',
        titulo: 'Asistenta',
        fuente: 'asistente',
        lineas: [chatRes.error],
      };
      panelError.canvas = canvasDePanel(panelError);
      const present = aplicarCanvas([panelError]);
      enviarJson(res, 200, {
        paneles: [panelError],
        cerrarTodo: false,
        resumen: chatRes.error,
        ...(present ? { canvas: present } : {}),
      });
      return;
    }
    const resultado = signal.aborted ? null : await runOrbit(orden, tools, signal);
    if (res.destroyed) return;
    let r: unknown = { paneles: [], cerrarTodo: true, resumen: 'Cierro todo.' };
    if (!signal.aborted && resultado) {
      const present = aplicarCanvas(resultado.paneles);
      r = { ...resultado, ...(present ? { canvas: present } : {}) };
    }
    enviarJson(res, 200, r);
  }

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
      const pagina = orbitPage({
        vozLive: Boolean(opts.vozLive),
        asistente: Boolean(opts.asistente),
        stardive: Boolean(opts.stardive),
        conectores: Boolean(opts.conectoresActivos),
      });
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
        enviarJson(res, fichero.status, { error: fichero.error });
        return;
      }
      res.writeHead(200, {
        'content-type': fichero.mime,
        'content-length': fichero.bytes.length,
      });
      res.end(fichero.bytes);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/orbit/estado') {
      await manejarEstado(res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/orbit/canvas/action') {
      await manejarCanvasAccion(req, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/orbit/chat') {
      await manejarChat(req, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/orbit/chat/stream') {
      await manejarChatStream(req, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/orbit/voz') {
      await manejarVoz(req, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/orbit/aprobar') {
      await manejarAprobar(req, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/orbit/stardive') {
      await manejarStardive(req, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/orbit/orden') {
      await manejarOrden(req, res);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('No encontrado.');
  }

  const server: Server = createServer((req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-frame-options', 'DENY');
    void responder(req, res).catch((err) => {
      if (res.destroyed || res.headersSent) return;
      const status = err instanceof HttpStatusError ? err.status : 400;
      const error = err instanceof HttpStatusError ? err.message : 'orden no válida';
      enviarJson(res, status, { error });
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
