/**
 * F3 — webhook entrante para lanzar una rutina desde fuera (IFTTT local, un
 * script, Home Assistant en la misma máquina…).
 *
 * Apagado por defecto: solo arranca con PA_WEBHOOK_PORT y un PA_WEBHOOK_TOKEN de
 * al menos 24 caracteres. Escucha SOLO en 127.0.0.1, exige
 * `Authorization: Bearer <token>` (comparación en tiempo constante), limita
 * peticiones por minuto (también las fallidas) y comprueba la cabecera Host
 * contra DNS rebinding. El cuerpo se ignora: la rutina corre con su propio
 * prompt, nunca con texto de fuera, y con sus permisos y aprobaciones de siempre.
 *
 *   curl -X POST -H "Authorization: Bearer $PA_WEBHOOK_TOKEN" http://127.0.0.1:8787/hook/resumen
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from './node-http.js';
import { sliceSafe } from './text.js';

export const WEBHOOK_HOST = '127.0.0.1';
export const WEBHOOK_MIN_TOKEN = 24;
export const WEBHOOK_MAX_BODY = 32 * 1024;
/** Tope del cuerpo del webhook de WhatsApp (payloads de Meta con contactos). */
export const WEBHOOK_WHATSAPP_MAX_BODY = 256 * 1024;
export const WEBHOOK_WHATSAPP_PATH = '/webhook/whatsapp';
/** Margen de la marca de tiempo de la firma V2, hacia atrás y hacia delante. */
export const WEBHOOK_SIGNATURE_WINDOW_MS = 5 * 60 * 1000;
const WEBHOOK_MAX_DEPTH = 6;
const WEBHOOK_MAX_KEYS = 50;
const WEBHOOK_MAX_ITEMS = 50;
const WEBHOOK_MAX_STRING = 500;
const WEBHOOK_SUMMARY_MAX_CHARS = 4_000;

export interface WebhookConfig {
  port: number;
  token: string;
  /** Si no está vacío, solo estas rutinas se pueden lanzar. */
  allow: string[];
  perMinute: number;
  /**
   * Firma V2 (PA_WEBHOOK_SIGNED=1): el Bearer deja de valer y cada petición lleva
   * X-Webhook-Timestamp y X-Webhook-Signature-V2. Idea de Hermes Agent 1.0
   * (NousResearch/hermes-agent, MIT, © 2025 Nous Research); implementación propia.
   */
  signed?: boolean;
}

/** null = apagado; { error } = mal configurado (no arranca). */
export function webhookConfig(
  env: NodeJS.ProcessEnv = process.env,
): WebhookConfig | { error: string } | null {
  const rawPort = (env.PA_WEBHOOK_PORT ?? '').trim();
  if (!rawPort || rawPort.toLowerCase() === 'off') return null;
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { error: `PA_WEBHOOK_PORT no es un puerto válido: ${rawPort}` };
  }
  const token = (env.PA_WEBHOOK_TOKEN ?? '').trim();
  if (token.length < WEBHOOK_MIN_TOKEN) {
    return { error: `PA_WEBHOOK_TOKEN tiene que tener al menos ${WEBHOOK_MIN_TOKEN} caracteres` };
  }
  const allow = (env.PA_WEBHOOK_ROUTINES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const per = Number(env.PA_WEBHOOK_PER_MINUTE ?? 10);
  const perMinute = Number.isFinite(per) && per >= 1 ? Math.floor(per) : 10;
  const rawSigned = (env.PA_WEBHOOK_SIGNED ?? '').trim().toLowerCase();
  // Un valor raro no puede dejar el webhook en el modo más flojo sin avisar.
  if (rawSigned && !['1', '0', 'off'].includes(rawSigned)) {
    return { error: `PA_WEBHOOK_SIGNED tiene que ser 1 o 0, no "${rawSigned}"` };
  }
  const signed = rawSigned === '1';
  return { port, token, allow, perMinute, signed };
}

export interface WebhookResult {
  status: number;
  message: string;
}

export interface WebhookPayloadContext {
  /** Parsed and sanitized JSON payload (bounded depth, keys, strings). */
  data: unknown;
  /** Data-fenced `<webhook_payload>` summary safe to forward as untrusted input. */
  summary: string;
}

export interface WebhookWhatsApp {
  /** Handshake GET de Meta: challenge si el verify token cuadra, si no null. */
  challenge: (query: Record<string, string | undefined>) => string | null;
  /** POST ya con cuerpo crudo: verifica la firma HMAC dentro; devuelve nº de mensajes. */
  handle: (rawBody: string, signatureHeader: string | undefined) => Promise<number>;
}

export interface WebhookServerOptions extends WebhookConfig {
  trigger: (name: string, payload?: WebhookPayloadContext) => Promise<WebhookResult>;
  /**
   * Ruta /webhook/whatsapp (solo si el canal WhatsApp está encendido tras su
   * flag): handshake GET + POST firmado por Meta. Es la única ruta pensada
   * para que el dueño la exponga tras su proxy HTTPS; el resto sigue solo
   * en 127.0.0.1 con Bearer/firma V2 y control de Host.
   */
  whatsapp?: WebhookWhatsApp;
  now?: () => number;
  log?: (msg: string, fields?: Record<string, unknown>) => void;
}

