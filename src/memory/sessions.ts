/**
 * Episodic memory: one row per conversation (a "session"), its turns appended
 * in order, and a summary written when the session ends.
 *
 * Why this is SQLite and not the markdown files of `src/memory.ts`: turns are
 * written on every message and searched on demand, which is exactly the access
 * pattern a database is for. Long-term memory answers "what do I know about
 * this user"; this answers "what happened, and where have we seen this before".
 *
 * Why the FTS5 index is external-content over `sessions` and `session_turns`: the index
 * is derived state. Keeping the text only in the base tables means the index can be
 * dropped and rebuilt, and it can never hold a title or summary or a turn the base
 * tables lost. The triggers are the price of that: every write fans out to the index
 * immediately, so a crash cannot leave the two out of sync for long.
 *
 * Why the turns are indexed and not only the session header: the question this feature
 * exists for is "¿qué hicimos con el gimnasio la semana pasada?", and the answer lives
 * in the messages. A title like "Seguimiento semanal" and a summary that never mentions
 * the gym would make `search('gimnasio')` miss exactly the session the user is asking
 * about. So search matches the header and the body together, and reports the turn that
 * matched as the snippet: that is the sentence the reader needs.
 *
 * Why search degrades to LIKE instead of failing: FTS5 is a compile-time SQLite
 * option and some builds ship without it. An agent that cannot search its own
 * history is worse than one that searches it slowly.
 *
 * Why MATCH input is quoted token by token: the query comes from a human and
 * FTS5 has its own query syntax. `NEAR(` or an unbalanced quote must be a
 * literal search, not a parse error in the middle of a turn.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { envSwitchOn } from '../env-flags.js';
import { log } from '../log.js';
import { memoryScopesFor, RECALL_STOPWORDS } from '../memory.js';
import { foldAccents, sliceSafe } from '../text.js';
import { resumirTurnos } from './episodica-resumenes.js';
import {
  type Embedder,
  type EmbeddingCacheStore,
  fuseRrf,
  hybridRankDetailed,
  sharedTokens,
} from './semantic.js';

/** One conversation. `endedAt` stays null while the session is still open. */
export interface Session {
  id: string;
  scope: string;
  title: string;
  startedAt: number;
  endedAt: number | null;
  summary: string | null;
}

/**
 * A search hit. `snippet` is the matching window of text: the turn that matched when
 * the hit came from the body, the summary or title otherwise.
 */
export interface SessionExport {
  session: Session;
  turns: Array<{ role: string; text: string; at: number }>;
}

export interface SessionHybridResult {
  hits: SessionHit[];
  /** El embedder falló y contestó el léxico de siempre. */
  fallback: boolean;
}

export interface SessionHit {
  sessionId: string;
  title: string;
  summary: string;
  snippet: string;
  at: number;
}

const BASE_SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  scope      TEXT,
  title      TEXT,
  started_at INTEGER,
  ended_at   INTEGER,
  summary    TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_scope ON sessions(scope, started_at);

CREATE TABLE IF NOT EXISTS session_turns (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  role       TEXT,
  text       TEXT,
  at         INTEGER
);
CREATE INDEX IF NOT EXISTS idx_session_turns_session ON session_turns(session_id, at);
`;

const FTS_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS sessions_fts USING fts5(
  title,
  summary,
  content='sessions',
  content_rowid='rowid'
);
CREATE TRIGGER IF NOT EXISTS sessions_fts_insert AFTER INSERT ON sessions BEGIN
  INSERT INTO sessions_fts (rowid, title, summary) VALUES (new.rowid, new.title, new.summary);
END;
CREATE TRIGGER IF NOT EXISTS sessions_fts_delete AFTER DELETE ON sessions BEGIN
  INSERT INTO sessions_fts (sessions_fts, rowid, title, summary)
  VALUES ('delete', old.rowid, old.title, old.summary);
END;
CREATE TRIGGER IF NOT EXISTS sessions_fts_update AFTER UPDATE ON sessions BEGIN
  INSERT INTO sessions_fts (sessions_fts, rowid, title, summary)
  VALUES ('delete', old.rowid, old.title, old.summary);
  INSERT INTO sessions_fts (rowid, title, summary) VALUES (new.rowid, new.title, new.summary);
END;

CREATE VIRTUAL TABLE IF NOT EXISTS session_turns_fts USING fts5(
  text,
  content='session_turns',
  content_rowid='id'
);
CREATE TRIGGER IF NOT EXISTS session_turns_fts_insert AFTER INSERT ON session_turns BEGIN
  INSERT INTO session_turns_fts (rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER IF NOT EXISTS session_turns_fts_delete AFTER DELETE ON session_turns BEGIN
  INSERT INTO session_turns_fts (session_turns_fts, rowid, text)
  VALUES ('delete', old.id, old.text);
END;
CREATE TRIGGER IF NOT EXISTS session_turns_fts_update AFTER UPDATE ON session_turns BEGIN
  INSERT INTO session_turns_fts (session_turns_fts, rowid, text)
  VALUES ('delete', old.id, old.text);
  INSERT INTO session_turns_fts (rowid, text) VALUES (new.id, new.text);
END;
`;

