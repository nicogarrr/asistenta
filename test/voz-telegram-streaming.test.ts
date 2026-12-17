import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SendLanes } from '../src/channels/telegram-send-lanes.js';
import { beginInbound } from '../src/daemon/inbound.js';
import { DraftStream } from '../src/daemon/telegram-stream.js';
import { UpdateJournal } from '../src/daemon/update-journal.js';

/**
 * Frente voz/Telegram: carriles de envío sin bloqueo de cabeza de línea,
 * journal persistente de updates y el llamante real del streaming por
 * borrador. El texto sin esperar al TTS se guarda por orden en cli.ts.
 */

afterEach(() => {
  vi.useRealTimers();
});

describe('SendLanes: una subida lenta no congela respuestas', () => {
  it('media en curso no bloquea un alta de otro chat ni del mismo tras el hueco', async () => {
    vi.useFakeTimers();
    const lanes = new SendLanes({ retryAfterMs: () => null });
    const started: string[] = [];
    const hang = (name: string) => () => {
      started.push(name);
      return new Promise<string>(() => {});
    };
    void lanes.run('1', 'media', hang('video'));
    void lanes.run('2', 'alta', hang('aprobacion'));
    await vi.advanceTimersByTimeAsync(60);
    expect(started).toEqual(['video', 'aprobacion']);

    // Mismo chat que el vídeo: arranca tras el espaciado por chat (1,1 s),
    // sin esperar a que la subida termine.
    void lanes.run('1', 'alta', hang('respuesta'));
    await vi.advanceTimersByTimeAsync(1_100);
    expect(started).toEqual(['video', 'aprobacion', 'respuesta']);
  });

  it('respeta el espaciado por chat y la prioridad en cola', async () => {
    vi.useFakeTimers();
    const lanes = new SendLanes({ retryAfterMs: () => null, globalGapMs: 0 });
    const started: string[] = [];
    const quick = (name: string) => async () => {
      started.push(name);
      return name;
    };
    await lanes.run('7', 'normal', quick('primero'));
    // Encolados tras el hueco del chat: media llegó antes, alta adelanta.
    const media = lanes.run('7', 'media', quick('media'));
    const alta = lanes.run('7', 'alta', quick('alta'));
    await vi.advanceTimersByTimeAsync(1_100);
    await expect(alta).resolves.toBe('alta');
    await vi.advanceTimersByTimeAsync(1_100);
    await expect(media).resolves.toBe('media');
    expect(started).toEqual(['primero', 'alta', 'media']);
  });

  it('un 429 pone cooldown global con retry_after y quien no puede esperar falla ya', async () => {
    vi.useFakeTimers();
    const tooMany = Object.assign(new Error('429'), { retryAfter: 5_000 });
    const lanes = new SendLanes({
      retryAfterMs: (err) =>
        err instanceof Error && 'retryAfter' in err
          ? (err as { retryAfter: number }).retryAfter
          : null,
    });
    await expect(
      lanes.run('1', 'alta', async () => {
        throw tooMany;
      }),
    ).rejects.toBe(tooMany);

    const started: string[] = [];
    const patient = lanes.run('2', 'alta', async () => {
      started.push('paciente');
      return 'ok';
    });
    const impatient = lanes.run('3', 'alta', async () => 'nunca', { deadline: Date.now() + 1_000 });
    await expect(impatient).rejects.toBe(tooMany);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(started).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    await expect(patient).resolves.toBe('ok');
    expect(started).toEqual(['paciente']);
  });

  it('acota las subidas media simultáneas', async () => {
    vi.useFakeTimers();
    const lanes = new SendLanes({ retryAfterMs: () => null, globalGapMs: 0 });
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    for (const chat of ['1', '2', '3']) {
      void lanes.run(chat, 'media', async () => {
        started.push(chat);
        await gate;
        return chat;
      });
    }
    await vi.advanceTimersByTimeAsync(10);
    expect(started).toEqual(['1', '2']);
    release();
    await vi.advanceTimersByTimeAsync(10);
    expect(started).toEqual(['1', '2', '3']);
  });
});

