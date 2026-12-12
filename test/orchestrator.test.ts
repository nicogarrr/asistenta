import { describe, expect, it } from 'vitest';
import {
  type OrchestratedTask,
  type OrchestrationRunner,
  runOrchestration,
} from '../src/core/orchestrator.js';
import { verifyReceipts } from '../src/core/receipt-chain.js';
import { SubagentPool } from '../src/core/subagent.js';
import { createDelegateTool } from '../src/tools/delegate.js';

const PLAN: OrchestratedTask[] = [
  { id: 'fuentes', title: 'Buscar fuentes', task: 'Busca fuentes', budgetToolCalls: 10 },
  { id: 'datos', title: 'Recoger datos', task: 'Recoge datos', budgetToolCalls: 10 },
  {
    id: 'informe',
    title: 'Redactar informe',
    task: 'Redacta con lo anterior',
    dependsOn: ['fuentes', 'datos'],
    budgetToolCalls: 5,
  },
];

describe('orquestación multiagente', () => {
  it('respeta dependencias, pasa contexto y sintetiza en orden del plan', async () => {
    const order: string[] = [];
    const runner: OrchestrationRunner = async ({ task, context }) => {
      order.push(task.id);
      if (task.id === 'informe') {
        expect(Object.keys(context).sort()).toEqual(['datos', 'fuentes']);
        return { text: 'Informe final', toolCalls: 2 };
      }
      return { text: `Resultado de ${task.id}`, toolCalls: 3 };
    };

    const result = await runOrchestration(PLAN, runner, { budget: { maxToolCalls: 25 } });
    expect(result.status).toBe('done');
    expect(order.indexOf('informe')).toBe(2);
    expect(result.spentToolCalls).toBe(8);
    expect(result.synthesis).toContain('## Buscar fuentes (hecha)');
    expect(result.synthesis.indexOf('Buscar fuentes')).toBeLessThan(
      result.synthesis.indexOf('Redactar informe'),
    );
    expect(result.synthesis).toContain('3/3 subtareas hechas');
    expect(verifyReceipts(result.receipts)).toEqual({ ok: true });
  });

  it('el presupuesto total manda: lo que no cabe se salta y consta', async () => {
    const runner: OrchestrationRunner = async ({ task }) => ({
      text: `ok ${task.id}`,
      toolCalls: 10,
    });
    const result = await runOrchestration(PLAN, runner, {
      budget: { maxToolCalls: 15, maxConcurrent: 1 },
    });
    expect(result.spentToolCalls).toBeLessThanOrEqual(15);
    const byId = new Map(result.outcomes.map((o) => [o.id, o]));
    expect(byId.get('fuentes')?.status).toBe('done');
    // datos solo recibe los 5 que quedan; informe ya no cabe.
    expect(byId.get('datos')?.allocatedToolCalls).toBe(5);
    expect(byId.get('informe')?.status).toBe('skipped-budget');
    expect(result.status).toBe('partial');
    expect(result.synthesis).toContain('saltada (sin presupuesto)');
  });

  it('si una dependencia falla, la dependiente se salta salvo que sea opcional', async () => {
    const runner: OrchestrationRunner = async ({ task }) =>
      task.id === 'fuentes'
        ? { text: '', error: 'sin red', toolCalls: 1 }
        : { text: `ok ${task.id}`, toolCalls: 1 };

    const result = await runOrchestration(PLAN, runner, { budget: { maxToolCalls: 25 } });
    const byId = new Map(result.outcomes.map((o) => [o.id, o]));
    expect(byId.get('fuentes')?.status).toBe('failed');
    expect(byId.get('informe')?.status).toBe('skipped-dependency');
    expect(result.status).toBe('partial');

    const optionalPlan = PLAN.map((t) => (t.id === 'fuentes' ? { ...t, optional: true } : t));
    const second = await runOrchestration(optionalPlan, runner, { budget: { maxToolCalls: 25 } });
    expect(second.outcomes.find((o) => o.id === 'informe')?.status).toBe('done');
  });

  it('rechaza planes con ciclos, dependencias fantasma o ids repetidos', async () => {
    const runner: OrchestrationRunner = async () => ({ text: 'ok' });
    await expect(
      runOrchestration(
        [
          { id: 'a', title: 'A', task: 'a', dependsOn: ['b'] },
          { id: 'b', title: 'B', task: 'b', dependsOn: ['a'] },
        ],
        runner,
        { budget: { maxToolCalls: 10 } },
      ),
    ).rejects.toThrow(/ciclo/);
    await expect(
      runOrchestration([{ id: 'a', title: 'A', task: 'a', dependsOn: ['nope'] }], runner, {
        budget: { maxToolCalls: 10 },
      }),
    ).rejects.toThrow(/no está en el plan/);
    await expect(
      runOrchestration(
        [
          { id: 'a', title: 'A', task: 'a' },
          { id: 'a', title: 'A2', task: 'a2' },
        ],
        runner,
        { budget: { maxToolCalls: 10 } },
      ),
    ).rejects.toThrow(/repetido/);
  });

  it('sin reporte de gasto se carga la asignación entera (fail-closed) y la síntesis deduplica', async () => {
    const runner: OrchestrationRunner = async () => ({ text: 'Párrafo común.\n\nDetalle propio.' });
    const result = await runOrchestration(
      [
        { id: 'a', title: 'A', task: 'a', budgetToolCalls: 4 },
        { id: 'b', title: 'B', task: 'b', budgetToolCalls: 4 },
      ],
      runner,
      { budget: { maxToolCalls: 20, maxConcurrent: 1 } },
    );
    expect(result.spentToolCalls).toBe(8);
    expect(result.synthesis).toContain('repetido de «a»');
  });

  it('la tool delegate ejecuta un plan sobre el pool y devuelve síntesis y recibos', async () => {
    const pool = new SubagentPool(
      {
        run: async ({ task }) => ({
          text: task.includes('Redacta') ? 'Informe final' : 'Hallazgo',
          toolCalls: 1,
        }),
      },
      { timeoutMs: 5_000 },
    );
    const tool = createDelegateTool(pool, () => 0);
    const res = await tool.execute('d1', {
      task: 'Informe completo',
      plan: PLAN,
      budgetToolCalls: 25,
    } as never);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Objetivo: Informe completo');
    expect(text).toContain('Informe final');
    expect(res.details.orchestration).toMatchObject({ status: 'done', subtasks: 3, done: 3 });
    expect(res.details.orchestration?.receiptsHeadHash).toMatch(/^[0-9a-f]{64}$/);
  });
});
