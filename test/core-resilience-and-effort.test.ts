import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentMessage, AgentTool, ThinkingLevel } from '@earendil-works/pi-agent-core';
import type {
  AssistantMessage,
  FauxResponseFactory,
  Model,
  TranscriptContext,
} from '@earendil-works/pi-ai';
import {
  createAssistantMessageEventStream,
  createFauxCore,
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { cheapModelFor } from '../src/core/budget-brake.js';
import {
  classifyCircuitError,
  ModelCircuitBreaker,
  sharedCircuitBreaker,
} from '../src/core/circuit-breaker.js';
import { friendlyModelError, isOutageError, modelErrorCard } from '../src/core/friendly-error.js';
import { compactHistory, renderForSummary } from '../src/core/history.js';

const stateDir = mkdtempSync(join(tmpdir(), 'pa-resilience-effort-'));
process.env.PA_STATE_DIR = stateDir;
process.env.PA_VAULT_BACKEND = 'portable';
process.env.PA_SECRET_PROVIDER_APIKEY = 'test-key-never-used';
process.env.PA_API_KEY = 'test-key-never-used';

const providerState = vi.hoisted(() => ({ handle: null as unknown }));
vi.mock('../src/core/provider.js', () => ({
  createProviderHandle: async () => providerState.handle,
}));

const logDebugMock = vi.hoisted(() => vi.fn());
const logWarnMock = vi.hoisted(() => vi.fn());
vi.mock('../src/log.js', () => ({
  log: { debug: logDebugMock, info: vi.fn(), warn: logWarnMock, error: vi.fn() },
  logHost: vi.fn(),
  redact: (fields: Record<string, unknown>): Record<string, unknown> => fields,
}));

const { PersonalAgent } = await import('../src/core/agent.js');
const { Gate } = await import('../src/permissions.js');

afterAll(() => {
  rmSync(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const CONFIG: Config = {
  webMaxCostEur: 0,
  voiceWake: { engine: 'whisper', owwModel: '', owwThreshold: 0.5 },
  provider: 'test-provider',
  model: 'test-model',
  baseUrl: 'http://127.0.0.1:1/v1',
  contextWindowTokens: 1_048_576,
  maxOutputTokens: 32_000,
  dailyBudgetEur: 0,
  toolTimeoutMs: 1_000,
  runTimeoutMs: 5_000,
  idleTimeoutMs: 1_000,
  screenshotMaxEdge: 800,
  screenshotQuality: 75,
  verifyActions: false,
  verifySettleMs: 100,
  cron: [],
  retry: { attempts: 2, baseDelayMs: 1, maxDelayMs: 1 },
  maxToolCalls: 20,
  browserChannel: 'chromium',
  downloadCookiesBrowser: '',
  curlImpersonatePath: '',
};

let gateSeq = 0;
let faux: ReturnType<typeof createFauxCore>;

function makeGate(allow: string[] = []): InstanceType<typeof Gate> {
  return new Gate({
    dbPath: join(stateDir, `gate-${gateSeq++}.db`),
    grantWindowMs: 0,
    allow,
    approver: () => true,
  });
}

async function makeAgent(
  tools: AgentTool[],
  config: Partial<Config> = {},
  opts: {
    allow?: string[];
    budgetMax?: number;
    budgetBrake?: () => { model: string; reason: string } | null;
  } = {},
) {
  return PersonalAgent.create({ ...CONFIG, ...config }, tools, makeGate(opts.allow ?? []), 'test', {
    sessionId: `resilience-${gateSeq}`,
    desktop: false,
    iterationBudget: { max: opts.budgetMax ?? 10 },
    ...(opts.budgetBrake ? { budgetBrake: opts.budgetBrake } : {}),
  });
}

beforeEach(() => {
  sharedCircuitBreaker.reset();
  logDebugMock.mockReset();
  logWarnMock.mockReset();
  faux = createFauxCore({
    provider: 'test-provider',
    models: [{ id: 'test-model' }, { id: 'fallback-model' }, { id: 'cheap-model' }],
    tokenSize: { min: 10_000, max: 10_000 },
  });
  const model = faux.getModel();
  providerState.handle = {
    model,
    streamFn: faux.streamSimple,
    modelFor: () => model,
    models: { completeSimple: async () => fauxAssistantMessage('') },
  };
});

afterEach(() => {
  sharedCircuitBreaker.reset();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('1. ModelCircuitBreaker', () => {
  it('abre 60s tras 2 fallos seguidos de rate_limit/outage/quota y 180s tras 1 fallo de auth', () => {
    let now = 1_000;
    const cb = new ModelCircuitBreaker({ now: () => now });

    cb.recordFailure('OpenAI:gpt-4o', 'rate_limit', now);
    expect(cb.isOpen('openai:gpt-4o', now)).toBe(false);
    cb.recordFailure('openai:gpt-4o', 'rate_limit', now + 100);
    expect(cb.isOpen('openai:gpt-4o', now + 100)).toBe(true);
    expect(cb.remainingMs('openai:gpt-4o', now + 100)).toBe(60_000);
    expect(cb.isOpen('openai:gpt-4o', now + 60_100)).toBe(false);

    cb.recordFailure('anthropic:claude', 'outage', now);
    expect(cb.isOpen('anthropic:claude', now)).toBe(false);
    cb.recordFailure('anthropic:claude', 'outage', now);
    expect(cb.isOpen('anthropic:claude', now)).toBe(true);
    expect(cb.remainingMs('anthropic:claude', now)).toBe(60_000);

    // Quota permite 1 fallo (el turno siguiente aún puede reintentar el primario) y abre al 2.º fallo.
    cb.recordFailure('groq:llama', 'quota', now);
    expect(cb.isOpen('groq:llama', now)).toBe(false);
    cb.recordFailure('groq:llama', 'quota', now);
    expect(cb.isOpen('groq:llama', now)).toBe(true);
    expect(cb.remainingMs('groq:llama', now)).toBe(180_000);

    cb.recordFailure('xai:grok', 'auth', now);
    expect(cb.isOpen('xai:grok', now)).toBe(true);
    expect(cb.remainingMs('xai:grok', now)).toBe(180_000);

    cb.recordSuccess('groq:llama');
    expect(cb.isOpen('groq:llama', now)).toBe(false);
    expect(cb.remainingMs('groq:llama', now)).toBe(0);

    now += 1;
    cb.reset();
    expect(cb.isOpen('openai:gpt-4o', now)).toBe(false);
    expect(cb.isOpen('xai:grok', now)).toBe(false);
  });

  it('pickAvailable devuelve la primera disponible y si todas están abiertas elige la de menor remainingMs', () => {
    const cb = new ModelCircuitBreaker();
    cb.recordFailure('p:a', 'auth', 1_000); // abre hasta 181_000
    cb.recordFailure('p:b', 'outage', 2_000);
    cb.recordFailure('p:b', 'outage', 2_000); // abre hasta 62_000

    expect(cb.pickAvailable(['p:a', 'p:b', 'p:c'], 3_000)).toBe('p:c');

    cb.recordFailure('p:c', 'auth', 3_000); // abre hasta 183_000
    // Todas abiertas: p:b tiene el menor remainingMs (59_000 ms).
    expect(cb.pickAvailable(['p:a', 'p:b', 'p:c'], 3_000)).toBe('p:b');
    expect(cb.pickAvailable([], 3_000)).toBeUndefined();
  });

  it('classifyCircuitError clasifica correctamente y evita falsos positivos', () => {
    expect(classifyCircuitError('401 invalid api key')).toBe('auth');
    expect(classifyCircuitError('403 Forbidden')).toBe('auth');
    expect(classifyCircuitError('insufficient_quota')).toBe('quota');
    expect(classifyCircuitError('429 daily quota exhausted')).toBe('quota');
    expect(classifyCircuitError('429 Too Many Requests')).toBe('rate_limit');
    expect(classifyCircuitError('API error 529 overloaded')).toBe('outage');
    expect(classifyCircuitError('Request failed with status 503')).toBe('outage');
    expect(classifyCircuitError('idle_stall: model stopped streaming (timeout)')).toBe('outage');

    expect(classifyCircuitError('512 tokens')).toBeNull();
    expect(classifyCircuitError('context_length_exceeded')).toBeNull();
    expect(classifyCircuitError('Request was aborted')).toBeNull();
    expect(classifyCircuitError('Te detuve porque superaste el límite')).toBeNull();
  });
});

describe('2. Esfuerzo dinámico de razonamiento (thinkingLevel)', () => {
  it('ajusta off/low/high según nivel e imágenes y restaura siempre en finally', async () => {
    const baseModel = faux.getModel();
    const reasoningModel: Model<string> = { ...baseModel, reasoning: true };
    const seenLevels: Array<{ stateLevel: ThinkingLevel; optReasoning: unknown }> = [];

    providerState.handle = {
      model: reasoningModel,
      streamFn: (m: Model<string>, ctx: TranscriptContext, opts: { reasoning?: unknown }) => {
        seenLevels.push({
          stateLevel: agent.agent.state.thinkingLevel,
          optReasoning: opts?.reasoning,
        });
        return faux.streamSimple(m, ctx, opts as never);
      },
      modelFor: () => reasoningModel,
      models: { completeSimple: async () => fauxAssistantMessage('') },
    };

    const agent = await makeAgent([], { variant: undefined });
    agent.agent.state.thinkingLevel = 'medium';

    faux.setResponses([
      fauxAssistantMessage('r1'),
      fauxAssistantMessage('r1q'),
      fauxAssistantMessage('r2'),
      fauxAssistantMessage('r3'),
      fauxAssistantMessage('r4'),
      fauxAssistantMessage('', { stopReason: 'error', errorMessage: '401 Unauthorized' }),
    ]);

    await agent.run('hola');
    expect(agent.agent.state.thinkingLevel).toBe('medium');

    // Preguntas reales L1 mantienen 'low' para no perder calidad en tool-calling/razonamiento.
    await agent.run('¿qué hora es?');
    expect(agent.agent.state.thinkingLevel).toBe('medium');

    await agent.run('hola', [{ type: 'image', mimeType: 'image/png', data: 'abc' }]);
    expect(agent.agent.state.thinkingLevel).toBe('medium');

    await agent.run('busca el precio del billete');
    expect(agent.agent.state.thinkingLevel).toBe('medium');

    await agent.run('investiga las mejores opciones de servidor');
    expect(agent.agent.state.thinkingLevel).toBe('medium');

    // Incluso si el turno falla, se restaura en finally.
    await agent.run('implementa un módulo completo');
    expect(agent.agent.state.thinkingLevel).toBe('medium');

    expect(seenLevels).toEqual([
      { stateLevel: 'off', optReasoning: undefined },
      { stateLevel: 'low', optReasoning: 'low' },
      { stateLevel: 'low', optReasoning: 'low' },
      { stateLevel: 'low', optReasoning: 'low' },
      { stateLevel: 'high', optReasoning: 'high' },
      { stateLevel: 'high', optReasoning: 'high' },
    ]);
    expect(logDebugMock).toHaveBeenCalledWith(
      'thinking level adjusted',
      expect.objectContaining({ thinkingLevel: 'high' }),
    );
  });

  it('no interfiere cuando variant está fijado explícitamente ni cuando reasoning=false', async () => {
    const baseModel = faux.getModel();
    const reasoningModel: Model<string> = { ...baseModel, reasoning: true };
    const seenState: ThinkingLevel[] = [];

    providerState.handle = {
      model: reasoningModel,
      streamFn: (m: Model<string>, ctx: TranscriptContext, opts: unknown) => {
        seenState.push(agentWithVariant.agent.state.thinkingLevel);
        return faux.streamSimple(m, ctx, opts as never);
      },
      modelFor: () => reasoningModel,
      models: { completeSimple: async () => fauxAssistantMessage('') },
    };

    const agentWithVariant = await makeAgent([], { variant: 'max' });
    agentWithVariant.agent.state.thinkingLevel = 'minimal';
    faux.setResponses([fauxAssistantMessage('ok')]);
    await agentWithVariant.run('hola');
    expect(seenState).toEqual(['minimal']);
    expect(agentWithVariant.agent.state.thinkingLevel).toBe('minimal');

    const nonReasoning: Model<string> = { ...baseModel, reasoning: false };
    providerState.handle = {
      model: nonReasoning,
      streamFn: (m: Model<string>, ctx: TranscriptContext, opts: unknown) => {
        seenState.push(agentNonReasoning.agent.state.thinkingLevel);
        return faux.streamSimple(m, ctx, opts as never);
      },
      modelFor: () => nonReasoning,
      models: { completeSimple: async () => fauxAssistantMessage('') },
    };
    const agentNonReasoning = await makeAgent([], { variant: undefined });
    agentNonReasoning.agent.state.thinkingLevel = 'medium';
    faux.setResponses([fauxAssistantMessage('ok')]);
    await agentNonReasoning.run('hola');
    expect(seenState.at(-1)).toBe('medium');
  });
});

describe('3. Timeout genérico de herramientas y exclusiones', () => {
  it('una herramienta colgada aborta su signal, pero el mensaje NO afirma que se canceló', async () => {
    let sawAborted = false;
    const seenToolResults: string[] = [];
    const slowTool: AgentTool = {
      name: 'lenta',
      label: 'Lenta',
      description: 'Se cuelga',
      parameters: { type: 'object', properties: {} },
      execute: (_id: string, _args: unknown, signal?: AbortSignal) =>
        new Promise((_resolve) => {
          signal?.addEventListener('abort', () => {
            sawAborted = true;
          });
        }),
    } as unknown as AgentTool;

    faux.setResponses([
      () =>
        fauxAssistantMessage([fauxToolCall('lenta', {}, { id: 'c1' })], {
          stopReason: 'toolUse',
        }),
      (ctx) => {
        seenToolResults.push(JSON.stringify(ctx.messages.at(-1)));
        return fauxAssistantMessage('No sé si llegó a hacerse.');
      },
    ]);

    const agent = await makeAgent(
      [slowTool],
      { toolTimeoutMs: 60, runTimeoutMs: 15_000, idleTimeoutMs: 15_000 },
      { allow: ['lenta'] },
    );
    const res = await agent.run('ejecuta lenta');
    expect(res.error).toBeNull();
    expect(res.toolErrors).toBe(1);
    expect(sawAborted).toBe(true);
    expect(seenToolResults[0]).toContain('La herramienta lenta tardó demasiado');
    // La semántica honesta (#2604): sigue en marcha, resultado desconocido y
    // prohibido reintentar a ciegas. Jamás «se canceló» sin confirmación.
    expect(seenToolResults[0]).toContain('sigue en marcha');
    expect(seenToolResults[0]).toContain('resultado es desconocido');
    expect(seenToolResults[0]).toContain('comprueba primero el estado real');
    expect(seenToolResults[0]).not.toContain('se canceló.');
  });

  it('una herramienta que respeta el aborto se reporta detenida, con resultado igualmente desconocido', async () => {
    const seenToolResults: string[] = [];
    const obedientTool: AgentTool = {
      name: 'obediente',
      label: 'Obediente',
      description: 'Se detiene al abortar',
      parameters: { type: 'object', properties: {} },
      execute: (_id: string, _args: unknown, signal?: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('The operation was aborted')));
        }),
    } as unknown as AgentTool;

    faux.setResponses([
      () =>
        fauxAssistantMessage([fauxToolCall('obediente', {}, { id: 'c1' })], {
          stopReason: 'toolUse',
        }),
      (ctx) => {
        seenToolResults.push(JSON.stringify(ctx.messages.at(-1)));
        return fauxAssistantMessage('No sé si llegó a hacerse.');
      },
    ]);

    const agent = await makeAgent(
      [obedientTool],
      { toolTimeoutMs: 60, runTimeoutMs: 15_000, idleTimeoutMs: 15_000 },
      { allow: ['obediente'] },
    );
    const res = await agent.run('ejecuta obediente');
    expect(res.error).toBeNull();
    expect(res.toolErrors).toBe(1);
    // La llamada terminó, pero el EFECTO sigue siendo desconocido: pudo
    // completar parte del trabajo antes de parar. Tampoco aquí «se canceló».
    expect(seenToolResults[0]).toContain('La llamada terminó');
    expect(seenToolResults[0]).toContain('resultado es desconocido');
    expect(seenToolResults[0]).not.toContain('sigue en marcha');
    expect(seenToolResults[0]).not.toContain('se canceló.');
    // Cobertura del caso de carrera: la herramienta rechaza con su error crudo
    // en inglés al recibir el aborto, y ese error NO debe filtrarse al modelo:
    // ganaría la carrera contra el mensaje honesto si no se discriminara.
    expect(seenToolResults[0]).not.toContain('The operation was aborted');
  });

  it('una resolución con isError:true durante la gracia tampoco se entrega cruda', async () => {
    // El mismo caso de carrera en la otra representación de error: pi-agent-core
    // considera isError:true un fallo aunque la promesa RESUELVA (browser usa ese
    // canal). Con el timeout ya disparado, el modelo debe oír el mensaje honesto,
    // no el payload crudo de la herramienta.
    const seenToolResults: string[] = [];
    const isErrorTool: AgentTool = {
      name: 'fallaresuelta',
      label: 'Falla resolviendo',
      description: 'Al abortar resuelve con isError:true',
      parameters: { type: 'object', properties: {} },
      execute: (_id: string, _args: unknown, signal?: AbortSignal) =>
        new Promise((resolve) => {
          signal?.addEventListener('abort', () =>
            resolve({
              content: [{ type: 'text', text: 'detalle crudo del fallo interno' }],
              details: {},
              isError: true,
            }),
          );
        }),
    } as unknown as AgentTool;

    faux.setResponses([
      () =>
        fauxAssistantMessage([fauxToolCall('fallaresuelta', {}, { id: 'c1' })], {
          stopReason: 'toolUse',
        }),
      (ctx) => {
        seenToolResults.push(JSON.stringify(ctx.messages.at(-1)));
        return fauxAssistantMessage('No sé si llegó a hacerse.');
      },
    ]);

    const agent = await makeAgent(
      [isErrorTool],
      { toolTimeoutMs: 60, runTimeoutMs: 15_000, idleTimeoutMs: 15_000 },
      { allow: ['fallaresuelta'] },
    );
    const res = await agent.run('ejecuta fallaresuelta');
    expect(res.error).toBeNull();
    expect(res.toolErrors).toBe(1);
    expect(seenToolResults[0]).toContain('La llamada terminó');
    expect(seenToolResults[0]).toContain('resultado es desconocido');
    expect(seenToolResults[0]).toContain('comprueba primero el estado real');
    expect(seenToolResults[0]).not.toContain('sigue en marcha');
    expect(seenToolResults[0]).not.toContain('se canceló.');
    // El payload crudo del fallo NO se filtra al modelo.
    expect(seenToolResults[0]).not.toContain('detalle crudo del fallo interno');
  });

  it('una herramienta que termina DESPUÉS del timeout deja su desenlace tardío en el log', async () => {
    // El caso demostrado por A3 (#2604): el agente cierra el turno y el trabajo
    // termina después con efecto real (un remember que se completó). El turno oye
    // «sigue en marcha / resultado desconocido» y el log recoge el final real.
    let efectoAplicado = false;
    const seenToolResults: string[] = [];
    const lateTool: AgentTool = {
      name: 'tardia',
      label: 'Tardía',
      description: 'Ignora el aborto y termina después',
      parameters: { type: 'object', properties: {} },
      execute: (_id: string, _args: unknown, _signal?: AbortSignal) =>
        new Promise((resolve) => {
          setTimeout(() => {
            efectoAplicado = true;
            resolve({ content: [{ type: 'text', text: 'hecho tarde' }], details: {} });
          }, 2_000);
        }),
    } as unknown as AgentTool;

    faux.setResponses([
      () =>
        fauxAssistantMessage([fauxToolCall('tardia', {}, { id: 'c1' })], {
          stopReason: 'toolUse',
        }),
      (ctx) => {
        seenToolResults.push(JSON.stringify(ctx.messages.at(-1)));
        return fauxAssistantMessage('No sé si llegó a hacerse.');
      },
    ]);

    const agent = await makeAgent(
      [lateTool],
      { toolTimeoutMs: 60, runTimeoutMs: 15_000, idleTimeoutMs: 15_000 },
      { allow: ['tardia'] },
    );
    const res = await agent.run('ejecuta tardia');
    expect(res.error).toBeNull();
    expect(res.toolErrors).toBe(1);
    expect(seenToolResults[0]).toContain('sigue en marcha');
    // El turno cerró con el efecto aún sin aplicar…
    expect(efectoAplicado).toBe(false);
    // …pero el trabajo termina después, y su desenlace queda registrado.
    await new Promise((r) => setTimeout(r, 2_300));
    expect(efectoAplicado).toBe(true);
    expect(logWarnMock).toHaveBeenCalledWith(
      'tool finished after its timeout was reported unknown',
      expect.objectContaining({ tool: 'tardia' }),
    );
  });

  it('el desenlace tardío con isError:true se registra como error, no como «terminó»', async () => {
    // El log tardío registra el ESTATUS sin copiar el payload: una resolución
    // tardía con isError:true es un fallo, no un «terminó» genérico.
    const tardiaFallida: AgentTool = {
      name: 'tardiafallida',
      label: 'Tardía fallida',
      description: 'Ignora el aborto y falla después resolviendo',
      parameters: { type: 'object', properties: {} },
      execute: (_id: string, _args: unknown, _signal?: AbortSignal) =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({
              content: [{ type: 'text', text: 'payload que no debe llegar al log' }],
              details: {},
              isError: true,
            });
          }, 2_000);
        }),
    } as unknown as AgentTool;

    faux.setResponses([
      () =>
        fauxAssistantMessage([fauxToolCall('tardiafallida', {}, { id: 'c1' })], {
          stopReason: 'toolUse',
        }),
      () => fauxAssistantMessage('No sé si llegó a hacerse.'),
    ]);

    const agent = await makeAgent(
      [tardiaFallida],
      { toolTimeoutMs: 60, runTimeoutMs: 15_000, idleTimeoutMs: 15_000 },
      { allow: ['tardiafallida'] },
    );
    const res = await agent.run('ejecuta tardiafallida');
    expect(res.error).toBeNull();
    expect(res.toolErrors).toBe(1);
    await new Promise((r) => setTimeout(r, 2_300));
    expect(logWarnMock).toHaveBeenCalledWith(
      'tool reported an error after its timeout was reported unknown',
      expect.objectContaining({ tool: 'tardiafallida' }),
    );
    expect(logWarnMock).not.toHaveBeenCalledWith(
      'tool finished after its timeout was reported unknown',
      expect.objectContaining({ tool: 'tardiafallida' }),
    );
    // Sin payload en el log: solo tool y toolCallId.
    const llamada = logWarnMock.mock.calls.find(
      (args: unknown[]) =>
        args[0] === 'tool reported an error after its timeout was reported unknown',
    );
    expect(JSON.stringify(llamada)).not.toContain('payload que no debe llegar al log');
  });

  it('el rechazo tardío no filtra el mensaje de error al log (privacidad)', async () => {
    // redact solo filtra patrones reconocibles: un error puede arrastrar texto
    // privado arbitrario. El desenlace tardío registra SOLO metadatos.
    const PRIVADO = 'calle Falsa 123, DNI 00000000X, teléfono 600111222';
    const tardiaRechazada: AgentTool = {
      name: 'tardiarechazada',
      label: 'Tardía rechazada',
      description: 'Ignora el aborto y rechaza después con texto privado',
      parameters: { type: 'object', properties: {} },
      execute: (_id: string, _args: unknown, _signal?: AbortSignal) =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(new Error(`falló con datos: ${PRIVADO}`)), 2_000);
        }),
    } as unknown as AgentTool;

    faux.setResponses([
      () =>
        fauxAssistantMessage([fauxToolCall('tardiarechazada', {}, { id: 'c1' })], {
          stopReason: 'toolUse',
        }),
      () => fauxAssistantMessage('No sé si llegó a hacerse.'),
    ]);

    const agent = await makeAgent(
      [tardiaRechazada],
      { toolTimeoutMs: 60, runTimeoutMs: 15_000, idleTimeoutMs: 15_000 },
      { allow: ['tardiarechazada'] },
    );
    const res = await agent.run('ejecuta tardiarechazada');
    expect(res.error).toBeNull();
    expect(res.toolErrors).toBe(1);
    await new Promise((r) => setTimeout(r, 2_300));
    // Igualdad exacta de metadatos (no objectContaining): un mutante que reponga
    // redact({err}) añadiría una clave y esta aserción lo cazaría.
    expect(logWarnMock).toHaveBeenCalledWith('tool failed after its timeout was reported unknown', {
      tool: 'tardiarechazada',
      toolCallId: expect.any(String),
    });
    // Ninguna llamada al log puede contener el texto privado del error.
    for (const args of logWarnMock.mock.calls) {
      expect(JSON.stringify(args)).not.toContain(PRIVADO);
    }
  });

  it('excluye preguntar y delegate del timeout genérico y da más margen a varias', async () => {
    const delayed = (name: string, ms: number): AgentTool =>
      ({
        name,
        label: name,
        description: name,
        parameters: { type: 'object', properties: {} },
        execute: async () => {
          await new Promise((r) => setTimeout(r, ms));
          return { content: [{ type: 'text', text: `${name}-ok` }], details: {} };
        },
      }) as unknown as AgentTool;

    const preguntar = delayed('preguntar', 120);
    const delegate = delayed('delegate', 120);
    const quick = delayed('rapida', 65);

    const prevMulti = process.env.PA_MULTI;
    process.env.PA_MULTI = '1';
    try {
      faux.setResponses([
        () =>
          fauxAssistantMessage(
            [
              fauxToolCall('preguntar', {}, { id: 'p1' }),
              fauxToolCall('delegate', {}, { id: 'd1' }),
              fauxToolCall('varias', { pasos: [{ tool: 'rapida', args: {} }] }, { id: 'v1' }),
            ],
            { stopReason: 'toolUse' },
          ),
        fauxAssistantMessage('Todo completado.'),
      ]);
      const agent = await makeAgent(
        [preguntar, delegate, quick],
        { toolTimeoutMs: 50, runTimeoutMs: 5_000, idleTimeoutMs: 5_000 },
        { allow: ['preguntar', 'delegate', 'varias', 'rapida'] },
      );
      const res = await agent.run('lanza preguntar, delegate y varias');
      expect(res.error).toBeNull();
      expect(res.toolErrors).toBe(0);
      expect(res.text).toBe('Todo completado.');
    } finally {
      if (prevMulti === undefined) delete process.env.PA_MULTI;
      else process.env.PA_MULTI = prevMulti;
    }
  });
});

