/**
 * Consolidacion nocturna de memoria: fusiona duplicados y resume, a mano y
 * con copia recuperable, nunca inventando datos.
 *
 * El problema: cada hecho duradero entra como una bala nueva (memory.ts) y los
 * hechos auto-guardados del perfil (usermodel.ts) se anaden solos. Al cabo de
 * semanas el mismo hecho aparece 3 veces con distinta redaccion, el recall
 * devuelve ruido repetido y PERFIL.md gasta su presupuesto en copias.
 *
 * Lo que hace una pasada:
 *
 * 1. Copia de seguridad recuperable ANTES de tocar nada: cada fichero que se
 *    va a modificar se copia intacto a `<backupDir>/<fecha>/`. La consolidacion
 *    nunca borra sin esa copia; ademas, en los scopes de memoria la fusion usa
 *    `supersedes`, asi que las balas viejas quedan en el propio fichero,
 *    auditables, solo ocultas al recall.
 * 2. Agrupa duplicados dentro de cada scope: texto identico salvo acentos y
 *    mayusculas, uno contenido en otro, o solape de tokens alto (Jaccard). Con
 *    embedder (PA_SEMANTIC_RECALL=1) tambien une parafrais por coseno; sin el
 *    la pasada es 100% determinista y sigue funcionando.
 * 3. Fusiona: se queda el texto canonico (el mas reciente; a igual fecha, el
 *    mas completo) y crea una bala nueva que supersede a las demas con la
 *    etiqueta `consolidada`. El texto siempre es una de las balas originales:
 *    resumir aqui es elegir y juntar, no parafrasear — parafrasear con un
 *    modelo podria inventar, y una memoria que inventa es peor que una
 *    repetida.
 * 4. PERFIL.md se deduplica igual por su API publica (load/removeEntries/
 *    appendEntry), con la misma copia previa.
 *
 * Encendida por defecto desde asis-memoria-8 (PA_MEMORY_CONSOLIDATE=0 la
 * apaga) y enganchada al tick de 10 minutos como el backup de las 03:00.
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { localDay, wallClock } from '../datecontext.js';
import { log } from '../log.js';
import {
  currentMemorySource,
  type MemoryEntry,
  type MemoryStore,
  memoriaCaducada,
  PINNED_MEMORY_TAGS,
} from '../memory.js';
import type { EntityExtractor } from './entity-extract.js';
import type { EntityGraphStore } from './entity-graph.js';
import * as review from './review.js';
import type { Embedder } from './semantic.js';
import { cosine } from './semantic.js';
import { ENTRY_SEPARATOR, looksLikeSecret, type MemorySnapshot } from './snapshot.js';

/** Etiqueta que llevan las balas creadas por una fusion. */
export const CONSOLIDATE_TAG = 'consolidada';
/** Solape de tokens (Jaccard) a partir del cual dos balas son el mismo hecho. */
export const JACCARD_THRESHOLD = 0.8;
/** Coseno minimo para unir parafrais cuando hay embedder. Alto a proposito. */
export const COSINE_THRESHOLD = 0.92;
/** Longitud minima para la regla de "uno contiene al otro". */
const CONTAIN_MIN = 12;
/** Cada dia a partir de las 03:00 locales, una vez cada 20 h (como el backup). */
const DAY_MS = 24 * 3_600_000;
/** Hora local en la que se abre la ventana diaria de consolidacion. */
export const CONSOLIDATION_DAILY_HOUR = 4;
/** Solape minimo del predicado para considerar que dos balas hablan de lo mismo. */
const POLARITY_OVERLAP = 0.6;
/** Marcadores de negacion reconocidos (siempre sobre texto plegado). */
const NEGATION_WORDS = new Set(['no', 'nunca', 'jamas']);

export function isConsolidationDue(now: Date, lastRunMs: number): boolean {
  return wallClock(now).hour >= 3 && now.getTime() - lastRunMs > DAY_MS - 4 * 3_600_000;
}

/** Inicio de la ventana diaria en hora local, no en UTC. */
function dailyWindowStart(now: Date): number {
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    CONSOLIDATION_DAILY_HOUR,
  ).getTime();
}

