import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { type HostResolver, isFetchableResolved } from '../tools/fetch.js';

/**
 * Enrutador web propio (idea tomada de treg, hecha en casa, sin depender de
 * terceros): varios backends GRATIS para buscar y leer la web, fallback
 * automatico entre ellos, tope de coste €0 y medicion por peticion.
 *
 * Reglas duras del plan que Nico aprobo por WhatsApp el 16-oct-2026
 * (mensaje 'Si revisa todo y crealo', tras el plan con tope €0 y medicion):
 *
 * 1. Tope €0 fail-closed. Un backend declara su coste por llamada; el router
 *    solo llama a los que esten por debajo del tope (por defecto 0). Un coste
 *    invalido (NaN, negativo, infinito) cuenta como "por encima del tope":
 *    nunca se llama. Si no queda ningun backend, falla en claro; NUNCA cobra.
 * 2. Fallback automatico: si un backend falla (red, 429, 5xx, contenido
 *    vacio), se intenta el siguiente y se registra el intento.
 * 3. Medicion: cada intento deja una linea JSONL con latencia, exito, chars,
 *    tokens estimados y coste. Sin URLs completas ni claves: solo el host.
 */

export type WebOp = 'search' | 'fetch';

export interface WebSearchItem {
  title: string;
  url: string;
  snippet: string;
  siteName?: string;
}

export interface WebSearchResult {
  items: WebSearchItem[];
  /** Caracteres de contenido util devuelto (para medir calidad/coste). */
  chars: number;
}

export interface WebFetchResult {
  text: string;
  chars: number;
  status?: number;
}

export interface WebBackend {
  id: string;
  ops: readonly WebOp[];
  /** Coste declarado por llamada en EUR. 0 = gratis. */
  costPerCallEur: number;
  search?(
    query: string,
    opts: { maxResults: number; signal?: AbortSignal },
  ): Promise<WebSearchResult>;
  fetch?(url: string, opts: { maxChars: number; signal?: AbortSignal }): Promise<WebFetchResult>;
}

/** HTTP tipado para que la política no dependa de leer el texto del proveedor. */
export class WebSearchHttpError extends Error {
  readonly status: number;

  constructor(backend: string, status: number) {
    super(`${backend} search HTTP ${status}`);
    this.name = 'WebSearchHttpError';
    this.status = status;
  }
}

/** En el perfil público, la cuota detiene la búsqueda; no se rota ni se repite. */
export class WebSearchBackpressure extends Error {
  readonly retryable = false;

  constructor() {
    super('El buscador limitó las consultas. Esta búsqueda no se repite automáticamente.');
    this.name = 'WebSearchBackpressure';
  }
}

export function requireSearchActive(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Búsqueda cancelada.', 'AbortError');
}

export function requireFetchActive(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Lectura web cancelada.', 'AbortError');
}

export interface WebMetric {
  ts: string;
  op: WebOp;
  backend: string;
  ok: boolean;
  latencyMs: number;
  /** Chars ENTREGADOS al modelo (post-truncado), no el tamano original de la pagina. */
  chars: number;
  /** Estimacion tokens ~= chars entregados /4 (regla comun para texto ES/EN). */
  estTokens: number;
  costEur: number;
  host?: string;
  /** Clase de error (sin mensaje: un mensaje puede arrastrar datos de la peticion). */
  error?: string;
}

export interface RouteSuccess<T> {
  via: string;
  result: T;
  attempts: Array<{ backend: string; ok: boolean; latencyMs: number; error?: string }>;
}

/** Coste declarado valido: finito, >= 0. Cualquier otra cosa cierra el paso. */
function declaredCostOk(cost: number): boolean {
  return Number.isFinite(cost) && cost >= 0;
}

export interface WebRouterOptions {
  backends: WebBackend[];
  /** Tope de coste por llamada en EUR. Por defecto 0: solo backends declarados gratis. */
  maxCostEur?: number;
  /** JSONL de metricas; undefined = no persiste (tests). */
  metricsPath?: string;
  /** Tope del fichero de métricas; por defecto METRICS_MAX_BYTES. */
  metricsMaxBytes?: number;
  /**
   * Puerta SSRF previa a routeFetch. Por defecto la misma que la tool fetch
   * (lexical + DNS). El guard vive AQUI (ademas de en la tool web y en el
   * backend remoto) para que ningun consumidor del router la esquive.
   */
  validateFetchUrl?: (url: string, resolve?: HostResolver) => Promise<boolean>;
}

/**
 * Una línea por petición web, para siempre: en un PC que usa la búsqueda a diario el
 * fichero crecía sin fin. Al pasar del tope se queda la mitad más reciente (las
 * estadísticas solo necesitan una muestra reciente).
 */
export const METRICS_MAX_BYTES = 512 * 1024;

