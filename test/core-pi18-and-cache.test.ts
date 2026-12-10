import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentMessage, AgentTool } from '@earendil-works/pi-agent-core';
import type { TranscriptContext } from '@earendil-works/pi-ai';
import { createFauxCore, fauxAssistantMessage, getCurrentSystemPrompt } from '@earendil-works/pi-ai';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { CAPABILITIES } from '../src/core/capabilities.js';
import {
  compactHistory,
  contextComposition,
  estimateAll,
  estimateTokens,
  isSummary,
  planCut,
} from '../src/core/history.js';
import { resolveModelCaps } from '../src/core/models.js';
import { SYSTEM_PROMPT } from '../src/core/prompt.js';
import { ToolLoadout } from '../src/core/toolset.js';
import { buildNowNote } from '../src/datecontext.js';

const stateDir = mkdtempSync(join(tmpdir(), 'pa-pi18-cache-'));
process.env.PA_STATE_DIR = stateDir;
process.env.PA_VAULT_BACKEND = 'portable';

const providerState = vi.hoisted(() => ({ handle: null as unknown }));
vi.mock('../src/core/provider.js', async () => {
  const actual =
    await vi.importActual<typeof import('../src/core/provider.js')>('../src/core/provider.js');
  return {
    ...actual,
    createProviderHandle: async (...args: Parameters<typeof actual.createProviderHandle>) =>
      providerState.handle
        ? (providerState.handle as Awaited<ReturnType<typeof actual.createProviderHandle>>)
        : actual.createProviderHandle(...args),
  };
});
vi.mock('../src/log.js', () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  logHost: vi.fn(),
  redact: (fields: Record<string, unknown>): Record<string, unknown> => fields,
}));

const { loadConfig, resetConfigForTests } = await import('../src/config.js');
const {
  IMAGES_SENT,
  PersonalAgent,
  optimizeContextForPromptCache,
  pruneOldToolResults,
  truncateOldImages,
} = await import('../src/core/agent.js');
const { createProviderHandle } = await import('../src/core/provider.js');
const { learnRoute, matchRoute } = await import('../src/core/rutas.js');
const usage = await import('../src/core/usage.js');
const { ANTICIPATION_RULES, buildContextNote, splitContextNote } = await import(
  '../src/daemon/context-note.js'
);
const { Store } = await import('../src/db.js');
const { MemoryStore } = await import('../src/memory.js');
const { SessionStore } = await import('../src/memory/sessions.js');
const { WorkstreamStore } = await import('../src/memory/workstreams.js');
const { Gate } = await import('../src/permissions.js');

const extraDirs: string[] = [];
const savedEnv = { ...process.env };

function tmpDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  extraDirs.push(dir);
  return dir;
}

afterEach(() => {
  providerState.handle = null;
  vi.restoreAllMocks();
  process.env = { ...savedEnv, PA_STATE_DIR: stateDir, PA_VAULT_BACKEND: 'portable' };
  resetConfigForTests();
});

afterAll(() => {
  for (const dir of extraDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // Windows can still hold a handle briefly; cleanup must not fail the suite.
    }
  }
  try {
    rmSync(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // same
  }
});

const msg = (role: string, text: string, extra: Record<string, unknown> = {}) =>
  ({ role, content: [{ type: 'text', text }], timestamp: 1, ...extra }) as unknown as AgentMessage;

const big = (tokens: number) => 'x'.repeat(tokens * 4);

