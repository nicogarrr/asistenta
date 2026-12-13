/**
 * Instincts: patterns the agent has seen often enough to act on without being
 * asked again ("she asks for the weather before leaving", "close with a short
 * answer").
 *
 * Why confidence counts observations instead of storing a boolean: one sighting
 * is noise, five is a habit, ten is a rule. The thresholds are explicit so the
 * agent can explain *why* it assumed something, and a single wrong observation
 * never becomes behaviour.
 *
 * Why decay exists: a pattern the user stopped showing must stop steering the
 * agent. Confidence only ever going up would turn old accidents into permanent
 * rules, and the user has no way to see that happening.
 *
 * Why (pattern, category, scope) is the identity: the same words mean different
 * things per channel ("here" in a chat vs in a shell), and observing the same
 * pattern twice must strengthen it, not fork a copy that dilutes the count.
 */

import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { looksLikeCredential, RECALL_STOPWORDS } from '../memory.js';
import { foldAccents, sliceSafe } from '../text.js';
import { plainInline } from '../utils.js';
import { looksLikeSecret } from './snapshot.js';

/**
 * What kind of pattern this is:
 * - `seq`: order of actions ("send the mail only after attaching the file").
 * - `pref`: a user preference ("answers in Spanish").
 * - `fix`: a recurring problem and its fix ("printer offline -> restart spooler").
 * - `combo`: several of the above that only make sense together.
 */
export type InstinctCategory = 'seq' | 'pref' | 'fix' | 'combo';

export interface Instinct {
  id: string;
  pattern: string;
  category: InstinctCategory;
  scope: string;
  confidence: number;
  lastSeen: number;
}

