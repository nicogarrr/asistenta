import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderPage } from '../src/webui/page.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';

const TOKEN = 'secreto-stardive-stream-42';
const SECRET_PUENTE = 'secreto-puente-movil-999';

const PNG_MIN =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PDF_MIN = 'data:application/pdf;base64,JVBERi0xLjQK';

describe('panel: /api/chat/stream, /api/stardive y página', () => {
  const liberados: number[] = [];
  const llamadasChat: Array<{
    text: string;
    pestana?: string;
    sessionKey?: string;
    tieneSignal: boolean;
  }> = [];

  const deps: WebUiDeps = {
    token: TOKEN,
    status: () => ({ ok: true }),
    sessions: () => [],
    memory: () => [],
    auditVerify: () => ({ ok: true }),
    registrarTurno: () => {
      const id = liberados.length + 1;
      return () => {
        liberados.push(id);
      };
    },
    chat: async (text, opts) => {
      llamadasChat.push({
        text,
        ...(opts?.pestana ? { pestana: opts.pestana } : {}),
        ...(opts?.sessionKey ? { sessionKey: opts.sessionKey } : {}),
        tieneSignal: Boolean(opts?.signal),
      });
      if (text === '__boom__') {
        throw new Error('fallo simulado');
      }
      opts?.onDelta?.('Hola ');
      opts?.onDelta?.('mundo');
      return {
        text: 'Hola mundo',
        images: [PNG_MIN],
        files: [{ name: 'informe.pdf', url: PDF_MIN }],
      };
    },
  };

  let ui: Awaited<ReturnType<typeof startWebUi>>;

  beforeAll(async () => {
    ui = await startWebUi(deps);
  });

  afterAll(async () => {
    await ui.close();
  });

  it('POST /api/chat/stream exige Bearer y valida texto', async () => {
    const sinAuth = await fetch(new URL('/api/chat/stream', ui.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'hola' }),
    });
    expect(sinAuth.status).toBe(401);

    const vacio = await fetch(new URL('/api/chat/stream', ui.url), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: '   ' }),
    });
    expect(vacio.status).toBe(400);
  });

  it('POST /api/chat/stream responde 503 si falta deps.chat', async () => {
    const local = await startWebUi({
      token: TOKEN,
      status: () => ({ ok: true }),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({ ok: true }),
    });
    try {
      const res = await fetch(new URL('/api/chat/stream', local.url), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text: 'hola' }),
      });
      expect(res.status).toBe(503);
    } finally {
      await local.close();
    }
  });

  it('POST /api/chat/stream emite deltas NDJSON, done con imágenes/archivos y libera turno', async () => {
    llamadasChat.length = 0;
    liberados.length = 0;
    const vistaHex = '0123456789abcdef0123456789abcdef';
    const res = await fetch(new URL('/api/chat/stream', ui.url), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/json',
        'X-Asistenta-Vista': vistaHex,
      },
      body: JSON.stringify({ text: 'dime hola', sessionKey: 'agent:main:main' }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    const raw = await res.text();
    const eventos = raw
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);

    expect(eventos).toEqual([
      { type: 'delta', delta: 'Hola ' },
      { type: 'delta', delta: 'mundo' },
      {
        type: 'done',
        text: 'Hola mundo',
        images: [PNG_MIN],
        files: [{ name: 'informe.pdf', url: PDF_MIN }],
      },
    ]);
    expect(llamadasChat).toEqual([
      {
        text: 'dime hola',
        pestana: vistaHex,
        sessionKey: 'agent:main:main',
        tieneSignal: true,
      },
    ]);
    expect(liberados.length).toBe(1);
  });

  it('POST /api/chat/stream emite evento error en NDJSON si deps.chat falla', async () => {
    const res = await fetch(new URL('/api/chat/stream', ui.url), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: '__boom__' }),
    });
    expect(res.status).toBe(200);
    const eventos = (await res.text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(eventos).toEqual([{ type: 'error', error: 'fallo simulado' }]);
  });

  it('GET /api/stardive exige Bearer y devuelve stardiveStatus inyectado', async () => {
    const sinAuth = await fetch(new URL('/api/stardive', ui.url));
    expect(sinAuth.status).toBe(401);

    const inyectado = {
      ok: true,
      stardive: {
        activo: true,
        conectado: true,
        salud: { ok: true, backends: ['android'], ocupado: {} },
      },
      orbit: { activo: true, puerto: 8791 },
    };
    const local = await startWebUi({
      token: TOKEN,
      status: () => ({ ok: true }),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({ ok: true }),
      stardiveStatus: () => inyectado,
    });
    try {
      const res = await fetch(new URL('/api/stardive', local.url), {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual(inyectado);
    } finally {
      await local.close();
    }
  });

  it('GET /api/stardive con sonda por defecto detecta Orbit local y nunca filtra secretos', async () => {
    const srv = createServer();
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address();
    const orbitPort = typeof addr === 'object' && addr ? addr.port : 8791;

    const prevPuente = process.env.PA_MOVIL_PUENTE;
    const prevPuenteToken = process.env.PA_MOVIL_PUENTE_TOKEN;
    const prevOrbitPort = process.env.PA_ORBIT_PORT;
    const prevWebToken = process.env.PA_WEB_TOKEN;
    process.env.PA_MOVIL_PUENTE = '0';
    process.env.PA_MOVIL_PUENTE_TOKEN = SECRET_PUENTE;
    process.env.PA_WEB_TOKEN = TOKEN;
    process.env.PA_ORBIT_PORT = String(orbitPort);

    try {
      const res = await fetch(new URL('/api/stardive', ui.url), {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(res.status).toBe(200);
      const raw = await res.text();
      expect(raw).not.toContain(TOKEN);
      expect(raw).not.toContain(SECRET_PUENTE);
      const body = JSON.parse(raw) as {
        ok: boolean;
        stardive: { activo: boolean; conectado: boolean };
        orbit: { activo: boolean; puerto: number };
      };
      expect(body).toEqual({
        ok: true,
        stardive: { activo: false, conectado: false },
        orbit: { activo: true, puerto: orbitPort },
      });
    } finally {
      if (prevPuente === undefined) delete process.env.PA_MOVIL_PUENTE;
      else process.env.PA_MOVIL_PUENTE = prevPuente;
      if (prevPuenteToken === undefined) delete process.env.PA_MOVIL_PUENTE_TOKEN;
      else process.env.PA_MOVIL_PUENTE_TOKEN = prevPuenteToken;
      if (prevOrbitPort === undefined) delete process.env.PA_ORBIT_PORT;
      else process.env.PA_ORBIT_PORT = prevOrbitPort;
      if (prevWebToken === undefined) delete process.env.PA_WEB_TOKEN;
      else process.env.PA_WEB_TOKEN = prevWebToken;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('renderPage() incluye #sec-stardive, protege refrescarTodo() y no tiene https:// literal ni innerHTML', () => {
    const html = renderPage();
    expect(html).toContain('id="sec-stardive"');
    expect(html).toContain('id="refrescar-stardive"');
    expect(html).toContain('data-vista="sistema"');
    expect(html).toContain('cargarStardive');
    expect(html).toMatch(/sesionEstado\s*!==\s*'ok'\s*\?\s*cargarEstado\(\)/);
    expect(html).not.toMatch(/(?:src|href|action)\s*=\s*["']?(?:https?:)?\/\//i);
    expect(html).not.toContain('innerHTML');
  });
});
