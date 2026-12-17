/**
 * PA_BENCH_ORQUESTA=1 npx --no-install vitest run test/orchestrator-bench.test.ts
 *
 * Capacidad del núcleo (hasta 32), NO de delegate (2–8 pasos, 2 simultáneos).
 * Mismo lote por perfil. Reloj virtual: CPU compartida en serie + espera en
 * paralelo. Son ms del modelo de carga, no latencias de un proveedor o del PC.
 */
import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { estimateTokens } from '../src/core/history.js';
import { poolRunner, runOrchestration } from '../src/core/orchestrator.js';
import { verifyReceipts } from '../src/core/receipt-chain.js';
import { SubagentPool } from '../src/core/subagent.js';
import { createSubagentDeps } from '../src/core/subagent-runner.js';

const limits = [1, 2, 4, 6, 8, 10];
const full = process.env.PA_BENCH_ORQUESTA === '1';
const runs = full ? 40 : 1;
const plan = Array.from({ length: 30 }, (_, i) => ({
  id: String(i),
  title: `Nota ${i}`,
  task: `Suma: ${i + 11} + ${2 * i + 2}`,
  contract: { mustContain: ['Total:'] },
  budgetToolCalls: 0,
  tools: [],
}));

function percentile(data: number[], p: number) {
  return data.toSorted((a, b) => a - b)[Math.ceil(data.length * p) - 1];
}

it.each(['mixto', 'cpu'])('capacidad del controlador · %s (ms simulados)', async (mode) => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const rows = [];
  try {
    for (const workers of limits) {
      const elapsed: number[] = [];
      const queued: number[] = [];
      const contention: number[] = [];
      let active = 0;
      let peak = 0;
      let tokens = 0;
      let correct = 0;
      for (let round = 0; round < runs; round++) {
        const start = Date.now();
        let free = start;
        const deps = createSubagentDeps({
          parentTools: () => [],
          makeChild: async (spec) => ({
            abort: () => {},
            run: async (prompt) => {
              if (spec.toolset.length || spec.approve || spec.maxToolCalls) throw Error('Efectos');
              const sum = /Tarea: Suma: (\d+) \+ (\d+)/.exec(prompt);
              if (!sum) throw Error('Petición distinta al corpus');
              peak = Math.max(peak, ++active);
              const now = Date.now();
              const seed = Number(sum[1]) * 19 + round * 13;
              const cpu = (mode === 'cpu' ? 7 : 2) + (seed % 3);
              const io = mode === 'cpu' ? 1 + (seed % 4) : 8 + (seed % 17) + (round % 5);
              queued.push(now - start);
              contention.push(Math.max(0, free - now));
              free = Math.max(free, now) + cpu;
              await new Promise((resolve) => setTimeout(resolve, free - now + io));
              active--;
              const text = `Total: ${Number(sum[1]) + Number(sum[2])}`;
              for (const content of [prompt, text]) {
                tokens += estimateTokens({ role: 'user', content, timestamp: 0 });
              }
              return { text, toolCalls: 0 };
            },
          }),
        });
        const pool = new SubagentPool(deps, { maxConcurrent: workers });
        const pending = runOrchestration(plan, poolRunner(pool), {
          budget: { maxToolCalls: 0, maxConcurrent: workers },
        });
        await vi.advanceTimersByTimeAsync(0);
        await vi.runAllTimersAsync();
        const result = await pending;
        elapsed.push(Date.now() - start);
        correct += result.outcomes.filter(
          (o, i) => o.id === String(i) && o.status === 'done' && o.text === `Total: ${3 * i + 13}`,
        ).length;
        expect(verifyReceipts(result.receipts).ok).toBe(true);
        expect(result.spentToolCalls).toBe(0);
        expect(pool.load).toEqual({ active: 0, queued: 0 });
      }
      expect(peak).toBe(workers);
      expect(active).toBe(0);
      expect(queued).toHaveLength(plan.length * runs);
      expect(correct).toBe(plan.length * runs);
      rows.push({
        workers,
        correct,
        errors: queued.length - correct,
        estimatedTokensPerBatch: tokens / runs,
        batchP50: percentile(elapsed, 0.5),
        batchP95: percentile(elapsed, 0.95),
        dispatchWaitP95: percentile(queued, 0.95),
        cpuWaitP95: percentile(contention, 0.95),
      });
    }
    expect(new Set(rows.map((r) => r.estimatedTokensPerBatch)).size).toBe(1);
    if (full) console.table(rows);
  } finally {
    vi.useRealTimers();
  }
});

