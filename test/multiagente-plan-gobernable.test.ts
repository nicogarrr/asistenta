import { describe, expect, it } from 'vitest';
import {
  isRetryableSubagentError,
  type OrchestrationRunner,
  poolRunner,
  runOrchestration,
} from '../src/core/orchestrator.js';
import { verifyReceipts } from '../src/core/receipt-chain.js';
import {
  type SubagentBudget,
  SubagentPool,
  type SubagentRunRequest,
} from '../src/core/subagent.js';
import { createDelegateTool } from '../src/tools/delegate.js';

/**
 * Plan multiagente gobernable (2026-12-13): el presupuesto se impone al hijo
 * y el gasto real libera fondo, el reparto sin presupuesto propio es
 * equitativo, los fallos transitorios se reintentan acotados, el texto vacío
 * no cuenta como hecho y los hijos del plan se ven en el registro con dueño.
 */

describe('poolRunner: presupuesto impuesto y gasto real', () => {
  it('la asignación es el techo del hijo, no el del pool, y el gasto vuelve', async () => {
    const seen: SubagentRunRequest[] = [];
    const pool = new SubagentPool(
      {
        run: async (req) => {
          seen.push(req);
          return { text: `ok ${req.task.slice(0, 1)}`, toolCalls: 2 };
        },
      },
      { maxToolCalls: 25 },
    );
    const result = await runOrchestration(
      [
        { id: 'a', title: 'A', task: 'a', budgetToolCalls: 10 },
        { id: 'b', title: 'B', task: 'b', budgetToolCalls: 10 },
      ],
      poolRunner(pool, 0, { owner: 'chat1' }),
      { budget: { maxToolCalls: 15, maxConcurrent: 1 } },
    );
    // Antes: b solo recibía 5 (se cargaba la asignación entera de a) y su
    // techo real era 25. Ahora a gasta 2 de 10, libera 8 y b recibe sus 10.
    expect(result.status).toBe('done');
    expect(result.spentToolCalls).toBe(4);
    expect(seen.map((r) => (r.budget as SubagentBudget).maxToolCalls)).toEqual([10, 10]);
    expect(result.outcomes.map((o) => o.allocatedToolCalls)).toEqual([10, 10]);
    // Hijos visibles para su dueño con etiqueta; invisibles para otro chat.
    expect(pool.list('chat1').map((e) => e.label)).toEqual(['A', 'B']);
    expect(pool.list('chat2')).toEqual([]);
    expect(result.outcomes[0]?.childId).toBe(pool.list('chat1')[0]?.id);
  });

  it('un hijo que supera su asignación falla aunque quepa en el techo del pool', async () => {
    const pool = new SubagentPool(
      { run: async () => ({ text: 'ok', toolCalls: 9 }) },
      { maxToolCalls: 25 },
    );
    const result = await runOrchestration(
      [{ id: 'a', title: 'A', task: 'a', budgetToolCalls: 5 }],
      poolRunner(pool),
      { budget: { maxToolCalls: 20 } },
    );
    expect(result.outcomes[0]?.status).toBe('failed');
    expect(result.outcomes[0]?.error).toMatch(/supero el limite de 5/);
    expect(result.outcomes[0]?.attempts).toBe(1); // no reintentable
  });

  it('dependencias y contexto del padre viajan acotados por contexto, no en la tarea', async () => {
    const seen: SubagentRunRequest[] = [];
    const pool = new SubagentPool({
      run: async (req) => {
        seen.push(req);
        return { text: req.task.startsWith('informe') ? 'final' : 'x'.repeat(6000), toolCalls: 1 };
      },
    });
    const result = await runOrchestration(
      [
        { id: 'fuentes', title: 'Fuentes', task: 'busca' },
        { id: 'informe', title: 'Informe', task: 'informe', dependsOn: ['fuentes'] },
      ],
      poolRunner(pool, 0, { contexto: 'precio ya comprobado: 10 €' }),
      { budget: { maxToolCalls: 20, maxConcurrent: 1 } },
    );
    expect(result.status).toBe('done');
    const informe = seen[1];
    expect(informe?.task).not.toContain('xxxx');
    expect(informe?.contexto).toContain('precio ya comprobado: 10 €');
    expect(informe?.contexto).toContain('Resultado de «fuentes»');
    expect(informe?.contexto?.length).toBeLessThanOrEqual(4000);
    expect(informe?.contexto).toMatch(/caracteres de contexto omitidos/);
  });

  it('timeout por subtarea corta al hijo y se clasifica reintentable', async () => {
    const pool = new SubagentPool(
      { run: async () => new Promise(() => {}) },
      { timeoutMs: 60_000 },
    );
    const runner = poolRunner(pool);
    const out = await runner({
      task: { id: 'a', title: 'A', task: 'a', timeoutMs: 20 },
      budgetToolCalls: 5,
      context: {},
      attempt: 1,
    });
    expect(out.error).toMatch(/Tiempo agotado/);
    expect(out.retryable).toBe(true);
  });
});

