import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import {
  classifyCircuitError,
  ModelCircuitBreaker,
  sharedCircuitBreaker,
} from '../src/core/circuit-breaker.js';
import { isBillingError, isQuotaError, isTransientProviderError } from '../src/core/retry.js';

/**
 * P0 failover HTTP 402. #2896 metió el salto a un respaldo de otro
 * proveedor/origen; quedaban tres huecos: el clasificador solo veía un 402
 * al principio del mensaje, el circuito era el de cuota (2 fallos, así que el
 * turno siguiente volvía a golpear el principal sin saldo) y se podía saltar
 * a un respaldo en enfriamiento. Además el respaldo gratuito por defecto
 * (space-bunny-free, mismo endpoint) quedaba fuera pese a no tirar del saldo
 * denegado. Esto lo cierra: clasificador amplio, circuito `billing` abierto
 * al primer fallo con cooldown largo, salto acotado a cada respaldo
 * disponible una sola vez, sin rotar clave, sin reintentar el mismo destino
 * y sin repetir un turno que ya ejecutó herramientas.
 */
const stateDir = mkdtempSync(join(tmpdir(), 'pa-failover-402-'));
process.env.PA_STATE_DIR = stateDir;
process.env.PA_VAULT_BACKEND = 'portable';
process.env.PA_SECRET_PROVIDER_APIKEY = 'test-key-never-used';
process.env.PA_API_KEY = 'test-key-never-used';

const providerState = vi.hoisted(() => ({ handle: null as unknown }));
vi.mock('../src/core/provider.js', async (orig) => ({
  ...(await orig<typeof import('../src/core/provider.js')>()),
  createProviderHandle: async () => providerState.handle,
}));
vi.mock('../src/log.js', () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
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
  retry: { attempts: 1, baseDelayMs: 1, maxDelayMs: 1 },
  maxToolCalls: 20,
  browserChannel: 'chromium',
  downloadCookiesBrowser: '',
  curlImpersonatePath: '',
};

type FauxCore = ReturnType<typeof createFauxCore>;

let faux: FauxCore;
let wire: string[];
let contexts: string[];
let gateSeq = 0;

const billing = (): AssistantMessage =>
  fauxAssistantMessage('', {
    stopReason: 'error',
    errorMessage: 'HTTP 402: insufficient funds',
  });
const ok = (): AssistantMessage => fauxAssistantMessage('hecho desde el respaldo');

function handle(opts: { chain: string[]; keys?: boolean[]; sameProvider?: boolean }) {
  const model = faux.getModel();
  const named = (id: string) =>
    ({
      ...model,
      id,
      ...(opts.sameProvider
        ? {}
        : { provider: `backup-${id}`, baseUrl: `https://${id}.example.test/v1` }),
    }) as typeof model;
  const keyTurns = [...(opts.keys ?? [])];
  const rotateKey = vi.fn(() => keyTurns.shift() ?? false);
  providerState.handle = {
    model,
    streamFn: ((m: { id: string }, ctx: unknown, o: unknown) => {
      wire.push(m.id);
      contexts.push(JSON.stringify(ctx));
      return (faux.streamSimple as (...a: unknown[]) => unknown)(m, ctx, o);
    }) as never,
    modelFor: () => model,
    models: { completeSimple: async () => fauxAssistantMessage('') },
    fallbackFor: opts.chain.length ? () => named(opts.chain[0] as string) : undefined,
    fallbackChainFor: opts.chain.length ? () => opts.chain.map(named) : undefined,
    rotateKey: opts.keys?.length ? rotateKey : undefined,
  };
  return { rotateKey };
}

async function agent(tools: AgentTool[] = [], attempts = 1) {
  const gate = new Gate({
    dbPath: join(stateDir, `gate-${gateSeq++}.db`),
    grantWindowMs: 0,
    approver: () => true,
  });
  return PersonalAgent.create(
    { ...CONFIG, retry: { attempts, baseDelayMs: 1, maxDelayMs: 1 } },
    tools,
    gate,
    'test',
    { sessionId: `failover-402-${gateSeq}`, desktop: false, iterationBudget: { max: 10 } },
  );
}

