import { channel } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { type PanelChatThread, runPanelChat } from '../src/daemon/panel-chat.js';
import { pcmToWavPcm16 } from '../src/voice/audio.js';
import { decodeMonoWav } from '../src/voice/decode.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';
import { guardarResto } from '../src/webui/voz-rapida.js';
import { type EventoVoz, turnoVoz } from '../src/webui/voz-turno.js';

const token = 'voz-local'.repeat(4);
const audio = pcmToWavPcm16(
  Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 6) / 4),
  16_000,
);
const abrir = (deps: Partial<WebUiDeps>) =>
  startWebUi({
    token,
    status: () => ({}),
    sessions: () => [],
    memory: () => [],
    auditVerify: () => ({}),
    transcribe: async () => 'desliza la pantalla',
    ...deps,
  });

// Barrera de red real: no soltamos la transcripción ni la cola hasta que *el
// servidor* observa el cierre prematuro, no solo el rechazo local de fetch.
function nota(url: string, formato: string, resto?: string) {
  const marca = Promise.withResolvers<void>();
  const visto = Promise.withResolvers<void>();
  const aviso = channel('http.server.request.start');
  const inicio = (e: unknown) => {
    const { request, response } = e as { request: IncomingMessage; response: ServerResponse };
    if (request.headers.host !== new URL(url).host || request.url !== ruta) return;
    response.once('close', () => marca.resolve());
    visto.resolve();
    aviso.unsubscribe(inicio);
  };
  const corte = new AbortController();
  const ruta = resto ? `/api/voz/resto?id=${resto}` : '/api/voz';
  aviso.subscribe(inicio);
  const respuesta = fetch(url + ruta, {
    method: resto ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'audio/wav', Accept: formato },
    body: resto ? undefined : new Uint8Array(audio),
    signal: corte.signal,
  })
    .then((r) => r.text())
    .catch((e: unknown) => {
      if (!corte.signal.aborted) throw e;
      return 'cortado';
    })
    .finally(() => aviso.unsubscribe(inicio));
  return {
    respuesta,
    visto: visto.promise,
    cerrar: async () => {
      corte.abort();
      await marca.promise;
    },
  };
}

