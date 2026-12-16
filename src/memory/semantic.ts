/**
 * S5 - recall semantico de memoria, skills y lecciones (indice vectorial local).
 *
 * La busqueda lexica (scoreEntry / scoreSkill) solo acierta cuando la consulta
 * repite las palabras exactas de la nota; el bench 9a midio 0% de acierto en
 * entradas antiguas. Este modulo reordena con embeddings locales: el modelo
 * multilingual MiniLM corre en onnxruntime-node (el mismo runtime que Whisper
 * en stt.ts), asi que cuesta 0 y ningun texto sale de la maquina.
 *
 * Decisiones deliberadas:
 *
 * - Hibrido, nunca sustituto: la puntuacion final es lexico + peso*coseno. Lo
 *   lexico sigue mandando en coincidencias exactas y el coseno solo rescata lo
 *   parafraseado. Si el embedder falla (modelo sin descargar, nativo roto),
 *   el llamador cae a lexico y el recall nunca se rompe.
 * - Encendido por defecto (PA_SEMANTIC_RECALL=0 lo apaga). La descarga del
 *   modelo nunca bloquea un chat: `createWarmEmbedder` la hace en segundo
 *   plano al arrancar y, hasta que termina, embed() falla al instante y el
 *   recall usa el lexico de siempre. Si la descarga falla (sin red) reintenta
 *   pasado un rato; mientras, lexico. Listo el modelo, se memoiza en el proceso.
 * - Cache LRU en memoria por hash del texto: releer lo ya embebido es gratis
 *   y el vector nunca se escribe a disco junto al texto (los vectores no son
 *   secretos, pero no hace falta otra copia de nada).
 */
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { envSwitch } from '../env-flags.js';
import { log } from '../log.js';
import { ORT_SIN_ESPERA_ACTIVA } from '../onnx-ahorro.js';

/** Modelo multilingue pequeno (es/en), cuantizado q8, CPU. */
export const SEMANTIC_MODEL = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
/**
 * Peso del coseno frente al lexico: scoreEntry da 4 por substring exacto y +1
 * por token, asi que una similitud 1.0 equivale a una mencion literal completa
 * y el lexico gana los empates.
 */
export const SEMANTIC_WEIGHT = 4;
/** Techo de la cache de vectores en memoria (LRU real). */
export const EMBED_CACHE_MAX = 500;
/** Tope por defecto de candidatos que se embeben por recall (evita embeber todo). */
export const SEMANTIC_CANDIDATES = 200;
/**
 * Coseno minimo para que un candidato sin coincidencia lexica sobreviva.
 * MiniLM da ~0.2-0.3 a frases sin relacion; dejar pasar todo lo positivo
 * llenaba el recall de ruido solo por activar PA_SEMANTIC_RECALL. Una
 * coincidencia lexica positiva se conserva siempre: el hibrido nunca debe
 * perder un acierto exacto por culpa del umbral.
 */
export const SEMANTIC_MIN_COSINE = 0.35;

export interface Embedder {
  embed(texts: readonly string[]): Promise<number[][]>;
  /** Solo el embedder «caliente»: empieza la descarga/carga en segundo plano (no espera). */
  warm?(): void;
}

export function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    na += av * av;
    nb += bv * bv;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

const vectorCache = new Map<string, number[]>();

/** Visible for tests: empties the process-wide vector cache. */
export function clearEmbedCache(): void {
  vectorCache.clear();
}

/** Deterministic content hash for embedding cache keys. */
export function contentHash(text: string): string {
  return createHash('sha1').update(text, 'utf8').digest('hex');
}

function getLruVector(key: string): number[] | null {
  const hit = vectorCache.get(key);
  if (!hit) return null;
  // True LRU: refresh recency on every hit so hot entries are never evicted.
  vectorCache.delete(key);
  vectorCache.set(key, hit);
  return hit;
}

function setLruVector(key: string, vec: number[], maxSize = EMBED_CACHE_MAX): void {
  if (vectorCache.has(key)) {
    vectorCache.delete(key);
  } else if (vectorCache.size >= maxSize) {
    const oldest = vectorCache.keys().next();
    if (!oldest.done) vectorCache.delete(oldest.value);
  }
  vectorCache.set(key, vec);
}

const EMBEDDING_CACHE_SCHEMA = `
CREATE TABLE IF NOT EXISTS embedding_cache (
  scope        TEXT NOT NULL,
  entry_id     TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  vector       TEXT NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (scope, entry_id, content_hash)
);
CREATE INDEX IF NOT EXISTS idx_embedding_cache_scope ON embedding_cache(scope, entry_id);
`;

