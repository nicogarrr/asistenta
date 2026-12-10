/**
 * Grafo ligero de entidades sobre memory.db: persona / proyecto / fecha.
 *
 * Por qué existe: la memoria de hechos (MemoryStore en ficheros) y el recall
 * híbrido encuentran lo que comparte palabras con la consulta, pero nada
 * responde «todo lo que sé de María» cuando los hechos dicen «su hermana» o
 * «la jefa de proyecto». Este grafo guarda, por hecho consolidado, QUÉ
 * entidades menciona; al recordar, las entidades de la consulta tiran de los
 * hechos enlazados aunque no compartan léxico (src/tools/memory.ts).
 *
 * Diseño deliberadamente pequeño:
 * - Dos tablas en la misma memory.db de siempre (0 servicios nuevos, 0 €).
 * - La extracción la hace un LLM barato en la consolidación nocturna
 *   (src/memory/entity-extract.ts); aquí solo se guarda y se consulta.
 * - La resolución de duplicados v1 es determinista: el canónico es foldText
 *   (minúsculas, sin tildes). «Nico» y «Nico Iglesias» siguen siendo dos
 *   entidades hasta que mergeEntities() las una (resolución con LLM: trabajo
 *   futuro, anotado en la PR).
 */
import type { DatabaseSync } from 'node:sqlite';
import { log } from '../log.js';
import { foldText } from './consolidate.js';

export type EntityKind = 'persona' | 'proyecto' | 'fecha';

export interface MemoryEntity {
  id: number;
  kind: EntityKind;
  name: string;
  canonical: string;
  mentions: number;
}

export interface EntityLink {
  entityId: number;
  /** De dónde salió la mención: 'fact' (hecho del MemoryStore). */
  source: string;
  /** Identidad del origen; para 'fact': `${scope}:${entryId}`. */
  sourceId: string;
  at: number;
}

const VALID_KINDS: readonly EntityKind[] = ['persona', 'proyecto', 'fecha'];

/**
 * Forma canónica para comparar: foldText y cualquier no-letra/número como
 * separador. Sin esto, «¿qué sé de María?» no casaba con «maria»: el «?»
 * pegado rompía el borde de palabra.
 */
