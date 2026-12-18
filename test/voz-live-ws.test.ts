import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import {
  attachVozLiveWs,
  buildPcm16Wav,
  isVozLiveUpgradePath,
  type VozLiveAttachOptions,
  type VozLiveDeps,
} from '../src/webui/voz-live.js';
import {
  SUBPROTOCOLO_VOZ_LIVE,
  VERSION_PROTOCOLO_VOZ_LIVE,
} from '../src/webui/voz-live-protocolo.js';

const TOKEN = 'live-secret-token-32-chars-minimum';

interface Harness {
  port: number;
  url: string;
  close: () => Promise<void>;
}

const harnesses: Harness[] = [];

afterEach(async () => {
  vi.useRealTimers();
  while (harnesses.length > 0) {
    const h = harnesses.pop();
    if (h) await h.close();
  }
});

async function startLiveServer(
  overrides: Partial<VozLiveDeps> = {},
  attachOpts?: VozLiveAttachOptions,
): Promise<Harness & { server: Server }> {
  const server: Server = createServer((_req, res) => {
    res.statusCode = 404;
    res.end();
  });
  const deps: VozLiveDeps = {
    token: TOKEN,
    transcribe: async () => 'hola mundo',
    chat: async () => ({ text: 'Respuesta de prueba.' }),
    ...overrides,
  };
  const live = attachVozLiveWs(server, deps, attachOpts);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('No port');
  const port = addr.port;
  const harness: Harness & { server: Server } = {
    port,
    server,
    url: `ws://127.0.0.1:${port}/api/voz/live`,
    close: async () => {
      await live.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
  harnesses.push(harness);
  return harness;
}

class WsClient {
  readonly ws: WebSocket;
  readonly messages: Array<Record<string, unknown>> = [];
  readonly #waiters: Array<() => void> = [];
  closeInfo: { code: number; reason: string } | null = null;
  readonly #closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];

  constructor(url: string, headers?: Record<string, string>, protocols?: string | string[]) {
    this.ws = new WebSocket(url, protocols, headers ? { headers } : undefined);
    this.ws.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      this.messages.push(parsed);
      for (const w of this.#waiters.splice(0)) w();
    });
    this.ws.on('close', (code, reason) => {
      this.closeInfo = { code, reason: reason.toString() };
      for (const w of this.#closeWaiters.splice(0)) w(this.closeInfo);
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
    timeoutMs = 3_000,
  ): Promise<Record<string, unknown>> {
    const existing = this.messages.find(pred);
    if (existing) return existing;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(`Timeout waiting for message. Received: ${JSON.stringify(this.messages)}`),
        );
      }, timeoutMs);
      const check = () => {
        const hit = this.messages.find(pred);
        if (hit) {
          clearTimeout(timer);
          resolve(hit);
        } else {
          this.#waiters.push(check);
        }
      };
      this.#waiters.push(check);
    });
  }

  async waitClose(timeoutMs = 3_000): Promise<{ code: number; reason: string }> {
    if (this.closeInfo) return this.closeInfo;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout waiting for WS close')), timeoutMs);
      this.#closeWaiters.push((info) => {
        clearTimeout(timer);
        resolve(info);
      });
    });
  }
}

async function expectUpgradeStatus(url: string, headers?: Record<string, string>): Promise<number> {
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers ? { headers } : undefined);
    ws.on('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      ws.terminate();
    });
    ws.on('open', () => {
      ws.close();
      reject(new Error('Expected upgrade rejection, but WebSocket opened'));
    });
    ws.on('error', () => {
      // Ignored after unexpected-response.
    });
  });
}

