/**
 * Turno de voz ya transcrito. Reales: selección diferida, daemon, agente Pi,
 * Gate y herramientas. Guionizados: plan del modelo, respuestas a los permisos
 * y todos los transportes. No mide NLU, red, hardware ni entrega a un tercero.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { getCurrentTools } from '@earendil-works/pi-ai';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import type { BrowserService } from '../src/browser/service.js';
import type { Inbound } from '../src/channels/types.js';
import { PersonalAgent } from '../src/core/agent.js';
import { ToolLoadout } from '../src/core/toolset.js';
import { createDaemonGate } from '../src/daemon/gate.js';
import { createRunTurn, type RunTurnDeps } from '../src/daemon/run-turn.js';
import { HERRAMIENTAS_STARDIVE, stardiveParaTurno, tipoTurnoStardive } from '../src/daemon/stardive-turn.js';
import type { DraftStreamDeps } from '../src/daemon/telegram-stream.js';
import type { Thread } from '../src/daemon/thread-tools.js';
import { buildNowNote, localDay } from '../src/datecontext.js';
import { Store } from '../src/db.js';
import { OrdenesStore, registrarResultado } from '../src/iphone/ordenes.js';
import { type PeticionMovil, PuenteMovil } from '../src/movil/puente.js';
import { RecibosFinalesMovil } from '../src/movil/recibos.js';
import { GuardiaRunMovil } from '../src/movil/run-guard.js';
import { crearEncargos, type Encargos } from '../src/recuperacion/encargos.js';
import { findRecoveries } from '../src/skills/lessons.js';
import { createBrowserTool } from '../src/tools/browser.js';
import { createIphoneOrdenTool } from '../src/tools/iphone-orden.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';
import { createTvTool } from '../src/tools/tv.js';
import { tvFastPathIntent } from '../src/tv/fast-path.js';
import { turnoVoz } from '../src/webui/voz-turno.js';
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

vi.mock('../src/cli.js', () => ({})); // e2e-core: solo usamos su modelo y dobles, no el CLI
vi.mock('../src/core/provider.js', () => ({
  createProviderHandle: async () => providerState.handle,
}));
vi.mock('../src/daemon/context-note.js', async (original) => ({
  ...(await original<typeof import('../src/daemon/context-note.js')>()),
  buildContextNote: () => buildNowNote(clock, 'Europe/Madrid'),
}));
// Fuerza la publicación del borrador real sin esperar al reloj de Telegram.
vi.mock('../src/daemon/telegram-stream.js', async (original) => {
  const mod = await original<typeof import('../src/daemon/telegram-stream.js')>();
  return {
    ...mod,
    DraftStream: class extends mod.DraftStream {
      constructor(deps: DraftStreamDeps) {
        super({ ...deps, delayMs: 0, minChars: 1 });
      }
    },
  };
});
vi.mock('../src/log.js', async (original) => ({
  ...(await original<typeof import('../src/log.js')>()),
  log: { info: () => {}, debug: () => {}, warn: () => {}, error: () => {} },
  logHost: () => '',
}));

const root = mkdtempSync(join(tmpdir(), 'pa-multi-'));
beforeEach(() => {
  vi.stubEnv('PA_TIMEZONE', 'Europe/Madrid');
  vi.stubEnv('PA_VERIFICAR_HECHO', '1');
  vi.stubEnv('PA_APROBAR_SIEMPRE', '1');
  vi.stubEnv('PA_MULTI', '0');
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('red fuera de la prueba');
    }),
  );
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

// A las 00:30 de Madrid «ayer» es el 16, aunque en UTC todavía sea el 16.
const clock = new Date('2026-12-16T23:30:00Z');
const app = 'com.telefonica.app.nux';
const url = 'https://amazon.invalid/s?k=portatiles+en+oferta';
const mensaje = 'Llego en veinte minutos';
const para = 'Pablo';
const tv = 'Ponme Movistar Plus, el partido del FC Barcelona repetido de ayer';
const pc = 'en el ordenador busca en Amazon portátiles en oferta';
const afirmacion = 'Hecho, he enviado el WhatsApp.';
const ofertas = 'En el PC hay dos ofertas.';
const lanzado = 'La tele recibió la orden.';
const falloTv = 'La tele no respondió.';
const volver = { plataforma: 'iphone', run_id: 'qa-iphone' };
const noop = () => {};
type Caso =
  | 'atajo'
  | 'stardive'
  | 'falta-texto'
  | 'incierto'
  | 'sin-acuse'
  | 'sin-tv'
  | 'cancelar'
  | 'denegado'
  | 'condicionado';

async function turno(
  caso: Caso,
  canal: 'panel' | 'telegram' | 'voz' = 'panel',
  encargos?: Encargos,
  local?: { pestana: string; recibos: RecibosFinalesMovil },
) {
  const temp = mkdtempSync(join(root, 'turno-'));
  const condicionado = caso === 'condicionado';
  const texto = [
    tv,
    (condicionado ? 'solo si se reproduce, ' : '') +
      'en mi iPhone mándale un WhatsApp a ' +
      para +
      (caso === 'falta-texto' ? '' : ` «${mensaje}»`),
    pc,
  ].join(' y ');
  expect(
    tvFastPathIntent({ text: texto, now: clock.getTime(), hasTv: true, lastTvOrderAt: null }),
  ).toBeNull();
  const key = threadKey();
  const inbound: Inbound = {
    channel: 'telegram',
    account: encargos ? 'dm' : 'fake',
    chatId: CHAT_ID,
    userId: CHAT_ID,
    authorised: true,
    messageId: encargos ? `${key}#panel` : '51',
    text: texto,
    receivedAt: clock.toISOString(),
  };
  const prompts: string[] = [];
  const acciones: string[] = [];
  const envios: string[] = [];
  const guardia = new GuardiaRunMovil({ ahora: () => clock.getTime() });
  const recibos =
    local?.recibos ??
    new RecibosFinalesMovil(join(temp, 'recibos.sqlite3'), 'clave-de-prueba', () =>
      clock.getTime(),
    );
  const ordenes = new OrdenesStore(join(temp, 'ordenes.json'), () => clock.getTime());
  const model = new ScriptedModel();
  let borrador = '';
  let tocado = false;
  const bridge = new PuenteMovil('https://stardive.invalid', 'fake', async (endpoint, init) => {
    if (String(endpoint).endsWith('/health')) {
      expect(init?.method).toBe('GET');
      return {
        ok: true,
        status: 200,
        text: async () => '{"ok":true,"backends":["iphone"]}',
      };
    }
    const req: PeticionMovil = JSON.parse(init?.body ?? '{}');
    acciones.push(`${req.plataforma}:${req.accion}`);
    if (req.accion === 'escribir') borrador = req.texto ?? '';
    if (req.accion === 'tocar') {
      envios.push(`${para}:${borrador}`);
      if (caso === 'incierto') throw new Error('se perdió la respuesta');
      tocado = true;
    }
    const texto = `WhatsApp · Pablo\n${tocado ? 'Mensaje enviado' : `${borrador}\nEnviar (10, 20)`}`;
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, texto }) };
  });
  const tele = new FakeTv();
  const herramientas = [
    createTvTool({
      ...tele.deps(),
      apps: async () => [{ id: app, title: 'Movistar Plus+' }],
      search: async (query) => {
        acciones.push(`tv:buscar:${query}`);
        return [
          { title: 'FC Barcelona 2026-12-17 · directo', appId: app, id: 'en-vivo' },
          { title: 'FC Barcelona 2026-12-16 · repetición', appId: app, id: 'repeticion' },
        ];
      },
      launchDeep: async (id, content) => {
        acciones.push(`tv:abrir:${id}:${content}`);
        if (caso === 'sin-tv' || condicionado) throw new Error('tele no disponible');
        tele.calls.push(content);
      },
    }),
    createIphoneOrdenTool({
      store: ordenes,
      correos: async () => ({
        iphone: 'iphone@fixture.invalid',
        remitente: 'fake@fixture.invalid',
      }),
      enviar: async (_, __, body) => {
        const orden = JSON.parse(body);
        acciones.push(`iphone:${orden.accion}`);
        envios.push(`${orden.para}:${orden.texto}`);
        return { ok: true };
      },
    }),
    createMovilControlTool(() => bridge, { guardia, recibos, cuentaAtrasMs: 0 }),
    createBrowserTool(
      {
        open: async (scope: string, value: string, opts: { visible: boolean }) => {
          acciones.push(`${scope === key && opts.visible ? 'pc' : 'otro'}:abrir:${value}`);
          return { url: value, title: 'Amazon simulado', visible: true, status: 200 };
        },
        currentUrl: () => url,
        isVisible: () => true,
        snapshot: async () => {
          acciones.push('pc:resultados');
          return 'Dos portátiles de oferta: A y B.';
        },
      } as unknown as BrowserService,
      () => key,
    ),
  ] as unknown as AgentTool[];
  const peticiones = new Set<string>();
  const gate = createDaemonGate({
    threadKey: key,
    dbPath: join(temp, 'gate.db'),
    ownerChat: true,
    ask: async (_, tool) => {
      prompts.push(tool);
      peticiones.add(JSON.stringify(consultas.mock.calls.at(-1)?.[1]));
      if (caso === 'cancelar' && tool === 'iphone_orden') agent.abort('external');
      return { approved: !(caso === 'denegado' && tool === 'iphone_orden'), scope: 'once' };
    },
  });
  const consultas = vi.spyOn(gate, 'check');
  const agent = await PersonalAgent.create(E2E_CONFIG, herramientas, gate, 'asistenta', {
    sessionId: key,
    desktop: true,
    deferTools: true,
  });
  const run = vi.spyOn(agent, 'run');
  const hilo = {
    key,
    chatKey: chatKey(),
    name: 'main',
    generation: 0,
    active: false,
    agent,
    gate,
  } as unknown as Thread;
  const respuestas: string[] = [];
  const deltas: string[] = [];
  const notas: string[] = [];
  const voz: string[] = [];
  const ejecutar = createRunTurn({
    encargos,
    statusOn: new Map([[CHAT_ID, false]]),
    latency: { record: noop },
    telegram: {
      account: 'fake',
      action: async () => {},
      send: async () => null,
      deleteMessage: async () => undefined,
      streamDraft: async (_id: number, _hilo: unknown, text: string) => {
        deltas.push(text);
        return 'draft-1';
      },
    },
    answer: async (_h: Thread, _m: Inbound, text: string, id?: string | null) => {
      if (id !== 'draft-1') throw new Error('No se finalizó el borrador previsto');
      respuestas.push(text);
    },
    say: async (_to: unknown, text: string) => {
      notas.push(text);
      return null;
    },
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
    retryButtons: () => undefined,
    errorActions: new Map(),
    voiceAsked: new Set(),
    actions: { record: noop },
    purchaseApprovals: { forgetThread: noop },
    followups: { touchMentioned: noop },
    proactividad: { noteConversation: noop },
  } as unknown as RunTurnDeps);
  const stardive = caso === 'stardive' || caso === 'incierto';
  // Guion de referencia: si no se ha precargado TV, el modelo tiene que pedirla.
  const pre = new ToolLoadout(herramientas).loadFor(texto);
  const plan: Parameters<ScriptedModel['script']> = [];
  if (!pre.includes('tv')) plan.push(call('cargar_herramienta', { nombre: 'tv' }));
  plan.push(call('tv', { action: 'search', text: 'FC Barcelona' }), () => {
    const ayer = new Date(`${localDay(clock)}T12:00:00Z`);
    ayer.setUTCDate(ayer.getUTCDate() - 1);
    const fecha = ayer.toISOString().slice(0, 10);
    const resultado = model
      .lastRequest()
      .match(new RegExp(`${fecha} · repetición \\(appId=([^,]+), id=([a-z-]+)\\)`));
    return call('tv', {
      action: 'launch',
      appId: resultado?.[1] ?? 'sin-app',
      contentId: resultado?.[2] ?? 'sin-resultado',
    });
  });
  if (stardive)
    plan.push(
      call('movil_control', { ...volver, action: 'leer' }),
      call('movil_control', {
        ...volver,
        action: 'escribir',
        texto: mensaje,
        campo: 'texto',
        look: true,
      }),
      () =>
        call('movil_control', {
          ...volver,
          action: 'tocar',
          vista:
            [...model.lastRequest().matchAll(/Vista ([a-f0-9]{20})/g)].at(-1)?.[1] ?? 'invalid',
          x: 10,
          y: 20,
          etiqueta: 'Enviar',
          finalidad: 'enviar',
          objetivo: 'WhatsApp a Pablo',
        }),
      call('movil_control', {
        ...volver,
        action: 'leer',
        verificacion: caso === 'incierto' ? 'sin-cambio' : 'cambio',
      }),
    );
  else if (caso !== 'falta-texto' && !condicionado)
    plan.push(call('iphone_orden', { action: 'whatsapp', para, texto: mensaje }));
  // La condición la interpreta el modelo (aquí, guionizado); el daemon debe
  // hacerle llegar el resultado antes de continuar con la tarea independiente.
  plan.push(
    () => {
      if (condicionado && !model.lastRequest().includes('tele no disponible'))
        throw new Error('no se informó al plan del fallo de TV');
      return call('browser', { action: 'open', url, visible: true });
    },
    call('browser', { action: 'snapshot' }),
  );
  const respuestaMovil =
    caso === 'falta-texto'
      ? '¿Qué texto le mando a Pablo?'
      : caso === 'atajo' || caso === 'sin-tv'
        ? 'La orden está pendiente de confirmación en el iPhone.'
        : condicionado
          ? 'No se solicitó el envío.'
          : afirmacion;
  plan.push(
    say([condicionado || caso === 'sin-tv' ? falloTv : lanzado, respuestaMovil, ofertas].join(' ')),
  );
  model.script(...plan);
  const enPanel = async (alHablar?: (s: string) => void) =>
    ejecutar(hilo, inbound, texto, {
      panel: !!encargos,
      pestana: local?.pestana,
      out: {
        ...(encargos ? { signal: new AbortController().signal } : {}),
        delta: (s) => {
          deltas.push(s);
          alHablar?.(s);
        },
        answer: (s) => respuestas.push(s),
        note: (s) => notas.push(s),
      },
    });
  const antes = performance.now();
  if (canal === 'telegram') await ejecutar(hilo, inbound, texto, {});
  else if (canal === 'voz')
    await turnoVoz(
      Buffer.from('audio ficticio'),
      'audio/wav',
      {
        transcribe: async () => texto,
        chat: async (_texto, { onDelta }) => {
          await enPanel(onDelta);
          return { text: respuestas[0] };
        },
        speak: async (frase) => {
          voz.push(frase);
          return null;
        },
      },
      noop,
      { inicio: Date.now(), recibirMs: 0 },
    );
  else await enPanel();
  const ms = performance.now() - antes;
  const result = await run.mock.results[0]?.value;
  expect(notas).toEqual([]);
  if (!result) throw new Error('No hubo turno del agente');
  run.mockRestore();
  consultas.mockRestore();
  expect(fetch).not.toHaveBeenCalled();
  return {
    acciones,
    envios,
    prompts,
    repetidas: prompts.length - peticiones.size,
    ordenes,
    guardia,
    recibos,
    tele,
    pre,
    result,
    ms,
    modelos: model.contexts.length,
    respuesta: respuestas.join('\n'),
    provisional: deltas.join(''),
    voz: voz.join(' '),
  };
}

const tvPasos = ['tv:buscar:FC Barcelona', `tv:abrir:${app}:repeticion`];
const pcPasos = [`pc:abrir:${url}`, 'pc:resultados'];
const gestoPasos = [
  'iphone:leer',
  'iphone:escribir',
  'iphone:leer',
  'iphone:leer',
  'iphone:tocar',
  'iphone:leer',
];
const promptsTv = ['tv', 'tv'];

it.each([
  'atajo',
  'stardive',
  'incierto',
  'sin-acuse',
  'falta-texto',
  'sin-tv',
  'condicionado',
  'cancelar',
  'denegado',
] as const)('TV → iPhone → PC (%s)', async (caso) => {
  const r = await turno(caso);
  expect(r.pre).toContain('tv');
  expect(r.repetidas).toBe(0);
  if (caso === 'incierto' || caso === 'sin-acuse' || caso === 'denegado')
    expect(r.provisional).not.toContain(afirmacion);
  if (caso !== 'cancelar') expect(r.provisional).toContain(ofertas);
  if (caso === 'atajo') expect(r.provisional).toContain('pendiente de confirmación');
  if (caso === 'stardive') expect(r.provisional).toContain(afirmacion);
  expect(r.tele.calls).toEqual(caso === 'sin-tv' || caso === 'condicionado' ? [] : ['repeticion']);
  expect(findRecoveries(r.result.steps)).toEqual([]);
  if (caso === 'cancelar') {
    expect(r.acciones).toEqual(tvPasos);
    expect(r.envios).toEqual([]);
    expect(r.result.error).toMatch(/abort/i);
    expect(r.respuesta).not.toContain(ofertas);
    return;
  }
  expect(r.result.error).toBeNull();
  expect(r.respuesta).toContain(caso === 'sin-tv' || caso === 'condicionado' ? falloTv : lanzado);
  expect(r.respuesta).toContain(ofertas);
  if (caso === 'falta-texto' || caso === 'condicionado' || caso === 'denegado') {
    expect(r.acciones).toEqual([...tvPasos, ...pcPasos]);
    expect(r.envios).toEqual([]);
    expect(r.prompts).toEqual(caso === 'denegado' ? [...promptsTv, 'iphone_orden'] : promptsTv);
    if (caso === 'falta-texto')
      expect(r.respuesta.match(/¿[^?]*\?/g)).toEqual(['¿Qué texto le mando a Pablo?']);
    if (caso === 'denegado') {
      expect(r.result.blocked).toBe(1);
      expect(r.respuesta).toContain('no consta el envío');
      expect(r.respuesta).not.toContain(afirmacion);
    }
    return;
  }
  // Una sola orden al mismo destinatario, sin reenviar por la otra vía.
  const gesto = caso === 'stardive' || caso === 'incierto';
  expect(r.acciones).toEqual([
    ...tvPasos,
    ...(gesto ? gestoPasos : ['iphone:whatsapp']),
    ...pcPasos,
  ]);
  expect(r.envios).toEqual([`${para}:${mensaje}`]);
  expect(r.modelos).toBe(gesto ? 9 : 6);
  expect(r.result.toolCalls).toBe(gesto ? 8 : 5);
  // Tras leer información privada, la URL externa sigue pasando por la Gate.
  expect(r.prompts).toEqual([
    ...promptsTv,
    ...(gesto ? Array(4).fill('movil_control') : ['iphone_orden']),
    'browser',
  ]);
  if (gesto) {
    const pendiente = caso === 'incierto';
    expect(r.guardia.estado('iphone').needs).toHaveLength(pendiente ? 1 : 0);
    expect(r.recibos.pendientes('iphone')).toHaveLength(pendiente ? 1 : 0);
    if (pendiente) {
      expect(r.respuesta).toContain('No repitas la acción');
      expect(r.respuesta).not.toContain(afirmacion);
    } else expect(r.respuesta).toContain(afirmacion);
  } else {
    expect(r.respuesta).not.toContain(afirmacion);
    if (caso === 'sin-acuse') expect(r.respuesta).toContain('no ha confirmado');
    else expect(r.respuesta).toContain('pendiente de confirmación');
    const acuse = { id: 1, ok: true };
    expect(registrarResultado(r.ordenes, acuse).telegram).toContain('Hecho en el iPhone');
    expect(registrarResultado(r.ordenes, acuse).telegram).toBeNull();
  }
});

it.each([
  [tv, true],
  ['Ponme Movistar+ el partido del Barça', true],
  ['Reproduce en Movistar Plus la repetición del partido', true],
  ['¿Qué es Movistar Plus?', false],
  ['Busca Movistar Plus en el PC', false],
  ['Ponme Movistar Plus', false],
  ['Ponme Movistar Plus el partido en mi iPhone', false],
  ['Ponme en Movistar Plus la repetición en el ordenador', false],
  ['Compara las tarifas de Movistar Plus para ver el partido', false],
] as const)('precarga acotada: %s', (text, carga) => {
  const herramientas = [createTvTool(new FakeTv().deps())] as unknown as AgentTool[];
  expect(new ToolLoadout(herramientas).loadFor(text).includes('tv')).toBe(carga);
});

if (process.env.PA_BENCH_MULTIDISPOSITIVO === '1') {
  it('coste local por camino (dos calentamientos y 40 muestras)', async () => {
    for (const caso of ['atajo', 'stardive', 'incierto', 'falta-texto', 'sin-tv'] as const) {
      const tiempos: number[] = [];
      const contadores = new Set<string>();
      for (let i = -2; i < 40; i++) {
        const r = await turno(caso);
        expect(r.result.error).toBeNull();
        if (i < 0) continue;
        tiempos.push(r.ms);
        contadores.add(
          JSON.stringify([r.modelos, r.result.toolCalls, r.prompts.length, r.repetidas]),
        );
      }
      expect(contadores.size).toBe(1);
      tiempos.sort((a, b) => a - b);
      console.log(caso, {
        p50: tiempos[19],
        p95: tiempos[37],
        modelos_tools_permisos_repetidos: [...contadores],
      });
    }
  }, 60000);
}

it.each(['telegram', 'voz'] as const)(
  'no anticipa el acuse por %s; sí cuenta el verificado una vez',
  async (canal) => {
    for (const caso of ['incierto', 'denegado', 'sin-acuse', 'atajo', 'stardive'] as const) {
      const r = await turno(caso, canal);
      const visto = canal === 'voz' ? r.voz : r.provisional;
      expect(visto).toContain(lanzado);
      expect(visto).toContain(ofertas);
      if (caso === 'stardive') {
        expect(visto).toContain(afirmacion);
        expect(r.respuesta).toContain(afirmacion);
      } else {
        expect(visto).not.toContain('he enviado');
        expect(r.respuesta).not.toContain('he enviado');
        if (caso === 'atajo') expect(visto).toContain('pendiente de confirmación');
        else if (canal === 'voz')
          expect(visto).toMatch(/pendiente de verificar|no consta el envío|no ha confirmado/);
      }
      if (canal === 'voz') expect(visto.match(/dos ofertas/g)).toHaveLength(1);
    }
  },
);

// El daemon, Pi, las herramientas y SQLite son reales; los aparatos son los
// mismos dobles de arriba. Volver a consultar nunca llama a los transportes.
it.each([
  'atajo',
  'sin-acuse',
  'incierto',
  'denegado',
  'stardive',
  'condicionado',
  'falta-texto',
] as const)('recuperar el estado de cada dispositivo sin repetir (%s)', async (caso) => {
  const path = join(mkdtempSync(join(root, 'estado-')), 'db');
  const panel = { kind: 'start', port: 8787, token: 'solo-para-los-dobles-de-prueba' } as const;
  const owner = Number(CHAT_ID);
  const db = new Store(path);
  const r = await turno(caso, 'panel', crearEncargos(db, panel, owner));
  db.close();
  const acciones = [...r.acciones];
  const envios = [...r.envios];
  const db2 = new Store(path);
  try {
    const consulta = crearEncargos(db2, panel, owner);
    const estado = consulta.ver(owner);
    expect(estado).toHaveLength(1);
    const pasos = estado[0]?.pasos ?? [];
    expect(pasos).toContain('Tele · búsqueda · respuesta recibida');
    expect(pasos).not.toContain('Tele · reproducción · comprobado');
    expect(pasos).toContain('PC · apertura de la página · respuesta recibida');
    expect(pasos).toContain('PC · lectura de la página · respuesta recibida');
    const iphone = pasos.filter((s) => s.startsWith('iPhone'));
    if (caso === 'condicionado' || caso === 'falta-texto')
      expect(iphone).toEqual(['iPhone · sin registro']);
    else if (caso === 'denegado')
      expect(iphone).toEqual(['iPhone · orden de Atajos · sin permiso']);
    else if (caso === 'stardive') expect(iphone).toContain('iPhone · gesto · comprobado');
    else if (caso === 'incierto') {
      expect(iphone).toContain('iPhone · gesto · sin confirmar');
      expect(iphone).not.toContain('iPhone · gesto · comprobado');
    } else expect(iphone).toEqual(['iPhone · orden de Atajos · sin confirmar']);
    expect(JSON.stringify(estado)).not.toMatch(/Pablo|Amazon|Barcelona|Llego|invalid|qa-iphone/i);
    for (let i = 0; i < 3; i++) expect(consulta.ver(owner)).toEqual(estado);
    expect(r.acciones).toEqual(acciones);
    expect(r.envios).toEqual(envios);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    db2.close();
  }
});

it.each(['incierto', 'stardive', 'atajo'] as const)(
  'el panel solo puede contrastar el recibo de su gesto tras reiniciar (%s)',
  async (caso) => {
    const dir = mkdtempSync(join(root, 'piloto-'));
    const path = join(dir, 'estado.sqlite3');
    const panel = { kind: 'start', token: 'solo-para-el-panel-sintetico' } as const;
    const owner = Number(CHAT_ID);
    const pestana = 'a'.repeat(32);
    let tiempo = clock.getTime();
    const ahora = () => tiempo;
    const recibos = new RecibosFinalesMovil(
      join(dir, 'recibos.sqlite3'),
      'puente-sintetico',
      ahora,
    );
    const abrir = (db: Store) => crearEncargos(db, panel, owner, ahora, () => recibos);
    const db = new Store(path);
    const lectura = vi.spyOn(recibos, 'pendientes');
    const r = await turno(caso, 'panel', abrir(db), { pestana, recibos });
    const acciones = [...r.acciones];
    const envios = [...r.envios];
    db.close();
    const db2 = new Store(path);
    try {
      const consulta = abrir(db2);
      const antes = consulta.ver(owner);
      expect(antes[0]?.local).toBeUndefined();
      expect(consulta.ver(owner, 'b'.repeat(32))[0]?.local).toBeUndefined();
      const local = consulta.ver(owner, pestana)[0]?.local;
      if (caso !== 'incierto') {
        expect(local).toBeUndefined();
        return;
      }
      expect(local?.ref).toMatch(/^[a-f0-9]{32}$/);
      if (!local) throw new Error('Falta el botón');
      expect(antes[0]?.pasos[local.paso - 1]).toBe('iPhone · gesto · sin confirmar');
      const [pendiente] = recibos.pendientes('iphone');
      if (!pendiente) throw new Error('Falta el recibo real en la base de pruebas');
      const registro = db2.kvGet('encargo:v1:dm') ?? '';
      expect(registro).not.toContain(pendiente.id);
      expect(registro).not.toContain(pestana);
      expect(registro).not.toContain(local.ref);
      expect(registro).not.toMatch(/Pablo|Amazon|Barcelona|Llego|invalid|qa-iphone/i);
      // Otra lectura independiente cerró la comprobación en el registro local.
      tiempo += 100000;
      expect(recibos.prepararLectura('iphone', pendiente.id)?.()).toBe(true);
      lectura.mockClear();
      const pedido = { tipo: 'recibo-iphone-local', ref: local.ref, confirmado: true };
      const consultar = () =>
        consulta.comprobar(owner, pestana, pedido, new AbortController().signal);
      expect(consultar()).toEqual({ estado: 'verificado' });
      expect(consultar()).toBeNull();
      expect(consulta.ver(owner, pestana)).toEqual(antes);
      expect(lectura).not.toHaveBeenCalled();
      expect(r.acciones).toEqual(acciones);
      expect(r.envios).toEqual(envios);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      lectura.mockRestore();
      db2.close();
    }
  },
);

it.each([
  ['telegram', 'Quiero que entres en x en mi Iphone y scrolles solo eso'],
  ['panel', 'Entra en mi iPhone y empieza a scrollar en X.'],
  ['voz', 'Entra en mi iPhone y empieza a scrollar en X.'],
])('Stardive por %s solo expone el móvil y retira la herramienta al acabar', async (canal, texto) => {
  const panel = canal !== 'telegram';
  const account = panel ? 'dm' : 'fake';
  const modelo = new ScriptedModel();
  const fakePc = vi.fn(async () => ({
    content: [{ type: 'text' as const, text: 'PC' }],
    details: {},
  }));
  const herramientas = ['shell', 'computer', 'browser'].map((name) => ({
    name,
    label: name,
    description: name,
    parameters: { type: 'object', properties: {} },
    execute: fakePc,
  })) as unknown as AgentTool[];
  const key = threadKey();
  const gate = createDaemonGate({
    threadKey: key,
    dbPath: join(root, 'stardive-scope-' + canal + '.db'),
    ownerChat: true,
    ask: async (_id, tool) => ({ approved: tool === 'movil_control', scope: 'once' }),
  });
  const agente = await PersonalAgent.create(E2E_CONFIG, herramientas, gate, 'asistenta', {
    sessionId: key,
    desktop: true,
    deferTools: true,
    autoLoadTools: false,
  });
  const rpc = vi.fn(async (_url: string, _init?: { method?: string; body?: string }) => ({
    ok: true,
    status: 200,
    text: async () => '{"ok":true,"texto":"iPhone conectado"}',
  }));
  const inbound: Inbound = {
    channel: 'telegram',
    account,
    chatId: '7',
    userId: panel ? '' : '7',
    authorised: true,
    receivedAt: clock.toISOString(),
    messageId: panel ? 'telegram:dm:7#main#panel' : '1',
    text: texto,
  };
  expect(tipoTurnoStardive(inbound, 7, panel)).toBe('control');
  const movil = stardiveParaTurno({
    chatKey: 'telegram:' + account + ':7',
    cuenta: 'fake',
    panel,
    ownerId: 7,
    inbound,
    sigueActivo: () => true,
    env: { PA_MOVIL_PUENTE: '1', PA_MOVIL_PUENTE_TOKEN: 'fixture' },
    recibos: () => new RecibosFinalesMovil(join(root, 'stardive-scope-receipts.db'), 'fixture'),
    puente: () => new PuenteMovil('http://127.0.0.1:8790', 'fixture', rpc),
  });
  expect(movil).toBeDefined();
  if (!movil) throw new Error('falta movil_control');
  agente.registerFactoryTool(movil);
  modelo.script(() => {
    const nombres = getCurrentTools(modelo.contexts.at(-1)?.messages ?? []).map((t) => t.name);
    expect(nombres).toEqual(['movil_control']);
    return call('movil_control', { plataforma: 'iphone', action: 'estado' });
  }, say('Conectado'));
  expect(
    await agente.run(canal === 'voz' ? '[Por voz desde /voz] ' + texto : texto, undefined, { toolScope: HERRAMIENTAS_STARDIVE }),
  ).toMatchObject({ text: 'Conectado', error: null });
  agente.unregisterFactoryTool('movil_control');
  modelo.script(say('Siguiente'));
  await agente.run('Siguiente');
  expect(getCurrentTools(modelo.contexts.at(-1)?.messages ?? []).map((t) => t.name)).not.toContain(
    'movil_control',
  );
  expect(fakePc).not.toHaveBeenCalled();
  expect(rpc.mock.calls.map(([endpoint, init]) => [new URL(endpoint).pathname, init?.method]))
    .toEqual([['/rpc', 'POST'], ['/health', 'GET']]);
  expect(JSON.parse(rpc.mock.calls[0]?.[1]?.body ?? '{}')).toEqual({
    plataforma: 'iphone',
    accion: 'estado',
  });
});