function canonForm(text: string): string {
  return foldText(text)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
/** Canónicos más cortos que esto («al», «sol») ensucian el grafo con ruido. */
const MIN_CANONICAL = 3;
/** Caché del índice canónico: el grafo crece en la consolidación, no por turno. */
const CACHE_TTL_MS = 60_000;

export class EntityGraphStore {
  readonly #db: DatabaseSync;
  #canonCache: { at: number; rows: Array<{ id: number; canonical: string }> } | undefined;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_entities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        canonical TEXT NOT NULL,
        mentions INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(kind, canonical)
      );
      CREATE TABLE IF NOT EXISTS memory_entity_links (
        entity_id INTEGER NOT NULL,
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        at INTEGER NOT NULL,
        UNIQUE(entity_id, source, source_id)
      );
      CREATE INDEX IF NOT EXISTS idx_memory_entity_links_source
        ON memory_entity_links(source, source_id);
    `);
  }

  /**
   * Alta o re-encuentro de una entidad. Devuelve el id, o null si el nombre
   * no da un canónico usable (vacío, demasiado corto o tipo desconocido):
   * el extractor es un LLM y hay que defender la tabla de su ruido.
   */
  upsert(kind: string, name: string, now: number): number | null {
    if (!VALID_KINDS.includes(kind as EntityKind)) return null;
    const canonical = canonForm(name);
    if (canonical.length < MIN_CANONICAL) return null;
    // Nombre mostrado recortado: un nombre larguísimo es ruido del extractor.
    const shown = name.trim().slice(0, 120);
    this.#db
      .prepare(
        `INSERT INTO memory_entities(kind, name, canonical, mentions, created_at, updated_at)
         VALUES (?,?,?,1,?,?)
         ON CONFLICT(kind, canonical)
         DO UPDATE SET updated_at=excluded.updated_at, mentions=mentions+1`,
      )
      .run(kind, shown, canonical, now, now);
    const row = this.#db
      .prepare('SELECT id FROM memory_entities WHERE kind=? AND canonical=?')
      .get(kind, canonical) as { id: number } | undefined;
    this.#canonCache = undefined;
    return row?.id ?? null;
  }

  /** Enlaza una entidad con su origen; idempotente (UNIQUE + OR IGNORE). */
  link(entityId: number, source: string, sourceId: string, at: number): void {
    if (!source.trim() || !sourceId.trim()) return;
    this.#db
      .prepare(
        'INSERT OR IGNORE INTO memory_entity_links(entity_id, source, source_id, at) VALUES (?,?,?,?)',
      )
      .run(entityId, source, sourceId, at);
  }

  /**
   * Entidades cuyo canónico aparece en el texto (consulta del usuario), con
   * borde de palabra a ambos lados para que «ana» no case dentro de «banana».
   * Orden: la más mencionada primero (señal más fuerte para el recall).
   */
  findInText(text: string): MemoryEntity[] {
    const folded = ` ${canonForm(text)} `;
    if (folded.length < MIN_CANONICAL + 2) return [];
    const hits: MemoryEntity[] = [];
    for (const row of this.#canonIndex()) {
      if (folded.includes(` ${row.canonical} `)) {
        const ent = this.#byId(row.id);
        if (ent) hits.push(ent);
      }
    }
    return hits.sort((a, b) => b.mentions - a.mentions);
  }

  /** Orígenes enlazados a cualquiera de estas entidades, lo reciente primero. */
  linksFor(entityIds: readonly number[], source?: string, limit = 50): EntityLink[] {
    if (entityIds.length === 0) return [];
    const marks = entityIds.map(() => '?').join(',');
    const filter = source ? 'AND source=?' : '';
    const args: Array<number | string> = [...entityIds];
    if (source) args.push(source);
    args.push(Math.max(1, Math.floor(limit)));
    return this.#db
      .prepare(
        `SELECT entity_id AS entityId, source, source_id AS sourceId, at
           FROM memory_entity_links
          WHERE entity_id IN (${marks}) ${filter}
          ORDER BY at DESC LIMIT ?`,
      )
      .all(...args) as unknown as EntityLink[];
  }

  /**
   * Resolución de duplicados: loser pasa a ser winner. Los enlaces se mueven
   * (los que chocan con uno existente se descartan: misma tripleta UNIQUE) y
   * la entidad perdedora desaparece. Devuelve cuántos enlaces se movieron.
   */
  merge(winnerId: number, loserId: number): number {
    if (winnerId === loserId) return 0;
    const moved = this.#db
      .prepare('UPDATE OR IGNORE memory_entity_links SET entity_id=? WHERE entity_id=?')
      .run(winnerId, loserId);
    // Los que chocaron con la UNIQUE siguen apuntando al perdedor: fuera.
    this.#db.prepare('DELETE FROM memory_entity_links WHERE entity_id=?').run(loserId);
    this.#db.prepare('DELETE FROM memory_entities WHERE id=?').run(loserId);
    this.#canonCache = undefined;
    return Number(moved.changes);
  }

  /**
   * Quita los enlaces de un origen (p. ej. al olvidar un hecho). Sin esto el
   * grafo conservaría nombres derivados de un hecho que el usuario borró:
   * «ya no sale en recall» no es «no se conserva».
   */
  unlinkSource(source: string, sourceId: string): number {
    const r = this.#db
      .prepare('DELETE FROM memory_entity_links WHERE source=? AND source_id=?')
      .run(source, sourceId);
    return Number(r.changes);
  }

  /** Borra entidades que se quedaron sin ningún enlace. Devuelve cuántas. */
  pruneOrphans(): number {
    const r = this.#db
      .prepare(
        'DELETE FROM memory_entities WHERE id NOT IN (SELECT DISTINCT entity_id FROM memory_entity_links)',
      )
      .run();
    this.#canonCache = undefined;
    return Number(r.changes);
  }

  stats(): { entities: number; links: number } {
    const e = this.#db.prepare('SELECT count(*) AS n FROM memory_entities').get() as { n: number };
    const l = this.#db.prepare('SELECT count(*) AS n FROM memory_entity_links').get() as {
      n: number;
    };
    return { entities: e.n, links: l.n };
  }

  #byId(id: number): MemoryEntity | undefined {
    return this.#db
      .prepare('SELECT id, kind, name, canonical, mentions FROM memory_entities WHERE id=?')
      .get(id) as MemoryEntity | undefined;
  }

  /**
   * Índice canónico completo en memoria (miles de filas a lo sumo), con TTL:
   * findInText corre en el camino caliente del recall y no puede pagar un
   * SELECT por turno en una base que solo cambia de noche. Un alta o un merge
   * invalida la caché al momento.
   */
  #canonIndex(): Array<{ id: number; canonical: string }> {
    const now = Date.now();
    if (this.#canonCache && now - this.#canonCache.at < CACHE_TTL_MS) return this.#canonCache.rows;
    let rows: Array<{ id: number; canonical: string }> = [];
    try {
      rows = this.#db.prepare('SELECT id, canonical FROM memory_entities').all() as Array<{
        id: number;
        canonical: string;
      }>;
    } catch (err) {
      // La tabla rota no puede romper el recall: sin grafo, recall de siempre.
      log.warn('entity graph: índice canónico ilegible; recall sin grafo', { err: String(err) });
    }
    this.#canonCache = { at: now, rows };
    return rows;
  }
}
