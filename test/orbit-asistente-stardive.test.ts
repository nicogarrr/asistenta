import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodePng } from '../src/entregables/png.js';
import { crearPuenteAsistente } from '../src/orbit/asistente.js';
import { orbitPage } from '../src/orbit/page.js';
import { startOrbitServer } from '../src/orbit/server.js';
import { crearPuenteStardive } from '../src/orbit/stardive.js';
import { panelTokenPath } from '../src/panel-token.js';
import { startWebUi } from '../src/webui/server.js';

const TOKEN_PANEL = 'panel-token-orbit-integracion-00001';
const cierres: Array<() => Promise<void>> = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const cerrar of cierres.splice(0).reverse()) await cerrar();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function crearDir() {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-int-'));
  dirs.push(dir);
  return dir;
}

describe('Orbit + Asistenta real + Stardive solo lectura', () => {
  it('enruta órdenes naturales de /api/orbit/orden a /api/chat real con imágenes y sin filtrar el token', async () => {
    const dir = crearDir();
    writeFileSync(panelTokenPath(dir), TOKEN_PANEL);
    const pngBytes = encodePng(2, 2, new Uint8Array(2 * 2 * 3).fill(0x20));
    const web = await startWebUi({
      token: TOKEN_PANEL,
      status: () => ({ model: 'deepseek-v4.1-flash', provider: 'opencode-go', threads: 2 }),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({ ok: true }),
      chat: async (text) => ({
        text: `Hola desde Asistenta real para: ${text}\nSegunda línea con detalles.`,
        images: [`data:image/png;base64,${pngBytes.toString('base64')}`],
      }),
    });
    cierres.push(web.close);

    const puertoPanel = Number(new URL(web.url).port);
    const asistente = crearPuenteAsistente(
      { PA_WEB_PORT: String(puertoPanel), PA_WEB_TOKEN: '' },
      dir,
      8799,
    );
    expect(asistente).not.toBeNull();
    const orbit = await startOrbitServer({
      port: 0,
      token: 'orbit-token-1',
      asistente: asistente ?? undefined,
    });
    cierres.push(orbit.close);

    const res = await fetch(`http://127.0.0.1:${orbit.port}/api/orbit/orden?t=${orbit.token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orden: 'explícame qué tiempo hace hoy en Madrid' }),
    });
    expect(res.status).toBe(200);
    const cuerpo = (await res.json()) as {
      cerrarTodo: boolean;
      resumen: string;
      paneles: Array<{
        id: string;
        intent: string;
        fuente?: string;
        lineas: string[];
        imagenes?: string[];
      }>;
      canvas?: { type: string; panels: Array<{ id: string }> };
    };
    expect(cuerpo.cerrarTodo).toBe(false);
    expect(cuerpo.paneles).toHaveLength(1);
    expect(cuerpo.paneles[0]?.intent).toBe('asistente');
    expect(cuerpo.paneles[0]?.fuente).toBe('asistente');
    expect(cuerpo.paneles[0]?.lineas[0]).toContain('Hola desde Asistenta real');
    expect(cuerpo.paneles[0]?.imagenes?.[0]).toMatch(/^data:image\/png;base64,/);
    expect(cuerpo.canvas?.type).toBe('canvas.present');
    expect(JSON.stringify(cuerpo)).not.toContain(TOKEN_PANEL);
  });

  it('expone /api/orbit/chat, /api/orbit/estado, /api/orbit/aprobar y revoca al rotar el token', async () => {
    const dir = crearDir();
    writeFileSync(panelTokenPath(dir), TOKEN_PANEL);
    const approve = vi.fn(async () => true);
    const pendientes = [
      { id: 'ap-1', tool: 'movil_control', summary: 'Tocar Enviar en iPhone', onceOnly: true },
    ];
    const web = await startWebUi({
      token: TOKEN_PANEL,
      status: () => ({ model: 'gemini-4', provider: 'google', threads: 1, uptimeSeconds: 42 }),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({ ok: true }),
      approvals: () => pendientes,
      approve,
      chat: async (text) => ({ text: `Chat directo: ${text}` }),
    });
    cierres.push(web.close);

    const puertoPanel = Number(new URL(web.url).port);
    const asistente = crearPuenteAsistente(
      { PA_WEB_PORT: String(puertoPanel), PA_WEB_TOKEN: '' },
      dir,
      8799,
    );
    const orbit = await startOrbitServer({
      port: 0,
      token: 'orbit-token-2',
      asistente: asistente ?? undefined,
    });
    cierres.push(orbit.close);

    const estadoRes = await fetch(
      `http://127.0.0.1:${orbit.port}/api/orbit/estado?t=${orbit.token}`,
    );
    expect(estadoRes.status).toBe(200);
    const estado = (await estadoRes.json()) as {
      asistenteDisponible: boolean;
      asistente?: {
        conectado: boolean;
        model?: string;
        aprobaciones: Array<{ id: string }>;
      };
    };
    expect(estado.asistenteDisponible).toBe(true);
    expect(estado.asistente?.conectado).toBe(true);
    expect(estado.asistente?.model).toBe('gemini-4');
    expect(estado.asistente?.aprobaciones[0]?.id).toBe('ap-1');

    const chatRes = await fetch(`http://127.0.0.1:${orbit.port}/api/orbit/chat?t=${orbit.token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ texto: 'dame un resumen' }),
    });
    expect(chatRes.status).toBe(200);
    const chatBody = (await chatRes.json()) as { paneles: Array<{ lineas: string[] }> };
    expect(chatBody.paneles[0]?.lineas[0]).toBe('Chat directo: dame un resumen');

    const badAprobar = await fetch(
      `http://127.0.0.1:${orbit.port}/api/orbit/aprobar?t=${orbit.token}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'ap-1', decision: 'inventada' }),
      },
    );
    expect(badAprobar.status).toBe(400);

    const okAprobar = await fetch(
      `http://127.0.0.1:${orbit.port}/api/orbit/aprobar?t=${orbit.token}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'ap-1', decision: 'once' }),
      },
    );
    expect(okAprobar.status).toBe(200);
    expect(approve).toHaveBeenCalledWith('ap-1', 'once');

    // Al rotar el token del panel, la sesión Orbit queda revocada para siempre.
    writeFileSync(panelTokenPath(dir), 'otro-token-rotado-00000000000001');
    const revocado = await fetch(`http://127.0.0.1:${orbit.port}/api/orbit/chat?t=${orbit.token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ texto: 'hola' }),
    });
    expect(revocado.status).toBe(401);

    // Incluso restaurando el token original, la sesión abortada no revive.
    writeFileSync(panelTokenPath(dir), TOKEN_PANEL);
    const sigueRevocado = await fetch(
      `http://127.0.0.1:${orbit.port}/api/orbit/chat?t=${orbit.token}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ texto: 'hola' }),
      },
    );
    expect(sigueRevocado.status).toBe(401);
  });

  it('conecta /api/orbit/stardive con puente Python --mock en solo lectura y rechaza mutaciones', async () => {
    const tokenPuente = randomUUID();
    const proc = spawn(
      process.platform === 'win32' ? 'python' : 'python3',
      ['-X', 'utf8', 'deploy/stardive/windows/puente.py', '--mock', '--puerto', '0'],
      { env: { ...process.env, PA_MOVIL_PUENTE_TOKEN: tokenPuente } },
    );
    cierres.push(async () => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    });
    const [line] = await once(proc.stdout, 'data', { signal: AbortSignal.timeout(10_000) });
    const puenteUrl = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    expect(puenteUrl).toBeTruthy();

    const stardive = crearPuenteStardive({
      PA_MOVIL_PUENTE: '1',
      PA_MOVIL_PUENTE_TOKEN: tokenPuente,
      PA_MOVIL_PUENTE_URL: puenteUrl,
    });
    expect(stardive).not.toBeNull();
    const orbit = await startOrbitServer({
      port: 0,
      token: 'orbit-stardive-tok',
      stardive: stardive ?? undefined,
    });
    cierres.push(orbit.close);

    const estadoRes = await fetch(
      `http://127.0.0.1:${orbit.port}/api/orbit/estado?t=${orbit.token}`,
    );
    expect(estadoRes.status).toBe(200);
    const estado = (await estadoRes.json()) as {
      stardive?: { conectado: boolean; plataformas: string[] };
    };
    expect(estado.stardive?.conectado).toBe(true);
    expect(estado.stardive?.plataformas).toEqual(['android', 'iphone']);

    for (const accion of ['estado', 'leer', 'pantalla'] as const) {
      const r = await fetch(`http://127.0.0.1:${orbit.port}/api/orbit/stardive?t=${orbit.token}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ plataforma: 'iphone', accion }),
      });
      expect(r.status).toBe(200);
      const body = (await r.json()) as {
        paneles: Array<{ fuente?: string; lineas: string[]; imagenes?: string[] }>;
      };
      expect(body.paneles[0]?.fuente).toBe('stardive');
      if (accion === 'pantalla') {
        expect(body.paneles[0]?.imagenes?.[0]).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
      }
      expect(JSON.stringify(body)).not.toContain(tokenPuente);
    }

    // Mutaciones prohibidas en Orbit
    const mutacion = await fetch(
      `http://127.0.0.1:${orbit.port}/api/orbit/stardive?t=${orbit.token}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ plataforma: 'iphone', accion: 'tocar' }),
      },
    );
    expect(mutacion.status).toBe(400);
  }, 20_000);

  it('orbitPage genera HUD J.A.R.V.I.S. con un solo script compatible con CSP SHA-256 y sin CDNs', async () => {
    const html = orbitPage({
      vozLive: true,
      asistente: true,
      stardive: true,
      conectores: true,
    });
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    expect(html).toContain('id="jarvis-core"');
    expect(html).toContain('id="hud-canvas"');
    expect(html).toContain('id="aprobaciones"');
    expect(html).toContain('id="accesos"');
    expect(html).not.toContain('cdn.jsdelivr');
    expect(html).not.toContain('storage.googleapis.com');

    const s = await startOrbitServer({ port: 0, token: 'tok-csp', conectoresActivos: true });
    cierres.push(s.close);
    const resp = await fetch(`http://127.0.0.1:${s.port}/?t=tok-csp`);
    expect(resp.status).toBe(200);
    const pageHtml = await resp.text();
    const scriptBody = /<script>([\s\S]*?)<\/script>/.exec(pageHtml)?.[1] ?? '';
    const esperado = createHash('sha256')
      .update(scriptBody.replace(/\r\n?/g, '\n'))
      .digest('base64');
    expect(resp.headers.get('content-security-policy')).toContain(`'sha256-${esperado}'`);
  });
});