/**
 * La ventana diaria ya esta abierta (por defecto, desde las 04:00 locales).
 * Por si sola no sabe si hoy ya se ejecuto: eso lo decide consolidationDue.
 */
export function shouldConsolidateDaily(now: Date): boolean {
  return now.getTime() >= dailyWindowStart(now);
}

/**
 * Toca consolidar hoy. Sin ejecucion previa, en cuanto se abre la ventana;
 * con ella, solo si la ultima pasada fue antes de la ventana de hoy. Asi una
 * caida a las 04:05 se recupera esa misma manana y no se repite en el dia.
 */
export function consolidationDue(lastRunMs: number | undefined, now: Date): boolean {
  if (!shouldConsolidateDaily(now)) return false;
  if (lastRunMs === undefined || !Number.isFinite(lastRunMs)) return true;
  return lastRunMs < dailyWindowStart(now);
}

/** Misma normalizacion en todo el modulo: acentos, mayusculas y espacios fuera. */
export function foldText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(text: string): Set<string> {
  return new Set(
    foldText(text)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((t) => t.length > 1),
  );
}

export function tokenJaccard(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / (ta.size + tb.size - shared);
}

interface NegationSplit {
  negated: boolean;
  /** Texto plegado sin los marcadores de negacion. */
  core: string;
}

/** Separa una bala en "niega / no niega" y el predicado que queda. */
function splitNegation(text: string): NegationSplit {
  const folded = foldText(text);
  const parts = folded.split(/[^\p{L}\p{N}]+/u).filter((token) => token.length > 0);
  const negated = parts.some((token) => NEGATION_WORDS.has(token));
  if (!negated) return { negated: false, core: folded };
  return {
    negated: true,
    core: parts.filter((token) => !NEGATION_WORDS.has(token)).join(' '),
  };
}

/** Mismo predicado: igual, contenido o con solape de tokens suficiente. */
function sharesPredicate(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= CONTAIN_MIN && b.length >= CONTAIN_MIN && (a.includes(b) || b.includes(a))) {
    return true;
  }
  return tokenJaccard(a, b) >= POLARITY_OVERLAP;
}

/**
 * Una bala afirma y la otra niega el mismo predicado ("vive en Madrid" /
 * "no vive en Madrid", "nunca come carne" / "come carne"). Son informacion
 * distinta, no un duplicado: fusionarlas borraria una de las dos versiones.
 */
export function isPolarityConflict(a: string, b: string): boolean {
  const left = splitNegation(a);
  const right = splitNegation(b);
  if (left.negated === right.negated) return false;
  const negated = left.negated ? left : right;
  const affirmative = left.negated ? right : left;
  return sharesPredicate(negated.core, affirmative.core);
}

/** Duplicado lexico: identicas plegadas, contenidas o con solape de tokens alto. */
export function lexicalDuplicate(a: string, b: string): boolean {
  const fa = foldText(a);
  const fb = foldText(b);
  if (!fa || !fb) return false;
  // Una contradiccion no es un duplicado: se conservan las dos versiones.
  if (isPolarityConflict(fa, fb)) return false;
  if (fa === fb) return true;
  if (
    fa.length >= CONTAIN_MIN &&
    fb.length >= CONTAIN_MIN &&
    (fa.includes(fb) || fb.includes(fa))
  ) {
    return true;
  }
  return tokenJaccard(a, b) >= JACCARD_THRESHOLD;
}

export interface DuplicateGroup<T> {
  /** Indice (dentro del array de entrada) de la bala canonica que se queda. */
  canonical: number;
  /** Indices de las balas que la fusion absorbe. */
  absorbed: number[];
  /** Referencia al item canonico, comoda para el llamador. */
  item: T;
}

interface Groupable {
  text: string;
  date: string;
  supersededBy: string | null;
  caduca?: string;
  tema?: string;
  tags?: readonly string[];
}

/**
 * El canonico de un grupo: la bala mas reciente; a igual fecha, la de texto
 * mas largo (la mas completa). Nunca una mezcla: el texto ganador existe ya.
 */
function pickCanonical<T extends Groupable>(items: T[], indices: number[]): number {
  let best = indices[0] ?? 0;
  for (const i of indices) {
    const cur = items[i];
    const win = items[best];
    if (!cur || !win) continue;
    if (cur.date > win.date || (cur.date === win.date && cur.text.length > win.text.length)) {
      best = i;
    }
  }
  return best;
}

