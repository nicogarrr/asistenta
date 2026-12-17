import { resolve, sep } from 'node:path';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { lazySchema, Type } from '../core/lazy-schema.js';
import { localDay } from '../datecontext.js';
import { log } from '../log.js';
import { CURATED_MAX_BYTES, type CuratedMemory } from '../memoria-curada.js';
import type { EntityGraphStore } from '../memory/entity-graph.js';
import { detectMemoryWorthy } from '../memory/nudges.js';
import {
  enlacesInversos,
  type IndiceEnlaces,
  indiceEnlaces,
  type NotaBoveda,
  resolverEnlace,
} from '../memory/obsidian.js';
import { compilePartialCoverage, withCoverageHint } from '../memory/recall-coverage.js';
import { CROSS_SCOPE_MAX, type RecallEvent, type RecallMode } from '../memory/recall-metrics.js';
import { type Embedder, type EmbeddingCacheStore, hybridRank } from '../memory/semantic.js';
import type { SessionHit, SessionStore } from '../memory/sessions.js';
import { looksLikeSecret, type MemorySnapshot } from '../memory/snapshot.js';
import { explicarOrigen, superficieDeAmbito } from '../memory/superficies.js';
import { normalizarTema } from '../memory/temas.js';
import { renderTimeline, UNKNOWN_DAY } from '../memory/timeline.js';
import { isValidISODate, marcaCaducidad } from '../memory/validity.js';
import {
  compileRecallEvidence,
  looksLikeCredential,
  type MemoryEntry,
  type MemoryStore,
  memoriaCaducada,
  memoryScopesFor,
  parseTemaLine,
  passesRecallGate,
  type ScopedMemoryEntry,
  scopesOutside,
} from '../memory.js';
import { sliceSafe } from '../text.js';

/**
 * Long-term memory as a tool.
 *
 * One tool with actions rather than one tool per action: memory lives in the
 * model's working set, and separate tool names cost one chance each to forget
 * that the capability exists. One name with an action keeps it in the same
 * place in the tool list.
 *
 * The scope is supplied by the caller, never by the model. An agent that could
 * choose its own memory scope would put one user's notes under another key the first
 * time it guessed wrong, and the note would simply never be recalled again.
 *
 * The profile actions ride on an optional snapshot (see src/memory/) so this
 * tool keeps working in contexts that only wired the per-chat store. A missing
 * snapshot is reported in the result, never thrown: a turn that dies over a
 * half-wired memory teaches the model to stop calling it.
 *
 * Writes report the truth. "Saved" is only said when the bytes are on disk:
 * over a failed or refused write the answer says so out loud, because a
 * cheerful "saved" over nothing is how someone loses a password they believed
 * was stored away. Secrets are refused with a reason instead of being copied
 * into a file the model re-reads every turn.
 */
const MemoryParams = lazySchema(() =>
  Type.Object({
    action: Type.Union([
      Type.Literal('remember'),
      Type.Literal('update'),
      Type.Literal('recall'),
      Type.Literal('forget'),
      Type.Literal('get'),
      Type.Literal('explicar'),
      Type.Literal('list'),
      Type.Literal('timeline'),
      Type.Literal('save_profile'),
      Type.Literal('profile'),
      Type.Literal('forget_profile'),
      Type.Literal('suggest_nudge'),
      Type.Literal('history'),
      Type.Literal('enlaces'),
      Type.Literal('curated'),
      Type.Literal('save_curated'),
    ]),
    text: Type.Optional(Type.String({ description: 'Fact/curated text (no secrets).' })),
    query: Type.Optional(
      Type.String({ description: 'Query (recall/history/forget_profile/enlaces).' }),
    ),
    id: Type.Optional(Type.String({ description: 'Entry id (forget/get/update).' })),
    include_superseded: Type.Optional(Type.Boolean({ description: 'Include replaced.' })),
    from: Type.Optional(Type.String({ description: 'Start YYYY-MM-DD.' })),
    to: Type.Optional(Type.String({ description: 'End YYYY-MM-DD.' })),
    cursor: Type.Optional(Type.String({ description: 'Cursor.' })),
    tags: Type.Optional(Type.Array(Type.String())),
    caduca: Type.Optional(
      Type.String({ description: 'Last valid day YYYY-MM-DD. Update keeps it unless changed.' }),
    ),
    tema: Type.Optional(Type.String({ description: 'Topic (auto if omitted).' })),
  }),
);

/**
 * The profile lives outside this tool's wiring more often than not (the CLI
 * passes a store only). Returning a controlled error keeps the model informed
 * and the turn alive; throwing would burn a retry on a configuration gap.
 */
function noCurated(): AgentToolResult {
  return {
    content: [{ type: 'text', text: 'La memoria curada no está disponible en este chat.' }],
    details: { available: false },
    isError: true,
  };
}