async function capMetricsFile(path: string, maxBytes: number): Promise<void> {
  if ((await stat(path)).size <= maxBytes) return;
  const lines = (await readFile(path, 'utf8')).split('\n').filter((l) => l.trim());
  let kept: string[] = [];
  let size = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? '';
    if (size + line.length + 1 > maxBytes / 2) break;
    kept.push(line);
    size += line.length + 1;
  }
  kept = kept.reverse();
  const tmp = `${path}.tmp`;
  await writeFile(tmp, kept.length ? `${kept.join('\n')}\n` : '', 'utf8');
  await rename(tmp, path);
}

export class WebRouter {
  private readonly opts: WebRouterOptions;

  constructor(opts: WebRouterOptions) {
    this.opts = opts;
  }

  private get maxCostEur(): number {
    return this.opts.maxCostEur ?? 0;
  }

  /** Backends que pueden hacer la operacion Y caben en el tope, en orden. */
  eligible(op: WebOp): WebBackend[] {
    return this.opts.backends.filter(
      (b) =>
        b.ops.includes(op) &&
        declaredCostOk(b.costPerCallEur) &&
        b.costPerCallEur <= this.maxCostEur,
    );
  }

  private async record(m: WebMetric): Promise<void> {
    const path = this.opts.metricsPath;
    if (!path) return;
    try {
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, `${JSON.stringify(m)}\n`, 'utf8');
      await capMetricsFile(path, this.opts.metricsMaxBytes ?? METRICS_MAX_BYTES);
    } catch {
      // La metrica nunca rompe la peticion: peor caso, se pierde una linea.
    }
  }

  async routeSearch(
    query: string,
    opts: {
      maxResults?: number;
      host?: string;
      signal?: AbortSignal;
      stopOnRateLimit?: boolean;
    } = {},
  ): Promise<RouteSuccess<WebSearchResult>> {
    requireSearchActive(opts.signal);
    const candidates = this.eligible('search').filter((b) => b.search);
    if (candidates.length === 0) {
      throw new Error(
        `No hay ningun backend de busqueda dentro del tope (${this.maxCostEur} €): solo se llaman backends declarados a coste <= tope. Configura una clave gratuita (web:tinyfishApiKey en el vault) o intentalo mas tarde.`,
      );
    }
    const attempts: RouteSuccess<WebSearchResult>['attempts'] = [];
    for (const backend of candidates) {
      requireSearchActive(opts.signal);
      const search = backend.search?.bind(backend);
      if (!search) continue;
      const started = Date.now();
      let result: WebSearchResult;
      try {
        result = await search(query, {
          maxResults: opts.maxResults ?? 8,
          ...(opts.signal ? { signal: opts.signal } : {}),
        });
        requireSearchActive(opts.signal);
        if (result.items.length === 0) throw new Error('0 resultados');
      } catch (err) {
        const latencyMs = Date.now() - started;
        const error = opts.signal?.aborted
          ? 'AbortError'
          : err instanceof Error
            ? err.name
            : 'Error';
        attempts.push({ backend: backend.id, ok: false, latencyMs, error });
        await this.record({
          ts: new Date().toISOString(),
          op: 'search',
          backend: backend.id,
          ok: false,
          latencyMs,
          chars: 0,
          estTokens: 0,
          costEur: backend.costPerCallEur,
          host: opts.host,
          error,
        });
        requireSearchActive(opts.signal);
        if (opts.stopOnRateLimit && err instanceof WebSearchHttpError && err.status === 429) {
          throw new WebSearchBackpressure();
        }
        continue;
      }
      const latencyMs = Date.now() - started;
      attempts.push({ backend: backend.id, ok: true, latencyMs });
      await this.record({
        ts: new Date().toISOString(),
        op: 'search',
        backend: backend.id,
        ok: true,
        latencyMs,
        chars: result.chars,
        estTokens: Math.ceil(result.chars / 4),
        costEur: backend.costPerCallEur,
        host: opts.host,
      });
      requireSearchActive(opts.signal);
      return { via: backend.id, result, attempts };
    }
    throw new Error(
      `Todos los backends de busqueda dentro del tope fallaron: ${attempts
        .map((a) => `${a.backend} (${a.error ?? 'error'})`)
        .join(
          ', ',
        )}. Tope: ${this.maxCostEur} € (solo se llamaron backends declarados a coste <= tope).`,
    );
  }

  async routeFetch(
    url: string,
    opts: { maxChars?: number; host?: string; signal?: AbortSignal } = {},
  ): Promise<RouteSuccess<WebFetchResult>> {
    requireFetchActive(opts.signal);
    // SSRF antes de elegir backend: un backend remoto no debe eludir un
    // bloqueo que el directo rechazaria. Limite declarado: URL inicial.
    const validate = this.opts.validateFetchUrl ?? isFetchableResolved;
    if (!(await validate(url))) {
      throw new Error(
        `me niego a leer ${url}: solo URLs http(s) publicas, nada de direcciones locales o privadas`,
      );
    }
    requireFetchActive(opts.signal);
    const candidates = this.eligible('fetch').filter((b) => b.fetch);
    if (candidates.length === 0) {
      throw new Error(
        `No hay ningun backend de lectura web dentro del tope (${this.maxCostEur} €): solo se llaman backends declarados a coste <= tope.`,
      );
    }
    const attempts: RouteSuccess<WebFetchResult>['attempts'] = [];
    for (const backend of candidates) {
      requireFetchActive(opts.signal);
      const started = Date.now();
      let success: RouteSuccess<WebFetchResult> | undefined;
      try {
        const fetchFn = backend.fetch?.bind(backend);
        if (!fetchFn) continue;
        const result = await fetchFn(url, {
          maxChars: opts.maxChars ?? 20_000,
          ...(opts.signal ? { signal: opts.signal } : {}),
        });
        requireFetchActive(opts.signal);
        if (result.chars === 0) {
          throw new Error('contenido vacio');
        }
        // Medimos lo ENTREGADO (text post-truncado), no el original: una
        // pagina de 81528 chars entrega 20028 y eso es lo que cuesta leer.
        const deliveredChars = result.text.length;
        const latencyMs = Date.now() - started;
        attempts.push({ backend: backend.id, ok: true, latencyMs });
        await this.record({
          ts: new Date().toISOString(),
          op: 'fetch',
          backend: backend.id,
          ok: true,
          latencyMs,
          chars: deliveredChars,
          estTokens: Math.ceil(deliveredChars / 4),
          costEur: backend.costPerCallEur,
          host: opts.host,
        });
        success = { via: backend.id, result, attempts };
      } catch (err) {
        const latencyMs = Date.now() - started;
        const error = opts.signal?.aborted
          ? 'AbortError'
          : err instanceof Error
            ? err.name
            : 'Error';
        attempts.push({ backend: backend.id, ok: false, latencyMs, error });
        await this.record({
          ts: new Date().toISOString(),
          op: 'fetch',
          backend: backend.id,
          ok: false,
          latencyMs,
          chars: 0,
          estTokens: 0,
          costEur: backend.costPerCallEur,
          host: opts.host,
          error,
        });
      }
      requireFetchActive(opts.signal);
      if (success) return success;
    }
    throw new Error(
      `Todos los backends de lectura web dentro del tope fallaron: ${attempts
        .map((a) => `${a.backend} (${a.error ?? 'error'})`)
        .join(
          ', ',
        )}. Tope: ${this.maxCostEur} € (solo se llamaron backends declarados a coste <= tope).`,
    );
  }
}