export interface GroupDuplicatesOptions<T = unknown> {
  embedder?: Embedder;
  cosineThreshold?: number;
  onPolarityConflict?: (a: T, b: T) => void;
}

/**
 * Agrupa las balas que dicen lo mismo. Union-find sobre pares duplicados:
 * si A~B y B~C, las tres viajan juntas aunque A y C difieran mas del umbral.
 * Las balas ya superseded no entran: estan ocultas al recall y su historia no
 * se toca. Sin embedder es determinista; con embedder, el coseno alto une
 * ademas parafrais.
 */
export async function groupDuplicates<T extends Groupable>(
  items: readonly T[],
  opts: GroupDuplicatesOptions<T> = {},
): Promise<DuplicateGroup<T>[]> {
  const live: number[] = [];
  const day = localDay();
  for (const [i, item] of items.entries()) {
    // Ni al modelo ni a revisión van notas vencidas. Las reglas aprendidas
    // tienen su propio ciclo de aprobación y no se heredan por similitud.
    if (item.supersededBy !== null || memoriaCaducada(item, day)) continue;
    if (item.tags?.some((t) => PINNED_MEMORY_TAGS.includes(t))) continue;
    live.push(i);
  }
  const parent = new Map<number, number>(live.map((i) => [i, i]));
  const find = (i: number): number => {
    let root = i;
    while (parent.get(root) !== root) root = parent.get(root) ?? root;
    return root;
  };
  const union = (a: number, b: number): void => {
    parent.set(find(a), find(b));
  };

  const vectors = new Map<number, number[]>();
  if (opts.embedder && live.length > 1) {
    try {
      const embe = await opts.embedder.embed(live.map((i) => items[i]?.text ?? ''));
      live.forEach((idx, k) => {
        const v = embe[k];
        if (v) vectors.set(idx, v);
      });
    } catch (err) {
      // Sin vectores la pasada sigue con lo lexico: nunca se rompe por el modelo.
      log.warn('memory consolidation: embedder failed, falling back to lexical', {
        err: String(err),
      });
    }
  }
  const threshold = opts.cosineThreshold ?? COSINE_THRESHOLD;
  const disputed = new Set<number>();

  for (let a = 0; a < live.length; a++) {
    for (let b = a + 1; b < live.length; b++) {
      const ia = live[a] ?? 0;
      const ib = live[b] ?? 0;
      const itemA = items[ia];
      const itemB = items[ib];
      const ta = itemA?.text ?? '';
      const tb = itemB?.text ?? '';
      // La guarda de polaridad manda sobre lexico y coseno: dos versiones
      // contradictorias del mismo hecho se quedan ambas, aunque el modelo las
      // vea casi identicas.
      if (isPolarityConflict(ta, tb) || review.isContradiction(ta, tb)) {
        disputed.add(ia);
        disputed.add(ib);
        if (itemA && itemB) opts.onPolarityConflict?.(itemA, itemB);
        continue;
      }
      // No mover temas ni cambiar la vigencia por deduplicación.
      if (itemA?.tema !== itemB?.tema || itemA?.caduca !== itemB?.caduca) continue;
      let dup = lexicalDuplicate(ta, tb);
      if (!dup) {
        const va = vectors.get(ia);
        const vb = vectors.get(ib);
        if (va && vb && cosine(va, vb) >= threshold) dup = true;
      }
      if (dup) union(ia, ib);
    }
  }

  const byRoot = new Map<number, number[]>();
  for (const i of live) {
    const root = find(i);
    byRoot.set(root, [...(byRoot.get(root) ?? []), i]);
  }
  const groups: DuplicateGroup<T>[] = [];
  for (const members of byRoot.values()) {
    // Un tercer vecino semántico tampoco puede unir dos versiones opuestas.
    if (members.length < 2 || members.some((i) => disputed.has(i))) continue;
    const canonical = pickCanonical(items as T[], members);
    groups.push({
      canonical,
      absorbed: members.filter((i) => i !== canonical),
      item: items[canonical] as T,
    });
  }
  return groups;
}

