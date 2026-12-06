import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type {
  AssistantMessage,
  FauxResponseFactory,
  TranscriptContext,
} from '@earendil-works/pi-ai';
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';

/**
 * End-to-end loop against a scripted provider: the real `PersonalAgent` and the
 * real `Gate`, a fake model that answers from a queue, and fake tools that record
 * whether they ever ran. No network and no real state dir.
 *
 * The provider handle is mocked because `PersonalAgent.create` builds one
 * internally; every other moving part (agent loop, gate, budget, hooks) is the
 * production implementation.
 */
const stateDir = mkdtempSync(join(tmpdir(), 'pa-e2e-agent-'));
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
type Agent = Awaited<ReturnType<typeof PersonalAgent.create>>;

let faux: FauxCore;
let contexts: TranscriptContext[];

/** One scripted model turn, recording the context the provider received. */
function scripted(build: () => AssistantMessage): FauxResponseFactory {
  return (context) => {
    contexts.push(context);
    return build();
  };
}

function tool(name: string, ran: string[]): AgentTool {
  return {
    name,
    label: name,
    description: `fake ${name}`,
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    execute: async (_id: string, args: unknown) => {
      ran.push(`${name}:${(args as { query: string }).query}`);
      return { content: [{ type: 'text', text: `res-${name}` }], details: {} };
    },
  } as unknown as AgentTool;
}

let gateSeq = 0;
const asked: string[] = [];

function makeGate(): InstanceType<typeof Gate> {
  return new Gate({
    dbPath: join(stateDir, `gate-${gateSeq++}.db`),
    grantWindowMs: 0,
    allow: ['lookup'],
    approver: (c: { tool: string }) => {
      asked.push(c.tool);
      return false;
    },
  });
}

const varias = (id: string, pasos: unknown[]): AssistantMessage =>
  fauxAssistantMessage([fauxToolCall('varias', { pasos } as never, { id })], {
    stopReason: 'toolUse',
  });

beforeEach(() => {
  contexts = [];
  asked.length = 0;
  faux = createFauxCore({
    provider: 'test-provider',
    models: [{ id: 'test-model' }],
    tokenSize: { min: 10_000, max: 10_000 },
  });
  const model = faux.getModel();
  providerState.handle = {
    model,
    streamFn: faux.streamSimple,
    modelFor: () => model,
    models: { completeSimple: async () => fauxAssistantMessage('') },
    fallbackFor: undefined,
  };
});

afterEach(() => {
  delete process.env.PA_MULTI;
});

async function agentWith(ran: string[]): Promise<Agent> {
  return PersonalAgent.create(
    { ...CONFIG },
    [tool('lookup', ran), tool('peligro', ran)],
    makeGate(),
    'test',
    { sessionId: 'multi', desktop: false, iterationBudget: { max: 10 } },
  );
}

describe('varias dentro del agente real', () => {
  it('sin PA_MULTI la herramienta no existe', async () => {
    const ran: string[] = [];
    faux.setResponses([
      scripted(() =>
        fauxAssistantMessage([fauxToolCall('lookup', { query: 'a' }, { id: 'c0' })], {
          stopReason: 'toolUse',
        }),
      ),
      scripted(() => fauxAssistantMessage('hecho')),
    ]);
    const agent = await agentWith(ran);
    await agent.run('lee a');
    const names = agent.agent.state.tools.map((t) => t.name);
    expect(names).toContain('lookup');
    expect(names).not.toContain('varias');
  });

  it('dos lecturas en UNA llamada: un viaje al modelo menos que sueltas, mismo resultado', async () => {
    process.env.PA_MULTI = '1';
    const ran: string[] = [];
    faux.setResponses([
      scripted(() =>
        varias('c1', [
          { tool: 'lookup', args: { query: 'a' } },
          { tool: 'lookup', args: { query: 'b' } },
        ]),
      ),
      scripted(() => fauxAssistantMessage('listo')),
    ]);
    const agent = await agentWith(ran);
    const result = await agent.run('lee a y b');
    expect(ran).toEqual(['lookup:a', 'lookup:b']);
    expect(contexts).toHaveLength(2);
    expect(agent.agent.state.tools.map((t) => t.name)).toContain('varias');
    expect(result.text).toBe('listo');
    expect(asked).toEqual([]);
  });

  it('un paso sin permiso pregunta por sí mismo, se deniega, y los siguientes no corren', async () => {
    process.env.PA_MULTI = '1';
    const ran: string[] = [];
    faux.setResponses([
      scripted(() =>
        varias('c1', [
          { tool: 'lookup', args: { query: 'a' } },
          { tool: 'peligro', args: { query: 'x' } },
          { tool: 'lookup', args: { query: 'c' } },
        ]),
      ),
      scripted(() => fauxAssistantMessage('parado')),
    ]);
    const agent = await agentWith(ran);
    await agent.run('haz tres cosas');
    expect(ran).toEqual(['lookup:a']);
    expect(asked).toEqual(['peligro']);
    const last = JSON.stringify(contexts[1]?.messages ?? []);
    expect(last).toContain('NO se ejecutaron');
  });

  it('ocho acciones iguales dentro de una llamada ven el detector de bucles del run', async () => {
    process.env.PA_MULTI = '1';
    const ran: string[] = [];
    const igual = { tool: 'lookup', args: { query: 'x' } };
    faux.setResponses([
      scripted(() =>
        varias(
          'c1',
          Array.from({ length: 8 }, () => igual),
        ),
      ),
      scripted(() => fauxAssistantMessage('informe del guard')),
      scripted(() => fauxAssistantMessage('informe del guard')),
    ]);
    const agent = await agentWith(ran);
    const result = await agent.run('repite');
    expect(ran.length).toBeLessThan(8);
    expect(ran.length).toBeLessThanOrEqual(2);
    expect(result.toolCalls).toBeGreaterThan(ran.length);
  });

  it('la misma llamada varias repetida en turnos seguidos también se detiene', async () => {
    process.env.PA_MULTI = '1';
    const ran: string[] = [];
    const paso = [{ tool: 'lookup', args: { query: 'x' } }];
    faux.setResponses([
      scripted(() => varias('c1', paso)),
      scripted(() => varias('c2', paso)),
      scripted(() => varias('c3', paso)),
      scripted(() => varias('c4', paso)),
      scripted(() => fauxAssistantMessage('informe')),
      scripted(() => fauxAssistantMessage('informe')),
    ]);
    const agent = await agentWith(ran);
    await agent.run('repite');
    expect(ran.length).toBeLessThanOrEqual(2);
  });
});
