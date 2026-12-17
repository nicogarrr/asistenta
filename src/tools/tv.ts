import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import type { Static } from 'typebox';
import { lazySchema, Type } from '../core/lazy-schema.js';
import { log } from '../log.js';
import { APP_NAMES, needsAppLookup, type ResolvedApp, resolveAppId } from '../tv/apps.js';
import { inspectTv } from '../tv/inspection.js';
import { describeTvIntent, parseTvCommand, type TvIntent, tvOrderHasTime } from '../tv/natural.js';
import type { TvPowerOutcome } from '../tv/power.js';
import {
  aliasReciboTv,
  conReciboTv,
  efectoTv,
  envioTv,
  prepararEfectoTv,
  tvEstadoComprobado,
} from '../tv/recibo-turno.js';
import { resolveScene, runScene, summarizeScene, TV_SCENES } from '../tv/scenes.js';
import { appSearchRecipe, type TvSearchRecipe } from '../tv/search-recipes.js';
import { formatTvSearchResults } from '../tv/search-results.js';
import type { TvSetupResult } from '../tv/setup.js';
import { describeTvStatus, type TvStatus } from '../tv/status.js';
import { checkTvStop, tvStop } from '../tv/stop.js';

/** Pantallas de inicio de webOS: «apagar todo» no las cierra (no son una app abierta). */
const HOME_APPS = new Set(['com.webos.app.home', 'com.webos.app.launcher']);

/**
 * Herramienta de la tele LG (SSAP).
 *
 * El agente ya controlaba el PC con una captura real; la tele estaba en un
 * limbo: podia lanzar apps y poner toasts, pero no VER nada, asi que cualquier
 * afirmacion sobre lo que hay en pantalla habia que comprobarla a ciegas.
 *
 * `screenshot` devuelve el frame al modelo con la MISMA forma que el computer
 * tool (ImageContent base64), de modo que puede leerlo con su propia vision sin
 * un pathway nuevo.
 */

/** Un frame de la tele casi vacio ronda los 9 kB; uno con contenido, 120-160 kB. */
export const SUSPECT_BLANK_BYTES = 24_000;

/** «a la mitad» sin Glasshouse va por teclas: tope para no tener la cola ocupada medio minuto. */
export const MAX_HALF_KEY_PRESSES = 25;

export interface TvMemoryState {
  /** appId en primer plano en el momento de mirar. */
  appId: string;
  category: string[];
  /** ISO. */
  at: string;
  framePath: string;
  bytes: number;
}

/**
 * Ruta de una orden en palabras cuando hay varias teles (src/tv/target.ts):
 * el texto sin la frase de lugar, quién la ejecuta (dentro del contexto de esa
 * tele) y, si no está claro a cuál, la pregunta en vez de tocar ninguna.
 */
export interface TvOrderRoute {
  text: string;
  ask?: string;
  /** Nombre de la tele nombrada, para la respuesta («Hecho (dormitorio)»). */
  label?: string;
  /** Destino resuelto por el registro; no sale al canal ni lo escribe el modelo. */
  receiptTarget?: string;
  run: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Tele de otra marca (Roku...): ejecuta la orden entendida con su driver y da la frase. */
  intentRunner?: (intent: TvIntent) => Promise<string>;
  /** Tele de otra marca: sus apps instaladas de verdad (Roku /query/apps, Samsung). */
  apps?: () => Promise<Array<{ id: string; title: string }>>;
  /** Estado de otro driver, por su vía de solo lectura (sin canal de mando). */
  status?: () => Promise<string>;
}

export interface TvToolDeps {
  /** Varias teles: a cuál va una orden en palabras. Sin esto, siempre la activa. */
  routeOrder?: (text: string, options?: { readOnly?: boolean }) => Promise<TvOrderRoute>;
  /**
   * Primera conexión (descubrir + emparejar + guardar). Si no se pasa, se usa
   * el flujo real (src/tv/setup.ts). Inyectable en tests.
   */
  setupTv?: () => Promise<TvSetupResult>;
  /** Frame actual de la tele. Lanza si no esta emparejada o apagada. */
  /** ext opcional: los mocks pueden omitirla (cae a jpg); el adapter real la deriva de la firma. */
  shot: () => Promise<{ image: Buffer; mimeType: string; ext?: string }>;
  foreground: () => Promise<{ appId: string; category: string[] }>;
  /**
   * Apps instaladas. La lista va guardada por tele (src/tv/app-cache.ts):
   * `fresh` la vuelve a pedir a la tele.
   */
  apps: (opts?: {
    fresh?: boolean;
    readOnly?: boolean;
  }) => Promise<Array<{ id: string; title: string }>>;
  /** Tira la lista de apps guardada (un lanzamiento falló: puede estar vieja). */
  forgetApps?: () => Promise<void>;
  /**
   * Estado en vivo sin captura (src/tv/status.ts): energia, app/entrada y
   * volumen. Ausente = instalacion antigua: action=status lo dice.
   */
  status?: () => Promise<TvStatus>;
  /** Glasshouse GET /api/stats, optional for older installations. */
  stats?: () => Promise<unknown>;
  launch: (id: string) => Promise<void>;
  // Deeplink con contenido (Netflix «m=https://www.netflix.com/watch/ID»,
  // YouTube «v=VIDEO_ID»): va por SSAP system.launcher/launch directo.
  launchDeep?: (id: string, contentId: string) => Promise<void>;
  // Arranque con parámetros (system.launcher/launch {id, params}): las
  // recetas de búsqueda por app (src/tv/search-recipes.ts), p. ej. YouTube.
  launchParams?: (id: string, params: Record<string, string>) => Promise<void>;
  // Búsqueda universal de webOS (apps y contenido registrado). Solo lectura.
  search?: (key: string) => Promise<unknown>;
  // Guía pública de Movistar Plus+: qué echan y en qué canal (sin login).
  guide?: (query: string) => Promise<
    Array<{
      channelName: string;
      title: string;
      desc: string;
      start: Date;
      stop: Date;
      live: boolean;
    }>
  >;
  /**
   * Ráfaga de teclas por UNA conexión (src/tv/lgtv.ts tvKeys). Sin ella, la
   * tool encadena `key` una a una (mismo resultado, mucho más lento).
   */
  keys?: (names: string[]) => Promise<void>;
  /**
   * Escribe el texto entero en el campo enfocado de la tele (SSAP IME).
   * Ausente = instalación antigua: action=type lo dice y sugiere las teclas.
   */
  typeText?: (text: string) => Promise<void>;
  /**
   * Aviso si el mensaje que originó este turno es viejo (src/tv/stale-order.ts):
   * entonces nada que mueva la tele se ejecuta. Ausente = siempre en vivo.
   */
  staleOrder?: () => string | null;
  key: (name: string) => Promise<void>;
  toast: (message: string) => Promise<void>;
  /**
   * Encender/apagar. Puede devolver como llego la orden (src/tv/power.ts): con
   * Wake-on-LAN la tool dice si la tele ya responde; sin resultado, el texto de
   * siempre (orden enviada, sin confirmar).
   */
  // biome-ignore lint/suspicious/noConfusingVoidType: los adapters y mocks existentes devuelven Promise<void>
  power: (on: boolean) => Promise<void | TvPowerOutcome>;
  /**
   * Control via Glasshouse (API HTTP :8080 de la tele rooteada): volumen
   * absoluto, inputs, url, picture, adblock y privacidad - lo que SSAP no
   * alcanza. Ausente = Glasshouse no configurado: esas acciones fallan con
   * mensaje claro, el resto sigue por SSAP.
   */
  ghControl?: (action: string, value?: string | number | boolean) => Promise<void>;
  /** Guarda el frame en disco y devuelve la ruta (queda como ultimo estado). */
  saveFrame: (bytes: Buffer, ext?: string) => string;
  getState: () => TvMemoryState | null;
  setState: (state: TvMemoryState) => void;
}

