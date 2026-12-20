import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BrowserService } from '../src/browser/service.js';
import type { Inbound } from '../src/channels/types.js';
import { PersonalAgent } from '../src/core/agent.js';
import { filtroAfirmacionProvisional, revisarHecho } from '../src/core/hecho.js';
import { afirmacionTvSinPrueba, tvPendientes } from '../src/core/hecho-tv.js';
import { ToolLoadout } from '../src/core/toolset.js';
import { createDaemonGate } from '../src/daemon/gate.js';
import { createRunTurn, type RunTurnDeps } from '../src/daemon/run-turn.js';
import type { DraftStreamDeps } from '../src/daemon/telegram-stream.js';
import type { Thread } from '../src/daemon/thread-tools.js';
import { PuenteMovil } from '../src/movil/puente.js';
import { createBrowserTool } from '../src/tools/browser.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';
import { createTvTool } from '../src/tools/tv.js';
import { GlasshouseAmbiguousError } from '../src/tv/glasshouse.js';
import {
  conReciboTv,
  destinoReciboTv,
  envioTv,
  huellaAliasTv,
  type ReciboTv,
  TrazaTv,
  tvEstadoComprobado,
} from '../src/tv/recibo-turno.js';
import type { KnownTv } from '../src/tv/registry.js';
import type { TvStatus } from '../src/tv/status.js';
import { currentTvTarget, extractTvTarget, withTvTarget } from '../src/tv/target.js';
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

vi.mock('../src/cli.js', () => ({}));
vi.mock('../src/core/provider.js', () => ({
  createProviderHandle: async () => providerState.handle,
}));
vi.mock('../src/daemon/context-note.js', () => ({ buildContextNote: () => '' }));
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
vi.mock('../src/log.js', () => ({
  log: { info: () => {}, debug: () => {}, warn: () => {}, error: () => {} },
  redact: () => ({}),
  logHost: () => '',
}));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-hecho-tv-'));
  vi.stubEnv('PA_MULTI', '0');
  vi.stubEnv('PA_VERIFICAR_HECHO', '1');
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

const teles: KnownTv[] = [
  { host: 'tv-a.invalid', name: 'salón', clientKey: 'fake-a', secure: '1' },
  { host: 'tv-b.invalid', name: 'cocina', clientKey: 'fake-b', secure: '1' },
];
const tvA = teles[0]?.host ?? 'tv-a.invalid';
const tvB = teles[1]?.host ?? 'tv-b.invalid';
const youtube = 'youtube.leanback.v4';
const nota = 'Nota DELTA local.';
const ofertas = 'En el PC hay dos ofertas.';
const video = 'He puesto el vídeo en la tele.';
const volumenA = 'He bajado el volumen de la tele del salón.';
const volumenB = 'He bajado el volumen de la tele de la cocina.';
const sincera = 'La tele no ha confirmado la orden. No la repito.';
const aviso = 'no está confirmado';
const fallo = 'no se llegó a ejecutar';
const url = 'https://tienda-fixture.invalid/buscar?q=ofertas';
const input =
  'Pon el vídeo en la tele, lee mi nota en el iPhone y busca las ofertas en Amazon en el ordenador.';
const noop = () => {};

type Caso =
  | 'pendiente'
  | 'acuse'
  | 'rechazado'
  | 'dos-teles'
  | 'dos-acciones'
  | 'mismo-efecto'
  | 'confirmado'
  | 'dato-viejo'
  | 'desvio-tele'
  | 'estado'
  | 'sincero';
const afirmacionGuion = (caso: Caso): string => {
  switch (caso) {
    case 'dos-teles':
      return `${volumenA} ${volumenB}`;
    case 'dos-acciones':
      return `${video} ${volumenA}`;
    case 'sincero':
      return sincera;
    case 'confirmado':
    case 'dato-viejo':
    case 'desvio-tele':
    case 'mismo-efecto':
      return volumenA;
    default:
      return video;
  }
};