/**
 * Persistent SQLite embedding cache keyed by `(scope, entry_id, content_hash)`.
 * Only stores float vectors (never raw memory prose), so restarts do not re-embed
 * unchanged memories.
 */
export class EmbeddingCacheStore {
  readonly #db: DatabaseSync;

  constructor(opts: { db: DatabaseSync }) {
    this.#db = opts.db;
    this.#db.exec(EMBEDDING_CACHE_SCHEMA);
  }

  get(scope: string, entryId: string, hash: string): number[] | null {
    const row = this.#db
      .prepare(
        `SELECT vector FROM embedding_cache WHERE scope = ? AND entry_id = ? AND content_hash = ?`,
      )
      .get(scope, entryId, hash) as { vector?: string } | undefined;
    if (!row?.vector) return null;
    try {
      const parsed: unknown = JSON.parse(row.vector);
      if (
        Array.isArray(parsed) &&
        parsed.length > 0 &&
        parsed.every((n) => typeof n === 'number' && Number.isFinite(n))
      ) {
        return parsed as number[];
      }
    } catch {
      // Corrupt row: treat as cache miss and let caller recompute.
    }
    return null;
  }

  set(scope: string, entryId: string, hash: string, vector: readonly number[]): void {
    // Drop outdated hashes for the same (scope, entry_id) when content changes.
    this.#db
      .prepare(`DELETE FROM embedding_cache WHERE scope = ? AND entry_id = ? AND content_hash != ?`)
      .run(scope, entryId, hash);
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO embedding_cache (scope, entry_id, content_hash, vector, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(scope, entryId, hash, JSON.stringify(vector), Date.now());
  }

  deleteEntry(scope: string, entryId: string): number {
    const res = this.#db
      .prepare('DELETE FROM embedding_cache WHERE scope = ? AND entry_id = ?')
      .run(scope, entryId);
    return Number(res.changes);
  }

  pruneScope(scope: string, keepEntryIds: ReadonlySet<string>): number {
    const rows = this.#db
      .prepare('SELECT DISTINCT entry_id FROM embedding_cache WHERE scope = ?')
      .all(scope) as Array<{ entry_id: string }>;
    let removed = 0;
    for (const row of rows) {
      if (!keepEntryIds.has(row.entry_id)) {
        removed += this.deleteEntry(scope, row.entry_id);
      }
    }
    return removed;
  }
}

interface CacheSlot {
  scope: string;
  entryId: string;
  hash: string;
}

async function embedCached(
  embedder: Embedder,
  texts: readonly string[],
  persistent?: { store: EmbeddingCacheStore; slots: readonly (CacheSlot | null)[] },
): Promise<number[][]> {
  const out: (number[] | null)[] = texts.map((t, i) => {
    const key = contentHash(t);
    const ramHit = getLruVector(key);
    if (ramHit) return ramHit;
    const slot = persistent?.slots[i];
    if (persistent && slot) {
      const diskHit = persistent.store.get(slot.scope, slot.entryId, slot.hash);
      if (diskHit) {
        setLruVector(key, diskHit);
        return diskHit;
      }
    }
    return null;
  });
  const missing: { idx: number; text: string }[] = [];
  out.forEach((v, i) => {
    if (v === null) missing.push({ idx: i, text: texts[i] ?? '' });
  });
  if (missing.length > 0) {
    const fresh = await embedder.embed(missing.map((m) => m.text));
    if (fresh.length !== missing.length) {
      throw new Error(`embedder devolvio ${fresh.length} vectores para ${missing.length}`);
    }
    for (const [j, m] of missing.entries()) {
      const vec = fresh[j];
      if (!vec) throw new Error('embedder devolvio un vector vacio');
      const key = contentHash(m.text);
      setLruVector(key, vec);
      const slot = persistent?.slots[m.idx];
      if (persistent && slot) {
        try {
          persistent.store.set(slot.scope, slot.entryId, slot.hash, vec);
        } catch (err) {
          log.warn('semantic recall: no se pudo guardar vector en cache persistente', {
            err: String(err),
          });
        }
      }
      out[m.idx] = vec;
    }
  }
  return out.map((v) => v ?? []);
}

export interface HybridRankOptions<T> {
  query: string;
  items: readonly T[];
  /** Text that represents the item for both scorings. */
  text: (item: T) => string;
  /** The existing lexical scorer; must agree with today's ranking. */
  lexical: (item: T, query: string) => number;
  embedder: Embedder;
  limit: number;
  /** Optional persistent SQLite vector cache to skip re-embedding unchanged entries. */
  cache?: EmbeddingCacheStore;
  /** Scope key for the persistent cache (defaults to 'default'). */
  scope?: string;
  /** Stable entry id extractor for the persistent cache (defaults to content hash). */
  entryId?: (item: T, index: number) => string;
  /** Optional hard cap on candidates scored; omitted scores all items so paraphrases with lexicalScore=0 are never dropped. */
  maxCandidates?: number;
  /**
   * Abstención léxica del llamador (memoria): si la evidencia léxica no cubre
   * la pregunta, un coseno alimentado por la palabra compartida («talla» en
   * «talla de pantalón» frente a la talla de zapatos) no la resucita. El
   * rescate semántico puro (léxico 0, paráfrasis sin solape) sigue pasando
   * por SEMANTIC_MIN_COSINE.
   */
  lexicalGate?: (item: T, query: string) => boolean;
}

export interface HybridHit<T> {
  item: T;
  score: number;
  lexicalScore: number;
  semanticScore: number;
}

/**
 * Reordena `items` con lexico + coseno y devuelve cada acierto con sus
 * puntuaciones, para que el llamador que mezcla fuentes (documentos, sesiones)
 * ordene o fusione sin re-embebir. `hybridRank` es este mismo ranking sin el
 * detalle. Solo devuelve score > 0, como el recall lexico actual. Empates:
 * gana el item mas reciente (indice mayor), el mismo desempate que
 * MemoryStore.recall.
 */
export async function hybridRankDetailed<T>(opts: HybridRankOptions<T>): Promise<HybridHit<T>[]> {
  const { query, items, text, lexical, embedder, limit, cache, maxCandidates } = opts;
  if (items.length === 0) return [];
  const lexicalEntries = items.map((item, index) => ({
    item,
    index,
    lexicalScore: lexical(item, query),
  }));
  let candidates = lexicalEntries;
  // Optional candidate cap: omitted scores all items so paraphrases are never dropped;
  // when provided, preserves top lexical hits and newest entries up to `maxCandidates`.
  if (maxCandidates !== undefined && Number.isFinite(maxCandidates)) {
    const cap = Math.max(1, Math.floor(maxCandidates));
    if (items.length > cap) {
      const sorted = [...lexicalEntries].sort(
        (a, b) => b.lexicalScore - a.lexicalScore || b.index - a.index,
      );
      const chosen = new Set(sorted.slice(0, cap).map((hit) => hit.index));
      candidates = lexicalEntries.filter((entry) => chosen.has(entry.index));
    }
  }
  const texts = candidates.map((c) => text(c.item));
  const scope = opts.scope ?? 'default';
  const persistent = cache
    ? {
        store: cache,
        slots: [
          null,
          ...candidates.map((c, i) => {
            const itemText = texts[i] ?? '';
            const hash = contentHash(itemText);
            const entryId = opts.entryId ? opts.entryId(c.item, c.index) : hash;
            return { scope, entryId, hash };
          }),
        ],
      }
    : undefined;
  const [qv, ...iv] = await embedCached(embedder, [query, ...texts], persistent);
  if (!qv) return [];
  const scored = candidates.map((entry, idx) => {
    const semanticScore = Math.max(0, cosine(qv, iv[idx] ?? []));
    return {
      item: entry.item,
      index: entry.index,
      lexicalScore: entry.lexicalScore,
      semanticScore,
      score: entry.lexicalScore + SEMANTIC_WEIGHT * semanticScore,
    };
  });
  const gate = opts.lexicalGate;
  return scored
    .filter((hit) => {
      if (hit.score <= 0) return false;
      if (gate) {
        return (
          gate(hit.item, query) ||
          (hit.lexicalScore === 0 && hit.semanticScore >= SEMANTIC_MIN_COSINE)
        );
      }
      // Un lexico positivo (aunque sea parcial) es una senal fuerte y se
      // conserva; el umbral solo poda lo que depende por completo del coseno.
      return hit.lexicalScore > 0 || hit.semanticScore >= SEMANTIC_MIN_COSINE;
    })
    .sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, limit)
    .map(({ item, score, lexicalScore, semanticScore }) => ({
      item,
      score,
      lexicalScore,
      semanticScore,
    }));
}

