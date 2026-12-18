/**
 * Adaptador de protocolo Gateway (WebSocket, v4) para servir la Control UI
 * vendorizada de OpenClaw en `/app` sobre el mismo servidor del panel.
 *
 * La UI es la exacta de upstream (vendor/openclaw-ui, SHA fijado); este
 * módulo es nuestro y solo traduce lo que Asistenta ya expone en
 * `WebUiDeps`: token del panel, estado, sesiones, el turno de chat del
 * panel y las aprobaciones pendientes. Todo método no implementado
 * responde error (fail-closed) y `hello-ok.features` solo anuncia lo que
 * de verdad está cableado en `GatewayDeps`: la UI degrada por
 * capacidades, no finge. Nodos, Canvas, multiagente y canales viven en
 * `src/integracion/` y se enchufan con `GatewayExtensionHooks`; sin hook
 * inyectado sus métodos no existen ni se anuncian.
 *
 * Autenticación: la cookie de sesión del panel si el navegador ya entró, o
 * el token del panel (`auth.token` o `auth.password` en el `connect`, como
 * hace la UI), con rate-limit y auditoría de los rechazos (sesion.ts). La identidad de dispositivo que la UI firma
 * se acepta pero no se usa como credencial ni se emite `deviceToken`: no
 * hay emparejamiento en Asistenta, el token manda.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, Server } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import { log } from '../log.js';

export const GATEWAY_PROTOCOL = 4;
export const APP_BASE_PATH = '/app';
export const MAIN_SESSION_KEY = 'agent:main:main';

/** Ámbitos que el token del panel concede; el resto se deniega en hello-ok. */
const GRANTABLE_SCOPES = ['operator.read', 'operator.write', 'operator.approvals'] as const;
export type GatewayScope = (typeof GRANTABLE_SCOPES)[number];

/** Métodos siempre cableados: no dependen de deps opcionales. */
const BASE_GATEWAY_METHODS = [
  'health',
  'status',
  'agents.list',
  'sessions.list',
  'sessions.subscribe',
  'sessions.messages.subscribe',
  'sessions.messages.unsubscribe',
] as const;

/** Métodos que solo se anuncian si el chat del panel está inyectado. */
const CHAT_GATEWAY_METHODS = [
  'sessions.abort',
  'chat.history',
  'chat.startup',
  'chat.send',
  'chat.abort',
] as const;

const APPROVAL_GATEWAY_METHODS = ['exec.approval.list', 'exec.approval.resolve'] as const;

/** Eventos del propio adaptador; un hook no puede suplantarlos. */
const CORE_GATEWAY_EVENTS = [
  'connect.challenge',
  'tick',
  'chat',
  'exec.approval.requested',
  'exec.approval.resolved',
] as const;

const RESERVED_GATEWAY_METHODS = new Set<string>([
  'connect',
  ...BASE_GATEWAY_METHODS,
  ...CHAT_GATEWAY_METHODS,
  ...APPROVAL_GATEWAY_METHODS,
]);

export interface GatewayFeatures {
  methods: string[];
  events: string[];
  capabilities: string[];
}

/**
 * Contexto mínimo que recibe un hook de extensión. El gateway aporta
 * transporte, autenticación y anuncio de capacidades; la lógica de
 * nodos/Canvas/multiagente vive en su core y no se duplica aquí.
 */
export interface GatewayHookContext {
  connectionId: string;
  clientId: string;
  mode: string;
  scopes: readonly GatewayScope[];
  /** Emite un evento declarado en el hook solo a esta conexión. */
  emit(event: string, payload: unknown): void;
  /** Emite un evento declarado en el hook a toda conexión autenticada. */
  broadcast(event: string, payload: unknown): void;
  /** Avisa cuando esta conexión se cierra (desregistrar nodos, soltar esperas). */
  onClose(listener: () => void): void;
}

/**
 * Método enchufable por el core dueño de la capacidad. Solo se anuncia
 * en `hello-ok.features` si el hook viene inyectado en `GatewayDeps`;
 * sin hook, el método responde «no implementado» (fail-closed).
 * `params` llega sin validar de la red: el core valida su contrato.
 */
export interface GatewayMethodHook {
  method: string;
  scope: GatewayScope;
  events?: readonly string[];
  capabilities?: readonly string[];
  handle(
    params: Readonly<Record<string, unknown>>,
    context: GatewayHookContext,
  ): unknown | Promise<unknown>;
}

export type GatewayExtensionGroup = 'nodes' | 'canvas' | 'multiagent' | 'channels';

/**
 * Puntos de integración (nodos, Canvas/A2UI, multiagente, canales): el
 * servicio de `src/integracion/` los inyecta ya cableados al core; sin
 * inyección no se anuncia ningún método huérfano.
 */
export type GatewayExtensionHooks = Partial<
  Record<GatewayExtensionGroup, readonly GatewayMethodHook[]>
>;