function noSnapshot(): AgentToolResult {
  return {
    content: [
      {
        type: 'text',
        text: 'El perfil no está disponible en este contexto: no hay snapshot de memoria conectado.',
      },
    ],
    details: { available: false },
    isError: true,
  };
}

/**
 * The store's own gate (src/memory.ts) knows shapes the snapshot filter does
 * not — Luhn cards among them — so whatever it would refuse is refused here
 * too, with the same phrasing as the snapshot filter: one story for the user.
 */
function credentialReason(text: string): string | null {
  return looksLikeCredential(text) ? 'una contraseña, token o clave en texto plano' : null;
}

/** Refused write: nothing was stored, and the answer must never imply it was. */
function refused(reason: string): AgentToolResult {
  return {
    content: [
      {
        type: 'text',
        text: `No lo he guardado: parece contener ${reason}. Mejor no escribirlo aquí.`,
      },
    ],
    details: { saved: false, rejected: true },
    isError: true,
  };
}

/** Failed write: the disk did not take it, so say it is not saved. */
function writeFailed(error: string): AgentToolResult {
  const plain = plainWriteError(error);
  return {
    content: [{ type: 'text', text: `No he podido guardarlo: ${plain}. No está guardado.` }],
    details: { saved: false, error: plain },
    isError: true,
  };
}

/**
 * The disk's own words (code, Windows path) stay in the log; the chat gets one
 * plain line saying what happened and what to do.
 */
export function plainWriteError(raw: string): string {
  if (/ENOSPC|no space left|disk (is )?full/i.test(raw))
    return 'el disco está lleno; libera algo de espacio y vuelve a pedírmelo';
  if (/EACCES|EPERM|EBUSY|EROFS|permission denied|operation not permitted|resource busy/i.test(raw))
    return 'Windows no me deja escribir en el archivo de la memoria (quizá otro programa o el antivirus lo tiene abierto); prueba otra vez en un momento';
  return 'el disco rechazó la escritura';
}

/** Error text safe to echo: credential-shaped messages are dropped, not shown. */
function safeError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return looksLikeSecret(message) ? 'el disco rechazó la escritura' : message;
}

export interface MemoryToolOpts {
  /** Telemetría de recall en producción (#2459): un evento por recall con consulta. */
  onRecall?: (event: Omit<RecallEvent, 'ts'>) => void;
  /**
   * Recall transversal al dueño (P1-13): ámbitos de fuera del chat propio
   * que el dueño puede recordar desde su DM (sus otros chats). El cableado
   * solo lo devuelve en el DM del dueño; en cualquier otro chat es vacío.
   */
  ownerRead?: () => readonly string[];
  /** Tope de aciertos de fuera del chat propio (por defecto CROSS_SCOPE_MAX). */
  crossScopeMax?: number;
  /** Caché persistente en SQLite para reutilizar embeddings entre arranques. */
  embeddingCache?: EmbeddingCacheStore;
  /**
   * Grafo de entidades (persona/proyecto/fecha): en recall, las entidades de
   * la consulta tiran de los hechos enlazados aunque no compartan léxico.
   */
  entityGraph?: EntityGraphStore;
  /** Id del dueño para nombrar la superficie de origen al explicar/recallar. */
  ownerId?: () => number | null;
}

/** Hechos extra que el grafo puede anexar a un recall (encima del híbrido). */
const GRAPH_RECALL_MAX = 3;

/** Current facts only: a replaced entry is history, not something to act on. */
function activeOnly(entries: MemoryEntry[]): MemoryEntry[] {
  return entries.filter((e) => e.supersededBy === null);
}

/**
 * One entry as an answer line. A replaced entry always carries its mark and a
 * link to the replacement, so history can never pass for a current fact.
 */
function renderEntry(e: MemoryEntry, today: string): string {
  const mark = e.supersededBy ? ` SUSTITUIDA por [${e.supersededBy}], ya no vigente:` : '';
  return `- [${e.id}] (${e.date})${marcaCaducidad(e, today)}${mark} ${e.text}`;
}

function scopedEntries(store: MemoryStore, scopes: readonly string[]): ScopedMemoryEntry[] {
  return [...store.allByScope(scopes)].flatMap(([scope, entries]) =>
    entries.map((entry) => ({ scope, entry })),
  );
}

/**
 * El ranking puede esperar a un modelo local. Antes de responder, releer en
 * lote solo ámbitos que sigan autorizados. Si el usuario corrigió u olvidó
 * algo, ni el texto viejo ni su identificador salen en la respuesta.
 */