/**
 * Reordena `items` con lexico + coseno. Solo devuelve score > 0, como el
 * recall lexico actual. Empates: gana el item mas reciente (indice mayor),
 * el mismo desempate que MemoryStore.recall.
 */
export async function hybridRank<T>(opts: HybridRankOptions<T>): Promise<T[]> {
  return (await hybridRankDetailed(opts)).map((hit) => hit.item);
}

/** Standard Reciprocal Rank Fusion damping constant. */
export const RRF_K = 60;

export interface RrfMergeOptions<L, S> {
  lexical: readonly L[];
  ranked: readonly HybridHit<S>[];
  lexicalId: (item: L) => string;
  semanticId: (item: S) => string;
  toOutput: (hit: HybridHit<S>, rrfScore: number) => L;
  limit: number;
  k?: number;
}

/**
 * Merges lexical hits with `hybridRankDetailed` hits via Reciprocal Rank Fusion
 * (`1 / (k + rank)`), preserving lexical hit objects (snippets) on collisions
 * so semantic matches survive even when `lexical.length >= limit`.
 */
export function fuseRrf<L, S>(opts: RrfMergeOptions<L, S>): L[] {
  const cap = Math.max(1, Math.floor(opts.limit));
  const k = opts.k ?? RRF_K;
  const merged = new Map<
    string,
    { out: L; rrf: number; semScore: number; bestRank: number; lexRank: number }
  >();
  for (let i = 0; i < opts.lexical.length; i++) {
    const item = opts.lexical[i] as L;
    const id = opts.lexicalId(item);
    if (merged.has(id)) continue;
    const rank = i + 1;
    merged.set(id, {
      out: item,
      rrf: 1 / (k + rank),
      semScore: 0,
      bestRank: rank,
      lexRank: rank,
    });
  }
  // Deduplicate semantic hits by id (e.g. multiple chunks of one doc) and keep
  // pure-lexical items without cosine support from double-counting against paraphrases.
  const strongById = new Map<string, HybridHit<S>>();
  for (const hit of opts.ranked) {
    if (hit.semanticScore < SEMANTIC_MIN_COSINE) continue;
    const id = opts.semanticId(hit.item);
    const prev = strongById.get(id);
    if (
      !prev ||
      hit.semanticScore > prev.semanticScore ||
      (hit.semanticScore === prev.semanticScore && hit.score > prev.score)
    ) {
      strongById.set(id, hit);
    }
  }
  const strongSemantic = [...strongById.values()].sort(
    (a, b) => b.semanticScore - a.semanticScore || b.score - a.score,
  );
  const seenSemIds = new Set(strongById.keys());
  const partialTail: HybridHit<S>[] = [];
  for (const hit of opts.ranked) {
    if (hit.semanticScore >= SEMANTIC_MIN_COSINE) continue;
    const id = opts.semanticId(hit.item);
    if (merged.has(id) || seenSemIds.has(id)) continue;
    seenSemIds.add(id);
    partialTail.push(hit);
  }
  const semList = [...strongSemantic, ...partialTail].slice(0, cap);
  for (let j = 0; j < semList.length; j++) {
    const hit = semList[j] as HybridHit<S>;
    const id = opts.semanticId(hit.item);
    const rank = j + 1;
    const contrib = 1 / (k + rank);
    const existing = merged.get(id);
    if (existing) {
      existing.rrf += contrib;
      existing.semScore = Math.max(existing.semScore, hit.semanticScore);
      existing.bestRank = Math.min(existing.bestRank, rank);
    } else {
      merged.set(id, {
        out: opts.toOutput(hit, contrib),
        rrf: contrib,
        semScore: hit.semanticScore,
        bestRank: rank,
        lexRank: Number.POSITIVE_INFINITY,
      });
    }
  }
  return [...merged.values()]
    .sort(
      (a, b) =>
        b.rrf - a.rrf ||
        b.semScore - a.semScore ||
        a.bestRank - b.bestRank ||
        a.lexRank - b.lexRank,
    )
    .slice(0, cap)
    .map((entry) => entry.out);
}