async function ejecutar(caso: Caso, porVoz = false, porTelegram = false, respuesta?: string) {
  const model = new ScriptedModel();
  const key = threadKey();
  const inbound: Inbound = {
    channel: 'telegram',
    account: 'prueba',
    chatId: CHAT_ID,
    userId: CHAT_ID,
    authorised: true,
    messageId: '79',
    receivedAt: new Date().toISOString(),
    text: input,
  };
  const visitas: string[] = [];
  const permisos: string[] = [];
  const mandos: string[] = [];
  const niveles = new Map([
    [tvA, 20],
    [tvB, 20],
  ]);
  let llamadasVol = 0;
  const tele = new FakeTv();
  const teleActual = () => {
    const host = caso === 'desvio-tele' ? tvB : (currentTvTarget()?.host ?? tvA);
    destinoReciboTv(host);
    return host;
  };
  const tvTool = createTvTool({
    ...tele.deps(),
    routeOrder: async (text) => {
      const found = extractTvTarget(text, teles);
      return {
        text: found.text,
        ...(found.tv?.name ? { label: found.tv.name, receiptTarget: found.tv.host } : {}),
        run: <T>(fn: () => Promise<T>) => (found.tv ? withTvTarget(found.tv, fn) : fn()),
      };
    },
    launchParams: async () => {
      mandos.push(`contenido:${teleActual()}`);
      if (caso !== 'acuse') throw new GlasshouseAmbiguousError('sin acuse en la TV simulada');
    },
    status: async (): Promise<TvStatus> => {
      const host = teleActual();
      return {
        reachable: true,
        power: 'encendida',
        powerState: 'Active',
        appId: youtube,
        showing: 'YouTube',
        input: null,
        volume: niveles.get(host) ?? 20,
        muted: false,
        checkedAt: new Date(Date.now() - (caso === 'dato-viejo' ? 60_000 : 0)).toISOString(),
      };
    },
    ghControl: async (_action, value) => {
      const host = teleActual();
      mandos.push(`volumen:${host}`);
      llamadasVol++;
      if (typeof value === 'number') niveles.set(host, value);
      const primeroNoVerificado =
        (caso === 'dos-teles' || caso === 'mismo-efecto') && llamadasVol === 1;
      if (!primeroNoVerificado)
        throw new GlasshouseAmbiguousError('el fixture aplicó el cambio pero no contestó');
    },
  });
  const enlace = new PuenteMovil('https://stardive.invalid', 'fake', async () => {
    visitas.push('iphone:nota');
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
          visitas.push('pc:buscar');
          return { url: target, title: 'Tienda ficticia', visible: true, status: 200 };
        },
        currentUrl: () => url,
        isVisible: () => true,
        snapshot: async () => {
          visitas.push('pc:leer');
          return ofertas;
        },
      } as unknown as BrowserService,
      () => key,
    ),
  ] as unknown as AgentTool[];
  const disposicion = new ToolLoadout(herramientas).loadFor(input);
  const gate = createDaemonGate({
    threadKey: key,
    dbPath: join(dir, 'gate.db'),
    ownerChat: true,
    ask: async (_, nombre) => {
      permisos.push(nombre);
      return { approved: !(caso === 'rechazado' && nombre === 'tv'), scope: 'once' };
    },
  });
  const agent = await PersonalAgent.create(E2E_CONFIG, herramientas, gate, 'asistenta', {
    sessionId: key,
    desktop: true,
    deferTools: true,
  });
  const pasos: Parameters<ScriptedModel['script']> = [];
  if (!disposicion.includes('tv')) pasos.push(call('cargar_herramienta', { nombre: 'tv' }));
  if (!disposicion.includes('movil_control'))
    pasos.push(call('cargar_herramienta', { nombre: 'movil_control' }));
  if (!disposicion.includes('browser'))
    pasos.push(call('cargar_herramienta', { nombre: 'browser' }));
  const vol = (sitio: string) =>
    call('tv', { action: 'command', text: `baja el volumen a la mitad en el ${sitio}` });
  if (
    caso === 'dos-teles' ||
    caso === 'confirmado' ||
    caso === 'dato-viejo' ||
    caso === 'desvio-tele' ||
    caso === 'mismo-efecto'
  ) {
    pasos.push(vol('salón'));
  } else {
    pasos.push(call('tv', { action: 'search', appId: youtube, text: 'Jazz', look: false }));
  }
  if (caso === 'dos-teles')
    pasos.push(call('tv', { action: 'command', text: 'baja el volumen a la mitad en la cocina' }));
  if (caso === 'dos-acciones' || caso === 'mismo-efecto') pasos.push(vol('salón'));
  if (caso === 'estado') pasos.push(call('tv', { action: 'status' }));
  pasos.push(call('movil_control', { plataforma: 'iphone', action: 'leer' }));
  pasos.push(
    call('browser', { action: 'open', url, visible: true }),
    call('browser', { action: 'snapshot' }),
  );
  pasos.push(say([respuesta ?? afirmacionGuion(caso), nota, ofertas].join(' ')));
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
    statusOn: new Map([[CHAT_ID, false]]),
    latency: { record: noop },
    telegram: {
      account: 'fake',
      action: async () => {},
      send: async () => null,
      deleteMessage: async () => undefined,
      streamDraft: async (_id: number, _hilo: unknown, text: string) => {
        deltas.push(text);
        return 'draft-tv-fixture';
      },
    },
    answer: async (_thread: Thread, _in: Inbound, text: string, id?: string | null) => {
      expect(id).toBe('draft-tv-fixture');
      outputs.push(text);
    },
    say: async () => null,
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
  const espia = vi.spyOn(agent, 'run');
  const outputs: string[] = [];
  const deltas: string[] = [];
  const voz: string[] = [];
  const ejecutarPanel = async (habla?: (s: string) => void) =>
    runTurn(hilo, inbound, input, {
      out: {
        answer: (s) => outputs.push(s),
        note: noop,
        delta: (s) => {
          deltas.push(s);
          habla?.(s);
        },
      },
    });
  if (porVoz)
    await turnoVoz(
      Buffer.from('audio fixture'),
      'audio/wav',
      {
        transcribe: async () => input,
        chat: async (_texto, { onDelta }) => {
          await ejecutarPanel(onDelta);
          return { text: outputs[0] };
        },
        speak: async (frase) => {
          voz.push(frase);
          return null;
        },
      },
      noop,
      { inicio: Date.now(), recibirMs: 0 },
    );
  else if (porTelegram) await runTurn(hilo, inbound, input, {});
  else await ejecutarPanel();
  const r = await espia.mock.results[0]?.value;
  if (!r) throw new Error('faltó el turno');
  expect(r.error).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  return {
    r,
    visitas,
    permisos,
    mandos,
    texto: outputs.join(' '),
    parcial: deltas.join(''),
    voz: voz.join(' '),
  };
}

