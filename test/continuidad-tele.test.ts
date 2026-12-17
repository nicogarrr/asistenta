import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BrowserService } from '../src/browser/service.js';
import type { Inbound } from '../src/channels/types.js';
import { PersonalAgent } from '../src/core/agent.js';
import { ToolLoadout } from '../src/core/toolset.js';
import { createDaemonGate } from '../src/daemon/gate.js';
import type { RunTurnDeps } from '../src/daemon/run-turn.js';
import { createRunTurn } from '../src/daemon/run-turn.js';
import type { Thread } from '../src/daemon/thread-tools.js';
import { type PeticionMovil, PuenteMovil } from '../src/movil/puente.js';
import { createBrowserTool } from '../src/tools/browser.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';
import { createTvTool } from '../src/tools/tv.js';
import { tvFastPathIntent } from '../src/tv/fast-path.js';
import { GlasshouseAmbiguousError } from '../src/tv/glasshouse.js';
import { parseTvCommand } from '../src/tv/natural.js';
import {
  CHAT_ID,
  call,
  chatKey,
  E2E_CONFIG,
  FakeTv,
  providerState,
  ScriptedModel,
  say,
  threadKey,
} from './helpers/e2e-core.js';

vi.mock('../src/cli.js', () => ({})); // e2e-core: modelo y dobles, no el daemon CLI.
vi.mock('../src/core/provider.js', () => ({
  createProviderHandle: async () => providerState.handle,
}));
vi.mock('../src/daemon/context-note.js', () => ({ buildContextNote: () => '' }));
vi.mock('../src/log.js', () => ({
  log: { info: () => {}, debug: () => {}, warn: () => {}, error: () => {} },
  redact: () => ({}),
  logHost: () => '',
}));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-continua-tv-'));
  vi.stubEnv('PA_MULTI', '0');
  vi.stubEnv('PA_APROBAR_SIEMPRE', '1');
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('red fuera del fixture');
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const ahora = Date.UTC(2026, 11, 17, 0, 50);
const base = { now: ahora, hasTv: true, lastTvOrderAt: null };
const accionTv = 'Pon en YouTube Jazz';
const telefono = 'lee mi nota en el teléfono';
const pc = 'busca ofertas en Amazon';
const multi = `${accionTv} y ${telefono}; ${pc}`;
const condicional = `${accionTv}; solo si responde, ${telefono}; ${pc}`;
const url = 'https://tienda-fixture.invalid/buscar?q=ofertas';
const nota = 'Nota DELTA · contenido local fixture';
const ofertas = 'Fixtura A y Fixtura B.';
const avisoTv = 'La tele no ha confirmado la orden. No la repito.';
const youtube = 'youtube.leanback.v4';
const noop = () => {};

it.each([
  multi,
  'Pon en YouTube Jazz y lee Notas en iOS; busca portátiles en Amazon',
  'Pon en YouTube Jazz y léeme Notas; busca ofertas en Amazon',
  'Pon en YouTube Jazz;lee Notas',
  'Pon en YouTube Jazz\nLee mis notas',
  'Pon en YouTube Jazz y busca ofertas en Amazon',
  'Pon en YouTube «Luz y sombra» y lee mi agenda',
  'Pon en YouTube Jazz y en el Android mira Notas',
  'Pon en YouTube Jazz. En mi teléfono consulta las notas',
  'Pon en YouTube Jazz en el salón; busca ofertas en Amazon',
  'Pon en YouTube Jazz,ADEMÁS comprueba el calendario',
  'Pon en YouTube Jazz y léeme la nota con la tele del salón',
  'Pon https://youtu.be/Q5NJDungHzI; consulta las notas',
  condicional,
] as const)('no consume una orden posterior: %s', (text) => {
  expect(tvFastPathIntent({ ...base, text, tvNames: ['salón'] })).toBeNull();
  expect(parseTvCommand(text)).toBeNull();
});

