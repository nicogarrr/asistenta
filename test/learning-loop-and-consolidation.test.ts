import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/log.js', () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  redact: (fields: Record<string, unknown>): Record<string, unknown> => fields,
}));

import type { ChildProcess } from 'node:child_process';
import { runConsolidation } from '../src/memory/consolidate.js';
import { InstinctStore } from '../src/memory/instincts.js';
import * as review from '../src/memory/review.js';
import { MemorySnapshot } from '../src/memory/snapshot.js';
import { MemoryStore } from '../src/memory.js';
import { createPersistentMciSpeaker } from '../src/voice/speaker.js';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-wave2-'));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

interface FakeHostChild extends EventEmitter {
  stdout: EventEmitter;
  stderr: EventEmitter;
  stdin: {
    writes: string[];
    ended: boolean;
    destroyed: boolean;
    writableEnded: boolean;
    write: (chunk: string) => boolean;
    end: () => void;
    on: (event: string, listener: (...args: unknown[]) => void) => void;
  };
  killed: boolean;
  kill: () => boolean;
  unref: () => void;
}

function createFakeHostChild(
  opts: { onWrite?: (cmd: string, child: FakeHostChild) => void } = {},
): FakeHostChild {
  const child = new EventEmitter() as FakeHostChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  const stdin = {
    writes: [] as string[],
    ended: false,
    destroyed: false,
    writableEnded: false,
    write(chunk: string): boolean {
      stdin.writes.push(chunk);
      opts.onWrite?.(chunk, child);
      return true;
    },
    end(): void {
      stdin.ended = true;
      stdin.writableEnded = true;
    },
    on(): void {},
  };
  child.stdin = stdin;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  child.unref = () => {};
  return child;
}

describe('isContradiction en pares cortos', () => {
  it('detecta pares cortos con negacion y preserva pares con entidad distinta', () => {
    expect(review.isContradiction('fuma', 'no fuma')).toBe(true);
    expect(review.isContradiction('no fuma', 'fuma')).toBe(true);
    expect(review.isContradiction('usa lentes', 'nunca usa lentes')).toBe(true);
    expect(review.isContradiction('jamás fuma', 'fuma')).toBe(true);
    expect(review.isContradiction('¡no fuma!', 'fuma')).toBe(true);
    expect(review.isContradiction('no vive en Madrid', 'vive en Barcelona')).toBe(false);
    expect(review.isContradiction('noche larga', 'larga')).toBe(false);
  });
});