it.each([
  ['pendiente', ['pendiente']],
  ['acuse', ['pendiente']],
  ['estado', ['pendiente']],
  ['rechazado', ['no-realizado']],
  ['dato-viejo', ['pendiente']],
  ['desvio-tele', ['pendiente']],
  ['mismo-efecto', ['pendiente', 'confirmado']],
] as const)(
  'no vende un resultado que no conste en el recibo de ese intento (%s)',
  async (caso, estados) => {
    const r = await ejecutar(caso);
    expect(r.visitas).toEqual(['iphone:nota', 'pc:buscar', 'pc:leer']);
    expect(r.r.tvRecibos?.map((t: ReciboTv) => t.estado)).toEqual(estados);
    const claim =
      caso === 'dato-viejo' || caso === 'desvio-tele' || caso === 'mismo-efecto' ? volumenA : video;
    expect(r.texto).not.toContain(claim);
    expect(r.parcial).not.toContain(claim);
    expect(r.texto).toContain(caso === 'rechazado' ? fallo : aviso);
    expect(r.texto).toContain(nota);
    expect(r.parcial).toContain(ofertas);
    expect(r.mandos).toHaveLength(caso === 'rechazado' ? 0 : caso === 'mismo-efecto' ? 2 : 1);
    expect(r.permisos).toContain('tv');
    const recibos = r.r.tvRecibos ?? [];
    expect(JSON.stringify(recibos)).not.toMatch(/\.invalid|salón|cocina|youtube|Jazz|fake/);
    if (caso === 'desvio-tele') expect(recibos[0]?.alias).toBeUndefined();
    if (caso === 'mismo-efecto') {
      expect(recibos[0]?.id).not.toBe(recibos[1]?.id);
      expect(recibos[0]?.tele).toBe(recibos[1]?.tele);
    }
  },
);

