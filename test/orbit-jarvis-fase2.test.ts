import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RegistroConexiones, type TokenStore } from '../src/conexiones/ficha.js';
import { encodePng } from '../src/entregables/png.js';
import { crearPuenteAsistente, type OrbitAsistenteBridge } from '../src/orbit/asistente.js';
import { orbitCommand } from '../src/orbit/cli.js';
import { orbitToolResultados, orbitToolsConectores } from '../src/orbit/conectores.js';
import {
  detectarZoomBimanual,
  interpretarOrdenAprobacion,
  type Landmark,
  planOrbit,
  runOrbit,
} from '../src/orbit/core.js';
import { orbitPage } from '../src/orbit/page.js';
import { startOrbitServer } from '../src/orbit/server.js';
import { panelTokenPath } from '../src/panel-token.js';

const cierres: Array<() => Promise<void>> = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const cerrar of cierres.splice(0).reverse()) await cerrar();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function crearDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-f2-'));
  dirs.push(dir);
  return dir;
}

function manoPinza(cx: number, cy: number, cerrada: boolean): Landmark[] {
  const lm: Landmark[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy }));
  lm[4] = { x: cx, y: cy };
  lm[8] = cerrada ? { x: cx + 0.01, y: cy + 0.01 } : { x: cx + 0.2, y: cy + 0.2 };
  return lm;
}

function crearRegistroGithub(repos: string[], conectar = true) {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => mapa.get(k),
    set: async (k, v) => {
      mapa.set(k, v);
    },
    delete: async (k) => mapa.delete(k),
  };
  const reg = new RegistroConexiones({ tokens, newId: () => 'gh-1' });
  const ficha = reg.crear('github', 'nico');
  if (conectar) {
    return reg
      .confirmar(ficha.id, {
        alcances: ['leer'],
        recursos: repos,
        token: 'ghp_secreto_no_filtrar_123456',
      })
      .then(() => ({ reg, fichaId: ficha.id }));
  }
  return Promise.resolve({ reg, fichaId: ficha.id });
}

function puenteMock(overrides: Partial<OrbitAsistenteBridge> = {}): OrbitAsistenteBridge {
  return {
    chat: async (texto) => ({ ok: true, text: `Respuesta a: ${texto}` }),
    voz: async () => ({ ok: true, text: 'Voz ok' }),
    estado: async () => ({ conectado: true, aprobaciones: [] }),
    aprobar: async () => ({ ok: true, status: 200 }),
    canvasAccion: async () => ({ ok: true, status: 200, data: { handled: true } }),
    ...overrides,
  };
}

describe('Orbit Fase 2: núcleo puro (GitHub, aprobaciones por voz, zoom bimanual)', () => {
  it('planOrbit detecta github y PRs en orden de aparición', () => {
    expect(planOrbit('abre github y mis PRs')).toEqual(['github']);
    expect(planOrbit('revisa tareas, github y correo')).toEqual(['tareas', 'github', 'correo']);
  });

  it('interpretarOrdenAprobacion solo acepta órdenes concisas y rechaza frases normales', () => {
    expect(interpretarOrdenAprobacion('aprueba')).toBe('once');
    expect(interpretarOrdenAprobacion('  Aprueba una vez. ')).toBe('once');
    expect(interpretarOrdenAprobacion('acepta')).toBe('once');
    expect(interpretarOrdenAprobacion('permite')).toBe('once');
    // La aprobación permanente nunca se concede por voz/texto en Orbit.
    expect(interpretarOrdenAprobacion('aprueba siempre')).toBeNull();
    expect(interpretarOrdenAprobacion('Acepta siempre!')).toBeNull();
    expect(interpretarOrdenAprobacion('permite siempre')).toBeNull();
    expect(interpretarOrdenAprobacion('deniega')).toBe('deny');
    expect(interpretarOrdenAprobacion('rechaza')).toBe('deny');
    expect(interpretarOrdenAprobacion('cancela')).toBe('deny');
    expect(interpretarOrdenAprobacion('no apruebes')).toBe('deny');

    // Preguntas o frases largas nunca deben disparar aprobación accidental.
    expect(interpretarOrdenAprobacion('¿qué aprueba el comité hoy?')).toBeNull();
    expect(interpretarOrdenAprobacion('dime si aprueba la prueba')).toBeNull();
    expect(interpretarOrdenAprobacion('cancela mi cita de mañana')).toBeNull();
    expect(interpretarOrdenAprobacion('')).toBeNull();
  });

  it('detectarZoomBimanual detecta dos pinzas simultáneas y descarta una sola mano', () => {
    const m1 = manoPinza(0.2, 0.4, true);
    const m2 = manoPinza(0.8, 0.4, true);
    const zoom = detectarZoomBimanual([m1, m2]);
    expect(zoom).not.toBeNull();
    expect(zoom?.distancia).toBeCloseTo(0.6, 2);
    expect(zoom?.centro.x).toBeCloseTo(0.505, 2);
    expect(zoom?.centro.y).toBeCloseTo(0.405, 2);

    // Una sola mano o una mano abierta devuelve null.
    expect(detectarZoomBimanual([m1])).toBeNull();
    expect(detectarZoomBimanual([m1, manoPinza(0.8, 0.4, false)])).toBeNull();
  });
});