export interface ConsolidateScopeResult {
  scope: string;
  /** Balas absorbidas (quedan en el fichero, marcadas superseded). */
  merged: number;
  /** Balas nuevas creadas por fusion. */
  created: number;
}

/**
 * Aplica los grupos ya calculados: una bala nueva con el texto canonico que
 * supersede a TODAS las del grupo, canonica incluida. Si la canonica se
 * quedara viva junto a la fusionada, serian dos balas identicas vivas y la
 * siguiente pasada las volveria a fusionar: la fusion sustituye al grupo
 * entero, no solo a las absorbidas.
 */
export function applyScopeGroups(
  store: MemoryStore,
  scope: string,
  entries: readonly MemoryEntry[],
  groups: readonly DuplicateGroup<MemoryEntry>[],
): ConsolidateScopeResult {
  let merged = 0;
  let created = 0;
  for (const group of groups) {
    const members = [group.canonical, ...group.absorbed].map((i) => entries[i]);
    if (!members.every((e): e is MemoryEntry => e !== undefined)) continue;
    try {
      if (!store.mergeCurrent(scope, members, CONSOLIDATE_TAG)) continue;
      merged += members.length;
      created += 1;
    } catch (err) {
      // Una fusion que falla no frena las demas: se deja como estaba y se anota.
      log.warn('memory consolidation: merge failed', { scope, err: String(err) });
    }
  }
  return { scope, merged, created };
}

/**
 * Fusiona los duplicados de un scope. Nada se borra: cada bala absorbida
 * queda en el fichero con `superseded-by`, y el llamador ya hizo copia del
 * fichero intacto antes de llamar aqui.
 */
export async function consolidateScope(
  store: MemoryStore,
  scope: string,
  opts: { embedder?: Embedder } = {},
): Promise<ConsolidateScopeResult> {
  const entries = store.all(scope);
  const groups = await groupDuplicates(entries, opts);
  return applyScopeGroups(store, scope, entries, groups);
}

export interface ConsolidateProfileResult {
  removed: number;
  appended: number;
}

interface ProfileGroupable {
  text: string;
  date: string;
  supersededBy: null;
}

function parseProfileEntries(snapshot: MemorySnapshot): string[] {
  return snapshot
    .load()
    .split(ENTRY_SEPARATOR)
    .map((e) => e.trim())
    .filter((e) => e.length > 0);
}

/**
 * Aplica grupos ya calculados sobre PERFIL.md sin volver a ejecutar
 * `groupDuplicates`. Comprueba `looksLikeSecret(canonical)` ANTES de borrar nada.
 */
export function applyProfileGroups(
  snapshot: MemorySnapshot,
  entries: readonly string[],
  groups: readonly DuplicateGroup<ProfileGroupable>[],
): ConsolidateProfileResult {
  if (groups.length === 0) return { removed: 0, appended: 0 };

  const removeExactFolded = new Set<string>();
  const toAppend: string[] = [];
  let pendingRemoved = 0;

  for (const group of groups) {
    const canonical = entries[group.canonical];
    if (!canonical) continue;
    // Check secret BEFORE touching/deleting any entries so a refusal never causes data loss.
    const secretReason = looksLikeSecret(canonical);
    if (secretReason) {
      log.warn('memory consolidation: profile canonical refused as secret', {
        reason: secretReason,
      });
      continue;
    }
    const memberIndices = [...new Set([group.canonical, ...group.absorbed])].filter(
      (i) => typeof entries[i] === 'string',
    );
    if (memberIndices.length < 2) continue;
    for (const idx of memberIndices) {
      const text = entries[idx];
      if (text !== undefined) removeExactFolded.add(foldText(text));
    }
    toAppend.push(canonical);
  }

  if (toAppend.length === 0) return { removed: 0, appended: 0 };

  // Remove only entries whose exact normalized text matches a member of a consolidated group,
  // preserving unrelated entries that merely contain a member as a substring.
  const kept: string[] = [];
  for (const entry of entries) {
    if (removeExactFolded.has(foldText(entry))) {
      pendingRemoved += 1;
    } else {
      kept.push(entry);
    }
  }
  if (pendingRemoved === 0) return { removed: 0, appended: 0 };

  // savePerfil sustituye el documento completo: si cambió durante el
  // cálculo, incluso una línea ajena a la fusión, deja la pasada para mañana.
  const current = parseProfileEntries(snapshot);
  if (current.length !== entries.length || entries.some((e, i) => current[i] !== e)) {
    return { removed: 0, appended: 0 };
  }
  const nextEntries = [...kept, ...toAppend];
  const saved = snapshot.savePerfil(nextEntries.join(ENTRY_SEPARATOR));
  if (!saved.ok) {
    log.warn('memory consolidation: profile save refused', {
      reason: saved.reason ?? saved.error,
    });
    return { removed: 0, appended: 0 };
  }
  return { removed: pendingRemoved, appended: toAppend.length };
}