const BASE_CONFIG: Config = {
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

let gateSeq = 0;
function makeGate(allow: string[]): InstanceType<typeof Gate> {
  return new Gate({
    dbPath: join(stateDir, `gate-${gateSeq++}.db`),
    grantWindowMs: 0,
    allow,
    approver: () => true,
  });
}

describe('1. Prompt-Cache: <historial> y <anticipation> fuera de messages[0]', () => {
  it('splitContextNote extrae <historial>, <workstreams> y <anticipation> dejando stable intacto', () => {
    const dir = tmpDir('pa-cache-note-');
    const store = new Store(join(dir, 'db.sqlite'));
    const memory = new MemoryStore(join(dir, 'memory'));
    const sessions = new SessionStore({ db: new DatabaseSync(join(dir, 'sessions.db')) });
    const workstreams = new WorkstreamStore({ db: new DatabaseSync(join(dir, 'ws.db')) });
    const scope = 'cache:test#main';
    try {
      memory.remember(scope, 'Prefiere respuestas concisas');
      const noteBefore = buildContextNote(
        { key: scope, name: 'main' },
        store,
        memory,
        undefined,
        workstreams,
        undefined,
        sessions,
      );
      const splitBefore = splitContextNote(noteBefore);

      const sid = sessions.begin(scope, 'Vuelo a Roma');
      sessions.end(sid, 'Se miraron vuelos de ida y vuelta para mayo.');
      const wid = workstreams.create(scope, 'viaje a Roma', 'buscar vuelo barato');
      const noteWithWork = buildContextNote(
        { key: scope, name: 'main' },
        store,
        memory,
        undefined,
        workstreams,
        undefined,
        sessions,
      );
      const splitWithWork = splitContextNote(noteWithWork);

      expect(splitWithWork.stable).toBe(splitBefore.stable);
      expect(splitWithWork.stable).not.toContain('<historial>');
      expect(splitWithWork.stable).not.toContain('<workstreams>');
      expect(splitWithWork.stable).not.toContain('<anticipation>');
      expect(splitWithWork.dynamic).toContain('<historial>');
      expect(splitWithWork.dynamic).toContain('Vuelo a Roma');
      expect(splitWithWork.dynamic).toContain('<workstreams>');
      expect(splitWithWork.dynamic).toContain('<anticipation>');

      workstreams.forget(wid);
      const noteAfterClose = buildContextNote(
        { key: scope, name: 'main' },
        store,
        memory,
        undefined,
        workstreams,
        undefined,
        sessions,
      );
      const splitAfterClose = splitContextNote(noteAfterClose);
      expect(splitAfterClose.stable).toBe(splitBefore.stable);
      expect(splitAfterClose.dynamic).toContain('<historial>');
      expect(splitAfterClose.dynamic).not.toContain('<anticipation>');
    } finally {
      store.close();
    }
  });

  it('optimizeContextForPromptCache mantiene messages[0] bit-a-bit idéntico entre turnos', () => {
    const baseSys = { role: 'system', content: 'BASE_PROMPT', timestamp: 0 } as AgentMessage;
    const note1 = {
      role: 'system',
      content:
        '<memory>\n- Dato fijo\n</memory>\n<historial>\n- ayer · tema A: resumen 1\n</historial>',
      timestamp: 1,
    } as AgentMessage;
    const note2 = {
      role: 'system',
      content:
        '<memory>\n- Dato fijo\n</memory>\n<historial>\n- hoy · tema B: resumen 2\n</historial>\n<workstreams>\n- Plan X\n</workstreams>\n<anticipation>\n- regla\n</anticipation>',
      timestamp: 2,
    } as AgentMessage;
    const u1 = msg('user', 'Hola');
    const a1 = msg('assistant', 'Buenas');
    const u2 = msg('user', 'Seguimos');

    const r1 = optimizeContextForPromptCache([baseSys, note1, u1], (m) => m === note1);
    const r2 = optimizeContextForPromptCache([baseSys, u1, a1, note2, u2], (m) => m === note2);

    const stable1 = r1
      .filter((m) => m.role === 'system')
      .map((m) => (m as { content: string }).content);
    const stable2 = r2
      .filter((m) => m.role === 'system')
      .map((m) => (m as { content: string }).content);
    expect(stable1).toEqual(stable2);
    expect(stable2).toEqual(['BASE_PROMPT', '<memory>\n- Dato fijo\n</memory>']);
    expect(JSON.stringify(r2.at(-1))).toContain('<historial>');
    expect(JSON.stringify(r2.at(-1))).toContain('<anticipation>');
  });

  it('PersonalAgent (attachContext + transformContext) mueve la nota volátil al último usuario de la petición', async () => {
    const faux = createFauxCore({
      provider: 'test-provider',
      models: [{ id: 'test-model' }],
      tokenSize: { min: 10_000, max: 10_000 },
    });
    const contexts: TranscriptContext[] = [];
    faux.setResponses([
      (ctx) => {
        contexts.push(ctx);
        return fauxAssistantMessage('ok');
      },
    ]);
    const model = faux.getModel();
    providerState.handle = {
      model,
      streamFn: faux.streamSimple,
      modelFor: () => model,
      models: { completeSimple: async () => fauxAssistantMessage('') },
    };
    const agent = await PersonalAgent.create(BASE_CONFIG, [], makeGate([]), 'test', {
      sessionId: 'nota-volatil-agent',
      desktop: false,
      iterationBudget: { max: 2 },
    });
    agent.attachContext(
      [
        '<memory>\n- Dato fijo\n</memory>',
        '<historial>\n- ayer · tema A: resumen\n</historial>',
        '<workstreams>\n- plan de viaje\n</workstreams>',
        '<anticipation>\n- regla de anticipación\n</anticipation>',
        '<now>\nAhora: 10:00\n</now>',
      ].join('\n'),
    );
    await agent.run('Hola');

    expect(contexts).toHaveLength(1);
    const messages = contexts[0]?.messages as unknown as AgentMessage[];
    const first = messages[0] as { role?: string; content?: unknown };
    expect(first.role).toBe('system');
    expect(JSON.stringify(first)).not.toContain('<historial>');
    expect(JSON.stringify(first)).not.toContain('<workstreams>');
    expect(JSON.stringify(first)).not.toContain('<anticipation>');
    expect(JSON.stringify(first)).not.toContain('Ahora: 10:00');

    // La parte estable (memoria) sigue en un mensaje system aparte, cacheable.
    const stableNote = messages.filter(
      (m) => m.role === 'system' && JSON.stringify(m).includes('<memory>'),
    );
    expect(stableNote).toHaveLength(1);
    expect(JSON.stringify(stableNote[0])).not.toContain('<historial>');
    expect(JSON.stringify(stableNote[0])).not.toContain('<anticipation>');

    const lastUser = [...messages].reverse().find((m) => m.role === 'user') as AgentMessage;
    const lastUserJson = JSON.stringify(lastUser);
    expect(lastUserJson).toContain('<historial>');
    expect(lastUserJson).toContain('<workstreams>');
    expect(lastUserJson).toContain('<anticipation>');
    expect(lastUserJson).toContain('<now>');
  });
});

describe('2. pi 1.8.0 messages[0] = system en history.ts y agent.ts', () => {
  it('planCut respeta leading system messages incluso cuando keepRecentTokens cubre todo el historial', () => {
    const sys = msg('system', big(2_000));
    const messages = [
      sys,
      msg('user', big(400)),
      msg('assistant', big(400)),
      msg('user', 'reciente'),
      msg('assistant', 'ok'),
    ];
    // Caso A: keepRecentTokens normal -> corta en 'reciente' (índice 3), nunca en 1.
    expect(planCut(messages, { triggerTokens: 1_000, keepRecentTokens: 300 })).toEqual({
      cut: 3,
      splitTurn: false,
    });
    // Caso B: keepRecentTokens mayor que toda la conversación (como compactNow) -> idx llega a
    // firstNonSystem, pero sigue cortando después de firstNonSystem (índice 3).
    expect(planCut(messages, { triggerTokens: 1_000, keepRecentTokens: 10_000 })).toEqual({
      cut: 3,
      splitTurn: false,
    });
  });

  it('planCut con múltiples system iniciales y turno único (splitTurn) corta en assistant > firstNonSystem', () => {
    const messages = [
      msg('system', big(500)),
      msg('system', big(500)),
      msg('user', big(600)),
      msg('assistant', big(600)),
    ];
    expect(planCut(messages, { triggerTokens: 1_000, keepRecentTokens: 300 })).toEqual({
      cut: 3,
      splitTurn: true,
    });
    expect(planCut(messages, { triggerTokens: 1_000, keepRecentTokens: 5_000 })).toEqual({
      cut: 3,
      splitTurn: true,
    });
  });

  it('compactHistory preserva leadingSystems intactos delante del resumen y resume solo no-system', async () => {
    const sys0 = {
      role: 'system',
      content: 'PROMPT_SISTEMA',
      toolsAdded: [{ name: 'read' }],
      timestamp: 0,
    } as unknown as AgentMessage;
    const messages = [
      sys0,
      msg('user', `primero ${big(400)}`),
      msg('assistant', `respuesta ${big(400)}`),
      msg('user', 'ultimo'),
      msg('assistant', 'ok'),
    ];
    let seenTranscript = '';
    const r = await compactHistory(
      messages,
      async (prompt) => {
        seenTranscript = prompt;
        return 'Objetivo: Resumido';
      },
      { triggerTokens: 500, keepRecentTokens: 100 },
    );
    expect(r.compacted).toBe(true);
    expect(r.messages[0]).toBe(sys0);
    expect(isSummary(r.messages[1] as AgentMessage)).toBe(true);
    expect(seenTranscript).not.toContain('PROMPT_SISTEMA');
    expect(seenTranscript).toContain('primero');
    expect(r.messages.at(-1)).toBe(messages.at(-1));
  });

  it('contextComposition excluye system no-nota de history y no duplica memory dentro de system', () => {
    const sysBase = {
      role: 'system',
      content: 's'.repeat(400),
      toolsAdded: [{ name: 'read' }],
      timestamp: 0,
    } as unknown as AgentMessage;
    const sysNote = { role: 'system', content: 'm'.repeat(200) } as unknown as AgentMessage;
    const u = msg('user', 'u'.repeat(800));
    const a = msg('assistant', 'a'.repeat(400));

    // Forma real de pi 1.8.0: state.systemPrompt concatena sysBase + "\n\n" + sysNote.
    const combinedSystemPrompt = `${'s'.repeat(400)}\n\n${'m'.repeat(200)}`;
    const comp = contextComposition(
      [sysBase, u, a, sysNote],
      (m) => m === sysNote,
      combinedSystemPrompt,
      [{ name: 'read' }],
    );
    expect(comp.memory).toBe(50);
    expect(comp.history).toBe(300);
    // Antes sumaba system (151) + memory (50) + history (400 con sysBase). Ahora system ≈ 100 (solo base).
    expect(comp.system).toBeLessThanOrEqual(105);
    expect(comp.system).toBeGreaterThanOrEqual(95);
  });

  it('PersonalAgent.#compact no resta system dos veces y compactNow escala con la ventana del modelo', async () => {
    const faux = createFauxCore({
      provider: 'test-provider',
      models: [{ id: 'small-32k', contextWindow: 32_000 }],
      tokenSize: { min: 10_000, max: 10_000 },
    });
    const model = { ...faux.getModel(), id: 'small-32k', contextWindow: 32_000 };
    let summaries = 0;
    providerState.handle = {
      model,
      streamFn: faux.streamSimple,
      modelFor: () => model,
      models: {
        completeSimple: async () => {
          summaries++;
          return fauxAssistantMessage('Objetivo: compacto');
        },
      },
    };
    const agent = await PersonalAgent.create(
      { ...BASE_CONFIG, model: 'small-32k', contextWindowTokens: 32_000 },
      [],
      makeGate([]),
      'test',
      { sessionId: 'compact-pi18', desktop: false, iterationBudget: { max: 5 } },
    );

    // Adjuntamos nota de contexto grande (~2k tokens) y comprobamos contextEstimate() sin doble conteo.
    const noteText = `<memory>\n${'dato '.repeat(1600)}\n</memory>`;
    agent.attachContext(noteText);
    const est = agent.contextEstimate();
    const sysMsgTokens = estimateTokens(
      agent.messages.find((m) => m.role === 'system' && m.content !== noteText) as AgentMessage,
    );
    expect(est.history).toBe(0);
    expect(est.memory).toBe(Math.ceil(noteText.length / 4));
    expect(est.system).toBeLessThanOrEqual(sysMsgTokens + 2);

    // Con 3 turnos (~12k tokens < trigger 19.2k de ventana 32k), no auto-compacta.
    faux.setResponses([
      fauxAssistantMessage(`r1 ${big(1800)}`),
      fauxAssistantMessage(`r2 ${big(1800)}`),
      fauxAssistantMessage(`r3 ${big(1800)}`),
    ]);
    await agent.run(`p1 ${big(1800)}`);
    await agent.run(`p2 ${big(1800)}`);
    await agent.run(`p3 ${big(1800)}`);
    expect(summaries).toBe(0);

    // compactNow() usa this.compaction (keepRecentTokens = 6_400 para 32k, no 20_000), así que SÍ compacta ~12k.
    const before = estimateAll(agent.messages);
    expect(before).toBeGreaterThan(10_000);
    expect(before).toBeLessThan(18_000);
    const now = await agent.compactNow();
    expect(now.compacted).toBe(true);
    expect(now.after).toBeLessThan(now.before);
    expect(agent.messages[0]?.role).toBe('system');
  });
});

describe('3. deepseek-v4.1-flash alineado con pi-ai@1.8.0 y tarifa cacheRead', () => {
  it('models.ts alinea OPENCODE_CAPS y añade cacheReadPerMTok a los presets principales', () => {
    const ds = resolveModelCaps({ providerPreset: 'opencode', model: 'deepseek-v4.1-flash' });
    expect(ds).toMatchObject({
      id: 'deepseek-v4.1-flash',
      contextWindow: 1_000_000,
      maxOutput: 384_000,
      inputPerMTok: 0.15,
      outputPerMTok: 0.6,
      cacheReadPerMTok: 0.003,
      supportsImages: true,
      reasoning: true,
    });

    const claude = resolveModelCaps({
      providerPreset: 'anthropic',
      model: 'claude-sonnet-4-20250514',
    });
    expect(claude.cacheReadPerMTok).toBeCloseTo(claude.inputPerMTok * 0.1, 6);

    const gpt = resolveModelCaps({ providerPreset: 'openai', model: 'gpt-4.1' });
    expect(gpt.cacheReadPerMTok).toBeCloseTo(gpt.inputPerMTok * 0.25, 6);

    const gem = resolveModelCaps({ providerPreset: 'gemini', model: 'gemini-2.5-flash' });
    expect(gem.cacheReadPerMTok).toBeCloseTo(gem.inputPerMTok * 0.25, 6);

    const dsDirect = resolveModelCaps({ providerPreset: 'deepseek', model: 'deepseek-chat' });
    expect(dsDirect.cacheReadPerMTok).toBeCloseTo(dsDirect.inputPerMTok * 0.1, 6);
  });

  it('provider.ts aplica compat DeepSeek V4 y propaga cost real en buildModelEntry', async () => {
    process.env.OPENCODE_GO_API_KEY = 'synthetic-no-network';
    delete process.env.PA_MODEL;
    delete process.env.PA_BASE_URL;
    delete process.env.PA_PROVIDER_PRESET;
    resetConfigForTests();

    const h = await createProviderHandle(loadConfig());
    expect(h.model.id).toBe('deepseek-v4.1-flash');
    expect(h.model.reasoning).toBe(true);
    expect(h.model.contextWindow).toBe(1_000_000);
    expect(h.model.maxTokens).toBe(384_000);
    expect(h.model.compat).toEqual({
      supportsStore: false,
      supportsStrictMode: true,
      maxTokensField: 'max_tokens',
      requiresReasoningContentOnAssistantMessages: true,
      thinkingFormat: 'deepseek',
    });
    expect(h.model.cost).toEqual({
      input: 0.15,
      output: 0.6,
      cacheRead: 0.003,
      cacheWrite: 0,
    });
  });

  it('usage.ts cobra cacheReadTokens a cacheReadPerMTok cuando existe y cae en inputPerMTok si falta', () => {
    const ds = resolveModelCaps({ providerPreset: 'opencode', model: 'deepseek-v4.1-flash' });
    // 10M cacheRead * 0.003 EUR/M = 0.03 EUR (no 1.50 EUR como input normal).
    expect(usage.eurFor({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 10_000_000 }, ds)).toBe(
      0.03,
    );

    const rec = usage.recordUsage({
      sessionId: 'cache-rate',
      model: 'deepseek-v4.1-flash',
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 10_000_000,
      kind: 'turn',
      priceOverrides: false,
    });
    // 0.15 + 0.60 + 0.03 = 0.78 EUR
    expect(rec.costEur).toBe(0.78);

    // Fallback sin cacheReadPerMTok: cobra a inputPerMTok.
    expect(
      usage.eurFor(
        { inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000 },
        {
          id: 'custom',
          contextWindow: 128_000,
          maxOutput: 8_000,
          inputPerMTok: 2,
          outputPerMTok: 8,
          supportsImages: false,
          reasoning: false,
        },
      ),
    ).toBe(2);
  });
});

describe('4. PA_RUTAS en modo lean + auto-defer de mcp_*', () => {
  it('ToolLoadout difiere mcp_empleo_* en grupo empleo y otros mcp_* en grupo mcp', async () => {
    const mk = (name: string): AgentTool =>
      ({
        name,
        label: name,
        description: name,
        parameters: { type: 'object', properties: {} },
        execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
      }) as unknown as AgentTool;

    const loadout = new ToolLoadout([
      mk('read'),
      mk('mcp_empleo_find_jobs'),
      mk('mcp_empleo_salary_stats'),
      mk('mcp_rea_buscar'),
      mk('mcp_echo_ping'),
    ]);

    expect(loadout.active().map((t) => t.name)).toEqual(['read', 'cargar_herramienta']);

    expect(loadout.loadFor('¿Qué sueldo tiene un tech pay en Madrid?')).toEqual([
      'mcp_empleo_find_jobs',
      'mcp_empleo_salary_stats',
    ]);
    expect(loadout.active().map((t) => t.name)).not.toContain('mcp_rea_buscar');

    const loader = loadout.active().find((t) => t.name === 'cargar_herramienta') as AgentTool;
    const res = await loader.execute('1', { nombre: 'mcp' } as never);
    expect(JSON.stringify(res.content)).toContain('mcp_rea_buscar');
    expect(loadout.active().map((t) => t.name)).toContain('mcp_rea_buscar');
    expect(loadout.active().map((t) => t.name)).toContain('mcp_echo_ping');

    // Un spec explícito en constructor tiene prioridad sobre el auto-defer.
    const customLoadout = new ToolLoadout([mk('read'), mk('mcp_custom_tool')], {
      mcp_custom_tool: {
        group: 'custom',
        pattern: /\bespecial\b/i,
        purpose: 'propósito propio',
      },
    });
    expect(customLoadout.loadFor('mcp')).toEqual([]);
    expect(customLoadout.loadFor('algo especial')).toEqual(['mcp_custom_tool']);
  });

  it('PA_RUTAS en modo lean (deferTools: true, autoLoadTools: false) carga browser y repite la ruta', async () => {
    const ran: Record<string, unknown>[] = [];
    const browserTool = {
      name: 'browser',
      label: 'browser',
      description: 'fake browser',
      parameters: { type: 'object', properties: { action: { type: 'string' } } },
      execute: async (_id: string, args: unknown) => {
        ran.push(args as Record<string, unknown>);
        return { content: [{ type: 'text', text: 'ok' }], details: {} };
      },
    } as unknown as AgentTool;

    const faux = createFauxCore({
      provider: 'test-provider',
      models: [{ id: 'test-model' }],
      tokenSize: { min: 10_000, max: 10_000 },
    });
    const contexts: TranscriptContext[] = [];
    faux.setResponses([
      (ctx) => {
        contexts.push(ctx);
        return fauxAssistantMessage('Precio consultado con la ruta aprendida.');
      },
    ]);
    const model = faux.getModel();
    providerState.handle = {
      model,
      streamFn: faux.streamSimple,
      modelFor: () => model,
      models: { completeSimple: async () => fauxAssistantMessage('') },
    };

    const agent = await PersonalAgent.create(
      BASE_CONFIG,
      [browserTool],
      makeGate(['browser']),
      'test',
      {
        sessionId: 'rutas-lean',
        desktop: false,
        deferTools: true,
        autoLoadTools: false,
        iterationBudget: { max: 10 },
      },
    );

    const open = { action: 'open', url: 'https://tienda.example/' };
    const fill = { action: 'fill', selector: '#buscar', text: 'leche' };
    const click = { action: 'click', selector: 'Buscar' };
    const route = learnRoute('mira el precio de leche en la tienda', [
      { tool: 'browser', ok: true, args: open },
      { tool: 'browser', ok: true, args: fill },
      { tool: 'browser', ok: true, args: click },
    ]);
    if (!route) throw new Error('route expected');
    const match = matchRoute('mira el precio de huevos en la tienda', [route]);
    if (!match) throw new Error('match expected');

    const result = await agent.run('mira el precio de huevos en la tienda', undefined, {
      route: match,
    });
    expect(result.error).toBeNull();
    expect(result.route).toMatchObject({ status: 'ok', steps: 3 });
    expect(ran).toEqual([open, { ...fill, text: 'huevos' }, click]);
    expect(contexts).toHaveLength(1);
    expect(result.text).toContain('ruta aprendida');
  });
});

describe('5. Banco de tokens y caché de prefijo (sin dist)', () => {
  /** Estimación calibrada del banco de tokens: JSON/ES mixto ~3,5 chars/token. */
  const tokens = (chars: number): number => Math.ceil(chars / 3.5);
  const tokens4 = (chars: number): number => Math.ceil(chars / 4);

  function commonPrefixLen(a: string, b: string): number {
    const max = Math.min(a.length, b.length);
    let i = 0;
    while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
    return i;
  }

  const toolDeclaration = (tool: AgentTool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  });

  /** Herramientas sintéticas con el nombre y un schema de tamaño representativo. */
  function syntheticTools(): AgentTool[] {
    return CAPABILITIES.map((c) => c.name)
      .filter((name) => name !== 'cargar_herramienta')
      .map(
        (name) =>
          ({
            name,
            label: name,
            description: `${name}: ${'d'.repeat(90)}`,
            parameters: {
              type: 'object',
              properties: {
                a: { type: 'string', description: 'x'.repeat(60) },
                b: { type: 'string', description: 'y'.repeat(60) },
              },
            },
            execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
          }) as unknown as AgentTool,
      );
  }

  it('el prefijo estable es byte a byte idéntico entre 6 turnos; <historial>/<anticipation> solo van en el turno', () => {
    const tools = syntheticTools();
    // Lean: sin precarga automática por patrón, el set de tools no cambia entre turnos.
    const active = new ToolLoadout(tools).active();
    const declarations = active.map(toolDeclaration);
    const toolsJson = JSON.stringify(declarations);

    const stable = [
      '<perfil>\n- Nombre: Nico\n- Ciudad: Madrid\n- Prefiere respuestas directas y en español\n</perfil>',
      `<memory>\n${Array.from(
        { length: 12 },
        (_, i) => `- Preferencia estable #${i + 1}: horario, citas y trabajo.`,
      ).join('\n')}\n</memory>`,
      '<routines>\n- resumen-mañana (schedule) [0 8 * * *]\n- precios (schedule) [0 */6 * * *]\n</routines>',
      '<skills>\n- renfe-horarios: consulta horarios antes de reservar\n- correo-limpieza: archiva boletines\n</skills>',
    ].join('\n');

    const turns = [
      { min: 1, user: 'Hola, ¿qué tengo hoy pendiente?' },
      { min: 2, user: '¿Qué tiempo hará esta noche en Madrid?' },
      { min: 3, user: '¿Y mañana para salir a correr temprano?' },
      { min: 4, user: 'Apunta dentista el lunes a las 17:30 en Serrano.' },
      { min: 5, user: 'Hazme un resumen de lo organizado hoy.' },
      { min: 6, user: 'Perfecto, gracias.' },
    ];

    // messages[0] real de pi 1.8.0: systemPrompt + toolsAdded.
    const baseSystem = {
      role: 'system',
      content: SYSTEM_PROMPT,
      toolsAdded: declarations,
      timestamp: 0,
    } as unknown as AgentMessage;
    const history: AgentMessage[] = [];
    const systemContents: string[] = [];
    const rows: {
      turn: number;
      totalTok: number;
      cachedTok: number;
      hitPct: number;
      prefixBytes: number;
    }[] = [];
    let prevPayload = '';
    let totalChars = 0;
    let cachedChars = 0;

    for (const turn of turns) {
      const now = buildNowNote(new Date(Date.UTC(2026, 11, 9, 17, turn.min, 0)));
      const dynamic = [
        now,
        `<historial>\n- ${turn.min} dic · tema ${turn.min}: resumen del turno ${turn.min}\n</historial>`,
        `<workstreams>\n- frente ${turn.min}: siguiente paso del plan\n</workstreams>`,
        ANTICIPATION_RULES,
      ].join('\n');
      const note = {
        role: 'system',
        content: `${stable}\n${dynamic}`,
        timestamp: turn.min * 60_000,
      } as AgentMessage;
      const user = {
        role: 'user',
        content: [{ type: 'text', text: turn.user }],
        timestamp: turn.min * 60_000,
      } as AgentMessage;

      // Mismo camino que PersonalAgent.transformContext: la parte volátil sale de la
      // nota system y se pega al último mensaje de usuario de la COPIA de la petición.
      const request = optimizeContextForPromptCache(
        [baseSystem, ...history, note, user],
        (m) => m === note,
      );
      const systemPrompt = getCurrentSystemPrompt(request as never);
      const wire = request.filter((m) => m.role !== 'system');
      systemContents.push(systemPrompt);

      // Serialización del payload wire real: tools top-level + mensajes con el
      // system colapsado (lo que ve la caché KV de OpenAI/DeepSeek).
      const payload = JSON.stringify({
        tools: declarations,
        messages: [{ role: 'system', content: systemPrompt }, ...wire],
      });
      const header = `{"tools":${toolsJson},"messages":[`;
      // El turno anterior divergió DENTRO de su mensaje de usuario (llevaba la parte
      // volátil), así que el prefijo común garantizado llega hasta el asistente del
      // turno n-2: system + tools + historial sin los dos últimos mensajes.
      const stableBytes =
        header.length +
        JSON.stringify({ role: 'system', content: systemPrompt }).length +
        history
          .slice(0, Math.max(0, history.length - 2))
          .reduce((n, m) => n + 1 + JSON.stringify(m).length, 0);
      const prefixBytes = prevPayload ? commonPrefixLen(prevPayload, payload) : 0;

      expect(systemPrompt).toContain('<perfil>');
      expect(systemPrompt).toContain('<memory>');
      expect(systemPrompt).not.toContain('Ahora:');
      expect(systemPrompt).not.toContain('<historial>');
      expect(systemPrompt).not.toContain('<workstreams>');
      expect(systemPrompt).not.toContain('<anticipation>');
      expect(JSON.stringify(wire.at(-1))).toContain('<historial>');
      expect(JSON.stringify(wire.at(-1))).toContain('<anticipation>');
      if (turn.min > 1) expect(prefixBytes).toBeGreaterThanOrEqual(stableBytes);

      totalChars += payload.length;
      cachedChars += prefixBytes;
      rows.push({
        turn: turn.min,
        totalTok: tokens(payload.length),
        cachedTok: tokens(prefixBytes),
        hitPct:
          turn.min === 1 ? 0 : Math.round((prefixBytes / payload.length) * 1000) / 10,
        prefixBytes,
      });

      history.push(
        user,
        {
          role: 'assistant',
          content: [{ type: 'text', text: `Respuesta del turno ${turn.min}.` }],
          timestamp: turn.min * 60_000 + 1000,
        } as AgentMessage,
      );
      prevPayload = payload;
    }

    // El prefijo (system + tools) es idéntico en TODOS los turnos, no solo entre dos.
    expect(new Set(systemContents).size).toBe(1);

    // A partir del segundo turno, más de la mitad del payload ya estaba en caché.
    expect(rows.slice(1).every((r) => r.hitPct >= 60)).toBe(true);
    expect(Math.round((cachedChars / totalChars) * 100)).toBeGreaterThanOrEqual(50);

    const totalTok = tokens(totalChars);
    const cachedTok = tokens(cachedChars);
    const uncachedTok = totalTok - cachedTok;
    const effectiveBilled = uncachedTok + Math.round(cachedTok * 0.1);

    console.log('\n[tokens] Prefix-cache 6 turnos (tools lean + system estable)');
    for (const row of rows) {
      console.log(
        `[tokens]   turno ${row.turn}: total=${row.totalTok} tok | cache=${row.cachedTok} tok (${row.hitPct}%) | prefijo=${row.prefixBytes} B`,
      );
    }
    console.log(
      `[tokens]   TOTAL: ${totalTok} tok | cache=${cachedTok} tok (${Math.round((cachedTok / totalTok) * 100)}%) | sin cache=${uncachedTok} tok | facturable efectivo (90% dto)=${effectiveBilled} tok`,
    );
  });

  it('mide el coste de schemas: lean (base + cargador) vs full (todas eager)', () => {
    const tools = syntheticTools();
    const allDecls = tools.map(toolDeclaration);
    const lean = new ToolLoadout(tools).active().map(toolDeclaration);
    const fullChars = JSON.stringify(allDecls).length;
    const leanChars = JSON.stringify(lean).length;

    expect(lean.length).toBeLessThan(allDecls.length);
    expect(leanChars).toBeLessThan(fullChars * 0.6);

    console.log('\n[tokens] Schemas de herramientas');
    console.log(
      `[tokens]   full: ${allDecls.length} tools, ${fullChars} chars (~${tokens(fullChars)} tok)`,
    );
    console.log(
      `[tokens]   lean: ${lean.length} tools, ${leanChars} chars (~${tokens(leanChars)} tok) | ahorro ${Math.round((1 - leanChars / fullChars) * 100)}%`,
    );
    console.log(
      `[tokens]   system prompt: ${SYSTEM_PROMPT.length} chars (~${tokens4(SYSTEM_PROMPT.length)} tok@4 / ~${tokens(SYSTEM_PROMPT.length)} tok calibrado)`,
    );
  });

  it('mide poda de resultados/imágenes y compactación conservando messages[0]', async () => {
    const sys = {
      role: 'system',
      content: SYSTEM_PROMPT,
      toolsAdded: [{ name: 'read' }],
      timestamp: 0,
    } as unknown as AgentMessage;
    const heavy: AgentMessage[] = [sys];
    for (let i = 0; i < 12; i++) {
      heavy.push(
        {
          role: 'user',
          content: [{ type: 'text', text: `Paso ${i + 1}: revisa la página ${i + 1}` }],
          timestamp: i,
        } as AgentMessage,
        {
          role: 'assistant',
          content: [
            {
              type: 'toolCall',
              id: `c${i}`,
              name: 'browser',
              arguments: { action: 'snapshot', url: `https://example.com/item/${i}` },
            },
          ],
          timestamp: i,
        } as unknown as AgentMessage,
        {
          role: 'toolResult',
          toolCallId: `c${i}`,
          toolName: 'browser',
          content: [
            { type: 'text', text: `Página ${i} ${'contenido '.repeat(500)}` },
            { type: 'image', mimeType: 'image/jpeg', data: 'A'.repeat(2000) },
          ],
          isError: false,
          timestamp: i,
        } as unknown as AgentMessage,
        {
          role: 'assistant',
          content: [{ type: 'text', text: `Revisado ${i}.` }],
          timestamp: i,
        } as AgentMessage,
      );
    }

    const rawTok = estimateAll(heavy);
    const pruned = truncateOldImages(pruneOldToolResults(heavy, 2), IMAGES_SENT);
    const prunedTok = estimateAll(pruned);
    const compacted = await compactHistory(
      heavy,
      async () => 'Objetivo: revisar items.\nHecho: 12 páginas revisadas.\nDatos clave: precios.',
      { triggerTokens: 1_000, keepRecentTokens: 2_000 },
    );

    expect(rawTok).toBeGreaterThan(prunedTok);
    expect(compacted.compacted).toBe(true);
    expect(compacted.after).toBeLessThan(compacted.before);
    // pi 1.8.0: el system inicial se conserva tal cual delante del resumen.
    expect(compacted.messages[0]).toBe(sys);
    expect(isSummary(compacted.messages[1] as AgentMessage)).toBe(true);

    console.log('\n[tokens] Sesión pesada (12 pasos con imágenes)');
    console.log(
      `[tokens]   crudo=${rawTok} tok -> podado=${prunedTok} tok (-${Math.round((1 - prunedTok / rawTok) * 100)}%) -> compactado=${compacted.after} tok (-${Math.round((1 - compacted.after / compacted.before) * 100)}%)`,
    );
  });
});
