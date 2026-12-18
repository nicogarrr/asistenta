import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { createFauxCore, fauxAssistantMessage } from '@earendil-works/pi-ai';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import type { BackgroundJob } from '../src/core/background-delegate.js';
import {
  resolveSpecialist,
  SPECIALIST_READ_TOOLS,
  SPECIALISTS,
  type SpecialistSpec,
  specialistAllowsCall,
} from '../src/core/specialists.js';
import {
  parseSubagentMaxConcurrent,
  SUBAGENT_DEFAULT_LIMITS,
  SubagentPool,
} from '../src/core/subagent.js';
import { isolateSpecialistTools } from '../src/core/subagent-runner.js';
import {
  createChildFactory,
  createChildGate,
  createEffectfulChildGate,
  resolveSubagentFastConfig,
} from '../src/core/subagent-wiring.js';
import { Gate } from '../src/permissions.js';
import {
  createDelegateTool,
  PLAN_MAX_CONCURRENT,
  planMaxConcurrent,
} from '../src/tools/delegate.js';

const stateDir = mkdtempSync(join(tmpdir(), 'pa-subagentes-potenciados-'));
const previousState = process.env.PA_STATE_DIR;
process.env.PA_STATE_DIR = stateDir;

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

const BASE_CONFIG = {
  webMaxCostEur: 0,
  voiceWake: { engine: 'whisper', owwModel: '', owwThreshold: 0.5 },
  provider: 'openai',
  model: 'gpt-4o',
  utilityModel: 'gpt-4o-mini',
  baseUrl: 'https://api.openai.com/v1',
  contextWindowTokens: 128_000,
  maxOutputTokens: 16_000,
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
} as unknown as Config;

