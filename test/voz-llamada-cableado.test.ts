import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { OWNER_ONLY_COMMANDS } from '../src/funciones.js';
import { tailscaleCommand } from '../src/tailscale.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';
import { VOZ_LLAMADA_JS } from '../src/webui/voz-llamada.js';

const token = 'p'.repeat(32);
const headers = { 'X-Asistenta-Panel': '1' };

async function panel(extra: Partial<WebUiDeps>) {
  return startWebUi({
    token,
    status: () => ({}),
    sessions: () => [],
    memory: () => [],
    auditVerify: () => ({}),
    ...extra,
  });
}

async function cliente(url: string, Socket = WebSocket) {
  const auth = await fetch(`${url}/api/sesion`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  expect(auth.ok).toBe(true);
  const cookie = auth.headers.get('set-cookie')?.split(';')[0] ?? '';
  expect(cookie).toBeTruthy();
  const peticiones: string[] = [];
  const enviar = runInNewContext(`${VOZ_LLAMADA_JS}\nenviarLlamadaV1;`, {
    location: { href: `${url}/voz?llamar=1` },
    URL,
    WebSocket: Socket,
    atob,
    btoa,
    fetch: (path: string, init: RequestInit) => {
      peticiones.push(path);
      return fetch(url + path, { ...init, headers: { ...init.headers, cookie } });
    },
  }) as (
    audio: Blob,
    mime: string,
    headers: object,
    signal: AbortSignal,
    evento: (v: unknown) => void,
  ) => Promise<void>;
  return { enviar, peticiones };
}

const audio = new Blob([new Uint8Array(44 + 32_000 + 3200)], { type: 'audio/wav' });

describe('Telegram → /voz → sesión del panel → WebSocket v1', () => {
  it('solo ofrece llamada con el flag y mantiene /voz cuando está apagado', async () => {
    const run = vi.fn();
    const env = { PA_PANEL_PUBLIC_URL: 'https://pc.ejemplo.ts.net/' };
    const off = await tailscaleCommand('llamar', { env, run });
    const on = await tailscaleCommand('llamar', { env: { ...env, PA_VOZ_LIVE: '1' }, run });
    expect(off.buttons?.[0]?.action).toBe('webapp:https://pc.ejemplo.ts.net/voz');
    expect(on.buttons?.[0]?.action).toBe('webapp:https://pc.ejemplo.ts.net/voz?llamar=1');
    expect(run).not.toHaveBeenCalled();
    expect(OWNER_ONLY_COMMANDS.has('llamar')).toBe(true);
  });

  it('canjea la cookie y manda exactamente un turno, sin POST de audio ni token en URL', async () => {
    const chat = vi.fn(async () => ({ text: 'Hola, Nicolás.' }));
    const transcribe = vi.fn(async (wav: Buffer) => {
      expect(wav.subarray(0, 4).toString()).toBe('RIFF');
      expect(wav.length).toBe(audio.size);
      return 'Hola';
    });
    const web = await panel({ vozLive: true, chat, transcribe });
    try {
      const pagina = await fetch(`${web.url}/voz?llamar=1`).then((r) => r.text());
      expect(pagina).toContain('var usarLlamada = true && enlaceLlamada');
      const { enviar, peticiones } = await cliente(web.url);
      const eventos = vi.fn();
      await enviar(audio, audio.type, headers, new AbortController().signal, eventos);
      expect(peticiones).toEqual(['/api/voz/live/sesion']);
      expect(chat).toHaveBeenCalledExactlyOnceWith('Hola', expect.objectContaining({ voz: true }));
      expect(eventos).toHaveBeenCalledWith({ tipo: 'oido', oido: 'Hola' });
      expect(eventos).toHaveBeenCalledWith({ tipo: 'fin', text: 'Hola, Nicolás.' });
    } finally {
      await web.close();
    }
  });

  it('un fin repetido no cancela la frase que ya se está transcribiendo', async () => {
    class SocketDuplicado extends WebSocket {
      override send(data: string) {
        super.send(data);
        if (JSON.parse(data).tipo === 'fin-de-habla') super.send(data);
      }
    }
    const grabacion = Promise.withResolvers<string>();
    const empezo = Promise.withResolvers<void>();
    const chat = vi.fn(async () => ({ text: 'Una respuesta.' }));
    const transcribe = vi.fn(() => {
      empezo.resolve();
      return grabacion.promise;
    });
    const web = await panel({ vozLive: true, chat, transcribe });
    try {
      const { enviar } = await cliente(web.url, SocketDuplicado);
      const eventos = vi.fn();
      const llamada = enviar(audio, audio.type, headers, new AbortController().signal, eventos);
      // Adjuntar el manejador antes de resolver el STT: en la base rechaza.
      const fin = expect(llamada).resolves.toBeUndefined();
      await empezo.promise;
      grabacion.resolve('Una frase');
      await fin;
      expect(transcribe).toHaveBeenCalledOnce();
      expect(chat).toHaveBeenCalledOnce();
      expect(eventos).toHaveBeenCalledWith({ tipo: 'fin', text: 'Una respuesta.' });
    } finally {
      grabacion.resolve('');
      await web.close();
    }
  });

  it('un /stop durante la transcripción termina la llamada y no ejecuta la orden tardía', async () => {
    const grabacion = Promise.withResolvers<string>();
    const empezo = Promise.withResolvers<void>();
    let turno: AbortController | undefined;
    const chat = vi.fn(async () => ({ text: 'No debe llegar' }));
    const liberar = vi.fn();
    const web = await panel({
      vozLive: true,
      chat,
      registrarTurno: (corte) => {
        turno = corte;
        return liberar;
      },
      transcribe: () => {
        empezo.resolve();
        return grabacion.promise;
      },
    });
    try {
      const { enviar } = await cliente(web.url);
      const eventos = vi.fn();
      const llamada = enviar(audio, audio.type, headers, new AbortController().signal, eventos);
      await empezo.promise;
      expect(turno).toBeDefined();
      turno?.abort();
      await llamada;
      expect(eventos).toHaveBeenCalledWith({ tipo: 'fin', detenido: true });
      grabacion.resolve('Orden cancelada');
      await vi.waitFor(() => expect(liberar).toHaveBeenCalledOnce());
      expect(chat).not.toHaveBeenCalled();
    } finally {
      grabacion.resolve('');
      await web.close();
    }
  });
});