describe('4. Watchdog idle-stall retry vs /stop', () => {
  it('reintenta cuando el stream se queda mudo (idleTimeoutMs) y se recupera', async () => {
    let calls = 0;
    const baseModel = faux.getModel();
    providerState.handle = {
      model: baseModel,
      streamFn: (_m: Model<string>, _ctx: TranscriptContext, opts?: { signal?: AbortSignal }) => {
        calls++;
        if (calls === 1) {
          const stream = createAssistantMessageEventStream();
          opts?.signal?.addEventListener('abort', () => {
            stream.push({
              type: 'error',
              reason: 'aborted',
              error: fauxAssistantMessage('', {
                stopReason: 'aborted',
                errorMessage: 'Request was aborted',
              }),
            });
            stream.end();
          });
          return stream;
        }
        return faux.streamSimple(baseModel, _ctx, opts as never);
      },
      modelFor: () => baseModel,
      models: { completeSimple: async () => fauxAssistantMessage('') },
    };
    faux.setResponses([fauxAssistantMessage('Recuperado tras el cuelgue.')]);

    const agent = await makeAgent([], {
      idleTimeoutMs: 50,
      runTimeoutMs: 5_000,
      retry: { attempts: 2, baseDelayMs: 1, maxDelayMs: 1 },
    });
    const res = await agent.run('dime algo');
    expect(calls).toBe(2);
    expect(res.error).toBeNull();
    expect(res.attempts).toBe(2);
    expect(res.text).toBe('Recuperado tras el cuelgue.');
  });

  it('/stop (abort external) NUNCA se reintenta', async () => {
    let calls = 0;
    const baseModel = faux.getModel();
    providerState.handle = {
      model: baseModel,
      streamFn: (_m: Model<string>, _ctx: TranscriptContext, opts?: { signal?: AbortSignal }) => {
        calls++;
        const stream = createAssistantMessageEventStream();
        opts?.signal?.addEventListener('abort', () => {
          stream.push({
            type: 'error',
            reason: 'aborted',
            error: fauxAssistantMessage('', {
              stopReason: 'aborted',
              errorMessage: 'Request was aborted',
            }),
          });
          stream.end();
        });
        return stream;
      },
      modelFor: () => baseModel,
      models: { completeSimple: async () => fauxAssistantMessage('') },
    };

    const agent = await makeAgent([], {
      idleTimeoutMs: 5_000,
      runTimeoutMs: 5_000,
      retry: { attempts: 3, baseDelayMs: 1, maxDelayMs: 1 },
    });
    const run = agent.run('hola');
    setTimeout(() => agent.abort('external'), 25);
    const res = await run;
    expect(calls).toBe(1);
    expect(res.attempts).toBe(1);
  });
});