type SessionRow = {
  id: string;
  scope: string | null;
  title: string | null;
  started_at: number;
  ended_at: number | null;
  summary: string | null;
};

type HitRow = {
  id: string;
  title: string | null;
  summary: string | null;
  snippet: string | null;
  started_at: number;
};

/** One row per FTS source: `src` 0 is the session header, 1 is a matching turn. */
type FtsRow = HitRow & { src: number };

/** The LIKE fallback row: `turn` is the first matching turn text, when there is one. */
type LikeRow = {
  id: string;
  title: string | null;
  summary: string | null;
  started_at: number;
  turn: string | null;
};

function mapSession(r: SessionRow): Session {
  return {
    id: String(r.id),
    scope: r.scope ?? '',
    title: r.title ?? '',
    startedAt: Number(r.started_at),
    endedAt: r.ended_at === null ? null : Number(r.ended_at),
    summary: r.summary ?? null,
  };
}

function mapHit(r: HitRow): SessionHit {
  return {
    sessionId: String(r.id),
    title: r.title ?? '',
    summary: r.summary ?? '',
    snippet: r.snippet ?? '',
    at: Number(r.started_at),
  };
}

/** `%`, `_` and `\` are LIKE wildcards; a query containing one must stay literal. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Conversational Spanish/English stopwords common in episodic queries
 * ("¿qué hicimos con el gimnasio?", "de qué hablamos del coche") that rarely appear
 * verbatim in the matching turn and would otherwise fail FTS5's implicit AND.
 */
const SESSION_STOPWORDS: ReadonlySet<string> = new Set([
  ...RECALL_STOPWORDS,
  'hacer',
  'hice',
  'hicimos',
  'hizo',
  'hacemos',
  'haciamos',
  'dije',
  'dijimos',
  'dijo',
  'decir',
  'hablamos',
  'hablar',
  'hable',
  'vimos',
  'fuimos',
  'fui',
  'estuvimos',
  'estaba',
  'hemos',
  'he',
  'has',
  'habia',
  'hubo',
  'puedo',
  'podemos',
  'puede',
  'quiero',
  'queremos',
  'tengo',
  'tenemos',
  'estoy',
  'estamos',
  'acerca',
  'eso',
  'esa',
  'esos',
  'esas',
]);

/**
 * Wrap every meaningful token in double quotes so the query is a conjunction of
 * literal phrases. Punctuation and Spanish stopwords are stripped so natural
 * questions like "qué hicimos con el gimnasio" match turns mentioning "gimnasio".
 * If every token is a stopword (or punctuation-only), falls back to the raw tokens.
 */
export function matchQuery(query: string): string {
  const rawTokens = query.split(/\s+/).filter(Boolean);
  if (rawTokens.length === 0) return '';
  const words = query.match(/[\p{L}\p{N}]+/gu) ?? [];
  const meaningful = words.filter(
    (token) => token.length > 1 && !SESSION_STOPWORDS.has(foldAccents(token)),
  );
  const chosen = meaningful.length > 0 ? meaningful : words.length > 0 ? words : rawTokens;
  return chosen.map((token) => `"${token.replace(/"/g, '""')}"`).join(' ');
}