describe('UpdateJournal: dedup y cortes sobreviven al reinicio', () => {
  it('hecho no se repite, a medias se marca interrumpido, sin guardar texto', () => {
    const dir = mkdtempSync(join(tmpdir(), 'journal-'));
    try {
      const file = join(dir, 'updates.jsonl');
      const first = new UpdateJournal(file);
      expect(first.claim('tg:42:1', '42', '1')).toBe('nuevo');
      expect(first.claim('tg:42:1', '42', '1')).toBe('duplicado');
      first.done('tg:42:1');
      expect(first.claim('tg:42:2', '42', '2')).toBe('nuevo');
      // «Reinicio» con el 2 a medias.
      const second = new UpdateJournal(file);
      expect(second.claim('tg:42:1', '42', '1')).toBe('duplicado');
      expect(second.interrupted().map((e) => e.key)).toEqual(['tg:42:2']);
      expect(second.claim('tg:42:2', '42', '2')).toBe('interrumpido');
      expect(second.claim('tg:42:2', '42', '2')).toBe('duplicado');
      second.done('tg:42:2');
      const third = new UpdateJournal(file);
      expect(third.interrupted()).toEqual([]);
      expect(third.claim('tg:42:2', '42', '2')).toBe('duplicado');
      // Solo ids y horas: ningún texto de mensaje en el fichero.
      expect(readFileSync(file, 'utf8')).not.toMatch(/texto|hola/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('beginInbound con journal: interrumpido no dispara triggers ni se procesa', () => {
    const dir = mkdtempSync(join(tmpdir(), 'journal-'));
    try {
      const file = join(dir, 'updates.jsonl');
      const deps = (journal: UpdateJournal) => ({
        seen: new Map<string, number>(),
        journal,
        log: { info: () => {}, warn: () => {} },
        emitMessageTrigger: vi.fn(async () => {}),
        setLastChat: vi.fn(),
        recordAudio: vi.fn(),
      });
      const inbound = {
        channel: 'telegram',
        account: 'main',
        chatId: '42',
        userId: '42',
        text: 'haz algo',
        authorised: true,
        messageId: '9',
        receivedAt: new Date().toISOString(),
      } as never;
      const first = deps(new UpdateJournal(file));
      expect(beginInbound(inbound, 'tg:42', first)).toEqual({ dedupKey: 'tg:42:9' });
      // Reinicio sin marcar hecho: reentrega = interrumpido, sin efectos.
      const second = deps(new UpdateJournal(file));
      expect(beginInbound(inbound, 'tg:42', second)).toEqual({
        dedupKey: 'tg:42:9',
        interrupted: true,
      });
      expect(second.emitMessageTrigger).not.toHaveBeenCalled();
      expect(second.setLastChat).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('DraftStream: el llamante real del borrador', () => {
  it('turno corto no enseña borrador; turno largo publica y edita acumulado', async () => {
    let now = 0;
    const published: string[] = [];
    const stream = new DraftStream({
      now: () => now,
      stream: async (text) => {
        published.push(text);
        return '100';
      },
    });
    stream.delta('Respuesta corta.');
    await expect(stream.settle()).resolves.toBeNull();
    expect(published).toEqual([]);

    const long = new DraftStream({
      now: () => now,
      stream: async (text) => {
        published.push(text);
        return '101';
      },
    });
    long.delta('Primera parte de una respuesta que sigue creciendo ');
    now = 1_300;
    long.delta('y continúa con más texto del agente.');
    await expect(long.settle()).resolves.toBe('101');
    expect(published.at(-1)).toContain('continúa con más texto');
  });

  it('un fallo publicando no rompe el turno y settle devuelve el id si lo había', async () => {
    let now = 0;
    const errors: unknown[] = [];
    const stream = new DraftStream({
      now: () => now,
      onError: (err) => errors.push(err),
      stream: async () => {
        throw new Error('telegram caído');
      },
    });
    stream.delta('Texto suficientemente largo para enseñar el borrador en flujo.');
    now = 2_000;
    stream.delta(' Más.');
    await expect(stream.settle()).resolves.toBeNull();
    expect(errors).toHaveLength(1);
  });
});

describe('cableado en cli.ts', () => {
  const cli = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');

  it('el texto sale antes de esperar la síntesis de voz', () => {
    const start = cli.indexOf('const answer = async');
    const answer = cli.slice(start, cli.indexOf('const cutByRestart', start));
    const textSent = answer.indexOf('await say(inbound, short.text');
    const voiceWaited = answer.indexOf('await spokenPromise');
    expect(textSent).toBeGreaterThan(-1);
    expect(voiceWaited).toBeGreaterThan(textSent);
    expect(answer.indexOf('const spokenPromise')).toBeLessThan(textSent);
  });

  it('los deltas del agente alimentan streamDraft y la final cierra el borrador', () => {
    // Fase 3 del troceo: el borrador lo crea el turno (daemon/run-turn.ts).
    const turn = readFileSync(new URL('../src/daemon/run-turn.ts', import.meta.url), 'utf8');
    expect(turn).toContain('new DraftStream({');
    expect(turn).toContain('telegram.streamDraft(Number(inbound.chatId)');
    expect(turn).toContain('draftStream?.delta(delta)');
    expect(cli).toContain('telegram\n        .finishDraft(');
    expect(cli).toContain('journal: updateJournal');
    expect(cli).toContain('updateJournal.interrupted()');
  });

  it('el canal manda texto por carril alta y subidas por media', () => {
    const telegram = readFileSync(new URL('../src/channels/telegram.ts', import.meta.url), 'utf8');
    expect(telegram).toContain("{ chatId, priority: 'alta' }");
    expect(telegram).toContain("{ chatId, priority: 'media' }");
    expect(telegram).toContain('new SendLanes({');
    expect(telegram).not.toContain('#sendGate');
  });
});