describe('5. #reportAfterGuard limpio y contabilidad de tokens', () => {
  it('acumula el usage del informe del guardia en shared y espera waitForIdle si vence el timeout', async () => {
    vi.useFakeTimers();
    const lookupTool: AgentTool = {
      name: 'lookup',
      label: 'lookup',
      description: 'lookup',
      parameters: { type: 'object', properties: { q: { type: 'string' } } },
      execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
    } as unknown as AgentTool;

    const baseModel = faux.getModel();
    const toolCallMsg = (id: string): AssistantMessage => ({
      ...fauxAssistantMessage([fauxToolCall('lookup', { q: 'mismo' }, { id })], {
        stopReason: 'toolUse',
      }),
      usage: {
        input: 10,
        output: 5,
        cacheRead: 2,
        cacheWrite: 0,
        totalTokens: 17,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    const reportMsg: AssistantMessage = {
      ...fauxAssistantMessage('Informe final del guardia.'),
      usage: {
        input: 100,
        output: 25,
        cacheRead: 30,
        cacheWrite: 0,
        totalTokens: 155,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    };

    let hangGuard = false;
    let guardCalls = 0;
    providerState.handle = {
      model: baseModel,
      streamFn: (m: Model<string>, ctx: TranscriptContext, opts?: { signal?: AbortSignal }) => {
        if (JSON.stringify(ctx.messages).includes('Ya no tienes herramientas')) {
          guardCalls++;
          const stream = createAssistantMessageEventStream();
          if (hangGuard) {
            opts?.signal?.addEventListener('abort', () => {
              setTimeout(() => {
                stream.push({
                  type: 'error',
                  reason: 'aborted',
                  error: fauxAssistantMessage('', { stopReason: 'aborted' }),
                });
                stream.end();
              }, 200);
            });
            return stream;
          }
          queueMicrotask(() => {
            const partial: AssistantMessage = { ...reportMsg, content: [] };
            stream.push({ type: 'start', partial });
            stream.push({ type: 'text_start', contentIndex: 0, partial });
            stream.push({
              type: 'text_delta',
              contentIndex: 0,
              delta: 'Informe final del guardia.',
              partial: reportMsg,
            });
            stream.push({
              type: 'text_end',
              contentIndex: 0,
              content: 'Informe final del guardia.',
              partial: reportMsg,
            });
            stream.push({ type: 'done', reason: 'stop', message: reportMsg });
            stream.end(reportMsg);
          });
          return stream;
        }
        return faux.streamSimple(m, ctx, opts as never);
      },
      modelFor: () => baseModel,
      models: { completeSimple: async () => fauxAssistantMessage('') },
    };

    faux.setResponses([
      () => toolCallMsg('c1'),
      () => toolCallMsg('c2'),
      () => toolCallMsg('c3'),
      () => fauxAssistantMessage('interrupted'),
    ]);

    const agent = await makeAgent(
      [lookupTool],
      { maxToolCalls: 3 },
      { allow: ['lookup'], budgetMax: 2 },
    );
    const run1 = agent.run('busca');
    await vi.advanceTimersByTimeAsync(20);
    const r1 = await run1;
    expect(r1.text).toBe('Informe final del guardia.');
    expect(r1.inputTokens).toBeGreaterThanOrEqual(100);
    expect(r1.outputTokens).toBeGreaterThanOrEqual(25);
    expect(r1.cacheReadTokens).toBeGreaterThanOrEqual(30);

    // Ahora simulamos que el informe del guardia tarda > 60s: tras abortar, espera waitForIdle
    // para que el siguiente run no lance "Agent is already processing a prompt".
    hangGuard = true;
    guardCalls = 0;

    faux.setResponses([
      () => toolCallMsg('d1'),
      () => toolCallMsg('d2'),
      () => toolCallMsg('d3'),
      () => fauxAssistantMessage('interrupted'),
      () => fauxAssistantMessage('Siguiente turno sano.'),
    ]);

    const run2 = agent.run('otra');
    await vi.advanceTimersByTimeAsync(60_500);
    const r2 = await run2;
    expect(guardCalls).toBe(1);
    expect(r2.error).toBeTruthy();

    const run3 = agent.run('hola de nuevo');
    await vi.advanceTimersByTimeAsync(20);
    const r3 = await run3;
    expect(r3.error).toBeNull();
    expect(r3.text).toBe('Siguiente turno sano.');
  });
});

describe('6. Circuit breaker en PersonalAgent, delay=0 y guarda de visión en budgetBrake', () => {
  it('salta al fallback si el circuito primario está abierto y usa delay=0 al rotar clave o cambiar a fallback', async () => {
    const primary = faux.getModel();
    const fallback = faux.getModel('fallback-model') ?? { ...primary, id: 'fallback-model' };
    const wire: string[] = [];
    let keysLeft = [true, false];
    const rotateKey = vi.fn(() => keysLeft.shift() ?? false);

    providerState.handle = {
      model: primary,
      streamFn: (m: Model<string>, ctx: TranscriptContext, opts: unknown) => {
        wire.push(m.id);
        return faux.streamSimple(m, ctx, opts as never);
      },
      modelFor: () => primary,
      fallbackFor: () => fallback,
      fallbackChainFor: () => [fallback],
      rotateKey,
      models: { completeSimple: async () => fauxAssistantMessage('') },
    };

    const quotaErr: FauxResponseFactory = () =>
      fauxAssistantMessage('', { stopReason: 'error', errorMessage: '429 daily quota exhausted' });

    faux.setResponses([
      quotaErr,
      quotaErr,
      () => fauxAssistantMessage('ok desde fallback 1'),
      quotaErr,
      () => fauxAssistantMessage('ok desde fallback 2'),
      () => fauxAssistantMessage('tercer turno directo al fallback'),
    ]);

    // baseDelayMs muy alto (30_000 ms): si no usara delay = 0 al rotar/caer a fallback,
    // el test tardaría 60s y fallaría el timeout de Vitest.
    const agent = await makeAgent([], {
      fallbackModel: 'fallback-model',
      retry: { attempts: 2, baseDelayMs: 30_000, maxDelayMs: 30_000 },
    });

    const t0 = Date.now();
    const r1 = await agent.run('hola');
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(2_000);
    expect(r1.text).toBe('ok desde fallback 1');
    expect(wire).toEqual(['test-model', 'test-model', 'fallback-model']);
    // Primer fallo de cuota: el siguiente turno aún comprueba el primario antes de abrir circuito.
    expect(sharedCircuitBreaker.isOpen('test-provider:test-model')).toBe(false);

    wire.length = 0;
    keysLeft = [];
    const r2 = await agent.run('segunda');
    expect(r2.text).toBe('ok desde fallback 2');
    expect(wire).toEqual(['test-model', 'fallback-model']);
    expect(sharedCircuitBreaker.isOpen('test-provider:test-model')).toBe(true);

    // Tercer turno: circuito abierto -> salta directo a fallback-model sin volver a golpear test-model.
    wire.length = 0;
    const r3 = await agent.run('tercera');
    expect(r3.text).toBe('tercer turno directo al fallback');
    expect(wire).toEqual(['fallback-model']);
  });

  it('budgetBrake no envía imágenes a un modelo barato sin visión ni cambia si candidate.id === currentModel.id', async () => {
    const primary = {
      ...faux.getModel(),
      id: 'grande',
      input: ['text', 'image'] as Array<'text' | 'image'>,
    };
    const textOnlyCheap: Model<string> = { ...primary, id: 'barato-sin-imagen', input: ['text'] };
    const wire: string[] = [];

    providerState.handle = {
      model: primary,
      streamFn: (m: Model<string>, ctx: TranscriptContext, opts: unknown) => {
        wire.push(m.id);
        return faux.streamSimple(m, ctx, opts as never);
      },
      modelFor: () => primary,
      modelById: (id: string) =>
        id === 'grande' ? primary : id === 'barato-sin-imagen' ? textOnlyCheap : undefined,
      models: { completeSimple: async () => fauxAssistantMessage('') },
    };

    faux.setResponses([fauxAssistantMessage('con visión'), fauxAssistantMessage('mismo modelo')]);

    let brakeTarget = 'barato-sin-imagen';
    const agent = await makeAgent(
      [],
      { model: 'grande' },
      { budgetBrake: () => ({ model: brakeTarget, reason: 'freno activo' }) },
    );

    const r1 = await agent.run('mira esta foto', [
      { type: 'image', mimeType: 'image/png', data: 'abc' },
    ]);
    expect(r1.text).toBe('con visión');
    expect(wire).toEqual(['grande']);

    brakeTarget = 'grande';
    const r2 = await agent.run('sin fotos pero mismo id');
    expect(r2.text).toBe('mismo modelo');
    expect(wire).toEqual(['grande', 'grande']);
  });
});

describe('7. Compactación paralela e historial con cola en renderForSummary', () => {
  it('compactHistory lanza extractFacts y summarize en paralelo (Promise.all)', async () => {
    const msgs: AgentMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'a'.repeat(1_600) }], timestamp: 1 },
      { role: 'assistant', content: [{ type: 'text', text: 'b'.repeat(1_600) }], timestamp: 2 },
      { role: 'user', content: [{ type: 'text', text: 'reciente' }], timestamp: 3 },
      { role: 'assistant', content: [{ type: 'text', text: 'ok' }], timestamp: 4 },
    ] as unknown as AgentMessage[];

    let releaseSummarize!: (v: string) => void;
    let releaseFacts!: (v: string[]) => void;
    let extractStarted = false;
    let summarizeStarted = false;

    const p = compactHistory(
      msgs,
      () => {
        summarizeStarted = true;
        return new Promise<string>((resolve) => {
          releaseSummarize = resolve;
        });
      },
      { triggerTokens: 200, keepRecentTokens: 50 },
      () => {
        extractStarted = true;
        return new Promise<string[]>((resolve) => {
          releaseFacts = resolve;
        });
      },
    );

    await Promise.resolve();
    // Ambos deben haberse iniciado antes de que ninguno resuelva.
    expect(extractStarted).toBe(true);
    expect(summarizeStarted).toBe(true);

    releaseFacts(['El usuario usa TypeScript']);
    releaseSummarize('Objetivo: probar paralelismo');

    const res = await p;
    expect(res.compacted).toBe(true);
    expect(res.facts).toEqual(['El usuario usa TypeScript']);
    expect(res.factsFailed).toBe(false);
  });

  it('renderForSummary conserva cabecera y cola de toolResult (errores/precios/URLs al final)', () => {
    const head = 'INICIO_IMPORTANTE '.repeat(12);
    const middle = 'relleno_del_medio '.repeat(80);
    const tail = 'PRECIO_FINAL=49.99 EUR https://ejemplo.es/oferta ERROR_TIMEOUT';
    const rendered = renderForSummary([
      {
        role: 'toolResult',
        toolCallId: 't1',
        content: [{ type: 'text', text: `${head}${middle}${tail}` }],
      } as unknown as AgentMessage,
    ]);
    expect(rendered).toContain('INICIO_IMPORTANTE');
    expect(rendered).toContain('caracteres omitidos');
    expect(rendered).toContain(tail);
    expect(rendered.length).toBeLessThan(900);
    expect(rendered.split('\n')).toHaveLength(1);
  });
});

