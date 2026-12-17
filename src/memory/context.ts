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
import {
  compileRecallEvidence,
  type MemoryEntry,
  memoriaCaducada,
  passesRecallGate,
} from '../memory.js';
import { sliceSafe } from '../text.js';
import { plainInline } from '../utils.js';
import { LEARNED_TAG } from './learned-rules.js';
import { compileTerms, memoryWords } from './lexical.js';
import { compilePartialCoverage, withCoverageHint } from './recall-coverage.js';

/** Hard ceiling for the rendered memory section, header and tail included. */
export const MEMORY_CONTEXT_CAP = 2400;
/** Max newest active entries that keep their full text; the cap can lower it. */
export const MEMORY_CONTEXT_FULL_RECENT = 5;
/** Index rows carry the first 80 chars, matching the 9a bench render. */
export const MEMORY_CONTEXT_SNIPPET = 80;

/**
 * Modo selectivo (PA_MEMORIA_SELECTIVA, frente tokens): el bloque estable que
 * va en el prefijo cacheable se reduce a núcleo (reglas aprendidas completas,
 * 2 recientes completas, resto índice) con este tope menor, y los recuerdos
 * relevantes para LA petición de este turno viajan completos en un bloque
 * volátil aparte (relevantBody), que no rompe la caché del prefijo. Antes,
 * los 5 más recientes iban completos aunque no tuvieran nada que ver con la
 * petición y el hecho relevante antiguo quedaba en snippet de 80 chars.
 */
export const MEMORY_CONTEXT_SELECTIVE_CAP = 1500;
/** Presupuesto del bloque volátil de relevantes de este turno. */
export const MEMORY_RELEVANT_CAP = 1200;
/** Máximo de recuerdos relevantes completos por turno. */
export const MEMORY_RELEVANT_MAX = 4;

export interface MemoryContextOptions {
  /** Petición del turno: ordena la relevancia. Sin ella, modo clásico. */
  query?: string;
  /** Activa el modo selectivo descrito arriba. */
  selective?: boolean;
}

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
  /** Bloque volátil del turno: recuerdos seleccionados y/o un aviso de cobertura literal. */
  relevantBody: string;
  /** Recuerdos en relevantBody, incluido el primero si hubo que acortarlo. */
  relevantShown: number;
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
  line: string;
  hidden: boolean;
}

/** Lo temporal lleva su fecha límite a la vista: el modelo sabe que no es para siempre. */
const hasta = (entry: MemoryEntry) => (entry.caduca ? ` (vale hasta ${entry.caduca})` : '');

const compactLine = (entry: MemoryEntry) => indexLine(entry) + hasta(entry);

function relevanceFor(tokens: readonly string[]) {
  const score = compileTerms(tokens, 2);
  return (entry: MemoryEntry) => score(memoryWords(entry.text), memoryWords(entry.tags.join(' ')));
}

