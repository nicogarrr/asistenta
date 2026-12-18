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

const stateDir = mkdtempSync(join(tmpdir(), 'pa-daemon-estabilidad-'));
process.env.PA_STATE_DIR = stateDir;
process.env.PA_VAULT_BACKEND = 'portable';
process.env.PA_SECRET_PROVIDER_APIKEY = 'test-key-never-used';
process.env.PA_API_KEY = 'test-key-never-used';

const logMocks = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

const providerState = vi.hoisted(() => ({ handle: null as unknown }));

const telegramHarness = vi.hoisted(() => ({
  calls: [] as string[],
  handler: ((method: string) => {
    if (method === 'sendMessage') {
      return {
        ok: true,
        result: {
          message_id: 101,
          date: Math.floor(Date.now() / 1000),
          chat: { id: 42, type: 'private' },
          text: '¿Permiso?',
        },
      };
    }
    return { ok: true, result: true };
  }) as (method: string) => unknown,
}));

vi.mock('../src/log.js', () => ({
  log: logMocks,
  logHost: vi.fn(),
  redact: (fields: Record<string, unknown>): Record<string, unknown> => fields,
}));

vi.mock('../src/core/provider.js', () => ({
  createProviderHandle: async () => providerState.handle,
}));

vi.mock('grammy', async (original) => {
  const real = await original<typeof import('grammy')>();
  class Bot extends real.Bot {
    constructor(token: string) {
      super(token, {
        botInfo: {
          id: 99,
          is_bot: true,
          first_name: 'Test',
          username: 'test_bot',
          can_join_groups: true,
          can_read_all_group_messages: false,
          supports_inline_queries: false,
          can_connect_to_business: false,
          has_main_web_app: false,
          has_topics_enabled: false,
          allows_users_to_create_topics: false,
          can_manage_bots: false,
          supports_join_request_queries: false,
          supports_guest_queries: false,
          needs_inline_query_location: false,
          has_topic_sidebar: false,
        },
        client: {
          fetch: (async (url: string) => {
            const method = String(url).split('/').pop() ?? '';
            telegramHarness.calls.push(method);
            return { json: async () => telegramHarness.handler(method) };
          }) as never,
        },
      });
    }
  }
  return { ...real, Bot };
});

const { TelegramChannel } = await import('../src/channels/telegram.js');
const { PersonalAgent } = await import('../src/core/agent.js');
const { Gate } = await import('../src/permissions.js');

