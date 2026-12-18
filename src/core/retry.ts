/**
 * Transient-failure detection for the model provider.
 *
 * `space-bunny-free` on OpenCode Zen fails intermittently with error bodies that
 * read as terminal — `400 invalid_request`, `500 Endpoint is unavailable` — and the
 * byte-identical request succeeds on the next attempt. pi's own retry logic keys off
 * transport errors, so these need re-asking explicitly.
 *
 * The danger is mistaking a *real* error for a flaky one and looping forever, so
 * the classifier is deliberately conservative: it matches on specific known-flaky
 * text, and anything unrecognised is treated as permanent.
 */
const FLAKY_MARKERS = [
  /upstream request failed/i,
  /endpoint is unavailable/i,
  // «400 invalid_request» (con guion bajo) es el cuerpo real del fallo intermitente;
  // antes solo casaba «invalid request» con espacio y ese 400 moría sin reintento.
  /invalid[ _]request/i,
  /freed?tiererror/i,
  /model access is disabled/i,
  /overloaded/i,
  /rate limit/i,
  /rate_limit_exceeded/i,
  /resource_exhausted/i,
  /too many requests/i,
  // Quota exhaustion must enter the retry loop so the loop can FALL BACK to the
  // secondary model (isQuotaError decides the swap). Without this marker a bare
  // "daily quota exhausted" was neither retried nor fallen back (auditor #162).
  /quota/i,
  /\b(429|500|502|503|504)\b/,
  /timeout/i,
  /timed out/i,
  /socket hang up/i,
  /ECONNRESET/i,
  /ETIMEDOUT/i,
  // Sin red: un fetch de Node lanza TypeError('fetch failed') y el texto llegaba
  // al chat tal cual («Fallo: fetch failed» a un «Hola») sin ningún reintento.
  /fetch failed/i,
  /ECONNREFUSED/,
  /ENOTFOUND/,
  /EAI_AGAIN/,
  /ENETUNREACH/,
  /EHOSTUNREACH/,
  /ENETDOWN/,
  /UND_ERR/,
  /other side closed/i,
  /network ?error/i,
];

/** Reasons that must never be retried, whatever else the message says. */
// Los códigos HTTP van con \b: sin límite de palabra, un id de petición o un
// timestamp que contenga «401», «402» o «404» (p. ej. `gen-1730401234`) convertía
// un 503 transitorio en permanente y el turno moría sin reintento ni fallback.
const PERMANENT_MARKERS = [
  /context length|too many tokens|maximum context/i,
  /invalid api key|unauthorized|\b401\b/i,
  /insufficient funds|\b402\b/i,
  /\b404\b/i,
  /content filter/i,
];

import { sliceSafe } from '../text.js';

/** Solo una declaración directa o un código estructurado, no menciones en prosa. */
export function isModelNotFoundError(message: string | null | undefined): boolean {
  const body = (message ?? '')
    .trim()
    .replace(/^opencode serve:\s*/i, '')
    .replace(/^(?:http\s+)?404\b(?:\s+not found\b)?[:\s]*/i, '');
  if (/^(?:model_not_found|model not found)(?:\s*[:.!]|$)/i.test(body)) return true;
  if (!body.startsWith('{')) return false;
  try {
    const payload: { code?: unknown; error?: { code?: unknown } } = JSON.parse(body);
    return payload.code === 'model_not_found' || payload.error?.code === 'model_not_found';
  } catch {
    return false;
  }
}

/**
 * Billing denial (HTTP 402 and its textual equivalents): permanent for the
 * target that returned it - retrying the same provider/model/key cannot
 * create funds - but eligible for ONE failover to a different configured
 * backup (PA_FALLBACK_MODEL / PA_FALLBACK_MODELS). It is deliberately NOT
 * transient and NOT quota: same-target retries and key rotation are the
 * wrong moves, and the agent loop handles it as a bounded target switch
 * (each configured backup at most once per run, then the turn ends).
 * The code must appear as a code (leading, after http/status/error/code, or
 * «402:»), so an id/timestamp containing "402" or a prose mention in an
 * otherwise transient error is not misread as a billing denial.
 */
const BILLING_MARKERS = [
  /^\s*(?:opencode serve:\s*)?(?:http(?:\s+error)?\s*)?402\b/i,
  /\b(?:http|status|error|code)[\s:=]*402\b/i,
  /\b402\s*[:\-–—]/,
  /payment required/i,
  /insufficient (?:account )?(?:funds|credits?|balance)/i,
  /billing_hard_limit/i,
  /credit balance is too low/i,
];

export function isBillingError(message: string | null | undefined): boolean {
  if (!message) return false;
  if (isModelNotFoundError(message)) return false;
  return BILLING_MARKERS.some((p) => p.test(message));
}

/** Nombre anterior (#2896) del mismo clasificador. */
export const isProviderBillingDenial = isBillingError;

export function isTransientProviderError(message: string | null | undefined): boolean {
  if (!message) return false;
  if (isModelNotFoundError(message) || PERMANENT_MARKERS.some((p) => p.test(message))) return false;
  return FLAKY_MARKERS.some((p) => p.test(message));
}

/**
 * Quota/rate-limit failures: the subset of transient errors where retrying the
 * SAME model is the wrong move - the free tier is exhausted and the next call
 * fails the same way. A REAL subset of isTransientProviderError (every marker
 * here is also a flaky marker), so a quota error always enters the retry loop
 * first and the loop decides the swap. Timeouts and 5xx stay same-model
 * retries (the provider hiccuped, the quota is fine). PERMANENT_MARKERS still
 * win: a 402 with "quota" in the text is a billing error (isBillingError),
 * not a free-tier hiccup, and never rotates keys or retries the same target.
 */