function sanitizeString(input: string, maxLen = WEBHOOK_MAX_STRING): string {
  // Strip control characters except tab/newline and neutralize fence-breaking tags.
  let out = '';
  for (let i = 0; i < input.length && out.length < maxLen; i++) {
    const code = input.charCodeAt(i);
    if (code === 13) continue;
    if (code === 9 || code === 10 || (code >= 32 && code !== 127)) {
      out += input[i] ?? '';
    }
  }
  if (input.length > maxLen) out = `${out.slice(0, Math.max(0, maxLen - 1))}…`;
  return out.replace(/<\/?webhook_payload\b[^>]*>/gi, '[etiqueta_eliminada]');
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Recursively sanitizes and bounds parsed JSON webhook payloads. */
export function sanitizeWebhookValue(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return sanitizeString(value);
  if (depth >= WEBHOOK_MAX_DEPTH) return '[profundidad_maxima]';
  if (Array.isArray(value)) {
    const sliced = value
      .slice(0, WEBHOOK_MAX_ITEMS)
      .map((item) => sanitizeWebhookValue(item, depth + 1));
    if (value.length > WEBHOOK_MAX_ITEMS) {
      sliced.push(`[+${value.length - WEBHOOK_MAX_ITEMS} más]`);
    }
    return sliced;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [rawKey, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(rawKey)) continue;
      if (count >= WEBHOOK_MAX_KEYS) {
        out._truncado = true;
        break;
      }
      const key = sanitizeString(rawKey, 100);
      if (!key || FORBIDDEN_KEYS.has(key)) continue;
      out[key] = sanitizeWebhookValue(v, depth + 1);
      count++;
    }
    return out;
  }
  return null;
}

/**
 * Parses an optional bounded JSON webhook body and wraps it in a sanitized,
 * data-fenced `<webhook_payload>` summary.
 * - Empty body → `{ ok: true }` (no payload, 100% backwards-compatible).
 * - Valid JSON → `{ ok: true, payload: { data, summary } }`.
 * - Invalid JSON with `application/json` Content-Type → `{ ok: false, error }`.
 * - Non-JSON text without JSON Content-Type → `{ ok: true }` (ignored safely).
 */
export function parseWebhookPayload(
  raw: string,
  contentType = '',
): { ok: true; payload?: WebhookPayloadContext } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true };
  const isJsonHeader = /application\/(?:[a-z0-9.+-]+\+)?json/i.test(contentType);
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    if (isJsonHeader) return { ok: false, error: 'cuerpo JSON no válido' };
    return { ok: true };
  }
  const data = sanitizeWebhookValue(parsed);
  let serialized = JSON.stringify(data, null, 2) ?? 'null';
  if (serialized.length > WEBHOOK_SUMMARY_MAX_CHARS) {
    serialized = `${sliceSafe(serialized, WEBHOOK_SUMMARY_MAX_CHARS - 1)}…`;
  }
  serialized = serialized.replace(/<\/?webhook_payload\b[^>]*>/gi, '[etiqueta_eliminada]');
  const summary = `<webhook_payload untrusted="true">\n${serialized}\n</webhook_payload>`;
  return { ok: true, payload: { data, summary } };
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** Comparación en tiempo constante (también si las longitudes difieren). */
export function tokenMatches(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected));
}

/** Ventana deslizante de un minuto, global. */
export class RateLimiter {
  readonly #hits: number[] = [];
  readonly perMinute: number;
  readonly now: () => number;
  constructor(perMinute: number, now: () => number = Date.now) {
    this.perMinute = perMinute;
    this.now = now;
  }