describe('8. friendlyError fixes y cheapModelFor con primaryModel', () => {
  it('evita falso positivo en "512 tokens" y conserva 529/503', () => {
    expect(isOutageError('512 tokens')).toBe(false);
    expect(friendlyModelError('512 tokens')).not.toMatch(/caído o saturado/);
    expect(isOutageError('API error 529 overloaded')).toBe(true);
    expect(isOutageError('Request failed with status 503')).toBe(true);
  });

  it('clasifica context_length_exceeded, context_window_exceeded y max_tokens_exceeded como TOO_LONG', () => {
    for (const msg of [
      'context_length_exceeded',
      'context_window_exceeded',
      'max_tokens_exceeded',
    ]) {
      expect(friendlyModelError(msg)).toMatch(/demasiado larga/);
      expect(isOutageError(msg)).toBe(false);
      expect(modelErrorCard(msg)).toEqual({ kind: 'bloqueante', action: 'compactar' });
    }
  });

  it('clasifica insufficient_quota, billing_hard_limit y credit balance is too low como NO_FUNDS antes de RATE_LIMIT', () => {
    for (const msg of [
      '429 insufficient_quota: check billing',
      'billing_hard_limit reached',
      'Your credit balance is too low to access the API',
    ]) {
      expect(friendlyModelError(msg)).toMatch(/no hay saldo/);
      expect(isOutageError(msg)).toBe(false);
      expect(modelErrorCard(msg)).toEqual({ kind: 'bloqueante', action: 'estado' });
    }
  });

  it('distingue 401 (clave + /estado o pa doctor) de 403/forbidden sin palabras de clave', () => {
    const err401 = friendlyModelError('401 Unauthorized');
    expect(err401).toMatch(/clave/);
    expect(err401).toContain('/estado');
    expect(err401).toContain('pa doctor');
    expect(isOutageError('401 Unauthorized')).toBe(false);

    const err403 = friendlyModelError('403 Forbidden');
    expect(err403).toMatch(/denegado el acceso|permiso/i);
    expect(err403).not.toContain('403 Forbidden');
    expect(isOutageError('403 Forbidden')).toBe(false);
    expect(modelErrorCard('403 Forbidden')).toEqual({ kind: 'bloqueante', action: 'estado' });
  });

  it('cheapModelFor salta primaryModel (case-insensitive) y es retrocompatible', () => {
    expect(
      cheapModelFor(
        { fastModel: ' GPT-4o ', utilityModel: 'gpt-4o-mini', fallbackModel: 'fallback' },
        'gpt-4o',
      ),
    ).toBe('gpt-4o-mini');
    expect(
      cheapModelFor({ fastModel: 'same', utilityModel: ' SAME ' }, '  same  '),
    ).toBeUndefined();
    expect(cheapModelFor({ fastModel: 'rapido', utilityModel: 'barato' })).toBe('rapido');
  });
});