const Params = lazySchema(() =>
  Type.Object({
    action: Type.Union([
      Type.Literal('screenshot'),
      Type.Literal('state'),
      Type.Literal('status'),
      Type.Literal('apps'),
      Type.Literal('inspect'),
      Type.Literal('launch'),
      Type.Literal('search'),
      Type.Literal('guide'),
      Type.Literal('key'),
      Type.Literal('type'),
      Type.Literal('toast'),
      Type.Literal('power'),
      Type.Literal('volume'),
      Type.Literal('mute'),
      Type.Literal('input'),
      Type.Literal('url'),
      Type.Literal('closeApp'),
      Type.Literal('screen'),
      Type.Literal('media'),
      Type.Literal('adblock'),
      Type.Literal('adTracking'),
      Type.Literal('volumeStep'),
      Type.Literal('volumeHalf'),
      Type.Literal('channel'),
      Type.Literal('command'),
      Type.Literal('scene'),
      Type.Literal('picture'),
    ]),
    appId: Type.Optional(Type.String({ description: 'launch/search: id o nombre.' })),
    contentId: Type.Optional(
      Type.String({
        description: 'launch: Netflix "m=https://www.netflix.com/watch/ID", YouTube "v=VIDEO_ID".',
      }),
    ),
    name: Type.Optional(
      Type.String({
        description: 'key: HOME|BACK|ENTER|LEFT|RIGHT|UP|DOWN|VOLUP|VOLDOWN.',
      }),
    ),
    names: Type.Optional(
      Type.Array(Type.String(), { description: 'key ráfaga (máx 40; ignora name).' }),
    ),
    look: Type.Optional(
      Type.Boolean({ description: 'Captura tras acción (default true ráfaga/type).' }),
    ),
    message: Type.Optional(Type.String({ description: 'toast.' })),
    on: Type.Optional(Type.Boolean({ description: 'power/screen/mute/adTracking.' })),
    level: Type.Optional(Type.Number({ description: 'volume/scene 0-100.' })),
    input: Type.Optional(Type.String({ description: 'hdmi1-4|tv.' })),
    url: Type.Optional(Type.String({ description: 'http(s).' })),
    command: Type.Optional(
      Type.String({ description: 'media: play|pause|playPause|stop|rewind|fastForward.' }),
    ),
    steps: Type.Optional(Type.Number({ description: 'volumeStep -15..15 (!=0).' })),
    channel: Type.Optional(Type.String({ description: 'up|down|1-9999.' })),
    scene: Type.Optional(Type.String({ description: 'cine|noche|apagar-todo.' })),
    text: Type.Optional(
      Type.String({ description: 'command (ES), type (<=200), guide, apps (tele).' }),
    ),
    pictureMode: Type.Optional(
      Type.String({ description: 'picture: standard|eco|cinema|vivid|sports|game|filmMaker.' }),
    ),
    mode: Type.Optional(Type.String({ description: 'adblock: off|ads|full.' })),
  }),
);

const KEYS = [
  'HOME',
  'BACK',
  'EXIT',
  'ENTER',
  'LEFT',
  'RIGHT',
  'UP',
  'DOWN',
  'VOLUP',
  'VOLDOWN',
  'MUTE',
  'RED',
  'GREEN',
  'YELLOW',
  'BLUE',
] as const;

/** Alias publicos -> nombre SSAP real (la whitelist de lgtv.ts manda). */
const KEY_ALIASES: Record<string, string> = {
  VOLUP: 'VOLUMEUP',
  VOLDOWN: 'VOLUMEDOWN',
};

/**
 * Cola de mutaciones TV compartida por TODOS los agentes del proceso: las
 * acciones que cambian el estado de la tele van de una en una (dos agentes
 * no se pisan). Las lecturas no pasan por aqui: mirar la tele no bloquea el PC.
 */
let tvMutationQueue: Promise<void> = Promise.resolve();

let lastTvOrderAt: number | null = null;

/** Hora (ms) de la última orden a la tele que salió bien, por cualquier vía (modelo, /tv, atajo). */
export function tvLastOrderAt(): number | null {
  return lastTvOrderAt;
}