describe('runConsolidation: perfil sin llamada duplicada y cola de contradicciones', () => {
  it('ejecuta groupDuplicates una sola vez para el perfil', async () => {
    const store = new MemoryStore(join(dir, 'mem'));
    const snap = new MemorySnapshot({ dir: join(dir, 'snap') });
    const backupDir = join(dir, 'backups');
    snap.appendEntry('trabaja en Savvy');
    snap.appendEntry('Trabaja en Savvy');

    const embedSpy = vi.fn(async (texts: string[]) => texts.map(() => [1, 0]));
    const report = await runConsolidation({
      store,
      snapshot: snap,
      backupDir,
      embedder: { embed: embedSpy },
    });

    expect(embedSpy).toHaveBeenCalledTimes(1);
    expect(report.profile.appended).toBe(1);
    expect(report.contradictionsQueued).toBe(0);
  });

  it('encola contradicciones nuevas de hechos y perfil sin duplicarlas en pasadas siguientes', async () => {
    const store = new MemoryStore(join(dir, 'mem2'));
    const snap = new MemorySnapshot({ dir: join(dir, 'snap2') });
    const backupDir = join(dir, 'backups2');
    const reviewQueuePath = join(dir, 'review', 'contradicciones.json');

    store.remember('chat:1', 'vive en Madrid');
    store.remember('chat:1', 'no vive en Madrid');
    store.remember('chat:1', 'fuma');
    store.remember('chat:1', 'no fuma');
    snap.appendEntry('bebe café');
    snap.appendEntry('nunca bebe cafe');

    const first = await runConsolidation({
      store,
      snapshot: snap,
      backupDir,
      reviewQueuePath,
    });
    expect(first.contradictionsQueued).toBe(3);

    const queued = review.list(reviewQueuePath);
    expect(queued).toHaveLength(3);
    const madrid = queued.find((item) => item.a.includes('Madrid') || item.b.includes('Madrid'));
    expect(madrid?.aId).toBeTruthy();
    expect(madrid?.bId).toBeTruthy();

    // Segunda pasada: mismos ids y mismos textos -> cero duplicados.
    const second = await runConsolidation({
      store,
      snapshot: snap,
      backupDir,
      reviewQueuePath,
    });
    expect(second.contradictionsQueued).toBe(0);
    expect(review.list(reviewQueuePath)).toHaveLength(3);

    // Otros ids pero textos normalizados equivalentes -> tampoco duplica.
    store.remember('chat:2', 'Vive en Madrid');
    store.remember('chat:2', 'No vive en madrid');
    const third = await runConsolidation({
      store,
      snapshot: snap,
      backupDir,
      reviewQueuePath,
    });
    expect(third.contradictionsQueued).toBe(0);
    expect(review.list(reviewQueuePath)).toHaveLength(3);
  });

  it('no tumba la consolidacion si falla la escritura de la cola de revision', async () => {
    const store = new MemoryStore(join(dir, 'mem3'));
    const snap = new MemorySnapshot({ dir: join(dir, 'snap3') });
    const backupDir = join(dir, 'backups3');
    const blockerFile = join(dir, 'archivo-bloqueo');
    writeFileSync(blockerFile, 'no soy un directorio', 'utf8');
    const badQueuePath = join(blockerFile, 'contradicciones.json');

    store.remember('chat:1', 'vive en Madrid');
    store.remember('chat:1', 'no vive en Madrid');
    store.remember('chat:1', 'prefiere el tren para viajes largos');
    store.remember('chat:1', 'Prefiere el tren para viajes largos');

    const report = await runConsolidation({
      store,
      snapshot: snap,
      backupDir,
      reviewQueuePath: badQueuePath,
    });
    expect(report.scopes).toHaveLength(1);
    expect(report.contradictionsQueued).toBe(0);
  });
});

describe('InstinctStore.penalizeMatching', () => {
  it('baja confianza o elimina el instinto coincidente sin tocar otros no relacionados', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new InstinctStore({ db });
      for (let i = 0; i < 6; i++) {
        store.observe('respuestas cortas', 'pref', 'chat:1');
        store.observe('respuestas en español', 'pref', 'chat:1');
        store.observe('prefiere el tren para viajes largos', 'pref', 'chat:1');
        store.observe('respuestas cortas', 'pref', 'chat:2');
      }

      const touched = store.penalizeMatching(
        'chat:1',
        'no quiero respuestas cortas, por favor explícalo con detalle',
      );
      expect(touched).toBe(1);

      const chat1 = store.suggest('chat:1');
      expect(chat1.find((i) => i.pattern === 'respuestas cortas')?.confidence).toBe(5);
      expect(chat1.find((i) => i.pattern === 'respuestas en español')?.confidence).toBe(6);
      expect(
        chat1.find((i) => i.pattern === 'prefiere el tren para viajes largos')?.confidence,
      ).toBe(6);
      expect(store.suggest('chat:2')[0]?.confidence).toBe(6);

      // Penalizacion fuerte hasta 0 elimina el instinto del scope.
      expect(store.penalizeMatching('chat:1', 'evita respuestas cortas', { amount: 5 })).toBe(1);
      expect(
        store.suggest('chat:1').find((i) => i.pattern === 'respuestas cortas'),
      ).toBeUndefined();

      // Solo stopwords -> no penaliza nada.
      expect(store.penalizeMatching('chat:1', 'no es para el de la y en')).toBe(0);
    } finally {
      db.close();
    }
  });
});

