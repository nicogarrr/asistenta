/**
 * Ayudas puras del turno: memoria episódica, instintos y resumen de
 * herramientas. Movido tal cual desde la cola de cli.ts (fase 1 del
 * troceo); cli.ts reexporta lo que ya exportaba.
 */

import { estimateDueAt, hasDateSignal } from '../alerts/due.js';
import { log, redact } from '../log.js';
import { detectMemoryWorthy } from '../memory/nudges.js';
import { SOLO_HISTORIAL, vigentesEnComandos } from '../memory/temas-comando.js';
import { type MemoryStore, memoryScopesFor } from '../memory.js';
import { sliceSafe } from '../text.js';

/**
 * Best-effort write to the episodic memory.
 *
 * Memory bookkeeping must never be what fails a turn: a broken table is a log
 * line, not an "Algo falló" in the middle of something the user asked for.
 */
export function safeRemember(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    log.warn('memory bookkeeping failed', { err });
  }
}

/**
 * Lowercase and strip accents, so "mañana" and "manana" match the same pattern.
 * Only used for matching; stored text keeps the user's own spelling.
 */

/**
 * The four preference words the instinct category was designed for. Broader
 * matching would record noise as instinct and dilute the confidence counts.
 */
const PREFERENCE_MARKERS = /\b(prefiero|me gusta\w*|siempre|nunca)\b/iu;

/** Ventana de la agenda del vigilante: las caducidades avisan a 30 días. */
export const VIGILANTE_AGENDA_DAYS = 35;

/**
 * What this turn teaches the instinct store: a stated preference in the user's
 * own words, and the tool sequence that actually happened. The raw text, not a
 * paraphrase, so a repeated pattern raises its own confidence instead of forking
 * into a near-duplicate.
 */
export function instinctsFromTurn(
  userText: string,
  toolNames: readonly string[],
): Array<{ pattern: string; category: 'pref' | 'seq' }> {
  const out: Array<{ pattern: string; category: 'pref' | 'seq' }> = [];
  const said = userText.trim();
  if (said && PREFERENCE_MARKERS.test(said)) {
    // Solo la frase con el marcador, no el mensaje entero: «haz X. Prefiero
    // respuestas cortas. Gracias» y «prefiero respuestas cortas» deben
    // reforzar el mismo instinto, no crear dos que nunca maduran.
    const clause =
      said
        .split(/(?<=[.!?])\s+|\n+/)
        .map((s) => s.trim().replace(/[.!?]+$/, ''))
        .find((s) => PREFERENCE_MARKERS.test(s)) ?? said;
    out.push({ pattern: sliceSafe(clause, 200), category: 'pref' });
  }
  // One tool call is an action; two or more in a row is a way of working.
  // Duplicados consecutivos fuera: browser,browser,shell = browser,shell.
  const seq = toolNames.filter((name, i) => i === 0 || name !== toolNames[i - 1]);
  if (seq.length >= 2) {
    out.push({ pattern: seq.join(' -> '), category: 'seq' });
  }
  return out;
}

/**
 * A promise with a date in it, shaped for the follow-up tracker.
 *
 * Detection reuses `detectMemoryWorthy` on purpose: the sentence worth keeping
 * ("voy a pagar el seguro el viernes") is the sentence carrying the promise, and
 * one detector keeps memory and follow-ups in step. A durable statement with no
 * date at all is memory, not a follow-up, and comes back as null.
 */
export function followupFromMessage(
  text: string,
  now = Date.now(),
): { subject: string; dueAt: number } | null {
  const nudge = detectMemoryWorthy(text);
  if (!nudge.worth || !hasDateSignal(text)) return null;
  // The clause the nudge already quoted is the best subject: it is what the user
  // will recognise in /pendientes.
  const first = nudge.suggestion.indexOf('"');
  const last = nudge.suggestion.lastIndexOf('"');
  const quoted = first >= 0 && last > first ? nudge.suggestion.slice(first + 1, last) : '';
  const subject = sliceSafe((quoted || text.trim()).replace(/\s+/g, ' '), 160);
  return { subject, dueAt: estimateDueAt(text, now) };
}

/**
 * The whole /memory reply, free of I/O so its canary runs against a real
 * MemoryStore without a daemon. The scope is thread.key — the same one the
 * turn context and the memory tool use (chatKey#thread). Any other scope
 * answers "No recuerdo nada" with a full memory, which is exactly the bug
 * the audit flagged.
 */
export function runMemoryCommand(memory: MemoryStore, scope: string): string {
  const all = memory.allIn(memoryScopesFor(scope).read);
  const entries = vigentesEnComandos(all);
  if (entries.length) {
    return [
      `Recuerdo ${entries.length} ${entries.length === 1 ? 'cosa' : 'cosas'}:`,
      ...entries.map((e) => `- [${e.id}] ${e.text}`),
    ].join('\n');
  }
  if (all.length) return SOLO_HISTORIAL;
  const scopes = memory.scopes();
  return `No recuerdo nada todavía. Lo aprenderé sobre la marcha. (${scopes.length} ${scopes.length === 1 ? 'conversación' : 'conversaciones'} con memoria)`;
}
const PROTOCOL_XML_TAGS =
  /<\/?(?:tool_call|tool_result|mcp_output|invoke|function_calls)(?=[\s/>])[^>]*>/gi;
const PRIVATE_XML_TAGS = /<(\/?)(think|thinking|thought|reasoning)(?=[\s/>]|$)[^>]*(?:>|$)/gi;

function withoutPrivateProgress(summary: string): string {
  const visible: string[] = [];
  const privateTags: string[] = [];
  let from = 0;
  for (const match of summary.matchAll(PRIVATE_XML_TAGS)) {
    const tag = match[2]?.toLowerCase();
    if (!tag) continue;
    if (privateTags.length === 0) visible.push(summary.slice(from, match.index), ' ');
    if (match[1]) {
      if (privateTags.at(-1) === tag) privateTags.pop();
    } else if (!match[0].endsWith('/>')) {
      privateTags.push(tag);
    }
    from = match.index + match[0].length;
  }
  if (privateTags.length === 0) visible.push(summary.slice(from));
  return visible.join('');
}
// biome-ignore lint/suspicious/noControlCharactersInRegex: se eliminan caracteres de control del resumen
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

/**
 * A short, human-readable description of one tool call, for the action log.
 *
 * Deliberately coarse. The log is a record of *what happened*, and the argument list
 * of a tool call is the single most dangerous thing to write into a plaintext file:
 * a shell command can carry a token, `mail send` carries a recipient, `fill` carries
 * whatever the user is typing into a password box. Everything that reaches this log
 * goes through `redact`, and the summary is capped, so a line in the log can be read
 * aloud over Telegram without thinking about it first.
 *
 * The tool name alone is not enough ("browser, browser, browser"), so the last
 * summary the agent reported is used as the detail when there is one.
 */
export function summarizeToolUse(summary: string): string {
  const cleaned = withoutPrivateProgress(summary)
    .replace(/#< CLIXML[\s\S]*/i, '')
    .replace(PROTOCOL_XML_TAGS, ' ')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // `redact` blanks any value that looks like a secret whatever the key is called,
  // so passing the summary under a neutral key still gets it scrubbed. Se aplica antes
  // del recorte para no partir una URL o credencial por la mitad y se repite después por
  // si el corte dejara algún resto coincidente.
  const scrubbed = redact({ detail: cleaned }).detail as string;
  const capped = sliceSafe(scrubbed, 120).trim();
  const safe = (redact({ detail: capped }).detail as string).trim();
  return safe || 'trabajando en ello';
}