/** Error que un hook puede lanzar para responder con código de protocolo. */
export class GatewayMethodError extends Error {
  readonly code: string;
  readonly details?: unknown;
  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

interface NormalizedGatewayHook {
  group: GatewayExtensionGroup;
  method: string;
  scope: GatewayScope;
  events: readonly string[];
  capabilities: readonly string[];
  handle: GatewayMethodHook['handle'];
}

const GATEWAY_NAME_RE = /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/;
const GATEWAY_CAPABILITY_RE = /^[a-z][a-z0-9_-]*$/;

function normalizeExtensionHooks(
  hooks: GatewayExtensionHooks | undefined,
): Map<string, NormalizedGatewayHook> {
  const normalized = new Map<string, NormalizedGatewayHook>();
  if (!hooks) return normalized;
  for (const group of ['nodes', 'canvas', 'multiagent', 'channels'] as const) {
    for (const hook of hooks[group] ?? []) {
      if (!GATEWAY_NAME_RE.test(hook.method)) {
        throw new Error(`gateway: método de hook no válido: ${hook.method}`);
      }
      if (RESERVED_GATEWAY_METHODS.has(hook.method) || normalized.has(hook.method)) {
        throw new Error(`gateway: hook duplicado o reservado: ${hook.method}`);
      }
      if (!GRANTABLE_SCOPES.includes(hook.scope)) {
        throw new Error(
          `gateway: el hook ${hook.method} pide un ámbito que el token no concede: ${hook.scope}`,
        );
      }
      if (typeof hook.handle !== 'function') {
        throw new Error(`gateway: el hook ${hook.method} no trae handle`);
      }
      const events = [...new Set(hook.events ?? [])];
      for (const event of events) {
        if (
          !GATEWAY_NAME_RE.test(event) ||
          (CORE_GATEWAY_EVENTS as readonly string[]).includes(event)
        ) {
          throw new Error(`gateway: evento de hook no válido o reservado: ${event}`);
        }
      }
      const capabilities = [...new Set(hook.capabilities ?? [])];
      for (const capability of capabilities) {
        if (!GATEWAY_CAPABILITY_RE.test(capability)) {
          throw new Error(`gateway: capacidad de hook no válida: ${capability}`);
        }
      }
      normalized.set(hook.method, {
        group,
        method: hook.method,
        scope: hook.scope,
        events,
        capabilities,
        handle: hook.handle,
      });
    }
  }
  return normalized;
}

function computeGatewayFeatures(
  deps: Pick<GatewayDeps, 'chat' | 'approvals' | 'approve' | 'onApprovalRegistered'>,
  extensionHooks: Map<string, NormalizedGatewayHook>,
): GatewayFeatures {
  const methods: string[] = [...BASE_GATEWAY_METHODS];
  if (deps.chat) methods.push(...CHAT_GATEWAY_METHODS);
  if (deps.approvals) methods.push('exec.approval.list');
  if (deps.approve) methods.push('exec.approval.resolve');
  const events: string[] = ['connect.challenge', 'tick'];
  if (deps.chat) events.push('chat');
  if (deps.onApprovalRegistered) events.push('exec.approval.requested');
  if (deps.approve) events.push('exec.approval.resolved');
  const capabilities: string[] = deps.approvals || deps.approve ? ['approvals'] : [];
  for (const hook of extensionHooks.values()) {
    methods.push(hook.method);
    for (const event of hook.events) if (!events.includes(event)) events.push(event);
    for (const capability of hook.capabilities) {
      if (!capabilities.includes(capability)) capabilities.push(capability);
    }
  }
  return { methods, events, capabilities };
}

/**
 * Capacidades que se anunciarían con estas deps: solo métodos, eventos
 * y capacidades con cableado real detrás. Sin chat no hay `chat.*`, sin
 * aprobaciones no hay `exec.approval.*` y sin hooks no hay nodos,
 * Canvas ni multiagente.
 */
export function gatewayFeatures(
  deps: Pick<GatewayDeps, 'chat' | 'approvals' | 'approve' | 'onApprovalRegistered' | 'extensions'>,
): GatewayFeatures {
  return computeGatewayFeatures(deps, normalizeExtensionHooks(deps.extensions));
}

const MAX_PAYLOAD = 1024 * 1024;
const MAX_PREAUTH_PAYLOAD = 64 * 1024;
const MAX_CHAT_CHARS = 32_000;
const MAX_TRANSCRIPT = 200;
const MAX_IDEMPOTENCY = 256;

export type GatewayApprovalDecision = 'once' | 'session' | 'always' | 'deny';

export interface GatewayAgentInfo {
  id: string;
  name?: string;
}

export interface GatewayDeps {
  token: string;
  /** Cookie de sesión del panel (sesion.ts): /app entra sin teclear el token. */
  sesionValida?(cookieHeader: string | undefined): boolean;
  /** Rate-limit anti fuerza bruta: segundos de bloqueo para esta IP, o null. */
  authBloqueado?(ip: string): number | null;
  /** Registra un fallo de auth (y su auditoría); devuelve Retry-After si bloquea. */
  onAuthFailure?(ip: string, reason: string): number | null;
  status(): unknown | Promise<unknown>;
  sessions(query?: string): unknown | Promise<unknown>;
  /**
   * Agentes reales del proceso (multiagente). Sin inyectar, solo `main`:
   * `agents.list`, health y el chat por session key salen de aquí, nunca
   * de una lista inventada en el adaptador.
   */
  agents?(): { defaultId: string; agents: GatewayAgentInfo[] };
  chat?(
    text: string,
    opts?: { onDelta?: (delta: string) => void; signal?: AbortSignal; sessionKey?: string },
  ): Promise<{ text: string; images?: string[]; files?: { name: string; url: string }[] }>;
  approvals?(): unknown;
  approve?(id: string, decision: GatewayApprovalDecision): Promise<unknown>;
  /** Aviso de aprobación nueva (broker); devuelve la baja. */
  onApprovalRegistered?(listener: (approval: unknown) => void): () => void;
  /** Hooks de nodos/Canvas/multiagente/canales inyectados por el core. */
  extensions?: GatewayExtensionHooks;
}

export interface GatewayOptions {
  /** Nombres Host extra permitidos (Tailscale), como en el panel HTTP. */
  allowedHosts?: readonly string[];
  tickIntervalMs?: number;
  handshakeTimeoutMs?: number;
  /** Solo tests: reloj e ids deterministas. */
  now?: () => number;
  newId?: () => string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function tokenMatches(received: string, expected: string): boolean {
  if (!received || !expected) return false;
  const a = createHash('sha256').update(received, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

class GatewayError extends GatewayMethodError {}

function invalid(message: string): GatewayError {
  return new GatewayError('INVALID_REQUEST', message);
}

/* ------------------------------------------------------------------ */
/* Estático /app                                                       */
/* ------------------------------------------------------------------ */

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
};

export interface AppStaticFile {
  file: string;
  contentType: string;
  cacheControl: string;
}

/**
 * Resuelve una ruta `/app/...` dentro del dist vendorizado. Devuelve null
 * si no existe, si intenta salir del dist (traversal, también codificado)
 * o si es un fichero que nunca se sirve (sourcemaps, dotfiles).
 * Las rutas de la SPA sin extensión caen a `index.html`.
 */
export function resolveAppStaticFile(distDir: string, pathname: string): AppStaticFile | null {
  if (pathname !== APP_BASE_PATH && !pathname.startsWith(`${APP_BASE_PATH}/`)) return null;
  let rest = pathname.slice(APP_BASE_PATH.length).replace(/^\/+/, '');
  try {
    rest = decodeURIComponent(rest);
  } catch {
    return null;
  }
  if (rest.includes('\0') || rest.includes('\\')) return null;
  const root = resolve(distDir);
  const segments = rest.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.some((s) => s === '..' || s.startsWith('.'))) return null;
  const candidate = segments.length ? resolve(root, ...segments) : join(root, 'index.html');
  if (candidate !== root && !candidate.startsWith(root + sep)) return null;

  const serve = (file: string): AppStaticFile | null => {
    if (file.endsWith('.map')) return null;
    try {
      if (!statSync(file).isFile()) return null;
    } catch {
      return null;
    }
    const base = file
      .slice(root.length + 1)
      .split(sep)
      .join('/');
    const immutable = base.startsWith('assets/');
    const noCache =
      base === 'index.html' ||
      base === 'sw.js' ||
      base.endsWith('.webmanifest') ||
      base.endsWith('control-ui-config.json');
    return {
      file,
      contentType: CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      cacheControl: immutable
        ? 'public, max-age=31536000, immutable'
        : noCache
          ? 'no-cache'
          : 'public, max-age=86400',
    };
  };

  const direct = serve(candidate);
  if (direct) return direct;
  // Ruta de la SPA (sin extensión): el router de la UI decide en cliente.
  const last = segments[segments.length - 1] ?? '';
  if (!last.includes('.')) return serve(join(root, 'index.html'));
  return null;
}

/** ¿Hay dist construido? Sin él, /app explica cómo generarlo (503). */
export function appUiBuilt(distDir: string): boolean {
  return existsSync(join(distDir, 'index.html'));
}

export function readAppStaticFile(file: AppStaticFile): Buffer {
  return readFileSync(file.file);
}

/** CSP de /app: la UI exacta necesita sus assets y el WS del mismo origen. */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "frame-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/* ------------------------------------------------------------------ */
/* Sesiones / historial                                                */
/* ------------------------------------------------------------------ */

interface TranscriptMessage {
  role: 'user' | 'assistant';
  content: { type: 'text'; text: string }[];
  timestamp: number;
}

function sessionDefaults(): Record<string, unknown> {
  return { modelProvider: null, model: null, contextTokens: null };
}

function mainSessionRow(now: number, hasMessages: boolean): Record<string, unknown> {
  return {
    key: MAIN_SESSION_KEY,
    sessionId: 'main',
    kind: 'direct',
    label: 'Asistenta',
    displayName: 'Asistenta',
    derivedTitle: 'Asistenta',
    channel: 'webchat',
    agentId: 'main',
    isMain: true,
    chatType: 'direct',
    hasMessages,
    updatedAt: now,
    lastActivityAt: now,
  };
}

/** Fila de sesión upstream desde un resumen de Asistenta (solo lectura). */
function sessionRow(raw: unknown, index: number, now: number): Record<string, unknown> | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id) || str(raw.sessionId) || `sesion-${index + 1}`;
  const title = str(raw.title);
  const summary = str(raw.summary) || str(raw.snippet);
  const started = num(raw.startedAt);
  const ended = num(raw.endedAt);
  const updatedAt = ended ?? started ?? now;
  return {
    key: `agent:main:hist-${id}`,
    sessionId: id,
    kind: 'direct',
    ...(title ? { label: title, displayName: title, derivedTitle: title } : {}),
    ...(summary ? { lastMessagePreview: summary.slice(0, 240) } : {}),
    channel: str(raw.scope).split(':')[0] || 'webchat',
    agentId: 'main',
    chatType: 'direct',
    hasMessages: true,
    updatedAt,
    lastActivityAt: updatedAt,
    ...(ended === null && started !== null ? { status: 'running' } : {}),
  };
}