/**
 * Deduplica PERFIL.md por su API publica. La copia recuperable la hace el
 * llamador antes de entrar. Comprueba `looksLikeSecret(canonical)` ANTES de
 * borrar nada, y borra solo entradas exactamente coincidentes (normalizadas),
 * nunca por subcadena amplia.
 */
export async function consolidateProfile(
  snapshot: MemorySnapshot,
  opts: { embedder?: Embedder } = {},
): Promise<ConsolidateProfileResult> {
  const entries = parseProfileEntries(snapshot);
  const asGroupable = entries.map((text) => ({ text, date: '', supersededBy: null }));
  const groups = await groupDuplicates(asGroupable, opts);
  return applyProfileGroups(snapshot, entries, groups);
}

export interface ConsolidationReport {
  scopes: ConsolidateScopeResult[];
  profile: ConsolidateProfileResult;
  /** Copias recuperables escritas antes de modificar (rutas absolutas). */
  backups: string[];
  skippedScopes: string[];
  /** Memoria por temas: hechos que salieron de `general` hacia su tema. */
  reclasificados?: number;
  /** Contradicciones nuevas enviadas a la cola de revision. */
  contradictionsQueued?: number;
  /** Enlaces entidad-hecho escritos en el grafo (si se paso `entities`). */
  entitiesLinked?: number;
}

export interface EntityLinkingOpts {
  graph: EntityGraphStore;
  extract: EntityExtractor;
  /** Hechos como mucho por pasada (coste del modelo barato acotado). */
  maxFacts?: number;
}

/** Una lectura por lote después de la espera, no una por cada identificador.
 * La hora de inicio del proceso no congela el día válido de una nota.
 */
function currentSources(store: MemoryStore, scopes: readonly string[]) {
  const current = new Map<string, (e: MemoryEntry) => boolean>();
  const day = localDay();
  for (const [scope, entries] of store.allByScope(scopes)) {
    current.set(scope, currentMemorySource(entries, day));
  }
  return (scope: string, entry: MemoryEntry) => current.get(scope)?.(entry) ?? false;
}

/**
 * Grafo de entidades: persona/proyecto/fecha de los hechos que la pasada
 * dejo escritos en los scopes tocados. El perfil queda fuera a proposito:
 * habla del propio usuario y el extractor lo descartaria. El grafo es un
 * extra sobre la consolidacion: se enlaza lo mas reciente primero y cualquier
 * fallo del extractor ya viene acotado (lote vacio), nunca rompe la pasada.
 */
export async function linkEntitiesInScopes(
  store: MemoryStore,
  scopes: readonly string[],
  opts: EntityLinkingOpts,
  nowMs: number,
): Promise<number> {
  const maxFacts = Math.max(1, Math.floor(opts.maxFacts ?? 150));
  const scheduled = localDay(nowMs);
  const actual = localDay();
  const today = actual > scheduled ? actual : scheduled;
  const facts: Array<{ scope: string; entry: MemoryEntry }> = [];
  for (const [scope, entries] of store.allByScope(scopes)) {
    for (const entry of entries) {
      if (entry.supersededBy !== null) continue;
      // Un hecho con caducidad ya vencida no pasa por el modelo: gastar una
      // llamada en texto muerto y conservar sus entidades sería doble error.
      if (memoriaCaducada(entry, today)) continue;
      facts.push({ scope, entry });
    }
  }
  // Lo nuevo primero: con tope, el grafo cubre lo que mas se consulta.
  const batch = facts.slice(-maxFacts);
  if (batch.length === 0) return 0;
  const extracted = await opts.extract(batch.map((f) => f.entry.text));
  const valid = currentSources(store, [...new Set(batch.map((f) => f.scope))]);
  let linked = 0;
  for (let i = 0; i < batch.length; i++) {
    const fact = batch[i];
    // No volver a enlazar lo olvidado o corregido mientras se extraía.
    if (!fact || !valid(fact.scope, fact.entry)) continue;
    for (const ent of extracted[i] ?? []) {
      const entityId = opts.graph.upsert(ent.kind, ent.name, nowMs);
      if (entityId == null) continue;
      opts.graph.link(entityId, 'fact', `${fact.scope}:${fact.entry.id}`, nowMs);
      linked++;
    }
  }
  return linked;
}