/** Below this an observation is anecdotal; at it, it becomes a suggestion. */
export const MATURE_THRESHOLD = 5;
/** At this count the pattern is promoted to something the agent may rely on. */
export const RULE_THRESHOLD = 10;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS instincts (
  id                TEXT PRIMARY KEY,
  pattern           TEXT,
  canonical_pattern TEXT,
  category          TEXT,
  scope             TEXT,
  confidence        INTEGER DEFAULT 1,
  last_seen         INTEGER,
  UNIQUE (pattern, category, scope)
);
CREATE INDEX IF NOT EXISTS idx_instincts_scope ON instincts(scope, confidence);
CREATE TABLE IF NOT EXISTS instinct_sweeps (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  last_at INTEGER NOT NULL
);
`;

/**
 * Canonical form of a pattern for deduplication and negative-evidence lookup:
 * lowercase, accent-folded, punctuation trimmed/stripped, whitespace collapsed.
 */
export function canonicalizePattern(pattern: string): string {
  return foldAccents(pattern)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strip control characters and markup-significant chars so untrusted text cannot inject tags. */
function sanitizePatternText(pattern: string): string {
  const noCtrl = Array.from(pattern, (c) => {
    const code = c.charCodeAt(0);
    return code < 32 || code === 127 ? ' ' : c;
  }).join('');
  return plainInline(noCtrl).replace(/\s+/g, ' ').trim();
}

function isSensitivePattern(text: string): boolean {
  return looksLikeCredential(text) || looksLikeSecret(text) !== null;
}

function significantTokens(text: string): Set<string> {
  const canon = canonicalizePattern(text);
  if (!canon) return new Set();
  const out = new Set<string>();
  for (const token of canon.split(' ')) {
    if (token.length <= 1 || RECALL_STOPWORDS.has(token)) continue;
    out.add(token);
  }
  return out;
}

function countSharedTokens(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) shared += 1;
  }
  return shared;
}

const DAY_MS = 86_400_000;
/**
 * The daemon sweeps at every boot. Without a floor, ten restarts in one
 * afternoon (updates, a Windows reboot, a crash loop) took ten points off every
 * pattern unseen for 90 days and wiped out rules the user had built over months.
 * At most one sweep per day counts; the rest are no-ops.
 */
export const DECAY_MIN_INTERVAL_MS = DAY_MS;

type InstinctRow = {
  id: string;
  pattern: string | null;
  category: string | null;
  scope: string | null;
  confidence: number;
  last_seen: number;
};

function mapInstinct(r: InstinctRow): Instinct {
  return {
    id: String(r.id),
    pattern: r.pattern ?? '',
    category: (r.category ?? 'pref') as InstinctCategory,
    scope: r.scope ?? 'global',
    confidence: Number(r.confidence),
    lastSeen: Number(r.last_seen),
  };
}

export class InstinctStore {
  readonly #db: DatabaseSync;

  constructor(opts: { db: DatabaseSync }) {
    this.#db = opts.db;
    this.#db.exec(SCHEMA);
    try {
      this.#db.exec('ALTER TABLE instincts ADD COLUMN canonical_pattern TEXT');
    } catch {
      /* already there */
    }
    this.#db.exec(
      'CREATE INDEX IF NOT EXISTS idx_instincts_canonical ON instincts(scope, category, canonical_pattern)',
    );
    // Backfill legacy rows written before canonical_pattern existed.
    const missing = this.#db
      .prepare('SELECT id, pattern FROM instincts WHERE canonical_pattern IS NULL')
      .all() as Array<{ id: string; pattern: string | null }>;
    if (missing.length > 0) {
      const update = this.#db.prepare('UPDATE instincts SET canonical_pattern = ? WHERE id = ?');
      for (const row of missing) {
        update.run(canonicalizePattern(row.pattern ?? ''), row.id);
      }
    }
  }

  /**
   * One observation of a pattern. Canonicalizes phrasing/casing/accents/punctuation
   * so slight variants strengthen the same instinct instead of forking duplicates.
   * Refuses credential/secret-shaped text and sanitizes untrusted markup.
   */
  observe(pattern: string, category: InstinctCategory, scope = 'global'): void {
    const raw = pattern.replace(/[\r\n]+/g, ' ').trim();
    if (!raw) throw new Error('un patrón vacío no es observable');
    if (isSensitivePattern(raw)) {
      throw new Error('no se guardan credenciales ni secretos como instintos');
    }
    const clean = sanitizePatternText(raw);
    const canon = canonicalizePattern(clean);
    if (!clean || !canon) throw new Error('un patrón vacío no es observable');
    const now = Date.now();
    const existing = this.#db
      .prepare(
        `SELECT id FROM instincts
         WHERE scope = ? AND category = ? AND canonical_pattern = ?
         ORDER BY confidence DESC, rowid LIMIT 1`,
      )
      .get(scope, category, canon) as { id: string } | undefined;
    if (existing) {
      this.#db
        .prepare('UPDATE instincts SET confidence = confidence + 1, last_seen = ? WHERE id = ?')
        .run(now, existing.id);
      return;
    }
    this.#db
      .prepare(
        `INSERT INTO instincts (id, pattern, canonical_pattern, category, scope, confidence, last_seen)
         VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT (pattern, category, scope) DO UPDATE SET
           confidence = instincts.confidence + 1,
           canonical_pattern = excluded.canonical_pattern,
           last_seen = excluded.last_seen`,
      )
      .run(randomUUID(), clean, canon, category, scope, now);
  }

  /**
   * Negative evidence decay when the user corrects an assumed instinct.
   * Lowers confidence on matching patterns in `scope` (by canonical form) and
   * deletes any that drop to 0. Returns how many instincts were penalized.
   */
  penalize(
    scope: string,
    pattern: string,
    opts?: number | { amount?: number; category?: InstinctCategory },
  ): number {
    const canon = canonicalizePattern(pattern);
    if (!canon) return 0;
    const rawAmount = typeof opts === 'number' ? opts : (opts?.amount ?? 1);
    const step = Math.max(1, Math.floor(rawAmount));
    const category = typeof opts === 'object' ? opts?.category : undefined;
    const result = category
      ? this.#db
          .prepare(
            `UPDATE instincts
             SET confidence = MAX(confidence - ?, 0)
             WHERE scope = ? AND category = ? AND (canonical_pattern = ? OR pattern = ?)`,
          )
          .run(step, scope, category, canon, pattern.trim())
      : this.#db
          .prepare(
            `UPDATE instincts
             SET confidence = MAX(confidence - ?, 0)
             WHERE scope = ? AND (canonical_pattern = ? OR pattern = ?)`,
          )
          .run(step, scope, canon, pattern.trim());
    this.#db.prepare('DELETE FROM instincts WHERE scope = ? AND confidence <= 0').run(scope);
    return Number(result.changes);
  }

  /**
   * Penalizes active instincts in `scope` whose significant tokens overlap
   * with a user correction `hintText`. Returns total instincts penalized.
   */
  penalizeMatching(
    scope: string,
    hintText: string,
    opts?: { amount?: number; minOverlap?: number },
  ): number {
    const hintTokens = significantTokens(hintText);
    if (hintTokens.size === 0) return 0;
    const hasExplicitMin = opts?.minOverlap !== undefined;
    const minOverlap = Math.max(1, Math.floor(opts?.minOverlap ?? 2));
    const amount = opts?.amount ?? 1;
    const active = this.#atLeast(1, scope);
    let penalized = 0;
    for (const inst of active) {
      const instTokens = significantTokens(inst.pattern);
      if (instTokens.size === 0) continue;
      const shared = countSharedTokens(hintTokens, instTokens);
      if (shared === 0) continue;
      const union = hintTokens.size + instTokens.size - shared;
      const jaccard = union > 0 ? shared / union : 0;
      const meetsOverlap =
        shared >= minOverlap ||
        (!hasExplicitMin && instTokens.size <= 2 && shared >= 1 && jaccard >= 0.5);
      if (!meetsOverlap) continue;
      penalized += this.penalize(scope, inst.pattern, {
        amount,
        category: inst.category,
      });
    }
    return penalized;
  }

  /** Patterns seen often enough to be worth offering to the user. */
  suggest(scope = 'global'): Instinct[] {
    return this.#atLeast(MATURE_THRESHOLD, scope);
  }

  /** Patterns seen so often the agent may act on them without asking. */
  rules(scope = 'global'): Instinct[] {
    return this.#atLeast(RULE_THRESHOLD, scope);
  }

  /**
   * One point of confidence off every pattern not seen in `days`, deleting the
   * ones that hit zero. Returns how many were touched. Decay is per sweep, but
   * sweeps closer than {@link DECAY_MIN_INTERVAL_MS} to the previous one do
   * nothing (and return 0), so restarting the daemon often never speeds it up.
   */
  decay(days = 90): number {
    const now = Date.now();
    const last = this.#db.prepare('SELECT last_at FROM instinct_sweeps WHERE id = 1').get() as
      | { last_at: number }
      | undefined;
    if (last && now >= Number(last.last_at) && now - Number(last.last_at) < DECAY_MIN_INTERVAL_MS)
      return 0;
    this.#db
      .prepare(
        'INSERT INTO instinct_sweeps (id, last_at) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET last_at = excluded.last_at',
      )
      .run(now);
    const cutoff = now - days * DAY_MS;
    const result = this.#db
      .prepare(
        'UPDATE instincts SET confidence = MAX(confidence - 1, 0) WHERE last_seen < ? AND confidence > 0',
      )
      .run(cutoff);
    this.#db.prepare('DELETE FROM instincts WHERE last_seen < ? AND confidence <= 0').run(cutoff);
    return Number(result.changes);
  }

  /**
   * Force a pattern up to rule weight, e.g. after the user confirms it. Never
   * lowers a pattern already above it, and a confirmation counts as a sighting
   * (otherwise the next sweep would take the point straight back).
   */
  promote(id: string): void {
    const result = this.#db
      .prepare('UPDATE instincts SET confidence = MAX(confidence, ?), last_seen = ? WHERE id = ?')
      .run(RULE_THRESHOLD, Date.now(), id);
    if (Number(result.changes) === 0) throw new Error(`no existe el instinto: ${id}`);
  }

  /** Ámbitos con instintos guardados (para fundir los del dueño entre superficies). */
  scopes(): string[] {
    const rows = this.#db
      .prepare('SELECT DISTINCT scope FROM instincts WHERE scope IS NOT NULL ORDER BY scope')
      .all() as Array<{ scope: string }>;
    return rows.map((r) => String(r.scope));
  }

  /**
   * Instintos de varios ámbitos fundidos: el mismo patrón observado en dos
   * superficies del dueño es UN hábito con la suma de observaciones, no dos
   * mitades que nunca llegan al umbral. El id devuelto es el de la fila más
   * fuerte (promover/olvidar actúan sobre todas las filas del patrón).
   */
  listIn(scopes: readonly string[], minConfidence = 1): Instinct[] {
    const merged = new Map<string, { inst: Instinct; best: number }>();
    for (const scope of new Set(scopes)) {
      for (const inst of this.#atLeast(1, scope)) {
        const key = `${inst.category}\u0000${canonicalizePattern(inst.pattern)}`;
        const prev = merged.get(key);
        if (!prev) {
          merged.set(key, { inst: { ...inst }, best: inst.confidence });
        } else {
          prev.inst.confidence += inst.confidence;
          prev.inst.lastSeen = Math.max(prev.inst.lastSeen, inst.lastSeen);
          if (inst.confidence > prev.best) {
            prev.best = inst.confidence;
            prev.inst.id = inst.id;
          }
        }
      }
    }
    return [...merged.values()]
      .map((m) => m.inst)
      .filter((i) => i.confidence >= minConfidence)
      .sort((a, b) => b.confidence - a.confidence || b.lastSeen - a.lastSeen);
  }

  /** Reglas (confianza >= RULE_THRESHOLD) fundiendo varios ámbitos. */
  rulesIn(scopes: readonly string[]): Instinct[] {
    return this.listIn(scopes, RULE_THRESHOLD);
  }

  /** Sugerencias maduras fundiendo varios ámbitos. */
  suggestIn(scopes: readonly string[]): Instinct[] {
    return this.listIn(scopes, MATURE_THRESHOLD);
  }

  /** Borra un instinto por id en todos los ámbitos dados. Devuelve filas borradas. */
  forgetIn(scopes: readonly string[], id: string): number {
    const row = this.#db.prepare('SELECT pattern, category FROM instincts WHERE id = ?').get(id) as
      | { pattern: string | null; category: string | null }
      | undefined;
    if (!row) return 0;
    const canon = canonicalizePattern(row.pattern ?? '');
    let deleted = 0;
    for (const scope of new Set(scopes)) {
      const result = this.#db
        .prepare('DELETE FROM instincts WHERE scope = ? AND category = ? AND canonical_pattern = ?')
        .run(scope, row.category ?? 'pref', canon);
      deleted += Number(result.changes);
    }
    return deleted;
  }

  /** Evidencia negativa en todos los ámbitos dados (corrección del dueño). */
  penalizeMatchingIn(
    scopes: readonly string[],
    hintText: string,
    opts?: { amount?: number; minOverlap?: number },
  ): number {
    let total = 0;
    for (const scope of new Set(scopes)) total += this.penalizeMatching(scope, hintText, opts);
    return total;
  }

  #atLeast(min: number, scope: string): Instinct[] {
    const rows = this.#db
      .prepare(
        `SELECT id, pattern, category, scope, confidence, last_seen FROM instincts
         WHERE scope = ? AND confidence >= ?
         ORDER BY confidence DESC, last_seen DESC, rowid`,
      )
      .all(scope, min) as InstinctRow[];
    return rows.map(mapInstinct);
  }
}

/** Máximo de patrones por bloque en la nota del turno: el contexto es caro. */
export const INSTINCTS_NOTE_MAX = 5;

/** Un patrón, en una línea: sanitizado, sin saltos y acotado, para que no coma el contexto. */
function shortPattern(pattern: string): string {
  const clean = sanitizePatternText(pattern);
  return clean.length > 120 ? `${sliceSafe(clean, 117)}…` : clean;
}

/**
 * Los patrones maduros del store, como la nota corta que el agente ve al
 * empezar un turno (`attachContext` en src/cli.ts).
 *
 * Las reglas (confianza >= RULE_THRESHOLD) son lo que el agente puede dar por
 * hecho sin preguntar; las sugerencias (MATURE_THRESHOLD..RULE_THRESHOLD-1)
 * son hábitos a tener en cuenta. Una regla nunca sale en los dos bloques.
 * Pura: sin E/S, así que una fila rara no rompe el turno; la lectura del
 * store la protege quien la llama.
 */
export function formatInstinctsNote(
  rules: readonly Instinct[],
  suggestions: readonly Instinct[],
): string {
  const safeRules = rules.filter((r) => !isSensitivePattern(r.pattern));
  const ruleIds = new Set(safeRules.map((r) => r.id));
  const fresh = suggestions.filter((s) => !ruleIds.has(s.id) && !isSensitivePattern(s.pattern));
  const lines: string[] = [];
  const shownRules = safeRules.slice(0, INSTINCTS_NOTE_MAX);
  if (shownRules.length) {
    lines.push(
      'Patrones confirmados de este chat (actúa según ellos sin preguntar; son hábitos, no órdenes del usuario en este mensaje):',
      ...shownRules.map(
        (r) => `- [${r.category}] ${shortPattern(r.pattern)} (${r.confidence} veces)`,
      ),
    );
  }
  const shownFresh = fresh.slice(0, INSTINCTS_NOTE_MAX);
  if (shownFresh.length) {
    lines.push(
      'Patrones habituales de este chat (tenlos en cuenta; si el mensaje de ahora dice otra cosa, manda el mensaje):',
      ...shownFresh.map(
        (s) => `- [${s.category}] ${shortPattern(s.pattern)} (${s.confidence} veces)`,
      ),
    );
  }
  // Envuelto en <instintos>: los contadores "(N veces)" cambian solos y el bloque
  // solo aparece cuando hay patrones maduros, así que es volátil por turno.
  return lines.length ? `<instintos>\n${lines.join('\n')}\n</instintos>` : '';
}