function isMainSessionKey(key: string): boolean {
  return key === 'main' || key === MAIN_SESSION_KEY || key === 'agent:main';
}

/* ------------------------------------------------------------------ */
/* Aprobaciones                                                        */
/* ------------------------------------------------------------------ */

interface ApprovalView {
  id: string;
  command: string;
  createdAtMs: number;
  expiresAtMs: number;
  onceOnly: boolean;
}

function approvalViews(raw: unknown, now: number): ApprovalView[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.approvals)
      ? raw.approvals
      : [];
  const views: ApprovalView[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = str(item.id);
    if (!id) continue;
    const question = str(item.question);
    const tool = str(item.tool);
    const reason = str(item.reason);
    const command = question || [tool, reason].filter(Boolean).join(': ') || 'Acción pendiente';
    const createdAtMs = num(item.createdAtMs) ?? num(item.createdAt) ?? now;
    const expiresAtMs = num(item.expiresAtMs) ?? num(item.expiresAt) ?? createdAtMs + 300_000;
    views.push({ id, command, createdAtMs, expiresAtMs, onceOnly: item.onceOnly === true });
  }
  return views;
}

function approvalEntry(view: ApprovalView): Record<string, unknown> {
  return {
    id: view.id,
    kind: 'exec',
    canDecide: true,
    request: {
      command: view.command,
      agentId: 'main',
      sessionKey: MAIN_SESSION_KEY,
      allowedDecisions: view.onceOnly
        ? ['allow-once', 'deny']
        : ['allow-once', 'allow-always', 'deny'],
    },
    createdAtMs: view.createdAtMs,
    expiresAtMs: view.expiresAtMs,
  };
}