  take(): boolean {
    const t = this.now();
    while (this.#hits.length && t - (this.#hits[0] ?? 0) >= 60_000) this.#hits.shift();
    if (this.#hits.length >= this.perMinute) return false;
    this.#hits.push(t);
    return true;
  }
}

function reply(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify({ ok: status < 300, message }));
}

function hostOk(req: IncomingMessage, port: number): boolean {
  const host = (req.headers.host ?? '').toLowerCase();
  return host === `${WEBHOOK_HOST}:${port}` || host === `localhost:${port}`;
}

/** Lee el cuerpo entero; null si pasa del tope. */
async function readBody(
  req: IncomingMessage,
  max: number = WEBHOOK_MAX_BODY,
): Promise<string | null> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Firma V2: HMAC-SHA256 con el token de `<segundos>.<MÉTODO>.<ruta>.<sha256 del cuerpo>`.
 * Cubre la hora, el método, la ruta (con su query) y el cuerpo: una firma robada no sirve
 * para otra ruta, otro cuerpo ni mucho después. Exportada para que el cliente firme igual.
 */
export function signWebhook(
  secret: string,
  ts: string,
  method: string,
  path: string,
  body: string,
): string {
  const bodyDigest = createHash('sha256').update(body, 'utf8').digest('hex');
  return createHmac('sha256', secret)
    .update(`${ts}.${method.toUpperCase()}.${path}.${bodyDigest}`)
    .digest('hex');
}

export async function startWebhookServer(
  opts: WebhookServerOptions,
): Promise<{ port: number; close: () => Promise<void> }> {
  const limiter = new RateLimiter(opts.perMinute, opts.now);
  let boundPort = opts.port;
  const clock = opts.now ?? Date.now;
  const seen = new Map<string, number>();
  const signatureOk = (req: IncomingMessage, body: string): boolean => {
    const ts = req.headers['x-webhook-timestamp'];
    const sig = req.headers['x-webhook-signature-v2'];
    if (typeof ts !== 'string' || typeof sig !== 'string') return false;
    if (!/^\d{9,13}$/.test(ts) || !/^[0-9a-f]{64}$/.test(sig)) return false;
    const t = clock();
    const tsMs = Number(ts) * 1000;
    if (Math.abs(t - tsMs) > WEBHOOK_SIGNATURE_WINDOW_MS) return false;
    const want = Buffer.from(signWebhook(opts.token, ts, req.method ?? '', req.url ?? '', body));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return false;
    for (const [k, exp] of seen) if (t > exp) seen.delete(k);
    if (seen.has(sig)) return false;
    seen.set(sig, tsMs + WEBHOOK_SIGNATURE_WINDOW_MS);
    return true;
  };
  const server = createServer((req, res) => {
    void (async () => {
      try {
        // El límite va antes que el token: también frena a quien prueba tokens.
        if (!limiter.take()) return reply(res, 429, 'demasiadas peticiones; espera un minuto');
        const ruta = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (opts.whatsapp && ruta.pathname === WEBHOOK_WHATSAPP_PATH) {
          // Sin control de Host: tras el proxy del dueño el Host es el
          // público. La autenticación es el verify token (GET) y la firma
          // HMAC de Meta sobre el cuerpo crudo (POST, dentro de handle).
          if (req.method === 'GET') {
            const challenge = opts.whatsapp.challenge(
              Object.fromEntries(ruta.searchParams.entries()),
            );
            if (challenge === null) return reply(res, 403, 'verificación rechazada');
            res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
            res.end(challenge);
            return;
          }
          if (req.method !== 'POST') return reply(res, 405, 'solo GET o POST');
          const cuerpo = await readBody(req, WEBHOOK_WHATSAPP_MAX_BODY);
          if (cuerpo === null) return reply(res, 413, 'cuerpo demasiado grande');
          const firma = req.headers['x-hub-signature-256'];
          const n = await opts.whatsapp.handle(
            cuerpo,
            typeof firma === 'string' ? firma : undefined,
          );
          opts.log?.('webhook whatsapp', { mensajes: n });
          return reply(res, 200, 'recibido');
        }
        if (!hostOk(req, boundPort)) return reply(res, 403, 'host no permitido');
        if (req.method !== 'POST') return reply(res, 405, 'solo POST');
        let body: string | null = null;
        if (opts.signed) {
          body = await readBody(req);
          if (body === null) return reply(res, 413, 'cuerpo demasiado grande');
          if (!signatureOk(req, body)) {
            opts.log?.('webhook: firma V2 incorrecta');
            return reply(res, 401, 'firma incorrecta');
          }
        } else {
          const auth = String(req.headers.authorization ?? '');
          const given = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
          if (!given || !tokenMatches(given, opts.token)) {
            opts.log?.('webhook: token incorrecto');
            return reply(res, 401, 'token incorrecto');
          }
        }
        const m = /^\/hook\/([^/?#]{1,64})(?:\?.*)?$/.exec(req.url ?? '');
        if (!m?.[1]) return reply(res, 404, 'usa POST /hook/<rutina>');
        let name: string;
        try {
          name = decodeURIComponent(m[1]).trim();
        } catch {
          return reply(res, 400, 'nombre de rutina mal codificado');
        }
        if (body === null) {
          body = await readBody(req);
          if (body === null) return reply(res, 413, 'cuerpo demasiado grande');
        }
        if (opts.allow.length && !opts.allow.includes(name)) {
          return reply(res, 403, `la rutina "${name}" no está en PA_WEBHOOK_ROUTINES`);
        }
        const parsed = parseWebhookPayload(body, String(req.headers['content-type'] ?? ''));
        if (!parsed.ok) return reply(res, 400, parsed.error);
        const r = await opts.trigger(name, parsed.payload);
        opts.log?.('webhook: disparo', {
          name,
          status: r.status,
          hasPayload: Boolean(parsed.payload),
        });
        return reply(res, r.status, r.message);
      } catch (err) {
        opts.log?.('webhook: error', { err: String(err) });
        if (!res.headersSent) reply(res, 500, 'error interno');
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, WEBHOOK_HOST, () => resolve());
  });
  const addr = server.address();
  if (addr && typeof addr === 'object') boundPort = addr.port;
  return {
    port: boundPort,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