function dummyTool(name: string): AgentTool {
  return {
    name,
    label: name,
    description: name,
    parameters: { type: 'object', properties: {}, additionalProperties: true },
    execute: async (_id: string, args: unknown) => ({
      content: [{ type: 'text', text: `${name}:${JSON.stringify(args ?? {})}` }],
      details: {},
    }),
  } as unknown as AgentTool;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(() => {
  if (previousState === undefined) delete process.env.PA_STATE_DIR;
  else process.env.PA_STATE_DIR = previousState;
  rmSync(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('concurrencia configurable de subagentes', () => {
  it('parseSubagentMaxConcurrent usa 4 por defecto, acepta 1..6, hace clamp y rechaza inválidos', () => {
    expect(SUBAGENT_DEFAULT_LIMITS.maxConcurrent).toBe(4);
    expect(PLAN_MAX_CONCURRENT).toBe(4);
    expect(parseSubagentMaxConcurrent({})).toBe(4);
    expect(parseSubagentMaxConcurrent({ PA_SUBAGENT_MAX_CONCURRENT: '' })).toBe(4);
    expect(parseSubagentMaxConcurrent({ PA_SUBAGENT_MAX_CONCURRENT: 'abc' })).toBe(4);
    expect(parseSubagentMaxConcurrent({ PA_SUBAGENT_MAX_CONCURRENT: '3.5' })).toBe(4);
    expect(parseSubagentMaxConcurrent({ PA_SUBAGENT_MAX_CONCURRENT: '1' })).toBe(1);
    expect(parseSubagentMaxConcurrent({ PA_SUBAGENT_MAX_CONCURRENT: '5' })).toBe(5);
    expect(parseSubagentMaxConcurrent({ PA_SUBAGENT_MAX_CONCURRENT: '6' })).toBe(6);
    expect(parseSubagentMaxConcurrent({ PA_SUBAGENT_MAX_CONCURRENT: '0' })).toBe(1);
    expect(parseSubagentMaxConcurrent({ PA_SUBAGENT_MAX_CONCURRENT: '-3' })).toBe(1);
    expect(parseSubagentMaxConcurrent({ PA_SUBAGENT_MAX_CONCURRENT: '99' })).toBe(6);
    expect(planMaxConcurrent({ PA_SUBAGENT_MAX_CONCURRENT: '5' })).toBe(5);
    expect(planMaxConcurrent({ PA_SUBAGENT_MAX_CONCURRENT: '10' })).toBe(6);
  });
});

describe('cinco nuevos especialistas e invariantes de seguridad', () => {
  it('resuelve los 5 especialistas y sus aliases sin tocar agenda ni incluir tools prohibidas', () => {
    const cases: Array<[string, string, boolean]> = [
      ['finanzas', 'finanzas', false],
      ['gastos', 'finanzas', false],
      ['facturas', 'finanzas', false],
      ['dinero', 'finanzas', false],
      ['documentos', 'documentos', false],
      ['docs', 'documentos', false],
      ['pdf', 'documentos', false],
      ['apuntes', 'documentos', false],
      ['viajes', 'viajes', false],
      ['viaje', 'viajes', false],
      ['tren', 'viajes', false],
      ['trenes', 'viajes', false],
      ['renfe', 'viajes', false],
      ['movil', 'movil', true],
      ['iphone', 'movil', true],
      ['android', 'movil', true],
      ['telefono', 'movil', true],
      ['stardive', 'movil', true],
      ['dev', 'dev', false],
      ['github', 'dev', false],
      ['codigo', 'dev', false],
      ['repo', 'dev', false],
    ];
    for (const [input, canonical, effectful] of cases) {
      const spec = resolveSpecialist(input);
      expect(spec?.name).toBe(canonical);
      expect(spec?.effectful).toBe(effectful);
    }
    for (const name of ['finanzas', 'documentos', 'viajes', 'movil', 'dev']) {
      const s = SPECIALISTS[name];
      expect(s).toBeDefined();
      expect(s?.tools).not.toContain('agenda');
      expect(s?.tools).not.toContain('equipo');
    }
    for (const t of [
      'calendar',
      'festivos',
      'gastos',
      'divisas',
      'resumen_pdf',
      'ocr_local',
      'prepara_viaje',
      'trafico',
      'tiempo',
    ]) {
      expect(SPECIALIST_READ_TOOLS).toContain(t);
    }
  });

  it('finanzas: gastos con pagina:true bloqueado y ahorro solo permite accion=listar (en toolset y Gate)', async () => {
    const finanzas = resolveSpecialist('finanzas') as SpecialistSpec;
    expect(specialistAllowsCall(finanzas, 'gastos', { meses: 3 })).toBe(true);
    expect(specialistAllowsCall(finanzas, 'gastos', { pagina: true })).toBe(false);
    expect(specialistAllowsCall(finanzas, 'ahorro', { accion: 'listar' })).toBe(true);
    for (const bad of ['descartar', 'en_uso', 'extracto', 'escanear', undefined]) {
      expect(specialistAllowsCall(finanzas, 'ahorro', { accion: bad })).toBe(false);
    }

    const ctrl = new AbortController();
    const set = isolateSpecialistTools(
      ['gastos', 'ahorro', 'divisas', 'documents', 'resumen_pdf'].map(dummyTool),
      finanzas,
      [...finanzas.tools],
      ctrl.signal,
      10,
    );
    const gastos = set.find((t) => t.name === 'gastos') as AgentTool;
    await expect(gastos.execute('1', { meses: 2 } as never)).resolves.toBeDefined();
    await expect(gastos.execute('2', { pagina: true } as never)).rejects.toThrow(/Finanzas/);

    const ahorro = set.find((t) => t.name === 'ahorro') as AgentTool;
    await expect(ahorro.execute('3', { accion: 'listar' } as never)).resolves.toBeDefined();
    await expect(ahorro.execute('4', { accion: 'descartar' } as never)).rejects.toThrow(/Finanzas/);

    const gate = createChildGate({}, finanzas);
    expect(
      (await gate.check('s1', { tool: 'ahorro', args: { accion: 'listar' }, actor: 'subagent' }))
        .verdict,
    ).toBe('allow');
    expect(
      (
        await gate.check('s2', {
          tool: 'ahorro',
          args: { accion: 'descartar' },
          actor: 'subagent',
        })
      ).verdict,
    ).toBe('deny');
  });

  it('viajes y dev: trafico con aviso bloqueado; renfe_cli y github_avisos respetan accion en Gate', async () => {
    const viajes = resolveSpecialist('viajes') as SpecialistSpec;
    expect(specialistAllowsCall(viajes, 'trafico', { carretera: 'A-8' })).toBe(true);
    expect(specialistAllowsCall(viajes, 'trafico', { aviso: 'activar', carretera: 'A-8' })).toBe(
      false,
    );
    expect(specialistAllowsCall(viajes, 'renfe_cli', { accion: 'buscar' })).toBe(true);
    expect(specialistAllowsCall(viajes, 'renfe_cli', { accion: 'aviso_activar' })).toBe(false);

    const viajesGate = createChildGate({}, viajes);
    expect(
      (
        await viajesGate.check('v1', {
          tool: 'renfe_cli',
          args: { accion: 'buscar' },
          actor: 'subagent',
        })
      ).verdict,
    ).toBe('allow');
    expect(
      (
        await viajesGate.check('v2', {
          tool: 'renfe_cli',
          args: { accion: 'aviso_activar' },
          actor: 'subagent',
        })
      ).verdict,
    ).toBe('deny');

    const dev = resolveSpecialist('dev') as SpecialistSpec;
    const devGate = createChildGate({}, dev);
    expect(
      (
        await devGate.check('d1', {
          tool: 'github_avisos',
          args: { accion: 'lista' },
          actor: 'subagent',
        })
      ).verdict,
    ).toBe('allow');
    expect(
      (
        await devGate.check('d2', {
          tool: 'github_avisos',
          args: { accion: 'activar' },
          actor: 'subagent',
        })
      ).verdict,
    ).toBe('deny');

    let asked = 0;
    const directGate = new Gate({
      allowActions: ['ahorro:listar'],
      approver: async () => {
        asked++;
        return false;
      },
    });
    expect(
      (
        await directGate.check('p1', {
          tool: 'ahorro',
          args: { accion: 'listar' },
          actor: 'subagent',
        })
      ).verdict,
    ).toBe('allow');
    expect(asked).toBe(0);
    expect(
      (
        await directGate.check('p2', {
          tool: 'ahorro',
          args: { accion: 'extracto' },
          actor: 'subagent',
        })
      ).verdict,
    ).toBe('deny');
    expect(asked).toBe(1);
  });

  it('movil: pasa por aprobacion por gesto en createEffectfulChildGate', async () => {
    const movil = resolveSpecialist('movil') as SpecialistSpec;
    const questions: string[] = [];
    const gate = createEffectfulChildGate({}, movil, async (q) => {
      questions.push(q);
      return questions.length === 1;
    });
    const first = await gate.check('m1', {
      tool: 'movil_control',
      args: { action: 'tocar', x: 100, y: 200 },
      actor: 'subagent',
    });
    const second = await gate.check('m2', {
      tool: 'iphone_orden',
      args: { action: 'abrir_app', app: 'Spotify' },
      actor: 'subagent',
    });
    const deniedOther = await gate.check('m3', {
      tool: 'shell',
      args: { command: 'dir' },
      actor: 'subagent',
    });
    expect(first.verdict).toBe('allow');
    expect(second.verdict).toBe('deny');
    expect(deniedOther.verdict).toBe('deny');
    expect(questions).toHaveLength(2);
    expect(questions[0]?.startsWith('Especialista Móvil:')).toBe(true);
    expect(questions[1]?.startsWith('Especialista Móvil:')).toBe(true);
  });
});

describe('resolveSubagentFastConfig y createChildFactory', () => {
  it('aplica prioridad PA_SUBAGENT_FAST_MODEL > PA_MODELO_RAPIDO > PA_UTILITY_MODEL > cheapModelFor y respeta off', () => {
    expect(
      resolveSubagentFastConfig(BASE_CONFIG, {
        PA_SUBAGENT_FAST_MODEL: 'sub-fast',
        PA_MODELO_RAPIDO: 'rapido',
        PA_UTILITY_MODEL: 'util',
      }).model,
    ).toBe('sub-fast');

    expect(
      resolveSubagentFastConfig(BASE_CONFIG, {
        PA_MODELO_RAPIDO: 'rapido',
        PA_UTILITY_MODEL: 'util',
      }).model,
    ).toBe('rapido');

    expect(
      resolveSubagentFastConfig(BASE_CONFIG, {
        PA_UTILITY_MODEL: 'util',
      }).model,
    ).toBe('util');

    expect(resolveSubagentFastConfig(BASE_CONFIG, {}).model).toBe('gpt-4o-mini');

    for (const off of ['off', '0', 'false', ' OFF ']) {
      expect(
        resolveSubagentFastConfig(BASE_CONFIG, {
          PA_SUBAGENT_FAST_MODEL: off,
          PA_MODELO_RAPIDO: 'rapido',
        }),
      ).toBe(BASE_CONFIG);
    }
  });

  it('createChildFactory usa modelo rápido en solo lectura y nunca degrada effectful', async () => {
    vi.stubEnv('PA_SUBAGENT_FAST_MODEL', 'gpt-4.1-nano');
    const seenModels: string[] = [];
    const seenSetModels: string[] = [];
    const makeChild = createChildFactory({
      config: BASE_CONFIG,
      createAgent: async (cfg) => {
        seenModels.push(cfg.model);
        return {
          run: async () => ({
            text: 'ok',
            toolCalls: 0,
            blocked: 0,
            toolErrors: 0,
            stopReason: 'stop',
            attempts: 1,
            error: null,
            steps: [],
            filesWritten: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            usageByModel: [],
          }),
          abort: () => {},
        };
      },
    });

    await makeChild({
      prompt: 'lee',
      role: 'explorer',
      tools: ['gastos'],
      toolset: [dummyTool('gastos')],
      maxToolCalls: 5,
      signal: new AbortController().signal,
      specialist: resolveSpecialist('finanzas'),
      setModel: (m) => seenSetModels.push(m),
    });

    await makeChild({
      prompt: 'toca',
      role: 'explorer',
      tools: ['movil_control'],
      toolset: [dummyTool('movil_control')],
      maxToolCalls: 5,
      signal: new AbortController().signal,
      specialist: resolveSpecialist('movil'),
      approve: async () => true,
      setModel: (m) => seenSetModels.push(m),
    });

    expect(seenModels).toEqual(['gpt-4.1-nano', 'gpt-4o']);
    expect(seenSetModels).toEqual(['gpt-4.1-nano', 'gpt-4o']);
  });
});

describe('background: true y vista viva del pool', () => {
  it('permite background:true en especialistas de solo lectura y bloquea los effectful', async () => {
    const jobs: BackgroundJob[] = [];
    const pool = new SubagentPool({
      run: async (req) => ({ text: `ok:${req.specialist ?? req.role ?? 'generic'}` }),
    });
    const tool = createDelegateTool(pool, () => 0, {
      parentTools: () => [],
      background: (job) => {
        jobs.push(job);
        return true;
      },
    });

    const ro = await tool.execute('bg1', {
      task: 'revisa gastos',
      specialist: 'finanzas',
      background: true,
    });
    expect(ro.details.background).toBe(true);
    expect(ro.details.specialist).toBe('finanzas');
    await expect(jobs[0]?.run(new AbortController().signal)).resolves.toBe('ok:finanzas');

    for (const eff of ['tv', 'movil', 'notas']) {
      const blocked = await tool.execute(`eff-${eff}`, {
        task: 'haz algo',
        specialist: eff,
        background: true,
      });
      expect(blocked.details.error).toMatch(/aprobación en vivo/i);
    }
    expect(jobs).toHaveLength(1);
  });

  it('listLiveSubagents y abortLiveSubagent exponen estado vivo y cortan un subagente real', async () => {
    vi.resetModules();
    vi.stubEnv('PA_SUBAGENT_FAST_MODEL', 'gpt-4.1-nano');
    const faux = createFauxCore({
      provider: 'openai',
      models: [{ id: 'gpt-4o' }, { id: 'gpt-4.1-nano' }],
      tokenSize: { min: 10_000, max: 10_000 },
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    faux.setResponses([
      async () => {
        started();
        await held;
        return fauxAssistantMessage('listo');
      },
    ]);
    const primary = faux.getModel('gpt-4o');
    providerState.handle = {
      model: primary,
      modelFor: () => primary,
      modelById: (id: string) => faux.getModel(id),
      streamFn: faux.streamSimple,
      models: { completeSimple: async () => fauxAssistantMessage('') },
    };
    expect(PersonalAgent).toBeDefined();

    const daemonDelegate = await import('../src/daemon/delegate-tool.js');
    expect(daemonDelegate.listLiveSubagents()).toEqual([]);
    expect(daemonDelegate.abortLiveSubagent('inexistente')).toBe(false);

    const jobs: BackgroundJob[] = [];
    const tool = daemonDelegate.delegateTool(
      BASE_CONFIG,
      () => [],
      undefined,
      (job) => {
        jobs.push(job);
        return true;
      },
      'chat-panel-test',
    );
    const launched = await tool.execute('live-1', {
      task: 'investiga vuelos',
      specialist: 'viajes',
      background: true,
    });
    const bgId = launched.details.id as string;
    const jobPromise = jobs[0]?.run(new AbortController().signal).catch((err: unknown) => err);
    await running;

    const live = daemonDelegate.listLiveSubagents();
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({
      id: bgId,
      especialista: 'viajes',
      modelo: 'gpt-4.1-nano',
      estado: 'en-marcha',
      enFondo: true,
    });
    expect(typeof live[0]?.iniciadoEn).toBe('number');
    expect(typeof live[0]?.duracionMs).toBe('number');

    expect(daemonDelegate.abortLiveSubagent(bgId)).toBe(true);
    release();
    const err = await jobPromise;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('Cortado desde el panel web.');
    expect(daemonDelegate.listLiveSubagents()[0]?.estado).toBe('cancelado');
  });
});
