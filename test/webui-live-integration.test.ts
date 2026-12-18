import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';
import type { SubagenteVista } from '../src/webui/subagentes.js';
import {
  SUBPROTOCOLO_VOZ_LIVE,
  VERSION_PROTOCOLO_VOZ_LIVE,
} from '../src/webui/voz-live-protocolo.js';

const TOKEN = 'token-integracion-live-32-caracteres';

class LiveWsClient {
  readonly ws: WebSocket;
  readonly messages: Array<Record<string, unknown>> = [];
  closeInfo: { code: number; reason: string } | null = null;
  readonly #waiters: Array<() => void> = [];
  readonly #closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];

  constructor(url: string, protocols?: string | string[]) {
    this.ws = new WebSocket(url, protocols);
    this.ws.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      this.messages.push(parsed);
      for (const wake of this.#waiters.splice(0)) wake();
    });
    this.ws.on('close', (code, reason) => {
      this.closeInfo = { code, reason: reason.toString() };
      for (const wake of this.#closeWaiters.splice(0)) wake(this.closeInfo);
    });
  }

  async waitOpen(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
  }

  sendJson(payload: unknown): void {
    this.ws.send(JSON.stringify(payload));
  }

  async nextMatching(
    pred: (m: Record<string, unknown>) => boolean,
    timeoutMs = 5_000,
  ): Promise<Record<string, unknown>> {
    const hit = this.messages.find(pred);
    if (hit) return hit;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(`Timeout esperando mensaje WS. Recibidos: ${JSON.stringify(this.messages)}`),
        );
      }, timeoutMs);
      const check = (): void => {
        const match = this.messages.find(pred);
        if (match) {
          clearTimeout(timer);
          resolve(match);
        } else {
          this.#waiters.push(check);
        }
      };
      this.#waiters.push(check);
    });
  }

  async waitClose(timeoutMs = 5_000): Promise<{ code: number; reason: string }> {
    if (this.closeInfo) return this.closeInfo;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout esperando cierre WS')), timeoutMs);
      this.#closeWaiters.push((info) => {
        clearTimeout(timer);
        resolve(info);
      });
    });
  }
}

class GatewayClient {
  readonly ws: WebSocket;
  readonly frames: Array<Record<string, unknown>> = [];
  #waiters: Array<{
    match: (f: Record<string, unknown>) => boolean;
    resolve: (f: Record<string, unknown>) => void;
  }> = [];
  #seq = 0;

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (raw) => {
      const frame = JSON.parse(raw.toString()) as Record<string, unknown>;
      this.frames.push(frame);
      this.#waiters = this.#waiters.filter((w) => {
        if (!w.match(frame)) return true;
        w.resolve(frame);
        return false;
      });
    });
  }

  async open(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
  }

  waitFor(
    match: (f: Record<string, unknown>) => boolean,
    label: string,
  ): Promise<Record<string, unknown>> {
    const existing = this.frames.find(match);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout esperando ${label}`)), 5_000);
      this.#waiters.push({
        match,
        resolve: (frame) => {
          clearTimeout(timer);
          resolve(frame);
        },
      });
    });
  }

  async connect(token: string): Promise<Record<string, unknown>> {
    const challenge = await this.waitFor(
      (f) => f.type === 'event' && f.event === 'connect.challenge',
      'connect.challenge',
    );
    const payload = (challenge.payload ?? {}) as { nonce?: string; ts?: number };
    this.#seq += 1;
    const id = `gw-req-${this.#seq}`;
    this.ws.send(
      JSON.stringify({
        type: 'req',
        id,
        method: 'connect',
        params: {
          minProtocol: 4,
          maxProtocol: 4,
          client: {
            id: 'openclaw-control-ui',
            version: 'control-ui',
            platform: 'web',
            mode: 'webchat',
          },
          role: 'operator',
          scopes: ['operator.admin', 'operator.read', 'operator.write', 'operator.approvals'],
          caps: ['approvals'],
          device: {
            id: 'device-live-int',
            publicKey: 'pk',
            signature: 'sig',
            signedAt: Number(payload.ts),
            nonce: String(payload.nonce ?? ''),
          },
          auth: { token },
        },
      }),
    );
    return this.waitFor((f) => f.type === 'res' && f.id === id, 'connect');
  }

  close(): void {
    this.ws.close();
  }
}