function enqueueTvMutation<T>(
  fn: () => Promise<T>,
  mode: 'orden' | 'lectura' = 'orden',
): Promise<T> {
  const timed = async (): Promise<T> => {
    checkTvStop();
    const out = await fn();
    if (mode === 'orden') lastTvOrderAt = Date.now();
    return out;
  };
  const run = tvMutationQueue.then(timed, timed);
  tvMutationQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

const TV_INPUTS = ['hdmi1', 'hdmi2', 'hdmi3', 'hdmi4', 'tv'] as const;
const MEDIA_COMMANDS = ['play', 'pause', 'playPause', 'stop', 'rewind', 'fastForward'] as const;
const ADBLOCK_MODES = ['off', 'ads', 'full'] as const;

/** Acciones que SOLO existen via Glasshouse: sin cliente configurado, error claro. */
function needGh(
  deps: TvToolDeps,
): (action: string, value?: string | number | boolean) => Promise<void> {
  if (!deps.ghControl) {
    throw new Error(
      'Esta accion va por Glasshouse (la app de la tele rooteada, :8080) y no esta configurado. ' +
        'Las acciones SSAP (screenshot, apps, launch, key, toast, power) siguen disponibles.',
    );
  }
  return deps.ghControl;
}

export function createTvTool(deps: TvToolDeps): AgentTool<ReturnType<typeof Params>> {
  return {
    name: 'tv',
    label: 'Televisor LG',
    description: [
      'Controla la TV LG (SSAP).',
      'Lectura: screenshot (960x540; captura en vivo sin guardarla; úsalo antes de actuar), status (vivo: energía, app/HDMI, volumen), state (última captura guardada tras una acción, sin despertar), inspect (métricas puntuales; no disponible != 0), apps (ids).',
      'Home propio (tld.my.customhome): abre apps con launch (no navegues a ciegas). Ids: Netflix=netflix, Movistar+=com.telefonica.app.nux, Nuvio=space.nuvio.webos, YouTube=org.webosbrew.youtube.adfree, IBO=iboplayer.lg, Moonlight=com.limelight.webos, Asistenta=com.tvweb.dashboard.',
      'Control: launch (appId/contentId), key (name o ráfaga names), type (texto), toast, power (sin confirmar estado físico; encender sin WoL no despierta). Ráfagas/type traen captura (look=true): verifica foco.',
      'Para buscar contenido (Netflix/Movistar+/YouTube): 1) action=search (con appId); 2) launch con contentId (YouTube v=VIDEO_ID); 3) screenshot, ráfaga, type, ENTER. Apps con teclado propio (YouTube) pueden rechazar type: si no entra, no reintentes type, cambia de vía. Si falla una vía, prueba la siguiente SIN PREGUNTAR: nunca devuelvas la tarea.',
      'guide (text) consulta Movistar+ (luego launch + busca canal con type). command (orden ES; el emparejamiento requiere pedir conexión explícitamente). scene: cine/noche/apagar-todo. volumeHalf, volumeStep, channel.',
      'Glasshouse: volume, mute, input, url, closeApp, screen, media, adblock, adTracking, picture.',
      'DRM (Netflix/Prime/Disney+/DAZN/Max) puede dar negro; frame negro/pequeño no prueba DRM ni apagado: di solo lo visible.',
    ].join(' '),
    parameters: Params(),
    // Sequential: two captures in one batch can straddle a repaint and report a
    // screen state that no longer exists, same reason as the ocr tool.
    executionMode: 'sequential',
    execute: async (id, args, signal) =>
      conReciboTv(id, () =>
        tvStop.run(signal, async () => {
          checkTvStop();
          const stale = TV_READ_ONLY.has(args.action) ? null : (deps.staleOrder?.() ?? null);
          if (stale) {
            log.info('tv: orden de un mensaje viejo, no se ejecuta', { action: args.action });
            return { content: [{ type: 'text', text: stale }], details: { skipped: 'stale' } };
          }
          try {
            return await runTvAction(deps, args);
          } catch (err) {
            // No convertir una consulta ni una orden en otra acción (emparejar).
            // Solo el comando explícito de conexión puede iniciar el setup.
            checkTvStop();
            throw explainTvError(err);
          }
        }),
      ),
  };
}

type TvArgs = Static<ReturnType<typeof Params>>;

/** Acciones que solo miran la tele: un mensaje viejo puede seguir pidiéndolas. */
const TV_READ_ONLY: ReadonlySet<string> = new Set([
  'screenshot',
  'state',
  'status',
  'apps',
  'inspect',
]);

/**
 * Los errores de transporte llegan tecnicos ("No se pudo conectar... (no
 * abre)", "La TV rechazo ...: 401"). Aqui se les antepone QUE significa para
 * el usuario y que hacer, en castellano, sin perder el detalle original (que
 * sigue en el mensaje) ni la clase del error (se reescribe el message).
 */
/** Órdenes de «poner algo» que encienden antes una tele apagada del todo. */
const WAKES_FOR = new Set<TvIntent['action']>(['launch', 'search']);

/** No se llegó a conectar (no salió nada): es seguro encender y repetir. */
function isUnreachableError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'TvUnreachableError' || /No se pudo conectar con la TV/.test(err.message))
  );
}

export function explainTvError(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  const msg = err.message;
  let hint: string | null = null;
  if (err.name === 'TvUnreachableError' || /No se pudo conectar con la TV/.test(msg)) {
    hint = 'No llego a la tele: parece apagada del todo o fuera de la red.';
  } else if (
    err.name === 'GlasshouseAmbiguousError' ||
    err.constructor?.name === 'GlasshouseAmbiguousError'
  ) {
    hint =
      'La orden salio pero la tele no contesto: puede que se haya aplicado. No la repito para no duplicarla; mira la tele o usa action=status.';
  } else if (/La TV rechazo el registro|401|insufficient permissions/i.test(msg)) {
    hint =
      'La tele ya no reconoce a Asistenta (emparejamiento revocado). Hay que volver a emparejar: pa tv setup <ip>.';
  } else if (/not permitted|rechazo .*: .*denied/i.test(msg)) {
    hint = 'La tele ha rechazado la orden (no lo permite en este momento o sin ese permiso).';
  } else if (/no respondio|timeout/i.test(msg)) {
    hint =
      'La tele tarda demasiado en contestar (ocupada o arrancando). Prueba otra vez en unos segundos.';
  }
  if (hint && !msg.startsWith(hint)) {
    err.message = `${hint} Detalle: ${msg}`;
  }
  return err;
}

/**
 * Primera conexión desde la tool: usa el flujo inyectado (tests) o el real
 * (descubrir + emparejar + guardar). Nunca lanza: null si no se pudo ni mirar.
 */
async function performTvSetup(deps: TvToolDeps): Promise<TvSetupResult | null> {
  try {
    if (deps.setupTv) return await deps.setupTv();
    const { runTvConnectionSetup } = await import('../tv/setup.js');
    return await runTvConnectionSetup();
  } catch (err) {
    log.warn('tv: no he podido buscar/emparejar la tele', { err: String(err) });
    return null;
  }
}

interface TvFrame {
  state: Omit<TvMemoryState, 'framePath'> & { framePath?: string };
  blank: boolean;
  lines: string[];
  imageBlock: { type: 'image'; mimeType: string; data: string };
}

// Dispara la captura; la memoria solo se actualiza tras una acción de control. La app se lee
// DESPUÉS del disparo (ventana menor), pero ni así es pareja atómica con el
// frame: otra acción puede cambiarla entre ambas.
async function captureFrame(deps: TvToolDeps, persist = true): Promise<TvFrame> {
  const { image, mimeType, ext = 'jpg' } = await deps.shot();
  const fg = await deps.foreground().catch(() => null);
  const path = persist ? deps.saveFrame(image, ext) : undefined;
  const state = {
    appId: fg?.appId ?? 'desconocida',
    category: fg?.category ?? [],
    at: new Date().toISOString(),
    bytes: image.length,
  };
  if (path !== undefined) deps.setState({ ...state, framePath: path });
  const blank = image.length < SUSPECT_BLANK_BYTES;
  const lines = [
    `Tele 960x540 (${image.length} bytes).`,
    fg
      ? `App en primer plano al terminar la captura: ${fg.appId}${fg.category.length ? ` (${fg.category.join(', ')})` : ''} (lectura no atomica con el frame).`
      : 'No he podido leer la app en primer plano.',
    ...(path !== undefined ? [`Guardado en ${path}.`] : []),
  ];
  if (blank) {
    lines.push(
      'AVISO: el frame comprimido es mucho mas pequeno de lo habitual. Puede ser una ' +
        'pantalla oscura, una app con poco contenido o video protegido (DRM): el tamano ' +
        'NO lo prueba. No deduzcas el estado de la tele ni lo que se ve de este dato.',
    );
  }
  return {
    state: path !== undefined ? { ...state, framePath: path } : state,
    blank,
    lines,
    imageBlock: { type: 'image', mimeType, data: image.toString('base64') },
  };
}

// Versión corta para adjuntar la captura tras una ráfaga o un type: la tele
// se ve sin gastar otro turno y el modelo verifica dónde quedó el foco.
function frameSummary(frame: TvFrame): string {
  const base = `Captura tras la acción: app ${frame.state.appId} (${frame.state.bytes} bytes).`;
  return frame.blank
    ? `${base} AVISO: frame muy pequeño (pantalla oscura o DRM); no deduzcas lo que se ve de este dato.`
    : base;
}

