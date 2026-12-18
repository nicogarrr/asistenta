import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationSession } from '../src/voice/conversation.js';
import {
  loadWhisperPipeline,
  resetSttStateForTests,
  SMALL_STT_MODEL,
  setImportTransformersForTests,
} from '../src/voice/stt.js';

const block = (volume = 0.2) => new Float32Array(1600).fill(volume);
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
afterEach(() => vi.useRealTimers());

function fixture(prewarm: boolean, loadMs: number, speakerGate?: () => Promise<boolean>) {
  let load: Promise<void> | undefined;
  let loads = 0;
  let transcriptions = 0;
  const turns: Array<{ text: string; at: number }> = [];
  const prepare = () => {
    if (!load) {
      loads++;
      load = sleep(loadMs);
    }
    return load;
  };
  const session = new ConversationSession({
    speakerGate,
    prepareTranscriber: prewarm
      ? () => {
          void prepare();
        }
      : undefined,
    transcriber: async () => {
      transcriptions++;
      await prepare();
      await sleep(50);
      return 'abre el calendario, no el correo';
    },
    onUtterance: async (text) => {
      turns.push({ text, at: Date.now() });
    },
    onClose: () => undefined,
  });
  const feed = async (count: number, volume?: number) => {
    for (let i = 0; i < count; i++) {
      session.feed(block(volume));
      await vi.advanceTimersByTimeAsync(100);
    }
  };
  return { session, feed, counts: () => ({ loads, transcriptions }), turns };
}

describe('preparación local durante la frase', () => {
  it('mismo texto final, una sola carga y menor p95 en frío (reloj simulado)', async () => {
    vi.useFakeTimers();
    const latencies: number[][] = [[], []];
    for (const [i, warm] of [false, true].entries()) {
      for (const load of [0, 100, 400, 900, 1200, 2500]) {
        for (const blocks of [4, 7, 12, 20]) {
          const f = fixture(warm, load);
          await f.feed(blocks);
          const ended = Date.now();
          expect(f.counts()).toEqual({ loads: warm ? 1 : 0, transcriptions: 0 });
          await f.feed(9, 0);
          await vi.advanceTimersByTimeAsync(3000);
          expect(f.counts()).toEqual({ loads: 1, transcriptions: 1 });
          expect(f.turns.map((t) => t.text)).toEqual(['abre el calendario, no el correo']);
          latencies[i]?.push((f.turns[0]?.at ?? 0) - ended);
          f.session.close('apagado');
        }
      }
    }
    const p95 = (values: number[]) =>
      [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
    expect(latencies.map(p95)).toEqual([3350, 2050]);
  });

  it('ni transcribe ni ejecuta tras cerrar durante la preparación, o si no se verifica al hablante', async () => {
    vi.useFakeTimers();
    for (const close of [false, true]) {
      const f = fixture(true, 1800, async () => false);
      await f.feed(4);
      if (close) f.session.close('apagado');
      await f.feed(9, 0);
      await vi.advanceTimersByTimeAsync(2000);
      expect(f.counts()).toEqual({ loads: 1, transcriptions: 0 });
      expect(f.turns).toEqual([]);
      f.session.close('apagado');
    }
  });
});

describe('carga local compartida de Whisper', () => {
  afterEach(() => {
    resetSttStateForTests();
    setImportTransformersForTests(null);
  });

  it.each([false, true])(
    'el STT final reutiliza la carga local o reintenta si la caché es insuficiente (%s)',
    async (missing) => {
      const calls: boolean[] = [];
      setImportTransformersForTests(
        async () =>
          ({
            LogLevel: { ERROR: 40 },
            env: {},
            pipeline: async (
              _task: string,
              _model: string,
              options: { local_files_only?: boolean },
            ) => {
              calls.push(options.local_files_only === true);
              if (missing && options.local_files_only) throw new Error('falta el tokenizador');
              return async () => ({ text: 'frase completa' });
            },
          }) as never,
      );
      const local = loadWhisperPipeline(SMALL_STT_MODEL, true).catch(() => undefined);
      const final = loadWhisperPipeline(SMALL_STT_MODEL);
      const pipe = await final;
      expect(typeof pipe).toBe('function');
      expect(await local).toBe(missing ? undefined : pipe);
      expect(calls).toEqual(missing ? [true, false] : [true]);
    },
  );
});