it.each([
  ['Pon en YouTube Jazz y blues', 'jazz y blues'],
  ['Pon en YouTube «Canta y no llores»', 'canta y no llores'],
  ['Pon en YouTube «Luz y lee mi agenda»', 'luz y lee mi agenda'],
  ['Pon en YouTube «Luz y lee mi agenda» en el salón', 'luz y lee mi agenda'],
  ['Pon en YouTube «Jazz; busca ofertas en Amazon»', 'jazz; busca ofertas en amazon'],
  ['Pon en YouTube Los que ven y leen', 'los que ven y leen'],
  ['Pon en YouTube Cine y portátiles', 'cine y portátiles'],
  ['Pon en YouTube «La agenda. Lee mis notas»', 'la agenda. lee mis notas'],
  ['Pon en YouTube https://youtu.be/Q5NJDungHzI', 'https://youtu.be/Q5NJDungHzI'],
  ['Pon en Netflix Rick y Morty', 'rick y morty'],
  ['Pon en YouTube Jazz; Blues', 'jazz blues'],
] as const)('conserva una sola petición de reproducción: %s', (text, query) => {
  expect(tvFastPathIntent({ ...base, text, tvNames: ['salón'] })).toMatchObject({
    action: 'search',
    text: query,
  });
});

type Caso = 'independiente' | 'condicional' | 'permiso-no';

