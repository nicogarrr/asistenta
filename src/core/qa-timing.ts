import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import { isQaInbox } from '../channels/qa-origin.js';
import type { Inbound } from '../channels/types.js';

type Kind = 'model' | 'tool';

/** All four buckets are disjoint; their sum is the measured agent wall time. */
export class QaTurnClock {
  readonly #active = { model: 0, tool: 0 };
  readonly #counts = { model: 0, tool: 0 };
  readonly #buckets = [0, 0, 0, 0];
  readonly #now: () => number;
  readonly #started: number;
  #last: number;
  #firstAssistantTextMs: number | null = null;
  #firstToolStartMs: number | null = null;
  #sealed = false;

  constructor(now = () => performance.now()) {
    this.#now = now;
    this.#started = this.#last = now();
  }

  #sample(): void {
    const now = this.#now();
    const bucket = Number(this.#active.model > 0) + 2 * Number(this.#active.tool > 0);
    this.#buckets[bucket] = (this.#buckets[bucket] ?? 0) + Math.max(0, now - this.#last);
    this.#last = now;
  }

  start(kind: Kind): () => void {
    if (this.#sealed) return () => {};
    this.#sample();
    if (kind === 'tool' && this.#firstToolStartMs === null) {
      this.#firstToolStartMs = Math.max(0, this.#last - this.#started);
    }
    this.#active[kind]++;
    this.#counts[kind]++;
    let done = false;
    return () => {
      if (done || this.#sealed) return;
      done = true;
      this.#sample();
      this.#active[kind]--;
    };
  }

  // The caller has identified a non-blank assistant text delta. Store only time.
  noteAssistantText(): void {
    if (this.#sealed || this.#firstAssistantTextMs !== null) return;
    this.#firstAssistantTextMs = Math.max(0, this.#now() - this.#started);
  }

  finish() {
    if (!this.#sealed) this.#sample();
    this.#sealed = true;
    const [otherMs = 0, modelOnlyMs = 0, toolOnlyMs = 0, overlapMs = 0] = this.#buckets;
    return {
      agentMs: otherMs + modelOnlyMs + toolOnlyMs + overlapMs,
      otherMs,
      modelOnlyMs,
      toolOnlyMs,
      overlapMs,
      modelStreams: this.#counts.model,
      toolCalls: this.#counts.tool,
      openModelStreams: this.#active.model,
      openToolCalls: this.#active.tool,
      firstAssistantTextMs: this.#firstAssistantTextMs,
      firstToolStartMs: this.#firstToolStartMs,
    };
  }
}

const clocks = new AsyncLocalStorage<QaTurnClock>();
export const currentQaClock = () => clocks.getStore();

export async function measureQaTurn<T>(
  inbound: Inbound | undefined,
  run: () => Promise<T>,
  publish: (data: ReturnType<QaTurnClock['finish']>) => void,
  env: NodeJS.ProcessEnv = process.env,
): Promise<T> {
  if (env.PA_QA_CHANNEL !== '1' || env.PA_QA_TIMING !== '1' || !isQaInbox(inbound)) return run();
  const clock = new QaTurnClock();
  try {
    return await clocks.run(clock, run);
  } finally {
    try {
      publish(clock.finish());
    } catch {
      // Observability must not mask the original outcome.
    }
  }
}

/** Observes final stream settlement without consuming it or inspecting the message. */
export function observeQaModel<T extends { result(): Promise<unknown> }>(start: () => T): T {
  const clock = currentQaClock();
  if (!clock) return start();
  const end = clock.start('model');
  let stream: T;
  try {
    stream = start();
  } catch (err) {
    end();
    throw err;
  }
  try {
    void stream.result().then(end, end);
  } catch {
    // Missing timing is not a reason to interfere with the consumer.
  }
  return stream;
}
