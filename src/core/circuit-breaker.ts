/**
 * Circuit breaker por modelo/proveedor compartido en proceso.
 *
 * Evita golpear una y otra vez un modelo que acaba de fallar por cuota,
 * autenticación, límite de ritmo o caída (5xx/red), saltando directo al
 * respaldo disponible durante la ventana de enfriamiento. Si todos los
 * candidatos están abiertos, nunca bloquea a ciegas: elige el que menos
 * tiempo restante tenga.
 */

import { isContextOverflow } from './retry.js';

export type CircuitFailureKind = 'rate_limit' | 'outage' | 'quota' | 'auth';

export interface CircuitState {
  failures: number;
  openUntilMs: number;
  kind: CircuitFailureKind;
}

export interface CircuitBreakerOptions {
  /** Enfriamiento por defecto para `rate_limit` y `outage` (ms). Por defecto 60_000. */
  cooldownMs?: number;
  /** Enfriamiento por defecto para `quota` y `auth` (ms). Por defecto 180_000. */
  longCooldownMs?: number;
  /** Fallos consecutivos para abrir en `rate_limit` / `outage`. Por defecto 2. */
  failureThreshold?: number;
  /** Fallos consecutivos para abrir en `quota` / `auth`. Por defecto 1. */
  longFailureThreshold?: number;
  /** Sobreescritura opcional por clase de fallo. */
  cooldownByKind?: Partial<Record<CircuitFailureKind, number>>;
  /** Umbral opcional por clase de fallo. */
  thresholdByKind?: Partial<Record<CircuitFailureKind, number>>;
  /** Reloj inyectable para tests. */
  now?: () => number;
}

const DEFAULT_SHORT_COOLDOWN_MS = 60_000;
const DEFAULT_LONG_COOLDOWN_MS = 180_000;
const DEFAULT_SHORT_THRESHOLD = 2;
const DEFAULT_QUOTA_THRESHOLD = 2;
const DEFAULT_AUTH_THRESHOLD = 1;

const AUTH_ERROR_RE =
  /invalid[ _]api[ _]key|incorrect api key|unauthori[sz]ed|\b401\b|\b403\b|forbidden|authentication/i;
const QUOTA_ERROR_RE =
  /insufficient_quota|billing_hard_limit|credit balance is too low|insufficient funds|\b402\b|quota|freed?tiererror|model access is disabled/i;
const RATE_LIMIT_ERROR_RE = /\b429\b|rate[ _-]?limit|too many requests/i;
const OUTAGE_ERROR_RE =
  /(?:status|error|http|code|api)[\s:=]*5\d\d\b|\b5(?:00|02|03|04|20|22|24|25|29)\b|overloaded|unavailable|bad gateway|upstream request failed|endpoint is unavailable|idle_stall|timeout|timed? ?out|socket hang up|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN|UND_ERR|fetch failed|other side closed|network ?error/i;

function normalizeKey(key: string): string {
  return key.trim().toLowerCase();
}

/** Clave normalizada `${provider}:${modelId}` para el circuit breaker. */
export function circuitModelKey(model: { provider?: string; id: string }): string {
  const id = model.id.trim().toLowerCase();
  const provider = model.provider?.trim().toLowerCase();
  return provider ? `${provider}:${id}` : id;
}

/**
 * Clasifica un mensaje de error del proveedor para decidir si abre el circuito
 * y con qué clase. Devuelve `null` para errores de contexto, abortos manuales o
 * errores no reconocidos que no deben penalizar al modelo.
 */
export function classifyCircuitError(msg: string | null | undefined): CircuitFailureKind | null {
  const text = (msg ?? '').trim();
  if (!text || /^Te detuve\b/.test(text)) return null;
  if (isContextOverflow(text) || /max_tokens_exceeded/i.test(text)) return null;
  if (AUTH_ERROR_RE.test(text)) return 'auth';
  if (QUOTA_ERROR_RE.test(text)) return 'quota';
  if (RATE_LIMIT_ERROR_RE.test(text)) return 'rate_limit';
  if (OUTAGE_ERROR_RE.test(text)) return 'outage';
  return null;
}

