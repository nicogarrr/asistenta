import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { AssistantMessage, Context as TranscriptContext } from '@earendil-works/pi-ai';
import { createFauxCore, fauxAssistantMessage } from '@earendil-works/pi-ai';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';

/**
 * Freno de presupuesto diario (F2) en el agente: con el freno activo, los
 * turnos nuevos van al modelo barato aunque la tarea sea difícil; sin freno,
 * todo como antes; con una aprobación pendiente o con /modelo, no se degrada.
 * Agente real contra un proveedor de pega con dos modelos que responden
 * distinto (mismo patrón que meta-modelo-rapido.test.ts).
 */
const stateDir = mkdtempSync(join(tmpdir(), 'pa-budget-brake-agent-'));
process.env.PA_STATE_DIR = stateDir;
process.env.PA_VAULT_BACKEND = 'portable';
process.env.PA_SECRET_PROVIDER_APIKEY = 'test-key-never-used';
process.env.PA_API_KEY = 'test-key-never-used';

const providerState = vi.hoisted(() => ({ handle: null as unknown }));
vi.mock('../src/core/provider.js', () => ({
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
  model: 'grande',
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
  retry: { attempts: 0, baseDelayMs: 1, maxDelayMs: 1 },
  maxToolCalls: 20,
  browserChannel: 'chromium',
  downloadCookiesBrowser: '',
  curlImpersonatePath: '',
};

const tool = {
  name: 'lookup',
  label: 'lookup',
  description: 'fake',
  parameters: { type: 'object', properties: {} },
  execute: async () => ({ content: [{ type: 'text', text: 'x' }], details: {} }),
} as unknown as AgentTool;

let seen: string[];
let failCheap: boolean;

beforeEach(() => {
  seen = [];
  failCheap = false;
  const faux = createFauxCore({
    provider: 'test-provider',
    models: [{ id: 'grande' }, { id: 'rapido' }, { id: 'otro' }],
    tokenSize: { min: 10_000, max: 10_000 },
  });
  const reply = (_ctx: TranscriptContext, _o: unknown, _s: unknown, model: { id: string }) => {
    seen.push(model.id);
    if (model.id === 'rapido' && failCheap) {
      return fauxAssistantMessage('', { stopReason: 'error', errorMessage: '404 model not found' });
    }
    return fauxAssistantMessage(`respuesta de ${model.id}`) as AssistantMessage;
  };
  faux.setResponses(Array.from({ length: 10 }, () => reply));
  const grande = faux.getModel('grande') ?? faux.getModel();
  const rapido = faux.getModel('rapido') ?? faux.getModel();
  const otro = faux.getModel('otro') ?? faux.getModel();
  providerState.handle = {
    model: grande,
    streamFn: faux.streamSimple,
    modelFor: () => grande,
    modelById: (id: string) => ({ rapido, grande, otro })[id],
    models: { completeSimple: async () => fauxAssistantMessage('') },
    fallbackFor: undefined,
  };
});

function gate(): InstanceType<typeof Gate> {
  return new Gate({
    dbPath: join(stateDir, `gate-${Math.random()}.db`),
    grantWindowMs: 0,
    allow: ['lookup'],
    approver: () => true,
  });
}

async function agent(
  config: Partial<Config> = {},
  budgetBrake?: () => { model: string; reason: string } | null,
) {
  return PersonalAgent.create({ ...CONFIG, ...config }, [tool], gate(), 'test', {
    sessionId: `brake-${Math.random()}`,
    desktop: false,
    ...(budgetBrake ? { budgetBrake } : {}),
  });
}

const brakeOn = () => ({ model: 'rapido', reason: 'presupuesto diario superado' });
const brakeOff = () => null;

describe('freno de presupuesto en el agente', () => {
  it('con el freno activo, hasta la tarea difícil va al modelo barato', async () => {
    const a = await agent({ fastModel: 'rapido' }, brakeOn);
    const r = await a.run('investiga los mejores portátiles de 2026');
    expect(r.text).toContain('respuesta de rapido');
    expect(seen).toEqual(['rapido']);
    // El barato es solo por run: el agente vuelve al principal.
    expect(a.agent.state.model.id).toBe('grande');
  });

  it('sin freno, la tarea difícil va al principal como antes', async () => {
    const a = await agent({ fastModel: 'rapido' }, brakeOff);
    const r = await a.run('investiga los mejores portátiles de 2026');
    expect(r.text).toContain('respuesta de grande');
    expect(seen).toEqual(['grande']);
  });

  it('sin hook de freno, nada cambia', async () => {
    const a = await agent({ fastModel: 'rapido' });
    await a.run('investiga los mejores portátiles de 2026');
    expect(seen).toEqual(['grande']);
  });

  it('con una aprobación pendiente no se degrada el turno', async () => {
    const a = await agent({ fastModel: 'rapido' }, brakeOn);
    a.setAwaitingApproval(true);
    try {
      const r = await a.run('investiga los mejores portátiles de 2026');
      expect(r.text).toContain('respuesta de grande');
      expect(seen).toEqual(['grande']);
    } finally {
      a.setAwaitingApproval(false);
    }
    // Sin la aprobación pendiente, el mismo freno sí degrada.
    const r2 = await a.run('investiga los mejores portátiles de 2026');
    expect(r2.text).toContain('respuesta de rapido');
  });

  it('/modelo manda sobre el freno', async () => {
    const a = await agent({ fastModel: 'rapido', extraModels: ['otro'] }, brakeOn);
    expect(a.chooseModel('otro').ok).toBe(true);
    await a.run('investiga los mejores portátiles de 2026');
    expect(seen).toEqual(['otro']);
  });

  it('si el barato falla, el turno se repite con el principal: el freno no bloquea responder', async () => {
    failCheap = true;
    const a = await agent({ fastModel: 'rapido' }, brakeOn);
    const r = await a.run('investiga los mejores portátiles de 2026');
    expect(r.error).toBeFalsy();
    expect(r.text).toContain('respuesta de grande');
    expect(seen).toEqual(['rapido', 'grande']);
    expect(a.agent.state.model.id).toBe('grande');
  });
});
