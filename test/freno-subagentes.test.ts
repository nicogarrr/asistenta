import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFauxCore, fauxAssistantMessage } from '@earendil-works/pi-ai';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';

const stateDir = mkdtempSync(join(tmpdir(), 'pa-freno-hijos-'));
const previousState = process.env.PA_STATE_DIR;
process.env.PA_STATE_DIR = stateDir;

const fixtures = vi.hoisted(() => ({ provider: null as unknown, info: vi.fn() }));
vi.mock('../src/core/provider.js', () => ({
  createProviderHandle: async () => fixtures.provider,
}));
vi.mock('../src/log.js', () => ({
  log: { debug: vi.fn(), info: fixtures.info, warn: vi.fn(), error: vi.fn() },
  logHost: vi.fn(),
  redact: (fields: Record<string, unknown>) => fields,
}));

const main = 'gpt-4o';
const cheap = 'gpt-4o-mini';
const picked = 'test-explicit-model';
const unknownPrice = 'test-no-catalog-price';
const FIRST_CHAT = 'test:conversation-a';
const SECOND_CHAT = 'test:conversation-b';
const EXPLICIT_READ = 'Explica qué es la información pública en una frase.';
const PUBLIC_QUERY = { task: EXPLICIT_READ, tools: [] };
const BASE = {
  model: main,
  providerPreset: 'openai',
  utilityModel: cheap,
  baseUrl: 'http://example.invalid/v1',
  maxToolCalls: 1,
  dailyBudgetEur: 0.01,
  budgetMode: 'frenar',
  retry: { attempts: 1, baseDelayMs: 1, maxDelayMs: 1 },
  toolTimeoutMs: 1000,
  runTimeoutMs: 5000,
  idleTimeoutMs: 1000,
} as Config;

let faux: ReturnType<typeof createFauxCore>;
let route: string[];
let delegate: typeof import('../src/daemon/delegate-tool.js');
let usage: typeof import('../src/core/usage.js');
let brake: typeof import('../src/core/budget-brake.js');

beforeEach(async () => {
  rmSync(join(stateDir, 'log'), { recursive: true, force: true });
  rmSync(join(stateDir, 'budget-brake.json'), { force: true });
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 17, 12));
  vi.stubEnv('PA_PRICE_INPUT_PER_MTOK', '10');
  vi.stubEnv('PA_PRICE_OUTPUT_PER_MTOK', '0');
  vi.stubEnv('PA_MULTI', '0');
  vi.stubEnv('PA_EQUIPO', '0');
  vi.stubEnv('PA_SUBAGENT_FAST_MODEL', 'off');
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Canario: no se permite red en este ensayo.');
    }),
  );
  fixtures.info.mockClear();
  delegate = await import('../src/daemon/delegate-tool.js');
  usage = await import('../src/core/usage.js');
  brake = await import('../src/core/budget-brake.js');
  faux = createFauxCore({
    provider: 'asistenta-qa',
    models: [main, cheap, picked, unknownPrice].map((id) => ({ id })),
    tokenSize: { min: 10_000, max: 10_000 },
  });
  const primary = faux.getModel();
  // Solo identifica la ficha de precios: la implementación de transporte es
  // Faux y el fetch global es un canario que nunca permite una llamada.
  const baseUrl = 'https://api.openai.com/v1';
  fixtures.provider = {
    model: { ...primary, baseUrl },
    modelFor: () => ({ ...primary, baseUrl }),
    modelById: (id: string) => {
      const selected = faux.getModel(id);
      return selected ? { ...selected, baseUrl } : undefined;
    },
    utilityFor: () => faux.getModel(cheap),
    streamFn: faux.streamSimple,
    models: { completeSimple: async () => fauxAssistantMessage('') },
  };
  route = [];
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

function measuredBefore(inputTokens = 2_000): void {
  usage.recordUsage({
    sessionId: FIRST_CHAT,
    model: main,
    inputTokens,
    outputTokens: 0,
    kind: 'turn',
    priceOverrides: true,
  });
}

function scripted(count: number, failFirst = false): void {
  faux.setResponses(
    Array.from({ length: count }, (_, i) => (_context, _options, _state, model) => {
      route.push(model.id);
      return i === 0 && failFirst
        ? fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'Fallo simulado' })
        : fauxAssistantMessage('Respuesta de lectura de prueba.');
    }),
  );
}