function revalidate(
  store: MemoryStore,
  candidates: ScopedMemoryEntry[],
  allowed: readonly string[],
  today: string,
): ScopedMemoryEntry[] {
  const scopes = [...new Set(candidates.map((hit) => hit.scope))].filter((s) =>
    allowed.includes(s),
  );
  if (!scopes.length) return [];
  const current = store.allByScope(scopes);
  const hits: ScopedMemoryEntry[] = [];
  for (const { scope, entry } of candidates) {
    const live = current.get(scope)?.find((e) => e.id === entry.id);
    if (
      live &&
      live.text === entry.text &&
      live.supersededBy === null &&
      !memoriaCaducada(live, today)
    ) {
      hits.push({ scope, entry: live });
    }
  }
  return hits;
}

const TOPE_LINEA_ENLACE = 160;
const TOPE_ENLACES = 40;

/**
 * La bóveda que puede ver este chat. El dueño ve toda la bóveda (sus notas de
 * Obsidian incluidas); otro chat solo las notas de tema, y de ellas solo sus
 * propios hechos y los enlaces automáticos: lo que Nico escribe en su bóveda no
 * sale en un grupo.
 */
function bovedaVisible(
  store: MemoryStore,
  read: readonly string[],
): { idx: IndiceEnlaces; linea: (l: string) => string | null } {
  const esDueno = read.includes(store.ambitoSinChat);
  const idx = indiceEnlaces(store.boveda ?? store.dir);
  const linea = (l: string): string | null => {
    const hit = parseTemaLine(l);
    if (hit) {
      if (!read.includes(hit.chat ?? store.ambitoSinChat)) return null;
      return `[${hit.entry.id}] ${hit.entry.text}`;
    }
    return esDueno ? l.trim() : null;
  };
  if (!esDueno) {
    // Solo las notas donde este chat tiene algo, y solo los enlaces de sus hechos.
    const notas = resolve(store.dir);
    idx.notas = idx.notas.filter(
      (n) =>
        resolve(idx.raiz, n.ruta).startsWith(`${notas}${sep}`) &&
        n.lineas.some((l) => parseTemaLine(l) !== null && linea(l) !== null),
    );
    for (const n of idx.notas) {
      n.enlaces = n.enlaces.filter((e) => linea(n.lineas[e.linea - 1] ?? '') !== null);
    }
  }
  return { idx, linea };
}

function recortar(t: string): string {
  return t.length > TOPE_LINEA_ENLACE ? `${sliceSafe(t, TOPE_LINEA_ENLACE - 1)}…` : t;
}

/** action=enlaces: a dónde enlaza una nota y quién la enlaza (como los backlinks de Obsidian). */
export function textoEnlaces(store: MemoryStore, read: readonly string[], query: string): string {
  const { idx, linea } = bovedaVisible(store, read);
  if (idx.notas.length === 0) return 'No hay notas todavía.';
  const q = query.trim();
  if (!q) {
    const entrantes = new Map<NotaBoveda, number>();
    for (const n of idx.notas) {
      for (const e of n.enlaces) {
        const d = resolverEnlace(idx, e.destino, n);
        if (d && d !== n) entrantes.set(d, (entrantes.get(d) ?? 0) + 1);
      }
    }
    const top = [...entrantes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20);
    return [
      `${idx.notas.length} notas${idx.cortado ? ' (hay más; me paré en el tope)' : ''}. Las más enlazadas:`,
      ...(top.length
        ? top.map(([n, c]) => `- ${n.ruta} ← ${c}`)
        : ['- (ninguna enlaza a otra todavía)']),
      'enlaces con query=<nota> muestra a dónde enlaza y quién la enlaza.',
    ].join('\n');
  }
  const tema = normalizarTema(q);
  const nota =
    resolverEnlace(idx, q) ??
    (tema
      ? (idx.notas.find((n) => n.ruta.endsWith(`notas/${tema}.md`) || n.ruta === `${tema}.md`) ??
        null)
      : null);
  if (!nota) {
    const k = q.toLowerCase();
    const parecidas = idx.notas.filter((n) => n.nombre.toLowerCase().includes(k)).slice(0, 5);
    return [
      `No hay ninguna nota «${recortar(q)}».`,
      ...(parecidas.length ? [`Parecidas: ${parecidas.map((n) => n.ruta).join(', ')}`] : []),
    ].join('\n');
  }
  const salida: string[] = [];
  const vistos = new Set<string>();
  for (const e of nota.enlaces) {
    const k = e.destino.toLowerCase();
    if (vistos.has(k)) continue;
    vistos.add(k);
    const d = resolverEnlace(idx, e.destino, nota);
    salida.push(`- [[${e.destino}]] → ${d ? d.ruta : '(no existe todavía)'}`);
  }
  const entrada: string[] = [];
  for (const { desde, enlace } of enlacesInversos(idx, nota)) {
    const l = linea(desde.lineas[enlace.linea - 1] ?? '');
    if (l !== null) entrada.push(`- ${desde.ruta}:${enlace.linea}: ${recortar(l)}`);
  }
  return [
    `📄 ${nota.ruta}`,
    `Enlaza a (${salida.length}):`,
    ...(salida.length ? salida.slice(0, TOPE_ENLACES) : ['- (nada)']),
    `Enlazada desde (${entrada.length}):`,
    ...(entrada.length ? entrada.slice(0, TOPE_ENLACES) : ['- (nadie la enlaza)']),
  ].join('\n');
}