/* ------------------------------------------------------------------ */
/* Gateway                                                             */
/* ------------------------------------------------------------------ */

interface Run {
  runId: string;
  sessionKey: string;
  controller: AbortController;
  seq: number;
  done: boolean;
}

interface Connection {
  id: string;
  socket: WebSocket;
  authed: boolean;
  /** IP y cookie del upgrade, para sesión web y rate-limit. */
  ip: string;
  cookie: string | undefined;
  scopes: Set<string>;
  clientId: string;
  mode: string;
  eventSeq: number;
  tickTimer: ReturnType<typeof setInterval> | null;
  handshakeTimer: ReturnType<typeof setTimeout> | null;
  closeListeners: Set<() => void>;
}

export interface AttachedGateway {
  close(): void;
  clientCount(): number;
}

export function attachOpenClawGateway(
  server: Server,
  deps: GatewayDeps,
  opts: GatewayOptions = {},
): AttachedGateway {
  const now = opts.now ?? Date.now;
  const newId = opts.newId ?? randomUUID;
  const tickIntervalMs = opts.tickIntervalMs ?? 30_000;
  const handshakeTimeoutMs = opts.handshakeTimeoutMs ?? 15_000;
  const startedAt = now();
  const extensionHooks = normalizeExtensionHooks(deps.extensions);
  const features = computeGatewayFeatures(deps, extensionHooks);
  const connections = new Set<Connection>();
  const runs = new Map<string, Run>();
  const idempotency = new Map<string, string>();
  /** Historial de /app por sesión viva: cada agente, el suyo. */
  const transcripts = new Map<string, TranscriptMessage[]>();
  const transcriptDe = (key: string): TranscriptMessage[] => {
    let t = transcripts.get(key);
    if (!t) {
      t = [];
      transcripts.set(key, t);
    }
    return t;
  };

  /** Agentes reales inyectados; sin inyección, el `main` de siempre. */
  function agentInfos(): { defaultId: string; agents: GatewayAgentInfo[] } {
    try {
      const raw = deps.agents?.();
      if (raw && raw.agents.length > 0) return raw;
    } catch (error) {
      log.warn('gateway: agents falló', { error: String(error) });
    }
    return { defaultId: 'main', agents: [{ id: 'main', name: 'Asistenta' }] };
  }

  /**
   * Session key de chat viva: la principal o la principal de un agente
   * conocido (`agent:<id>:main`). Las históricas siguen de solo lectura.
   */
  function liveSessionKey(key: string): string | null {
    if (isMainSessionKey(key)) return MAIN_SESSION_KEY;
    const m = /^agent:([a-z0-9][a-z0-9._-]{0,63}):main$/.exec(key);
    if (!m) return null;
    return agentInfos().agents.some((a) => a.id === m[1]) ? key : null;
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });

  function send(conn: Connection, frame: Record<string, unknown>): void {
    if (conn.socket.readyState !== WebSocket.OPEN) return;
    try {
      conn.socket.send(JSON.stringify(frame));
    } catch {
      // Socket muriendo: el cierre limpia la conexión.
    }
  }

  function sendEvent(conn: Connection, event: string, payload: unknown): void {
    conn.eventSeq += 1;
    send(conn, { type: 'event', event, payload, seq: conn.eventSeq });
  }

  function broadcast(event: string, payload: unknown): void {
    for (const conn of connections) {
      if (conn.authed) sendEvent(conn, event, payload);
    }
  }

  function sendOk(conn: Connection, id: string, payload: unknown): void {
    send(conn, { type: 'res', id, ok: true, payload });
  }

  function sendError(conn: Connection, id: string, error: GatewayMethodError): void {
    send(conn, {
      type: 'res',
      id,
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
    });
  }

  function requireScope(conn: Connection, scope: string): void {
    if (!conn.scopes.has(scope)) {
      throw new GatewayError('FORBIDDEN', `missing scope: ${scope}`, {
        code: 'missing-scope',
        missingScope: scope,
      });
    }
  }

  function methodNotImplemented(method: string): GatewayError {
    return new GatewayError('INVALID_REQUEST', `Método no implementado: ${method}`, {
      code: 'method-not-implemented',
      method,
    });
  }

  function healthPayload(): Record<string, unknown> {
    const ts = now();
    return {
      ok: true,
      ts,
      durationMs: 0,
      channels: {},
      channelOrder: [],
      channelLabels: {},
      heartbeatSeconds: Math.round(tickIntervalMs / 1000),
      defaultAgentId: agentInfos().defaultId,
      agents: agentInfos().agents.map((agent) => ({
        agentId: agent.id,
        name: agent.name ?? agent.id,
        isDefault: agent.id === agentInfos().defaultId,
        heartbeat: {
          enabled: false,
          every: '0',
          everyMs: null,
          prompt: '',
          target: 'none',
          ackMaxChars: 0,
        },
        sessions: {
          path: '',
          count: 1,
          recent: [{ key: `agent:${agent.id}:main`, updatedAt: ts, age: 0 }],
        },
      })),
      sessions: {
        path: '',
        count: 1,
        recent: [{ key: MAIN_SESSION_KEY, updatedAt: ts, age: 0 }],
      },
    };
  }

  async function sessionsList(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const search = str(params.search) || undefined;
    let rows: Record<string, unknown>[] = [];
    try {
      const raw = await deps.sessions(search);
      const list = Array.isArray(raw) ? raw : [];
      rows = list
        .map((item, i) => sessionRow(item, i, now()))
        .filter((row): row is Record<string, unknown> => row !== null);
    } catch (error) {
      log.warn('gateway: sessions.list falló', { error: String(error) });
    }
    const sessions = [mainSessionRow(now(), transcriptDe(MAIN_SESSION_KEY).length > 0), ...rows];
    const limit = num(params.limit);
    const offset = Math.max(0, Math.floor(num(params.offset) ?? 0));
    const page =
      limit !== null && limit > 0
        ? sessions.slice(offset, offset + Math.floor(limit))
        : sessions.slice(offset);
    return {
      ts: now(),
      path: '',
      count: page.length,
      totalCount: sessions.length,
      offset,
      hasMore: offset + page.length < sessions.length,
      defaults: sessionDefaults(),
      sessions: page,
    };
  }

  function historyPayload(params: Record<string, unknown>): Record<string, unknown> {
    const key = str(params.sessionKey) || str(params.key) || str(params.shortId);
    const liveKey = key ? liveSessionKey(key) : MAIN_SESSION_KEY;
    if (key && !liveKey) {
      // Las sesiones históricas de Asistenta no exponen transcript al panel;
      // no se inventan mensajes: historial vacío y veraz.
      return {
        messages: [],
        totalMessages: 0,
        hasMore: false,
        sessionId: key,
        defaults: sessionDefaults(),
      };
    }
    const limitRaw = num(params.limit);
    const limit = Math.min(1000, Math.max(1, Math.floor(limitRaw ?? 200)));
    const offset = Math.max(0, Math.floor(num(params.offset) ?? 0));
    const transcript = transcriptDe(liveKey as string);
    const total = transcript.length;
    const end = Math.max(0, total - offset);
    const start = Math.max(0, end - limit);
    const messages = transcript.slice(start, end);
    return {
      messages,
      totalMessages: total,
      offset,
      hasMore: start > 0,
      ...(start > 0 ? { nextOffset: offset + messages.length } : {}),
      completeSnapshot: start === 0,
      sessionId: liveKey,
      defaults: sessionDefaults(),
      sessionInfo: mainSessionRow(now(), total > 0),
      sessionInfoSnapshotAt: now(),
    };
  }

  function pushTranscript(sessionKey: string, message: TranscriptMessage): void {
    const transcript = transcriptDe(sessionKey);
    transcript.push(message);
    if (transcript.length > MAX_TRANSCRIPT) {
      transcript.splice(0, transcript.length - MAX_TRANSCRIPT);
    }
  }

  function chatEvent(run: Run, payload: Record<string, unknown>): void {
    run.seq += 1;
    broadcast('chat', {
      runId: run.runId,
      sessionKey: run.sessionKey,
      agentId: /^agent:([^:]+):/.exec(run.sessionKey)?.[1] ?? 'main',
      seq: run.seq,
      ...payload,
    });
  }

  function startRun(conn: Connection, params: Record<string, unknown>): Record<string, unknown> {
    const sessionKey = str(params.sessionKey);
    const message = typeof params.message === 'string' ? params.message : '';
    const idempotencyKey = str(params.idempotencyKey);
    if (!sessionKey) throw invalid('chat.send: falta sessionKey');
    const liveKey = liveSessionKey(sessionKey);
    if (!liveKey) {
      throw invalid(
        'chat.send: esa sesión es histórica y de solo lectura; el chat vivo es la principal de un agente conocido',
      );
    }
    if (!message.trim()) throw invalid('chat.send: falta message');
    if (message.length > MAX_CHAT_CHARS) throw invalid('chat.send: mensaje demasiado largo');
    if (!idempotencyKey) throw invalid('chat.send: falta idempotencyKey');
    if (Array.isArray(params.attachments) && params.attachments.length > 0) {
      throw invalid('chat.send: los adjuntos aún no llegan al chat de Asistenta');
    }
    if (!deps.chat) throw new GatewayError('UNAVAILABLE', 'El chat de Asistenta no está listo');
    const previous = idempotency.get(idempotencyKey);
    if (previous) return { runId: previous, status: 'accepted' };

    const run: Run = {
      runId: newId(),
      sessionKey: liveKey,
      controller: new AbortController(),
      seq: 0,
      done: false,
    };
    runs.set(run.runId, run);
    idempotency.set(idempotencyKey, run.runId);
    if (idempotency.size > MAX_IDEMPOTENCY) {
      const oldest = idempotency.keys().next().value;
      if (oldest !== undefined) idempotency.delete(oldest);
    }
    pushTranscript(liveKey, {
      role: 'user',
      content: [{ type: 'text', text: message }],
      timestamp: now(),
    });

    const chat = deps.chat;
    let accumulated = '';
    void (async () => {
      try {
        const answer = await chat(message, {
          signal: run.controller.signal,
          sessionKey: liveKey,
          onDelta: (chunk) => {
            if (run.done || !chunk) return;
            let deltaText: string;
            if (chunk.startsWith(accumulated) && chunk.length > accumulated.length) {
              deltaText = chunk.slice(accumulated.length);
              accumulated = chunk;
            } else {
              deltaText = chunk;
              accumulated += chunk;
            }
            chatEvent(run, {
              state: 'delta',
              deltaText,
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: accumulated }],
                timestamp: now(),
              },
            });
          },
        });
        if (run.done) return;
        run.done = true;
        if (run.controller.signal.aborted) {
          chatEvent(run, { state: 'aborted', stopReason: 'aborted' });
          return;
        }
        let text = typeof answer?.text === 'string' ? answer.text : '';
        const extras: string[] = [];
        if (Array.isArray(answer?.images) && answer.images.length > 0) {
          extras.push(`(${answer.images.length} imagen(es) en el panel de Asistenta)`);
        }
        if (Array.isArray(answer?.files)) {
          for (const file of answer.files) {
            if (file && typeof file.name === 'string') extras.push(`(Archivo: ${file.name})`);
          }
        }
        if (extras.length > 0) text = [text, ...extras].filter(Boolean).join('\n\n');
        pushTranscript(run.sessionKey, {
          role: 'assistant',
          content: [{ type: 'text', text }],
          timestamp: now(),
        });
        chatEvent(run, {
          state: 'final',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text }],
            timestamp: now(),
          },
          stopReason: 'stop',
        });
      } catch (error) {
        if (run.done) return;
        run.done = true;
        if (run.controller.signal.aborted) {
          chatEvent(run, { state: 'aborted', stopReason: 'aborted' });
          return;
        }
        log.warn('gateway: chat.send falló', { error: String(error) });
        chatEvent(run, {
          state: 'error',
          errorMessage: 'El turno falló en Asistenta. Inténtalo de nuevo.',
          errorKind: 'unknown',
        });
      } finally {
        runs.delete(run.runId);
      }
    })();
    void conn;
    return { runId: run.runId, status: 'accepted' };
  }

  function abortRuns(params: Record<string, unknown>): Record<string, unknown> {
    const runId = str(params.runId);
    const key = str(params.sessionKey) || str(params.key);
    let aborted = 0;
    for (const run of [...runs.values()]) {
      if (runId && run.runId !== runId) continue;
      if (!runId && key && liveSessionKey(key) !== run.sessionKey) continue;
      if (!run.done) {
        run.controller.abort();
        aborted += 1;
      }
    }
    return aborted > 0
      ? { ok: true, aborted: true, status: 'aborted' }
      : { ok: true, aborted: false, status: 'no-active-run' };
  }

  async function approvalsList(): Promise<Record<string, unknown>> {
    if (!deps.approvals) throw methodNotImplemented('exec.approval.list');
    const raw = await deps.approvals();
    return { approvals: approvalViews(raw, now()).map(approvalEntry) };
  }

  async function approvalResolve(
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const id = str(params.id);
    const decision = str(params.decision);
    if (!id) throw invalid('approval.resolve: falta id');
    const mapped: GatewayApprovalDecision | null =
      decision === 'allow-once'
        ? 'once'
        : decision === 'allow-always'
          ? 'always'
          : decision === 'deny'
            ? 'deny'
            : null;
    if (!mapped) throw invalid(`approval.resolve: decisión no válida: ${decision || '(vacía)'}`);
    if (!deps.approve) throw methodNotImplemented('exec.approval.resolve');
    if (mapped === 'always' && deps.approvals) {
      const view = approvalViews(await deps.approvals(), now()).find((v) => v.id === id);
      if (view?.onceOnly) {
        throw new GatewayError(
          'INVALID_REQUEST',
          'Esta aprobación solo admite permitir una vez o denegar',
        );
      }
    }
    const applied = await deps.approve(id, mapped);
    if (applied === false) {
      throw new GatewayError('APPROVAL_NOT_FOUND', 'La aprobación ya no está pendiente');
    }
    broadcast('exec.approval.resolved', { id, decision });
    return { ok: true, id, decision };
  }

  async function dispatch(
    conn: Connection,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    switch (method) {
      case 'health':
        requireScope(conn, 'operator.read');
        return healthPayload();
      case 'status': {
        requireScope(conn, 'operator.read');
        let asistenta: unknown = null;
        try {
          asistenta = await deps.status();
        } catch (error) {
          log.warn('gateway: status falló', { error: String(error) });
        }
        return {
          ok: true,
          ts: now(),
          uptimeMs: Math.max(0, now() - startedAt),
          gateway: { protocol: GATEWAY_PROTOCOL, methods: [...features.methods] },
          asistenta,
        };
      }
      case 'agents.list': {
        requireScope(conn, 'operator.read');
        const infos = agentInfos();
        return {
          defaultId: infos.defaultId,
          mainKey: 'main',
          scope: 'global',
          agents: infos.agents.map((a) => ({
            id: a.id,
            name: a.name ?? a.id,
            identity: { name: a.name ?? a.id },
          })),
        };
      }
      case 'sessions.list':
        requireScope(conn, 'operator.read');
        return sessionsList(params);
      case 'sessions.subscribe':
        requireScope(conn, 'operator.read');
        // Los eventos se emiten a toda conexión autenticada: la suscripción
        // queda activa de verdad, sin estado por cliente que fingir.
        return { subscribed: true };
      case 'sessions.messages.subscribe': {
        requireScope(conn, 'operator.read');
        const key = str(params.key) || MAIN_SESSION_KEY;
        return {
          key: isMainSessionKey(key) ? MAIN_SESSION_KEY : key,
          subscribed: true,
          ...(isRecord(params.initialHistory)
            ? { history: historyPayload({ ...params.initialHistory, sessionKey: key }) }
            : {}),
        };
      }
      case 'sessions.messages.unsubscribe':
        requireScope(conn, 'operator.read');
        return { key: str(params.key) || MAIN_SESSION_KEY, subscribed: false };
      case 'sessions.abort':
        if (!deps.chat) throw methodNotImplemented(method);
        requireScope(conn, 'operator.write');
        return abortRuns(params);
      case 'chat.history':
      case 'chat.startup':
        if (!deps.chat) throw methodNotImplemented(method);
        requireScope(conn, 'operator.read');
        return historyPayload(params);
      case 'chat.send':
        if (!deps.chat) throw methodNotImplemented(method);
        requireScope(conn, 'operator.write');
        return startRun(conn, params);
      case 'chat.abort':
        if (!deps.chat) throw methodNotImplemented(method);
        requireScope(conn, 'operator.write');
        return abortRuns(params);
      case 'exec.approval.list':
        if (!deps.approvals) throw methodNotImplemented(method);
        requireScope(conn, 'operator.approvals');
        return approvalsList();
      case 'exec.approval.resolve':
        if (!deps.approve) throw methodNotImplemented(method);
        requireScope(conn, 'operator.approvals');
        return approvalResolve(params);
      default: {
        // Sin hook inyectado no hay método: nodos/Canvas/multiagente y
        // cualquier otro nombre responden fail-closed, sin anunciar.
        const hook = extensionHooks.get(method);
        if (!hook) throw methodNotImplemented(method);
        requireScope(conn, hook.scope);
        const declared = new Set(hook.events);
        const emitDeclared = (event: string, payload: unknown, toAll: boolean): void => {
          if (!declared.has(event)) {
            throw new GatewayError(
              'INVALID_REQUEST',
              `El hook ${method} intentó emitir un evento no declarado: ${event}`,
            );
          }
          if (toAll) broadcast(event, payload);
          else sendEvent(conn, event, payload);
        };
        return hook.handle(params, {
          connectionId: conn.id,
          clientId: conn.clientId,
          mode: conn.mode,
          scopes: [...conn.scopes] as GatewayScope[],
          emit: (event, payload) => emitDeclared(event, payload, false),
          broadcast: (event, payload) => emitDeclared(event, payload, true),
          onClose: (listener) => conn.closeListeners.add(listener),
        });
      }
    }
  }

  function helloOk(conn: Connection): Record<string, unknown> {
    const ts = now();
    return {
      type: 'hello-ok',
      protocol: GATEWAY_PROTOCOL,
      server: { version: 'asistenta', connId: conn.id },
      features: {
        methods: [...features.methods],
        events: [...features.events],
        capabilities: [...features.capabilities],
      },
      snapshot: {
        presence: [
          {
            connectionId: conn.id,
            clientId: conn.clientId,
            mode: conn.mode,
            ts,
            roles: ['operator'],
            scopes: [...conn.scopes],
          },
        ],
        health: healthPayload(),
        stateVersion: { presence: 1, health: 1 },
        uptimeMs: Math.max(0, ts - startedAt),
        sessionDefaults: {
          defaultAgentId: 'main',
          mainKey: 'main',
          mainSessionKey: MAIN_SESSION_KEY,
          scope: 'global',
        },
        authMode: 'token',
      },
      controlUiUrl: `${APP_BASE_PATH}/`,
      controlUiBasePath: APP_BASE_PATH,
      auth: {
        method: 'token',
        role: 'operator',
        scopes: [...conn.scopes],
        issuedAtMs: ts,
      },
      policy: {
        maxPayload: MAX_PAYLOAD,
        maxBufferedBytes: MAX_PAYLOAD * 4,
        tickIntervalMs,
      },
    };
  }

  function handleConnect(
    conn: Connection,
    id: string,
    params: Record<string, unknown>,
    nonce: string,
  ): boolean {
    const min = num(params.minProtocol) ?? 0;
    const max = num(params.maxProtocol) ?? 0;
    if (min > GATEWAY_PROTOCOL || max < GATEWAY_PROTOCOL) {
      sendError(
        conn,
        id,
        new GatewayError('INVALID_REQUEST', 'Protocolo no compatible: se requiere v4', {
          code: 'PROTOCOL_MISMATCH',
          expectedProtocol: GATEWAY_PROTOCOL,
        }),
      );
      conn.socket.close(1008, 'protocol mismatch');
      return false;
    }
    const role = str(params.role) || 'operator';
    if (role !== 'operator') {
      sendError(conn, id, new GatewayError('FORBIDDEN', `Rol no admitido: ${role}`));
      conn.socket.close(1008, 'role not allowed');
      return false;
    }
    const auth = isRecord(params.auth) ? params.auth : {};
    const presented = str(auth.token) || str(auth.password);
    // Sin token presentado vale la cookie de sesión del panel: el navegador
    // ya entró en / y /app no le pide el token maestro otra vez. El
    // rate-limit solo castiga adivinar el token: con cookie se entra igual.
    const porCookie = !presented && (deps.sesionValida?.(conn.cookie) ?? false);
    const bloqueo = presented ? (deps.authBloqueado?.(conn.ip) ?? null) : null;
    if (bloqueo !== null) {
      sendError(
        conn,
        id,
        new GatewayError('FORBIDDEN', `Demasiados intentos fallidos. Espera ${bloqueo} segundos.`, {
          code: 'AUTH_RATE_LIMITED',
          reason: 'rate_limited',
          retryAfterSeconds: bloqueo,
        }),
      );
      conn.socket.close(1008, 'rate limited');
      return false;
    }
    if (!presented && !porCookie) {
      sendError(
        conn,
        id,
        new GatewayError('FORBIDDEN', 'Falta el token del panel', {
          code: 'AUTH_TOKEN_MISSING',
          reason: 'token_missing',
        }),
      );
      conn.socket.close(1008, 'token missing');
      return false;
    }
    if (!porCookie && !tokenMatches(presented, deps.token)) {
      deps.onAuthFailure?.(conn.ip, 'token_mismatch');
      sendError(
        conn,
        id,
        new GatewayError('FORBIDDEN', 'El token no coincide con el del panel', {
          code: 'AUTH_TOKEN_MISMATCH',
          reason: 'token_mismatch',
        }),
      );
      conn.socket.close(1008, 'token mismatch');
      return false;
    }
    const device = isRecord(params.device) ? params.device : null;
    if (device && str(device.nonce) && str(device.nonce) !== nonce) {
      sendError(
        conn,
        id,
        new GatewayError('FORBIDDEN', 'El nonce del dispositivo no coincide con el reto', {
          code: 'DEVICE_AUTH_NONCE_MISMATCH',
          reason: 'device-nonce-mismatch',
        }),
      );
      conn.socket.close(1008, 'device nonce mismatch');
      return false;
    }
    const client = isRecord(params.client) ? params.client : {};
    conn.clientId = str(client.id) || 'control-ui';
    conn.mode = str(client.mode) || 'webchat';
    const requested = Array.isArray(params.scopes)
      ? params.scopes.filter((s): s is string => typeof s === 'string')
      : [];
    conn.scopes = new Set(
      requested.length > 0
        ? GRANTABLE_SCOPES.filter((scope) => requested.includes(scope))
        : [...GRANTABLE_SCOPES],
    );
    conn.authed = true;
    if (conn.handshakeTimer) clearTimeout(conn.handshakeTimer);
    conn.handshakeTimer = null;
    sendOk(conn, id, helloOk(conn));
    conn.tickTimer = setInterval(() => sendEvent(conn, 'tick', { ts: now() }), tickIntervalMs);
    conn.tickTimer.unref?.();
    return true;
  }

  function onConnection(socket: WebSocket, req?: IncomingMessage): void {
    const conn: Connection = {
      id: newId(),
      socket,
      authed: false,
      ip: req?.socket?.remoteAddress ?? 'desconocida',
      cookie: req?.headers.cookie,
      scopes: new Set(),
      clientId: '',
      mode: '',
      eventSeq: 0,
      tickTimer: null,
      handshakeTimer: null,
      closeListeners: new Set(),
    };
    connections.add(conn);
    const nonce = randomBytes(24).toString('base64url');
    sendEvent(conn, 'connect.challenge', { nonce, ts: now() });
    conn.handshakeTimer = setTimeout(() => {
      if (!conn.authed) conn.socket.close(1008, 'handshake timeout');
    }, handshakeTimeoutMs);
    conn.handshakeTimer.unref?.();

    socket.on('message', (data: RawData) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      if (!conn.authed && Buffer.byteLength(text, 'utf8') > MAX_PREAUTH_PAYLOAD) {
        conn.socket.close(1009, 'pre-auth frame too large');
        return;
      }
      let frame: unknown;
      try {
        frame = JSON.parse(text);
      } catch {
        conn.socket.close(1008, 'invalid frame');
        return;
      }
      if (!isRecord(frame) || frame.type !== 'req') {
        conn.socket.close(1008, 'invalid frame');
        return;
      }
      const id = str(frame.id);
      const method = str(frame.method);
      const params = isRecord(frame.params) ? frame.params : {};
      if (!id || !method) {
        conn.socket.close(1008, 'invalid frame');
        return;
      }
      if (!conn.authed) {
        if (method !== 'connect') {
          sendError(
            conn,
            id,
            new GatewayError('FORBIDDEN', 'La primera trama debe ser connect', {
              code: 'AUTH_REQUIRED',
            }),
          );
          conn.socket.close(1008, 'connect required');
          return;
        }
        handleConnect(conn, id, params, nonce);
        return;
      }
      if (method === 'connect') {
        sendError(conn, id, invalid('connect ya completado en esta conexión'));
        return;
      }
      void dispatch(conn, method, params)
        .then((payload) => sendOk(conn, id, payload))
        .catch((error: unknown) => {
          if (error instanceof GatewayMethodError) {
            sendError(conn, id, error);
          } else {
            log.warn('gateway: método falló', { method, error: String(error) });
            sendError(conn, id, new GatewayError('UNAVAILABLE', 'Error interno del gateway'));
          }
        });
    });

    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      connections.delete(conn);
      if (conn.tickTimer) clearInterval(conn.tickTimer);
      if (conn.handshakeTimer) clearTimeout(conn.handshakeTimer);
      for (const listener of [...conn.closeListeners]) {
        try {
          listener();
        } catch {
          // Un hook que falla al cerrar no puede tumbar el gateway.
        }
      }
      conn.closeListeners.clear();
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
  }

  wss.on('connection', onConnection);

  const allowedHosts = new Set((opts.allowedHosts ?? []).map((h) => h.toLowerCase()));
  function hostOk(req: IncomingMessage): boolean {
    const host = (req.headers.host ?? '').toLowerCase();
    const name = host.startsWith('[')
      ? host.slice(0, host.indexOf(']') + 1)
      : host.replace(/:\d*$/, '').replace(/\.$/, '');
    if (name === 'localhost' || name === '[::1]' || /^127(\.\d{1,3}){3}$/.test(name)) return true;
    return name !== '' && allowedHosts.has(name);
  }

  function originOk(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin) return true;
    // Cáscaras Capacitor: origen local de la webview, gateway remoto con token.
    if (
      origin === 'capacitor://localhost' ||
      origin === 'ionic://localhost' ||
      origin === 'https://localhost' ||
      origin === 'http://localhost'
    ) {
      return true;
    }
    try {
      const url = new URL(origin);
      return url.host.toLowerCase() === (req.headers.host ?? '').toLowerCase();
    } catch {
      return false;
    }
  }

  function onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      pathname = '/';
    }
    // La voz en vivo comparte servidor y puerto: su upgrade lo atiende
    // voz-live-server.ts, no este gateway.
    if (pathname === '/api/voz/live') return;
    const isGatewayPath =
      pathname === APP_BASE_PATH ||
      pathname === `${APP_BASE_PATH}/` ||
      pathname === `${APP_BASE_PATH}/ws`;
    if (!isGatewayPath || !hostOk(req) || !originOk(req)) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  }

  server.on('upgrade', onUpgrade);

  const unsubscribeApprovals = deps.onApprovalRegistered?.((approval) => {
    const views = approvalViews([approval], now());
    const view = views[0];
    if (view) broadcast('exec.approval.requested', approvalEntry(view));
  });

  return {
    close(): void {
      server.off('upgrade', onUpgrade);
      unsubscribeApprovals?.();
      for (const run of runs.values()) run.controller.abort();
      for (const conn of [...connections]) {
        if (conn.tickTimer) clearInterval(conn.tickTimer);
        if (conn.handshakeTimer) clearTimeout(conn.handshakeTimer);
        try {
          conn.socket.close(1001, 'server closing');
        } catch {
          // Ya cerrado.
        }
      }
      connections.clear();
      wss.close();
    },
    clientCount(): number {
      return connections.size;
    },
  };
}