afterAll(() => {
  rmSync(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('TelegramChannel: caducidad de aprobaciones sin spam de edición', () => {
  beforeEach(() => {
    logMocks.debug.mockClear();
    logMocks.info.mockClear();
    logMocks.warn.mockClear();
    logMocks.error.mockClear();
    telegramHarness.calls = [];
    telegramHarness.handler = (method) => {
      if (method === 'sendMessage') {
        return {
          ok: true,
          result: {
            message_id: 101,
            date: Math.floor(Date.now() / 1000),
            chat: { id: 42, type: 'private' },
            text: '¿Permiso?',
          },
        };
      }
      return { ok: true, result: true };
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('ignora GrammyError 400 "message is not modified" al expirar sin registrar warn', async () => {
    vi.useFakeTimers();
    telegramHarness.handler = (method) => {
      if (method === 'sendMessage') {
        return {
          ok: true,
          result: {
            message_id: 101,
            date: Math.floor(Date.now() / 1000),
            chat: { id: 42, type: 'private' },
            text: '¿Permiso?',
          },
        };
      }
      return {
        ok: false,
        error_code: 400,
        description: 'Bad Request: message is not modified',
      };
    };

    const channel = new TelegramChannel({
      token: 'fake:token',
      allowedUserIds: [7],
      approvalTtlMs: 20,
      approvalNudgeMs: 0,
    });

    const pending = channel.offerApproval('ap-1', '42', '¿Ejecutar?');
    await vi.advanceTimersByTimeAsync(25);
    const choice = await pending;
    expect(choice.approved).toBe(false);
    // Da tiempo a SendLanes (perChatGapMs) para despachar ambas llamadas de #markApprovalExpired.
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => {
      expect(telegramHarness.calls).toContain('editMessageText');
      expect(telegramHarness.calls).toContain('editMessageReplyMarkup');
    });
    expect(logMocks.warn).not.toHaveBeenCalled();
  });

  it('sigue registrando warn en errores reales (p. ej. 500) al expirar', async () => {
    vi.useFakeTimers();
    telegramHarness.handler = (method) => {
      if (method === 'sendMessage') {
        return {
          ok: true,
          result: {
            message_id: 101,
            date: Math.floor(Date.now() / 1000),
            chat: { id: 42, type: 'private' },
            text: '¿Permiso?',
          },
        };
      }
      return {
        ok: false,
        error_code: 500,
        description: 'Internal Server Error',
      };
    };

    const channel = new TelegramChannel({
      token: 'fake:token',
      allowedUserIds: [7],
      approvalTtlMs: 20,
      approvalNudgeMs: 0,
    });

    const pending = channel.offerApproval('ap-2', '42', '¿Ejecutar?');
    await vi.advanceTimersByTimeAsync(25);
    const choice = await pending;
    expect(choice.approved).toBe(false);

    // #throttled reintenta 500 con backoff (1s + 2s + 4s) por cada una de las 2 llamadas.
    await vi.advanceTimersByTimeAsync(20_000);
    await vi.waitFor(() => {
      expect(logMocks.warn).toHaveBeenCalledWith(
        'approval expiry stamp failed',
        expect.objectContaining({ error: expect.stringContaining('500') }),
      );
      expect(logMocks.warn).toHaveBeenCalledWith(
        'approval expiry keyboard clear failed',
        expect.objectContaining({ error: expect.stringContaining('500') }),
      );
    });
  });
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
  maxToolCalls: 60,
  browserChannel: 'chromium',
  downloadCookiesBrowser: '',
  curlImpersonatePath: '',
};

type FauxCore = ReturnType<typeof createFauxCore>;
type Agent = Awaited<ReturnType<typeof PersonalAgent.create>>;

let faux: FauxCore;
let contexts: TranscriptContext[];
let gateSeq = 0;

function scripted(build: () => AssistantMessage): FauxResponseFactory {
  return (context) => {
    contexts.push(context);
    return build();
  };
}

function fakeTool(name: string): { tool: AgentTool; ran: Record<string, unknown>[] } {
  const ran: Record<string, unknown>[] = [];
  const tool = {
    name,
    label: name,
    description: `fake ${name} tool`,
    parameters: { type: 'object', properties: { query: { type: 'string' } } },
    execute: async (_id: string, args: unknown) => {
      ran.push(args as Record<string, unknown>);
      return { content: [{ type: 'text', text: `${name}-ok` }], details: {} };
    },
  } as unknown as AgentTool;
  return { tool, ran };
}

async function makeAgent(tools: AgentTool[], maxToolCalls = 60): Promise<Agent> {
  const gate = new Gate({
    dbPath: join(stateDir, `gate-${gateSeq++}.db`),
    grantWindowMs: 0,
    allow: tools.map((t) => t.name),
    approver: () => true,
  });
  return PersonalAgent.create({ ...CONFIG, maxToolCalls }, tools, gate, 'test', {
    sessionId: 'daemon-estabilidad',
    desktop: false,
    iterationBudget: { max: maxToolCalls },
  });
}

describe('PersonalAgent: escalado único de presupuesto nivel 1 → 2', () => {
  beforeEach(() => {
    contexts = [];
    logMocks.debug.mockClear();
    logMocks.info.mockClear();
    logMocks.warn.mockClear();
    logMocks.error.mockClear();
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
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('escala una vez de nivel 1 (10) a nivel 2 (25) ante pasos distintos sin bucle', async () => {
    const a = fakeTool('lookupA');
    const b = fakeTool('lookupB');
    const responses: FauxResponseFactory[] = [];
    for (let i = 0; i < 12; i++) {
      const name = i % 2 === 0 ? 'lookupA' : 'lookupB';
      responses.push(
        scripted(() =>
          fauxAssistantMessage([fauxToolCall(name, { query: `q${i}` }, { id: `c${i}` })], {
            stopReason: 'toolUse',
          }),
        ),
      );
    }
    responses.push(scripted(() => fauxAssistantMessage('Completado tras escalar.')));
    faux.setResponses(responses);

    const agent = await makeAgent([a.tool, b.tool], 60);
    const result = await agent.run('¿qué hora es?');

    expect(a.ran.length + b.ran.length).toBe(12);
    expect(result.text).toBe('Completado tras escalar.');
    expect(result.error).toBeFalsy();
    expect(logMocks.info).toHaveBeenCalledWith('tool budget escalated from level 1', {
      toolCalls: 10,
      newCeiling: 25,
    });
  });

  it('tras escalar a 25 no vuelve a escalar y corta al llegar a 25', async () => {
    const a = fakeTool('lookupA');
    const b = fakeTool('lookupB');
    const responses: FauxResponseFactory[] = [];
    for (let i = 0; i < 30; i++) {
      const name = i % 2 === 0 ? 'lookupA' : 'lookupB';
      responses.push(
        scripted(() =>
          fauxAssistantMessage([fauxToolCall(name, { query: `d${i}` }, { id: `m${i}` })], {
            stopReason: 'toolUse',
          }),
        ),
      );
    }
    responses.push(scripted(() => fauxAssistantMessage('Tope de 25 alcanzado.')));
    faux.setResponses(responses);

    const agent = await makeAgent([a.tool, b.tool], 60);
    const result = await agent.run('¿qué hora es?');

    expect(a.ran.length + b.ran.length).toBeLessThanOrEqual(26);
    expect(result.text).toContain('Tope de 25 alcanzado.');
    const escalations = logMocks.info.mock.calls.filter(
      (call) => call[0] === 'tool budget escalated from level 1',
    );
    expect(escalations).toHaveLength(1);
    expect(logMocks.warn).toHaveBeenCalledWith('tool budget exhausted, aborting', {
      toolCalls: 25,
    });
  });

  it('corta enseguida en bucles atascados sin escalar presupuesto', async () => {
    const a = fakeTool('lookupA');
    const responses: FauxResponseFactory[] = [];
    for (let i = 0; i < 12; i++) {
      responses.push(
        scripted(() =>
          fauxAssistantMessage([fauxToolCall('lookupA', { query: 'igual' }, { id: `l${i}` })], {
            stopReason: 'toolUse',
          }),
        ),
      );
    }
    responses.push(scripted(() => fauxAssistantMessage('Detenido por bucle.')));
    faux.setResponses(responses);

    const agent = await makeAgent([a.tool], 60);
    const result = await agent.run('¿qué hora es?');

    expect(a.ran.length).toBeLessThan(10);
    expect(result.text).toBe('Detenido por bucle.');
    expect(logMocks.warn).toHaveBeenCalledWith(
      'stuck loop detected, aborting',
      expect.objectContaining({ kind: expect.any(String) }),
    );
    expect(logMocks.info).not.toHaveBeenCalledWith(
      'tool budget escalated from level 1',
      expect.anything(),
    );
  });

  it('respeta override explícito n1: sin escalar por encima de 10', async () => {
    const a = fakeTool('lookupA');
    const b = fakeTool('lookupB');
    const responses: FauxResponseFactory[] = [];
    for (let i = 0; i < 15; i++) {
      const name = i % 2 === 0 ? 'lookupA' : 'lookupB';
      responses.push(
        scripted(() =>
          fauxAssistantMessage([fauxToolCall(name, { query: `o${i}` }, { id: `o${i}` })], {
            stopReason: 'toolUse',
          }),
        ),
      );
    }
    responses.push(scripted(() => fauxAssistantMessage('Cortado en 10 por override.')));
    faux.setResponses(responses);

    const agent = await makeAgent([a.tool, b.tool], 60);
    const result = await agent.run('n1: ¿qué hora es?');

    expect(a.ran.length + b.ran.length).toBeLessThanOrEqual(11);
    expect(result.text).toBe('Cortado en 10 por override.');
    expect(logMocks.info).not.toHaveBeenCalledWith(
      'tool budget escalated from level 1',
      expect.anything(),
    );
  });
});
