import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackgroundDelegates, backgroundTurnInbound } from '../src/core/background-delegate.js';
import { BackgroundJobJournal } from '../src/core/background-journal.js';
import { queueThreadTurn } from '../src/daemon/inbound.js';
import { drainThreadTails } from '../src/shutdown-drain.js';

const key = 'telegram:1:2#main';
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function journalFile() {
  const dir = mkdtempSync(join(tmpdir(), 'background-shutdown-'));
  dirs.push(dir);
  return join(dir, 'test-jobs.json');
}

function gate<T>() {
  let open!: (value: T) => void;
  const wait = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

function startLikeDaemon(background: BackgroundDelegates, runTurn: () => Promise<void>) {
  const source = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');
  const start = source.indexOf('  const startBackgroundDelegate =');
  const end = source.indexOf('  /**', start);
  const js = ts.transpileModule(`${source.slice(start, end)}\nreturn startBackgroundDelegate;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return new Function(
    'threadOutputs',
    'backgroundDelegates',
    'queueThreadTurn',
    'backgroundTurnInbound',
    'inboundFor',
    'runTurn',
    js,
  )(
    { get: () => undefined },
    background,
    queueThreadTurn,
    backgroundTurnInbound,
    () => ({
      channel: 'telegram',
      account: 'a',
      chatId: '1',
      userId: '2',
      authorised: true,
      messageId: 'x',
      receivedAt: '',
      text: '',
    }),
    async (
      _thread: unknown,
      _inbound: unknown,
      _note: string,
      opts: { backgroundReceipt: { status: string } },
    ) => {
      await runTurn();
      opts.backgroundReceipt.status = 'confirmed';
    },
  );
}

describe('shutdown of in-flight background delegates', () => {
  it('stops an outage retry sleep without starting a new model attempt', async () => {
    const j = new BackgroundJobJournal(journalFile());
    const b = new BackgroundDelegates({ journal: j, retryDelays: [60_000] });
    const run = vi.fn(async () => {
      throw new Error('fetch failed');
    });
    const deliver = vi.fn(async () => {});
    b.start({ key, generation: () => 0 }, { task: 'retry', run }, deliver);
    await Promise.resolve();
    await drainThreadTails(b.stopForShutdown(), 200);
    expect(run).toHaveBeenCalledTimes(1);
    expect(deliver).not.toHaveBeenCalled();
    expect(j.all()[0]?.result).toBeUndefined();
    expect(j.all()[0]?.task).toBe('retry');
  });

  it('aborts computations, blocks new starts, drains them and retains the restart envelope', async () => {
    const path = journalFile();
    const b = new BackgroundDelegates({ journal: new BackgroundJobJournal(path) });
    const finish = gate<string>();
    const thread = { key, generation: () => 0 };
    const delivered = vi.fn(async () => {});
    let signal!: AbortSignal;
    const run = vi.fn((s: AbortSignal) => {
      signal = s;
      return finish.wait;
    });
    b.start(thread, { task: 'x', role: 'planner', tools: [], run, id: 'job' }, delivered);
    const pending = b.stopForShutdown();
    expect(signal.reason).toBe('shutdown');
    expect(pending).toHaveLength(1);
    expect(b.start(thread, { task: 'late', run }, delivered)).toBe(false);
    await expect(drainThreadTails(pending, 5)).rejects.toThrow('apagado no limpio');
    finish.open('late result must not enqueue');
    await drainThreadTails(pending);
    expect(delivered).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
    expect(new BackgroundJobJournal(path).all()).toEqual([
      expect.objectContaining({ id: 'job', task: 'x', threadKey: key, role: 'planner', tools: [] }),
    ]);
    expect(b.count(key)).toBe(0);
  });

  it('preserves a queued result on shutdown so restart delivers once without recalculating', async () => {
    const path = journalFile();
    const j = new BackgroundJobJournal(path);
    const continuing = gate<void>();
    const thread = { key, generation: 0, tail: continuing.wait as Promise<unknown> };
    const b = new BackgroundDelegates({ journal: j });
    const send = vi.fn(async () => {});
    const start = startLikeDaemon(b, send);
    const run = vi.fn(async () => 'computed once');
    expect(start(thread, { task: 'x', run, id: 'job' })).toBe(true);
    await Promise.resolve();
    expect(j.all()[0]?.result).toContain('computed once');
    const pending = b.stopForShutdown();
    continuing.open();
    await drainThreadTails([thread.tail, ...pending]);
    expect(send).not.toHaveBeenCalled();
    const restarted = new BackgroundJobJournal(path);
    const entry = restarted.all()[0];
    if (!entry) throw new Error('queued result was not retained');
    const recovered = new BackgroundDelegates({ journal: restarted });
    expect(startLikeDaemon(recovered, send)(thread, { ...entry, run })).toBe(true);
    await thread.tail;
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(restarted.all()).toEqual([]);
  });

  it('does not resume a delivery already in progress that completes during the drain', async () => {
    const j = new BackgroundJobJournal(journalFile());
    const b = new BackgroundDelegates({ journal: j });
    const started = gate<void>();
    const sent = gate<void>();
    b.start({ key, generation: () => 0 }, { task: 'x', run: async () => 'result' }, async () => {
      started.open();
      await sent.wait;
    });
    await started.wait;
    const pending = b.stopForShutdown();
    sent.open();
    await drainThreadTails(pending);
    expect(j.all()).toEqual([]);
  });

  it('still forgets a deliberate cancellation even if shutdown follows immediately', async () => {
    const j = new BackgroundJobJournal(journalFile());
    const b = new BackgroundDelegates({ journal: j });
    const finish = gate<string>();
    const deliver = vi.fn(async () => {});
    b.start({ key, generation: () => 0 }, { task: 'x', run: () => finish.wait }, deliver);
    b.abortThread(key);
    const pending = b.stopForShutdown();
    finish.open('late result');
    await drainThreadTails(pending);
    expect(j.all()).toEqual([]);
    expect(deliver).not.toHaveBeenCalled();
  });
});
