import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import type { AgentRunResult } from '../src/core/agent.js';

const stateDir = mkdtempSync(join(tmpdir(), 'pa-consumo-hijos-'));
const previousState = process.env.PA_STATE_DIR;
process.env.PA_STATE_DIR = stateDir;
const { createDelegateWiring } = await import('../src/core/subagent-wiring.js');
const { dailyBudgetExceeded, recentTurns, recordUsage, usageForSession, usageReport, usageToday } =
  await import('../src/core/usage.js');
const { formatUsageReport, formatTurnList } = await import('../src/core/usage-format.js');
const { budgetBrakeDecision } = await import('../src/core/budget-brake.js');
const { resolveModelCaps } = await import('../src/core/models.js');

const DAY = '2026-12-17';
const FAKE_OWNER = 'test:conversation-a';
const OTHER_OWNER = 'test:conversation-b';
const CONFIG = { model: 'qa-primary', maxToolCalls: 20 } as Config;
const TOKENS = {
  inputTokens: 2_000,
  outputTokens: 500,
  cacheReadTokens: 100,
  cacheWriteTokens: 10,
};

function measured(extra: Partial<AgentRunResult> = {}): AgentRunResult {
  return {
    text: 'Hallazgo de prueba que no debe ir al diario.',
    toolCalls: 0,
    blocked: 0,
    toolErrors: 0,
    stopReason: 'stop',
    attempts: 1,
    error: null,
    steps: [],
    filesWritten: 0,
    ...TOKENS,
    usageByModel: [{ model: CONFIG.model, ...TOKENS }],
    ...extra,
  };
}

function wiring(run: () => Promise<AgentRunResult>, abort = vi.fn()) {
  return createDelegateWiring({
    config: CONFIG,
    parentTools: () => [],
    createAgent: async () => ({ run, abort }),
  });
}