describe('Orbit Fase 2: conectores GitHub y resultados', () => {
  it('toolGithub lee hasta 3 repos en solo lectura, formatea borradores y nunca filtra tokens', async () => {
    const { reg } = await crearRegistroGithub(
      ['nicogarrr/asistenta', 'nicogarrr/orbit', 'nicogarrr/docs', 'nicogarrr/extra'],
      true,
    );
    const reposLeidos: string[] = [];
    const tools = orbitToolsConectores({
      registro: reg,
      leerPrs: async (_r, _id, repo) => {
        reposLeidos.push(repo);
        if (repo === 'nicogarrr/orbit') throw new Error('rate limit');
        return [
          {
            numero: 42,
            titulo: 'Mejora <b>HUD</b>\ncon salto',
            borrador: repo === 'nicogarrr/docs',
            actualizada: '2026-12-18T10:00:00Z',
          },
        ];
      },
    });
    expect(tools.every((t) => t.soloLocal)).toBe(true);

    const res = await runOrbit('mis PRs de github', tools);
    expect(reposLeidos).toEqual(['nicogarrr/asistenta', 'nicogarrr/orbit', 'nicogarrr/docs']);
    const panel = res.paneles[0];
    expect(panel?.intent).toBe('github');
    expect(panel?.lineas).toEqual([
      '#42 Mejora <b>HUD</b> con salto (nicogarrr/asistenta)',
      'nicogarrr/orbit: rate limit',
      '#42 Mejora <b>HUD</b> con salto [borrador] (nicogarrr/docs)',
    ]);
    expect(JSON.stringify(panel?.canvas)).not.toContain('<b>');
    expect(JSON.stringify(res)).not.toContain('ghp_secreto_no_filtrar_123456');
  });

  it('toolGithub sin conexión o sin repos da guía honesta', async () => {
    const { reg } = await crearRegistroGithub([], false);
    const tools = orbitToolsConectores({ registro: reg });
    const res = await runOrbit('github', tools);
    expect(res.paneles[0]?.lineas[0]).toContain('/conexiones → Conectar una app → GitHub');
  });

  it('toolResultados delega en OrbitAsistenteBridge cuando está conectado y conserva media', async () => {
    const { reg } = await crearRegistroGithub([], false);
    const png = encodePng(1, 1, new Uint8Array([0, 255, 0]));
    const imgData = `data:image/png;base64,${png.toString('base64')}`;
    const bridge = puenteMock({
      chat: async (orden) => ({
        ok: true,
        text: `Marcador para ${orden}\nMadrid 2 - 1 Bilbao`,
        images: [imgData],
        files: [{ name: 'acta.txt', url: 'data:text/plain;base64,SG9sYQ==' }],
      }),
    });
    const tools = orbitToolsConectores({ registro: reg, asistente: bridge });
    const res = await runOrbit('resultados de fútbol', tools);
    expect(res.paneles[0]?.intent).toBe('resultados');
    expect(res.paneles[0]?.fuente).toBe('asistente');
    expect(res.paneles[0]?.lineas).toEqual([
      'Marcador para resultados de fútbol',
      'Madrid 2 - 1 Bilbao',
    ]);
    expect(res.paneles[0]?.imagenes).toEqual([imgData]);
    expect(res.paneles[0]?.archivos).toEqual([
      { name: 'acta.txt', url: 'data:text/plain;base64,SG9sYQ==' },
    ]);

    const sinBridge = orbitToolResultados();
    const vacio = await runOrbit('resultados', [sinBridge]);
    expect(vacio.paneles[0]?.lineas[0]).toBe('Sin fuente de resultados conectada todavía.');
  });

  it('cli.ts cablea asistente en conectores y en resultados por defecto', async () => {
    const dir = crearDir();
    writeFileSync(panelTokenPath(dir), 'panel-token-cli-1234567890-00000001');
    const serverWeb = createServer((req, res) => {
      if (req.url === '/api/chat' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ text: 'Resultado directo Asistenta' }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((ok) => serverWeb.listen(0, '127.0.0.1', ok));
    cierres.push(
      () =>
        new Promise<void>((ok) => {
          serverWeb.close(() => ok());
          serverWeb.closeAllConnections();
        }),
    );
    const addr = serverWeb.address();
    if (!addr || typeof addr === 'string') throw new Error('sin puerto');

    let toolsPasadas: Awaited<ReturnType<typeof runOrbit>> | undefined;
    const code = await orbitCommand([], {
      env: { PA_WEB_PORT: String(addr.port) },
      stateDir: dir,
      print: () => {},
      start: async (cfg) => {
        toolsPasadas = await runOrbit('resultados de hoy', cfg?.tools ?? []);
        return { port: 0, token: 't', close: async () => {} };
      },
      waitStop: async () => {},
    });
    expect(code).toBe(0);
    expect(toolsPasadas?.paneles[0]?.lineas).toEqual(['Resultado directo Asistenta']);
  });
});

describe('Orbit Fase 2: servidor streaming NDJSON, proxy Canvas y puente chatStream', () => {
  it('POST /api/orbit/chat/stream emite deltas NDJSON y done final', async () => {
    const s = await startOrbitServer({
      port: 0,
      token: 'tok-stream',
      asistente: puenteMock({
        chatStream: async (texto, onDelta) => {
          onDelta('Hola ');
          onDelta('mundo');
          return { ok: true, text: `Hola mundo (${texto})` };
        },
      }),
    });
    cierres.push(s.close);

    const res = await fetch(`http://127.0.0.1:${s.port}/api/orbit/chat/stream?t=tok-stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ texto: 'prueba' }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');
    const lines = (await res.text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines[0]).toEqual({ type: 'delta', delta: 'Hola ' });
    expect(lines[1]).toEqual({ type: 'delta', delta: 'mundo' });
    expect(lines[2]?.type).toBe('done');
    expect(lines[2]?.cerrarTodo).toBe(false);
    expect(lines[2]?.resumen).toContain('Hola mundo (prueba)');
  });

  it('POST /api/orbit/chat/stream hace fallback a chat() si chatStream no existe', async () => {
    const s = await startOrbitServer({
      port: 0,
      token: 'tok-fallback',
      asistente: puenteMock({
        chat: async (texto) => ({ ok: true, text: `Sin stream: ${texto}` }),
      }),
    });
    cierres.push(s.close);

    const res = await fetch(`http://127.0.0.1:${s.port}/api/orbit/chat/stream?t=tok-fallback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ texto: 'hola' }),
    });
    expect(res.status).toBe(200);
    const lines = (await res.text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.type).toBe('done');
    expect(lines[0]?.resumen).toBe('Sin stream: hola');
  });

  it('POST /api/orbit/canvas/action reenvía canvasId del daemon a asistente y mantiene orbit local', async () => {
    const canvasAccion = vi.fn(async (body: Record<string, unknown>) => ({
      ok: true,
      status: 200,
      data: { recibido: body.actionId },
    }));
    const s = await startOrbitServer({
      port: 0,
      token: 'tok-canvas',
      asistente: puenteMock({ canvasAccion }),
    });
    cierres.push(s.close);

    // Local orbit canvasId sigue yendo al CanvasStore local.
    await fetch(`http://127.0.0.1:${s.port}/api/orbit/orden?t=tok-canvas`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orden: 'pon música' }),
    });
    const localRes = await fetch(
      `http://127.0.0.1:${s.port}/api/orbit/canvas/action?t=tok-canvas`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          canvasId: 'orbit',
          panelId: 'musica',
          actionId: 'abrir-enlace',
          eventId: 'ev-local-1',
        }),
      },
    );
    expect(localRes.status).toBe(200);
    expect(canvasAccion).not.toHaveBeenCalled();

    // Un canvasId externo (daemon) se reenvía al puente de Asistenta.
    const daemonRes = await fetch(
      `http://127.0.0.1:${s.port}/api/orbit/canvas/action?t=tok-canvas`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          canvasId: 'daemon-main',
          panelId: 'p1',
          actionId: 'confirmar',
          eventId: 'ev-daemon-1',
        }),
      },
    );
    expect(daemonRes.status).toBe(200);
    expect(await daemonRes.json()).toEqual({ ok: true, data: { recibido: 'confirmar' } });
    expect(canvasAccion).toHaveBeenCalledOnce();
  });

  it('crearPuenteAsistente.chatStream lee NDJSON y cae a /api/chat en 404', async () => {
    const dir = crearDir();
    const tokenStream = 'tok-puente-stream-0001-abcdef123456';
    writeFileSync(panelTokenPath(dir), tokenStream);
    let modo404 = false;
    const srv = createServer((req, res) => {
      if (req.headers.authorization !== `Bearer ${tokenStream}`) {
        res.writeHead(401).end();
        return;
      }
      if (req.url === '/api/chat/stream' && req.method === 'POST') {
        if (modo404) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.write(`${JSON.stringify({ type: 'delta', delta: 'Uno ' })}\n`);
        res.write(`${JSON.stringify({ type: 'delta', delta: 'dos' })}\n`);
        res.end(`${JSON.stringify({ type: 'done', text: 'Uno dos' })}\n`);
        return;
      }
      if (req.url === '/api/chat' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ text: 'Fallback /api/chat' }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    cierres.push(
      () =>
        new Promise<void>((ok) => {
          srv.close(() => ok());
          srv.closeAllConnections();
        }),
    );
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('sin puerto');

    const bridge = crearPuenteAsistente({ PA_WEB_PORT: String(addr.port) }, dir, 8799);
    expect(bridge?.chatStream).toBeTypeOf('function');
    if (!bridge?.chatStream) throw new Error('falta chatStream');

    const deltas: string[] = [];
    const r1 = await bridge.chatStream('hola', (d) => deltas.push(d));
    expect(deltas).toEqual(['Uno ', 'dos']);
    expect(r1).toEqual({ ok: true, text: 'Uno dos' });

    modo404 = true;
    const r2 = await bridge.chatStream('hola', () => {});
    expect(r2).toEqual({ ok: true, text: 'Fallback /api/chat' });
  });
});