export class ModelCircuitBreaker {
  readonly #states = new Map<string, CircuitState>();
  readonly #cooldowns: Record<CircuitFailureKind, number>;
  readonly #thresholds: Record<CircuitFailureKind, number>;
  readonly #now: () => number;

  constructor(opts: CircuitBreakerOptions = {}) {
    const shortCd = opts.cooldownMs ?? DEFAULT_SHORT_COOLDOWN_MS;
    const longCd = opts.longCooldownMs ?? DEFAULT_LONG_COOLDOWN_MS;
    const shortTh = opts.failureThreshold ?? DEFAULT_SHORT_THRESHOLD;
    const quotaTh = opts.failureThreshold ?? DEFAULT_QUOTA_THRESHOLD;
    const authTh = opts.longFailureThreshold ?? DEFAULT_AUTH_THRESHOLD;

    this.#cooldowns = {
      rate_limit: opts.cooldownByKind?.rate_limit ?? shortCd,
      outage: opts.cooldownByKind?.outage ?? shortCd,
      quota: opts.cooldownByKind?.quota ?? longCd,
      auth: opts.cooldownByKind?.auth ?? longCd,
    };
    this.#thresholds = {
      rate_limit: opts.thresholdByKind?.rate_limit ?? shortTh,
      outage: opts.thresholdByKind?.outage ?? shortTh,
      quota: opts.thresholdByKind?.quota ?? quotaTh,
      auth: opts.thresholdByKind?.auth ?? authTh,
    };
    this.#now = opts.now ?? Date.now;
  }

  /** Registra un fallo en `key` y abre el circuito si alcanza el umbral. */
  recordFailure(key: string, kind: CircuitFailureKind, now = this.#now()): void {
    const norm = normalizeKey(key);
    if (!norm) return;
    const prev = this.#states.get(norm);
    const failures = (prev?.failures ?? 0) + 1;
    const threshold = this.#thresholds[kind];
    const cooldown = this.#cooldowns[kind];
    const openUntilMs =
      failures >= threshold
        ? Math.max(prev?.openUntilMs ?? 0, now + cooldown)
        : (prev?.openUntilMs ?? 0);
    this.#states.set(norm, { failures, openUntilMs, kind });
  }

  /** Limpia los fallos consecutivos y cierra el circuito de `key`. */
  recordSuccess(key: string): void {
    const norm = normalizeKey(key);
    if (!norm) return;
    this.#states.delete(norm);
  }

  /** Milisegundos restantes de enfriamiento (`0` si está disponible). */
  remainingMs(key: string, now = this.#now()): number {
    const norm = normalizeKey(key);
    if (!norm) return 0;
    const entry = this.#states.get(norm);
    if (!entry) return 0;
    return Math.max(0, entry.openUntilMs - now);
  }

  /** `true` si la clave sigue en enfriamiento en el instante `now`. */
  isOpen(key: string, now = this.#now()): boolean {
    return this.remainingMs(key, now) > 0;
  }

  /** Devuelve una copia del estado actual de `key`, si existe. */
  getState(key: string): CircuitState | undefined {
    const norm = normalizeKey(key);
    if (!norm) return undefined;
    const entry = this.#states.get(norm);
    return entry ? { ...entry } : undefined;
  }

  /**
   * Devuelve la primera clave disponible (no abierta). Si todas están abiertas,
   * devuelve la de menor `remainingMs` para no bloquear nunca a ciegas.
   */
  pickAvailable(keys: readonly string[], now = this.#now()): string | undefined {
    if (keys.length === 0) return undefined;
    let bestKey = keys[0];
    let bestRemaining = Number.POSITIVE_INFINITY;
    for (const key of keys) {
      const rem = this.remainingMs(key, now);
      if (rem === 0) return key;
      if (rem < bestRemaining) {
        bestRemaining = rem;
        bestKey = key;
      }
    }
    return bestKey;
  }

  /** Reinicia todos los circuitos (pensado para tests). */
  reset(): void {
    this.#states.clear();
  }
}

/** Instancia compartida por proceso entre hilos, subagentes y rutinas. */
export const sharedCircuitBreaker = new ModelCircuitBreaker();