/** Relevancia léxica determinista: palabra en el texto = 1, en etiquetas = 2. */
export function memoryRelevance(entry: MemoryEntry, tokens: readonly string[]): number {
  return relevanceFor(tokens)(entry);
}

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
  opts: MemoryContextOptions = {},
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
  const selective = opts.selective === true;
  const fullRecent = selective ? 2 : MEMORY_CONTEXT_FULL_RECENT;
  const cap = selective ? MEMORY_CONTEXT_SELECTIVE_CAP : MEMORY_CONTEXT_CAP;
  // Contabiliza cada línea una vez. Reconstruir el texto en cada descarte
  // convertía el recorte de historiales largos en un bucle cuadrático.
  let length = header.length;
  let fullShown = 0;
  const rows: Row[] = active.map((entry, i) => {
    // Si ni siquiera cabe sola, pasa a índice antes de sacrificar otras
    // notas. Así conserva el id para get y el vencimiento.
    const full =
      (i >= active.length - fullRecent || pinned(entry)) &&
      header.length + 3 + entry.text.length + hasta(entry).length <= cap;
    const line = full ? `- ${plainInline(entry.text)}${hasta(entry)}` : compactLine(entry);
    length += line.length + 1;
    if (full) fullShown++;
    return { entry, line, full, hidden: false };
  });
  const tail = (k: number) => `- … y ${k} más (usa memory action=list)`;
  // En las dos fases las reglas aprendidas son las últimas en ceder.
  const order = [...rows.filter((r) => !pinned(r.entry)), ...rows.filter((r) => pinned(r.entry))];
  for (const row of order) {
    if (length <= cap || fullShown <= 1) break;
    if (!row.full) continue;
    const line = compactLine(row.entry);
    length += line.length - row.line.length;
    row.line = line;
    row.full = false;
    fullShown--;
  }
  let hidden = 0;
  for (const row of order) {
    if (rows.length - hidden <= 1 || length + (hidden ? tail(hidden).length + 1 : 0) <= cap) break;
    length -= row.line.length + 1;
    if (row.full) fullShown--;
    row.hidden = true;
    hidden++;
  }
  const visible = rows.filter((r) => !r.hidden);
  const suffix = hidden ? `\n${tail(hidden)}` : '';
  let body = [header, ...visible.map((r) => r.line)].join('\n');
  if (body.length + suffix.length > cap) {
    // La última fila puede caber sola pero no junto al recuento de ocultas.
    const last = visible[0];
    if (last?.full) {
      body = `${header}\n${compactLine(last.entry)}`;
      last.full = false;
      fullShown--;
    }
    if (body.length + suffix.length > cap) body = `${sliceSafe(body, cap - suffix.length - 1)}…`;
  }
  body += suffix;
  // Relevantes del turno: completos en bloque volátil, sin repetir los que ya
  // van completos en el núcleo estable (reglas aprendidas y recientes).
  let relevantBody = '';
  let relevantShown = 0;
  if (selective && opts.query) {
    // Misma evidencia y misma abstención que el recall de la herramienta,
    // con la etiqueta exacta pesando doble: una sola palabra compartida de
    // una petición con varios temas no mete la nota entera en el turno.
    const evidence = compileRecallEvidence(opts.query, 2);
    const partial = compilePartialCoverage(opts.query);
    let hasPartial = false;
    const ranked: { entry: MemoryEntry; score: number }[] = [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if (!row) continue;
      const { entry } = row;
      if (row.full && !row.hidden) {
        // La nota ya está en el núcleo: solo el aviso depende del turno.
        if (!hasPartial && passesRecallGate(evidence(entry)))
          hasPartial = partial(plainInline(entry.text));
        continue;
      }
      const hit = evidence(entry);
      if (passesRecallGate(hit)) ranked.push({ entry, score: hit.score });
    }
    ranked.sort((a, b) => b.score - a.score);
    const lines: string[] = [];
    let used = 0;
    for (const { entry } of ranked) {
      const prefix = `- [${entry.id}] (${entry.date}) `;
      const end = hasta(entry);
      const room = MEMORY_RELEVANT_CAP - used - prefix.length - end.length;
      if (room <= 0 || (lines.length > 0 && entry.text.length > room)) continue;
      const text = plainInline(entry.text);
      const shown = text.length > room ? `${sliceSafe(text, room - 1)}…` : text;
      hasPartial ||= partial(shown);
      const line = prefix + shown + end;
      lines.push(line);
      used += line.length + 1;
      relevantShown++;
      if (relevantShown === MEMORY_RELEVANT_MAX || used >= MEMORY_RELEVANT_CAP) break;
    }
    relevantBody = withCoverageHint(lines.join('\n'), hasPartial, MEMORY_RELEVANT_CAP);
  }
  return {
    body,
    active: active.length,
    superseded,
    hiddenByCap: hidden,
    fullShown,
    relevantBody,
    relevantShown,
  };
}