describe('Interrumpir en /voz no deja correr la orden anterior', () => {
  for (const formato of ['application/x-ndjson', 'application/json']) {
    it(`${formato}: cortar con el audio ya entregado impide arrancar el chat al acabar la transcripción`, async () => {
      const oir = Promise.withResolvers<string>();
      const enCurso = Promise.withResolvers<void>();
      const chat = vi.fn(async () => ({ text: 'No debe arrancar.' }));
      const speak = vi.fn(async () => null);
      const web = await abrir({
        chat,
        speak,
        transcribe: async (bytes) => {
          if (decodeMonoWav(bytes)?.samples.length === 1600) enCurso.resolve();
          return oir.promise;
        },
      });
      try {
        const p = nota(web.url, formato);
        await enCurso.promise;
        await p.cerrar();
        oir.resolve('desliza la pantalla');
        await p.respuesta;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(chat).not.toHaveBeenCalled();
        expect(speak).not.toHaveBeenCalled();
      } finally {
        oir.resolve('');
        await web.close();
      }
    });

    it(`${formato}: al interrumpir en cola no ejecuta ni apunta el turno; el siguiente sí corre`, async () => {
      const ocupado = Promise.withResolvers<void>();
      const espera = Promise.withResolvers<void>();
      const hilo: PanelChatThread = {
        key: 'hilo',
        generation: 7,
        tail: espera.promise,
        active: true,
      };
      const remember = vi.fn();
      const command = vi.fn(() => null);
      const runTurn = vi.fn<Parameters<typeof runPanelChat>[2]['runTurn']>(async (_h, _t, out) =>
        out.answer('Hecho.'),
      );
      const web = await abrir({
        chat: (texto, opts) =>
          runPanelChat(hilo, texto, {
            signal: opts?.signal,
            remember,
            command,
            runTurn,
            onOcupado: () => ocupado.resolve(),
          }),
      });
      try {
        const p = nota(web.url, formato);
        await ocupado.promise;
        const siguiente = runPanelChat(hilo, 'siguiente', { remember, command, runTurn });
        await p.cerrar();
        expect(hilo.generation).toBe(7);
        expect(runTurn).not.toHaveBeenCalled();
        espera.resolve();
        expect(await siguiente).toEqual({ text: 'Hecho.' });
        expect(remember.mock.calls.map((c) => c[1])).toEqual(['siguiente']);
        expect(command).toHaveBeenCalledTimes(1);
        expect(runTurn.mock.calls.map((c) => c[1])).toEqual(['siguiente']);
        await p.respuesta;
      } finally {
        espera.resolve();
        await web.close();
      }
    });
  }

  it('el cierre prematuro llega al turno vivo, pero no al trabajo que espera detrás', async () => {
    const vivo = Promise.withResolvers<void>();
    const bloqueado = Promise.withResolvers<void>();
    const hilo = { key: 'hilo', generation: 1, tail: Promise.resolve(), active: false };
    const ordenes: string[] = [];
    const web = await abrir({
      chat: (texto, opts) =>
        runPanelChat(hilo, texto, {
          signal: opts?.signal,
          remember: () => {},
          runTurn: async (_h, _t, out) => {
            vivo.resolve();
            await bloqueado.promise;
            if (!out.signal?.aborted) ordenes.push('vieja');
          },
        }),
    });
    try {
      const p = nota(web.url, 'application/x-ndjson');
      await vivo.promise;
      await p.cerrar();
      bloqueado.resolve();
      await runPanelChat(hilo, 'otra', {
        remember: () => {},
        runTurn: async () => {
          ordenes.push('otra');
        },
      });
      expect(ordenes).toEqual(['otra']);
      await p.respuesta;
    } finally {
      bloqueado.resolve();
      await web.close();
    }
  });

  it('fin normal y /api/voz/resto no cortan el trabajo; interrumpir ese GET sí lo corta', async () => {
    const esperando = Promise.withResolvers<void>();
    const corte = new AbortController();
    const id = guardarResto(esperando.promise, 60_000, corte);
    const web = await abrir({ chat: async () => ({ text: 'Hecho.' }) });
    try {
      const r = nota(web.url, 'application/json', id);
      // Solo cortar una vez el GET haya retirado la entrada de un uso.
      await r.visto;
      await new Promise<void>((resolve) => setImmediate(resolve));
      await r.cerrar();
      expect(corte.signal.aborted).toBe(true);
      await r.respuesta;
    } finally {
      esperando.resolve();
      await web.close();
    }
  });

  it('no deja audio en cola ni emite un final tardío si se interrumpe durante la primera síntesis', async () => {
    const corte = new AbortController();
    const primera = Promise.withResolvers<void>();
    const soltar = Promise.withResolvers<void>();
    const eventos: EventoVoz[] = [];
    const speak = vi.fn(async () => {
      primera.resolve();
      await soltar.promise;
      return null;
    });
    const tarea = turnoVoz(
      audio,
      'audio/wav',
      {
        corte,
        transcribe: async () => 'desliza la pantalla',
        speak,
        chat: async (_t, o) => {
          o.onDelta('Primera frase recibida. ');
          return { text: 'Primera frase recibida. La segunda no debe llegar.' };
        },
      },
      (e) => eventos.push(e),
      { inicio: Date.now(), recibirMs: 0 },
    );
    await primera.promise;
    corte.abort();
    soltar.resolve();
    await tarea;
    expect(speak).toHaveBeenCalledTimes(1);
    expect(eventos.map((e) => e.tipo)).not.toContain('frase');
    expect(eventos.map((e) => e.tipo)).not.toContain('fin');
  });
});