describe('voz-live WebSocket full-duplex', () => {
  it('rechaza Host no permitido (403), tokens en query string (401) y rutas ajenas (404)', async () => {
    const h = await startLiveServer({ allowedHosts: ['mi-pc.ts.net'] });

    expect(await expectUpgradeStatus(h.url, { Host: 'evil.example.com' })).toBe(403);
    expect(await expectUpgradeStatus(`${h.url}?token=${TOKEN}`)).toBe(401);
    expect(await expectUpgradeStatus(`${h.url}?initData=abc`)).toBe(401);
    expect(await expectUpgradeStatus(`ws://127.0.0.1:${h.port}/api/otro`)).toBe(404);

    // Host permitido explícitamente sí pasa el upgrade
    const okClient = new WsClient(h.url, { Host: 'mi-pc.ts.net:8080' });
    await okClient.waitOpen();
    okClient.sendJson({ type: 'auth', token: TOKEN });
    await okClient.nextMatching((m) => m.type === 'ready');
    okClient.sendJson({ type: 'hangup' });
    await okClient.waitClose();
  });

  it('rechaza auth inválido y timeout de auth cerrando con código 4401', async () => {
    const h = await startLiveServer({ miniApp: async () => false });

    const bad = new WsClient(h.url);
    await bad.waitOpen();
    bad.sendJson({ type: 'auth', token: 'incorrecto' });
    const errMsg = await bad.nextMatching((m) => m.type === 'error');
    expect(errMsg).toEqual({ type: 'error', message: 'No autorizado', retryable: false });
    expect((await bad.waitClose()).code).toBe(4401);

    const nonAuth = new WsClient(h.url);
    await nonAuth.waitOpen();
    nonAuth.sendJson({ type: 'ping' });
    expect((await nonAuth.waitClose()).code).toBe(4401);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const silent = new WsClient(h.url);
    await silent.waitOpen();
    await vi.advanceTimersByTimeAsync(5_100);
    const timeoutErr = await silent.nextMatching((m) => m.type === 'error');
    expect(timeoutErr.retryable).toBe(false);
    expect((await silent.waitClose()).code).toBe(4401);
  });

  it('autentica con token o miniApp, llama prewarm y emite ready + listening', async () => {
    let prewarmCalls = 0;
    const h = await startLiveServer({
      prewarm: () => {
        prewarmCalls++;
      },
      miniApp: async (initData) => initData === 'signed-tg-data',
      ttsLabel: () => 'kokoro',
    });

    const c1 = new WsClient(h.url);
    await c1.waitOpen();
    c1.sendJson({ type: 'auth', token: TOKEN });
    expect(await c1.nextMatching((m) => m.type === 'ready')).toEqual({
      type: 'ready',
      sttEngine: 'whisper',
      ttsEngine: 'kokoro',
    });
    expect(
      await c1.nextMatching((m) => m.type === 'state' && m.state === 'listening'),
    ).toBeTruthy();
    c1.sendJson({ type: 'ping' });
    expect(await c1.nextMatching((m) => m.type === 'pong')).toBeTruthy();
    c1.sendJson({ type: 'hangup' });
    expect((await c1.waitClose()).code).toBe(1000);

    const c2 = new WsClient(h.url);
    await c2.waitOpen();
    c2.sendJson({ type: 'auth', initData: 'signed-tg-data' });
    expect(await c2.nextMatching((m) => m.type === 'ready')).toBeTruthy();
    expect(
      await c2.nextMatching((m) => m.type === 'state' && m.state === 'listening'),
    ).toBeTruthy();
    expect(prewarmCalls).toBe(2);
  });

  it('flujo completo: PCM16 -> WAV válido -> transcribe -> delta + streaming audio -> turn_done -> listening', async () => {
    const receivedAudio: Array<{ wav: Buffer; mime: string }> = [];
    const chats: Array<{ text: string; voz: boolean }> = [];
    let released = 0;
    let registered = 0;

    const h = await startLiveServer({
      registrarTurno: () => {
        registered++;
        return () => {
          released++;
        };
      },
      transcribe: async (wav, mime) => {
        receivedAudio.push({ wav, mime });
        return 'qué tiempo hace hoy';
      },
      chat: async (text, opts) => {
        chats.push({ text, voz: opts.voz });
        opts.onDelta('Hace sol hoy. ');
        await new Promise((r) => setTimeout(r, 15));
        opts.onDelta('Veinte grados de máxima.');
        return { text: 'Hace sol hoy. Veinte grados de máxima.' };
      },
      speak: async (phrase) => ({
        data: Buffer.from(`audio:${phrase}`),
        mimeType: 'audio/wav',
      }),
    });

    const client = new WsClient(h.url);
    await client.waitOpen();
    client.sendJson({ type: 'auth', token: TOKEN });
    await client.nextMatching((m) => m.type === 'state' && m.state === 'listening');

    const pcm = Buffer.alloc(6_400, 0x2a);
    client.sendJson({ type: 'start_utterance', sampleRate: 16_000 });
    client.ws.send(pcm.subarray(0, 3_200));
    client.ws.send(pcm.subarray(3_200));
    client.sendJson({ type: 'end_utterance' });

    const done = await client.nextMatching((m) => m.type === 'turn_done');
    expect(done.text).toBe('Hace sol hoy. Veinte grados de máxima.');
    expect(done.timings).toMatchObject({ rapida: false });
    expect(
      await client.nextMatching((m) => m.type === 'state' && m.state === 'listening'),
    ).toBeTruthy();

    expect(receivedAudio).toHaveLength(1);
    const firstAudio = receivedAudio[0];
    expect(firstAudio?.mime).toBe('audio/wav');
    const wav = firstAudio?.wav ?? Buffer.alloc(0);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wav.toString('ascii', 12, 16)).toBe('fmt ');
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // Mono
    expect(wav.readUInt32LE(24)).toBe(16_000);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.toString('ascii', 36, 40)).toBe('data');
    expect(wav.readUInt32LE(40)).toBe(6_400);
    expect(wav.subarray(44).equals(pcm)).toBe(true);

    expect(chats).toEqual([{ text: 'qué tiempo hace hoy', voz: true }]);
    expect(registered).toBe(1);
    expect(released).toBe(1);

    const states = client.messages.filter((m) => m.type === 'state').map((m) => m.state);
    expect(states).toContain('transcribing');
    expect(states).toContain('thinking');
    expect(states).toContain('speaking');
    expect(states.at(-1)).toBe('listening');

    const transcript = client.messages.find((m) => m.type === 'transcript');
    expect(transcript?.text).toBe('qué tiempo hace hoy');

    const audios = client.messages.filter((m) => m.type === 'audio');
    expect(audios.length).toBeGreaterThanOrEqual(2);
    expect(audios[0]?.seq).toBe(0);
    expect(audios[0]?.mime).toBe('audio/wav');
    expect(Buffer.from(String(audios[0]?.data), 'base64').toString()).toContain('Hace sol hoy.');
  });

  it('barge-in con interrupt aborta signal, emite interrupted y descarta frases pendientes', async () => {
    let aborted = false;
    const spokenPhrases: string[] = [];

    const h = await startLiveServer({
      transcribe: async () => 'cuéntame una historia larga',
      chat: async (_text, opts) => {
        opts.signal?.addEventListener('abort', () => {
          aborted = true;
        });
        opts.onDelta('Primera frase corta. ');
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 2_000);
          opts.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              resolve();
            },
            { once: true },
          );
        });
        return { text: 'Primera frase corta. Segunda frase que no debe sonar.' };
      },
      speak: async (phrase) => {
        spokenPhrases.push(phrase);
        await new Promise((r) => setTimeout(r, 80));
        return { data: Buffer.from('ok'), mimeType: 'audio/wav' };
      },
    });

    const client = new WsClient(h.url);
    await client.waitOpen();
    client.sendJson({ type: 'auth', token: TOKEN });
    await client.nextMatching((m) => m.type === 'state' && m.state === 'listening');

    client.sendJson({ type: 'start_utterance' });
    client.ws.send(Buffer.alloc(4_000, 1));
    client.sendJson({ type: 'end_utterance' });

    await client.nextMatching((m) => m.type === 'delta');
    client.sendJson({ type: 'interrupt' });

    await client.nextMatching((m) => m.type === 'interrupted');
    await client.nextMatching(
      (m) =>
        m.type === 'state' &&
        m.state === 'listening' &&
        client.messages.some((x) => x.type === 'interrupted'),
    );
    await new Promise((r) => setTimeout(r, 120));

    expect(aborted).toBe(true);
    expect(client.messages.some((m) => m.type === 'turn_done')).toBe(false);
    expect(spokenPhrases).toEqual(['Primera frase corta.']);
    expect(client.messages.some((m) => m.type === 'audio')).toBe(false);
  });

  it('aprobación en llamada: sondea approvals y approval_reply llama approve(id, decision)', async () => {
    let pending = [{ id: 'apr-1', summary: 'Enviar correo a Ana', tool: 'email_send' }];
    const resolvedCalls: Array<{ id: string; decision: string }> = [];

    const h = await startLiveServer({
      transcribe: async () => 'manda un correo a Ana',
      approvals: () => pending,
      approve: async (id, decision) => {
        resolvedCalls.push({ id, decision });
        pending = [];
        return true;
      },
      chat: async () => {
        await new Promise((r) => setTimeout(r, 1_100));
        return { text: 'Correo enviado.' };
      },
    });

    const client = new WsClient(h.url);
    await client.waitOpen();
    client.sendJson({ type: 'auth', token: TOKEN });
    await client.nextMatching((m) => m.type === 'state' && m.state === 'listening');

    client.sendJson({ type: 'start_utterance' });
    client.ws.send(Buffer.alloc(4_000, 2));
    client.sendJson({ type: 'end_utterance' });

    const approvalMsg = await client.nextMatching((m) => m.type === 'approval');
    expect(approvalMsg).toEqual({
      type: 'approval',
      id: 'apr-1',
      summary: 'Enviar correo a Ana',
    });

    client.sendJson({ type: 'approval_reply', id: 'apr-1', decision: 'once' });
    const resolvedMsg = await client.nextMatching((m) => m.type === 'approval_resolved');
    expect(resolvedMsg).toEqual({ type: 'approval_resolved', id: 'apr-1', ok: true });
    expect(resolvedCalls).toEqual([{ id: 'apr-1', decision: 'once' }]);

    await client.nextMatching((m) => m.type === 'turn_done');
  });

  it('Soniox parciales: emite partial en streaming y usa texto final sin llamar a Whisper', async () => {
    let whisperCalls = 0;
    let streamClosed = false;
    const sentChunks: Buffer[] = [];

    const h = await startLiveServer({
      transcribe: async () => {
        whisperCalls++;
        return 'no debería llamarse';
      },
      chat: async (text) => ({ text: `Eco: ${text}` }),
      soniox: {
        enabled: () => true,
        createStream: (opts) => ({
          sendAudio: (chunk) => {
            sentChunks.push(chunk);
            if (sentChunks.length === 1) {
              opts.onPartial({
                finalText: 'abre',
                provisionalText: 'el correo',
                ended: false,
              });
            } else {
              opts.onPartial({
                finalText: 'abre el correo',
                provisionalText: '',
                ended: false,
              });
            }
          },
          close: () => {
            streamClosed = true;
          },
        }),
      },
    });

    const client = new WsClient(h.url);
    await client.waitOpen();
    client.sendJson({ type: 'auth', token: TOKEN });
    const ready = await client.nextMatching((m) => m.type === 'ready');
    expect(ready.sttEngine).toBe('soniox');

    client.sendJson({ type: 'start_utterance' });
    client.ws.send(Buffer.alloc(2_000, 3));
    const p1 = await client.nextMatching(
      (m) => m.type === 'partial' && m.text === 'abre el correo',
    );
    expect(p1.text).toBe('abre el correo');

    client.ws.send(Buffer.alloc(2_000, 4));
    client.sendJson({ type: 'end_utterance' });

    const transcript = await client.nextMatching((m) => m.type === 'transcript');
    expect(transcript.text).toBe('abre el correo');
    const done = await client.nextMatching((m) => m.type === 'turn_done');
    expect(done.text).toBe('Eco: abre el correo');
    expect(whisperCalls).toBe(0);
    expect(streamClosed).toBe(true);
  });

  it('buildPcm16Wav genera cabecera RIFF/WAVE de 44 bytes y alinea longitud impar', () => {
    const oddPcm = Buffer.from([1, 2, 3]);
    const wav = buildPcm16Wav(oddPcm, 16_000);
    expect(wav.length).toBe(44 + 4);
    expect(wav.readUInt32LE(4)).toBe(36 + 4);
    expect(wav.readUInt32LE(40)).toBe(3);
  });

  it('negocia subprotocolo asistenta.voz-live.v1 y acepta flujo completo con mensajes v1', async () => {
    const receivedAudio: Buffer[] = [];
    const h = await startLiveServer({
      transcribe: async (wav) => {
        receivedAudio.push(wav);
        return 'pon un recordatorio';
      },
      chat: async (text) => ({ text: `Hecho: ${text}` }),
    });

    const client = new WsClient(h.url, undefined, [SUBPROTOCOLO_VOZ_LIVE]);
    await client.waitOpen();
    expect(client.ws.protocol).toBe(SUBPROTOCOLO_VOZ_LIVE);

    const now = Date.now();
    client.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'hola',
      tokenSesion: TOKEN,
      cliente: { plataforma: 'pwa', nombre: 'Test' },
      ts: now,
    });
    expect(await client.nextMatching((m) => m.type === 'ready')).toBeTruthy();
    expect(
      await client.nextMatching((m) => m.type === 'state' && m.state === 'listening'),
    ).toBeTruthy();

    client.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'iniciar-llamada',
      llamadaId: 'llamada-v1',
      ts: Date.now(),
      modo: 'manos-libres',
    });

    // 200 ms de PCM16 mono 16 kHz = 6400 bytes en base64.
    const pcm = Buffer.alloc(6_400, 0x1b);
    client.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'audio',
      llamadaId: 'llamada-v1',
      seq: 1,
      ts: Date.now(),
      sampleRate: 16_000,
      codec: 'pcm16',
      canales: 1,
      duracionMs: 200,
      datosBase64: pcm.toString('base64'),
    });

    client.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'fin-de-habla',
      llamadaId: 'llamada-v1',
      ts: Date.now(),
      ultimaSeq: 1,
    });

    const transcript = await client.nextMatching((m) => m.type === 'transcript');
    expect(transcript.text).toBe('pon un recordatorio');
    const done = await client.nextMatching((m) => m.type === 'turn_done');
    expect(done.text).toBe('Hecho: pon un recordatorio');
    expect(receivedAudio).toHaveLength(1);
    expect(receivedAudio[0]?.subarray(44).equals(pcm)).toBe(true);

    client.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'ping',
      ts: Date.now(),
      nonce: 'n1',
    });
    expect(await client.nextMatching((m) => m.type === 'pong')).toBeTruthy();

    client.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'terminar-llamada',
      llamadaId: 'llamada-v1',
      ts: Date.now(),
      motivo: 'usuario',
    });
    expect((await client.waitClose()).code).toBe(1000);
  });

  it('soporta interrumpir (v1) y rechaza hola inválido con 4401', async () => {
    let aborted = false;
    const h = await startLiveServer({
      transcribe: async () => 'historia',
      chat: async (_text, opts) => {
        opts.onDelta('Parte 1. ');
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 1_500);
          opts.signal?.addEventListener(
            'abort',
            () => {
              aborted = true;
              clearTimeout(t);
              resolve();
            },
            { once: true },
          );
        });
        return { text: 'Parte 1.' };
      },
    });

    const bad = new WsClient(h.url, undefined, [SUBPROTOCOLO_VOZ_LIVE]);
    await bad.waitOpen();
    bad.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'hola',
      tokenSesion: 'token-invalido-pero-largo-1234',
      cliente: { plataforma: 'pwa' },
      ts: Date.now(),
    });
    expect((await bad.waitClose()).code).toBe(4401);

    const client = new WsClient(h.url, undefined, [SUBPROTOCOLO_VOZ_LIVE]);
    await client.waitOpen();
    client.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'hola',
      tokenSesion: TOKEN,
      cliente: { plataforma: 'telegram-miniapp' },
      ts: Date.now(),
    });
    await client.nextMatching((m) => m.type === 'state' && m.state === 'listening');

    client.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'iniciar-llamada',
      llamadaId: 'call-int',
      ts: Date.now(),
    });
    client.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'audio',
      llamadaId: 'call-int',
      seq: 1,
      ts: Date.now(),
      sampleRate: 16_000,
      codec: 'pcm16',
      canales: 1,
      duracionMs: 200,
      datosBase64: Buffer.alloc(6_400, 5).toString('base64'),
    });
    client.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'fin-de-habla',
      llamadaId: 'call-int',
      ts: Date.now(),
    });

    await client.nextMatching((m) => m.type === 'delta');
    client.sendJson({
      v: VERSION_PROTOCOLO_VOZ_LIVE,
      tipo: 'interrumpir',
      llamadaId: 'call-int',
      ts: Date.now(),
      motivo: 'barge-in',
    });

    await client.nextMatching((m) => m.type === 'interrupted');
    expect(aborted).toBe(true);
  });

  it('approval_reply acepta las 4 decisiones (once, session, always, deny)', async () => {
    const decisions: string[] = [];
    const h = await startLiveServer({
      approve: async (_id, decision) => {
        decisions.push(decision);
        return true;
      },
    });
    const client = new WsClient(h.url);
    await client.waitOpen();
    client.sendJson({ type: 'auth', token: TOKEN });
    await client.nextMatching((m) => m.type === 'ready');

    for (const decision of ['once', 'session', 'always', 'deny'] as const) {
      client.sendJson({ type: 'approval_reply', id: `apr-${decision}`, decision });
      const res = await client.nextMatching(
        (m) => m.type === 'approval_resolved' && m.id === `apr-${decision}`,
      );
      expect(res.ok).toBe(true);
    }
    expect(decisions).toEqual(['once', 'session', 'always', 'deny']);
  });

  it('handleOtherRoutes: false permite multiplexar upgrade con otro handler sin devolver 404', async () => {
    const h = await startLiveServer({}, { handleOtherRoutes: false });
    h.server.on('upgrade', (req, socket) => {
      if (!isVozLiveUpgradePath(req)) {
        socket.write('HTTP/1.1 418 Teapot\r\nConnection: close\r\n\r\n');
        socket.destroy();
      }
    });
    expect(await expectUpgradeStatus(`ws://127.0.0.1:${h.port}/app/ws`)).toBe(418);
  });
});
