import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { approvals } from '../approvals/broker.js';
import { esReciboPanel } from '../daemon/reintento-panel.js';
import { leerLugar } from '../iphone/atajos.js';
import { log } from '../log.js';
import { idMemoriaValido } from '../memoria-panel.js';
import { PuenteMovil, puenteActivo } from '../movil/puente.js';
import { ServicioPushNativo } from '../movil/push-nativo.js';
import { createServer } from '../node-http.js';
import { paths, REPO_DIR } from '../paths.js';
import { ControlDatos } from '../privacidad/control-datos.js';
import { renderPaginaPrivacidad } from '../privacidad/pagina.js';
import { declaracionSalidas } from '../privacidad/salidas.js';
import {
  interpretarComandoPrivacidad,
  resumenInventarioParaVoz,
  resumenSalidasParaVoz,
} from '../privacidad/voz.js';
import {
  type EstadoLocal,
  esSolicitudLocal,
  type SolicitudLocal,
} from '../recuperacion/encargos.js';
import { ATAJO_FALLO, ATAJO_MAX_TEXTO, atajoModo, responderAtajo } from './atajo.js';
import { avatarPng } from './avatar.js';
import { type AvatarEstado, avatarEstado } from './avatar-estado.js';
import { DETENIDO, hastaCorte } from './corte-turno.js';
import { panelFunciones } from './funciones-view.js';
import {
  APP_BASE_PATH,
  APP_CSP,
  appUiBuilt,
  attachOpenClawGateway,
  type GatewayAgentInfo,
  type GatewayExtensionHooks,
  readAppStaticFile,
  resolveAppStaticFile,
} from './openclaw-gateway.js';
import { renderManifest, renderPage } from './page.js';
import type { PanelEditResultado } from './panel-edit.js';
import { conectarPushAprobaciones, ServicioPush } from './push.js';
import { iconoPng, RUTAS_ICONO, renderServiceWorkerPwa } from './pwa.js';
import type { LecturaSeguimiento, VistaSeguimiento } from './seguimiento.js';
import {
  CABECERA_PANEL,
  cookieSesion,
  cookieSesionBorrada,
  ipDe,
  LimiteFallos,
  peticionSegura,
  SesionesWeb,
} from './sesion.js';
import { resumenTareasPanel } from './tareas.js';
import { attachVozLive, FLAG_VOZ_LIVE, SesionesVozLive } from './voz-live-server.js';
import { renderVozPage } from './voz-page.js';
import { liberarTrasResto, tomarResto } from './voz-rapida.js';
import {
  type EventoVoz,
  type FraseVoz,
  PERDONA_PENSAR,
  turnoVoz,
  type VozTurnoDeps,
} from './voz-turno.js';

/** Archivos que /api/chat deja pasar al panel (ver panel-chat.ts PANEL_FILE_TYPES). */
const PANEL_FILE_URL =
  /^data:(application\/pdf|application\/epub\+zip|video\/mp4|audio\/ogg|audio\/mpeg|application\/octet-stream);base64,[A-Za-z0-9+/=]*$/;

/** Decisiones que acepta una aprobacion del panel. */
export type ApprovalDecision = 'once' | 'session' | 'always' | 'deny';

type RespuestaChatPanel = {
  text: string;
  images?: string[];
  files?: { name: string; url: string }[];
  /** Solo viajan juntos cuando se puede repetir este intento. */
  outage?: boolean;
  recibo?: string;
};

/** Lo que devuelven olvidar/corregir un recuerdo desde el panel. */
export interface MemoriaPanelResultado {
  ok: boolean;
  mensaje: string;
  estado?: 400 | 404 | 409;
  id?: string;
}

export interface WebUiDeps {
  token: string;
  /** Avatar persistido del dueño (avatar-estado.ts); sin él manda PA_AVATAR_*. */
  avatar?: AvatarEstado;
  status(): unknown | Promise<unknown>;
  sessions(query?: string): unknown | Promise<unknown>;
  memory(scope?: string): unknown | Promise<unknown>;
  /** Ámbitos de memoria existentes, para el selector del panel. Si falta, la ruta responde 503. */
  memoryScopes?(): unknown | Promise<unknown>;
  /** `POST /api/memory/forget`: borra un recuerdo por id (memoria-panel.ts). Si falta, 503. */
  memoryForget?(id: string, scope?: string): MemoriaPanelResultado | Promise<MemoriaPanelResultado>;
  /** `POST /api/memory/edit`: corrige un recuerdo (el viejo queda sustituido). Si falta, 503. */
  memoryEdit?(
    id: string,
    text: string,
    scope?: string,
  ): MemoriaPanelResultado | Promise<MemoriaPanelResultado>;
  /**
   * Ámbito que lee /api/memory sin `scope` (p. ej. el privado del dueño). Si está,
   * /api/memory/scopes responde `{ ambitos, porDefecto }` en vez de la lista sola.
   */
  memoryDefaultScope?(): string | undefined;
  auditVerify(): unknown | Promise<unknown>;
  /** Read-only goals, filtered to the configured owner by the caller. */
  goals?(): unknown | Promise<unknown>;
  /** Rutinas programadas del dueño (solo lectura). Si falta o devuelve null, la ruta responde 503. */
  routines?(): unknown | Promise<unknown>;
  /** Tarjeta «Programado»: recordatorios, vigilancias, disparadores y ojo del dueño (solo lectura). Si falta o devuelve null, 503. */
  programado?(): unknown | Promise<unknown>;
  /** Tablero de tareas de la semana del dueño (solo lectura). Si falta o devuelve null, 503. */
  tareas?(pestana?: string): unknown | Promise<unknown>;
  /** Vista compacta del dueño; no acepta un ámbito, ni modifica sus registros. */
  seguimiento?(vista: VistaSeguimiento): LecturaSeguimiento | Promise<LecturaSeguimiento>;
  reciboLocal?(pestana: string, solicitud: SolicitudLocal, signal: AbortSignal): EstadoLocal | null;
  /**
   * Edición desde el panel (F1): `PA_PANEL_EDIT=1` la enciende; apagada, las
   * rutas de edición responden 403 sin tocar nada.
   */
  panelEdit?: boolean;
  /**
   * `POST /api/goals/:id/pausar|reanudar|cancelar|avance`: la misma
   * herramienta `objetivo` que /metas, sobre una meta del dueño (panel-edit.ts).
   * Si falta, 503. `paso` es 1-based (avance); `confirmado` es el segundo toque
   * para cancelar.
   */
  goalPanel?(
    id: string,
    accion: 'pausar' | 'reanudar' | 'cancelar' | 'avance',
    opts?: { paso?: number; confirmado?: boolean },
  ): PanelEditResultado | Promise<PanelEditResultado>;
  /** `POST /api/tareas/:id/completar|posponer|agente`: el mismo tablero que el chat. Si falta, 503. */
  taskPanel?(
    id: number,
    accion: 'completar' | 'posponer' | 'agente',
  ): PanelEditResultado | Promise<PanelEditResultado>;
  /** `POST /api/routines/pausar|reanudar` con `{ nombre }`: la misma fila de rutinas. Si falta, 503. */
  routinePanel?(
    nombre: string,
    accion: 'pausar' | 'reanudar',
  ): PanelEditResultado | Promise<PanelEditResultado>;
  /**
   * Cada cambio del panel queda en el ledger (src/audit/): quién (`panel`),
   * qué y sobre qué. Nunca tira la respuesta si el registro falla.
   */
  panelAudit?(action: string, target: string, detail?: string): void;
  /** Actividad del agente (llamadas a herramientas, solo lectura). Filtros: tool, verdict (allow|deny), limit. Si falta, 503. */
  actividad?(q: {
    tool?: string;
    verdict?: 'allow' | 'deny';
    limit?: number;
  }): unknown | Promise<unknown>;
  /** Dashboard multimodal (evals/latencias/failover, solo lectura). Si falta, 503. */
  multimodal?(): unknown | Promise<unknown>;
  /** Paquetes en camino según los correos de envío (solo lectura). Si falta o devuelve null, 503. */
  repartos?(): unknown | Promise<unknown>;
  /** Tarjeta «Páginas»: páginas vivas y salidas de rutinas (paginas-vivas.ts). Si falta, 503. */
  paginas?(): unknown | Promise<unknown>;
  /** Una página en bloques de texto; null/undefined = no existe (404). Si falta, 503. */
  pagina?(id: string): unknown | Promise<unknown>;
  /** Un archivo generado (gráfica, Excel, PDF…) para bajarlo desde «Páginas»; null = 404. */
  creado?(id: string): { bytes: Buffer; mime: string; nombre: string } | null;
  /**
   * 📌 Fijar/soltar un archivo creado desde «Páginas» (lo mismo que «/biblioteca fijar N»):
   * lo fijado no se poda. Devuelve el texto para el aviso. Si falta, 503.
   */
  fijarCreado?(
    id: string,
    fijar: boolean,
  ): { ok: boolean; mensaje: string } | Promise<{ ok: boolean; mensaje: string }>;
  /** Tarjeta «Apuntes»: temas de apuntes con sus archivos (expertos/panel.ts). Si falta, 503. */
  expertos?(): unknown | Promise<unknown>;
  /**
   * Tarjeta «Contexto»: de qué está hecho el contexto de cada conversación abierta
   * (solo números y nombres, ver contexto.ts). Si falta o devuelve null, 503.
   */
  contexto?(): unknown | Promise<unknown>;
  /**
   * Tarjeta «Mapa de memoria»: recuerdos del ámbito (como /api/memory) y sus enlaces,
   * con tope (ver mapa-memoria.ts). Si falta o devuelve null, 503.
   */
  mapaMemoria?(scope?: string): unknown | Promise<unknown>;
  /** Tarjeta Funciones → «Lo que más usas» (uso-funciones.ts usoPanel). Si falta, 503. */
  uso?(): unknown | Promise<unknown>;
  /** Solo peticiones interactivas autenticadas; no incluye automatizaciones ni Atajos. */
  registrarTurno?(corte: AbortController): () => void;
  /** Chat libre desde el panel. Si falta, la ruta responde 503. */
  chat?(
    text: string,
    /** Desde /voz: respuesta corta para decirla y el texto según se escribe (`onDelta`). */
    opts?: {
      voz?: boolean;
      pestana?: string;
      onDelta?: (delta: string) => void;
      onOcupado?: () => void;
      signal?: AbortSignal;
      /** Sesión multiagente (`agent:<id>:main`); ausente = hilo principal. */
      sessionKey?: string;
    },
  ): Promise<RespuestaChatPanel>;
  /**
   * Atajos del iPhone (`POST /api/atajo`): manda al chat privado del dueño en Telegram
   * una respuesta que tardó más de lo que Atajos espera. Si falta, el atajo dice que
   * pregunte otra vez.
   */
  avisarTelegram?(text: string): Promise<unknown>;
  /**
   * `POST /api/atajo/resultado`: el atajo «Orden de Asistenta» dice cómo fue una orden
   * (src/iphone/ordenes.ts). Devuelve el status y la frase que recibe el atajo.
   */
  atajoResultado?(body: Record<string, unknown>): Promise<{ status: number; texto: string }>;
  /**
   * `GET /api/atajo/ordenes`: polling de respaldo del iPhone (mismo token del
   * panel que el resto de /api/atajo). Devuelve las órdenes pendientes sin
   * recoger y las marca recogidas: no se entregan dos veces por esta vía
   * (src/iphone/ordenes.ts, `recogerPendientes`).
   */
  atajoOrdenes?(): Promise<unknown[]> | unknown[];
  /** Tope (ms) antes de pasar la respuesta de un atajo a Telegram. Solo para tests. */
  atajoTopeMs?: number;
  /**
   * Atajos del iPhone, automatizaciones (`POST /api/atajo/lugar`): Nico llega a (o sale
   * de) un sitio. Devuelve la frase para el atajo ('' si no había avisos).
   */
  atajoLugar?(evento: 'llegar' | 'salir', sitio: string): Promise<string>;
  /** `POST /api/atajo/resumen`: el resumen de la mañana en texto para leerlo en voz alta. */
  atajoResumen?(): Promise<string>;
  /** `POST /api/atajo/datos`: Salud o calendario a la memoria; devuelve la frase. */
  atajoDatos?(body: Record<string, unknown>): Promise<string>;
  /**
   * «Reintentar» del panel: exige el recibo de ese intento y repite sin la
   * respuesta anterior (como /reintentar). `null` = no hay nada que repetir (409);
   * `'con-fotos'` = el último mensaje llevaba fotos y solo se repite desde Telegram (409).
   * Si falta, la ruta responde 503.
   */
  retry?(
    signal: AbortSignal | undefined,
    recibo: string,
  ): Promise<RespuestaChatPanel | null | 'con-fotos'>;
  /** Aprobaciones pendientes. Si falta, la ruta responde 503. */
  approvals?(): unknown;
  /** Aplica una decision a una aprobacion. Si falta, la ruta responde 503. */
  /** `false` = ya no estaba pendiente (caducada, resuelta o desconocida). */
  approve?(id: string, decision: ApprovalDecision): Promise<unknown>;
  /**
   * Selector de modelo de la tarjeta Estado (solo opciones de coste cero
   * verificadas, ver modelos-panel.ts). Si falta, la ruta responde 503.
   */
  setModelo?(id: string): Promise<unknown>;
  /**
   * Campo «Clave de OpenCode Go» de la tarjeta Estado: valida la clave en vivo
   * y la guarda en el almacén (clave-panel.ts). Si falta, la ruta responde 503.
   */
  setClave?(clave: string): Promise<unknown>;
  /**
   * Mini App de Telegram (miniapp.ts): ¿este `initData` está firmado por el bot y es del
   * dueño? Si dice que sí, /api/miniapp entrega una cookie de sesión (sesion.ts),
   * nunca el token del panel. Si falta, 503.
   */
  miniApp?(initData: string): boolean | Promise<boolean>;
  /**
   * /voz desde el móvil: transcribe la nota (whisper local). La respuesta sale de `chat`,
   * el mismo hilo que el chat del panel. Si falta, /api/voz responde 503.
   */
  transcribe?(audio: Buffer, mime: string): Promise<string>;
  /**
   * /voz: la respuesta en audio hecha en el PC con la voz local (sherpa-onnx, la misma
   * de las notas de voz de Telegram). Si falta, falla o devuelve null, el móvil la lee
   * con su propia voz.
   */
  speak?(text: string): Promise<{ data: Buffer; mimeType: string } | null>;
  /** Al abrir /voz: carga whisper y la voz en segundo plano para que la primera nota no espere. */
  prewarm?(): void;
  /**
   * Avisos push a la PWA (push.ts). Sin inyectar, el servidor crea el suyo
   * desde el entorno: encendido por defecto (solo `PA_PUSH=0` lo apaga, y
   * entonces las rutas /api/push/* responden que está apagado sin tocar
   * disco). Cada dispositivo necesita su suscripción con permiso.
   */
  push?: ServicioPush;
  /**
   * Push nativo APNs/FCM de la app Capacitor (movil/push-nativo.ts). Sin
   * inyectar, el servidor crea el suyo apagado: solo PA_PUSH_NATIVO=1 exacto
   * y las credenciales del dueño lo encienden de verdad.
   */
  pushNativo?: ServicioPushNativo;
  /**
   * Control de datos personales (/privacidad y /api/privacidad/*). Sin
   * inyectar, el servidor crea el suyo sobre el directorio de estado, como
   * push: todo local, sin tocar cli.ts. La inyección es para tests.
   */
  privacidad?: ControlDatos;
  /** Proveedor del modelo configurado, para declararlo en las salidas. */
  proveedorModelo?: string;
  /**
   * Dist de la UI vendorizada que se sirve en /app (vendor/openclaw-ui).
   * Sin inyectar manda PA_APP_UI_DIST o vendor/openclaw-ui/dist del repo;
   * si no existe, /app responde 503 con el comando para construirla.
   */
  appUiDist?: string;
  /**
   * Hooks del gateway de /app para nodos/Canvas/multiagente. Sin inyectar
   * no se anuncia ninguno; el core dueño de cada capacidad los pasa aquí
   * cuando exista, sin duplicar su lógica en el gateway.
   */
  gatewayExtensions?: GatewayExtensionHooks;
  /** Agentes reales para `agents.list`/health del gateway de /app. */
  gatewayAgents?: () => { defaultId: string; agents: GatewayAgentInfo[] };
  /**
   * Canvas A2UI en el panel (GET /api/canvas, POST /api/canvas/action): el
   * mismo CanvasStore del gateway de /app. Sin inyectar, 503 honesto.
   */
  canvas?: {
    estado(sessionKey: string): unknown;
    accion(body: Record<string, unknown>): Promise<unknown>;
  };
  /**
   * Voz en vivo (/api/voz/live + POST /api/voz/live/sesion). Apagada por
   * defecto: solo PA_VOZ_LIVE=1 exacto o esta inyección en tests la montan.
   */
  vozLive?: boolean;
  /** Estado de Stardive y Orbit (GET /api/stardive). La inyección es para tests. */
  stardiveStatus?: (signal?: AbortSignal) => unknown | Promise<unknown>;
}