/** Nombre o id → id real; la lista guardada se vuelve a pedir si el nombre no está en ella. */
async function resolveTvApp(deps: TvToolDeps, asked: string): Promise<ResolvedApp> {
  if (!needsAppLookup(asked)) return resolveAppId(asked, null);
  // "Netflix", "youtube" o "RTVE Play" -> id real. La lista va guardada por
  // tele: solo se vuelve a pedir si el nombre no aparece (app recién instalada).
  const installed = await deps.apps().catch(() => null);
  const first = resolveAppId(asked, installed);
  if (first.how !== 'raw' || !installed) return first;
  const fresh = await deps.apps({ fresh: true }).catch(() => null);
  return fresh ? resolveAppId(asked, fresh) : first;
}

/**
 * Búsqueda directa dentro de una app (receta de src/tv/search-recipes.ts):
 * una sola orden a la tele y la captura de después para comprobarlo.
 * null si esta instalación no sabe hacerlo (sigue la búsqueda universal).
 */
async function searchInApp(
  deps: TvToolDeps,
  recipe: Exclude<TvSearchRecipe, { kind: 'keyboard' }>,
  query: string,
  look: boolean,
): Promise<AgentToolResult<Record<string, unknown>> | null> {
  const launchParams = deps.launchParams;
  const launchDeep = deps.launchDeep;
  if (recipe.kind === 'params' && !launchParams) return null;
  if (recipe.kind === 'contentId' && !launchDeep) return null;
  const frames: TvFrame[] = [];
  await enqueueTvMutation(async () => {
    envioTv('contenido');
    if (recipe.kind === 'params') await launchParams?.(recipe.appId, recipe.params);
    else await launchDeep?.(recipe.appId, recipe.contentId);
    if (look) {
      const shot = await captureFrame(deps).catch(() => null);
      if (shot) frames.push(shot);
    }
  });
  const frame = frames[0];
  const content: Array<
    { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string }
  > = [
    {
      type: 'text' as const,
      text:
        recipe.kind === 'params' && recipe.video
          ? `He puesto en ${recipe.app} el vídeo del enlace (v=${recipe.video}) directamente. ` +
            'Comprueba en la captura que se está viendo ese vídeo; si no, sigue con la vía siguiente SIN PREGUNTAR.'
          : recipe.kind === 'contentId' && recipe.title
            ? `He abierto en ${recipe.app} el título del enlace (${recipe.title}) directamente. ` +
              'Comprueba en la captura que sale ese título; si no, sigue con la vía siguiente SIN PREGUNTAR.'
            : `He abierto ${recipe.app} buscando «${query}» directamente, sin teclado. ` +
              'Comprueba en la captura que salen resultados; si no, sigue con la vía siguiente SIN PREGUNTAR.',
    },
  ];
  if (frame) content.push({ type: 'text' as const, text: frameSummary(frame) }, frame.imageBlock);
  return {
    content,
    details: {
      query,
      appId: recipe.appId,
      recipe: recipe.kind,
      ...(recipe.kind === 'params' && recipe.video ? { video: recipe.video } : {}),
      ...(recipe.kind === 'contentId' && recipe.title ? { title: recipe.title } : {}),
      verified: false,
      ...(frame ? { ...frame.state, blank: frame.blank } : {}),
    },
  };
}