const QUOTA_MARKERS = [
  /\b429\b/,
  /rate limit/i,
  /rate_limit_exceeded/i,
  /resource_exhausted/i,
  /too many requests/i,
  /quota/i,
  /freed?tiererror/i,
];

/** Desbordamiento de contexto: se compacta y se reintenta, no es terminal. */
export function isContextOverflow(error: string | undefined | null): boolean {
  return (
    !!error &&
    /context length|too many tokens|maximum context|context window|prompt is too long|context_length_exceeded|context_window_exceeded|max_tokens_exceeded|input is too long|exceeds the maximum context/i.test(
      error,
    )
  );
}

export function isQuotaError(message: string | null | undefined): boolean {
  if (!message) return false;
  if (isModelNotFoundError(message) || PERMANENT_MARKERS.some((p) => p.test(message))) return false;
  return QUOTA_MARKERS.some((p) => p.test(message));
}

/**
 * Which model a run falls back to when the primary's quota dies. The env value
 * always wins; without it only the opencode-local preset gets a default - its
 * local `opencode serve` is verified to expose space-bunny-free on the same
 * endpoint and auth (see src/core/opencode-local.ts), so the swap costs
 * nothing and leaks nothing. Other presets get no silent fallback: pointing a
 * fallback at an endpoint that never registered it would fail louder than the
 * original error. A fallback equal to the primary is no fallback.
 */
export function pickFallbackModel(
  preset: string,
  envValue: string | undefined,
  primaryModel: string,
): string | undefined {
  const candidate = envValue ?? (preset === 'opencode-local' ? 'space-bunny-free' : undefined);
  if (!candidate || candidate === primaryModel) return undefined;
  return candidate;
}

export interface RetryPolicy {
  attempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = { attempts: 3, baseDelayMs: 1_500, maxDelayMs: 20_000 };

/** Full jitter: a fixed backoff synchronises every client against the same provider. */
export function retryDelay(attempt: number, policy: RetryPolicy = DEFAULT_RETRY): number {
  const ceiling = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** attempt);
  return Math.floor(Math.random() * ceiling);
}

/**
 * Espera que pide el proveedor («retry-after: 7», «try again in 2.5s»,
 * «try again in 500ms», «try again in 2 minutes»), en ms.
 * Es una espera mínima: si no cabe en el tope o el plazo del turno, no se
 * reintenta contra el mismo destino antes de tiempo.
 */
export function retryAfterMs(message: string | null | undefined): number | undefined {
  if (!message) return undefined;
  const header = /retry[- ]after["':\s]*(\d+(?:\.\d+)?)/i.exec(message);
  if (header?.[1]) {
    const ms = Number(header[1]) * 1000;
    return Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : undefined;
  }
  const phrase =
    /try again in (\d+(?:\.\d+)?)\s*(ms|m(?:ins?|inutes?)?|s(?:ecs?|econds?)?)\b/i.exec(message);
  if (!phrase?.[1] || !phrase[2]) return undefined;
  const unit = phrase[2].toLowerCase();
  const multiplier = unit === 'ms' ? 1 : unit.startsWith('m') ? 60_000 : 1000;
  const ms = Number(phrase[1]) * multiplier;
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : undefined;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    timer.unref();
    signal?.addEventListener('abort', finish, { once: true });
  });
}

export interface RetryStep {
  readonly tool: string;
  readonly action: string;
  readonly ok: boolean;
}

/**
 * Recovery note for a retry after a transient provider failure. A retry re-sends
 * the same request, and the tools that already ran in the failed attempt are NOT
 * re-run by the harness, but the model decides again from scratch: without a
 * statement of what already happened it may repeat an external effect (a message
 * sent, a form submitted). The note lists what ran, and says to verify state
 * before any consequential repeat. It is a mechanical control on the input, not
 * proof the model obeys it. Returns '' when nothing ran (a plain retry is safe).
 */
export function retryRecoveryNote(steps: readonly RetryStep[], limit = 12): string {
  if (steps.length === 0) return '';
  const shown = steps.slice(-limit);
  // La acción puede ser un comando entero de cientos de caracteres; para
  // reconocer qué ya se hizo basta su principio. Sin tope, la nota de reintento
  // (que viaja en la petición repetida) crecía con cada comando largo.
  const brief = (action: string) => (action.length > 160 ? `${sliceSafe(action, 160)}…` : action);
  const lines = shown.map(
    (s) =>
      `- ${s.tool}${s.action ? ` ${brief(s.action)}` : ''}: ${s.ok ? 'termino sin error (no prueba el efecto)' : 'dio error (pudo tener efecto parcial)'}`,
  );
  const hidden = steps.length - shown.length;
  return (
    '\n\n[Reintento por fallo transitorio del proveedor. Estas acciones YA se ejecutaron en el ' +
    'intento anterior; no las repitas a ciegas. Antes de repetir cualquier efecto externo ' +
    '(enviar, reservar, pagar, borrar, enviar formulario) comprueba el estado actual y ' +
    'continua desde donde quedo.]\n' +
    (hidden > 0 ? `(+${hidden} anteriores)\n` : '') +
    lines.join('\n')
  );
}