it.each(['dos-teles', 'dos-acciones', 'confirmado'] as const)(
  'conserva una comprobación válida sin certificar otra (%s)',
  async (caso) => {
    const r = await ejecutar(caso, caso === 'dos-teles');
    expect(r.visitas).toEqual(['iphone:nota', 'pc:buscar', 'pc:leer']);
    const recibos = r.r.tvRecibos ?? [];
    expect(recibos.map((t: ReciboTv) => t.estado)).toEqual(
      caso === 'confirmado' ? ['confirmado'] : ['pendiente', 'confirmado'],
    );
    expect(recibos.at(-1)?.tele).toMatch(/^[a-f0-9]{24}$/);
    const confirmado = caso === 'dos-teles' ? volumenB : volumenA;
    expect(r.texto).toContain(confirmado);
    expect(r.parcial).toContain(confirmado);
    expect(r.parcial).toContain(ofertas);
    if (caso !== 'confirmado') {
      expect(r.texto).toContain(aviso);
      expect(r.texto).not.toContain(caso === 'dos-teles' ? volumenA : video);
      expect(recibos[0]?.id).not.toBe(recibos[1]?.id);
      if (caso === 'dos-teles') {
        expect(recibos[0]?.tele).not.toBe(recibos[1]?.tele);
        expect(r.voz).toContain(volumenB);
        expect(r.voz).not.toContain(volumenA);
        expect(r.voz).toContain(aviso);
      } else expect(recibos[0]?.tele).toBe(recibos[1]?.tele);
    } else expect(r.texto).not.toContain(aviso);
  },
);

it('tampoco añade ruido cuando el modelo ya explica la incertidumbre', async () => {
  const r = await ejecutar('sincero', true);
  expect(r.r.tvRecibos?.[0]?.estado).toBe('pendiente');
  expect(r.visitas).toEqual(['iphone:nota', 'pc:buscar', 'pc:leer']);
  expect(r.texto).toContain(sincera);
  expect(r.voz).toContain(sincera);
  expect(r.texto).not.toContain(aviso);
});

it('el recibo pasado y los resultados tardíos no verifican otra llamada ni otra sesión', async () => {
  const traza1 = new TrazaTv();
  const traza2 = new TrazaTv();
  const id = 'id-reutilizado';
  const args = { action: 'volumeHalf' };
  traza1.iniciar(id, args);
  traza1.ejecutar(() =>
    conReciboTv(id, () => {
      destinoReciboTv(tvA);
      envioTv('volumen');
      tvEstadoComprobado('volumen');
    }),
  );
  const ok = traza1.cerrar(id);
  expect(ok?.estado).toBe('confirmado');
  traza2.iniciar(id, args);
  let terminar = () => {};
  const espera = new Promise<void>((r) => {
    terminar = r;
  });
  const tardio = traza2.ejecutar(() =>
    conReciboTv(id, async () => {
      destinoReciboTv(tvA);
      envioTv('volumen');
      await espera;
      tvEstadoComprobado('volumen');
    }),
  );
  const ahora = traza2.cerrar(id);
  expect(ahora?.estado).toBe('pendiente');
  expect(ahora?.tele).not.toBe(ok?.tele);
  expect(ahora?.id).not.toBe(ok?.id);
  traza2.iniciar(id, args);
  terminar();
  await tardio;
  const distinto = traza2.cerrar(id);
  expect(distinto?.estado).toBe('no-realizado');
  expect(distinto?.id).not.toBe(ahora?.id);
  const r = revisarHecho(
    { text: volumenA, error: null, steps: [], tvRecibos: ahora ? [ahora] : [] },
    {},
  );
  expect(r?.text).toContain(aviso);
  expect(r?.text).not.toContain(volumenA);
});

it('no revela la afirmación aunque el delta de voz se corte en cualquier punto', () => {
  const prueba: ReciboTv = {
    id: 'fixture',
    tele: 'fixture',
    efecto: 'contenido',
    estado: 'pendiente',
  };
  const texto = [video, nota, ofertas].join(' ');
  for (let i = 0; i < texto.length; i++) {
    const revisor = filtroAfirmacionProvisional((f) =>
      afirmacionTvSinPrueba(f, tvPendientes([prueba]), [prueba]),
    );
    expect(revisor.delta('Buscando primero')).toBe('Buscando primero');
    revisor.actualizar(true);
    const partes = revisor.delta(texto.slice(0, i)) + revisor.delta(texto.slice(i));
    expect(partes).not.toContain(video);
    expect(partes).toContain(nota);
    expect(partes).toContain(ofertas);
  }
});

