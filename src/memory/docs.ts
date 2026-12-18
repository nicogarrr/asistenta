import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { log } from '../log.js';
import { loadDatabaseSync } from '../sqlite.js';
import { sliceSafe } from '../text.js';
import { decodeTextFile } from '../text-decode.js';
import { withTimeout } from '../utils.js';
import { extractOfficeText, officeKind } from './office.js';
import {
  type Embedder,
  type EmbeddingCacheStore,
  fuseRrf,
  hybridRankDetailed,
  SEMANTIC_CANDIDATES,
  sharedTokens,
} from './semantic.js';

/** Total document memory: every document the user forwards is text-extracted,
 * chunked, and indexed into a per-install sqlite FTS5 table so it can be
 * queried weeks later ("what did that contract say about...?"). Facts in the
 * classic memory store are things the model decided to keep; this store keeps
 * the source material itself, so the answer can quote the document instead of
 * a paraphrase nobody verified.
 *
 * Scope is per thread key, like the note memory: a document from one chat is
 * never surfaced in another, and the doc id itself is derived from the scope,
 * so the same file forwarded to two chats lives twice and deleting one never
 * touches the other.
 */

/** One forwarded document, as the channel describes it. */
export interface IncomingDocument {
  /** Telegram file_id or equivalent: only feeds the stable id, never a path. */
  fileId: string;
  /** File name the sender gave it ("contrato-alquiler.pdf"). */
  name?: string;
  mimeType?: string;
}

export interface IndexedDocument {
  docId: string;
  title: string;
  mimeType: string;
  chunks: number;
  /** Characters actually indexed — never the pre-truncation figure. */
  chars: number;
  /** True when part of the document did not fit (length or chunk cap). The
   * caller says "partially indexed" out loud; claiming full coverage of a
   * truncated contract is how someone misses the clause on the last page. */
  truncated: boolean;
}

export interface DocSearchHit {
  docId: string;
  title: string;
  /** ISO date of when it was indexed, so "the newer one" is answerable. */
  at: string;
  /** FTS5 snippet with the match wrapped in «» markers. */
  snippet: string;
  rank: number;
  /** Type of the source (`application/pdf`, `image/ocr`, `audio/transcript`...). */
  mimeType: string;
  /** True when only part of the source fit in the index. */
  truncated: boolean;
  /** True when the hit comes from outside the chat's own scopes (owner only, with cap). */
  crossScope?: boolean;
}

/** Un fragmento indexado con su texto, candidato al reorden híbrido. */
export interface DocChunkCandidate {
  docId: string;
  title: string;
  at: number;
  text: string;
  mimeType: string;
  truncated: boolean;
}

export interface DocHybridResult {
  hits: DocSearchHit[];
  /** El embedder falló y contestó el léxico de siempre. */
  fallback: boolean;
}

export interface DocMemoryOptions {
  /** Where the sqlite file lives. */
  dbPath: string;
  /** Where the extracted plain text is mirrored for later reindex. */
  directory: string;
  /** Injected clock, so retention tests do not sleep. */
  now?: () => number;
  /** Test-only: swap the pdfjs loader to exercise timeouts without a real PDF. */
  pdfjsLoader?: () => Promise<PdfjsLike>;
  /** Test-only: shorten the extraction budget so timeout tests stay fast. */
  extractTimeoutMs?: number;
  /** Optional persistent SQLite vector cache to skip re-embedding unchanged chunks. */
  embeddingCache?: EmbeddingCacheStore;
}

/** A document bigger than this extracts more noise than signal in one pass. */
const MAX_TEXT_CHARS = 1_000_000;
/** Chunk size tuned so a chunk answers a question on its own. */
const CHUNK_CHARS = 1500;
const MAX_CHUNKS_PER_DOC = 400;
/** Extraction of one document never burns more than this, loading included. */
const EXTRACT_TIMEOUT_MS = 60_000;
const DEFAULT_SEARCH_LIMIT = 8;

/** The id is scoped on purpose: the same file_id forwarded to two chats must
 * produce two rows, or reindexing in one chat would silently delete the
 * other's memory. Telegram message ids are per-chat, so audio gets the same
 * treatment — unscoped, message 42 of chat B would evict message 42 of chat A.
 */