export interface BackendStats {
  backend: string;
  op: WebOp;
  calls: number;
  ok: number;
  okPct: number;
  p50Ms: number;
  p95Ms: number;
  totalChars: number;
  totalEstTokens: number;
  totalCostEur: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx] ?? 0;
}

/** Agrega el JSONL de metricas por backend y operacion. Lineas rotas se ignoran. */
export function aggregateMetrics(metrics: WebMetric[]): BackendStats[] {
  const groups = new Map<string, WebMetric[]>();
  for (const m of metrics) {
    const key = `${m.op}::${m.backend}`;
    const list = groups.get(key) ?? [];
    list.push(m);
    groups.set(key, list);
  }
  const out: BackendStats[] = [];
  for (const [key, list] of [...groups.entries()].sort()) {
    const lat = list.map((m) => m.latencyMs).sort((a, b) => a - b);
    const ok = list.filter((m) => m.ok).length;
    const sep = key.indexOf('::');
    out.push({
      backend: key.slice(sep + 2),
      op: key.slice(0, sep) as WebOp,
      calls: list.length,
      ok,
      okPct: Math.round((ok / list.length) * 1000) / 10,
      p50Ms: percentile(lat, 50),
      p95Ms: percentile(lat, 95),
      totalChars: list.reduce((s, m) => s + m.chars, 0),
      totalEstTokens: list.reduce((s, m) => s + m.estTokens, 0),
      totalCostEur: list.reduce((s, m) => s + m.costEur, 0),
    });
  }
  return out;
}

/** Lee el JSONL de metricas; archivo ausente = sin metricas todavia. */
export async function readMetrics(path: string): Promise<WebMetric[]> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    return [];
  }
  const out: WebMetric[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as WebMetric;
      if (parsed && typeof parsed.backend === 'string' && typeof parsed.op === 'string') {
        out.push(parsed);
      }
    } catch {
      // Linea corrupta: se salta.
    }
  }
  return out;
}