describe('reparto equitativo sin presupuesto propio', () => {
  it('la primera subtarea no se queda todo el fondo', async () => {
    const allocations: number[] = [];
    const runner: OrchestrationRunner = async ({ budgetToolCalls }) => {
      allocations.push(budgetToolCalls);
      return { text: 'ok', toolCalls: budgetToolCalls };
    };
    const result = await runOrchestration(
      [
        { id: 'a', title: 'A', task: 'a' },
        { id: 'b', title: 'B', task: 'b' },
        { id: 'c', title: 'C', task: 'c' },
      ],
      runner,
      { budget: { maxToolCalls: 30, maxConcurrent: 3 } },
    );
    expect(allocations).toEqual([10, 10, 10]);
    expect(result.status).toBe('done');
    expect(result.spentToolCalls).toBe(30);
  });
});

describe('reintentos acotados', () => {
  it('fallo transitorio se reintenta con el error anterior y queda en recibos', async () => {
    const attempts: Array<{ attempt: number; previousError?: string }> = [];
    const runner: OrchestrationRunner = async ({ attempt, previousError }) => {
      attempts.push({ attempt, ...(previousError ? { previousError } : {}) });
      return attempt === 1
        ? { text: '', error: 'sin red', toolCalls: 3, retryable: true }
        : { text: 'ok a la segunda', toolCalls: 2 };
    };
    const result = await runOrchestration(
      [{ id: 'a', title: 'A', task: 'a', budgetToolCalls: 10, maxRetries: 1 }],
      runner,
      { budget: { maxToolCalls: 20 } },
    );
    expect(result.status).toBe('done');
    expect(attempts).toEqual([{ attempt: 1 }, { attempt: 2, previousError: 'sin red' }]);
    expect(result.outcomes[0]).toMatchObject({ attempts: 2, spentToolCalls: 5 });
    expect(result.synthesis).toContain('2 intentos');
    expect(result.receipts.some((r) => r.kind === 'subtask-retry')).toBe(true);
    expect(verifyReceipts(result.receipts)).toEqual({ ok: true });
  });

  it('fallo no marcado transitorio no se reintenta; sin fondo tampoco', async () => {
    let calls = 0;
    const hard: OrchestrationRunner = async () => {
      calls++;
      return { text: '', error: 'permiso denegado', toolCalls: 1 };
    };
    const r1 = await runOrchestration([{ id: 'a', title: 'A', task: 'a', maxRetries: 2 }], hard, {
      budget: { maxToolCalls: 20 },
    });
    expect(calls).toBe(1);
    expect(r1.outcomes[0]?.attempts).toBe(1);

    const hungry: OrchestrationRunner = async () => ({
      text: '',
      error: 'timeout',
      toolCalls: 10,
      retryable: true,
    });
    const r2 = await runOrchestration(
      [{ id: 'a', title: 'A', task: 'a', budgetToolCalls: 10, maxRetries: 2 }],
      hungry,
      { budget: { maxToolCalls: 10 } },
    );
    expect(r2.outcomes[0]?.attempts).toBe(1);
    expect(r2.outcomes[0]?.error).toMatch(/Sin presupuesto para reintentar/);
    expect(r2.spentToolCalls).toBe(10);
  });

  it('clasificación: transitorio sí, contrato no', () => {
    for (const m of [
      'Tiempo agotado (timeout) tras 300000 ms esperando al subagente.',
      'fetch failed: ECONNRESET',
      '429 Too Many Requests',
      'El proveedor devolvió 503',
      'Cola de subagentes llena (2 en marcha, 8 en espera)',
    ]) {
      expect(isRetryableSubagentError(m), m).toBe(true);
    }
    for (const m of [
      'Subagente cerrado por quien lo delegó; su resultado se descarta.',
      'Tarea delegada cancelada: se paró el turno que la pidió.',
      'El subagente hizo 9 llamadas a herramientas y supero el limite de 5.',
      'Rol de subagente desconocido: mago.',
    ]) {
      expect(isRetryableSubagentError(m), m).toBe(false);
    }
  });
});

