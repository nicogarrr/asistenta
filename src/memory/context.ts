/**
 * Item 9b — the memory section of the context note as an index, not a raw dump.
 *
 * Until now buildContextNote pasted the last 20 entries verbatim, superseded
 * facts included: a corrected fact kept whispering its stale value on every
 * turn, and the section grew with the length of the text, not with the number
 * of things known. The 9a bench (scripts/memory-bench.ts) measured the
 * corpus: 6860 chars for 20 raw entries vs ~2800 for the hybrid chosen here —
 * the newest active entries in full, the rest as one-line index rows —
 * with superseded entries filtered out.
 *
 * An index only works if the full text stays reachable, and it is: the memory
 * tool answers action=get (exact entry by the [id] on the row), action=recall
 * (search) and action=list (every current entry), none of which ever returns
 * a replaced entry as if it were still true. The header says so, so the agent
 * drills down instead of guessing from a snippet.
 *
 * The section is capped at MEMORY_CONTEXT_CAP chars and degrades in two
 * phases (auditor #136 r1): first the oldest full entries compact to their
 * index row — a snippet beats a missing fact — and only once everything left
 * is already compact does the cap start dropping the oldest rows, with a tail
 * line saying how many are gone and how to see them. FULL_RECENT is a
 * maximum, never a promise: the cap wins.
 */
import { localDay } from '../datecontext.js';
import { type MemoryEntry, memoriaCaducada } from '../memory.js';
import { sliceSafe } from '../text.js';
import { plainInline } from '../utils.js';
import { LEARNED_TAG } from './learned-rules.js';

/** Hard ceiling for the rendered memory section, header and tail included. */
export const MEMORY_CONTEXT_CAP = 2400;
/** Max newest active entries that keep their full text; the cap can lower it. */
export const MEMORY_CONTEXT_FULL_RECENT = 5;
/** Index rows carry the first 80 chars, matching the 9a bench render. */
export const MEMORY_CONTEXT_SNIPPET = 80;

export interface MemoryContextRender {
  /** Section body: header, index rows, full recent entries, optional tail. */
  body: string;
  /** Active (non-superseded) entries in the input. */
  active: number;
  /** Superseded entries hidden from the note. */
  superseded: number;
  /** Entries left out entirely to fit MEMORY_CONTEXT_CAP. */
  hiddenByCap: number;
  /** Entries that kept their full text; the rest show as index rows. */
  fullShown: number;
}

/**
 * Las reglas aprendidas de las correcciones del dueño (#916) mandan en cada turno:
 * van siempre con su texto completo y son las últimas en compactarse o caer por el
 * tope. Antes, con cinco recuerdos más nuevos, una regla quedaba en un índice de
 * 80 caracteres y el modelo dejaba de verla entera.
 */
const pinned = (entry: MemoryEntry) => entry.tags.includes(LEARNED_TAG);

const snip = (text: string) =>
  text.length > MEMORY_CONTEXT_SNIPPET ? `${sliceSafe(text, MEMORY_CONTEXT_SNIPPET)}…` : text;

// Entry text is rendered inside the <memory> fence of the context note: a stored
// fact must not be able to close that fence (see plainInline). Storage is untouched.

function indexLine(entry: MemoryEntry): string {
  const tags = entry.tags.map((t) => `#${t}`).join(' ');
  return `- [${entry.id}] (${entry.date})${tags ? ` ${tags}` : ''} ${snip(plainInline(entry.text))}`;
}

interface Row {
  entry: MemoryEntry;
  full: boolean;
}

/** Lo temporal lleva su fecha límite a la vista: el modelo sabe que no es para siempre. */
const hasta = (entry: MemoryEntry) => (entry.caduca ? ` (vale hasta ${entry.caduca})` : '');

const rowLine = (r: Row) =>
  r.full
    ? `- ${plainInline(r.entry.text)}${hasta(r.entry)}`
    : `${indexLine(r.entry)}${hasta(r.entry)}`;

/**
 * Render the memory section of a chat's context note, or null when the chat
 * has no memory at all (the caller then omits the section, as before).
 *
 * `entries` is MemoryStore.all(scope): chronological, newest last, superseded
 * included. Superseded entries are never rendered — a corrected fact must not
 * keep answering after its correction, the same rule the memory tool's
 * recall/list/get apply.
 */
export function renderMemoryContext(
  entries: MemoryEntry[],
  hoy: string = localDay(),
): MemoryContextRender | null {
  if (entries.length === 0) return null;
  const current = entries.filter((e) => e.supersededBy === null);
  const superseded = entries.length - current.length;
  // Lo temporal que ya pasó («esta semana está en Sevilla») no entra: seguiría
  // contestando como si fuera verdad. Sigue en memory action=list.
  const active = current.filter((e) => !memoriaCaducada(e, hoy));
  const caducadas = current.length - active.length;
  // Solo el recuento: la descripción de la herramienta memory (cargada en cada
  // turno) ya explica get/recall/list, repetirlo aquí gastaba tokens en cada nota.
  const header =
    `Memoria del chat: ${active.length} activas · ${superseded} superadas ocultas` +
    `${caducadas > 0 ? ` · ${caducadas} caducadas ocultas` : ''}.`;
  const rows: Row[] = active.map((entry, i) => ({
    entry,
    full: i >= active.length - MEMORY_CONTEXT_FULL_RECENT || pinned(entry),
  }));
  const tail = (k: number) => `- … y ${k} más (usa memory action=list)`;
  const build = (rs: Row[], hidden: number) =>
    [header, ...rs.map(rowLine), ...(hidden > 0 ? [tail(hidden)] : [])].join('\n');
  // Phase 1: compact the oldest full entries to index rows (never the newest).
  let fullShown = rows.filter((r) => r.full).length;
  while (fullShown > 1 && build(rows, 0).length > MEMORY_CONTEXT_CAP) {
    const oldestFull = rows.find((r) => r.full && !pinned(r.entry)) ?? rows.find((r) => r.full);
    if (!oldestFull) break;
    oldestFull.full = false;
    fullShown--;
  }
  // Phase 2: only then drop the oldest rows entirely, counted in the tail.
  let hidden = 0;
  while (rows.length > 1 && build(rows, hidden).length > MEMORY_CONTEXT_CAP) {
    const drop = rows.findIndex((r) => !pinned(r.entry));
    rows.splice(drop >= 0 ? drop : 0, 1);
    hidden++;
  }
  let body = build(rows, hidden);
  // One pathological entry could exceed the cap on its own; the cap still holds.
  if (body.length > MEMORY_CONTEXT_CAP) body = `${sliceSafe(body, MEMORY_CONTEXT_CAP - 1)}…`;
  return { body, active: active.length, superseded, hiddenByCap: hidden, fullShown };
}