/** Sesiones de voz en vivo del proceso (tokens de un solo uso, en memoria). */
const sesionesVozLive = new SesionesVozLive();

export function vozLiveActivo(deps: Pick<WebUiDeps, 'vozLive'>): boolean {
  return deps.vozLive === true || process.env[FLAG_VOZ_LIVE] === '1';
}

/** Control de datos por defecto (uno por proceso); la inyección es para tests. */
let avatarPorDefecto: AvatarEstado | null = null;
function avatarDe(deps: WebUiDeps): AvatarEstado {
  if (deps.avatar) return deps.avatar;
  if (!avatarPorDefecto) avatarPorDefecto = avatarEstado(paths.state);
  return avatarPorDefecto;
}

let privacidadPorDefecto: ControlDatos | null = null;
function controlDatos(deps: WebUiDeps): ControlDatos {
  if (deps.privacidad) return deps.privacidad;
  if (!privacidadPorDefecto) privacidadPorDefecto = new ControlDatos(paths.state);
  return privacidadPorDefecto;
}

/** Servicio push por defecto (uno por proceso); la inyección es para tests. */
let pushPorDefecto: ServicioPush | null = null;
let pushNativoPorDefecto: ServicioPushNativo | null = null;
function servicioPushNativo(deps: WebUiDeps): ServicioPushNativo {
  if (deps.pushNativo) return deps.pushNativo;
  if (!pushNativoPorDefecto)
    pushNativoPorDefecto = new ServicioPushNativo({ stateDir: paths.state });
  return pushNativoPorDefecto;
}
function servicioPush(deps: WebUiDeps): ServicioPush {
  if (deps.push) return deps.push;
  if (!pushPorDefecto) {
    pushPorDefecto = new ServicioPush({
      stateDir: paths.state,
      nativo: servicioPushNativo(deps),
    });
    // Aprobación nueva → aviso push al móvil (no-op con PA_PUSH apagado).
    // Una sola vez por proceso: el singleton del broker es el del daemon.
    conectarPushAprobaciones(approvals, pushPorDefecto);
  }
  return pushPorDefecto;
}

const DEFAULT_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 64 * 1024;
/** Una nota de /voz: un minuto de opus/aac son ~0,5 MB; 8 MB deja margen sin abrir la puerta. */
const MAX_VOICE_BYTES = 8 * 1024 * 1024;

// No usar req.close: el audio puede haberse recibido entero mientras el móvil
// todavía espera. Solo un cierre de la RESPUESTA antes de end() es un corte.
function corteDeVoz(res: ServerResponse): AbortController {
  const corte = new AbortController();
  if (res.destroyed) corte.abort();
  else
    res.once('close', () => {
      if (!res.writableEnded) corte.abort();
    });
  return corte;
}

async function readRawBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, 'La nota es demasiado larga (máximo unos minutos)');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const DECISIONS = new Set<ApprovalDecision>(['once', 'session', 'always', 'deny']);

/** Respuesta a «Siempre/Por ahora» sobre una aprobación que solo admite «una vez». */
export const ONCE_ONLY_MESSAGE =
  'Esta la pide un especialista: solo se puede permitir una vez o denegar. «Siempre» y «Por ahora» no valen aquí.';