function pendingResult() {
  let settle!: (result: AgentRunResult) => void;
  const promise = new Promise<AgentRunResult>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

beforeEach(() => {
  rmSync(join(stateDir, 'log'), { recursive: true, force: true });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 17, 12));
  vi.stubEnv('PA_PRICE_INPUT_PER_MTOK', '10');
  vi.stubEnv('PA_PRICE_OUTPUT_PER_MTOK', '4');
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('No debe acceder a red.');
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(() => {
  if (previousState === undefined) delete process.env.PA_STATE_DIR;
  else process.env.PA_STATE_DIR = previousState;
  rmSync(stateDir, { recursive: true, force: true });
});

describe('consumo de subagentes de solo lectura', () => {
  it('incluye al hijo y su respaldo una sola vez, separado de los tokens del padre', async () => {
    const fallback = {
      model: 'gpt-4o-mini',
      inputTokens: 300,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    const run = vi.fn(async () =>
      measured({
        attempts: 2,
        inputTokens: TOKENS.inputTokens + fallback.inputTokens,
        outputTokens: TOKENS.outputTokens + fallback.outputTokens,
        usageByModel: [{ model: CONFIG.model, ...TOKENS }, fallback],
      }),
    );
    const { forThread, pool } = wiring(run);
    const listenerA = vi.fn();
    const listenerB = vi.fn();
    pool.onFinish(listenerA);
    pool.onFinish(listenerB);
    const tool = forThread(() => [], undefined, undefined, FAKE_OWNER);
    const result = await tool.execute('1', { task: 'Instrucción privada de prueba.' });
    const id = pool.list(FAKE_OWNER)[0]?.id ?? '';
    expect(await pool.wait(id, FAKE_OWNER)).toMatchObject({
      text: expect.stringContaining('Hallazgo'),
    });
    await tool.execute('2', { accion: 'listar' });
    await tool.execute('3', { accion: 'parte' });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('Hallazgo') });
    expect(run).toHaveBeenCalledTimes(1);
    expect(listenerA).toHaveBeenCalledTimes(1);
    expect(listenerB).toHaveBeenCalledTimes(1);

    // El turno del padre se contabiliza aparte, como hace daemon/run-turn.
    recordUsage({
      sessionId: FAKE_OWNER,
      model: CONFIG.model,
      inputTokens: 400,
      outputTokens: 100,
      kind: 'turn',
      priceOverrides: true,
    });
    expect(usageForSession(FAKE_OWNER)).toMatchObject({
      inputTokens: 2_700,
      outputTokens: 620,
      cacheReadTokens: 100,
      cacheWriteTokens: 10,
      totalTokens: 3_430,
      calls: 3,
    });
    expect(usageForSession(OTHER_OWNER).totalTokens).toBe(0);
    const report = usageReport(1);
    const catalog = resolveModelCaps({ model: fallback.model }, { envOverrides: false });
    const fallbackCost = Math.round(
      fallback.inputTokens * catalog.inputPerMTok + fallback.outputTokens * catalog.outputPerMTok,
    );
    expect(fallbackCost).not.toBe(fallback.inputTokens * 10 + fallback.outputTokens * 4);
    expect(report).toMatchObject({
      subagents: { totalTokens: 2_930, calls: 2 },
      byModel: [
        { model: CONFIG.model, totals: { totalTokens: 3_110 } },
        { model: fallback.model, totals: { totalTokens: 320, costMicros: fallbackCost } },
      ],
    });
    expect(dailyBudgetExceeded(0.01)).toBe(true);
    expect(
      budgetBrakeDecision({
        mode: 'frenar',
        budgetEur: 0.01,
        todayCostEur: usageToday().costEur,
        today: DAY,
        overrideDay: null,
      }).active,
    ).toBe(true);
    expect(formatUsageReport(report)).toContain('2.930 tokens');
    const raw = readFileSync(join(stateDir, 'log', `usage-${DAY}.jsonl`), 'utf8');
    expect(raw).not.toMatch(/Instrucción privada|Hallazgo de prueba/);
    expect(recentTurns().filter((r) => String(r.kind) === 'subagent')).toHaveLength(2);
  });

  it('registra una vez las cifras observadas tras parar, sin devolver el handoff tarde', async () => {
    const delayed = pendingResult();
    const began = pendingResult();
    const abort = vi.fn();
    const { forThread, pool } = wiring(async () => {
      began.settle(measured());
      return delayed.promise;
    }, abort);
    const stop = new AbortController();
    const tool = forThread(() => [], undefined, undefined, FAKE_OWNER);
    const request = tool.execute('interrumpido', { task: 'leer' }, stop.signal);
    await began.promise;
    stop.abort();
    const result = await request;
    expect(result.details).toMatchObject({ error: expect.stringMatching(/cancelada/) });
    expect(result.content[0]).not.toMatchObject({ text: expect.stringContaining('Hallazgo') });
    expect(abort).toHaveBeenCalledTimes(1);
    expect(usageToday().calls).toBe(0);
    // El proveedor devuelve cifras aunque la ventana del padre ya se haya cerrado.
    vi.setSystemTime(new Date(2026, 11, 18, 0, 0, 5));
    delayed.settle(measured());
    await vi.waitFor(() =>
      expect(usageToday()).toMatchObject({ totalTokens: 2_610, calls: 1, partialSubagents: 1 }),
    );
    expect(usageReport(2).days.map((d) => [d.day, d.totals.totalTokens])).toEqual([
      ['2026-12-18', 2_610],
      [DAY, 0],
    ]);
    expect(usageForSession(FAKE_OWNER).totalTokens).toBe(2_610);
    const id = pool.list(FAKE_OWNER)[0]?.id ?? '';
    expect(await pool.wait(id, FAKE_OWNER)).toMatchObject({
      text: '',
      error: expect.stringMatching(/cancelada/),
    });
    expect(usageToday().calls).toBe(1);
  });

  it.each(['error con cifras', 'rechazo sin cifras', 'ceros del proveedor'] as const)(
    'no disfraza consumo desconocido o parcial: %s',
    async (scenario) => {
      const { forThread } = wiring(async () => {
        if (scenario === 'rechazo sin cifras') throw new Error('Rechazo de prueba');
        if (scenario === 'error con cifras') return measured({ error: 'Error de prueba' });
        const zeros = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
        return measured({ ...zeros, usageByModel: [{ model: CONFIG.model, ...zeros }] });
      });
      await forThread(() => [], undefined, undefined, FAKE_OWNER).execute('prueba', {
        task: 'leer',
      });
      const report = usageReport(1);
      if (scenario === 'error con cifras') {
        expect(report.today).toMatchObject({ calls: 1, totalTokens: 2_610, partialSubagents: 1 });
        expect(formatUsageReport(report)).toMatch(/1 con datos parciales/);
      } else {
        expect(report.today).toMatchObject({ calls: 0, totalTokens: 0, unmeasuredSubagents: 1 });
        expect(report.byModel).toEqual([]);
        const text = formatUsageReport(report, { budgetEur: 1 });
        expect(text).toMatch(/1 sin datos del proveedor/);
        expect(text).not.toContain('0,00 €');
        expect(formatTurnList(recentTurns())).toContain('Sin datos del proveedor');
      }
    },
  );

  it('suma ocho lecturas de un plan sin variar su concurrencia ni contar los listados', async () => {
    const run = vi.fn(async () => measured());
    const { forThread, pool } = wiring(run);
    const tool = forThread(() => [], undefined, undefined, FAKE_OWNER);
    const subtasks = Array.from({ length: 8 }, (_, i) => ({
      id: `p${i}`,
      title: `Parte ${i}`,
      task: 'Solo lectura',
    }));
    const r = await tool.execute('plan', { task: 'Resumir', plan: subtasks });
    await tool.execute('list', { accion: 'listar' });
    expect(r.details).toMatchObject({ orchestration: { status: 'done', done: 8 } });
    expect(pool.limits.maxConcurrent).toBe(4);
    expect(run).toHaveBeenCalledTimes(8);
    expect(usageToday()).toMatchObject({ calls: 8, totalTokens: 20_880 });
  });

  it('no inventa consumo para una lectura cortada antes de empezar ni cambia el carril con efectos', async () => {
    const run = vi.fn(async () => measured());
    const { forThread, pool } = wiring(run);
    const signal = AbortSignal.abort();
    await pool.run({ task: 'leer', owner: FAKE_OWNER, signal });
    expect(run).not.toHaveBeenCalled();
    expect(recentTurns()).toEqual([]);
    const tool = forThread(
      () => [],
      async () => false,
      undefined,
      FAKE_OWNER,
    );
    await tool.execute('pc', { task: 'ensayo simulado, sin herramientas', specialist: 'pc' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(recentTurns()).toEqual([]);
  });
});