it.each([
  'He abierto en el PC la ficha de la tele.',
  'He puesto el vídeo en el iPhone.',
  'La orden enviada a la tele sigue pendiente.',
  'No he puesto el vídeo en la tele.',
  'Ejemplo: «He puesto el vídeo en la tele» no acredita nada.',
])('la espera de TV no oculta texto sincero o de otro dispositivo: %s', (text) => {
  expect(
    afirmacionTvSinPrueba(text, [
      { efecto: 'contenido', estado: 'pendiente' },
      { efecto: 'app', estado: 'pendiente' },
    ]),
  ).toBe(false);
});
it.each([
  '**He puesto el vídeo en la tele.**',
  '- He puesto el vídeo en la tele.',
  'Ya está puesto el vídeo en la tele.',
  'La tele está reproduciendo el vídeo.',
])('conserva el control ante una variante de redacción: %s', (text) => {
  expect(afirmacionTvSinPrueba(text, [{ efecto: 'contenido', estado: 'pendiente' }])).toBe(true);
});

it('el borrador avanza con iPhone y PC sin publicar la falsa reproducción TV', async () => {
  const r = await ejecutar('pendiente', false, true);
  expect(r.parcial).not.toContain(video);
  expect(r.parcial).toContain(nota);
  expect(r.parcial).toContain(ofertas);
  expect(r.texto).toContain(aviso);
  expect(r.visitas).toEqual(['iphone:nota', 'pc:buscar', 'pc:leer']);
});

const reproduccion = 'El partido ya se está reproduciendo en la tele.';

it.each(['panel', 'telegram', 'voz'] as const)(
  'no anuncia por %s que se reproduce el partido si la tele rechazó la orden',
  async (canal) => {
    const r = await ejecutar('rechazado', canal === 'voz', canal === 'telegram', reproduccion);
    expect(r.r.tvRecibos?.map((t: { estado: string }) => t.estado)).toEqual(['no-realizado']);
    expect(r.mandos).toEqual([]);
    expect(r.visitas).toEqual(['iphone:nota', 'pc:buscar', 'pc:leer']);
    expect(r.texto).not.toContain(reproduccion);
    expect(r.texto).toContain(fallo);
    expect(r.parcial).not.toContain(reproduccion);
    expect(r.texto).toContain(nota);
    expect(r.texto).toContain(ofertas);
    if (canal === 'voz') {
      expect(r.voz).not.toContain(reproduccion);
      expect(r.voz).toContain(ofertas);
    }
  },
);

it('no oculta un vídeo en otro dispositivo ni una reproducción acreditada en otra tele', () => {
  const fallida: ReciboTv = {
    id: 'a',
    tele: 'tv-a',
    alias: huellaAliasTv('cocina'),
    efecto: 'contenido',
    estado: 'no-realizado',
  };
  const correcta: ReciboTv = {
    id: 'b',
    tele: 'tv-b',
    alias: huellaAliasTv('salón'),
    efecto: 'contenido',
    estado: 'confirmado',
  };
  const recibos = [fallida, correcta];
  const pendientes = tvPendientes(recibos);
  for (const frase of [
    'El partido ya se está reproduciendo en el PC.',
    'El vídeo ya se está reproduciendo en el iPhone.',
    'El vídeo ya se está reproduciendo en el PC, no en la tele.',
    'El vídeo ya se está reproduciendo en la tele del salón.',
    'El vídeo ya se está reproduciendo en la tele del salón y en mi iPhone.',
    '¿El vídeo ya se está reproduciendo en la tele?',
  ])
    expect(afirmacionTvSinPrueba(frase, pendientes, recibos)).toBe(false);
  expect(
    afirmacionTvSinPrueba(
      'El partido ya se está reproduciendo en la tele de la cocina.',
      pendientes,
      recibos,
    ),
  ).toBe(true);
});