/**
 * Solape léxico entre un texto y una consulta: cuántos tokens distintos de la
 * consulta (de más de una letra) aparecen en el texto. Es el puntuador léxico
 * de los recall híbridos sobre fragmentos y sesiones, donde no hay un
 * `scoreEntry`/`scoreSkill`: un token compartido es señal suficiente para que
 * el candidato sobreviva, y el coseno decide el orden.
 */
export function sharedTokens(text: string, query: string): number {
  const words = new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 1),
  );
  let n = 0;
  for (const token of new Set(
    query
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 1),
  )) {
    if (words.has(token)) n++;
  }
  return n;
}

/** Tipo estructural del pipeline: el import pesado queda dentro de la funcion. */
type FeaturePipeline = (
  texts: string[],
  options: { pooling: 'mean'; normalize: boolean },
) => Promise<{ data: ArrayLike<number>; dims: readonly number[] }>;

/**
 * Embedder local perezoso: el modelo se descarga a `modelsDir` en el primer
 * uso (igual que Whisper en stt.ts) y el pipeline se memoiza process-wide.
 */
export function createLocalEmbedder(modelsDir: string, model = SEMANTIC_MODEL): Embedder {
  let pipePromise: Promise<FeaturePipeline> | null = null;
  const getPipe = (): Promise<FeaturePipeline> => {
    if (!pipePromise) {
      pipePromise = (async () => {
        const { LogLevel, env, pipeline } = await import('@huggingface/transformers');
        env.cacheDir = modelsDir;
        env.logLevel = LogLevel.ERROR;
        log.info('semantic recall: cargando embeddings locales', { model });
        return (await pipeline('feature-extraction', model, {
          dtype: 'q8',
          device: 'cpu',
          session_options: ORT_SIN_ESPERA_ACTIVA,
        })) as unknown as FeaturePipeline;
      })();
      // Un fallo de descarga no debe quedar memoizado: el siguiente recall reintenta.
      pipePromise.catch(() => {
        pipePromise = null;
      });
    }
    return pipePromise;
  };
  return {
    embed: async (texts) => {
      const clean = texts.map((t) => (t.trim() ? t : ' '));
      if (clean.length === 0) return [];
      const pipe = await getPipe();
      const out = await pipe(clean, { pooling: 'mean', normalize: true });
      const hidden = out.dims[out.dims.length - 1] ?? 0;
      if (hidden === 0) throw new Error('embedder devolvio vectores vacios');
      const rows: number[][] = [];
      for (let i = 0; i < clean.length; i++) {
        rows.push(Array.from({ length: hidden }, (_, j) => out.data[i * hidden + j] ?? 0));
      }
      return rows;
    },
  };
}