interface PendingContradiction {
  a: string;
  b: string;
  aId?: string;
  bId?: string;
  note?: string;
}

function sameContradictionIds(
  existing: review.ReviewItem,
  candidate: PendingContradiction,
): boolean {
  if (!existing.aId || !existing.bId || !candidate.aId || !candidate.bId) return false;
  return (
    (existing.aId === candidate.aId && existing.bId === candidate.bId) ||
    (existing.aId === candidate.bId && existing.bId === candidate.aId)
  );
}

function sameContradictionTexts(
  existing: review.ReviewItem,
  candidate: PendingContradiction,
): boolean {
  const ea = foldText(existing.a);
  const eb = foldText(existing.b);
  const ca = foldText(candidate.a);
  const cb = foldText(candidate.b);
  return (ea === ca && eb === cb) || (ea === cb && eb === ca);
}

function queueContradictions(
  reviewQueuePath: string,
  candidates: readonly PendingContradiction[],
): number {
  if (candidates.length === 0) return 0;
  let existing: review.ReviewItem[];
  try {
    existing = [...review.list(reviewQueuePath)];
  } catch (err) {
    log.warn('memory consolidation: review queue list failed', { err: String(err) });
    return 0;
  }
  let queued = 0;
  for (const candidate of candidates) {
    const duplicate = existing.some(
      (item) => sameContradictionIds(item, candidate) || sameContradictionTexts(item, candidate),
    );
    if (duplicate) continue;
    try {
      const added = review.append(reviewQueuePath, candidate);
      existing.push(added);
      if (existing.length > review.REVIEW_MAX_ITEMS) {
        existing = existing.slice(-review.REVIEW_MAX_ITEMS);
      }
      queued += 1;
    } catch (err) {
      log.warn('memory consolidation: review queue append failed', { err: String(err) });
    }
  }
  return queued;
}

function dayStamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Una pasada completa: copia recuperable de todo lo que pueda cambiar, luego
 * fusiona scope a scope y el perfil. Si no hay duplicados en un fichero, ese
 * fichero no se copia ni se toca.
 */