describe('webui integración completa (panel + /voz + /orbit + /api/voz/live + /app)', () => {
  let distDir: string;
  let ui: Awaited<ReturnType<typeof startWebUi>>;

  const subagentesList: SubagenteVista[] = [
    {
      id: 'sub-activo-1',
      especialista: 'investigador',
      label: 'Revisar calendario de la semana',
      modelo: 'gpt-5',
      estado: 'en-marcha',
      iniciadoEn: 1_700_000_000_000,
    },
    {
      id: 'sub-hecho-2',
      label: 'Resumen previo',
      estado: 'hecho',
      iniciadoEn: 1_699_999_900_000,
      duracionMs: 1_200,
    },
  ];
  const cutIds: string[] = [];
  const resolvedApprovals: Array<{ id: string; decision: string }> = [];
  const chatCalls: Array<{ text: string; voz?: boolean }> = [];
  let abortedDuringTurn = false;
  let transcribeMode: 'normal' | 'slow' = 'normal';

  beforeAll(async () => {
    distDir = mkdtempSync(join(tmpdir(), 'asistenta-live-int-'));
    mkdirSync(join(distDir, 'assets'));
    writeFileSync(join(distDir, 'index.html'), '<title>Asistenta App</title><div id="app"></div>');
    writeFileSync(join(distDir, 'assets', 'app.js'), 'console.log("app");');

    const deps: WebUiDeps = {
      token: TOKEN,
      status: () => ({ model: 'modelo-live', provider: 'opencode', online: true }),
      sessions: () => [
        {
          id: 'ses-1',
          scope: 'telegram:dm:1#main',
          title: 'Principal',
          startedAt: 1_700_000_000_000,
          endedAt: 1_700_000_050_000,
          summary: 'Charla inicial',
        },
      ],
      memory: () => [],
      auditVerify: () => ({ ok: true }),
      tareas: () => ({
        tareas: [{ id: 1, dia: 'Hoy', titulo: 'Comprar café', estado: 'pendiente' }],
        atrasadas: [{ id: 2, dia: 'Ayer', titulo: 'Llamar al taller', estado: 'pendiente' }],
      }),
      subagentes: () => subagentesList,
      cortarSubagente: (id) => {
        const target = subagentesList.find((s) => s.id === id && s.estado === 'en-marcha');
        if (!target) return false;
        target.estado = 'cancelado';
        target.duracionMs = 300;
        cutIds.push(id);
        return true;
      },
      approvals: () => [
        {
          id: 'apr-live-1',
          tool: 'shell',
          reason: 'comprobar estado',
          question: '¿Ejecutar comprobación?',
          onceOnly: true,
        },
      ],
      approve: async (id, decision) => {
        resolvedApprovals.push({ id, decision });
        return true;
      },
      ttsLabel: () => 'supertonic-test',
      transcribe: async () =>
        transcribeMode === 'slow' ? 'cuéntame una historia muy larga' : 'qué tengo pendiente hoy',
      speak: async (phrase) => ({
        data: Buffer.from(`wav:${phrase}`),
        mimeType: 'audio/wav',
      }),
      chat: async (text, opts) => {
        chatCalls.push({ text, voz: opts?.voz });
        if (text.includes('historia muy larga')) {
          opts?.onDelta?.('Había una vez un turno largo. ');
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 2_000);
            opts?.signal?.addEventListener(
              'abort',
              () => {
                abortedDuringTurn = true;
                clearTimeout(t);
                resolve();
              },
              { once: true },
            );
          });
          return { text: 'Había una vez un turno largo.' };
        }
        opts?.onDelta?.('Tienes dos tareas hoy. ');
        await new Promise((r) => setTimeout(r, 10));
        opts?.onDelta?.('Comprar café y llamar al taller.');
        return { text: 'Tienes dos tareas hoy. Comprar café y llamar al taller.' };
      },
    };

    ui = await startWebUi(deps, {
      port: 0,
      appUiDist: distDir,
      gatewayTickMs: 50,
    });
  });

  afterAll(async () => {
    await ui.close();
    rmSync(distDir, { recursive: true, force: true });
  });

  it('sirve /, /voz, /orbit, /app y las APIs /api/orbit y /api/subagentes', async () => {
    const root = await fetch(`${ui.url}/`);
    expect(root.status).toBe(200);
    const rootHtml = await root.text();
    expect(rootHtml).toContain('id="subagentes-card"');
    expect(rootHtml).toContain('href="/voz?llamar=1"');
    expect(rootHtml).toContain('href="/orbit"');
    expect(rootHtml).toContain('href="/app"');

    const voz = await fetch(`${ui.url}/voz`);
    expect(voz.status).toBe(200);
    const vozHtml = await voz.text();
    expect(vozHtml).toContain('id="voz-live-hud"');

    const orbit = await fetch(`${ui.url}/orbit`);
    expect(orbit.status).toBe(200);
    expect(orbit.headers.get('content-type')).toContain('text/html');
    expect(orbit.headers.get('content-security-policy')).toContain("default-src 'none'");
    const orbitHtml = await orbit.text();
    expect(orbitHtml.toLowerCase()).toContain('<!doctype html>');
    expect(orbitHtml).toContain('id="nucleo-orbit"');

    const appPage = await fetch(`${ui.url}/app/`);
    expect(appPage.status).toBe(200);
    expect(await appPage.text()).toContain('<title>Asistenta App</title>');

    const unauthOrbit = await fetch(`${ui.url}/api/orbit`);
    expect(unauthOrbit.status).toBe(401);

    const authOrbit = await fetch(`${ui.url}/api/orbit`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(authOrbit.status).toBe(200);
    const snap = (await authOrbit.json()) as {
      estado: Record<string, unknown>;
      tareas: Array<{ titulo: string }>;
      subagentes: { totalActivos: number; activos: Array<{ id: string }> };
      approvals: Array<{ id: string }>;
      rutas: Record<string, string>;
    };
    expect(snap.estado.model).toBe('modelo-live');
    expect(snap.tareas.map((t) => t.titulo)).toEqual(['Llamar al taller', 'Comprar café']);
    expect(snap.subagentes.totalActivos).toBe(1);
    expect(snap.subagentes.activos[0]?.id).toBe('sub-activo-1');
    expect(snap.approvals[0]?.id).toBe('apr-live-1');
    expect(snap.rutas).toEqual({
      panel: '/',
      voz: '/voz',
      llamar: '/voz?llamar=1',
      app: '/app',
    });

    const subsRes = await fetch(`${ui.url}/api/subagentes`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(subsRes.status).toBe(200);
    const subsJson = (await subsRes.json()) as { totalActivos: number };
    expect(subsJson.totalActivos).toBe(1);

    const cutRes = await fetch(`${ui.url}/api/subagentes/sub-activo-1/cortar`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(cutRes.status).toBe(200);
    expect(await cutRes.json()).toEqual({ ok: true, id: 'sub-activo-1' });
    expect(cutIds).toEqual(['sub-activo-1']);
  });

  it('multiplexa WS /api/voz/live (v1 + barge-in) simultáneamente con gateway /app sin romper ninguno', async () => {
    const wsBase = ui.url.replace('http://', 'ws://');
    const live = new LiveWsClient(`${wsBase}/api/voz/live`, [SUBPROTOCOLO_VOZ_LIVE]);
    const gw = new GatewayClient(`${wsBase}/app`);

    await Promise.all([live.waitOpen(), gw.open()]);
    expect(live.ws.protocol).toBe(SUBPROTOCOLO_VOZ_LIVE);

    // Ambos WebSockets conviven abiertos al mismo tiempo sobre el mismo server HTTP.
    const helloPromise = gw.connect(TOKEN);

    live.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'hola',
      tokenSesion: TOKEN,
      cliente: { plataforma: 'pwa', nombre: 'Integracion' },
      ts: Date.now(),
    });

    const [hello, ready] = await Promise.all([
      helloPromise,
      live.nextMatching((m) => m.type === 'ready'),
    ]);

    expect(hello.ok).toBe(true);
    expect((hello.payload as { type?: string }).type).toBe('hello-ok');
    expect(ready).toEqual({
      type: 'ready',
      sttEngine: 'whisper',
      ttsEngine: 'supertonic-test',
    });
    await live.nextMatching((m) => m.type === 'state' && m.state === 'listening');

    // Flujo v1 completo: iniciar-llamada -> audio PCM16 -> fin-de-habla.
    live.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'iniciar-llamada',
      llamadaId: 'llamada-int-1',
      ts: Date.now(),
      modo: 'manos-libres',
    });
    live.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'audio',
      llamadaId: 'llamada-int-1',
      seq: 1,
      ts: Date.now(),
      sampleRate: 16_000,
      codec: 'pcm16',
      canales: 1,
      duracionMs: 200,
      datosBase64: Buffer.alloc(6_400, 0x22).toString('base64'),
    });
    live.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'fin-de-habla',
      llamadaId: 'llamada-int-1',
      ts: Date.now(),
      ultimaSeq: 1,
    });

    const transcript = await live.nextMatching((m) => m.type === 'transcript');
    expect(transcript.text).toBe('qué tengo pendiente hoy');
    const done = await live.nextMatching((m) => m.type === 'turn_done');
    expect(done.text).toBe('Tienes dos tareas hoy. Comprar café y llamar al taller.');
    expect(chatCalls.some((c) => c.voz === true)).toBe(true);

    const audios = live.messages.filter((m) => m.type === 'audio');
    expect(audios.length).toBeGreaterThanOrEqual(1);

    // Segundo turno con barge-in (`interrupt`).
    transcribeMode = 'slow';
    live.sendJson({ type: 'start_utterance', sampleRate: 16_000 });
    live.ws.send(Buffer.alloc(6_400, 0x33));
    live.sendJson({ type: 'end_utterance' });

    await live.nextMatching((m) => m.type === 'delta' && String(m.text).includes('Había una vez'));
    live.sendJson({ type: 'interrupt' });

    await live.nextMatching((m) => m.type === 'interrupted');
    expect(abortedDuringTurn).toBe(true);

    live.sendJson({ type: 'hangup' });
    expect((await live.waitClose()).code).toBe(1000);
    gw.close();
  });
});
