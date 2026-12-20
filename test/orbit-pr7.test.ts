import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { RegistroConexiones, type TokenStore } from '../src/conexiones/ficha.js';
import { orbitConectoresActivos, orbitToolsConectores } from '../src/orbit/conectores.js';
import { canvasPresentOrbit, planOrbit, runOrbit } from '../src/orbit/core.js';
import { mediapipeFichero } from '../src/orbit/mediapipe.js';
import { orbitPage } from '../src/orbit/page.js';
import { startOrbitServer } from '../src/orbit/server.js';
import { startWebUi } from '../src/webui/server.js';

function registroCon(conector: 'gmail' | 'calendario', cuenta: string) {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => mapa.get(k),
    set: async (k, v) => {
      mapa.set(k, v);
    },
    delete: async (k) => mapa.delete(k),
  };
  const reg = new RegistroConexiones({ tokens, newId: () => `${conector}1` });
  const ficha = reg.crear(conector, cuenta);
  return { reg, conectar: () => reg.confirmar(ficha.id, { alcances: ['leer'], token: 'tok' }) };
}

describe('PR7 Orbit: plan y Canvas A2UI', () => {
  it('calendario es una intención más, en orden de aparición', () => {
    expect(planOrbit('tareas, correo, calendario y música')).toEqual([
      'tareas',
      'correo',
      'calendario',
      'musica',
    ]);
  });

  it('cada panel lleva su Canvas validado y la tanda un canvas.present', async () => {
    const r = await runOrbit('tareas y música', [
      {
        intent: 'tareas',
        run: async () => ({
          id: 'tareas',
          intent: 'tareas' as const,
          titulo: 'Tareas abiertas',
          lineas: ['Panel: tus tareas.', 'Hoy: 3'],
        }),
      },
      {
        intent: 'musica',
        run: async () => ({
          id: 'musica',
          intent: 'musica' as const,
          titulo: 'Música',
          lineas: ['Buscar «x» en Spotify'],
          url: 'https://open.spotify.com/search/x',
        }),
      },
    ]);
    expect(r.paneles[0]?.canvas?.components).toContainEqual({
      kind: 'metric',
      label: 'Hoy',
      value: '3',
    });
    expect(r.paneles[1]?.canvas?.actions?.[0]?.id).toBe('abrir-enlace');
    const present = canvasPresentOrbit(r.paneles, 1);
    expect(present?.type).toBe('canvas.present');
    expect(present?.panels).toHaveLength(2);
    // La URL no viaja en A2UI.
    expect(JSON.stringify(present)).not.toContain('open.spotify.com');
  });
});