describe('Orbit Fase 2: página HTML, invariantes CSP/DOM y controles', () => {
  it('mantiene un solo <script>, cero innerHTML, nuevos controles y CSP SHA-256 válido', async () => {
    const html = orbitPage({ asistente: true, conectores: true, vozLive: true });
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    expect(html).not.toContain('innerHTML');
    expect(html).toContain('id="manos-libres"');
    expect(html).toContain('data-orden="github"');
    expect(html).toContain('id="cancelar-stream"');

    const s = await startOrbitServer({ port: 0, token: 'tok-p2-csp' });
    cierres.push(s.close);
    const resp = await fetch(`http://127.0.0.1:${s.port}/?t=tok-p2-csp`);
    const body = await resp.text();
    const scriptBody = /<script>([\s\S]*?)<\/script>/.exec(body)?.[1] ?? '';
    const hash = createHash('sha256').update(scriptBody.replace(/\r\n?/g, '\n')).digest('base64');
    expect(resp.headers.get('content-security-policy')).toContain(`'sha256-${hash}'`);
  });

  it('intercepta aprobaciones por voz/texto y aplica wake-word en modo manos libres', async () => {
    const { document } = parseHTML(orbitPage({ asistente: true }));
    const fetchCalls: Array<{ url: string; body?: string }> = [];
    let recInst:
      | {
          onresult: (e: unknown) => void;
          continuous?: boolean;
          start: () => void;
          abort: () => void;
        }
      | undefined;
    class DictadoMock {
      continuous = false;
      start = vi.fn();
      abort = vi.fn();
      onresult = (_e: unknown) => {};
      constructor() {
        recInst = this;
      }
    }
    const locuciones: string[] = [];
    const ventana = Object.assign(new EventTarget(), {
      SpeechRecognition: DictadoMock,
      addEventListener: () => {},
    });

    const estadoResp = {
      ok: true,
      asistente: {
        conectado: true,
        aprobaciones: [{ id: 'ap-99', tool: 'shell', summary: 'Ejecutar dir' }],
        canvas: {
          state: {
            canvasId: 'daemon-1',
            revision: 3,
            panels: [
              {
                id: 'p-daemon',
                title: 'Panel Daemon',
                components: [
                  { kind: 'text', text: 'Estado del sistema' },
                  { kind: 'metric', label: 'CPU', value: '12%' },
                  { kind: 'button', actionId: 'refrescar', label: 'Refrescar' },
                ],
                actions: [{ id: 'refrescar', label: 'Refrescar' }],
              },
            ],
          },
        },
      },
    };

    runInNewContext(document.querySelector('script')?.textContent ?? '', {
      window: ventana,
      location: { search: '?t=prueba', host: '127.0.0.1:8791', protocol: 'http:' },
      URLSearchParams,
      document,
      AbortController,
      setTimeout,
      clearTimeout,
      setInterval: () => 0,
      navigator: { mediaDevices: {} },
      fetch: async (url: string, opts?: { body?: string }) => {
        fetchCalls.push({ url, ...(opts?.body ? { body: opts.body } : {}) });
        if (url.includes('/api/orbit/estado')) {
          return { ok: true, status: 200, json: async () => estadoResp };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      },
      SpeechSynthesisUtterance: class {
        text: string;
        constructor(t: string) {
          this.text = t;
        }
      },
      speechSynthesis: {
        cancel: () => {},
        speak: (u: { text: string }) => locuciones.push(u.text),
      },
    });

    await new Promise((r) => setTimeout(r, 20));
    // Daemon canvas A2UI auto-renderizado en #paneles.
    const daemonPanel = document.querySelector('[data-canvas-origen="daemon"]');
    expect(daemonPanel).not.toBeNull();
    expect(daemonPanel?.getAttribute('data-canvas-id')).toBe('daemon-1');
    expect(daemonPanel?.textContent).toContain('Estado del sistema');
    expect(daemonPanel?.textContent).toContain('12%');

    // Aprobación pendiente con data-aprobar-id + orden por voz/texto "aprueba".
    const card = document.querySelector('[data-aprobar-id="ap-99"]');
    expect(card).not.toBeNull();
    const ordenInput = document.getElementById('orden') as HTMLInputElement;
    ordenInput.value = 'aprueba';
    document.getElementById('enviar')?.click();
    await new Promise((r) => setTimeout(r, 20));

    const aprobarCall = fetchCalls.find((c) => c.url.includes('/api/orbit/aprobar'));
    expect(aprobarCall).toBeDefined();
    expect(JSON.parse(aprobarCall?.body ?? '{}')).toEqual({ id: 'ap-99', decision: 'once' });
    expect(fetchCalls.some((c) => c.url.includes('/api/orbit/orden'))).toBe(false);
    expect(locuciones).toContain('Aprobación concedida.');

    // Manos libres: activa continuous = true y filtra wake word.
    document.getElementById('manos-libres')?.click();
    expect(document.getElementById('manos-libres')?.getAttribute('aria-pressed')).toBe('true');
    expect(recInst?.continuous).toBe(true);
    recInst?.onresult({ results: [[{ transcript: 'charla sin palabra clave' }]] });
    expect(fetchCalls.some((c) => c.url.includes('/api/orbit/orden'))).toBe(false);
    recInst?.onresult({ results: [[{ transcript: 'Oye Jarvis, abre github' }]] });
    await new Promise((r) => setTimeout(r, 10));
    const ordenCall = fetchCalls.find((c) => c.url.includes('/api/orbit/orden'));
    expect(ordenCall?.body).toBe(JSON.stringify({ orden: 'abre github' }));
  });

  it('stream en modo Asistenta pinta deltas en vivo en #panel-asistente y permite cancelar con #cancelar-stream', async () => {
    const { document } = parseHTML(orbitPage({ asistente: true }));
    const locuciones: string[] = [];
    const signals: AbortSignal[] = [];
    const ventana = Object.assign(new EventTarget(), {
      addEventListener: () => {},
    });

    const enc = new TextEncoder();
    let emitChunk: ((chunk: Uint8Array) => void) | undefined;
    let closeStream: (() => void) | undefined;

    runInNewContext(document.querySelector('script')?.textContent ?? '', {
      window: ventana,
      location: { search: '?t=prueba', host: '127.0.0.1:8791', protocol: 'http:' },
      URLSearchParams,
      document,
      AbortController,
      ReadableStream,
      TextDecoder,
      setTimeout,
      clearTimeout,
      setInterval: () => 0,
      navigator: { mediaDevices: {} },
      fetch: async (url: string, opts?: { signal?: AbortSignal }) => {
        if (opts?.signal) signals.push(opts.signal);
        if (url.includes('/api/orbit/estado')) {
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            emitChunk = (c) => controller.enqueue(c);
            closeStream = () => controller.close();
          },
        });
        return { ok: true, status: 200, body: stream };
      },
      SpeechSynthesisUtterance: class {
        text: string;
        constructor(t: string) {
          this.text = t;
        }
      },
      speechSynthesis: {
        cancel: () => {},
        speak: (u: { text: string }) => locuciones.push(u.text),
      },
    });

    // Cambiar a modo Asistenta y enviar pregunta.
    document.getElementById('acceso-asistenta')?.click();
    const ordenInput = document.getElementById('orden') as HTMLInputElement;
    ordenInput.value = 'explica orbit';
    document.getElementById('enviar')?.click();
    await new Promise((r) => setTimeout(r, 10));

    const cancelarBtn = document.getElementById('cancelar-stream');
    expect(cancelarBtn?.hidden).toBe(false);
    expect(document.getElementById('panel-asistente')?.classList.contains('panel-streaming')).toBe(
      true,
    );

    emitChunk?.(enc.encode(`${JSON.stringify({ type: 'delta', delta: 'Primera parte ' })}\n`));
    await new Promise((r) => setTimeout(r, 10));
    expect(document.getElementById('panel-asistente')?.textContent).toContain('Primera parte');

    // Cancelar aborta la petición en vuelo y oculta #cancelar-stream.
    cancelarBtn?.click();
    closeStream?.();
    await new Promise((r) => setTimeout(r, 10));
    expect(signals.some((s) => s.aborted)).toBe(true);
    expect(cancelarBtn?.hidden).toBe(true);
    expect(document.getElementById('estado')?.textContent).toBe('Respuesta detenida.');
  });
});