describe('createPersistentMciSpeaker: ciclo warmUp/play/stop/dispose e idempotencia', () => {
  it('dispose() es idempotente cuando nunca arrancó', () => {
    const launchHost = vi.fn(() => createFakeHostChild() as unknown as ChildProcess);
    const speaker = createPersistentMciSpeaker({ launchHost });
    expect(speaker.alive).toBe(false);
    expect(() => {
      speaker.dispose();
      speaker.dispose();
    }).not.toThrow();
    expect(launchHost).not.toHaveBeenCalled();
    expect(speaker.alive).toBe(false);
  });

  it('warmUp() y dispose() son idempotentes y no filtran temporizadores ni rompen tras stop()', async () => {
    vi.useFakeTimers();
    const children: FakeHostChild[] = [];
    const launchHost = vi.fn(() => {
      const child = createFakeHostChild({
        onWrite: (cmd, c) => {
          if (cmd === 'PING\n') {
            queueMicrotask(() => c.stdout.emit('data', 'READY\r\nPONG\r\n'));
          } else if (cmd === 'STOP\n') {
            setTimeout(() => c.stdout.emit('data', 'STOPPED\r\n'), 10);
          }
        },
      });
      children.push(child);
      return child as unknown as ChildProcess;
    });

    const speaker = createPersistentMciSpeaker({ launchHost, idleTimeoutMs: 5_000 });

    // Dos warmUp() concurrentes y otro secuencial arrancan un solo host y mandan un solo PING.
    await Promise.all([speaker.warmUp(), speaker.warmUp()]);
    await speaker.warmUp();
    expect(launchHost).toHaveBeenCalledTimes(1);
    expect(children[0]?.stdin.writes.filter((w) => w === 'PING\n')).toHaveLength(1);
    expect(speaker.alive).toBe(true);

    // play -> stop -> nuevo play: el STOPPED tardio del primero no cierra el segundo.
    const firstPlay = speaker.play('C:\\voz\\uno.wav');
    firstPlay.stop();
    firstPlay.stop();
    await firstPlay.done;

    const secondPlay = speaker.play('C:\\voz\\dos.wav');
    let secondSettled = false;
    void secondPlay.done.then(() => {
      secondSettled = true;
    });
    vi.advanceTimersByTime(15);
    await Promise.resolve();
    expect(secondSettled).toBe(false);

    children[0]?.stdout.emit('data', 'OK\r\n');
    await secondPlay.done;

    // dispose() multiple tras ciclo completo no lanza y deja el proceso detenido.
    speaker.dispose();
    speaker.dispose();
    expect(speaker.alive).toBe(false);
    expect(children[0]?.killed).toBe(true);
    expect(children[0]?.stdout.listenerCount('data')).toBe(0);
    expect(children[0]?.listenerCount('close')).toBe(0);

    // Avanzar timers despues de dispose() no provoca ningun fallo ni re-dispose raro.
    expect(() => vi.advanceTimersByTime(10_000)).not.toThrow();
  });

  it('maneja fallo al arrancar PowerShell y aborto durante warmUp()', async () => {
    const throwingSpeaker = createPersistentMciSpeaker({
      launchHost: () => {
        throw new Error('powershell no disponible');
      },
    });
    await expect(throwingSpeaker.warmUp()).rejects.toThrow('powershell no disponible');
    await expect(throwingSpeaker.play('C:\\voz\\a.wav').done).rejects.toThrow(
      'powershell no disponible',
    );
    expect(() => {
      throwingSpeaker.dispose();
      throwingSpeaker.dispose();
    }).not.toThrow();

    // Aborto en vuelo con dispose()
    const hangingSpeaker = createPersistentMciSpeaker({
      launchHost: () => createFakeHostChild() as unknown as ChildProcess,
    });
    const warmPromise = hangingSpeaker.warmUp();
    hangingSpeaker.dispose();
    hangingSpeaker.dispose();
    await expect(warmPromise).rejects.toThrow('el host de audio se ha cerrado');
    expect(hangingSpeaker.alive).toBe(false);
  });
});
