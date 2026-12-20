import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { type OrchestratedTask, poolRunner, runOrchestration } from '../src/core/orchestrator.js';
import { verifyReceipts } from '../src/core/receipt-chain.js';
import {
  type SubagentBudget,
  SubagentPool,
  type SubagentRunRequest,
} from '../src/core/subagent.js';
import { createDelegateTool } from '../src/tools/delegate.js';

function step(id: string, dependency?: string): OrchestratedTask {
  return { id, title: id, task: id, tools: [], ...(dependency ? { dependsOn: [dependency] } : {}) };
}

describe('controlador: no confirmar sin la cadena completa de requisitos', () => {
  it('delegate: un informe en orden inverso no se inventa el resultado de una lectura fallida', async () => {
    const started: string[] = [];
    const pool = new SubagentPool({
      run: async ({ task }) => {
        const name = task.split('\n')[0] ?? '';
        started.push(name);
        if (name === 'lectura') return { text: 'Sin cifra', toolCalls: 0 };
        return { text: name === 'control' ? 'Nota válida' : 'Informe inventado', toolCalls: 0 };
      },
    });
    const tool = createDelegateTool(pool, () => 0);
    const result = await tool.execute('prueba', {
      task: 'Contrastar dos notas',
      tools: [],
      plan: [
        step('informe', 'resumen'),
        step('resumen', 'lectura'),
        { ...step('lectura'), contrato: { menciones: ['total'] }, reintentos: 0 },
        step('control'),
      ],
    });
    expect(started.sort()).toEqual(['control', 'lectura']);
    expect(result.details.orchestration).toMatchObject({
      status: 'partial',
      done: 1,
      outcomes: [
        { id: 'informe', status: 'skipped-dependency', attempts: 0 },
        { id: 'resumen', status: 'skipped-dependency', attempts: 0 },
        { id: 'lectura', status: 'failed', contractOk: false },
        { id: 'control', status: 'done' },
      ],
    });
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(text).toContain('Nota válida');
    expect(text).toContain('Depende de «resumen»');
    expect(text).not.toContain('Informe inventado');
  });

  it('cierra una cadena al revés sin presupuesto y sin esperar una señal que no llegará', async () => {
    const plan = [step('d', 'c'), step('c', 'b'), step('b', 'a'), step('a')];
    const pending = runOrchestration(plan, async () => ({ text: 'no debe arrancar' }), {
      budget: { maxToolCalls: 0 },
    });
    // Sin hijos activos no hay motivo para esperar ni un turno del bucle de eventos.
    const result = await Promise.race([pending, setImmediate().then(() => null)]);
    expect(result?.outcomes.map((o) => o.status)).toEqual([
      'skipped-dependency',
      'skipped-dependency',
      'skipped-dependency',
      'skipped-budget',
    ]);
    expect(result?.synthesis).toContain('Sin presupuesto');
    expect(result?.status).toBe('failed');
  });

  it('una reserva no es gasto: espera la devolución sin bloquear los trabajos gratuitos', async () => {
    const started: string[] = [];
    const result = await runOrchestration(
      [{ ...step('a'), budgetToolCalls: 2 }, step('b'), { ...step('c'), budgetToolCalls: 0 }],
      async ({ task }) => {
        started.push(task.id);
        return { text: task.id, toolCalls: task.id === 'c' ? 0 : 1 };
      },
      { budget: { maxToolCalls: 2, maxConcurrent: 2 } },
    );
    expect(started).toEqual(['a', 'c', 'b']);
    expect(result.status).toBe('done');
    expect(result.outcomes.map((o) => o.allocatedToolCalls)).toEqual([2, 1, 0]);
    expect(result.spentToolCalls).toBe(2);
    expect(verifyReceipts(result.receipts).ok).toBe(true);
  });

  it('un /stop entre terminar y aceptar el resultado impide usarlo o aprender de él', async () => {
    const stop = new AbortController();
    const pool = new SubagentPool({
      run: async () => ({
        text: 'Resultado tardío',
        toolCalls: 1,
        steps: [{ tool: 'read', action: '', ok: true }],
      }),
    });
    pool.onFinish(() => stop.abort());
    const result = await runOrchestration([step('a'), step('b', 'a')], poolRunner(pool), {
      budget: { maxToolCalls: 2 },
      signal: stop.signal,
    });
    expect(result.outcomes.map((o) => o.status)).toEqual(['skipped-aborted', 'skipped-aborted']);
    expect(result.synthesis).not.toContain('Resultado tardío');
    expect(result.steps).toEqual([]);
    expect(result.spentToolCalls).toBe(1);
    expect(pool.list()).toHaveLength(1);
  });

  it('si el ejecutor cierra al vencer, admite el control independiente aún vigente', async () => {
    vi.useFakeTimers();
    try {
      const starts: string[] = [];
      const pool = new SubagentPool(
        {
          run: async ({ task, budget }: SubagentRunRequest) => {
            const { signal } = budget as SubagentBudget;
            starts.push(task.split('\n')[0] ?? '');
            if (task.startsWith('lenta')) {
              await new Promise<void>((resolve) =>
                signal.addEventListener('abort', () => resolve(), { once: true }),
              );
              return { text: 'Dato tardío', toolCalls: 0 };
            }
            return { text: 'Dato confirmado', toolCalls: 0 };
          },
        },
        { maxConcurrent: 1, maxQueued: 1, timeoutMs: 50 },
      );
      const pending = runOrchestration(
        [
          { ...step('lenta'), timeoutMs: 20 },
          step('control'),
          step('sobrante'),
          step('informe', 'lenta'),
        ],
        poolRunner(pool),
        { budget: { maxToolCalls: 8, maxConcurrent: 3 } },
      );
      await vi.advanceTimersByTimeAsync(51);
      const result = await pending;
      expect(starts).toEqual(['lenta', 'control']);
      expect(result.status).toBe('partial');
      expect(result.outcomes.map((o) => o.status)).toEqual([
        'failed',
        'done',
        'failed',
        'skipped-dependency',
      ]);
      expect(result.synthesis).toContain('Dato confirmado');
      expect(result.synthesis).not.toContain('Dato tardío');
      expect(result.synthesis).toContain('Tiempo agotado');
      expect(result.synthesis).toContain('Cola de subagentes llena');
      expect(pool.load).toEqual({ active: 0, queued: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('si el ejecutor ignora el corte, retiene su plaza y descarta el resultado tardío', async () => {
    vi.useFakeTimers();
    try {
      const starts: string[] = [];
      const late = Promise.withResolvers<{ text: string; toolCalls: number }>();
      const pool = new SubagentPool(
        {
          run: async ({ task }) => {
            starts.push(task.split('\n')[0] ?? '');
            return late.promise;
          },
        },
        { maxConcurrent: 1, maxQueued: 1, timeoutMs: 50 },
      );
      const pending = runOrchestration(
        [{ ...step('lenta'), timeoutMs: 20 }, step('control')],
        poolRunner(pool),
        { budget: { maxToolCalls: 8, maxConcurrent: 2 } },
      );
      await vi.advanceTimersByTimeAsync(21);
      expect(pool.load).toEqual({ active: 1, queued: 1 });
      expect(pool.list().filter((entry) => entry.draining)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(30);
      const result = await pending;
      expect(starts).toEqual(['lenta']);
      expect(result.outcomes.map((outcome) => outcome.status)).toEqual(['failed', 'failed']);
      expect(result.synthesis).toContain('en la cola de subagentes');
      expect(pool.load).toEqual({ active: 1, queued: 0 });

      late.resolve({ text: 'Dato tardío', toolCalls: 0 });
      await vi.advanceTimersByTimeAsync(0);
      expect(pool.load).toEqual({ active: 0, queued: 0 });
      expect(pool.list().filter((entry) => entry.draining)).toHaveLength(0);
      expect(starts).toEqual(['lenta']);
      expect(result.synthesis).not.toContain('Dato tardío');
      expect(pool.list().some((entry) => entry.resultExcerpt?.includes('Dato tardío'))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