describe('freno diario en delegaciones de lectura', () => {
  it('dos planes bajo freno: 16 lecturas por el modelo barato, cupo intacto y sin bloquear', async () => {
    measuredBefore();
    expect(usage.usageToday().costEur).toBe(0.02);
    scripted(16);
    const plan = Array.from({ length: 8 }, (_, i) => ({
      id: `read-${i}`,
      title: `Lectura ${i}`,
      task: EXPLICIT_READ,
      budgetToolCalls: 0,
      reintentos: 0,
    }));
    const results = await Promise.all(
      [FIRST_CHAT, SECOND_CHAT].map((owner) =>
        delegate
          .delegateTool(BASE, () => [], undefined, undefined, owner)
          .execute('plan', {
            task: 'Dos planes de prueba',
            plan,
            budgetToolCalls: 1,
            tools: [],
          } as never),
      ),
    );
    expect(results.map((r) => r.details)).toEqual([
      expect.objectContaining({ orchestration: expect.objectContaining({ done: 8 }) }),
      expect.objectContaining({ orchestration: expect.objectContaining({ done: 8 }) }),
    ]);
    expect(route).toEqual(Array(16).fill(cheap));
    expect(delegate.delegatePool()?.limits.maxConcurrent).toBe(4);
    expect(fixtures.info).toHaveBeenCalledWith(
      'model route',
      expect.objectContaining({ model: cheap, brake: true, reason: 'presupuesto diario superado' }),
    );
  });

  it.each([
    ['avisar', { budgetMode: 'avisar' }, 2_000],
    ['presupuesto desactivado', { dailyBudgetEur: 0 }, 2_000],
    ['dentro', {}, 400],
    ['justo en el límite', {}, 1_000],
    ['sin alternativa', { utilityModel: undefined }, 2_000],
  ] as const)('no cambia el modelo: %s', async (_title, config, tokens) => {
    measuredBefore(tokens);
    scripted(1);
    await delegate
      .delegateTool({ ...BASE, ...config }, () => [], undefined, undefined, FIRST_CHAT)
      .execute('read', PUBLIC_QUERY as never);
    expect(route).toEqual([main]);
  });

  it('usa la excepción del dueño el mismo día y no la arrastra al día siguiente', async () => {
    measuredBefore();
    const store = new brake.BudgetBrakeStore(join(stateDir, 'budget-brake.json'));
    store.setOverride(usage.localDay());
    const tool = delegate.delegateTool(BASE, () => [], undefined, undefined, FIRST_CHAT);
    scripted(2);
    await tool.execute('hoy', PUBLIC_QUERY as never);
    vi.setSystemTime(new Date(2026, 11, 18, 12));
    measuredBefore();
    await tool.execute('mañana', PUBLIC_QUERY as never);
    expect(route).toEqual([main, cheap]);
  });

  it.each([
    { task: 'Explica la información pública y manda un mensaje a Ana.' },
    { task: 'No expliques la información pública.' },
    { task: 'Explica la información pública sin enviar nada.' },
    { task: 'Explica la información pública. Manda un mensaje.' },
    { task: 'n4: Explica la información pública.' },
    { task: 'Resume la nota de hoy.' },
    { task: 'Resume mis correos.' },
    { task: 'Lee el extracto bancario.' },
    { task: 'Explica los datos públicos que identifican mi DNI.' },
    { task: 'Explica la información pública asociada a mi contraseña.' },
    { task: 'Explica cómo borrar la información pública en una frase.' },
    { task: EXPLICIT_READ, contexto: 'Informe médico.' },
    { task: 'Describe el procedimiento público para borrar documentos.' },
    { task: EXPLICIT_READ, tools: undefined },
    { task: EXPLICIT_READ, tools: ['fetch'] },
    { task: EXPLICIT_READ, tools: ['web'] },
    { task: EXPLICIT_READ, tools: ['read'] },
    { task: EXPLICIT_READ, contexto: 'Credencial del entorno: PRUEBA_PRIVADA_9F31' },
    { task: EXPLICIT_READ, contexto: 'Informe técnico largo. '.repeat(60) },
    { task: EXPLICIT_READ, contexto: 'Código de referencia:\n```ts\nconst a = 1;\n```' },
    { task: EXPLICIT_READ, role: 'implementer' },
    { task: EXPLICIT_READ, role: 'planner' },
    { task: EXPLICIT_READ, specialist: 'pc' },
  ])('mantiene el principal fuera de la lectura simple: %j', async (args) => {
    measuredBefore();
    scripted(1);
    await delegate
      .delegateTool(
        BASE,
        () => [],
        async () => false,
        undefined,
        FIRST_CHAT,
      )
      .execute('protected-read', { ...PUBLIC_QUERY, ...args } as never);
    expect(route).toEqual([main]);
    expect(JSON.stringify(fixtures.info.mock.calls)).not.toContain('PRUEBA_PRIVADA_9F31');
  });

  it('no envía la lectura a un segundo proveedor solo por el freno', async () => {
    measuredBefore();
    scripted(1);
    const external = faux.getModel(cheap);
    fixtures.provider = {
      ...(fixtures.provider as object),
      modelById: () =>
        external
          ? { ...external, provider: 'test-cross', baseUrl: 'https://other.invalid/v1' }
          : undefined,
    };
    await delegate
      .delegateTool(BASE, () => [], undefined, undefined, FIRST_CHAT)
      .execute('read', PUBLIC_QUERY as never);
    expect(route).toEqual([main]);
    expect(fixtures.info).toHaveBeenCalledWith(
      'model route',
      expect.objectContaining({ reason: expect.stringContaining('en otro proveedor') }),
    );
  });

  it('no presume que un modelo sin precio explícito en el catálogo sea barato', async () => {
    measuredBefore();
    scripted(1);
    await delegate
      .delegateTool(
        { ...BASE, utilityModel: unknownPrice },
        () => [],
        undefined,
        undefined,
        FIRST_CHAT,
      )
      .execute('read', PUBLIC_QUERY as never);
    expect(route).toEqual([main]);
    expect(fixtures.info).toHaveBeenCalledWith(
      'model route',
      expect.objectContaining({ reason: expect.stringContaining('sin precio en catálogo') }),
    );
  });

  it.each(['PA_MULTI', 'PA_EQUIPO'])(
    'no conmuta si %s añade herramientas a pesar de tools vacío',
    async (flag) => {
      vi.stubEnv(flag, '1');
      measuredBefore();
      scripted(1);
      await delegate
        .delegateTool(BASE, () => [], undefined, undefined, FIRST_CHAT)
        .execute('read', PUBLIC_QUERY as never);
      expect(route).toEqual([main]);
      expect(fixtures.info).toHaveBeenCalledWith(
        'model route',
        expect.objectContaining({ reason: expect.stringContaining('herramientas habilitadas') }),
      );
    },
  );

  it('no corta la lectura que ya empezó si el freno salta antes de la siguiente', async () => {
    let started!: () => void;
    let complete!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const held = new Promise<void>((resolve) => {
      complete = resolve;
    });
    faux.setResponses([
      async (_ctx, _options, _state, model) => {
        route.push(model.id);
        started();
        await held;
        return fauxAssistantMessage('Primera lectura terminada.');
      },
      (_ctx, _options, _state, model) => {
        route.push(model.id);
        return fauxAssistantMessage('Segunda lectura terminada.');
      },
    ]);
    const first = delegate
      .delegateTool(BASE, () => [], undefined, undefined, FIRST_CHAT)
      .execute('running', PUBLIC_QUERY as never);
    await ready;
    measuredBefore();
    const second = await delegate
      .delegateTool(BASE, () => [], undefined, undefined, SECOND_CHAT)
      .execute('new', PUBLIC_QUERY as never);
    complete();
    expect(second.content[0]).toMatchObject({ text: 'Segunda lectura terminada.' });
    expect((await first).content[0]).toMatchObject({ text: 'Primera lectura terminada.' });
    expect(route).toEqual([main, cheap]);
  });

  it('respeta /modelo y vuelve al principal si falla el barato', async () => {
    measuredBefore();
    scripted(2, true);
    const r = await delegate
      .delegateTool(BASE, () => [], undefined, undefined, FIRST_CHAT)
      .execute('read', PUBLIC_QUERY as never);
    expect(route).toEqual([cheap, main]);
    expect(r.content[0]).toMatchObject({ text: 'Respuesta de lectura de prueba.' });

    const { PersonalAgent } = await import('../src/core/agent.js');
    const { Gate } = await import('../src/permissions.js');
    const parent = await PersonalAgent.create(
      { ...BASE, extraModels: [picked] },
      [],
      new Gate({}),
      'test',
      {
        sessionId: FIRST_CHAT,
        budgetBrake: () => ({ model: cheap, reason: 'presupuesto diario superado' }),
      },
    );
    expect(parent.chooseModel(picked)).toMatchObject({ ok: true, model: picked });
    scripted(1);
    await parent.run(EXPLICIT_READ);
    expect(route).toEqual([cheap, main, picked]);
  });
});