/** ¿La aprobación `id` de la lista pendiente es de las que solo admiten «una vez»? */
function isOnceOnly(pending: unknown, id: string): boolean {
  if (!Array.isArray(pending)) return false;
  return pending.some((item) => isRecord(item) && item.id === id && item.onceOnly === true);
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src 'self' data:",
  // /voz reproduce la voz del PC desde un blob (y un silencio en data: para iOS).
  "media-src 'self' blob: data:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Orígenes de Telegram que pueden enmarcar el panel como Mini App: Telegram Web
 * (web.telegram.org, sus versiones /k y /a) la mete en un iframe. En el iPhone y en
 * Telegram Desktop la Mini App es una vista propia, sin iframe, y no necesita esto.
 */
export const TELEGRAM_FRAME_ANCESTORS = ['https://web.telegram.org', 'https://*.telegram.org'];

/**
 * ¿Esta petición de página es Telegram Web abriendo la Mini App? Solo si el navegador
 * dice que la carga es para un marco (`Sec-Fetch-Dest: iframe`) y quien la pide es
 * una página https de telegram.org (o no dice quién). Cualquier otro caso (navegación
 * normal, otro origen, navegador que no manda Sec-Fetch-Dest) sigue con DENY. Aunque alguien
 * falsificara las cabeceras, `frame-ancestors` deja que solo telegram.org enmarque.
 */
export function isTelegramFrame(headers: IncomingMessage['headers']): boolean {
  const dest = String(headers['sec-fetch-dest'] ?? '').toLowerCase();
  if (dest !== 'iframe' && dest !== 'frame') return false;
  const from = String(headers.origin ?? headers.referer ?? '');
  // Sin Referer (política no-referrer) se acepta igual: quien enmarca lo decide el
  // navegador con frame-ancestors, que solo deja a telegram.org.
  if (from === '') return true;
  let host: string;
  try {
    const u = new URL(from);
    if (u.protocol !== 'https:') return false;
    host = u.hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === 'telegram.org' || host.endsWith('.telegram.org');
}

/** CSP de las páginas: igual que siempre, salvo `frame-ancestors` para Telegram Web. */
export function pageCsp(telegramFrame: boolean): string {
  if (!telegramFrame) return PAGE_CSP;
  return PAGE_CSP.replace(
    "frame-ancestors 'none'",
    `frame-ancestors ${TELEGRAM_FRAME_ANCESTORS.join(' ')}`,
  );
}

function setPageFrameHeaders(req: IncomingMessage, res: ServerResponse, vozLive = false): void {
  const telegram = isTelegramFrame(req.headers);
  let csp = pageCsp(telegram);
  // Safari no siempre incluye WebSocket en 'self'. Solo el host exacto del
  // panel (ya verificado por handleRequest); HTTP local, WSS fuera del PC.
  const host = req.headers.host;
  if (vozLive && host && /^[a-z0-9.:[\]-]+$/i.test(host)) {
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);
    const socket = local ? `ws://${host} wss://${host}` : `wss://${host}`;
    csp = csp.replace("connect-src 'self'", `connect-src 'self' ${socket}`);
  }
  res.setHeader('Content-Security-Policy', csp);
  // X-Frame-Options no admite listas: con Telegram se quita y manda frame-ancestors.
  if (telegram) res.removeHeader('X-Frame-Options');
}

type ApiRoute =
  | { method: 'GET'; kind: 'goals' }
  | { method: 'GET'; kind: 'routines' }
  | { method: 'GET'; kind: 'programado' }
  | { method: 'GET'; kind: 'tareas' }
  | { method: 'GET'; kind: 'seguimiento' }
  | { method: 'POST'; kind: 'reciboLocal' }
  | { method: 'GET'; kind: 'actividad' }
  | { method: 'GET'; kind: 'multimodal' }
  | { method: 'GET'; kind: 'repartos' }
  | { method: 'GET'; kind: 'paginas' }
  | { method: 'GET'; kind: 'pagina'; id: string }
  | { method: 'GET'; kind: 'creado'; id: string }
  | { method: 'GET'; kind: 'expertos' }
  | { method: 'GET'; kind: 'funciones' }
  | { method: 'GET'; kind: 'uso' }
  | { method: 'GET'; kind: 'contexto' }
  | { method: 'GET'; kind: 'mapaMemoria' }
  | { method: 'GET'; kind: 'status' }
  | { method: 'GET'; kind: 'sessions' }
  | { method: 'GET'; kind: 'memory' }
  | { method: 'GET'; kind: 'memoryScopes' }
  | { method: 'GET'; kind: 'audit' }
  | { method: 'GET'; kind: 'approvals' }
  | { method: 'POST'; kind: 'chat' }
  | { method: 'POST'; kind: 'chatStream' }
  | { method: 'GET'; kind: 'stardive' }
  | { method: 'POST'; kind: 'atajo' }
  | { method: 'POST'; kind: 'atajoResultado' }
  | { method: 'GET'; kind: 'atajoOrdenes' }
  | { method: 'POST'; kind: 'atajoLugar' }
  | { method: 'POST'; kind: 'atajoResumen' }
  | { method: 'POST'; kind: 'atajoDatos' }
  | { method: 'POST'; kind: 'chatRetry' }
  | { method: 'POST'; kind: 'modelo' }
  | { method: 'POST'; kind: 'clave' }
  | { method: 'POST'; kind: 'miniapp' }
  | { method: 'POST'; kind: 'sesion' }
  | { method: 'DELETE'; kind: 'sesionCerrar' }
  | { method: 'POST'; kind: 'voz' }
  | { method: 'POST'; kind: 'vozLiveSesion' }
  | { method: 'GET'; kind: 'canvas' }
  | { method: 'POST'; kind: 'canvasAccion' }
  | { method: 'POST'; kind: 'fijarCreado' }
  | { method: 'POST'; kind: 'memoryForget' }
  | { method: 'POST'; kind: 'memoryEdit' }
  | { method: 'GET'; kind: 'vozResto' }
  | { method: 'GET'; kind: 'vozCalentar' }
  | { method: 'POST'; kind: 'approval'; id: string }
  | { method: 'POST'; kind: 'goalPausar'; id: string }
  | { method: 'POST'; kind: 'goalReanudar'; id: string }
  | { method: 'POST'; kind: 'goalCancelar'; id: string }
  | { method: 'POST'; kind: 'goalAvance'; id: string }
  | { method: 'POST'; kind: 'tareaCompletar'; id: number }
  | { method: 'POST'; kind: 'tareaPosponer'; id: number }
  | { method: 'POST'; kind: 'tareaAgente'; id: number }
  | { method: 'POST'; kind: 'rutinaPausar' }
  | { method: 'POST'; kind: 'rutinaReanudar' }
  | { method: 'GET'; kind: 'pushClave' }
  | { method: 'GET'; kind: 'pushLista' }
  | { method: 'POST'; kind: 'pushSuscribir' }
  | { method: 'POST'; kind: 'pushBaja' }
  | { method: 'POST'; kind: 'pushPrueba' }
  | { method: 'GET'; kind: 'pushNativoEstado' }
  | { method: 'POST'; kind: 'pushNativoRegistrar' }
  | { method: 'POST'; kind: 'pushNativoBaja' }
  | { method: 'GET'; kind: 'privacidadInventario' }
  | { method: 'GET'; kind: 'privacidadSalidas' }
  | { method: 'POST'; kind: 'privacidadExportar' }
  | { method: 'POST'; kind: 'privacidadBorrarConfirmar' }
  | { method: 'POST'; kind: 'privacidadBorrar' }
  | { method: 'POST'; kind: 'privacidadAprendizaje' }
  | { method: 'POST'; kind: 'privacidadAccesibilidad' }
  | { method: 'POST'; kind: 'privacidadVoz' }
  | { method: 'POST'; kind: 'avatar' };

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function setBaseHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

function send(res: ServerResponse, status: number, body: string, contentType: string): void {
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

function sendBuffer(res: ServerResponse, status: number, body: Buffer, contentType: string): void {
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', body.length);
  res.end(body);
}

/** Iconos PNG generados una vez por tamaño: dibujarlos cuesta, servirlos no. */
const iconosPng = new Map<string, Buffer>();
function iconoPngCache(size: number, maskable: boolean): Buffer {
  const clave = `${size}:${maskable ? 'maskable' : 'normal'}`;
  let png = iconosPng.get(clave);
  if (!png) {
    png = iconoPng(size, maskable);
    iconosPng.set(clave, png);
  }
  return png;
}

/**
 * ¿El navegador acepta gzip? («gzip», «gzip;q=0.8», «*»; «gzip;q=0» no.)
 */
export function acceptsGzip(header: string | string[] | undefined): boolean {
  const raw = (Array.isArray(header) ? header.join(',') : (header ?? '')).toLowerCase();
  return raw.split(',').some((part) => {
    const [enc = '', ...params] = part.split(';').map((p) => p.trim());
    if (enc !== 'gzip' && enc !== '*') return false;
    const q = params.find((p) => p.startsWith('q='));
    return q === undefined || Number(q.slice(2)) > 0;
  });
}

/** La página es la misma en cada petición: se comprime una sola vez y se guarda. */
let pageGzip: { src: string; gz: Buffer } | null = null;

/**
 * La página del panel (~120 KB) va comprimida si el navegador lo acepta (~30 KB):
 * carga antes desde el móvil por la red de casa o Tailscale, y la CPU solo comprime
 * la primera vez (después sale de la caché).
 */
function sendPage(
  req: IncomingMessage,
  res: ServerResponse,
  body: string,
  contentType: string,
): void {
  res.setHeader('Vary', 'Accept-Encoding');
  if (!acceptsGzip(req.headers['accept-encoding'])) {
    send(res, 200, body, contentType);
    return;
  }
  if (pageGzip?.src !== body) pageGzip = { src: body, gz: gzipSync(body) };
  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Encoding', 'gzip');
  res.setHeader('Content-Length', pageGzip.gz.length);
  res.end(pageGzip.gz);
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  let code = status;
  let body: string;
  try {
    body = JSON.stringify(value) ?? 'null';
  } catch (error) {
    // No se manda el detalle: podría llevar datos internos del objeto.
    log.warn('webui: respuesta no serializable', { error: describeError(error) });
    code = 500;
    body = JSON.stringify({ error: 'Error interno' });
  }
  send(res, code, body, 'application/json; charset=utf-8');
}

function extractBearer(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = /^Bearer[ \t]+(.+)$/i.exec(header.trim());
  const value = match?.[1];
  return value === undefined ? null : value;
}

/**
 * Compara resúmenes SHA-256, no los tokens: timingSafeEqual exige buffers del
 * mismo tamaño y el hash fija esa longitud sin revelar la del secreto.
 */
function tokenMatches(received: string, expected: string): boolean {
  const a = createHash('sha256').update(received, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/** Estado de seguridad de una instancia del panel (sesion.ts). */
interface EstadoSeguridad {
  sesiones: SesionesWeb;
  /** Fallos del intercambio (token o firma de Telegram) por IP. */
  limiteIntercambio: LimiteFallos;
  /** Bearer/gateway rechazados por IP: cubo aparte del intercambio. */
  limiteBearer: LimiteFallos;
  /** Última auditoría por IP+ruta+estado, para no inundar el ledger. */
  ultimoAudit: Map<string, number>;
}

function crearEstadoSeguridad(): EstadoSeguridad {
  return {
    sesiones: new SesionesWeb(),
    limiteIntercambio: new LimiteFallos(),
    limiteBearer: new LimiteFallos(),
    ultimoAudit: new Map(),
  };
}

/**
 * Cada 401/429 del panel queda en el ledger (actor panel, vía panelAudit):
 * ruta sin query, IP y método; nunca el token ni la cookie. Un polling con
 * la sesión caducada no escribe más de una línea por minuto y ruta.
 */
function auditarRechazo(
  deps: WebUiDeps,
  estado: EstadoSeguridad,
  req: IncomingMessage,
  pathname: string,
  status: 401 | 403 | 429,
): void {
  const ip = ipDe(req);
  const clave = `${ip}|${pathname}|${status}`;
  const now = Date.now();
  if (now - (estado.ultimoAudit.get(clave) ?? 0) < 60_000) return;
  estado.ultimoAudit.set(clave, now);
  try {
    deps.panelAudit?.(`webui:${status}`, pathname, `ip=${ip} metodo=${req.method ?? 'GET'}`);
  } catch {
    // El registro nunca tira la respuesta.
  }
  log.warn('webui: acceso rechazado', { status, ruta: pathname, ip });
}

/** 429 con Retry-After, auditado. El mensaje dice cuánto esperar, en llano. */
function responder429(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WebUiDeps,
  estado: EstadoSeguridad,
  pathname: string,
  retryAfterS: number,
): void {
  auditarRechazo(deps, estado, req, pathname, 429);
  res.setHeader('Retry-After', String(retryAfterS));
  sendJson(res, 429, {
    error: `Demasiados intentos fallidos. Espera ${retryAfterS} segundos y vuelve a intentarlo.`,
  });
}

function queryParam(url: URL, name: string): string | undefined {
  const value = url.searchParams.get(name);
  return value === null ? undefined : value;
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function matchApiRoute(pathname: string): ApiRoute | null {
  switch (pathname) {
    case '/api/goals':
      return { method: 'GET', kind: 'goals' };
    case '/api/routines':
      return { method: 'GET', kind: 'routines' };
    case '/api/programado':
      return { method: 'GET', kind: 'programado' };
    case '/api/actividad':
      return { method: 'GET', kind: 'actividad' };
    case '/api/multimodal':
      return { method: 'GET', kind: 'multimodal' };
    case '/api/encargos/recibo':
      return { method: 'POST', kind: 'reciboLocal' };
    case '/api/seguimiento':
      return { method: 'GET', kind: 'seguimiento' };
    case '/api/tareas':
      return { method: 'GET', kind: 'tareas' };
    case '/api/repartos':
      return { method: 'GET', kind: 'repartos' };
    case '/api/paginas':
      return { method: 'GET', kind: 'paginas' };
    case '/api/expertos':
      return { method: 'GET', kind: 'expertos' };
    case '/api/funciones':
      return { method: 'GET', kind: 'funciones' };
    case '/api/uso':
      return { method: 'GET', kind: 'uso' };
    case '/api/contexto':
      return { method: 'GET', kind: 'contexto' };
    case '/api/mapa-memoria':
      return { method: 'GET', kind: 'mapaMemoria' };
    case '/api/status':
      return { method: 'GET', kind: 'status' };
    case '/api/sessions':
      return { method: 'GET', kind: 'sessions' };
    case '/api/memory':
      return { method: 'GET', kind: 'memory' };
    case '/api/memory/scopes':
      return { method: 'GET', kind: 'memoryScopes' };
    case '/api/audit/verify':
      return { method: 'GET', kind: 'audit' };
    case '/api/approvals':
      return { method: 'GET', kind: 'approvals' };
    case '/api/chat':
      return { method: 'POST', kind: 'chat' };
    case '/api/chat/stream':
      return { method: 'POST', kind: 'chatStream' };
    case '/api/stardive':
      return { method: 'GET', kind: 'stardive' };
    case '/api/atajo':
      return { method: 'POST', kind: 'atajo' };
    case '/api/atajo/resultado':
      return { method: 'POST', kind: 'atajoResultado' };
    case '/api/atajo/ordenes':
      return { method: 'GET', kind: 'atajoOrdenes' };
    case '/api/atajo/lugar':
      return { method: 'POST', kind: 'atajoLugar' };
    case '/api/atajo/resumen':
      return { method: 'POST', kind: 'atajoResumen' };
    case '/api/atajo/datos':
      return { method: 'POST', kind: 'atajoDatos' };
    case '/api/chat/retry':
      return { method: 'POST', kind: 'chatRetry' };
    case '/api/modelo':
      return { method: 'POST', kind: 'modelo' };
    case '/api/clave':
      return { method: 'POST', kind: 'clave' };
    case '/api/miniapp':
      return { method: 'POST', kind: 'miniapp' };
    case '/api/sesion':
      // POST canjea el token por cookie; DELETE cierra la sesión. El método
      // exacto se comprueba en handleRequest (la ruta admite los dos).
      return { method: 'POST', kind: 'sesion' };
    case '/api/voz':
      return { method: 'POST', kind: 'voz' };
    case '/api/voz/live/sesion':
      return { method: 'POST', kind: 'vozLiveSesion' };
    case '/api/canvas':
      return { method: 'GET', kind: 'canvas' };
    case '/api/canvas/action':
      return { method: 'POST', kind: 'canvasAccion' };
    case '/api/voz/resto':
      return { method: 'GET', kind: 'vozResto' };
    case '/api/creados/fijar':
      return { method: 'POST', kind: 'fijarCreado' };
    case '/api/memory/forget':
      return { method: 'POST', kind: 'memoryForget' };
    case '/api/memory/edit':
      return { method: 'POST', kind: 'memoryEdit' };
    case '/api/voz/calentar':
      return { method: 'GET', kind: 'vozCalentar' };
    case '/api/push/clave':
      return { method: 'GET', kind: 'pushClave' };
    case '/api/push/suscripciones':
      return { method: 'GET', kind: 'pushLista' };
    case '/api/push/suscribir':
      return { method: 'POST', kind: 'pushSuscribir' };
    case '/api/push/baja':
      return { method: 'POST', kind: 'pushBaja' };
    case '/api/push/prueba':
      return { method: 'POST', kind: 'pushPrueba' };
    case '/api/push/nativo':
      return { method: 'GET', kind: 'pushNativoEstado' };
    case '/api/push/nativo/registrar':
      return { method: 'POST', kind: 'pushNativoRegistrar' };
    case '/api/push/nativo/baja':
      return { method: 'POST', kind: 'pushNativoBaja' };
    case '/api/privacidad':
      return { method: 'GET', kind: 'privacidadInventario' };
    case '/api/privacidad/salidas':
      return { method: 'GET', kind: 'privacidadSalidas' };
    case '/api/privacidad/exportar':
      return { method: 'POST', kind: 'privacidadExportar' };
    case '/api/privacidad/borrar/confirmar':
      return { method: 'POST', kind: 'privacidadBorrarConfirmar' };
    case '/api/privacidad/borrar':
      return { method: 'POST', kind: 'privacidadBorrar' };
    case '/api/privacidad/aprendizaje':
      return { method: 'POST', kind: 'privacidadAprendizaje' };
    case '/api/privacidad/accesibilidad':
      return { method: 'POST', kind: 'privacidadAccesibilidad' };
    case '/api/privacidad/voz':
      return { method: 'POST', kind: 'privacidadVoz' };
    case '/api/avatar':
      return { method: 'POST', kind: 'avatar' };
    default:
      break;
  }
  const creado = /^\/api\/creados\/([^/]+)$/.exec(pathname);
  if (creado?.[1]) {
    const id = safeDecode(creado[1]);
    return id ? { method: 'GET', kind: 'creado', id } : null;
  }
  // Edición del panel (F1): una meta por su id y una acción; una tarea por su
  // número y una acción. El resto de /api/goals y /api/tareas sigue siendo
  // solo GET (un POST a la colección da 405, como antes).
  const meta = /^\/api\/goals\/([^/]+)\/(pausar|reanudar|cancelar|avance)$/.exec(pathname);
  if (meta?.[1] && meta[2]) {
    const id = safeDecode(meta[1]);
    if (!id) return null;
    const kind =
      meta[2] === 'pausar'
        ? 'goalPausar'
        : meta[2] === 'reanudar'
          ? 'goalReanudar'
          : meta[2] === 'cancelar'
            ? 'goalCancelar'
            : 'goalAvance';
    return { method: 'POST', kind, id };
  }
  const tarea = /^\/api\/tareas\/(\d+)\/(completar|posponer|agente)$/.exec(pathname);
  if (tarea?.[1] && tarea[2]) {
    return {
      method: 'POST',
      kind:
        tarea[2] === 'completar'
          ? 'tareaCompletar'
          : tarea[2] === 'agente'
            ? 'tareaAgente'
            : 'tareaPosponer',
      id: Number(tarea[1]),
    };
  }
  const rutina = /^\/api\/routines\/(pausar|reanudar)$/.exec(pathname);
  if (rutina?.[1]) {
    return { method: 'POST', kind: rutina[1] === 'pausar' ? 'rutinaPausar' : 'rutinaReanudar' };
  }
  const pagina = /^\/api\/paginas\/([^/]+)$/.exec(pathname);
  if (pagina?.[1]) {
    const id = safeDecode(pagina[1]);
    return id ? { method: 'GET', kind: 'pagina', id } : null;
  }
  const match = /^\/api\/approvals\/([^/]+)$/.exec(pathname);
  if (!match?.[1]) return null;
  const id = safeDecode(match[1]);
  if (!id) return null;
  return { method: 'POST', kind: 'approval', id };
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Cuerpo demasiado grande');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON inválido');
  }
  if (!isRecord(parsed)) throw new HttpError(400, 'Se esperaba un objeto JSON');
  return parsed;
}

/**
 * Una edición del panel (F1): apagada por defecto (PA_PANEL_EDIT=1), sin
 * cablear 503, y cada cambio que sale bien queda en el ledger. El resultado
 * que no fue bien trae su propio estado (404 ajeno o inexistente, 409
 * conflicto o doble toque sin confirmar). El registro nunca tira un cambio
 * que ya salió bien.
 */
async function aplicarEdicionPanel(
  deps: WebUiDeps,
  run: (() => PanelEditResultado | Promise<PanelEditResultado>) | undefined,
  auditAction: string,
  auditTarget: string,
): Promise<{ ok: boolean; mensaje: string }> {
  if (deps.panelEdit !== true) {
    throw new HttpError(403, 'La edición desde el panel está apagada (PA_PANEL_EDIT=1).');
  }
  if (!run) throw new HttpError(503, 'La edición desde el panel no está disponible.');
  const r = await run();
  if (!r.ok) throw new HttpError(r.estado ?? 409, r.mensaje);
  try {
    deps.panelAudit?.(auditAction, auditTarget, r.mensaje);
  } catch {
    // El registro nunca tira un cambio que ya salió bien.
  }
  return { ok: true, mensaje: r.mensaje };
}

async function respondApi(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WebUiDeps,
  route: ApiRoute,
  url: URL,
  estado: EstadoSeguridad,
): Promise<void> {
  // Antes de leer el cuerpo: /stop puede llegar en plena subida de la nota.
  const corte =
    route.kind === 'voz' || route.kind === 'reciboLocal'
      ? corteDeVoz(res)
      : deps.registrarTurno &&
          (route.kind === 'chat' || route.kind === 'chatRetry' || route.kind === 'chatStream')
        ? new AbortController()
        : route.kind === 'chatStream'
          ? corteDeVoz(res)
          : undefined;
  const liberar = corte && deps.registrarTurno?.(corte);
  if (route.kind === 'chatStream' && deps.registrarTurno && corte) {
    res.once('close', () => {
      if (!res.writableEnded) corte.abort();
    });
  }
  // Solo los tres recursos del panel que componen este intercambio.
  const valor = req.headers['x-asistenta-vista'];
  const pestana = typeof valor === 'string' && /^[a-f0-9]{32}$/.test(valor) ? valor : undefined;
  let restoId: string | undefined;
  let payload: unknown;
  try {
    const body = route.method === 'POST' && route.kind !== 'voz' ? await readJsonBody(req) : {};
    if (route.kind !== 'voz' && corte?.signal.aborted) {
      sendJson(res, 200, DETENIDO);
      return;
    }
    switch (route.kind) {
      case 'goals':
        if (!deps.goals) throw new HttpError(503, 'Objetivos no disponibles');
        payload = await deps.goals();
        if (payload === null) throw new HttpError(503, 'Objetivos aún no disponibles');
        break;
      case 'routines':
        payload = deps.routines ? await deps.routines() : null;
        if (payload === null || payload === undefined)
          throw new HttpError(503, 'Rutinas aún no disponibles');
        break;
      case 'programado':
        payload = deps.programado ? await deps.programado() : null;
        if (payload === null || payload === undefined)
          throw new HttpError(503, 'Lo programado aún no está disponible');
        break;
      case 'actividad': {
        if (!deps.actividad) throw new HttpError(503, 'Actividad aún no disponible');
        const verdict = queryParam(url, 'verdict');
        if (verdict !== undefined && verdict !== 'allow' && verdict !== 'deny') {
          throw new HttpError(400, 'verdict debe ser allow o deny');
        }
        const tool = queryParam(url, 'tool');
        if (tool !== undefined && !/^[\w.:-]{1,64}$/.test(tool)) {
          throw new HttpError(400, 'tool no válida');
        }
        const limitRaw = queryParam(url, 'limit');
        if (limitRaw !== undefined && !/^\d{1,3}$/.test(limitRaw)) {
          throw new HttpError(400, 'limit no válido');
        }
        payload = await deps.actividad({
          ...(tool ? { tool } : {}),
          ...(verdict ? { verdict } : {}),
          ...(limitRaw ? { limit: Number(limitRaw) } : {}),
        });
        break;
      }
      case 'multimodal': {
        if (!deps.multimodal) throw new HttpError(503, 'Dashboard multimodal aún no disponible');
        payload = await deps.multimodal();
        if (payload === null || payload === undefined)
          throw new HttpError(503, 'Dashboard multimodal aún no disponible');
        break;
      }
      case 'tareas':
        payload = deps.tareas ? await deps.tareas(url.search ? undefined : pestana) : null;
        if (queryParam(url, 'vista') === 'resumen') payload = resumenTareasPanel(payload);
        if (payload === null || payload === undefined)
          throw new HttpError(503, 'Tareas aún no disponibles');
        break;
      case 'seguimiento': {
        const vista = queryParam(url, 'vista');
        if (vista !== undefined && vista !== 'ultimo-encargo')
          throw new HttpError(400, 'Vista de Seguimiento no válida');
        const datos = deps.seguimiento ? await deps.seguimiento(vista) : null;
        if (datos === null || datos === undefined)
          throw new HttpError(503, 'Seguimiento aún no disponible');
        if (vista === 'ultimo-encargo') {
          if (!isRecord(datos) || typeof datos.text !== 'string')
            throw new HttpError(503, 'Estado del último encargo no disponible');
          payload = { text: datos.text };
        } else payload = datos;
        break;
      }
      case 'reciboLocal': {
        if (!corte || !deps.registrarTurno || !pestana || url.search || !esSolicitudLocal(body))
          throw new HttpError(409, 'No se puede comprobar este recibo local.');
        const r = deps.reciboLocal?.(pestana, body, corte.signal);
        if (!r || (r.estado !== 'pendiente' && r.estado !== 'verificado'))
          throw new HttpError(409, 'No se puede comprobar este recibo local.');
        payload = { estado: r.estado };
        break;
      }
      case 'repartos':
        payload = deps.repartos ? await deps.repartos() : null;
        if (payload === null || payload === undefined)
          throw new HttpError(503, 'Paquetes aún no disponibles');
        break;
      case 'creado': {
        // Bytes tal cual, siempre como descarga (nunca se pinta en el panel).
        const f = deps.creado ? deps.creado(route.id) : null;
        if (!f) throw new HttpError(404, 'Archivo no encontrado');
        res.statusCode = 200;
        res.setHeader('Content-Type', f.mime);
        res.setHeader('Content-Length', f.bytes.length);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${f.nombre.replace(/[^A-Za-z0-9._-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.nombre)}`,
        );
        res.setHeader('Cache-Control', 'no-store');
        res.end(f.bytes);
        return;
      }
      case 'paginas':
        payload = deps.paginas ? await deps.paginas() : null;
        if (payload === null || payload === undefined)
          throw new HttpError(503, 'Páginas aún no disponibles');
        break;
      case 'expertos':
        payload = deps.expertos ? await deps.expertos() : null;
        if (payload === null || payload === undefined)
          throw new HttpError(503, 'Apuntes aún no disponibles');
        break;
      case 'pagina':
        if (!deps.pagina) throw new HttpError(503, 'Páginas aún no disponibles');
        payload = await deps.pagina(route.id);
        if (payload === null || payload === undefined)
          throw new HttpError(404, 'Esa página ya no existe');
        break;
      case 'funciones':
        payload = panelFunciones();
        break;
      case 'uso':
        payload = deps.uso ? await deps.uso() : null;
        if (payload === null || payload === undefined)
          throw new HttpError(503, 'Uso aún no disponible');
        break;
      case 'contexto':
        payload = deps.contexto ? await deps.contexto() : null;
        if (payload === null || payload === undefined)
          throw new HttpError(503, 'Contexto aún no disponible');
        break;
      case 'mapaMemoria':
        payload = deps.mapaMemoria ? await deps.mapaMemoria(queryParam(url, 'scope')) : null;
        if (payload === null || payload === undefined)
          throw new HttpError(503, 'Mapa de memoria aún no disponible');
        break;
      case 'status':
        payload = await deps.status();
        break;
      case 'sessions':
        payload = await deps.sessions(queryParam(url, 'q'));
        break;
      case 'memory':
        payload = await deps.memory(queryParam(url, 'scope'));
        break;
      case 'memoryScopes':
        if (!deps.memoryScopes) throw new HttpError(503, 'Ámbitos de memoria no disponibles');
        payload = await deps.memoryScopes();
        if (deps.memoryDefaultScope) {
          const porDefecto = deps.memoryDefaultScope();
          if (porDefecto) payload = { ambitos: payload, porDefecto };
        }
        break;
      case 'audit':
        payload = await deps.auditVerify();
        break;
      case 'approvals':
        if (!deps.approvals) throw new HttpError(503, 'Aprobaciones no disponibles');
        payload = await deps.approvals();
        break;
      case 'chat': {
        const text = body.text;
        if (typeof text !== 'string' || text.trim().length === 0) {
          throw new HttpError(400, 'Falta el texto del mensaje');
        }
        if (!deps.chat) throw new HttpError(503, 'Chat no disponible');
        // Cuánto tarda cada turno del panel: un «Pensando…» de 2 min se ve en el log.
        const tChat = Date.now();
        let answer: Awaited<ReturnType<NonNullable<WebUiDeps['chat']>>>;
        try {
          answer = corte
            ? await hastaCorte(
                deps.chat(text, { signal: corte.signal, ...(pestana ? { pestana } : {}) }),
                corte.signal,
              )
            : await deps.chat(text);
        } catch (error) {
          log.warn('panel chat: falló', { ms: Date.now() - tChat });
          throw error;
        }
        log.info('panel chat: tiempos', { ms: Date.now() - tChat });
        if (!isRecord(answer) || typeof answer.text !== 'string') {
          throw new Error('deps.chat devolvio una respuesta invalida');
        }
        payload = panelReply(answer);
        break;
      }
      case 'chatStream': {
        const text = body.text;
        if (typeof text !== 'string' || text.trim().length === 0) {
          throw new HttpError(400, 'Falta el texto del mensaje');
        }
        if (!deps.chat) throw new HttpError(503, 'Chat no disponible');
        const sessionKey =
          typeof body.sessionKey === 'string' && body.sessionKey.trim().length > 0
            ? body.sessionKey.trim()
            : undefined;
        res.writeHead(200, {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.flushHeaders?.();
        const tChat = Date.now();
        const escribir = (obj: Record<string, unknown>): void => {
          if (!res.destroyed && !res.writableEnded) {
            res.write(`${JSON.stringify(obj)}\n`);
          }
        };
        try {
          const opts = {
            ...(pestana ? { pestana } : {}),
            ...(sessionKey ? { sessionKey } : {}),
            ...(corte ? { signal: corte.signal } : {}),
            onDelta: (delta: string) => {
              if (delta && !corte?.signal.aborted) {
                escribir({ type: 'delta', delta });
              }
            },
          };
          const call = deps.chat(text, opts);
          const answer = corte ? await hastaCorte(call, corte.signal) : await call;
          log.info('panel chat stream: tiempos', { ms: Date.now() - tChat });
          if (corte?.signal.aborted) {
            escribir({ type: 'done', ...DETENIDO });
          } else if (!isRecord(answer) || typeof answer.text !== 'string') {
            escribir({ type: 'error', error: 'deps.chat devolvio una respuesta invalida' });
          } else {
            escribir({ type: 'done', ...panelReply(answer) });
          }
        } catch (error) {
          log.warn('panel chat stream: falló', {
            ms: Date.now() - tChat,
            error: describeError(error),
          });
          escribir({
            type: 'error',
            error:
              error instanceof HttpError ? error.message : describeError(error) || 'Error interno',
          });
        } finally {
          if (!res.destroyed && !res.writableEnded) {
            res.end();
          }
        }
        return;
      }
      case 'stardive': {
        payload = deps.stardiveStatus
          ? await deps.stardiveStatus(corte?.signal)
          : await probeStardiveStatus(corte?.signal);
        break;
      }
      case 'vozLiveSesion': {
        if (!vozLiveActivo(deps) || !deps.chat) {
          throw new HttpError(
            503,
            'La voz en vivo está apagada (PA_VOZ_LIVE=1 en el PC y reinicia Asistenta).',
          );
        }
        payload = sesionesVozLive.emitir();
        break;
      }
      case 'canvas': {
        if (!deps.canvas) throw new HttpError(503, 'Canvas aún no disponible en el panel');
        payload = { state: deps.canvas.estado(queryParam(url, 'sessionKey') ?? 'agent:main:main') };
        break;
      }
      case 'canvasAccion': {
        if (!deps.canvas) throw new HttpError(503, 'Canvas aún no disponible en el panel');
        try {
          payload = await deps.canvas.accion(body);
        } catch (error) {
          throw new HttpError(
            400,
            error instanceof Error ? error.message : 'Acción Canvas no válida',
          );
        }
        break;
      }
      case 'vozCalentar': {
        // Con /voz abierta, la página lo pide cada 2 min: whisper no se suelta de memoria.
        try {
          deps.prewarm?.();
        } catch {
          // Calentar es opcional.
        }
        payload = { ok: true };
        break;
      }
      case 'vozResto': {
        const audio = await tomarResto(url.searchParams.get('id') ?? '', corteDeVoz(res).signal);
        if (res.destroyed) return;
        if (!audio) throw new HttpError(404, 'Ese audio ya no está');
        payload = audio;
        break;
      }
      case 'voz': {
        if (!deps.transcribe || !deps.chat) throw new HttpError(503, 'La voz no está disponible');
        const mime = String(req.headers['content-type'] ?? '')
          .split(';')[0]
          ?.trim()
          .toLowerCase();
        if (!mime?.startsWith('audio/')) throw new HttpError(415, 'Eso no es audio');
        // Mismo reloj monotónico durante todo el POST, sin mezclarlo con el del móvil.
        const ahora = () => Math.floor(performance.now());
        const inicio = ahora();
        const audio = await readRawBody(req, MAX_VOICE_BYTES);
        if (audio.length === 0) throw new HttpError(400, 'No ha llegado audio');
        const medidas = { inicio, recibirMs: ahora() - inicio };
        const chat = deps.chat;
        const vozDeps: VozTurnoDeps = {
          corte,
          transcribe: deps.transcribe,
          ahora,
          chat: (t, o) => chat(t, o),
          ...(deps.speak ? { speak: deps.speak } : {}),
        };
        // Modo flujo (la página /voz): una línea JSON por evento, cada frase con su voz
        // en cuanto está, para que el móvil empiece a hablar mientras el PC piensa.
        if (String(req.headers.accept ?? '').includes('application/x-ndjson')) {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.flushHeaders?.();
          let enviado = false;
          const emit = (e: EventoVoz): void => {
            if (enviado || res.destroyed || res.writableEnded || corte?.signal.aborted) return;
            if (e.tipo === 'fin') {
              enviado = true;
              restoId = e.pendiente;
            }
            const linea =
              e.tipo === 'fin'
                ? (() => {
                    const { respuesta, ...resto } = e;
                    return { ...resto, ...(respuesta ? panelReply(respuesta) : {}), text: e.text };
                  })()
                : e;
            res.write(`${JSON.stringify(linea)}\n`);
          };
          try {
            await turnoVoz(audio, mime, vozDeps, emit, medidas, 'flujo');
          } catch (err) {
            log.warn('voz movil: el turno se cortó', { err: describeError(err) });
            emit({
              tipo: 'fin',
              oido: '',
              text: PERDONA_PENSAR,
              fallo: 'pensar',
              tiempos: {
                recibirMs: medidas.recibirMs,
                oirMs: 0,
                transcripcionMs: null,
                pensarMs: 0,
                primeraVozMs: 0,
                primerAudioPcMs: null,
                vozMs: 0,
                totalMs: ahora() - inicio,
                rapida: false,
              },
            });
          }
          if (!res.destroyed) {
            if (!enviado && corte?.signal.aborted)
              res.write(`${JSON.stringify({ tipo: 'fin', ...DETENIDO })}\n`);
            res.end();
          }
          return;
        }
        // JSON de siempre: la primera frase con su audio y el resto en /api/voz/resto.
        let primera: FraseVoz | undefined;
        let fin: Extract<EventoVoz, { tipo: 'fin' }> | undefined;
        await turnoVoz(
          audio,
          mime,
          vozDeps,
          (e) => {
            if (e.tipo === 'frase' && !primera) primera = e;
            if (e.tipo === 'fin') fin = e;
          },
          medidas,
          'json',
        );
        if (res.destroyed) return;
        if (corte?.signal.aborted) {
          payload = DETENIDO;
          break;
        }
        if (!fin) throw new Error('el turno de voz no terminó');
        restoId =
          fin.pendiente ??
          (typeof fin.respuesta?.audioResto === 'string' ? fin.respuesta.audioResto : undefined);
        const respuesta: Record<string, unknown> = {
          oido: fin.oido,
          ...(fin.respuesta ? panelReply(fin.respuesta) : {}),
          text: fin.text,
        };
        if (fin.respuesta && typeof fin.respuesta.audioResto === 'string') {
          respuesta.audioResto = fin.respuesta.audioResto;
        }
        if (primera?.audio) respuesta.audio = primera.audio;
        if (fin.fallo) respuesta.fallo = fin.fallo;
        if (fin.pendiente) respuesta.pendiente = fin.pendiente;
        respuesta.tiempos = fin.tiempos;
        payload = respuesta;
        break;
      }
      case 'sesion': {
        // Intercambio: el token maestro se presenta una vez (en el cuerpo,
        // desde el fragmento/formulario, o como Bearer) y sale una cookie de
        // sesión HttpOnly. El token no vuelve en la respuesta ni se guarda
        // en el navegador. El bloqueo por IP ya se comprobó en handleRequest.
        const presentado =
          typeof body.token === 'string' && body.token.trim() !== ''
            ? body.token.trim()
            : extractBearer(req);
        if (!presentado || !tokenMatches(presentado, deps.token)) {
          const retry = estado.limiteIntercambio.registrarFallo(ipDe(req));
          if (retry !== null) {
            res.setHeader('Retry-After', String(retry));
            auditarRechazo(deps, estado, req, '/api/sesion', 429);
            throw new HttpError(
              429,
              `Demasiados intentos fallidos. Espera ${retry} segundos y vuelve a intentarlo.`,
            );
          }
          auditarRechazo(deps, estado, req, '/api/sesion', 401);
          throw new HttpError(401, 'El token no coincide con el del panel (PA_WEB_TOKEN).');
        }
        estado.limiteIntercambio.limpiar(ipDe(req));
        res.setHeader(
          'Set-Cookie',
          cookieSesion(estado.sesiones.crear(), { secure: peticionSegura(req) }),
        );
        payload = { ok: true };
        break;
      }
      case 'sesionCerrar': {
        estado.sesiones.revocar(req.headers.cookie);
        res.setHeader('Set-Cookie', cookieSesionBorrada({ secure: peticionSegura(req) }));
        payload = { ok: true };
        break;
      }
      case 'miniapp': {
        if (!deps.miniApp) throw new HttpError(503, 'La Mini App no está disponible');
        const initData = body.initData;
        if (typeof initData !== 'string' || !(await deps.miniApp(initData))) {
          const retry = estado.limiteIntercambio.registrarFallo(ipDe(req));
          if (retry !== null) {
            res.setHeader('Retry-After', String(retry));
            auditarRechazo(deps, estado, req, '/api/miniapp', 429);
            throw new HttpError(
              429,
              `Demasiados intentos fallidos. Espera ${retry} segundos y vuelve a intentarlo.`,
            );
          }
          auditarRechazo(deps, estado, req, '/api/miniapp', 401);
          throw new HttpError(
            401,
            'Telegram no ha confirmado que seas tú. Ábrelo desde tu chat con el bot.',
          );
        }
        estado.limiteIntercambio.limpiar(ipDe(req));
        // Cookie de sesión, nunca el token. Enmarcada por Telegram Web
        // (cross-site) Strict no viajaría: None+Secure, con la cabecera
        // anti-CSRF como defensa en las mutaciones (ver sesion.ts).
        res.setHeader(
          'Set-Cookie',
          cookieSesion(estado.sesiones.crear(), {
            secure: peticionSegura(req),
            crossSite: body.enmarcado === true && peticionSegura(req),
          }),
        );
        payload = { ok: true };
        break;
      }
      case 'chatRetry': {
        if (!deps.retry) throw new HttpError(503, 'Reintentar no disponible');
        if (!esReciboPanel(body.recibo)) {
          throw new HttpError(
            409,
            'El intento no se puede identificar. No he repetido el mensaje.',
          );
        }
        const answer = corte
          ? await hastaCorte(deps.retry(corte.signal, body.recibo), corte.signal)
          : await deps.retry(undefined, body.recibo);
        if (answer === null)
          throw new HttpError(409, 'Ese intento ya no está disponible. No se repitió el mensaje.');
        if (answer === 'con-fotos') {
          throw new HttpError(
            409,
            'Tu último mensaje llevaba fotos y el panel no puede repetirlo. Mándamelo otra vez por Telegram, con las fotos.',
          );
        }
        if (!isRecord(answer) || typeof answer.text !== 'string')
          throw new Error('deps.retry devolvio una respuesta invalida');
        // Lo mismo que /api/chat: un turno repetido también trae sus capturas y archivos.
        payload = panelReply(answer);
        break;
      }
      case 'fijarCreado': {
        const id = body.id;
        if (typeof id !== 'string' || !id || id.length > 200)
          throw new HttpError(400, 'Falta el id');
        if (typeof body.fijar !== 'boolean') throw new HttpError(400, 'Falta «fijar»');
        if (!deps.fijarCreado) throw new HttpError(503, 'Fijar archivos no disponible');
        const r = await deps.fijarCreado(id, body.fijar);
        if (!r.ok) throw new HttpError(404, r.mensaje);
        payload = r;
        break;
      }
      case 'memoryForget':
      case 'memoryEdit': {
        const id = body.id;
        if (!idMemoriaValido(id)) throw new HttpError(400, 'Falta el id del recuerdo');
        const scope = typeof body.scope === 'string' && body.scope.trim() ? body.scope : undefined;
        let r: MemoriaPanelResultado;
        if (route.kind === 'memoryForget') {
          if (!deps.memoryForget) throw new HttpError(503, 'Olvidar recuerdos no disponible');
          r = await deps.memoryForget(id, scope);
        } else {
          if (typeof body.text !== 'string') throw new HttpError(400, 'Falta el texto');
          if (!deps.memoryEdit) throw new HttpError(503, 'Corregir recuerdos no disponible');
          r = await deps.memoryEdit(id, body.text, scope);
        }
        if (!r.ok) throw new HttpError(r.estado ?? 400, r.mensaje);
        payload = r;
        break;
      }
      case 'goalPausar':
      case 'goalReanudar':
      case 'goalCancelar':
      case 'goalAvance': {
        const accion =
          route.kind === 'goalPausar'
            ? 'pausar'
            : route.kind === 'goalReanudar'
              ? 'reanudar'
              : route.kind === 'goalCancelar'
                ? 'cancelar'
                : 'avance';
        const paso = body.paso;
        if (route.kind === 'goalAvance' && (typeof paso !== 'number' || !Number.isInteger(paso))) {
          throw new HttpError(400, 'Falta el número del paso');
        }
        const goalPanel = deps.goalPanel;
        payload = await aplicarEdicionPanel(
          deps,
          goalPanel
            ? () =>
                goalPanel(route.id, accion, {
                  ...(route.kind === 'goalAvance' && typeof paso === 'number' ? { paso } : {}),
                  ...(route.kind === 'goalCancelar'
                    ? { confirmado: body.confirmado === true }
                    : {}),
                })
            : undefined,
          `panel:meta:${accion}`,
          route.id,
        );
        break;
      }
      case 'tareaCompletar':
      case 'tareaPosponer':
      case 'tareaAgente': {
        const accion =
          route.kind === 'tareaCompletar'
            ? 'completar'
            : route.kind === 'tareaAgente'
              ? 'agente'
              : 'posponer';
        const taskPanel = deps.taskPanel;
        payload = await aplicarEdicionPanel(
          deps,
          taskPanel ? () => taskPanel(route.id, accion) : undefined,
          `panel:tarea:${accion}`,
          `tarea:${route.id}`,
        );
        break;
      }
      case 'rutinaPausar':
      case 'rutinaReanudar': {
        const nombre = body.nombre;
        if (typeof nombre !== 'string' || !nombre.trim()) {
          throw new HttpError(400, 'Falta el nombre de la rutina');
        }
        const accion = route.kind === 'rutinaPausar' ? 'pausar' : 'reanudar';
        const routinePanel = deps.routinePanel;
        payload = await aplicarEdicionPanel(
          deps,
          routinePanel ? () => routinePanel(nombre, accion) : undefined,
          `panel:rutina:${accion}`,
          `rutina:${nombre}`,
        );
        break;
      }
      case 'modelo': {
        const model = body.model;
        if (typeof model !== 'string' || model.trim().length === 0) {
          throw new HttpError(400, 'Falta el modelo');
        }
        if (!deps.setModelo) throw new HttpError(503, 'Cambio de modelo no disponible');
        const result = await deps.setModelo(model.trim());
        if (!isRecord(result) || typeof result.mensaje !== 'string') {
          throw new Error('deps.setModelo devolvió una respuesta inválida');
        }
        if (result.ok !== true) throw new HttpError(400, result.mensaje);
        payload = result;
        break;
      }
      case 'clave': {
        const clave = body.clave;
        if (typeof clave !== 'string' || clave.trim().length === 0) {
          throw new HttpError(400, 'Falta la clave');
        }
        if (!deps.setClave) throw new HttpError(503, 'Guardado de clave no disponible');
        const result = await deps.setClave(clave);
        if (!isRecord(result) || typeof result.mensaje !== 'string') {
          throw new Error('deps.setClave devolvió una respuesta inválida');
        }
        if (result.ok !== true) throw new HttpError(400, result.mensaje);
        // Nunca devolver la clave: solo el mensaje para el usuario.
        payload = { ok: true, mensaje: result.mensaje };
        break;
      }
      case 'pushClave': {
        const push = servicioPush(deps);
        payload = { activo: push.activo(), clavePublica: push.clavePublica() };
        break;
      }
      case 'pushLista': {
        const push = servicioPush(deps);
        payload = { activo: push.activo(), suscripciones: push.listar() };
        break;
      }
      case 'pushSuscribir': {
        const push = servicioPush(deps);
        if (!push.activo())
          throw new HttpError(
            403,
            'Los avisos push están apagados (PA_PUSH=0 en el .env del PC; quítalo para encenderlos).',
          );
        const etiqueta = typeof body.etiqueta === 'string' ? body.etiqueta : '';
        const r = push.suscribir(body.suscripcion, etiqueta);
        if (!r.ok) throw new HttpError(400, r.error ?? 'Suscripción no válida.');
        payload = { ok: true, id: r.id };
        break;
      }
      case 'pushBaja': {
        const push = servicioPush(deps);
        payload = { ok: true, baja: push.baja(body.endpoint) };
        break;
      }
      case 'pushPrueba': {
        const push = servicioPush(deps);
        if (!push.activo())
          throw new HttpError(
            403,
            'Los avisos push están apagados (PA_PUSH=0 en el .env del PC; quítalo para encenderlos).',
          );
        const r = await push.enviar({
          titulo: 'Asistenta',
          cuerpo: 'Aviso de prueba: los avisos push llegan a este dispositivo.',
          url: '/',
          tag: 'prueba',
        });
        payload = { ok: r.enviadas > 0, ...r };
        break;
      }
      case 'pushNativoEstado': {
        payload = servicioPushNativo(deps).estado();
        break;
      }
      case 'pushNativoRegistrar': {
        const nativo = servicioPushNativo(deps);
        if (!nativo.activo())
          throw new HttpError(
            403,
            'El push nativo está apagado (pon PA_PUSH_NATIVO=1 en el .env del PC).',
          );
        const etiqueta = typeof body.etiqueta === 'string' ? body.etiqueta : '';
        const r = nativo.registrar(body.dispositivo, etiqueta);
        if (!r.ok) throw new HttpError(400, r.error ?? 'Dispositivo no válido.');
        payload = { ok: true };
        break;
      }
      case 'pushNativoBaja': {
        payload = { ok: true, baja: servicioPushNativo(deps).baja(body.dispositivo) };
        break;
      }
      case 'privacidadInventario': {
        payload = controlDatos(deps).inventario();
        break;
      }
      case 'privacidadSalidas': {
        payload = declaracionSalidas(
          deps.proveedorModelo ? { proveedorModelo: deps.proveedorModelo } : undefined,
        );
        break;
      }
      case 'privacidadExportar': {
        const alcance = typeof body.alcance === 'string' ? body.alcance : 'todo';
        try {
          payload = controlDatos(deps).exportar(alcance);
        } catch (error) {
          throw new HttpError(400, describeError(error));
        }
        deps.panelAudit?.('panel:privacidad:exportar', alcance);
        break;
      }
      case 'privacidadBorrarConfirmar': {
        const alcance = typeof body.alcance === 'string' ? body.alcance : '';
        try {
          payload = controlDatos(deps).pedirConfirmacionBorrado(alcance);
        } catch (error) {
          throw new HttpError(400, describeError(error));
        }
        break;
      }
      case 'privacidadBorrar': {
        const token = typeof body.token === 'string' ? body.token : '';
        const palabra = typeof body.palabra === 'string' ? body.palabra : '';
        const resultado = controlDatos(deps).ejecutarBorrado(token, palabra);
        if (!resultado.ok && resultado.borradas.length === 0) {
          throw new HttpError(409, resultado.mensaje);
        }
        deps.panelAudit?.(
          'panel:privacidad:borrar',
          resultado.borradas.map((b) => b.id).join(','),
          resultado.mensaje,
        );
        payload = resultado;
        break;
      }
      case 'privacidadAprendizaje': {
        if (typeof body.pausar !== 'boolean') {
          throw new HttpError(400, 'Falta pausar (true o false)');
        }
        payload = controlDatos(deps).pausarAprendizaje(body.pausar);
        deps.panelAudit?.('panel:privacidad:aprendizaje', body.pausar ? 'pausa' : 'reanuda');
        break;
      }
      case 'privacidadAccesibilidad': {
        payload = { accesibilidad: controlDatos(deps).guardarPreferenciasAccesibilidad(body) };
        break;
      }
      case 'avatar': {
        // La elección del cliente se persiste en el servidor (con token, como
        // toda /api): manifest/PNG/título la siguen desde avatar.json.
        payload = { ok: true, avatar: avatarDe(deps).guardar(body) };
        break;
      }
      case 'privacidadVoz': {
        // Voz como alternativa completa: la misma frase que dirías en /voz
        // ejecuta lo mismo que los botones, y responde texto para leer.
        const texto = typeof body.texto === 'string' ? body.texto : '';
        const accion = interpretarComandoPrivacidad(texto);
        if (!accion) throw new HttpError(400, 'No es un comando de privacidad que conozca.');
        const control = controlDatos(deps);
        if (accion.tipo === 'inventario') {
          payload = { texto: resumenInventarioParaVoz(control.inventario()) };
        } else if (accion.tipo === 'salidas') {
          payload = {
            texto: resumenSalidasParaVoz(
              declaracionSalidas(
                deps.proveedorModelo ? { proveedorModelo: deps.proveedorModelo } : undefined,
              ),
            ),
          };
        } else if (accion.tipo === 'pausar-aprendizaje') {
          payload = { texto: control.pausarAprendizaje(accion.pausar).mensaje };
        } else if (accion.tipo === 'accesibilidad') {
          control.guardarPreferenciasAccesibilidad({ [accion.ajuste]: accion.valor });
          payload = { texto: 'Preferencia de accesibilidad guardada.' };
        } else if (accion.tipo === 'exportar') {
          const exportacion = control.exportar(accion.alcance);
          payload = {
            texto: `Exportación lista: ${exportacion.ficheros} ficheros en ${exportacion.nombreFichero}.`,
            ...exportacion,
          };
        } else {
          const confirmacion = control.pedirConfirmacionBorrado(accion.alcance);
          payload = { texto: confirmacion.frase, ...confirmacion };
        }
        break;
      }
      case 'approval': {
        const decision = body.decision;
        if (typeof decision !== 'string' || !DECISIONS.has(decision as ApprovalDecision)) {
          throw new HttpError(400, 'Decisión inválida');
        }
        if (!deps.approve) throw new HttpError(503, 'Aprobaciones no disponibles');
        // Lo que pide un especialista solo admite «una vez» o «denegar»: un «Siempre»
        // o «Por ahora» (un cliente viejo, una llamada a mano) no la resuelve, pero
        // tampoco es que ya no esté pendiente: se dice qué vale.
        if (
          (decision === 'always' || decision === 'session') &&
          deps.approvals &&
          isOnceOnly(await deps.approvals(), route.id)
        ) {
          throw new HttpError(409, ONCE_ONLY_MESSAGE);
        }
        const applied = await deps.approve(route.id, decision as ApprovalDecision);
        // Antes respondía { ok: true } aunque la aprobación no existiera o ya
        // hubiera caducado: el usuario creía haber decidido algo que no pasó.
        if (applied === false) throw new HttpError(404, 'La aprobación ya no está pendiente');
        payload = { ok: true };
        break;
      }
    }
  } catch (error) {
    if (error instanceof HttpError) {
      sendJson(res, error.status, { error: error.message });
      return;
    }
    // El cliente recibe un 500 opaco; el detalle solo va al registro local.
    log.warn('webui: fallo una dependencia', {
      ruta: route.kind,
      error: describeError(error),
    });
    sendJson(res, 500, { error: 'Error interno' });
    return;
  } finally {
    if (corte && liberar) liberarTrasResto(restoId, corte, liberar);
  }
  sendJson(res, 200, corte?.signal.aborted ? DETENIDO : payload);
}

const ATAJO_SIN_TOKEN =
  'El token del atajo no coincide con el de Asistenta. Escribe /atajos en Telegram y vuelve a copiarlo.';

/** `POST /api/atajo`: texto plano de ida y vuelta para la app Atajos (src/webui/atajo.ts). */
async function respondAtajo(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WebUiDeps,
): Promise<void> {
  const textPlain = 'text/plain; charset=utf-8';
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 400;
    send(
      res,
      status,
      'No he entendido la petición del atajo: revisa que el cuerpo sea JSON.',
      textPlain,
    );
    return;
  }
  const raw = typeof body.text === 'string' ? body.text.trim() : '';
  if (!raw) {
    send(res, 400, 'No me ha llegado nada. Dímelo otra vez.', textPlain);
    return;
  }
  const chat = deps.chat;
  if (!chat) {
    send(res, 503, 'El chat de Asistenta aún no está listo. Prueba en un momento.', textPlain);
    return;
  }
  const inicio = Date.now();
  const texto = await responderAtajo(raw.slice(0, ATAJO_MAX_TEXTO), atajoModo(body.modo), {
    chat: (t) => chat(t),
    ...(deps.avisarTelegram
      ? { avisar: (t: string) => deps.avisarTelegram?.(t) ?? Promise.resolve() }
      : {}),
    ...(deps.atajoTopeMs !== undefined ? { topeMs: deps.atajoTopeMs } : {}),
  });
  log.info('atajo iPhone: tiempos', { ms: Date.now() - inicio });
  send(res, 200, texto, textPlain);
}

/** `POST /api/atajo/resultado`: el iPhone confirma una orden de Asistenta. */
async function respondAtajoResultado(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WebUiDeps,
): Promise<void> {
  const textPlain = 'text/plain; charset=utf-8';
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 400;
    send(
      res,
      status,
      'No he entendido la respuesta del atajo: el cuerpo debe ser JSON.',
      textPlain,
    );
    return;
  }
  if (!deps.atajoResultado) {
    send(res, 503, 'Las órdenes al iPhone aún no están listas.', textPlain);
    return;
  }
  try {
    const r = await deps.atajoResultado(body);
    send(res, r.status, r.texto, textPlain);
  } catch (error) {
    log.warn('atajo resultado: falló', { error: describeError(error) });
    send(res, 500, 'No he podido apuntar la respuesta.', textPlain);
  }
}

function esRutaAtajo(kind: ApiRoute['kind']): boolean {
  return (
    kind === 'atajo' ||
    kind === 'atajoResultado' ||
    kind === 'atajoOrdenes' ||
    kind === 'atajoLugar' ||
    kind === 'atajoResumen' ||
    kind === 'atajoDatos'
  );
}

/**
 * Las automatizaciones y los datos del iPhone (src/iphone/atajos.ts): mismo token y
 * misma regla que `/api/atajo`, texto plano de vuelta y nunca un error mudo.
 */
async function respondAtajoExtra(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WebUiDeps,
  kind: 'atajoLugar' | 'atajoResumen' | 'atajoDatos',
): Promise<void> {
  const textPlain = 'text/plain; charset=utf-8';
  let body: Record<string, unknown> = {};
  if (kind !== 'atajoResumen') {
    try {
      body = await readJsonBody(req);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 400;
      send(
        res,
        status,
        'No he entendido la petición del atajo: revisa que el cuerpo sea JSON.',
        textPlain,
      );
      return;
    }
  }
  const fn =
    kind === 'atajoLugar'
      ? deps.atajoLugar
      : kind === 'atajoResumen'
        ? deps.atajoResumen
        : deps.atajoDatos;
  if (!fn) {
    send(res, 503, 'Esa parte de Asistenta aún no está lista. Prueba en un momento.', textPlain);
    return;
  }
  try {
    if (kind === 'atajoLugar') {
      const lugar = leerLugar(body);
      if ('error' in lugar) {
        send(res, 400, lugar.error, textPlain);
        return;
      }
      send(res, 200, await (deps.atajoLugar?.(lugar.evento, lugar.sitio) ?? ''), textPlain);
    } else if (kind === 'atajoResumen') {
      send(res, 200, (await deps.atajoResumen?.()) || 'Hoy no tengo nada que contarte.', textPlain);
    } else {
      send(res, 200, (await deps.atajoDatos?.(body)) ?? '', textPlain);
    }
  } catch (err) {
    log.warn('atajo iPhone: falló', { kind, err: String(err) });
    send(res, 200, ATAJO_FALLO, textPlain);
  }
}

/** Dónde vive el dist de /app si nadie lo inyecta (tests) ni lo fija el entorno. */
function defaultAppUiDist(deps: WebUiDeps): string {
  return (
    deps.appUiDist ||
    process.env.PA_APP_UI_DIST?.trim() ||
    join(REPO_DIR, 'vendor', 'openclaw-ui', 'dist')
  );
}

/**
 * /app: la Control UI vendorizada (misma en PC y móvil, PWA instalable).
 * El HTML y los assets son públicos como la página del panel; los datos
 * van por el WebSocket del gateway, que exige el token del panel.
 */
function serveAppUi(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  appUiDist: string,
): void {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    send(res, 404, 'No encontrado', 'text/plain; charset=utf-8');
    return;
  }
  res.setHeader('Content-Security-Policy', APP_CSP);
  if (pathname === `${APP_BASE_PATH}/control-ui-config.json`) {
    res.setHeader('Cache-Control', 'no-cache');
    sendJson(res, 200, {
      basePath: APP_BASE_PATH,
      assistantName: 'Asistenta',
      assistantAvatar: '',
    });
    return;
  }
  if (!appUiBuilt(appUiDist)) {
    res.setHeader('Cache-Control', 'no-store');
    send(
      res,
      503,
      'La interfaz /app aún no está construida en este PC. ' +
        'Ejecuta «npm run app:build» en la carpeta de Asistenta y recarga. ' +
        'El panel de siempre sigue en /.\n',
      'text/plain; charset=utf-8',
    );
    return;
  }
  const file = resolveAppStaticFile(appUiDist, pathname);
  if (!file) {
    send(res, 404, 'No encontrado', 'text/plain; charset=utf-8');
    return;
  }
  const body = readAppStaticFile(file);
  res.statusCode = 200;
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Cache-Control', file.cacheControl);
  res.setHeader('Content-Length', body.length);
  res.end(method === 'HEAD' ? undefined : body);
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: WebUiDeps,
  allowedHosts: readonly string[] = [],
  appUiDist: string = defaultAppUiDist(deps),
  estado: EstadoSeguridad = crearEstadoSeguridad(),
): Promise<void> {
  setBaseHeaders(res);
  const method = req.method ?? 'GET';
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const pathname = url.pathname;
  const apiPath = pathname === '/api' || pathname.startsWith('/api/');

  if (!hostAllowed(req.headers.host, allowedHosts)) {
    res.setHeader('Cache-Control', 'no-store');
    if (apiPath) sendJson(res, 403, { error: 'Host no permitido' });
    else send(res, 403, 'Host no permitido', 'text/plain; charset=utf-8');
    return;
  }

  if (apiPath) {
    res.setHeader('Cache-Control', 'no-store');
    const matched = matchApiRoute(pathname);
    if (!matched) {
      sendJson(res, 404, { error: 'No encontrado' });
      return;
    }
    // /api/sesion admite POST (canje) y DELETE (cerrar sesión).
    const route: ApiRoute =
      matched.kind === 'sesion' && method === 'DELETE'
        ? { method: 'DELETE', kind: 'sesionCerrar' }
        : matched;
    if (method !== route.method) {
      res.setHeader('Allow', route.kind === 'sesion' ? 'POST, DELETE' : route.method);
      sendJson(res, 405, { error: 'Método no permitido' });
      return;
    }
    const ip = ipDe(req);
    // Puertas de entrada sin sesión previa: la firma de Telegram (miniapp) y
    // el canje del token (sesion). Ambas con rate-limit anti fuerza bruta.
    if (route.kind === 'miniapp' || route.kind === 'sesion') {
      const retry = estado.limiteIntercambio.bloqueada(ip);
      if (retry !== null) {
        responder429(req, res, deps, estado, pathname, retry);
        return;
      }
    } else {
      // Navegador: cookie de sesión HttpOnly. Sin navegador (atajos,
      // scripts): Bearer presentado a propósito. El token en la URL
      // (?token=) nunca es una credencial.
      const bearer = extractBearer(req);
      const bearerOk = bearer !== null && tokenMatches(bearer, deps.token);
      const cookieOk = !bearerOk && estado.sesiones.valida(req.headers.cookie);
      if (!bearerOk && !cookieOk) {
        if (bearer !== null) {
          const retry = estado.limiteBearer.registrarFallo(ip);
          if (retry !== null) {
            responder429(req, res, deps, estado, pathname, retry);
            return;
          }
        }
        auditarRechazo(deps, estado, req, pathname, 401);
        res.setHeader('WWW-Authenticate', 'Bearer realm="asistenta"');
        // El atajo lee en voz alta lo que recibe: una frase, no JSON.
        if (esRutaAtajo(route.kind)) send(res, 401, ATAJO_SIN_TOKEN, 'text/plain; charset=utf-8');
        else sendJson(res, 401, { error: 'No autorizado' });
        return;
      }
      // CSRF: una mutación autenticada solo por cookie exige la cabecera
      // propia, que un formulario de otra web no puede poner (SameSite
      // Strict ya corta casi todo; esto cubre la Mini App enmarcada).
      const metodo: string = method;
      if (
        cookieOk &&
        metodo !== 'GET' &&
        metodo !== 'HEAD' &&
        req.headers[CABECERA_PANEL] !== '1'
      ) {
        auditarRechazo(deps, estado, req, pathname, 403);
        sendJson(res, 403, { error: 'Falta la cabecera del panel' });
        return;
      }
    }
    if (route.kind === 'atajo') {
      await respondAtajo(req, res, deps);
      return;
    }
    if (route.kind === 'atajoResultado') {
      await respondAtajoResultado(req, res, deps);
      return;
    }
    if (route.kind === 'atajoOrdenes') {
      // Polling de respaldo: JSON {ordenes:[…]} para que el atajo lo recorra.
      // La autorización (token del panel) ya se comprobó arriba, como en el
      // resto de rutas /api/atajo.
      if (!deps.atajoOrdenes) {
        send(res, 503, 'Las órdenes al iPhone aún no están listas.', 'text/plain; charset=utf-8');
        return;
      }
      try {
        sendJson(res, 200, { ordenes: await deps.atajoOrdenes() });
      } catch (error) {
        log.warn('atajo ordenes: falló', { error: describeError(error) });
        send(res, 500, 'No he podido darte las órdenes pendientes.', 'text/plain; charset=utf-8');
      }
      return;
    }
    if (
      route.kind === 'atajoLugar' ||
      route.kind === 'atajoResumen' ||
      route.kind === 'atajoDatos'
    ) {
      await respondAtajoExtra(req, res, deps, route.kind);
      return;
    }
    await respondApi(req, res, deps, route, url, estado);
    return;
  }

  if (pathname === APP_BASE_PATH || pathname.startsWith(`${APP_BASE_PATH}/`)) {
    serveAppUi(req, res, pathname, appUiDist);
    return;
  }

  if (method !== 'GET') {
    send(res, 404, 'No encontrado', 'text/plain; charset=utf-8');
    return;
  }

  switch (pathname) {
    case '/':
      setPageFrameHeaders(req, res);
      res.setHeader('Cache-Control', 'no-store');
      sendPage(req, res, renderPage(avatarDe(deps).servidor()), 'text/html; charset=utf-8');
      return;
    case '/privacidad': {
      setPageFrameHeaders(req, res);
      res.setHeader('Cache-Control', 'no-store');
      const control = controlDatos(deps);
      sendPage(
        req,
        res,
        renderPaginaPrivacidad(
          control.inventario(),
          declaracionSalidas(
            deps.proveedorModelo ? { proveedorModelo: deps.proveedorModelo } : undefined,
          ),
          control.preferenciasAccesibilidad(),
        ),
        'text/html; charset=utf-8',
      );
      return;
    }
    case '/voz': {
      const llamada = vozLiveActivo(deps) && Boolean(deps.chat && deps.transcribe);
      setPageFrameHeaders(req, res, llamada && url.searchParams.get('llamar') === '1');
      res.setHeader('Cache-Control', 'no-store');
      // Mientras Nico pulsa «Hablar», el PC ya carga whisper y la voz.
      try {
        deps.prewarm?.();
      } catch {
        // Calentar es opcional: nunca rompe la página.
      }
      sendPage(
        req,
        res,
        renderVozPage(avatarDe(deps).servidor(), llamada),
        'text/html; charset=utf-8',
      );
      return;
    }
    case '/manifest.webmanifest':
      res.setHeader('Cache-Control', 'no-cache');
      send(
        res,
        200,
        renderManifest(avatarDe(deps).servidor()),
        'application/manifest+json; charset=utf-8',
      );
      return;
    case '/icon-180.png':
    case '/icon-192.png':
    case '/icon-512.png':
    case '/icon-maskable-512.png': {
      // Iconos PWA generados con el avatar configurado (avatar.ts): PNG de
      // verdad para que Chrome/Android ofrezcan instalar la app.
      const maskable = pathname.includes('maskable');
      const size = pathname.includes('512') ? 512 : pathname.includes('180') ? 180 : 192;
      const png = avatarPng(avatarDe(deps).servidor(), size, maskable);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Length', png.length);
      res.end(png);
      return;
    }
    case '/sw.js':
      res.setHeader('Cache-Control', 'no-cache');
      send(res, 200, renderServiceWorkerPwa(), 'text/javascript; charset=utf-8');
      return;
    default: {
      // Iconos PNG de la PWA (192/512/maskable/apple): sin ellos Chrome no
      // ofrece instalar e iOS no pinta el icono en la pantalla de inicio.
      const icono = RUTAS_ICONO[pathname];
      if (icono) {
        res.setHeader('Cache-Control', 'public, max-age=604800');
        sendBuffer(res, 200, iconoPngCache(icono.size, icono.maskable), 'image/png');
        return;
      }
      send(res, 404, 'No encontrado', 'text/plain; charset=utf-8');
    }
  }
}

/**
 * Nombres válidos en la cabecera Host. El panel solo escucha en loopback, pero
 * una web cualquiera puede apuntar su propio dominio a 127.0.0.1 (DNS rebinding)
 * y hacer que el navegador le hable al panel como si fuera ella. Rechazar los
 * Host ajenos corta eso de raíz; misma defensa que usa Kanvas en su servidor.
 */
const LOCAL_HOST_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Nombre de la cabecera Host sin puerto, en minúsculas y sin punto final. */
export function hostHeaderName(header: string | undefined): string {
  const host = (header ?? '').trim().toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end === -1 ? '' : host.slice(0, end + 1);
  }
  return host.replace(/:\d*$/, '').replace(/\.$/, '');
}

export function hostAllowed(header: string | undefined, extra: readonly string[] = []): boolean {
  const name = hostHeaderName(header);
  if (LOCAL_HOST_NAMES.has(name) || /^127(\.\d{1,3}){3}$/.test(name)) return true;
  return name !== '' && extra.some((h) => hostHeaderName(h) === name);
}

/**
 * Nombres extra que el dueño autoriza a mano (p. ej. el de Tailscale si sirve el
 * panel con `tailscale serve`). Lista separada por comas en PA_WEB_ALLOWED_HOSTS;
 * nunca comodines: cada nombre es exacto.
 */
export function parseAllowedHosts(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((h) => hostHeaderName(h))
    .filter((h) => h !== '' && !h.includes('*'));
}

/**
 * PA_PANEL_PUBLIC_URL: la dirección https con la que se abre el panel desde fuera
 * (p. ej. `https://tu-pc.tu-red.ts.net/` de `tailscale serve`). Devuelve la URL
 * normalizada con barra final, o '' si falta o no es https (Telegram solo abre Mini
 * Apps por https). Sin usuario ni contraseña en la URL.
 */
export function parsePanelPublicUrl(raw: string | undefined): string {
  const text = (raw ?? '').trim();
  if (text === '') return '';
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return '';
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.hostname.includes('*')) return '';
  u.search = '';
  u.hash = '';
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  return u.toString();
}

/**
 * Nombres que el panel acepta en Host: los de PA_WEB_ALLOWED_HOSTS más el de
 * PA_PANEL_PUBLIC_URL, para que configurar la dirección pública baste.
 */
export function panelAllowedHosts(env: NodeJS.ProcessEnv): string[] {
  const hosts = parseAllowedHosts(env.PA_WEB_ALLOWED_HOSTS);
  const pub = parsePanelPublicUrl(env.PA_PANEL_PUBLIC_URL);
  if (pub) {
    const name = hostHeaderName(new URL(pub).host);
    if (name && !hosts.includes(name)) hosts.push(name);
  }
  return hosts;
}

function assertLoopbackHost(host: string): void {
  if (host === 'localhost' || host === '::1' || host.startsWith('127.')) return;
  throw new Error('startWebUi: el host debe ser de loopback');
}

function listen(
  server: ReturnType<typeof createServer>,
  port: number,
  host: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

export async function startWebUi(
  deps: WebUiDeps,
  opts?: {
    port?: number;
    host?: string;
    allowedHosts?: readonly string[];
    appUiDist?: string;
    gatewayTickMs?: number;
    gatewayExtensions?: GatewayExtensionHooks;
  },
): Promise<{ url: string; close(): Promise<void> }> {
  if (deps.token.trim().length === 0) {
    throw new Error('startWebUi: falta el token del panel');
  }
  const port = opts?.port ?? 0;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new RangeError('startWebUi: puerto inválido');
  }
  const host = opts?.host?.trim() || DEFAULT_HOST;
  assertLoopbackHost(host);
  // Push por defecto: crea el servicio y conecta aprobaciones→push una vez
  // (sin tocar disco ni red mientras PA_PUSH no valga 1).
  if (!deps.push) servicioPush(deps);
  const allowedHosts = (opts?.allowedHosts ?? []).map((h) => hostHeaderName(h)).filter(Boolean);
  const appUiDist = opts?.appUiDist || defaultAppUiDist(deps);

  const estado = crearEstadoSeguridad();
  const server = createServer((req, res) => {
    void handleRequest(req, res, deps, allowedHosts, appUiDist, estado).catch((error: unknown) => {
      log.warn('webui: error no controlado', { error: describeError(error) });
      if (res.headersSent) {
        res.destroy();
        return;
      }
      setBaseHeaders(res);
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, 500, { error: 'Error interno' });
    });
  });
  server.keepAliveTimeout = 5_000;
  // Gateway WS de /app en el mismo servidor y puerto que el panel: la UI
  // conecta a ws(s)://<host>/app y se autentica con la cookie de sesión del
  // panel o, si la presenta, con el token (clientes sin navegador).
  const chatDep = deps.chat;
  const approvalsDep = deps.approvals;
  const approveDep = deps.approve;
  const gatewayExtensions = opts?.gatewayExtensions ?? deps.gatewayExtensions;
  const gateway = attachOpenClawGateway(
    server,
    {
      token: deps.token,
      sesionValida: (cookie) => estado.sesiones.valida(cookie),
      authBloqueado: (ip) => estado.limiteBearer.bloqueada(ip),
      onAuthFailure: (ip, reason) => {
        const retry = estado.limiteBearer.registrarFallo(ip);
        try {
          deps.panelAudit?.(
            retry !== null ? 'webui:429' : 'webui:401',
            '/app/ws',
            `ip=${ip} metodo=WS ${reason}`,
          );
        } catch {
          // El registro nunca tira el gateway.
        }
        return retry;
      },
      status: () => deps.status(),
      sessions: (query) => deps.sessions(query),
      ...(chatDep ? { chat: (text, chatOpts) => chatDep(text, chatOpts) } : {}),
      ...(approvalsDep ? { approvals: () => approvalsDep() } : {}),
      ...(approveDep ? { approve: (id, decision) => approveDep(id, decision) } : {}),
      onApprovalRegistered: (listener) => approvals.onRegister(listener),
      ...(deps.gatewayAgents ? { agents: deps.gatewayAgents } : {}),
      ...(gatewayExtensions ? { extensions: gatewayExtensions } : {}),
    },
    {
      allowedHosts,
      ...(opts?.gatewayTickMs ? { tickIntervalMs: opts.gatewayTickMs } : {}),
    },
  );

  const vozLive =
    vozLiveActivo(deps) && chatDep
      ? attachVozLive(server, {
          sesiones: sesionesVozLive,
          ...(deps.registrarTurno ? { registrarTurno: deps.registrarTurno } : {}),
          chat: (text, chatOpts) => chatDep(text, chatOpts),
          ...(deps.transcribe ? { transcribe: deps.transcribe } : {}),
          ...(deps.speak ? { speak: deps.speak } : {}),
        })
      : null;

  try {
    await listen(server, port, host);
  } catch (error) {
    vozLive?.close();
    gateway.close();
    server.close();
    throw error;
  }

  // Un error posterior al listen no debe tumbar el proceso por falta de listener.
  server.on('error', (error) => {
    log.warn('webui: error del servidor', { error: describeError(error) });
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    throw new Error('startWebUi: no se pudo leer el puerto asignado');
  }
  const shownHost = address.address.includes(':') ? `[${address.address}]` : address.address;
  const url = `http://${shownHost}:${address.port}`;

  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closing = new Promise<void>((resolve, reject) => {
      vozLive?.close();
      gateway.close();
      if (!server.listening) {
        resolve();
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      server.close((error) => {
        if (timer !== undefined) clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      });
      // Los keep-alive inactivos se cierran ya; una petición en vuelo tiene un
      // margen corto antes de que se destruyan sus sockets.
      server.closeIdleConnections();
      timer = setTimeout(() => server.closeAllConnections(), 500);
      timer.unref?.();
    });
    return closing;
  };

  return { url, close };
}

const ORBIT_DEFAULT_PORT = 8791;

/** Comprueba si un puerto TCP en 127.0.0.1 acepta conexión sin enviar datos. */
function probeTcpLocal(port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/** Sonda de solo estado para el puente Stardive y Orbit local; nunca expone secretos. */
async function probeStardiveStatus(signal?: AbortSignal): Promise<Record<string, unknown>> {
  const puertoRaw = Number(process.env.PA_ORBIT_PORT);
  const puerto =
    Number.isInteger(puertoRaw) && puertoRaw > 0 && puertoRaw <= 65_535
      ? puertoRaw
      : ORBIT_DEFAULT_PORT;
  const activo = puenteActivo(process.env);
  const orbitPromise = probeTcpLocal(puerto, 400);

  let stardive: Record<string, unknown>;
  if (!activo) {
    stardive = { activo: false, conectado: false };
  } else {
    try {
      const puente = PuenteMovil.desdeEnv(process.env);
      const plazo = AbortSignal.timeout(2000);
      const sig = signal ? AbortSignal.any([signal, plazo]) : plazo;
      const salud = await puente.salud(sig);
      if (!salud.ok) {
        stardive = {
          activo: true,
          conectado: false,
          salud: { ok: false, backends: salud.backends, ocupado: salud.ocupado },
          ...(salud.error ? { error: salud.error } : {}),
        };
      } else {
        const dispositivos: Record<string, { ok: boolean; texto?: string }> = {};
        if (salud.backends.length > 0) {
          await Promise.all(
            salud.backends.map(async (plataforma) => {
              try {
                const est = await puente.llamar(
                  { plataforma, accion: 'estado' },
                  AbortSignal.timeout(2000),
                );
                dispositivos[plataforma] = { ok: est.ok, texto: est.texto };
              } catch (err) {
                dispositivos[plataforma] = { ok: false, texto: describeError(err) };
              }
            }),
          );
        }
        stardive = {
          activo: true,
          conectado: true,
          salud: { ok: true, backends: salud.backends, ocupado: salud.ocupado },
          ...(Object.keys(dispositivos).length > 0 ? { dispositivos } : {}),
        };
      }
    } catch (err) {
      stardive = {
        activo: true,
        conectado: false,
        error: describeError(err),
      };
    }
  }

  const orbitActivo = await orbitPromise;
  return {
    ok: true,
    stardive,
    orbit: { activo: orbitActivo, puerto },
  };
}

/** Respuesta de un turno del panel (chat o «Reintentar»): texto, capturas y archivos filtrados. */
function panelReply(answer: Record<string, unknown> & { text: string }): Record<string, unknown> {
  // Capturas del turno del panel (#arch8): solo data: de imagen, nada más.
  const images = Array.isArray(answer.images)
    ? answer.images.filter(
        (u): u is string => typeof u === 'string' && /^data:image\/(png|jpeg);base64,/.test(u),
      )
    : [];
  // Archivos del turno del panel (documentos, vídeo, voz): nombre sin rutas y
  // `data:` de una lista corta de tipos; nada más, máx. 4.
  const files = Array.isArray(answer.files)
    ? answer.files
        .filter(
          (f): f is { name: string; url: string } =>
            isRecord(f) &&
            typeof f.name === 'string' &&
            f.name.length > 0 &&
            f.name.length <= 120 &&
            // biome-ignore lint/suspicious/noControlCharactersInRegex: se rechazan a propósito nombres con caracteres de control
            !/[\\/\u0000-\u001f"<>]/.test(f.name) &&
            typeof f.url === 'string' &&
            PANEL_FILE_URL.test(f.url),
        )
        .slice(0, 4)
        .map((f) => ({ name: f.name, url: f.url }))
    : [];
  const out: Record<string, unknown> = { text: answer.text };
  if (images.length > 0) out.images = images;
  if (files.length > 0) out.files = files;
  // El turno falló por la red o el modelo caído: la página lo reintenta sola.
  if (answer.outage === true && esReciboPanel(answer.recibo)) {
    out.outage = true;
    out.recibo = answer.recibo;
  }
  return out;
}