/** Window around the match, so the LIKE path returns something snippet-shaped. */
function windowSnippet(text: string, needle: string): string {
  const lowered = needle.toLowerCase();
  const at = text.toLowerCase().indexOf(lowered);
  if (at < 0) return text.length > 80 ? `${sliceSafe(text, 80)}…` : text;
  const start = Math.max(0, at - 30);
  const end = Math.min(text.length, at + needle.length + 30);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

function likeSnippet(title: string | null, summary: string | null, needle: string): string {
  const lowered = needle.toLowerCase();
  let text = summary ?? title ?? '';
  if (summary?.toLowerCase().includes(lowered)) text = summary;
  else if (title?.toLowerCase().includes(lowered)) text = title;
  return windowSnippet(text, needle);
}

/**
 * Group the two FTS sources by session. Order keeps the best-ranked row's position;
 * the snippet prefers a turn match, because the sentence that actually contains the
 * query is what the reader wants to see.
 */
function mergeFtsRows(rows: FtsRow[], limit: number): SessionHit[] {
  const bySession = new Map<string, { hit: SessionHit; fromTurn: boolean }>();
  for (const row of rows) {
    const id = String(row.id);
    const fromTurn = row.src === 1;
    const prev = bySession.get(id);
    if (!prev) {
      bySession.set(id, { hit: mapHit(row), fromTurn });
      continue;
    }
    if (fromTurn && !prev.fromTurn) {
      bySession.set(id, {
        hit: { ...prev.hit, snippet: row.snippet ?? prev.hit.snippet },
        fromTurn,
      });
    }
  }
  return [...bySession.values()].slice(0, limit).map((entry) => entry.hit);
}

export class SessionStore {
  /** False when this SQLite build has no FTS5: `search` then falls back to LIKE. */
  readonly ftsAvailable: boolean;

  readonly #db: DatabaseSync;
  readonly #embeddingCache?: EmbeddingCacheStore;

  constructor(opts: { db: DatabaseSync; embeddingCache?: EmbeddingCacheStore }) {
    this.#db = opts.db;
    this.#embeddingCache = opts.embeddingCache;
    this.#db.exec(BASE_SCHEMA);
    this.ftsAvailable = false;
    try {
      this.#db.exec(FTS_SCHEMA);
      this.ftsAvailable = true;
    } catch {
      // No FTS5 compiled into this SQLite, or the virtual table cannot be
      // created here. Not fatal: `search` uses LIKE over title, summary and
      // turns instead.
    }
    if (this.ftsAvailable) {
      // Only rebuild an external-content FTS5 index when its `_docsize` shadow table is
      // empty or out-of-sync with the base table (e.g. legacy DB migration or dump restore).
      // Running `rebuild` unconditionally on every boot is O(N turns) and slows startup.
      this.#rebuildIfOutOfSync('sessions', 'sessions_fts');
      this.#rebuildIfOutOfSync('session_turns', 'session_turns_fts');
    }
    try {
      // Provenance column: who opened the session, recorded at write time.
      // Databases written before it existed get it here; their rows predate
      // goal ticks entirely (capability shipped together), so 'human' is true.
      this.#db.exec("ALTER TABLE sessions ADD COLUMN origin TEXT NOT NULL DEFAULT 'human'");
    } catch {
      /* already there */
    }
  }

  #rebuildIfOutOfSync(
    baseTable: 'sessions' | 'session_turns',
    ftsTable: 'sessions_fts' | 'session_turns_fts',
  ): void {
    try {
      const base = this.#db.prepare(`SELECT COUNT(*) AS n FROM ${baseTable}`).get() as
        | { n: number }
        | undefined;
      const baseCount = Number(base?.n ?? 0);
      const indexed = this.#db.prepare(`SELECT COUNT(*) AS n FROM ${ftsTable}_docsize`).get() as
        | { n: number }
        | undefined;
      const indexedCount = Number(indexed?.n ?? 0);
      if (baseCount !== indexedCount) {
        this.#db.exec(`INSERT INTO ${ftsTable}(${ftsTable}) VALUES ('rebuild');`);
      }
    } catch {
      // A build without `_docsize` or the 'rebuild' command keeps the trigger-maintained index.
    }
  }

  begin(scope: string, title: string, origin: 'human' | 'goal-tick' = 'human'): string {
    const id = randomUUID();
    this.#db
      .prepare(
        `INSERT INTO sessions (id, scope, title, started_at, ended_at, summary, origin) VALUES (?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(id, scope, title, Date.now(), origin);
    return id;
  }

  addTurn(sessionId: string, role: string, text: string): void {
    this.#db
      .prepare('INSERT INTO session_turns (session_id, role, text, at) VALUES (?, ?, ?, ?)')
      .run(sessionId, role, text, Date.now());
  }

  /**
   * Whether a HUMAN turn opened on this scope after `sinceMs`. Provenance is
   * explicit (the origin column recorded at write time), never inferred from
   * a free-form title: a person may well start a message with "[objetivo]".
   */
  hasHumanTurnSince(scope: string, sinceMs: number): boolean {
    const row = this.#db
      .prepare(
        `SELECT COUNT(*) AS n FROM sessions WHERE scope = ? AND started_at > ? AND origin = 'human'`,
      )
      .get(scope, sinceMs) as { n: number } | undefined;
    return Number(row?.n ?? 0) > 0;
  }

  /**
   * Closing writes the summary, which is what later searches and prompts use.
   * Con PA_RESUMENES_EPISODICOS y sin resumen escrito, se guarda el
   * extractivo de los turnos (episodica-resumenes.ts): ninguna sesión
   * cerrada queda muda. Un resumen escrito por quien cierra manda siempre.
   */
  end(sessionId: string, summary: string): void {
    let texto = summary;
    if (!texto.trim() && envSwitchOn('PA_RESUMENES_EPISODICOS')) {
      const turnos = this.#db
        .prepare('SELECT role, text, at FROM session_turns WHERE session_id = ? ORDER BY id')
        .all(sessionId) as unknown as Array<{ role: string; text: string; at: number }>;
      const fila = this.#db.prepare('SELECT title FROM sessions WHERE id = ?').get(sessionId) as
        | { title: string | null }
        | undefined;
      texto = resumirTurnos(turnos, fila?.title ?? '');
    }
    this.#db
      .prepare('UPDATE sessions SET ended_at = ?, summary = ? WHERE id = ?')
      .run(Date.now(), texto, sessionId);
  }

  search(query: string, scope?: string, limit = 5): SessionHit[] {
    const needle = query.trim();
    if (!needle) return [];
    const cap = Math.max(1, Math.floor(limit));
    if (this.ftsAvailable) {
      try {
        return this.#searchFts(needle, scope, cap);
      } catch {
        // A MATCH that still throws (odd tokens, corrupt index) must not kill
        // the turn: the LIKE path answers the same question, just slower.
      }
    }
    return this.#searchLike(needle, scope, cap);
  }

  /** Ámbitos con sesiones: de aquí sale el recall transversal al dueño. */
  scopes(): string[] {
    const rows = this.#db.prepare('SELECT DISTINCT scope FROM sessions').all() as Array<{
      scope: string | null;
    }>;
    return rows.map((r) => r.scope ?? '').sort();
  }

  /**
   * Búsqueda híbrida de sesiones (`memory action=history`): el léxico de
   * siempre primero y, detrás, lo que solo el semántico rescata. La bolsa es
   * el léxico (50) más las sesiones recientes (200): una paráfrasis sin
   * palabras en común no entra por el léxico, pero sí por lo reciente. Si el
   * embedder falla, contesta el léxico y `fallback: true`.
   */
  async searchHybrid(
    query: string,
    scope: string | undefined,
    embedder: Embedder,
    limit = 5,
  ): Promise<SessionHybridResult> {
    const cap = Math.max(1, Math.floor(limit));
    const lexical = this.search(query, scope, 50);
    const seen = new Set(lexical.map((h) => h.sessionId));
    const candidates: SessionHit[] = [...lexical];
    for (const s of this.#recentForSearch(scope, 200)) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      candidates.push({
        sessionId: s.id,
        title: s.title,
        summary: s.summary ?? '',
        snippet: s.summary ?? s.title,
        at: s.startedAt,
      });
    }
    if (candidates.length === 0) return { hits: [], fallback: false };
    const text = (h: SessionHit): string => `${h.title} ${h.summary} ${h.snippet}`;
    let ranked: Awaited<ReturnType<typeof hybridRankDetailed<SessionHit>>>;
    try {
      ranked = await hybridRankDetailed({
        query,
        items: candidates,
        text,
        lexical: (h, q) => sharedTokens(text(h), q),
        embedder,
        limit: candidates.length,
        cache: this.#embeddingCache,
        scope: 'sessions',
        entryId: (h) => h.sessionId,
      });
    } catch (err) {
      log.warn('semantic session recall unavailable, lexical fallback', {
        err: err instanceof Error ? err.message : String(err),
      });
      return { hits: lexical.slice(0, cap), fallback: true };
    }
    const hits = fuseRrf({
      lexical,
      ranked,
      lexicalId: (h) => h.sessionId,
      semanticId: (h) => h.sessionId,
      toOutput: (hit) => hit.item,
      limit: cap,
    });
    return { hits, fallback: false };
  }

  /** Recent sessions matching the same thread+#main scope visibility used by `search`. */
  #recentForSearch(scope: string | undefined, limit: number): Session[] {
    const cap = Math.max(1, Math.floor(limit));
    const { filter, scopes } = scopeFilter(scope);
    const rows = this.#db
      .prepare(
        `SELECT s.id, s.scope, s.title, s.started_at, s.ended_at, s.summary
           FROM sessions s
          WHERE 1=1${filter}
          ORDER BY s.started_at DESC, s.rowid DESC LIMIT ?`,
      )
      .all(...scopes, cap) as SessionRow[];
    return rows.map(mapSession);
  }

  /**
   * Las últimas respuestas del asistente en un ámbito (un chat), lo más nuevo primero:
   * de aquí salen «los enlaces que te he mandado» (enlaces-enviados.ts).
   */
  recentAssistantTurns(scope: string, limit = 200): Array<{ text: string; at: number }> {
    const cap = Math.max(1, Math.floor(limit));
    const rows = this.#db
      .prepare(
        `SELECT t.text AS text, t.at AS at FROM session_turns t JOIN sessions s ON s.id = t.session_id
         WHERE s.scope = ? AND t.role = 'assistant' ORDER BY t.at DESC, t.id DESC LIMIT ?`,
      )
      .all(scope, cap) as Array<{ text: string; at: number }>;
    return rows.map((r) => ({ text: String(r.text ?? ''), at: Number(r.at) }));
  }

  /** Most recent first. `rowid DESC` breaks ties within the same millisecond. */
  recent(scope?: string, limit = 10): Session[] {
    const cap = Math.max(1, Math.floor(limit));
    const where = scope === undefined ? '' : ' WHERE scope = ?';
    const params: Array<string | number> = [];
    if (scope !== undefined) params.push(scope);
    params.push(cap);
    const rows = this.#db
      .prepare(
        `SELECT id, scope, title, started_at, ended_at, summary FROM sessions${where}
         ORDER BY started_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params) as SessionRow[];
    return rows.map(mapSession);
  }

  /** Sesión completa (turnos incluidos) para exportar o auditar. No redacta: el
   *  llamador decide qué hacer con el texto (aquí va al propietario). */
  exportSession(sessionId: string): SessionExport | null {
    const row = this.#db
      .prepare('SELECT id, scope, title, started_at, ended_at, summary FROM sessions WHERE id = ?')
      .get(sessionId) as SessionRow | undefined;
    if (!row) return null;
    const turns = this.#db
      .prepare('SELECT role, text, at FROM session_turns WHERE session_id = ? ORDER BY id')
      .all(sessionId) as Array<{ role: string; text: string; at: number }>;
    return {
      session: mapSession(row),
      turns: turns.map((t) => ({ role: t.role, text: t.text, at: Number(t.at) })),
    };
  }

  /**
   * Matches on the session header and on the turns at once, grouped by session. A body
   * hit reports the turn that matched: that is the sentence the reader needs, not the
   * summary that may never mention the query.
   */
  #searchFts(needle: string, scope: string | undefined, limit: number): SessionHit[] {
    // `rank` is FTS5's own relevance: best match first, not newest first.
    const { filter, scopes } = scopeFilter(scope);
    const q = matchQuery(needle);
    const params: Array<string | number> = [q, ...scopes, q, ...scopes];
    // Limit distinct sessions, not matching turns from a chatty session.
    params.push(limit);
    // The two FTS5 indexes score on different scales (bm25 depends on each index's own
    // document count and lengths): in a young store a term in most session titles gets
    // a near-zero rank, so one passing mention in a turn outranked the sessions *titled*
    // with it. Normalise each source against its own best hit (1 = best) and let the
    // header (title + summary: what the session was about) weigh double a turn mention.
    const rows = this.#db
      .prepare(
        `WITH hits AS (
           SELECT s.id AS id, s.title AS title, s.summary AS summary, s.started_at AS started_at,
                  snippet(sessions_fts, -1, '', '', '…', 10) AS snippet,
                  0 AS src, rank AS r
             FROM sessions_fts
             JOIN sessions s ON s.rowid = sessions_fts.rowid
            WHERE sessions_fts MATCH ?${filter}
           UNION ALL
           SELECT s.id AS id, s.title AS title, s.summary AS summary, s.started_at AS started_at,
                  snippet(session_turns_fts, -1, '', '', '…', 10) AS snippet,
                  1 AS src, rank AS r
             FROM session_turns_fts
             JOIN session_turns t ON t.id = session_turns_fts.rowid
             JOIN sessions s ON s.id = t.session_id
            WHERE session_turns_fts MATCH ?${filter}
         ), norm AS (
           SELECT *, CASE WHEN MIN(r) OVER (PARTITION BY src) < 0
                          THEN r / MIN(r) OVER (PARTITION BY src) ELSE 1 END AS n
             FROM hits
         )
         SELECT id, title, summary, started_at,
                COALESCE(MAX(CASE WHEN src = 1 THEN snippet END), MAX(snippet)) AS snippet,
                MAX(src) AS src,
                2 * COALESCE(MAX(CASE WHEN src = 0 THEN n END), 0)
                  + COALESCE(MAX(CASE WHEN src = 1 THEN n END), 0) AS score
           FROM norm
          GROUP BY id, title, summary, started_at
          ORDER BY score DESC, started_at DESC, id LIMIT ?`,
      )
      .all(...params) as FtsRow[];
    return mergeFtsRows(rows, limit);
  }

  /**
   * The no-FTS5 path searches the same three places with LIKE: title, summary and the
   * turns of each session. The snippet still comes from the turn that matched when the
   * body is where the needle is.
   */
  #searchLike(needle: string, scope: string | undefined, limit: number): SessionHit[] {
    const like = `%${escapeLike(needle)}%`;
    const { filter, scopes } = scopeFilter(scope);
    const params: Array<string | number> = [like, like, like, like, ...scopes];
    params.push(limit);
    const rows = this.#db
      .prepare(
        `SELECT s.id AS id, s.title AS title, s.summary AS summary, s.started_at AS started_at,
                (SELECT t.text FROM session_turns t
                  WHERE t.session_id = s.id AND t.text LIKE ? ESCAPE '\\'
                  ORDER BY t.id LIMIT 1) AS turn
           FROM sessions s
          WHERE (s.title LIKE ? ESCAPE '\\'
              OR s.summary LIKE ? ESCAPE '\\'
              OR EXISTS (SELECT 1 FROM session_turns t
                          WHERE t.session_id = s.id AND t.text LIKE ? ESCAPE '\\'))${filter}
          ORDER BY s.started_at DESC, s.rowid DESC LIMIT ?`,
      )
      .all(...params) as LikeRow[];
    return rows.map((r) => ({
      sessionId: String(r.id),
      title: r.title ?? '',
      summary: r.summary ?? '',
      snippet: r.turn ? windowSnippet(r.turn, needle) : likeSnippet(r.title, r.summary, needle),
      at: Number(r.started_at),
    }));
  }
}

/**
 * Filtro por ámbito de la búsqueda: igual que la memoria (#473), desde un hilo se
 * ve también el chat principal del mismo chat (`<chat>#main`), nunca otro chat.
 * Desde `#main` o un ámbito sin `#` solo ese ámbito.
 */
function scopeFilter(scope: string | undefined): { filter: string; scopes: string[] } {
  if (scope === undefined) return { filter: '', scopes: [] };
  const scopes = [...memoryScopesFor(scope).read];
  return { filter: ` AND s.scope IN (${scopes.map(() => '?').join(', ')})`, scopes };
}