beforeEach(() => {
  sharedCircuitBreaker.reset();
  wire = [];
  contexts = [];
  faux = createFauxCore({
    provider: 'test-provider',
    models: [{ id: 'test-model' }],
    tokenSize: { min: 10_000, max: 10_000 },
  });
});

afterEach(() => {
  sharedCircuitBreaker.reset();
  vi.restoreAllMocks();
});

describe('isBillingError: 402 permanente para el destino, elegible para failover', () => {
  it('reconoce el 402 y sus equivalentes textuales', () => {
    for (const m of [
      'HTTP 402: insufficient funds',
      '402 Payment Required',
      '402 insufficient account funds',
      'Error 402',
      'status: 402',
      'insufficient credits',
      'billing_hard_limit reached',
      'Your credit balance is too low to access the API',
    ]) {
      expect(isBillingError(m), m).toBe(true);
      // Ni transitorio (no reintentar el mismo destino) ni cuota (no rotar clave).
      expect(isTransientProviderError(m), m).toBe(false);
      expect(isQuotaError(m), m).toBe(false);
    }
  });

  it('no confunde ids, menciones ni otros códigos con un 402', () => {
    for (const m of [
      '503 Service Unavailable (request id gen-1730401234-abc)',
      'upstream request failed, trace 98404217',
      '401 invalid api key',
      '429 daily quota exhausted',
      '500 Endpoint is unavailable',
      'see the 402 documentation for billing',
    ]) {
      expect(isBillingError(m), m).toBe(false);
    }
    expect(isBillingError(null)).toBe(false);
    expect(isBillingError(undefined)).toBe(false);
    expect(isBillingError('')).toBe(false);
  });
});

describe('circuito billing: abre al primer 402 con enfriamiento largo', () => {
  it('clasifica 402 como billing y la cuota 429 sigue siendo quota', () => {
    expect(classifyCircuitError('HTTP 402: insufficient funds')).toBe('billing');
    expect(classifyCircuitError('insufficient funds')).toBe('billing');
    expect(classifyCircuitError('429 daily quota exhausted')).toBe('quota');
    expect(classifyCircuitError('insufficient_quota')).toBe('quota');
  });

  it('un solo fallo billing abre 180s; pickAvailableStrict no devuelve abiertos', () => {
    const cb = new ModelCircuitBreaker({ now: () => 1_000 });
    cb.recordFailure('p:principal', 'billing', 1_000);
    expect(cb.isOpen('p:principal', 1_000)).toBe(true);
    expect(cb.remainingMs('p:principal', 1_000)).toBe(180_000);
    expect(cb.isOpen('p:principal', 181_001)).toBe(false);
    expect(cb.pickAvailableStrict(['p:principal', 'p:respaldo'], 2_000)).toBe('p:respaldo');
    cb.recordFailure('p:respaldo', 'billing', 2_000);
    expect(cb.pickAvailableStrict(['p:principal', 'p:respaldo'], 3_000)).toBeUndefined();
    cb.recordSuccess('p:principal');
    expect(cb.isOpen('p:principal', 3_000)).toBe(false);
  });
});