describe('PR7 Orbit: conectores reales solo lectura', () => {
  it('flag apagado por defecto, solo el 1 exacto enciende', () => {
    expect(orbitConectoresActivos({})).toBe(false);
    expect(orbitConectoresActivos({ PA_ORBIT_CONECTORES: 'true' })).toBe(false);
    expect(orbitConectoresActivos({ PA_ORBIT_CONECTORES: '1' })).toBe(true);
  });

  it('sin cuentas lo dice con el paso exacto, sin fingir vacío', async () => {
    const { reg } = registroCon('gmail', 'nico@example.com');
    const tools = orbitToolsConectores({ registro: reg, tareas: null });
    const r = await runOrbit('correo, calendario, tareas y música', tools);
    const texto = r.paneles.map((p) => p.lineas.join(' ')).join(' | ');
    expect(texto).toContain('Conectar cuentas → Gmail');
    expect(texto).toContain('Sin cuenta de calendario conectada');
    expect(texto).toContain('Tareas no disponibles');
    expect(texto).toContain('Spotify no está conectado');
    expect(tools.every((t) => t.soloLocal)).toBe(true);
  });

  it('correo y calendario leen de las fichas conectadas (cabeceras y eventos)', async () => {
    const gmail = registroCon('gmail', 'nico@example.com');
    await gmail.conectar();
    const toolsCorreo = orbitToolsConectores({
      registro: gmail.reg,
      buscarCorreo: async () => [
        {
          from: 'ana@example.com',
          subject: 'Hola <b>Orbit</b>',
          at: Date.parse('2026-12-18T09:00:00Z'),
          seen: false,
        } as never,
      ],
    });
    const correo = await runOrbit('correo sin leer', toolsCorreo);
    expect(correo.paneles[0]?.correo?.[0]).toMatchObject({ remitente: 'ana', leido: false });
    expect(correo.paneles[0]?.lineas.join(' ')).not.toContain('ana@example.com');
    expect(correo.paneles[0]?.url).toBe('https://mail.google.com/mail/');
    expect(correo.paneles[0]?.canvas?.components[0]).toMatchObject({ kind: 'table' });
    expect(JSON.stringify(correo.paneles[0]?.canvas)).not.toContain('<b>');

    const cal = registroCon('calendario', 'nico@example.com');
    await cal.conectar();
    const fetchFalso = (async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              summary: 'Dentista',
              start: { dateTime: '2026-12-19T09:00:00+01:00' },
              end: { dateTime: '2026-12-19T10:00:00+01:00' },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;
    const toolsCal = orbitToolsConectores({ registro: cal.reg, fetchFn: fetchFalso });
    const calendario = await runOrbit('calendario', toolsCal);
    expect(calendario.paneles[0]?.lineas.join(' ')).toContain('Dentista');
  });

  it('Spotify solo lee qué suena; poner algo pasa por la Gate, no por Orbit', async () => {
    const { reg } = registroCon('gmail', 'nico@example.com');
    const mapa = new Map<string, string>([['spotify:refreshToken', 'refresh']]);
    const llamadas: string[] = [];
    const fetchFalso = (async (url: string, init?: RequestInit) => {
      llamadas.push(`${init?.method ?? 'GET'} ${url}`);
      if (String(url).includes('/api/token')) {
        return new Response(JSON.stringify({ access_token: 'acc', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          is_playing: true,
          item: { name: 'Tema', artists: [{ name: 'Artista' }] },
          device: { name: 'PC' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;
    const tools = orbitToolsConectores({
      registro: reg,
      spotify: {
        env: { PA_SPOTIFY_CLIENT_ID: '1234567890abcdef' },
        vault: {
          get: async (k) => mapa.get(k),
          set: async (k, v) => {
            mapa.set(k, v);
          },
          delete: async (k) => mapa.delete(k),
        },
        fetch: fetchFalso,
      },
    });
    const r = await runOrbit('pon música de prueba', tools);
    expect(r.paneles[0]?.lineas.join(' ')).toContain('Suena');
    expect(r.paneles[0]?.lineas.join(' ')).toContain('Gate');
    // Ninguna escritura contra Spotify: solo token + GET de estado.
    expect(llamadas.filter((l) => l.includes('api.spotify.com'))).toEqual([
      'GET https://api.spotify.com/v1/me/player',
    ]);
  });
});

describe('PR7 Orbit: MediaPipe local sin CDN', () => {
  it('la página importa de /mediapipe y no de ningún CDN', () => {
    const html = orbitPage();
    expect(html).toContain("import('/mediapipe/vision_bundle.mjs')");
    expect(html).toContain("forVisionTasks('/mediapipe/wasm')");
    expect(html).toContain("modelAssetPath: '/mediapipe/hand_landmarker.task'");
    expect(html).not.toContain('cdn.jsdelivr');
    expect(html).not.toContain('storage.googleapis.com');
  });

  it('sirve el paquete local y descarga el modelo una vez con huella fijada', async () => {
    const paquete = mkdtempSync(join(tmpdir(), 'orbit-mp-'));
    writeFileSync(join(paquete, 'vision_bundle.mjs'), 'export const x = 1;');
    const modeloDir = mkdtempSync(join(tmpdir(), 'orbit-modelo-'));
    const modelo = Buffer.from('modelo-de-manos');
    const sha = createHash('sha256').update(modelo).digest('hex');
    let descargas = 0;
    const deps = {
      paqueteDir: paquete,
      modeloDir,
      modeloSha256: sha,
      fetchFn: (async () => {
        descargas++;
        return new Response(new Uint8Array(modelo), { status: 200 });
      }) as unknown as typeof fetch,
    };
    const bundle = await mediapipeFichero('vision_bundle.mjs', deps);
    expect(bundle.ok && bundle.bytes.toString()).toContain('export const x');
    const primera = await mediapipeFichero('hand_landmarker.task', deps);
    const segunda = await mediapipeFichero('hand_landmarker.task', deps);
    expect(primera.ok && segunda.ok).toBe(true);
    expect(descargas).toBe(1);
    // Fuera de la lista blanca no se sirve nada.
    expect((await mediapipeFichero('../package.json', deps)).ok).toBe(false);
    // Huella que no encaja: no se sirve.
    const malo = await mediapipeFichero('hand_landmarker.task', {
      ...deps,
      modeloDir: mkdtempSync(join(tmpdir(), 'orbit-modelo-malo-')),
      modeloSha256: '0'.repeat(64),
    });
    expect(malo.ok).toBe(false);
  });

  it('el servidor pone CSP local siempre y sirve /mediapipe con cookie HttpOnly', async () => {
    const paquete = mkdtempSync(join(tmpdir(), 'orbit-mp-srv-'));
    writeFileSync(join(paquete, 'vision_bundle.mjs'), 'export const y = 2;');
    const s = await startOrbitServer({
      port: 0,
      token: 'token-pr7',
      mediapipe: { paqueteDir: paquete },
    });
    try {
      const pagina = await fetch(`http://127.0.0.1:${s.port}/?t=token-pr7`);
      expect(pagina.headers.get('content-security-policy')).toContain("script-src 'sha256-");
      expect(pagina.headers.get('content-security-policy')).toContain("'wasm-unsafe-eval'");
      expect(pagina.headers.get('content-security-policy')).not.toContain('jsdelivr');
      const cookie = pagina.headers.get('set-cookie') ?? '';
      expect(cookie).toContain('HttpOnly');
      const sin = await fetch(`http://127.0.0.1:${s.port}/mediapipe/vision_bundle.mjs`);
      expect(sin.status).toBe(401);
      const con = await fetch(`http://127.0.0.1:${s.port}/mediapipe/vision_bundle.mjs`, {
        headers: { cookie: cookie.split(';')[0] as string },
      });
      expect(con.status).toBe(200);
      expect(await con.text()).toContain('export const y');
    } finally {
      await s.close();
    }
  });

  it('acción Canvas declarada devuelve la URL una vez; reenvío es duplicate', async () => {
    const s = await startOrbitServer({ port: 0, token: 'token-pr7' });
    try {
      const orden = await fetch(`http://127.0.0.1:${s.port}/api/orbit/orden?t=token-pr7`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orden: 'pon música' }),
      });
      const cuerpo = (await orden.json()) as { canvas?: { canvasId: string } };
      expect(cuerpo.canvas?.canvasId).toBe('orbit');
      const accion = (eventId: string) =>
        fetch(`http://127.0.0.1:${s.port}/api/orbit/canvas/action?t=token-pr7`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            canvasId: 'orbit',
            panelId: 'musica',
            actionId: 'abrir-enlace',
            eventId,
          }),
        }).then((r) => r.json() as Promise<{ duplicate: boolean; url?: string }>);
      const primera = await accion('ev-1');
      expect(primera.duplicate).toBe(false);
      expect(primera.url).toContain('open.spotify.com');
      const reenvio = await accion('ev-1');
      expect(reenvio.duplicate).toBe(true);
    } finally {
      await s.close();
    }
  });
});

const TOKEN_PANEL = 'p'.repeat(32);

async function panelPrueba(extra: Record<string, unknown>) {
  const web = await startWebUi({
    token: TOKEN_PANEL,
    status: () => ({}),
    sessions: () => [],
    memory: () => [],
    auditVerify: () => ({}),
    ...extra,
  });
  return web;
}

// Búfer por socket: varios mensajes pueden llegar en el mismo tick y un
// listener puesto tras el await perdería el segundo.
const buferes = new WeakMap<WebSocket, Record<string, unknown>[]>();
function escuchar(ws: WebSocket): void {
  const bufer: Record<string, unknown>[] = [];
  buferes.set(ws, bufer);
  ws.on('message', (data: Buffer) => {
    bufer.push(JSON.parse(data.toString()) as Record<string, unknown>);
  });
}
async function esperarMensaje(ws: WebSocket, tipo: string): Promise<Record<string, unknown>> {
  const bufer = buferes.get(ws) ?? [];
  const inicio = Date.now();
  for (;;) {
    const i = bufer.findIndex((m) => m.tipo === tipo);
    if (i >= 0) return bufer.splice(i, 1)[0] as Record<string, unknown>;
    if (Date.now() - inicio > 5000) throw new Error(`sin mensaje ${tipo}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('PR7 WebUI: Canvas y voz en vivo', () => {
  it('GET /api/canvas y acción con turno real; sin cablear 503', async () => {
    const acciones: Record<string, unknown>[] = [];
    const web = await panelPrueba({
      canvas: {
        estado: () => ({
          sessionKey: 'agent:main:main',
          canvasId: 'resumen',
          revision: 1,
          dismissed: false,
          panels: [{ id: 'p1', title: 'Resumen', components: [{ kind: 'text', text: 'Hola' }] }],
        }),
        accion: async (body: Record<string, unknown>) => {
          acciones.push(body);
          return { reply: 'Hecho' };
        },
      },
    });
    try {
      const sinToken = await fetch(`${web.url}/api/canvas`);
      expect(sinToken.status).toBe(401);
      const con = await fetch(`${web.url}/api/canvas`, {
        headers: { authorization: `Bearer ${TOKEN_PANEL}` },
      });
      expect(con.status).toBe(200);
      const cuerpo = (await con.json()) as { state: { canvasId: string } };
      expect(cuerpo.state.canvasId).toBe('resumen');
      const accion = await fetch(`${web.url}/api/canvas/action`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TOKEN_PANEL}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sessionKey: 'agent:main:main',
          canvasId: 'resumen',
          panelId: 'p1',
          actionId: 'ok',
          eventId: 'ev-panel-1',
        }),
      });
      expect(accion.status).toBe(200);
      expect(acciones).toHaveLength(1);
    } finally {
      await web.close();
    }
    const sinCablear = await panelPrueba({});
    try {
      const r = await fetch(`${sinCablear.url}/api/canvas`, {
        headers: { authorization: `Bearer ${TOKEN_PANEL}` },
      });
      expect(r.status).toBe(503);
    } finally {
      await sinCablear.close();
    }
  });

  it('voz-live apagada no emite sesión; encendida, texto y audio hacen turno', async () => {
    const apagado = await panelPrueba({ chat: async () => ({ text: 'hola' }) });
    try {
      const r = await fetch(`${apagado.url}/api/voz/live/sesion`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN_PANEL}`, 'content-type': 'application/json' },
        body: '{}',
      });
      expect(r.status).toBe(503);
    } finally {
      await apagado.close();
    }

    const turnos: string[] = [];
    const web = await panelPrueba({
      vozLive: true,
      chat: async (texto: string, opts: { onDelta?: (d: string) => void }) => {
        turnos.push(texto);
        opts.onDelta?.('Respuesta ');
        return { text: 'Respuesta completa' };
      },
      transcribe: async (audio: Buffer, mime: string) => {
        expect(mime).toBe('audio/wav');
        expect(audio.subarray(0, 4).toString()).toBe('RIFF');
        return 'qué hora es';
      },
    });
    try {
      const sesionRes = await fetch(`${web.url}/api/voz/live/sesion`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN_PANEL}`, 'content-type': 'application/json' },
        body: '{}',
      });
      expect(sesionRes.status).toBe(200);
      const { tokenSesion } = (await sesionRes.json()) as { tokenSesion: string };
      const ws = new WebSocket(`${web.url.replace('http', 'ws')}/api/voz/live`, [
        'asistenta.voz-live.v1',
      ]);
      escuchar(ws);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(
        JSON.stringify({
          v: 1,
          tipo: 'hola',
          tokenSesion,
          cliente: { plataforma: 'pc', nombre: 'test' },
          ts: Date.now(),
        }),
      );
      await esperarMensaje(ws, 'bienvenida');
      ws.send(
        JSON.stringify({ v: 1, tipo: 'iniciar-llamada', llamadaId: 'llamada-1', ts: Date.now() }),
      );
      ws.send(
        JSON.stringify({
          v: 1,
          tipo: 'texto',
          llamadaId: 'llamada-1',
          ts: Date.now(),
          texto: 'hola por texto',
        }),
      );
      await esperarMensaje(ws, 'fin-respuesta');
      // Audio PCM16 → fin-de-habla → transcripción → turno.
      const pcm = Buffer.alloc(3200);
      ws.send(
        JSON.stringify({
          v: 1,
          tipo: 'audio',
          llamadaId: 'llamada-1',
          seq: 0,
          ts: Date.now(),
          sampleRate: 16000,
          codec: 'pcm16',
          canales: 1,
          duracionMs: 100,
          datosBase64: pcm.toString('base64'),
        }),
      );
      ws.send(
        JSON.stringify({
          v: 1,
          tipo: 'fin-de-habla',
          llamadaId: 'llamada-1',
          ts: Date.now(),
          ultimaSeq: 0,
        }),
      );
      const final = await esperarMensaje(ws, 'final');
      expect(final.texto).toBe('qué hora es');
      await esperarMensaje(ws, 'fin-respuesta');
      expect(turnos).toEqual(['hola por texto', 'qué hora es']);
      ws.close();
    } finally {
      await web.close();
    }
  });

  it('Orbit habla a /api/voz/live por el puente sin ver tokens', async () => {
    const web = await panelPrueba({
      vozLive: true,
      chat: async () => ({ text: 'Desde el panel' }),
    });
    const puertoPanel = Number(new URL(web.url).port);
    const orbit = await startOrbitServer({
      port: 0,
      token: 'token-orbit',
      vozLive: { port: puertoPanel, token: TOKEN_PANEL },
    });
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${orbit.port}/api/voz/live?t=token-orbit`, [
        'asistenta.voz-live.v1',
      ]);
      escuchar(ws);
      escuchar(ws);
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(
        JSON.stringify({
          v: 1,
          tipo: 'hola',
          tokenSesion: 'orbit-puente-local-0000',
          cliente: { plataforma: 'pc', nombre: 'orbit' },
          ts: Date.now(),
        }),
      );
      await esperarMensaje(ws, 'bienvenida');
      ws.send(
        JSON.stringify({ v: 1, tipo: 'iniciar-llamada', llamadaId: 'orbit-1', ts: Date.now() }),
      );
      ws.send(
        JSON.stringify({
          v: 1,
          tipo: 'texto',
          llamadaId: 'orbit-1',
          ts: Date.now(),
          texto: 'hola desde orbit',
        }),
      );
      const respuesta = await esperarMensaje(ws, 'respuesta-texto');
      expect(String(respuesta.delta)).toContain('Desde el panel');
      ws.close();
    } finally {
      await orbit.close();
      await web.close();
    }
  });
});