function docIdFor(scope: string, kind: string, ref: string): string {
  // JSON array as hash input: plain concatenation collides deterministically
  // ("a"+"doc"+"docx" === "adoc"+"doc"+"x") and a crafted scope could poison
  // another doc's id.
  return createHash('sha256')
    .update(JSON.stringify([scope, kind, ref]))
    .digest('hex')
    .slice(0, 16);
}

/** Split on paragraph boundaries, then hard-wrap whatever still overflows. */
export function chunkText(text: string, chunkChars = CHUNK_CHARS): string[] {
  const cleaned = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
  if (!cleaned) return [];
  const chunks: string[] = [];
  let current = '';
  for (const para of cleaned.split(/\n{2,}/)) {
    if (para.length > chunkChars) {
      if (current.trim()) {
        chunks.push(current.trim());
        current = '';
      }
      for (let i = 0; i < para.length; i += chunkChars) chunks.push(para.slice(i, i + chunkChars));
      continue;
    }
    if (`${current}\n\n${para}`.trim().length > chunkChars && current.trim()) {
      chunks.push(current.trim());
      current = para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

/** The slice of pdfjs we use, structural so tests can stub the loader. */
interface PdfjsLike {
  getDocument(opts: { data: Uint8Array }): {
    promise: Promise<{
      numPages: number;
      getPage(n: number): Promise<{
        getTextContent(): Promise<{ items: Array<{ str?: string }> }>;
        cleanup(): void;
      }>;
    }>;
    destroy(): Promise<void>;
  };
}

async function defaultPdfjsLoader(): Promise<PdfjsLike> {
  return (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfjsLike;
}

/** pdfjs-dist is heavy (~5 MB), so it loads on first PDF, not at daemon start.
 * The timeout wraps the WHOLE job - loading and the per-page loop - and the
 * finally destroys the task either way: without the destroy, a hostile or
 * huge PDF keeps burning CPU after the caller has already given up. */
async function extractPdfText(
  bytes: Buffer,
  loader: () => Promise<PdfjsLike>,
  timeoutMs: number,
): Promise<string> {
  // One budget over EVERYTHING: loader, getDocument and the per-page loop. A
  // hang in any of them rejects at timeoutMs; nothing is awaited bare.
  let expired = false;
  let loadingTask: ReturnType<PdfjsLike['getDocument']> | undefined;
  const destroyTask = async (): Promise<void> => {
    // The destroy itself can hang on a stuck task, so it gets its own small
    // bound; its error is swallowed either way - it is cleanup, not result.
    const task = loadingTask;
    loadingTask = undefined;
    if (task) {
      await withTimeout(
        task.destroy().catch(() => {}),
        Math.min(10_000, timeoutMs),
        'pdf destroy timed out',
      ).catch(() => {});
    }
  };
  const work = (async () => {
    const pdfjs = await loader();
    loadingTask = pdfjs.getDocument({ data: new Uint8Array(bytes) });
    if (expired) {
      // The caller already gave up while the loader was in flight: kill the
      // task we just created so "no work after the rejection" stays true.
      await destroyTask();
      throw new Error('pdf extraction timed out');
    }
    const doc = await loadingTask.promise;
    const parts: string[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      parts.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' '));
      page.cleanup();
    }
    return parts.join('\n\n');
  })();
  try {
    return await withTimeout(work, timeoutMs, 'pdf extraction timed out');
  } finally {
    expired = true;
    await destroyTask();
  }
}

/** What we know how to read today. Anything else is refused loudly at the
 * caller, because silently indexing zero bytes teaches the user to trust an
 * empty memory. */
export function canExtract(mimeType?: string, name?: string): boolean {
  if (officeKind(mimeType, name)) return true;
  if (!mimeType) return false;
  const mime = mimeType.toLowerCase();
  return (
    mime === 'application/pdf' ||
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/markdown' ||
    mime === 'application/csv'
  );
}

export async function extractText(
  bytes: Buffer,
  mimeType?: string,
  pdfjsLoader?: () => Promise<PdfjsLike>,
  timeoutMs = EXTRACT_TIMEOUT_MS,
  name?: string,
): Promise<string> {
  const office = officeKind(mimeType, name);
  if (office) return extractOfficeText(bytes, office);
  if (!mimeType) return '';
  const mime = mimeType.toLowerCase();
  if (mime === 'application/pdf')
    return extractPdfText(bytes, pdfjsLoader ?? defaultPdfjsLoader, timeoutMs);
  // Un .txt o .csv de Windows (ANSI) o UTF-16: antes se guardaba con «Facturaci�n» y luego
  // no se encontraba buscando «facturación».
  if (canExtract(mimeType)) return decodeTextFile(bytes).text;
  return '';
}

/** The sqlite FTS5 store. The scope argument the caller supplies is the ONLY
 * notion of audience: index and search must receive the same scope string
 * (the runtime passes the thread key on both paths) or nothing is findable.
 */
export class DocMemory {
  readonly #db: DatabaseSync;
  readonly #directory: string;
  readonly #now: () => number;
  readonly #pdfjsLoader?: () => Promise<PdfjsLike>;
  readonly #extractTimeoutMs: number;
  readonly #embeddingCache?: EmbeddingCacheStore;

  constructor(options: DocMemoryOptions) {
    mkdirSync(options.directory, { recursive: true });
    const DatabaseSync = loadDatabaseSync();
    this.#db = new DatabaseSync(options.dbPath);
    // Como las demás bases (src/sqlite.ts): si la copia de seguridad diaria la está
    // leyendo (VACUUM INTO) o la tiene otro proceso, una escritura espera hasta 5 s
    // en vez de fallar al instante con «database is locked» (el documento no se
    // guardaba y había que mandarlo otra vez).
    this.#db.exec('PRAGMA busy_timeout = 5000');
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS docs (
        doc_id TEXT PRIMARY KEY,
        chat_key TEXT NOT NULL,
        title TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        chars INTEGER NOT NULL,
        chunks INTEGER NOT NULL,
        truncated INTEGER NOT NULL DEFAULT 0,
        at INTEGER NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks USING fts5(
        text,
        doc_id UNINDEXED,
        chat_key UNINDEXED,
        title UNINDEXED,
        at UNINDEXED
      );
    `);
    // DBs written before the truncated column existed keep their schema:
    // CREATE IF NOT EXISTS does not add columns, so migrate explicitly.
    const cols = this.#db.prepare('PRAGMA table_info(docs)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'truncated')) {
      this.#db.exec('ALTER TABLE docs ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0');
    }
    this.#directory = options.directory;
    this.#now = options.now ?? Date.now;
    this.#pdfjsLoader = options.pdfjsLoader;
    this.#extractTimeoutMs = options.extractTimeoutMs ?? EXTRACT_TIMEOUT_MS;
    this.#embeddingCache = options.embeddingCache;
  }

  /** Index one downloaded document under a scope. Returns null when there was
   * no readable text (scanned PDF, empty file) so the caller says so instead
   * of claiming a memory it does not have. Reindexing the same (scope, file)
   * replaces it in one transaction: readers never see a half-swapped doc. */
  async index(
    scope: string,
    doc: IncomingDocument,
    bytes: Buffer,
  ): Promise<IndexedDocument | null> {
    const extracted = await extractText(
      bytes,
      doc.mimeType,
      this.#pdfjsLoader,
      this.#extractTimeoutMs,
      doc.name,
    );
    const sliced = extracted.slice(0, MAX_TEXT_CHARS);
    const allChunks = chunkText(sliced);
    if (!allChunks.length) return null;
    // Truncation is measured against the caps, never against the original
    // text: chunking normalizes whitespace, so comparing char counts would
    // flag perfectly whole documents as truncated.
    const truncated = extracted.length > sliced.length || allChunks.length > MAX_CHUNKS_PER_DOC;
    const chunks = allChunks.slice(0, MAX_CHUNKS_PER_DOC);
    const indexedChars = chunks.reduce((n, c) => n + c.length, 0);
    const docId = docIdFor(scope, 'doc', doc.fileId);
    const title = doc.name?.trim() || doc.fileId;
    const at = this.#now();
    this.#db.exec('BEGIN');
    try {
      this.#db.prepare('DELETE FROM docs WHERE doc_id = ?').run(docId);
      this.#db.prepare('DELETE FROM doc_chunks WHERE doc_id = ?').run(docId);
      this.#db
        .prepare(
          'INSERT INTO docs (doc_id, chat_key, title, mime_type, chars, chunks, truncated, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          docId,
          scope,
          title,
          doc.mimeType ?? 'unknown',
          indexedChars,
          chunks.length,
          truncated ? 1 : 0,
          at,
        );
      const insertChunk = this.#db.prepare(
        'INSERT INTO doc_chunks (text, doc_id, chat_key, title, at) VALUES (?, ?, ?, ?, ?)',
      );
      for (const chunk of chunks) insertChunk.run(chunk, docId, scope, title, at);
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
    try {
      writeFileSync(join(this.#directory, `${docId}.txt`), sliced);
    } catch (err) {
      log.warn('doc memory mirror write failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return {
      docId,
      title,
      mimeType: doc.mimeType ?? 'unknown',
      chunks: chunks.length,
      chars: indexedChars,
      truncated,
    };
  }

  /** Index a finished audio transcript so voice notes are queryable on the
   * same shelf as documents. The title is what the user said alongside, or a
   * bare marker; never an invented summary. */
  indexTranscript(
    scope: string,
    messageId: string,
    transcript: string,
    caption?: string,
  ): IndexedDocument | null {
    const allChunks = chunkText(transcript);
    if (!allChunks.length) return null;
    const truncated = allChunks.length > MAX_CHUNKS_PER_DOC;
    const chunks = allChunks.slice(0, MAX_CHUNKS_PER_DOC);
    const indexedChars = chunks.reduce((n, c) => n + c.length, 0);
    const docId = docIdFor(scope, 'audio', messageId);
    const title = caption?.trim() ? `audio: ${caption.trim()}` : `audio ${messageId}`;
    const at = this.#now();
    this.#db.exec('BEGIN');
    try {
      this.#db.prepare('DELETE FROM docs WHERE doc_id = ?').run(docId);
      this.#db.prepare('DELETE FROM doc_chunks WHERE doc_id = ?').run(docId);
      this.#db
        .prepare(
          'INSERT INTO docs (doc_id, chat_key, title, mime_type, chars, chunks, truncated, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          docId,
          scope,
          title,
          'audio/transcript',
          indexedChars,
          chunks.length,
          truncated ? 1 : 0,
          at,
        );
      const insertChunk = this.#db.prepare(
        'INSERT INTO doc_chunks (text, doc_id, chat_key, title, at) VALUES (?, ?, ?, ?, ?)',
      );
      for (const chunk of chunks) insertChunk.run(chunk, docId, scope, title, at);
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
    return {
      docId,
      title,
      mimeType: 'audio/transcript',
      chunks: chunks.length,
      chars: indexedChars,
      truncated,
    };
  }

  /** Index the text an OCR pass read off a photo, under the same scope rules as
   * everything else. The title is the caption or a bare marker, never an invented
   * description: OCR only knows the text that was visible, and the shelf says so by
   * its mime type (`image/ocr`). Returns null when nothing legible came out. */
  indexOcr(scope: string, ref: string, text: string, caption?: string): IndexedDocument | null {
    const sliced = text.slice(0, MAX_TEXT_CHARS);
    const allChunks = chunkText(sliced);
    if (!allChunks.length) return null;
    const truncated = text.length > sliced.length || allChunks.length > MAX_CHUNKS_PER_DOC;
    const chunks = allChunks.slice(0, MAX_CHUNKS_PER_DOC);
    const indexedChars = chunks.reduce((n, c) => n + c.length, 0);
    const docId = docIdFor(scope, 'image', ref);
    const title = caption?.trim() ? `foto: ${caption.trim()}` : `foto ${ref.slice(-8)}`;
    const at = this.#now();
    this.#db.exec('BEGIN');
    try {
      this.#db.prepare('DELETE FROM docs WHERE doc_id = ?').run(docId);
      this.#db.prepare('DELETE FROM doc_chunks WHERE doc_id = ?').run(docId);
      this.#db
        .prepare(
          'INSERT INTO docs (doc_id, chat_key, title, mime_type, chars, chunks, truncated, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(docId, scope, title, 'image/ocr', indexedChars, chunks.length, truncated ? 1 : 0, at);
      const insertChunk = this.#db.prepare(
        'INSERT INTO doc_chunks (text, doc_id, chat_key, title, at) VALUES (?, ?, ?, ?, ?)',
      );
      for (const chunk of chunks) insertChunk.run(chunk, docId, scope, title, at);
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
    return {
      docId,
      title,
      mimeType: 'image/ocr',
      chunks: chunks.length,
      chars: indexedChars,
      truncated,
    };
  }

  /** FTS5 search, always scoped. An empty or over-broad query returns nothing
   * rather than the whole shelf. */
  search(scope: string, query: string, limit = DEFAULT_SEARCH_LIMIT): DocSearchHit[] {
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];
    // Quote each term so user punctuation never becomes FTS syntax. Terms are
    // ANDed: an OR over user words floods the shelf with near-misses.
    const terms = trimmed.split(/\s+/).filter((w) => w.replace(/[^\p{L}\p{N}_]/gu, '').length > 0);
    if (!terms.length) return [];
    const match = terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND ');
    type SearchRow = {
      doc_id: string;
      title: string;
      at: number;
      snip: string;
      score: number;
    };
    let rows: SearchRow[];
    try {
      rows = this.#db
        .prepare(
          `SELECT doc_id, title, at, snippet(doc_chunks, 0, '«', '»', '…', 24) AS snip,
                  bm25(doc_chunks) AS score
           FROM doc_chunks
           WHERE doc_chunks MATCH ? AND chat_key = ?
           ORDER BY score
           LIMIT ?`,
        )
        .all(match, scope, limit) as SearchRow[];
    } catch (err) {
      log.warn('doc_memory: fts search failed', { err: String(err) });
      return [];
    }
    const meta = this.#db.prepare('SELECT mime_type, truncated FROM docs WHERE doc_id = ?');
    return rows.map((r) => {
      const m = meta.get(r.doc_id) as { mime_type: string; truncated: number } | undefined;
      return {
        docId: r.doc_id,
        title: r.title,
        at: new Date(r.at).toISOString(),
        snippet: r.snip,
        rank: r.score,
        mimeType: m?.mime_type ?? 'unknown',
        truncated: m?.truncated === 1,
      };
    });
  }

  /** What the shelf holds for a scope: how many sources and how many are only partly indexed. */
  /** search over several scopes (memoryScopesFor): merged by FTS rank, best first. */
  searchIn(scopes: readonly string[], query: string, limit = DEFAULT_SEARCH_LIMIT): DocSearchHit[] {
    const unique = [...new Set(scopes)];
    if (unique.length === 1) return this.search(unique[0] as string, query, limit);
    return unique
      .flatMap((scope) => this.search(scope, query, limit))
      .sort((a, b) => a.rank - b.rank)
      .slice(0, limit);
  }

  /** Ámbitos con documentos: de aquí sale el recall transversal al dueño. */
  scopes(): string[] {
    const rows = this.#db.prepare('SELECT DISTINCT chat_key FROM docs').all() as Array<{
      chat_key: string;
    }>;
    return rows.map((r) => r.chat_key).sort();
  }

  /**
   * Fragmentos que comparten al menos una palabra con la consulta (OR, no el
   * AND de `search`): la bolsa de candidatos del híbrido. Una paráfrasis sin
   * palabras en común no entra por aquí; entra por `recentChunks`.
   */
  chunksForSearch(
    scopes: readonly string[],
    query: string,
    limit = SEMANTIC_CANDIDATES,
  ): DocChunkCandidate[] {
    const unique = [...new Set(scopes)];
    if (unique.length === 0) return [];
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];
    const terms = trimmed.split(/\s+/).filter((w) => w.replace(/[^\p{L}\p{N}_]/gu, '').length > 0);
    if (!terms.length) return [];
    const match = terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' OR ');
    type ChunkRow = {
      text: string;
      doc_id: string;
      title: string;
      at: number;
    };
    let rows: ChunkRow[];
    try {
      rows = this.#db
        .prepare(
          `SELECT text, doc_id, title, at FROM doc_chunks
           WHERE doc_chunks MATCH ? AND chat_key IN (${unique.map(() => '?').join(', ')})
           ORDER BY bm25(doc_chunks) LIMIT ?`,
        )
        .all(match, ...unique, limit) as ChunkRow[];
    } catch (err) {
      log.warn('doc_memory: fts search failed', { err: String(err) });
      return [];
    }
    return rows.map((r) => ({ ...this.#chunkMeta(r), text: r.text }));
  }

  /** Los fragmentos más recientes: el relleno de la bolsa cuando el OR trae
   * pocos (una paráfrasis pura no comparte palabras con nada). */
  recentChunks(scopes: readonly string[], limit = SEMANTIC_CANDIDATES): DocChunkCandidate[] {
    const unique = [...new Set(scopes)];
    if (unique.length === 0 || limit <= 0) return [];
    const rows = this.#db
      .prepare(
        `SELECT text, doc_id, title, at FROM doc_chunks
         WHERE chat_key IN (${unique.map(() => '?').join(', ')})
         ORDER BY rowid DESC LIMIT ?`,
      )
      .all(...unique, limit) as Array<{ text: string; doc_id: string; title: string; at: number }>;
    return rows.map((r) => ({ ...this.#chunkMeta(r), text: r.text }));
  }

  #chunkMeta(r: { doc_id: string; title: string; at: number }): Omit<DocChunkCandidate, 'text'> {
    const m = this.#db
      .prepare('SELECT mime_type, truncated FROM docs WHERE doc_id = ?')
      .get(r.doc_id) as { mime_type: string; truncated: number } | undefined;
    return {
      docId: r.doc_id,
      title: r.title,
      at: r.at,
      mimeType: m?.mime_type ?? 'unknown',
      truncated: m?.truncated === 1,
    };
  }

  /**
   * Búsqueda híbrida de documentos: el léxico de siempre primero y, detrás,
   * lo que solo el semántico rescata (paráfrasis). La bolsa es OR léxico
   * (hasta `SEMANTIC_CANDIDATES`) rellenada con lo más reciente, para que una
   * consulta sin palabras en común tenga de dónde rescatar. Si el embedder
   * falla, contesta el léxico y `fallback: true`; el recall nunca se rompe.
   */
  async searchHybrid(
    scopes: readonly string[],
    query: string,
    embedder: Embedder,
    limit = DEFAULT_SEARCH_LIMIT,
  ): Promise<DocHybridResult> {
    const cap = Math.max(1, Math.floor(limit));
    const lexical = this.searchIn(scopes, query, cap);
    const seenTexts = new Set<string>();
    const candidates: DocChunkCandidate[] = [];
    for (const c of this.chunksForSearch(scopes, query)) {
      if (seenTexts.has(c.text)) continue;
      seenTexts.add(c.text);
      candidates.push(c);
    }
    if (candidates.length < 20) {
      for (const c of this.recentChunks(scopes, SEMANTIC_CANDIDATES - candidates.length)) {
        if (seenTexts.has(c.text)) continue;
        seenTexts.add(c.text);
        candidates.push(c);
      }
    }
    if (candidates.length === 0) return { hits: lexical, fallback: false };
    let ranked: Awaited<ReturnType<typeof hybridRankDetailed<DocChunkCandidate>>>;
    try {
      ranked = await hybridRankDetailed({
        query,
        items: candidates,
        text: (c) => c.text,
        lexical: (c, q) => sharedTokens(c.text, q),
        embedder,
        limit: candidates.length,
        cache: this.#embeddingCache,
        scope: 'docs',
      });
    } catch (err) {
      log.warn('semantic doc recall unavailable, lexical fallback', {
        err: err instanceof Error ? err.message : String(err),
      });
      return { hits: lexical, fallback: true };
    }
    const hits = fuseRrf({
      lexical,
      ranked,
      lexicalId: (h) => h.docId,
      semanticId: (c) => c.docId,
      toOutput: (hit, rrfScore) => ({
        docId: hit.item.docId,
        title: hit.item.title,
        at: new Date(hit.item.at).toISOString(),
        // Sin marca FTS: el fragmento entero recortado es la cita.
        snippet: sliceSafe(hit.item.text.replace(/\s+/g, ' '), 240),
        // Puntuación RRF, no bm25: menor (más negativo) es mejor, como en search.
        rank: -rrfScore,
        mimeType: hit.item.mimeType,
        truncated: hit.item.truncated,
      }),
      limit: cap,
    });
    return { hits, fallback: false };
  }

  listIn(scopes: readonly string[], limit = 20): IndexedDocument[] {
    return [...new Set(scopes)].flatMap((scope) => this.list(scope, limit)).slice(0, limit);
  }

  statsIn(scopes: readonly string[]): { docs: number; partial: number } {
    return [...new Set(scopes)]
      .map((scope) => this.stats(scope))
      .reduce((a, b) => ({ docs: a.docs + b.docs, partial: a.partial + b.partial }), {
        docs: 0,
        partial: 0,
      });
  }

  removeIn(scopes: readonly string[], docId: string): boolean {
    for (const scope of new Set(scopes)) if (this.remove(scope, docId)) return true;
    return false;
  }

  stats(scope: string): { docs: number; partial: number } {
    const r = this.#db
      .prepare(
        'SELECT count(*) AS n, coalesce(sum(truncated), 0) AS p FROM docs WHERE chat_key = ?',
      )
      .get(scope) as { n: number; p: number };
    return { docs: Number(r.n), partial: Number(r.p) };
  }

  /** Forget one source of this scope: rows, indexed text and the mirrored copy. A docId that
   * belongs to another scope is simply not found: a chat can only delete its own shelf. */
  remove(scope: string, docId: string): boolean {
    this.#db.exec('BEGIN');
    let removed = false;
    try {
      const del = this.#db
        .prepare('DELETE FROM docs WHERE doc_id = ? AND chat_key = ?')
        .run(docId, scope);
      removed = Number(del.changes) > 0;
      if (removed)
        this.#db
          .prepare('DELETE FROM doc_chunks WHERE doc_id = ? AND chat_key = ?')
          .run(docId, scope);
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
    if (removed && /^[0-9a-f]{16}$/.test(docId)) {
      try {
        rmSync(join(this.#directory, `${docId}.txt`), { force: true });
      } catch (err) {
        log.warn('doc memory mirror delete failed', { error: String(err) });
      }
    }
    return removed;
  }

  /**
   * Retention: forget every document indexed before `now - olderThanMs`, in every
   * scope, keeping the index and the mirror in step (rows, FTS chunks and the
   * mirrored `.txt`). Deleting only mirror files would leave the index pointing
   * at text that no longer exists. Returns how many documents were forgotten.
   */
  pruneOlderThan(olderThanMs: number, now = this.#now()): number {
    const cutoff = now - Math.max(0, olderThanMs);
    const ids = (
      this.#db.prepare('SELECT doc_id FROM docs WHERE at < ?').all(cutoff) as Array<{
        doc_id: string;
      }>
    ).map((r) => r.doc_id);
    if (ids.length === 0) return 0;
    this.#db.exec('BEGIN');
    try {
      const delDoc = this.#db.prepare('DELETE FROM docs WHERE doc_id = ?');
      const delChunks = this.#db.prepare('DELETE FROM doc_chunks WHERE doc_id = ?');
      for (const id of ids) {
        delDoc.run(id);
        delChunks.run(id);
      }
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
    for (const id of ids) {
      if (!/^[0-9a-f]{16}$/.test(id)) continue;
      try {
        rmSync(join(this.#directory, `${id}.txt`), { force: true });
      } catch (err) {
        log.warn('doc memory mirror delete failed', { error: String(err) });
      }
    }
    return ids.length;
  }

  /** What this scope has on the shelf, newest first. */
  list(scope: string, limit = 20): IndexedDocument[] {
    const rows = this.#db
      .prepare(
        'SELECT doc_id, title, mime_type, chunks, chars, truncated FROM docs WHERE chat_key = ? ORDER BY at DESC LIMIT ?',
      )
      .all(scope, limit) as Array<{
      doc_id: string;
      title: string;
      mime_type: string;
      chunks: number;
      chars: number;
      truncated: number;
    }>;
    return rows.map((r) => ({
      docId: r.doc_id,
      title: r.title,
      mimeType: r.mime_type,
      chunks: r.chunks,
      chars: r.chars,
      truncated: r.truncated === 1,
    }));
  }

  close(): void {
    this.#db.close();
  }
}