describe('texto vacío no es hecho', () => {
  it('vacío sin error falla, la dependiente se salta y la síntesis lo dice', async () => {
    const runner: OrchestrationRunner = async ({ task }) =>
      task.id === 'a' ? { text: '   ', toolCalls: 1 } : { text: 'ok', toolCalls: 1 };
    const result = await runOrchestration(
      [
        { id: 'a', title: 'A', task: 'a' },
        { id: 'b', title: 'B', task: 'b', dependsOn: ['a'] },
      ],
      runner,
      { budget: { maxToolCalls: 20 } },
    );
    expect(result.outcomes[0]?.status).toBe('failed');
    expect(result.outcomes[0]?.error).toMatch(/sin devolver ninguna respuesta/);
    expect(result.outcomes[1]?.status).toBe('skipped-dependency');
    expect(result.status).toBe('failed');
  });

  it('vacío con reintento permitido se recupera', async () => {
    const runner: OrchestrationRunner = async ({ attempt }) =>
      attempt === 1 ? { text: '', toolCalls: 1 } : { text: 'ahora sí', toolCalls: 1 };
    const result = await runOrchestration(
      [{ id: 'a', title: 'A', task: 'a', maxRetries: 1 }],
      runner,
      { budget: { maxToolCalls: 20 } },
    );
    expect(result.status).toBe('done');
    expect(result.outcomes[0]?.attempts).toBe(2);
  });
});

describe('validación del plan', () => {
  const runner: OrchestrationRunner = async () => ({ text: 'ok' });
  it('rechaza título vacío, dependencia repetida y reintentos fuera de rango', async () => {
    await expect(
      runOrchestration([{ id: 'a', title: ' ', task: 'a' }], runner, {
        budget: { maxToolCalls: 5 },
      }),
    ).rejects.toThrow(/título/);
    await expect(
      runOrchestration(
        [
          { id: 'a', title: 'A', task: 'a' },
          { id: 'b', title: 'B', task: 'b', dependsOn: ['a', 'a'] },
        ],
        runner,
        { budget: { maxToolCalls: 5 } },
      ),
    ).rejects.toThrow(/repite una dependencia/);
    await expect(
      runOrchestration([{ id: 'a', title: 'A', task: 'a', maxRetries: 9 }], runner, {
        budget: { maxToolCalls: 5 },
      }),
    ).rejects.toThrow(/reintentos/);
  });
});

describe('tool delegate con plan: gobernable de extremo a extremo', () => {
  it('dueño, contexto, herramientas del hilo, gasto real y outcomes en details', async () => {
    const seen: SubagentRunRequest[] = [];
    let calls = 0;
    const pool = new SubagentPool({
      run: async (req) => {
        seen.push(req);
        calls++;
        // La primera subtarea falla por red una vez: el plan la reintenta solo.
        if (calls === 1) return { text: '', error: 'sin red', toolCalls: 1 };
        return { text: `hallazgo ${calls}`, toolCalls: 1 };
      },
    });
    const parentTools = () => [];
    const tool = createDelegateTool(pool, () => 0, { parentTools, owner: 'chat1' });
    const res = await tool.execute('p1', {
      task: 'Informe',
      contexto: 'precio ya comprobado: 10 €',
      budgetToolCalls: 25,
      plan: [
        { id: 'fuentes', title: 'Buscar fuentes', task: 'busca fuentes', budgetToolCalls: 10 },
        {
          id: 'informe',
          title: 'Redactar informe',
          task: 'redacta',
          dependsOn: ['fuentes'],
          budgetToolCalls: 5,
        },
      ],
    } as never);
    expect(res.details.error).toBeUndefined();
    expect(res.details.orchestration).toMatchObject({
      status: 'done',
      spentToolCalls: 3, // 1 del intento fallido + 1 + 1, no las asignaciones
      outcomes: [
        { id: 'fuentes', status: 'done', attempts: 2, spentToolCalls: 2 },
        { id: 'informe', status: 'done', attempts: 1, spentToolCalls: 1 },
      ],
    });
    // Contexto del padre y de la dependencia llegan acotados al hijo final.
    const informe = seen[seen.length - 1];
    expect(informe?.contexto).toContain('precio ya comprobado: 10 €');
    expect(informe?.contexto).toContain('Resultado de «fuentes»');
    // Herramientas del hilo (no las del proceso) y sin approve heredado.
    const ctx = informe?.context as { parentTools?: unknown; approve?: unknown; owner?: string };
    expect(ctx.parentTools).toBe(parentTools);
    expect(ctx.approve).toBeUndefined();
    expect(ctx.owner).toBe('chat1');
    // Registro: el dueño ve los hijos del plan por su etiqueta.
    expect(pool.list('chat1').map((e) => e.label)).toEqual([
      'Buscar fuentes',
      'Buscar fuentes',
      'Redactar informe',
    ]);
    expect(pool.list('chat2')).toEqual([]);
  });
});