async function runTvAction(
  deps: TvToolDeps,
  args: TvArgs,
): Promise<AgentToolResult<Record<string, unknown>>> {
  checkTvStop();
  prepararEfectoTv(efectoTv(args));
  switch (args.action) {
    case 'screenshot': {
      // La captura entera va por la MISMA cola que las mutaciones: dos
      // agentes nunca intercalan key/shot (auditor: key-start,shot,key-end).
      return enqueueTvMutation(async () => {
        const frame = await captureFrame(deps, false);
        log.info('tv screenshot', { appId: frame.state.appId, bytes: frame.state.bytes });
        return {
          content: [{ type: 'text' as const, text: frame.lines.join(' ') }, frame.imageBlock],
          details: { ...frame.state, blank: frame.blank },
        };
      }, 'lectura');
    }
    case 'search': {
      // Búsqueda universal de webOS: solo lectura, nada cambia en la tele.
      const key = (args.text ?? '').trim();
      if (!key) throw new Error('action=search necesita text: lo que se busca en la tele.');
      // Con appId: la receta de búsqueda de ESA app (YouTube, Netflix,
      // Movistar Plus+) en vez de la búsqueda universal.
      let hint = '';
      const askedApp = (args.appId ?? '').trim();
      if (askedApp) {
        const app = await resolveTvApp(deps, askedApp);
        const recipe = appSearchRecipe(app.id, key);
        if (recipe && recipe.kind !== 'keyboard') {
          const direct = await searchInApp(deps, recipe, key, args.look ?? true);
          if (direct) return direct;
        }
        hint =
          recipe?.kind === 'keyboard'
            ? recipe.hint
            : `${app.title ?? APP_NAMES[app.id] ?? askedApp} no tiene receta de búsqueda directa: si esto no vale, usa su buscador con key/type verificando con la captura.`;
        if (!deps.search) throw new Error(hint);
      }
      if (!deps.search) {
        throw new Error(
          'Esta instalación no tiene la búsqueda universal de la tele: usa key/type sobre el buscador de la app.',
        );
      }
      const raw = await deps.search(key);
      return {
        content: [
          {
            type: 'text' as const,
            text: hint
              ? `${formatTvSearchResults(key, raw)}\n${hint}`
              : formatTvSearchResults(key, raw),
          },
        ],
        details: { query: key, results: raw as Record<string, unknown> },
      };
    }
    case 'guide': {
      // Qué echan en Movistar Plus+: fuente pública, la tele no se entera.
      const query = (args.text ?? '').trim();
      if (!query)
        throw new Error('action=guide necesita text: el partido, peli o programa a buscar.');
      if (!deps.guide) {
        throw new Error(
          'Esta instalación no tiene la guía de Movistar Plus+: pregunta qué quieren ver y busca el canal a mano.',
        );
      }
      const matches = await deps.guide(query);
      if (matches.length === 0) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `No encuentro «${query}» en la parrilla de Movistar Plus+ de las próximas 48 horas.`,
            },
          ],
          details: { query, matches: 0 },
        };
      }
      const fmt = (d: Date) =>
        d.toLocaleString('es-ES', {
          timeZone: 'Europe/Madrid',
          weekday: 'short',
          hour: '2-digit',
          minute: '2-digit',
        });
      const lines = matches.map((m) => {
        const cuando = m.live
          ? `AHORA (hasta ${m.stop.toLocaleString('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' })})`
          : `${fmt(m.start)} a ${m.stop.toLocaleString('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' })}`;
        return `«${m.title}» en ${m.channelName}, ${cuando}.`;
      });
      return {
        content: [
          {
            type: 'text' as const,
            text:
              `En Movistar Plus+: ${lines.join(' ')} ` +
              'Para verlo: abre Movistar Plus+ con action=launch appId=com.telefonica.app.nux (si está instalada) ' +
              'y busca el canal por su nombre con type, verificando con la captura; si el teclado no acepta type, ' +
              'prueba action=search, SIN PREGUNTAR.',
          },
        ],
        details: {
          query,
          matches: matches.map((m) => ({
            canal: m.channelName,
            titulo: m.title,
            empieza: m.start.toISOString(),
            acaba: m.stop.toISOString(),
            enEmision: m.live,
          })),
        },
      };
    }
    case 'state': {
      const state = deps.getState();
      if (!state) {
        return {
          content: [
            {
              type: 'text' as const,
              text: 'No hay una captura guardada. Usa action=screenshot para verla en vivo sin guardarla.',
            },
          ],
          details: { known: false },
        };
      }
      return {
        content: [
          {
            type: 'text' as const,
            text:
              `La ultima vez que mire la tele (${state.at}) tenia ${state.appId} en primer plano. ` +
              `Frame en ${state.framePath} (${state.bytes} bytes). Esto es un recuerdo, no el presente: ` +
              `si importa, action=screenshot.`,
          },
        ],
        details: { known: true, ...state },
      };
    }
    case 'status': {
      if (!deps.status) {
        throw new Error(
          'action=status no esta disponible en esta instalacion: usa action=screenshot.',
        );
      }
      const st = await deps.status();
      return {
        content: [{ type: 'text' as const, text: describeTvStatus(st) }],
        details: { ...st },
      };
    }
    case 'inspect': {
      const report = await inspectTv({ ...deps, apps: () => deps.apps({ readOnly: true }) });
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(report) }],
        details: report,
      };
    }
    case 'apps': {
      // Con varias teles: «qué apps tiene la del dormitorio» (text) o una
      // Roku/Samsung activa leen SU lista; antes siempre se preguntaba a la LG.
      const route = deps.routeOrder
        ? await deps.routeOrder((args.text ?? '').trim(), { readOnly: true })
        : undefined;
      if (route?.ask) {
        return { content: [{ type: 'text' as const, text: route.ask }], details: { asked: true } };
      }
      if (route?.intentRunner && !route.apps) {
        throw new Error('Esa tele no deja leer su lista de apps desde Asistenta.');
      }
      const routeApps = route?.apps;
      const list = routeApps
        ? await routeApps()
        : route
          ? await route.run(() => deps.apps({ readOnly: true }))
          : await deps.apps({ readOnly: true });
      const label = route?.label ? ` (tele: ${route.label})` : '';
      const text = list.length
        ? `${label ? `Apps${label}:\n` : ''}${list.map((a) => `${a.id}\t${a.title}`).join('\n')}`
        : `La tele${label} no devuelve apps instaladas.`;
      return {
        content: [{ type: 'text' as const, text }],
        details: { count: list.length, ...(route?.label ? { tv: route.label } : {}) },
      };
    }
    case 'launch': {
      const asked = (args.appId ?? '').trim();
      if (!asked) throw new Error('action=launch necesita appId (miralos con action=apps).');
      // "Netflix", "youtube" o "RTVE Play" -> id real. Solo se pide la lista
      // a la tele cuando hace falta (ni ids reales ni alias conocidos).
      const resolved = await resolveTvApp(deps, asked);
      const appId = resolved.id;
      const contentId = (args.contentId ?? '').trim();
      if (contentId) {
        if (!deps.launchDeep) {
          throw new Error(
            'Esta instalación no sabe abrir deeplinks todavía: abre la app con action=launch y navega con key/type.',
          );
        }
        await enqueueTvMutation(() => {
          envioTv('contenido');
          return deps.launchDeep?.(appId, contentId) ?? Promise.resolve();
        });
        return {
          content: [
            {
              type: 'text' as const,
              text: `He abierto ${resolved.title ?? APP_NAMES[appId] ?? asked} directamente en ese contenido. Verifícalo con la captura (look o action=screenshot).`,
            },
          ],
          details: { appId, contentId },
        };
      }
      await enqueueTvMutation(() => {
        envioTv('app');
        return deps.launch(appId);
      }).catch(async (err) => {
        // La lista guardada pudo quedarse vieja (app desinstalada o con otro id).
        await deps.forgetApps?.().catch(() => {});
        throw err;
      });
      // A la persona, el nombre de la app; el id técnico (youtube.leanback.v4) va en details.
      const label = resolved.title ?? APP_NAMES[appId] ?? asked;
      return {
        content: [{ type: 'text' as const, text: `He abierto ${label} en la tele.` }],
        details: {
          appId,
          verified: false,
          ...(appId !== asked ? { asked, resolvedBy: resolved.how } : {}),
        },
      };
    }
    case 'volumeStep': {
      const steps = args.steps;
      if (
        typeof steps !== 'number' ||
        !Number.isInteger(steps) ||
        steps === 0 ||
        Math.abs(steps) > 15
      ) {
        throw new Error('action=volumeStep necesita steps: entero entre -15 y 15, distinto de 0.');
      }
      const key = steps > 0 ? 'VOLUMEUP' : 'VOLUMEDOWN';
      // Una sola entrada en la cola: nadie intercala teclas a mitad.
      await enqueueTvMutation(async () => {
        for (let i = 0; i < Math.abs(steps); i += 1) {
          checkTvStop();
          await deps.key(key);
        }
      });
      const n = Math.abs(steps);
      return {
        content: [
          {
            type: 'text' as const,
            text: `Volumen ${steps > 0 ? 'subido' : 'bajado'} ${n} paso${n === 1 ? '' : 's'} (sin confirmación de la tele).`,
          },
        ],
        details: { steps, verified: false },
      };
    }
    case 'volumeHalf': {
      let lecturasVigentes = true;
      // Nunca sube: lee el volumen REAL y baja a floor(v/2). Sin lectura no
      // se toca nada (bajar a ciegas podria dejarla muda o, peor, nada).
      const readVolume = async (): Promise<number | null> => {
        const inicioLectura = Date.now();
        const st = await deps.status?.().catch(() => null);
        const instante = Date.parse(st?.checkedAt ?? '');
        lecturasVigentes &&=
          Number.isFinite(instante) && instante >= inicioLectura && instante <= Date.now();
        const v = st?.volume;
        return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
      };
      if (!deps.status) {
        throw new Error(
          'No puedo leer el volumen de la tele en esta instalacion, asi que no lo toco. Dime "volumen a N" o "baja N".',
        );
      }
      return enqueueTvMutation(async () => {
        const current = await readVolume();
        if (current === null) {
          throw new Error(
            'No se a que volumen esta la tele (puede estar apagada o no responde), asi que no lo toco. Dime "volumen a N" o "baja N".',
          );
        }
        const target = Math.floor(current / 2);
        if (target >= current) {
          if (lecturasVigentes) tvEstadoComprobado('volumen');
          return {
            content: [
              {
                type: 'text' as const,
                text: `El volumen ya esta en ${current}: no lo bajo mas.`,
              },
            ],
            details: { from: current, to: current, verified: true },
          };
        }
        let via: 'glasshouse' | 'keys' = 'keys';
        let from = current;
        if (deps.ghControl) {
          try {
            checkTvStop();
            envioTv('volumen');
            await deps.ghControl('volume', target);
            via = 'glasshouse';
          } catch {
            // Glasshouse no contesto: puede que SI se aplicara. Se relee y
            // solo se baja lo que falte con el mando (bajar nunca sube).
            const again = await readVolume();
            if (again !== null && again <= target) {
              if (lecturasVigentes) tvEstadoComprobado('volumen');
              return {
                content: [
                  { type: 'text' as const, text: `Volumen bajado de ${current} a ${again}.` },
                ],
                details: { from: current, to: again, via: 'glasshouse', verified: true },
              };
            }
            if (again === null)
              throw new Error('No sé si cambió el volumen. Comprueba la tele antes de repetir.');
            from = again;
          }
        }
        if (via === 'glasshouse') {
          return {
            content: [
              {
                type: 'text' as const,
                text: `Volumen bajado a la mitad: de ${current} a ${target}.`,
              },
            ],
            details: { from: current, to: target, via, verified: false },
          };
        }
        const want = from - target;
        const presses = Math.min(want, MAX_HALF_KEY_PRESSES);
        for (let i = 0; i < presses; i += 1) {
          checkTvStop();
          envioTv('volumen');
          await deps.key('VOLUMEDOWN');
        }
        const to = from - presses;
        return {
          content: [
            {
              type: 'text' as const,
              text:
                presses < want
                  ? `Volumen bajado ${presses} pasos con el mando (de ${current} a unos ${to}); para seguir bajando dime "baja N" o "volumen a ${target}".`
                  : `Volumen bajado a la mitad con el mando: de ${current} a ${target} (sin confirmación de la tele).`,
            },
          ],
          details: { from: current, to, via, presses, verified: false },
        };
      });
    }
    case 'channel': {
      const raw = (args.channel ?? '').trim().toLowerCase();
      let keys: string[];
      if (raw === 'up' || raw === 'arriba' || raw === 'siguiente') keys = ['CHANNELUP'];
      else if (raw === 'down' || raw === 'abajo' || raw === 'anterior') keys = ['CHANNELDOWN'];
      else if (/^\d{1,4}$/.test(raw) && Number(raw) > 0) keys = [...String(Number(raw)), 'ENTER'];
      else
        throw new Error('action=channel necesita channel: up, down o un numero de canal (1-9999).');
      await enqueueTvMutation(async () => {
        for (const k of keys) {
          checkTvStop();
          await deps.key(k);
        }
      });
      const what =
        keys[0] === 'CHANNELUP'
          ? 'siguiente canal'
          : keys[0] === 'CHANNELDOWN'
            ? 'canal anterior'
            : `canal ${Number(raw)}`;
      return {
        content: [
          { type: 'text' as const, text: `He puesto el ${what} (sin confirmación de la tele).` },
        ],
        details: { channel: raw, keys, verified: false },
      };
    }
    case 'scene': {
      const key = resolveScene(args.scene ?? args.name ?? '');
      const def = key ? TV_SCENES[key] : undefined;
      if (!def) {
        throw new Error(`action=scene necesita scene: ${Object.keys(TV_SCENES).join(', ')}.`);
      }
      const level = args.level;
      if (level !== undefined && (!Number.isInteger(level) || level < 0 || level > 100)) {
        throw new Error('action=scene: level tiene que ser un entero 0-100.');
      }
      const appId = (args.appId ?? '').trim() || undefined;
      const steps = def.build({ appId, level });
      const results = await runScene(steps, {
        hasGlasshouse: Boolean(deps.ghControl),
        isOn: deps.status ? async () => (await deps.status?.())?.power === 'encendida' : undefined,
        exec: async (step) => {
          // Cada paso con su explicacion en castellano, como una accion suelta.
          let stepArgs: TvArgs;
          if (step.action === 'closeForeground') {
            const fg = await deps.foreground();
            const open = (fg.appId ?? '').trim();
            if (!open || HOME_APPS.has(open)) return 'no habia ninguna app abierta';
            stepArgs = { action: 'closeApp', appId: open } as TvArgs;
          } else if (step.action === 'picture') {
            stepArgs = { action: 'picture', pictureMode: step.mode } as TvArgs;
          } else {
            stepArgs = step as TvArgs;
          }
          const res = await runTvAction(deps, stepArgs).catch((err: unknown) => {
            throw explainTvError(err);
          });
          return res.content
            .map((c) => (c.type === 'text' ? c.text : ''))
            .join(' ')
            .trim();
        },
      });
      return {
        content: [
          { type: 'text' as const, text: summarizeScene(def.label, results, steps.length) },
        ],
        details: {
          scene: key,
          steps: results.map((r) => ({ action: r.step.action, status: r.status })),
          complete: results.length === steps.length,
          failed: results.filter((r) => r.status === 'fallo').length,
        },
      };
    }
    case 'command': {
      const raw = (args.text ?? '').trim();
      if (!raw) throw new Error('action=command necesita text: la orden en castellano.');
      let route = deps.routeOrder ? await deps.routeOrder(raw) : undefined;
      if (route?.ask) {
        return { content: [{ type: 'text' as const, text: route.ask }], details: { asked: true } };
      }
      aliasReciboTv(route?.label, route?.receiptTarget);
      const text = route?.text ?? raw;
      const intent = parseTvCommand(text);
      prepararEfectoTv(efectoTv(intent));
      if (!intent && tvOrderHasTime(text)) {
        throw new Error(
          `"${text.slice(0, 80)}" lleva hora, plazo o condicion: action=command solo ejecuta ordenes para AHORA y no ha tocado la tele. No la ejecutes ya con otra accion: programala para su momento (p. ej. con la tool reminder) o preguntale a Nico.`,
        );
      }
      if (!intent) {
        throw new Error(
          `No he entendido "${text.slice(0, 80)}" como orden para la tele. Ejemplos: "apaga la tele", "abre Netflix", "volumen a 20", "canal 5", "sube el volumen", "silencio", "pausa", "pon el HDMI 2". Tambien puedes usar las acciones explicitas.`,
        );
      }
      if (intent.action === 'status' && deps.routeOrder) {
        route = await deps.routeOrder(raw, { readOnly: true });
        if (route.ask)
          return {
            content: [{ type: 'text' as const, text: route.ask }],
            details: { asked: true },
          };
        if (route.status) {
          checkTvStop();
          const said = await route.status();
          return {
            content: [
              {
                type: 'text' as const,
                text: `Entendido: ${describeTvIntent(intent)}${route.label ? ` (tele: ${route.label})` : ''}.`,
              },
              { type: 'text' as const, text: said },
            ],
            details: { intent, verified: false },
          };
        }
      }
      // «conéctate a la TV»: descubrir y emparejar (o activar la ya guardada),
      // aunque no haya nada configurado todavía.
      if (intent.action === 'connect') {
        checkTvStop();
        const setup = await performTvSetup(deps);
        if (!setup) {
          throw new Error(
            'No he podido buscar la tele: revisa que está encendida y en la misma wifi, o dame su IP con `pa tv setup <ip>`.',
          );
        }
        return {
          content: [{ type: 'text' as const, text: setup.message }],
          details: {
            action: 'connect',
            status: setup.status,
            found: setup.found.length,
            ...(setup.host ? { host: setup.host } : {}),
            ...(setup.brand ? { brand: setup.brand } : {}),
          },
        };
      }
      if (route?.intentRunner) {
        const runner = route.intentRunner;
        const said = await enqueueTvMutation(() => {
          envioTv(efectoTv(intent));
          return runner(intent);
        });
        return {
          content: [
            {
              type: 'text' as const,
              text: `Entendido: ${describeTvIntent(intent)}${route.label ? ` (tele: ${route.label})` : ''}.`,
            },
            { type: 'text' as const, text: said },
          ],
          details: { intent, verified: false },
        };
      }
      const exec = () =>
        route
          ? route.run(() => runTvAction(deps, intent as TvArgs))
          : runTvAction(deps, intent as TvArgs);
      let res: AgentToolResult<Record<string, unknown>>;
      let woke = false;
      try {
        res = await exec();
      } catch (err) {
        // «pon en YouTube X» con la tele apagada del todo: antes contestaba «No
        // llego a la tele». Si no llegó nada (inalcanzable), se enciende por red
        // (Wake-on-LAN, como action=power) y se repite UNA vez.
        if (!WAKES_FOR.has(intent.action) || !isUnreachableError(err)) throw err;
        const wake = () => enqueueTvMutation(() => deps.power(true));
        const outcome = await (route ? route.run(wake) : wake()).catch(() => undefined);
        if (!outcome || outcome.via !== 'wol' || outcome.verified === false) throw err;
        res = await exec();
        woke = true;
      }
      return {
        ...res,
        content: [
          {
            type: 'text' as const,
            text: `Entendido: ${describeTvIntent(intent)}${route?.label ? ` (tele: ${route.label})` : ''}.`,
          },
          ...(woke
            ? [
                {
                  type: 'text' as const,
                  text: 'La tele estaba apagada del todo: la he encendido por red (Wake-on-LAN) antes.',
                },
              ]
            : []),
          ...res.content,
        ],
        details: { ...res.details, intent, ...(woke ? { woke: 'wol' } : {}) },
      };
    }
    case 'key': {
      // Ráfaga (names): UNA conexión para toda la secuencia. Navegar un menú
      // tecla a tecla abría dos conexiones por pulsación y un turno de modelo
      // entre cada una: por eso Nico la notaba «muy lenta» (2-nov-2026).
      if (Array.isArray(args.names) && args.names.length > 0) {
        if (args.names.length > 40) {
          throw new Error('action=key con names admite hasta 40 teclas seguidas.');
        }
        const batch = args.names.map((n) => String(n).trim().toUpperCase());
        for (const n of batch) {
          if (!KEYS.includes(n as (typeof KEYS)[number])) {
            throw new Error(`action=key necesita nombres validos: ${KEYS.join(', ')}.`);
          }
        }
        const ssapNames = batch.map((n) => KEY_ALIASES[n] ?? n);
        // Navegar a ciegas fue el fallo con Movistar Plus+ (2-nov-2026): la
        // ráfaga devuelve la captura por defecto para verificar el foco.
        const look = args.look ?? true;
        const frames: TvFrame[] = [];
        await enqueueTvMutation(async () => {
          if (deps.keys) {
            await deps.keys(ssapNames);
          } else {
            // Sin ráfaga en el driver: la misma secuencia, tecla a tecla.
            for (const n of ssapNames) {
              checkTvStop();
              await deps.key(n);
            }
          }
          if (look) {
            const shot = await captureFrame(deps).catch(() => null);
            if (shot) frames.push(shot);
          }
        });
        const frame = frames[0] as TvFrame | undefined;
        const content: Array<
          { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string }
        > = [
          {
            type: 'text' as const,
            text: `He enviado ${ssapNames.length} teclas seguidas (${batch.join(', ')}) por una sola conexión.`,
          },
        ];
        if (look) {
          if (frame) {
            content.push({ type: 'text' as const, text: frameSummary(frame) }, frame.imageBlock);
          } else {
            content.push({
              type: 'text' as const,
              text: 'No pude capturar la tele tras la ráfaga; usa action=screenshot para mirarla.',
            });
          }
        }
        return {
          content,
          details: { names: batch, ...(frame ? { ...frame.state, blank: frame.blank } : {}) },
        };
      }
      const name = (args.name ?? '').trim().toUpperCase();
      if (!KEYS.includes(name as (typeof KEYS)[number])) {
        throw new Error(`action=key necesita un nombre valido: ${KEYS.join(', ')}.`);
      }
      // La whitelist real (lgtv.ts) usa VOLUMEUP/VOLUMEDOWN: los alias
      // publicos se traducen AQUI, en un solo sitio.
      const ssapName = KEY_ALIASES[name] ?? name;
      const look = args.look ?? false;
      const frames: TvFrame[] = [];
      await enqueueTvMutation(async () => {
        await deps.key(ssapName);
        if (look) {
          const shot = await captureFrame(deps).catch(() => null);
          if (shot) frames.push(shot);
        }
      });
      const frame = frames[0] as TvFrame | undefined;
      const content: Array<
        { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string }
      > = [
        {
          type: 'text' as const,
          text: `He enviado la tecla ${name} (sin confirmación de la tele).`,
        },
      ];
      if (look) {
        if (frame) {
          content.push({ type: 'text' as const, text: frameSummary(frame) }, frame.imageBlock);
        } else {
          content.push({
            type: 'text' as const,
            text: 'No pude capturar la tele tras la tecla; usa action=screenshot para mirarla.',
          });
        }
      }
      return {
        content,
        details: { name, ...(frame ? { ...frame.state, blank: frame.blank } : {}) },
      };
    }
    case 'type': {
      // El texto entero en el campo enfocado (SSAP IME), no letra a letra:
      // es la diferencia entre buscar «ceuta sporting» en un suspiro o en un
      // minuto de pulsaciones. Si la tele no tiene campo activo, error claro.
      const text = (args.text ?? '').trim();
      if (!text) throw new Error('action=type necesita text: lo que se escribe en la tele.');
      if (!deps.typeText) {
        throw new Error(
          'Esta instalación no sabe escribir texto en la tele todavía: usa action=key con names para teclear.',
        );
      }
      const look = args.look ?? true;
      const frames: TvFrame[] = [];
      try {
        await enqueueTvMutation(async () => {
          await deps.typeText?.(text);
          if (look) {
            const shot = await captureFrame(deps).catch(() => null);
            if (shot) frames.push(shot);
          }
        });
      } catch (err) {
        throw new Error(
          `No se pudo escribir en la tele. Si el buscador no esta enfocado, abrelo con action=key ` +
            `y reintenta UNA vez. Si la app tiene teclado propio (YouTube), puede no aceptar texto: ` +
            `no insistas, usa action=search o launch con contentId. ` +
            `Detalle: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const frame = frames[0] as TvFrame | undefined;
      const content: Array<
        { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string }
      > = [{ type: 'text' as const, text: `He escrito «${text}» en el campo de la tele.` }];
      if (look) {
        if (frame) {
          content.push({ type: 'text' as const, text: frameSummary(frame) }, frame.imageBlock);
        } else {
          content.push({
            type: 'text' as const,
            text: 'No pude capturar la tele tras escribir; usa action=screenshot para mirarla.',
          });
        }
      }
      return {
        content,
        details: {
          typed: true,
          chars: text.length,
          ...(frame ? { ...frame.state, blank: frame.blank } : {}),
        },
      };
    }
    case 'toast': {
      const message = (args.message ?? '').trim();
      if (!message) throw new Error('action=toast necesita message.');
      await enqueueTvMutation(() => deps.toast(message));
      return {
        content: [{ type: 'text' as const, text: 'Aviso mostrado en la tele.' }],
        details: { message },
      };
    }
    case 'power': {
      // Sin `on` explicito NO hay efecto: el schema lo deja opcional y un
      // default silencioso aqui apagaria la tele sin decision del usuario.
      if (typeof args.on !== 'boolean') {
        throw new Error(
          'action=power necesita on: true (encender pantalla) o false (apagar la tele).',
        );
      }
      const on = args.on;
      const outcome = await enqueueTvMutation(() => {
        envioTv(on ? 'encender' : 'apagar');
        return deps.power(on);
      });
      if (on && outcome?.alreadyOn) {
        tvEstadoComprobado('encender');
        return {
          content: [{ type: 'text' as const, text: 'La tele ya estaba encendida.' }],
          details: { on, verified: true, alreadyOn: true },
        };
      }
      if (outcome && outcome.via === 'wol') {
        return {
          content: [
            {
              type: 'text' as const,
              text:
                outcome.verified === true
                  ? 'La tele estaba apagada del todo: la he encendido por red (Wake-on-LAN) y ya responde.'
                  : outcome.verified === false
                    ? 'La tele estaba apagada del todo: he enviado el encendido por red (Wake-on-LAN), pero aun no responde. ' +
                      'Puede tardar unos segundos mas; si no enciende, revisa que "Encender con Wi-Fi" este activado en la tele.'
                    : 'La tele estaba apagada del todo: he enviado el encendido por red (Wake-on-LAN), sin confirmar.',
            },
          ],
          details: { on, verified: outcome.verified === true, via: 'wol' },
        };
      }
      return {
        content: [
          {
            type: 'text' as const,
            text: on
              ? 'Orden de encender la pantalla enviada. No confirma el estado fisico: si la tele estaba apagada del todo (sin SSAP), la orden no llega.'
              : 'Orden de apagar la tele enviada. No confirma el estado fisico.',
          },
        ],
        details: { on, verified: false },
      };
    }
    case 'volume': {
      const level = args.level;
      if (typeof level !== 'number' || !Number.isInteger(level) || level < 0 || level > 100) {
        throw new Error('action=volume necesita level: entero 0-100 (nivel absoluto).');
      }
      await enqueueTvMutation(() => needGh(deps)('volume', level));
      return {
        content: [{ type: 'text' as const, text: `Volumen puesto a ${level} (orden enviada).` }],
        details: { level, verified: false },
      };
    }
    case 'mute': {
      if (typeof args.on !== 'boolean') {
        throw new Error('action=mute necesita on: true (silencia) o false (vuelve el sonido).');
      }
      const on = args.on;
      await enqueueTvMutation(() => needGh(deps)('mute', on));
      return {
        content: [
          {
            type: 'text' as const,
            text: on ? 'Tele silenciada (orden enviada).' : 'Sonido de vuelta (orden enviada).',
          },
        ],
        details: { on, verified: false },
      };
    }
    case 'input': {
      const input = (args.input ?? '').trim().toLowerCase();
      if (!TV_INPUTS.includes(input as (typeof TV_INPUTS)[number])) {
        throw new Error(`action=input necesita un valor valido: ${TV_INPUTS.join(', ')}.`);
      }
      await enqueueTvMutation(() => needGh(deps)('input', input));
      return {
        content: [{ type: 'text' as const, text: `Entrada cambiada a ${input} (orden enviada).` }],
        details: { input, verified: false },
      };
    }
    case 'url': {
      const url = (args.url ?? '').trim();
      // Misma regla que Glasshouse: solo http(s); un file: o javascript:
      // iria tal cual al navegador de la tele.
      if (!/^https?:\/\/[^\s]+$/i.test(url)) {
        throw new Error('action=url necesita una URL http:// o https:// .');
      }
      await enqueueTvMutation(() => needGh(deps)('launchUrl', url));
      return {
        content: [
          {
            type: 'text' as const,
            text: `He abierto ${url} en el navegador de la tele (orden enviada).`,
          },
        ],
        details: { url, verified: false },
      };
    }
    case 'picture': {
      const pictureMode = (args.pictureMode ?? '').trim();
      if (!/^[A-Za-z0-9]{2,40}$/.test(pictureMode)) {
        throw new Error('action=picture necesita pictureMode (standard, eco, cinema, vivid...).');
      }
      await enqueueTvMutation(() => needGh(deps)('pictureMode', pictureMode));
      return {
        content: [
          {
            type: 'text' as const,
            text: `Imagen de la tele en modo ${pictureMode} (orden enviada).`,
          },
        ],
        details: { pictureMode, verified: false },
      };
    }
    case 'closeApp': {
      const appId = (args.appId ?? '').trim();
      if (!appId) throw new Error('action=closeApp necesita appId (miralos con action=apps).');
      await enqueueTvMutation(() => needGh(deps)('closeApp', appId));
      return {
        content: [
          { type: 'text' as const, text: `He cerrado ${appId} en la tele (orden enviada).` },
        ],
        details: { appId, verified: false },
      };
    }
    case 'screen': {
      // screenOff deja el panel negro con el audio sonando (no es apagar).
      if (typeof args.on !== 'boolean') {
        throw new Error(
          'action=screen necesita on: true (enciende el panel) o false (panel negro, el audio sigue).',
        );
      }
      const on = args.on;
      await enqueueTvMutation(() => needGh(deps)(on ? 'screenOn' : 'screenOff'));
      return {
        content: [
          {
            type: 'text' as const,
            text: on
              ? 'Panel encendido (orden enviada).'
              : 'Panel en negro, el audio sigue (orden enviada).',
          },
        ],
        details: { on, verified: false },
      };
    }
    case 'media': {
      const command = (args.command ?? '').trim();
      if (!MEDIA_COMMANDS.includes(command as (typeof MEDIA_COMMANDS)[number])) {
        throw new Error(`action=media necesita command: ${MEDIA_COMMANDS.join(', ')}.`);
      }
      await enqueueTvMutation(() => needGh(deps)('media', command));
      return {
        content: [{ type: 'text' as const, text: `Orden de reproduccion ${command} enviada.` }],
        details: { command, verified: false },
      };
    }
    case 'adblock': {
      const mode = (args.mode ?? '').trim().toLowerCase();
      if (!ADBLOCK_MODES.includes(mode as (typeof ADBLOCK_MODES)[number])) {
        throw new Error(`action=adblock necesita mode: ${ADBLOCK_MODES.join(', ')}.`);
      }
      await enqueueTvMutation(() => needGh(deps)('setAdBlock', mode));
      return {
        content: [
          {
            type: 'text' as const,
            text: `Bloqueo de anuncios de la tele en modo ${mode} (orden enviada).`,
          },
        ],
        details: { mode, verified: false },
      };
    }
    case 'adTracking': {
      if (typeof args.on !== 'boolean') {
        throw new Error(
          'action=adTracking necesita on: true (limita el seguimiento publicitario) o false.',
        );
      }
      const on = args.on;
      await enqueueTvMutation(() => needGh(deps)('limitAdTracking', on));
      return {
        content: [
          {
            type: 'text' as const,
            text: on
              ? 'Seguimiento publicitario limitado (orden enviada).'
              : 'Limite de seguimiento publicitario quitado (orden enviada).',
          },
        ],
        details: { on, verified: false },
      };
    }
    default:
      throw new Error(`accion desconocida: ${String(args.action)}`);
  }
}