/** The empty answer says WHICH empty it is: no match, nothing stored, or all replaced. */
function emptyMemoryText(store: MemoryStore, read: readonly string[], query: string): string {
  if (query) return 'No hay nada guardado que coincida con eso.';
  const entries = store.allIn(read);
  if (!entries.length) return 'Este chat no tiene memoria guardada todavía.';
  if (entries.some((entry) => entry.caduca)) {
    return 'No queda nada vigente: hay notas caducadas o sustituidas. Usa list con include_superseded=true para ver el historial.';
  }
  return 'No queda nada vigente: todo está sustituido. include_superseded=true muestra la historia.';
}

/**
 * Acciones de memoria que ESCRIBEN: se cortan si el turno ya se canceló.
 * suggest_nudge es pura (no escribe) y curated/profile/history… son lecturas.
 */
const MEMORY_WRITE_ACTIONS = new Set([
  'remember',
  'update',
  'forget',
  'save_profile',
  'forget_profile',
  'save_curated',
]);

export function createMemoryTool(
  store: MemoryStore,
  scopeOf: () => string,
  /**
   * El perfil. Una función se evalúa en cada llamada: así el cableado decide por
   * chat (solo el DM del dueño ve y edita su perfil) sin reconstruir la herramienta.
   */
  snapshotOrGetter?: MemorySnapshot | (() => MemorySnapshot | undefined),
  semantic?: Embedder,
  sessions?: SessionStore,
  /** La memoria curada (MEMORIA-CURADA.md): solo el DM del dueño; sin ella las acciones no existen. */
  curatedGetter?: () => CuratedMemory | undefined,
  opts: MemoryToolOpts = {},
): AgentTool<ReturnType<typeof MemoryParams>> {
  return {
    name: 'memory',
    label: 'Memory',
    description: [
      'Durable memory (never store credentials/keys/cards).',
      'Actions: remember (tema/caduca), update (id), recall (query), get/forget/explicar (id; explicar = origin/surface/supersession), list, timeline (from/to/cursor), history, enlaces ([[links]]), save_profile/profile/forget_profile, suggest_nudge, curated/save_curated ' +
        `(cap ${CURATED_MAX_BYTES}B, owner request/post-consolidation).`,
      'Superseded hidden unless include_superseded=true. Owner DM recall/history reach other chats (<=3 hits, marked with origin).',
    ].join('\n'),
    parameters: MemoryParams(),
    executionMode: 'parallel',
    execute: async (_id, args, signal) => {
      const scope = scopeOf();
      // Las escrituras se cortan si el turno ya se canceló: un remember que entra
      // tras cerrarse el turno es un efecto que ya nadie pidió. Las lecturas
      // (recall, list, history…) sí se permiten, como la captura en computer.
      if (signal?.aborted && MEMORY_WRITE_ACTIONS.has(String(args.action))) {
        throw new Error(
          'cancelada: la ejecución se paró antes de esta escritura en memoria (parada solicitada)',
        );
      }
      const { write, read } = memoryScopesFor(scope);
      const snapshot =
        typeof snapshotOrGetter === 'function' ? snapshotOrGetter() : snapshotOrGetter;

      if (
        (args.action === 'remember' || args.action === 'update') &&
        args.caduca !== undefined &&
        !isValidISODate(args.caduca.trim())
      ) {
        return {
          content: [
            {
              type: 'text',
              text: 'No he guardado el cambio: usa una fecha de caducidad real (AAAA-MM-DD).',
            },
          ],
          details: { saved: false, updated: false },
          isError: true,
        };
      }

      switch (args.action) {
        case 'remember': {
          const text = String(args.text ?? '').trim();
          if (!text) throw new Error('la acción remember necesita text');
          // Refused before the store sees it: a secret in memory is read back
          // on every later turn, so it is kept out instead of stored anywhere.
          const reason = looksLikeSecret(text) ?? credentialReason(text);
          if (reason) {
            log.info('memory refused a secret-looking entry', { scope, reason });
            return refused(reason);
          }
          try {
            const entry = store.remember(write, text, {
              tags: args.tags ?? [],
              ...(args.tema ? { tema: args.tema } : {}),
              ...(args.caduca ? { caduca: args.caduca.trim() } : {}),
            });
            log.info('memory stored', { scope, id: entry.id });
            return {
              content: [
                {
                  type: 'text',
                  text: `Recordado (${entry.id})${marcaCaducidad(entry, localDay())}: ${entry.text}`,
                },
              ],
              details: {
                id: entry.id,
                date: entry.date,
                tags: entry.tags,
                ...(entry.tema ? { tema: entry.tema } : {}),
              },
            };
          } catch (err) {
            const error = safeError(err);
            log.warn('memory store failed', { scope, err: error });
            return writeFailed(error);
          }
        }

        case 'update': {
          const text = String(args.text ?? '').trim();
          const oldId = String(args.id ?? '').trim();
          if (!text || !oldId) throw new Error('la acción update necesita id y text');
          const reason = looksLikeSecret(text) ?? credentialReason(text);
          if (reason) {
            log.info('memory refused a secret-looking update', { scope, reason });
            return refused(reason);
          }
          const old = store.get(write, oldId);
          if (!old || old.supersededBy !== null) {
            return {
              content: [
                {
                  type: 'text',
                  text: old
                    ? `${oldId} ya estaba sustituida por ${old.supersededBy}; actualiza esa.`
                    : `No hay nada con id ${oldId} en este chat para actualizar.`,
                },
              ],
              details: { updated: false },
            };
          }
          try {
            const entry = store.supersede(write, oldId, text, {
              tags: args.tags ?? old.tags,
              ...(args.tema ? { tema: args.tema } : {}),
              ...(args.caduca ? { caduca: args.caduca.trim() } : {}),
            });
            log.info('memory updated', { scope, id: entry.id, replaces: oldId });
            return {
              content: [
                {
                  type: 'text',
                  text: `Actualizado (${entry.id}, sustituye a ${oldId})${marcaCaducidad(entry, localDay())}: ${entry.text}`,
                },
              ],
              details: { updated: true, id: entry.id, replaces: oldId },
            };
          } catch (err) {
            const error = safeError(err);
            log.warn('memory update failed', { scope, err: error });
            return writeFailed(error);
          }
        }

        case 'recall': {
          const query = String(args.query ?? '').trim();
          const started = Date.now();
          let mode: RecallMode = 'lexical';
          let fallback = false;
          // Default is current facts only: a replaced entry never comes back
          // as if it were still true. include_superseded adds it WITH its mark.
          let hits: ScopedMemoryEntry[];
          let crossHits: ScopedMemoryEntry[] = [];
          let today = localDay();
          if (query) {
            const evidence = semantic ? compileRecallEvidence(query) : undefined;
            const rankIn = async (scopes: readonly string[]): Promise<ScopedMemoryEntry[]> => {
              if (!scopes.length) return [];
              if (!semantic || !evidence) return store.recallWithScope(scopes, query);
              try {
                return await hybridRank({
                  query,
                  items: scopedEntries(store, scopes).filter(
                    ({ entry }) => entry.supersededBy === null && !memoriaCaducada(entry, today),
                  ),
                  text: ({ entry }) => `${entry.text} ${entry.tags.join(' ')}`,
                  lexical: ({ entry }) => evidence(entry).score,
                  lexicalGate: ({ entry }) => passesRecallGate(evidence(entry)),
                  embedder: semantic,
                  limit: 10,
                  cache: opts.embeddingCache,
                  scope: scopes[0] ?? 'default',
                  entryId: ({ entry }) => entry.id,
                });
              } catch (err) {
                fallback = true;
                log.warn('semantic recall unavailable, lexical fallback', {
                  err: safeError(err),
                });
                return store.recallWithScope(scopes, query);
              }
            };
            if (semantic) mode = 'hybrid';
            hits = await rankIn(read);
            // Grafo de entidades: «María» en la consulta rescata los hechos
            // enlazados a María aunque digan «su hermana» y no la nombren.
            // Solo scopes propios (read): el transversal sigue saliendo solo
            // por rankIn, como antes. El grafo es un extra: si falla, el
            // recall se queda como estaba.
            const graph = opts.entityGraph;
            if (graph) {
              try {
                const entityIds = graph.findInText(query).map((e) => e.id);
                const links = graph.linksFor(entityIds, 'fact', 30);
                const inHits = new Set(hits.map((hit) => `${hit.scope}:${hit.entry.id}`));
                const wanted: Array<{ scope: string; id: string }> = [];
                for (const l of links) {
                  // El ámbito lleva ':' dentro ('telegram:1'): se corta por el
                  // ÚLTIMO ':', que es el separador con el id del hecho.
                  const cut = l.sourceId.lastIndexOf(':');
                  if (cut <= 0) continue;
                  const sc = l.sourceId.slice(0, cut);
                  const id = l.sourceId.slice(cut + 1);
                  if (!read.includes(sc) || inHits.has(l.sourceId)) continue;
                  wanted.push({ scope: sc, id });
                  inHits.add(l.sourceId); // un hecho enlazado a dos entidades entra una vez
                  if (wanted.length >= GRAPH_RECALL_MAX) break;
                }
                for (const w of wanted) {
                  const entry = activeOnly(store.allIn([w.scope])).find(
                    (e) => e.id === w.id && !memoriaCaducada(e, today),
                  );
                  if (entry) hits.push({ scope: w.scope, entry });
                }
              } catch (err) {
                log.warn('entity graph recall unavailable, continuing without graph', {
                  err: safeError(err),
                });
              }
            }
            // Recall transversal al dueño (P1-13): en su DM, también los
            // hechos de sus otros chats, con tope y marcados. Nunca al revés:
            // lo del dueño no sale en un grupo.
            const crossMax = opts.crossScopeMax ?? CROSS_SCOPE_MAX;
            const outside = scopesOutside(read, opts.ownerRead?.() ?? []);
            const external = await rankIn(outside);
            if (scopeOf() !== scope) {
              return {
                content: [{ type: 'text', text: 'Ha cambiado el chat. Repite la consulta.' }],
                details: { count: 0 },
              };
            }
            today = localDay();
            hits = revalidate(store, hits, read, today);
            const seen = new Set(hits.map(({ entry }) => `${entry.id}\n${entry.text}`));
            if (external.length) {
              const allowed = scopesOutside(read, opts.ownerRead?.() ?? []);
              crossHits = revalidate(store, external, allowed, today)
                .filter(({ entry }) => !seen.has(`${entry.id}\n${entry.text}`))
                .slice(0, crossMax);
            }
            opts.onRecall?.({
              source: 'memory',
              mode,
              ms: Date.now() - started,
              returned: hits.length + crossHits.length,
              fallback,
              crossScope: crossHits.length,
            });
          } else {
            hits = scopedEntries(store, read).filter(
              ({ entry }) =>
                (args.include_superseded || entry.supersededBy === null) &&
                !memoriaCaducada(entry, today),
            );
          }
          const results = [...hits, ...crossHits];
          const lines = results.map(({ scope: origin, entry }) => {
            const row = renderEntry(entry, today);
            return origin === scope
              ? row
              : `${row} (origen: tu ${superficieDeAmbito(origin, opts.ownerId?.() ?? null)}, ${origin})`;
          });
          if (lines.length === 0) {
            // Lo que no cabía en la memoria está en el archivo: mejor eso que «no hay nada».
            const archivo = query ? store.buscarArchivo(read, query) : [];
            if (archivo.length > 0) {
              return {
                content: [
                  {
                    type: 'text',
                    text: [
                      'En la memoria vigente no hay nada; en el archivo (lo antiguo que ya no cabía):',
                      ...archivo.map((e) => renderEntry(e, today)),
                    ].join('\n'),
                  },
                ],
                details: { count: 0, archivo: archivo.length },
              };
            }
            return {
              content: [{ type: 'text', text: emptyMemoryText(store, read, query) }],
              details: { count: 0 },
            };
          }
          const partial = compilePartialCoverage(query);
          const text = withCoverageHint(
            lines.join('\n'),
            results.some(({ entry }) => partial(entry.text)),
          );
          return {
            content: [{ type: 'text', text }],
            details: {
              count: lines.length,
              ids: results.map(({ entry }) => entry.id),
              ...(crossHits.length > 0 ? { crossScope: crossHits.length } : {}),
            },
          };
        }

        case 'get': {
          const id = String(args.id ?? '').trim();
          if (!id) {
            throw new Error(
              'la acción get necesita el id (lo ves en el índice del contexto o en recall/list)',
            );
          }
          const entry = store.getIn(read, id);
          if (!entry) {
            return {
              content: [
                { type: 'text', text: `No hay nada con id ${id} en la memoria de este chat.` },
              ],
              details: { found: false },
            };
          }
          return {
            content: [{ type: 'text', text: renderEntry(entry, localDay()) }],
            details: { found: true, superseded: entry.supersededBy !== null },
          };
        }

        case 'explicar': {
          const id = String(args.id ?? '').trim();
          if (!id) throw new Error('la acción explicar necesita el id del hecho');
          // Solo ámbitos visibles desde esta superficie: explicar el origen
          // nunca filtra un hecho que aquí no se puede leer.
          const visibles = [...read, ...scopesOutside(read, opts.ownerRead?.() ?? [])];
          const texto = explicarOrigen(store, visibles, id, opts.ownerId?.() ?? null);
          if (!texto) {
            return {
              content: [
                {
                  type: 'text',
                  text: `No hay nada con id ${id} en la memoria visible desde aquí.`,
                },
              ],
              details: { found: false },
            };
          }
          return { content: [{ type: 'text', text: texto }], details: { found: true, id } };
        }

        case 'timeline': {
          const from = String(args.from ?? '').trim() || undefined;
          const to = String(args.to ?? '').trim() || undefined;
          const cursor = String(args.cursor ?? '').trim() || undefined;
          // Real calendar dates, not just the shape: 2026-02-31 is an error,
          // and an inverted range is an explicit error, never a silent empty.
          for (const [name, value] of [
            ['from', from],
            ['to', to],
          ] as const) {
            if (value && !isValidISODate(value)) {
              throw new Error(
                `${name} debe ser una fecha real YYYY-MM-DD (ej.: 2026-10-01); recibido: ${value}`,
              );
            }
          }
          if (from && to && from > to) {
            throw new Error(`rango inválido: from (${from}) es posterior a to (${to})`);
          }
          if (cursor) {
            const m = /^(.+):(\d+)$/.exec(cursor);
            const cursorDay = m?.[1];
            if (!cursorDay || (cursorDay !== UNKNOWN_DAY && !isValidISODate(cursorDay))) {
              throw new Error(
                `cursor debe ser "YYYY-MM-DD:offset" o "unknown:offset" (lo imprime una página truncada); recibido: ${cursor}`,
              );
            }
          }
          // The timeline is the history layer: replaced entries appear, marked.
          const rendered = renderTimeline(store.allIn(read), { from, to, cursor });
          if (!rendered) {
            return {
              content: [
                {
                  type: 'text',
                  text: cursor
                    ? 'Ese cursor ya no tiene más entradas: fin de la historia.'
                    : 'No hay nada guardado en ese rango de fechas.',
                },
              ],
              details: { count: 0 },
            };
          }
          return {
            content: [{ type: 'text', text: rendered.body }],
            details: {
              count: rendered.inRange,
              hiddenByCap: rendered.hiddenByCap,
              days: rendered.days,
              nextCursor: rendered.nextCursor,
            },
          };
        }

        case 'list': {
          const today = localDay();
          const entries = args.include_superseded
            ? store.allIn(read)
            : activeOnly(store.allIn(read));
          return {
            content: [
              {
                type: 'text',
                text: entries.length
                  ? entries.map((e) => renderEntry(e, today)).join('\n')
                  : emptyMemoryText(store, read, ''),
              },
            ],
            details: { count: entries.length },
          };
        }

        case 'forget': {
          const id = String(args.id ?? '').trim();
          if (!id) throw new Error('la acción forget necesita el id (mira recall o list)');
          const removed = store.forgetIn(read, id);
          log.info('memory removed', { scope, id, removed });
          // Los derivados del grafo los borra el propio almacén (camino común
          // de borrado, attachEntityGraph): aquí y en el panel, la ruta slash
          // y el borrado por texto.
          return {
            content: [
              { type: 'text', text: removed ? `Olvidado ${id}` : `No había nada con id ${id}` },
            ],
            details: { removed },
          };
        }

        case 'save_profile': {
          const text = String(args.text ?? '').trim();
          if (!text) throw new Error('la acción save_profile necesita text');
          if (!snapshot) return noSnapshot();
          // The result is the ground truth of the write: "saved" is only said
          // when the snapshot confirmed the bytes are on disk.
          const result = snapshot.appendEntry(text);
          if (!result.ok) {
            if (result.reason) {
              log.info('profile refused a secret-looking entry', { scope, reason: result.reason });
              return refused(result.reason);
            }
            const error = result.error ?? 'el disco rechazó la escritura';
            log.warn('profile store failed', { scope, err: error });
            return writeFailed(error);
          }
          log.info('profile stored', { scope });
          return {
            content: [{ type: 'text', text: 'Guardado en tu perfil.' }],
            details: { saved: true },
          };
        }

        case 'curated': {
          const curated = curatedGetter?.();
          if (!curated) return noCurated();
          const body = curated.load();
          return {
            content: [{ type: 'text', text: body || 'La memoria curada está vacía todavía.' }],
            details: { empty: body.length === 0 },
          };
        }

        case 'save_curated': {
          const curated = curatedGetter?.();
          if (!curated) return noCurated();
          const text = String(args.text ?? '');
          const res = curated.save(text);
          if (res.ok) {
            log.info('curated memory saved', { scope, bytes: res.bytes });
            return {
              content: [{ type: 'text', text: `Memoria curada guardada (${res.bytes} bytes).` }],
              details: { saved: true, bytes: res.bytes },
            };
          }
          const why: Record<string, string> = {
            'sin-permiso':
              'No la he tocado: la memoria curada solo se actualiza justo tras consolidar la memoria o si el dueño lo pide («memoria curada»).',
            vacio: 'No la he tocado: el texto está vacío.',
            tope: `No la he tocado: pasa del tope (${CURATED_MAX_BYTES} bytes). Acórtala y repite.`,
            filtro:
              'No la he tocado: el texto parece contener un secreto o instrucciones sospechosas.',
            disco: 'No se ha podido guardar (error de disco). No está guardado.',
          };
          log.info('curated memory refused', { scope, reason: res.reason });
          return {
            content: [{ type: 'text', text: why[res.reason] ?? 'No guardada.' }],
            details: { saved: false, reason: res.reason },
            isError: true,
          };
        }

        case 'profile': {
          if (!snapshot) return noSnapshot();
          const perfil = snapshot.load().trim();
          return {
            content: [{ type: 'text', text: perfil || 'El perfil está vacío todavía.' }],
            details: { empty: perfil.length === 0 },
          };
        }

        case 'forget_profile': {
          const query = String(args.query ?? '').trim();
          if (!query) throw new Error('la acción forget_profile necesita query');
          if (!snapshot) return noSnapshot();
          const removed = snapshot.removeEntries(query);
          log.info('profile entries removed', { scope, removed });
          return {
            content: [
              {
                type: 'text',
                text:
                  removed > 0
                    ? `Borrado del perfil (${removed} ${removed === 1 ? 'entrada' : 'entradas'}).`
                    : 'El perfil no tiene nada que contenga eso.',
              },
            ],
            details: { removed },
          };
        }

        case 'history': {
          if (!sessions) {
            return {
              content: [
                { type: 'text', text: 'El historial no está disponible en este contexto.' },
              ],
              details: { available: false },
              isError: true,
            };
          }
          const query = String(args.query ?? '').trim();
          if (!query) throw new Error('la acción history necesita query');
          const started = Date.now();
          let mode: RecallMode = 'lexical';
          let fallback = false;
          let hits: SessionHit[];
          const crossHits: SessionHit[] = [];
          if (semantic) {
            // Recall semántico de sesiones (P1-13): paráfrasis sobre lo hablado.
            mode = 'hybrid';
            try {
              const r = await sessions.searchHybrid(query, scope, semantic, 5);
              hits = r.hits;
              fallback = r.fallback;
            } catch (err) {
              log.warn('semantic session recall unavailable, lexical fallback', {
                err: safeError(err),
              });
              fallback = true;
              hits = sessions.search(query, scope, 5);
            }
          } else {
            hits = sessions.search(query, scope, 5);
          }
          // Transversal al dueño, como en recall: en su DM, también sesiones
          // de sus otros chats, léxico y con tope (el híbrido por ámbito
          // costaría un embed por chat para un estante secundario).
          const crossMax = opts.crossScopeMax ?? CROSS_SCOPE_MAX;
          const seenSessions = new Set(hits.map((h) => h.sessionId));
          for (const s of scopesOutside(read, opts.ownerRead?.() ?? [])) {
            if (crossHits.length >= crossMax) break;
            for (const h of sessions.search(query, s, crossMax)) {
              if (crossHits.length >= crossMax) break;
              if (seenSessions.has(h.sessionId)) continue;
              seenSessions.add(h.sessionId);
              crossHits.push(h);
            }
          }
          opts.onRecall?.({
            source: 'sessions',
            mode,
            ms: Date.now() - started,
            returned: hits.length + crossHits.length,
            fallback,
            crossScope: crossHits.length,
          });
          const renderHit = (h: SessionHit, cross: boolean): string => {
            const when = new Date(h.at).toLocaleDateString('es-ES', {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            });
            return `- [${when}] ${h.title}${cross ? ' (de otro chat)' : ''}: ${sliceSafe((h.snippet || h.summary).replace(/\s+/g, ' '), 220)}`;
          };
          const allHits = [...hits, ...crossHits];
          if (!allHits.length) {
            return {
              content: [
                {
                  type: 'text',
                  text: 'No encuentro nada sobre eso en conversaciones anteriores de este chat.',
                },
              ],
              details: { count: 0 },
            };
          }
          return {
            content: [
              {
                type: 'text',
                text: `En conversaciones anteriores de este chat:\n${[
                  ...hits.map((h) => renderHit(h, false)),
                  ...crossHits.map((h) => renderHit(h, true)),
                ].join('\n')}`,
              },
            ],
            details: {
              count: allHits.length,
              ...(crossHits.length > 0 ? { crossScope: crossHits.length } : {}),
            },
          };
        }

        case 'enlaces': {
          const text = textoEnlaces(store, read, String(args.query ?? ''));
          return { content: [{ type: 'text', text }], details: { action: 'enlaces' } };
        }

        case 'suggest_nudge': {
          // Pure: it runs even without a snapshot, because noticing costs
          // nothing and the answer is only ever a question to the user.
          const text = String(args.text ?? '').trim();
          if (!text) throw new Error('la acción suggest_nudge necesita text');
          const nudge = detectMemoryWorthy(text);
          return {
            content: [
              {
                type: 'text',
                text: nudge.worth
                  ? nudge.suggestion
                  : 'No parece que haya nada duradero que guardar de eso.',
              },
            ],
            details: { worth: nudge.worth, suggestion: nudge.suggestion },
          };
        }

        default:
          throw new Error(`acción desconocida: ${String(args.action)}`);
      }
    },
  };
}