// El orden de presentación no tiene por qué ser el topológico. Permutarlo
// evita esconder el fallo que solo aparece al pedir el informe ANTES de sus fuentes.
function orders(ids: string[]): string[][] {
  return ids.length
    ? ids.flatMap((id, i) => orders(ids.filter((_, n) => n !== i)).map((tail) => [id, ...tail]))
    : [[]];
}

const done = 'done';
const blocked = 'skipped-dependency';
const stopped = 'skipped-aborted';
const scenarios: Record<string, Record<string, string>> = {
  normal: { a: done, b: done, c: done, z: done },
  muerte: { a: 'failed', b: blocked, c: blocked, z: done },
  contrato: { a: 'failed', b: blocked, c: blocked, z: done },
  opcional: { a: 'failed', b: done, c: done, z: done },
  agotado: { a: 'skipped-budget', b: blocked, c: blocked, z: done },
  devuelto: { a: done, b: done, c: done, z: done },
  stop: { a: stopped, b: stopped, c: stopped, z: stopped },
};

it.each(Object.entries(scenarios))(
  'control · %s: 24 órdenes × 6 límites',
  async (scenario, expected) => {
    let correct = 0;
    for (const workers of limits) {
      for (const ids of orders(['a', 'b', 'c', 'z'])) {
        const tasks = ids.map((id) => {
          const dependency =
            id === 'c'
              ? 'b'
              : id === 'b'
                ? 'a'
                : id === 'a' && scenario === 'agotado'
                  ? 'z'
                  : undefined;
          return {
            id,
            title: id,
            task: id,
            tools: [],
            budgetToolCalls: 1,
            ...(dependency ? { dependsOn: [dependency] } : {}),
            ...(id === 'a' && scenario === 'opcional' ? { optional: true } : {}),
            ...(id === 'a' && scenario === 'contrato'
              ? { contract: { mustContain: ['total'] } }
              : {}),
          };
        });
        const starts: string[] = [];
        const pool = new SubagentPool(
          {
            run: async ({ task }) => {
              const id = task.slice(0, 1);
              starts.push(id);
              if (id === 'a' && (scenario === 'muerte' || scenario === 'opcional'))
                throw Error('Sin resultado');
              return { text: `Nota ${id}`, toolCalls: scenario === 'agotado' ? 1 : 0 };
            },
          },
          { maxConcurrent: workers },
        );
        const maxToolCalls = scenario === 'devuelto' || scenario === 'agotado' ? 1 : 8;
        const pending = runOrchestration(tasks, poolRunner(pool), {
          budget: { maxConcurrent: workers, maxToolCalls },
          signal: scenario === 'stop' ? AbortSignal.abort() : undefined,
        });
        // Los hijos de este banco son síncronos salvo microtareas. Si pasa
        // el turno sin resolverse, el plan se ha quedado sin quien lo despierte.
        const result = await Promise.race([pending, setImmediate().then(() => null)]);
        if (
          result &&
          result.outcomes.length === ids.length &&
          result.outcomes.every(
            (o, i) =>
              o.id === ids[i] &&
              o.status === expected[o.id] &&
              o.text === (o.status === done ? `Nota ${o.id}` : ''),
          ) &&
          starts.every((id) => !expected[id]?.startsWith('skipped')) &&
          verifyReceipts(result.receipts).ok &&
          result.spentToolCalls <= maxToolCalls
        )
          correct++;
      }
    }
    expect(correct).toBe(24 * limits.length);
  },
);