export async function runConsolidation(opts: {
  store: MemoryStore;
  snapshot: MemorySnapshot;
  /** Raiz de las copias recuperables, p.ej. `<stateDir>/memory-consolidation`. */
  backupDir: string;
  embedder?: Embedder;
  now?: Date;
  /** Ruta opcional de la cola de contradicciones para revision manual. */
  reviewQueuePath?: string;
  /** Grafo de entidades (extractor con LLM barato). Sin el, la pasada no lo toca. */
  entities?: EntityLinkingOpts;
}): Promise<ConsolidationReport> {
  const now = opts.now ?? new Date();
  const dest = join(opts.backupDir, dayStamp(now));
  mkdirSync(dest, { recursive: true });
  const backups: string[] = [];
  const report: ConsolidationReport = {
    scopes: [],
    profile: { removed: 0, appended: 0 },
    backups,
    skippedScopes: [],
    contradictionsQueued: 0,
  };
  const reviewQueuePath = opts.reviewQueuePath?.trim() || undefined;
  const memoryConflicts: { scope: string; left: MemoryEntry; right: MemoryEntry }[] = [];
  const profileConflicts: PendingContradiction[] = [];

  const copiados = new Set<string>();
  const backup = (file: string): void => {
    if (!existsSync(file)) return;
    // En la memoria por temas varios chats comparten fichero: se copia el original una vez.
    if (copiados.has(file)) return;
    copiados.add(file);
    // Nunca pisar una copia ya hecha: con la regla de 20 h puede haber dos pasadas el
    // mismo día (03:00 y 23:00) y la segunda sobrescribía la copia ORIGINAL de la
    // primera con el fichero ya consolidado. Tampoco un scope que se llame como
    // PERFIL.md puede pisar la del perfil.
    let target = join(dest, basename(file));
    for (let n = 1; existsSync(target); n++) target = join(dest, `${basename(file)}.${n}`);
    copyFileSync(file, target);
    backups.push(target);
  };

  for (const scope of opts.store.scopes()) {
    const entries = opts.store.all(scope);
    const groups = await groupDuplicates(entries, {
      embedder: opts.embedder,
      onPolarityConflict: reviewQueuePath
        ? (left, right) => {
            memoryConflicts.push({ scope, left, right });
          }
        : undefined,
    });
    if (groups.length === 0) {
      report.skippedScopes.push(scope);
      continue;
    }
    // Copia recuperable ANTES de tocar el fichero, siempre.
    for (const file of opts.store.filesFor(scope)) backup(file);
    const result = applyScopeGroups(opts.store, scope, entries, groups);
    if (result.created === 0) {
      report.skippedScopes.push(scope);
      continue;
    }
    report.scopes.push(result);
  }

  if (opts.store.porTema) {
    // Lo que quedó en general y ya tiene tema se mueve (mismo id, nada se borra).
    for (const scope of opts.store.scopes())
      for (const file of opts.store.filesFor(scope)) backup(file);
    report.reclasificados = opts.store.reclasificar();
  }

  const profileFile = join(opts.snapshot.dir, 'PERFIL.md');
  const profileEntries = parseProfileEntries(opts.snapshot);
  const profileGroups = await groupDuplicates(
    profileEntries.map((text) => ({ text, date: '', supersededBy: null })),
    {
      embedder: opts.embedder,
      onPolarityConflict: reviewQueuePath
        ? (left, right) => {
            profileConflicts.push({
              a: left.text,
              b: right.text,
              note: 'perfil',
            });
          }
        : undefined,
    },
  );
  if (profileGroups.length > 0 && existsSync(profileFile)) {
    // Misma regla: copia recuperable antes del primer cambio.
    backup(profileFile);
    report.profile = applyProfileGroups(opts.snapshot, profileEntries, profileGroups);
  }

  if (reviewQueuePath && (memoryConflicts.length || profileConflicts.length)) {
    // La cola también persiste texto. Revalidar tras la ÚLTIMA espera, no
    // solo al terminar cada chat. No serializar los metadatos de las notas.
    const valid = currentSources(opts.store, [
      ...new Set(memoryConflicts.map(({ scope }) => scope)),
    ]);
    const pending: PendingContradiction[] = [];
    for (const { scope, left, right } of memoryConflicts) {
      if (valid(scope, left) && valid(scope, right)) {
        pending.push({ a: left.text, b: right.text, aId: left.id, bId: right.id, note: scope });
      }
    }
    if (profileConflicts.length) {
      const profile = new Set(parseProfileEntries(opts.snapshot));
      pending.push(...profileConflicts.filter((c) => profile.has(c.a) && profile.has(c.b)));
    }
    report.contradictionsQueued = queueContradictions(reviewQueuePath, pending);
  }

  // Grafo de entidades sobre los scopes que la pasada escribio. Un fallo aqui
  // no puede ensuciar una consolidacion que ya termino bien: se anota y listo.
  if (opts.entities) {
    try {
      report.entitiesLinked = await linkEntitiesInScopes(
        opts.store,
        report.scopes.map((r) => r.scope),
        opts.entities,
        now.getTime(),
      );
    } catch (err) {
      log.warn('entity graph linking failed', { err: String(err) });
    }
  }

  log.info('memory consolidation done', {
    scopes: report.scopes.length,
    merged: report.scopes.reduce((a, s) => a + s.merged, 0),
    created: report.scopes.reduce((a, s) => a + s.created, 0),
    profileRemoved: report.profile.removed,
    backups: backups.length,
    contradictionsQueued: report.contradictionsQueued,
  });
  return report;
}