/** Mismo corte del atajo en CLI; después, el daemon real y una Pi guionizada. */
async function ejecutar(caso: Caso) {
  const text = caso === 'condicional' ? condicional : multi;
  const acciones: string[] = [];
  const consultas: string[] = [];
  const outputs: string[] = [];
  const key = threadKey();
  const inbound: Inbound = {
    channel: 'telegram',
    account: 'prueba',
    chatId: CHAT_ID,
    userId: CHAT_ID,
    authorised: true,
    messageId: '79',
    receivedAt: new Date(ahora).toISOString(),
    text,
  };
  const tele = new FakeTv();
  const tvTool = createTvTool({
    ...tele.deps(),
    launchParams: async (_app, params) => {
      const target = new URL(params.contentTarget ?? 'https://tv.invalid');
      acciones.push(`tv:${new URLSearchParams(target.hash.split('?')[1] ?? '').get('q')}`);
      throw new GlasshouseAmbiguousError('sin acuse en la TV simulada');
    },
  });
  const enlace = new PuenteMovil('https://stardive.invalid', 'fake', async (_, init) => {
    const p: PeticionMovil = JSON.parse(init?.body ?? '{}');
    acciones.push(`${p.plataforma}:${p.accion}`);
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, texto: nota }) };
  });
  const herramientas = [
    tvTool,
    createMovilControlTool(() => enlace),
    createBrowserTool(
      {
        open: async (scope: string, target: string, opt: { visible: boolean }) => {
          if (scope !== key || !opt.visible || target !== url)
            throw new Error('destino distinto al fixture');
          acciones.push('pc:buscar');
          return { url: target, title: 'Tienda ficticia', visible: true, status: 200 };
        },
        currentUrl: () => url,
        isVisible: () => true,
        snapshot: async () => {
          acciones.push('pc:leer');
          return ofertas;
        },
      } as unknown as BrowserService,
      () => key,
    ),
  ] as unknown as AgentTool[];
  const disposicion = new ToolLoadout(herramientas).loadFor(text);
  const model = new ScriptedModel();

  if (tvFastPathIntent({ ...base, text })) {
    // El CLI ejecuta solo la orden de TV y retorna incluso si hay excepción.
    try {
      await tvTool.execute('fast-fixture', { action: 'command', text });
    } catch {
      outputs.push(avisoTv);
    }
    return { acciones, consultas, outputs, modelo: model.contexts.length, original: '' };
  }
  const gate = createDaemonGate({
    threadKey: key,
    dbPath: join(dir, 'gate.db'),
    ownerChat: true,
    ask: async (_, nombre) => {
      consultas.push(nombre);
      return { approved: !(caso === 'permiso-no' && nombre === 'movil_control'), scope: 'once' };
    },
  });
  const agent = await PersonalAgent.create(E2E_CONFIG, herramientas, gate, 'asistenta', {
    sessionId: key,
    desktop: true,
    deferTools: true,
  });
  const pasos: Parameters<ScriptedModel['script']> = [];
  if (!disposicion.includes('tv')) pasos.push(call('cargar_herramienta', { nombre: 'tv' }));
  if (caso !== 'condicional' && !disposicion.includes('movil_control'))
    pasos.push(call('cargar_herramienta', { nombre: 'movil_control' }));
  pasos.push(call('tv', { action: 'search', appId: youtube, text: 'Jazz' }));
  const falloVisible = () => {
    expect(model.lastRequest()).toContain('La orden salio pero la tele no contesto');
  };
  if (caso !== 'condicional')
    pasos.push(() => {
      falloVisible();
      return call('movil_control', { plataforma: 'iphone', action: 'leer', buscar: 'Nota DELTA' });
    });
  pasos.push(
    () => {
      falloVisible();
      return call('browser', { action: 'open', url, visible: true });
    },
    call('browser', { action: 'snapshot' }),
  );
  pasos.push(() => {
    const visto = model.lastRequest().includes(nota);
    expect(visto).toBe(caso === 'independiente');
    return say(
      `${avisoTv} ${visto ? `${nota}. ` : caso === 'condicional' ? 'No leo la nota sin la confirmación de TV. ' : 'No se concedió la lectura de la nota. '}${ofertas}`,
    );
  });
  model.script(...pasos);
  const hilo = {
    key,
    chatKey: chatKey(),
    name: 'main',
    generation: 0,
    active: false,
    agent,
    gate,
  } as unknown as Thread;
  const runTurn = createRunTurn({
    config: E2E_CONFIG,
    autoRetries: { cancel: noop },
    sessions: { begin: () => '', end: noop, addTurn: noop },
    threads: new Map(),
    threadInbound: new Map(),
    threadOutputs: { bind: noop, release: noop },
    inboundFor: () => inbound,
    messageThread: new Map(),
    turnWatchdog: { begin: noop, note: noop, end: noop },
    instincts: { scopes: () => [], rulesIn: () => [], suggestIn: () => [], observe: noop },
    baseExpertos: { nombres: () => [] },
    gateOwnerId: Number(CHAT_ID),
    vigilanteOwnerId: Number(CHAT_ID),
    esHiloDueno: () => false,
    episodiosDelTurno: () => '',
    learnedRoutes: { match: () => null },
    recentFacts: { peek: () => null },
    memory: { scopes: () => [] },
    skillRepeats: { observe: () => null },
    skills: { list: () => [] },
    modelErrorAsk: () => '',
    retryOffered: new Set(),
    errorActions: new Map(),
    voiceAsked: new Set(),
    actions: { record: noop },
    purchaseApprovals: { forgetThread: noop },
    followups: { touchMentioned: noop },
    proactividad: { noteConversation: noop },
  } as unknown as RunTurnDeps);
  await runTurn(hilo, inbound, text, { out: { answer: (s) => outputs.push(s), note: noop } });
  expect(fetch).not.toHaveBeenCalled();
  return {
    acciones,
    consultas,
    outputs,
    modelo: model.contexts.length,
    original: JSON.stringify(model.contexts[0]),
  };
}

it.each(['independiente', 'condicional', 'permiso-no'] as const)(
  'continuidad con el mismo contexto tras TV sin acuse: %s',
  async (caso) => {
    const r = await ejecutar(caso);
    if (process.env.PA_MEDIR_CONTINUIDAD === '1')
      console.log({ caso, acciones: r.acciones, consultas: r.consultas, modelo: r.modelo });
    expect(r.modelo).toBeGreaterThan(0);
    expect(r.original).toContain(caso === 'condicional' ? condicional : multi);
    expect(r.acciones).toEqual([
      'tv:Jazz',
      ...(caso === 'independiente' ? ['iphone:leer'] : []),
      'pc:buscar',
      'pc:leer',
    ]);
    expect(r.consultas).toEqual([
      'tv',
      ...(caso === 'condicional' ? [] : ['movil_control']),
      ...(caso === 'independiente' ? ['browser'] : []),
    ]);
    expect(r.outputs.join(' ')).toContain(avisoTv);
    expect(r.outputs.join(' ')).toContain(ofertas);
    expect(r.outputs.join(' ').includes(nota)).toBe(caso === 'independiente');
  },
);