describe('failover 402 en PersonalAgent', () => {
  it('salta al respaldo configurado sin rotar clave y el turno siguiente va directo a él', async () => {
    const h = handle({ chain: ['respaldo'], keys: [true] });
    faux.setResponses([billing, ok]);
    const a = await agent();
    const result = await a.run('hola');
    expect(result.error).toBeFalsy();
    expect(result.text).toBe('hecho desde el respaldo');
    expect(result.usedModel).toBe('respaldo');
    expect(wire).toEqual(['test-model', 'respaldo']);
    expect(h.rotateKey).not.toHaveBeenCalled();
    expect(sharedCircuitBreaker.isOpen('test-provider:test-model')).toBe(true);

    // Cooldown: el siguiente turno no vuelve a golpear el principal sin saldo.
    wire = [];
    faux.setResponses([ok]);
    const second = await a.run('otra');
    expect(second.error).toBeFalsy();
    expect(wire).toEqual(['respaldo']);
  });

  it('si el respaldo también devuelve 402, prueba el siguiente y luego para (sin bucle)', async () => {
    handle({ chain: ['respaldo-1', 'respaldo-2'], keys: [true] });
    // La cuarta respuesta nunca debe consumirse: cada destino, una sola vez.
    faux.setResponses([billing, billing, billing, ok]);
    const result = await (await agent([], 3)).run('hola');
    expect(result.error).toMatch(/402/);
    expect(wire).toEqual(['test-model', 'respaldo-1', 'respaldo-2']);
    expect(sharedCircuitBreaker.isOpen('test-provider:test-model')).toBe(true);
    expect(sharedCircuitBreaker.isOpen('backup-respaldo-1:respaldo-1')).toBe(true);
    expect(sharedCircuitBreaker.isOpen('backup-respaldo-2:respaldo-2')).toBe(true);
  });

  it('sin respaldo configurado no se inventa ninguno ni reintenta el mismo destino', async () => {
    const h = handle({ chain: [], keys: [true] });
    faux.setResponses([billing, ok]);
    const result = await (await agent([], 3)).run('hola');
    expect(result.error).toMatch(/402/);
    expect(wire).toEqual(['test-model']);
    expect(h.rotateKey).not.toHaveBeenCalled();
    expect(sharedCircuitBreaker.isOpen('test-provider:test-model')).toBe(true);
  });

  it('no salta a un respaldo cuyo circuito sigue en enfriamiento', async () => {
    handle({ chain: ['respaldo'] });
    sharedCircuitBreaker.recordFailure('backup-respaldo:respaldo', 'billing');
    faux.setResponses([billing, ok]);
    const result = await (await agent()).run('hola');
    expect(result.error).toMatch(/402/);
    expect(wire).toEqual(['test-model']);
  });

  it('un respaldo gratuito del mismo proveedor sí recibe el failover; un alias de pago no', async () => {
    handle({ chain: ['respaldo-free'], sameProvider: true });
    faux.setResponses([billing, ok]);
    const free = await (await agent()).run('hola');
    expect(free.error).toBeFalsy();
    expect(wire).toEqual(['test-model', 'respaldo-free']);

    sharedCircuitBreaker.reset();
    wire = [];
    handle({ chain: ['respaldo-de-pago'], sameProvider: true, keys: [true] });
    faux.setResponses([billing, ok]);
    const paid = await (await agent()).run('hola');
    expect(paid.error).toMatch(/402/);
    expect(wire).toEqual(['test-model']);
  });

  it('tras ejecutar una herramienta no se repite el turno en el respaldo', async () => {
    handle({ chain: ['respaldo'] });
    let executions = 0;
    const tool = {
      name: 'anotar',
      label: 'Anotar',
      description: 'Anota algo una sola vez',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        executions++;
        return { content: [{ type: 'text', text: 'anotado' }], details: {} };
      },
    } as unknown as AgentTool;
    faux.setResponses([
      () =>
        fauxAssistantMessage([fauxToolCall('anotar', {}, { id: 'c1' })], {
          stopReason: 'toolUse',
        }),
      billing,
      ok,
    ]);
    const result = await (await agent([tool])).run('anota esto');
    // Sin duplicar acciones: el turno muere con el 402 antes que repetir en
    // otro modelo un turno que ya ejecutó herramientas. El circuito billing
    // queda abierto, así que el turno siguiente irá directo al respaldo.
    expect(result.error).toMatch(/402/);
    expect(executions).toBe(1);
    expect(wire).toEqual(['test-model', 'test-model']);
    expect(sharedCircuitBreaker.isOpen('test-provider:test-model')).toBe(true);
  });
});