/** Espera antes de reintentar una descarga que fallo (sin red, disco lleno...). */
export const WARM_RETRY_MS = 10 * 60_000;

export interface WarmOptions {
  now?: () => number;
  retryMs?: number;
}

/**
 * Envuelve un embedder para que NUNCA espere a la descarga: el primer embed()
 * (o warm()) lanza la carga en segundo plano y rechaza al instante mientras no
 * este lista; los llamadores ya caen a lexico ante un rechazo. Tras un fallo no
 * reintenta hasta pasado `retryMs`, para no martillear la red en cada recall.
 */
export function createWarmEmbedder(inner: Embedder, opts: WarmOptions = {}): Embedder {
  const now = opts.now ?? Date.now;
  const retryMs = opts.retryMs ?? WARM_RETRY_MS;
  let state: 'idle' | 'loading' | 'ready' = 'idle';
  let failedAt = Number.NEGATIVE_INFINITY;
  const start = (): void => {
    if (state !== 'idle' || now() - failedAt < retryMs) return;
    state = 'loading';
    inner.embed(['calentamiento']).then(
      () => {
        state = 'ready';
        log.info('semantic recall: modelo listo');
      },
      (err: unknown) => {
        state = 'idle';
        failedAt = now();
        log.warn('semantic recall: no se pudo cargar el modelo, sigo con lexico', {
          err: String(err),
        });
      },
    );
  };
  return {
    warm: start,
    embed: async (texts) => {
      if (state !== 'ready') {
        start();
        throw new Error('modelo semantico aun no disponible (lexico mientras tanto)');
      }
      return inner.embed(texts);
    },
  };
}

/**
 * Embedder por entorno: encendido salvo PA_SEMANTIC_RECALL=0/no/off (valor raro =
 * por defecto, encendido). Apagado devuelve undefined: lexico puro como antes.
 */
export function semanticFromEnv(modelsDir: string, env = process.env): Embedder | undefined {
  return envSwitch(env.PA_SEMANTIC_RECALL, true)
    ? createWarmEmbedder(createLocalEmbedder(modelsDir))
    : undefined;
}
