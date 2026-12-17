import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { localDay, localTimeZone } from './datecontext.js';
import { writeFileReplacing } from './fs-tmp.js';
import { log } from './log.js';
import type { EntityGraphStore } from './memory/entity-graph.js';
import { compileTermMatcher, memoryWords } from './memory/lexical.js';
import {
  ETIQUETA_ASISTENTA,
  esLineaRelacionadoAuto,
  etiquetaTema,
  fijarPropiedades,
  fijarRelacionado,
  leerPropiedad,
  lineaRelacionado,
  obsidianActivo,
  type PartesNota,
  type PerfilTema,
  propiedadesSoloNuestras,
  separarFrontmatter,
  temasRelacionados,
  unirFrontmatter,
} from './memory/obsidian.js';
import {
  clasificarTema,
  codificarChat,
  decodificarChat,
  normalizarTema,
  TEMA_GENERAL,
} from './memory/temas.js';
import { isValidISODate, memoriaCaducada } from './memory/validity.js';
import { isOwnerPrivateScope } from './owner-scope.js';
import { paths } from './paths.js';
import { foldAccents } from './text.js';

/**
 * Long-term memory: one markdown file per scope, human-editable, capped.
 *
 * The design constraint is not "remember more", it is "still be able to read
 * everything". A prompt that grows by 200 tokens a week eventually stops
 * fitting, and the first thing that gets cut is the oldest thing, which is
 * usually the most useful. So memory is one file per chat, a hard byte cap,
 * and a file format that is a bullet list rather than a database: the model
 * edits it with a text tool when it wants to, and the parse tolerates whatever
 * it wrote there.
 *
 * ```
 * # Memory for telegram:main:8258546109
 *
 * - [m3f2a1b4] (2026-10-01) user prefers answers in Spanish
 * - [a71c0de5] (2026-10-02, tags: lang work, supersedes: m3f2a1b4) user prefers Catalan
 * - [m3f2a1b4] (2026-10-01, superseded-by: a71c0de5) user prefers answers in Spanish
 * ```
 *
 * Metadata after the date is optional `key: value` pairs, comma separated, so
 * the agent can add a fact or correct one with a plain text write.
 */
export interface MemoryEntry {
  id: string;
  /** `YYYY-MM-DD`, the day the fact was written down. */
  date: string;
  /**
   * `HH:MM:SS` hora local, solo en las entradas que la piden (reglas aprendidas): con el
   * día solo, dos reglas del mismo día en ámbitos distintos no tenían orden. Opcional y
   * en su propio campo, así un fichero viejo se lee igual y uno nuevo no rompe a nadie.
   */
  time?: string;
  text: string;
  tags: string[];
  /** Ids of the entries this one replaces. */
  supersedes: string[];
  /** Set on the entry that was replaced, so history stays auditable. */
  supersededBy: string | null;
  /**
   * Tema (fichero `notas/<tema>.md`) en una memoria por temas. Solo lo rellena
   * un MemoryStore `porTema`; en la memoria por chat no se escribe en el fichero.
   */
  tema?: string;
  /**
   * `YYYY-MM-DD`: último día en que el hecho vale («esta semana está en Sevilla»).
   * Pasado ese día deja de entrar en el contexto (Active Memory: lo temporal no se
   * queda susurrando para siempre), pero sigue en el fichero y en memory list.
   * Sin él, el hecho es permanente, como siempre.
   */
  caduca?: string;
}

const DIA = /^\d{4}-\d{2}-\d{2}$/;

export { memoriaCaducada } from './memory/validity.js';

/** Los identificadores son locales al ámbito, no únicos en toda la memoria. */
export interface ScopedMemoryEntry {
  scope: string;
  entry: MemoryEntry;
}

export interface MemoryDoc {
  scope: string;
  entries: MemoryEntry[];
  /**
   * Anything the model or the user wrote that is not a bullet. Preserved
   * verbatim: silently dropping a hand-written section the next time a fact is
   * added is how an agent loses the user's trust in its own memory.
   */
  notes: string[];
}

export interface RememberOptions {
  tags?: string[];
  /** Replace the entry with this id in place instead of appending a new one. */
  id?: string;
  /** Ids this fact replaces. They are marked superseded, not deleted. */
  supersedes?: string[];
  /** Guardar también la hora local (`time`), para ordenar dentro del mismo día. */
  stampTime?: boolean;
  /** Tema elegido al escribir (memoria por temas). Sin él, lo decide el clasificador local. */
  tema?: string;
  /** Último día en que vale (`YYYY-MM-DD`); sin él, permanente. Otro formato se rechaza. */
  caduca?: string;
}

/**
 * Hard cap on one scope's file. Past this the oldest entries are evicted: an
 * unbounded memory file eventually does not fit in a prompt, and the failure
 * mode is silent truncation of the system prompt in the middle of a run.
 */
export const MAX_MEMORY_BYTES = 64 * 1024;
/**
 * Tags whose entries are evicted last when a scope hits its cap. `aprendido` is
 * learned-rules.ts's LEARNED_TAG (not imported: that module imports this one).
 */
export const PINNED_MEMORY_TAGS: readonly string[] = ['aprendido'];
export const MAX_ENTRY_CHARS = 2_000;
const DEFAULT_RECALL = 10;
const MAX_RECALL = 50;
/** Windows allows 255 chars per component; the stem is kept well under it. */
const MAX_SCOPE_STEM = 96;
const SUFFIX = '.md';

/**
 * Credential-shaped text is refused at the content boundary, not only at the
 * path boundary. `CREDENTIAL_PATH` in permissions.ts is deliberately not exported
 * and covers paths; memory holds prose, so a token pasted into a chat would end
 * up in a plaintext file that is loaded into every future prompt. A refusal is
 * cheap here (the user rephrases), the alternative is not.
 */
const SECRET_TOKEN =
  /(?:^|[^A-Za-z0-9])((?:sk|rk|pk)-[A-Za-z0-9_-]{16,}|(?:gh[pousr]_[A-Za-z0-9]{20,})|(?:github_pat_[A-Za-z0-9_]{20,})|(?:xox[baprs]-[A-Za-z0-9-]{10,})|(?:AKIA[0-9A-Z]{16})|(?:AIza[0-9A-Za-z_-]{35})|(?:eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}))/;
const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const NAMED_SECRET =
  /\b(?:password|passwd|pwd|secret|token|api[\s_-]?key|access[\s_-]?key|bearer|authorization)\b\s*[:=]\s*["']?[^\s"',;]{8,}/i;

/**
 * The same shape said in Spanish ("mi contraseña de Netflix, que es Tigre-9921-xyz").
 * The value must carry a digit or a symbol so "la clave es importante" is prose.
 */
const NAMED_SECRET_ES =
  /\b(?:contraseña|contrasena|clave|pin|passphrase)\b[^.\n]{0,40}?(?:\bes\b|[:=])\s*["']?(?=[^\s"',;]*[\d!@#$%^&*_-])[^\s"',;]{6,}/iu;

/** Luhn, because a bare 13-19 digit run also matches order numbers and epoch stamps. */
function luhn(grouped: string): boolean {
  const digits = grouped.replace(/[ -]/g, '');
  let sum = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let value = digits.charCodeAt(i) - 48;
    if (alternate) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

export function looksLikeCredential(text: string): boolean {
  if (
    SECRET_TOKEN.test(text) ||
    PRIVATE_KEY_BLOCK.test(text) ||
    NAMED_SECRET.test(text) ||
    NAMED_SECRET_ES.test(text)
  ) {
    return true;
  }
  for (const candidate of text.matchAll(/\d(?:[ -]?\d){12,18}/g)) {
    if (luhn(candidate[0])) return true;
  }
  return false;
}

/**
 * Scope to filename. Percent-encoding is reversible and injective; `..`, `:`,
 * `/` and `\` all become `%XX`, so no scope can escape the memory dir and no two
 * scopes can collide (`a_b` and `a:b` stay distinct). Two Windows cases need
 * more: `CON`/`COM1` are device names with *any* extension, and NTFS allows 255
 * characters, so an overlong scope falls back to a digest stem whose scope is
 * recovered from the file header instead of from its name.
 */
const SAFE_CHAR = /^[A-Za-z0-9-]$/;
const RESERVED_STEM = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const DIGEST_MARK = '_d';

function percentEncode(scope: string): string {
  let out = '';
  for (const byte of Buffer.from(scope, 'utf8')) {
    const char = String.fromCharCode(byte);
    out +=
      byte < 0x80 && SAFE_CHAR.test(char)
        ? char
        : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

function percentDecode(stem: string): string | null {
  const bytes: number[] = [];
  for (let i = 0; i < stem.length; i++) {
    const char = stem.charAt(i);
    if (char !== '%') {
      if (!SAFE_CHAR.test(char)) return null;
      bytes.push(stem.charCodeAt(i));
      continue;
    }
    const hex = stem.slice(i + 1, i + 3);
    if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return null;
    bytes.push(Number.parseInt(hex, 16));
    i += 2;
  }
  return Buffer.from(bytes).toString('utf8');
}

export function scopeToFilename(scope: string): string {
  let stem = percentEncode(scope);
  // `_` is never emitted unencoded (it is not in SAFE_CHAR), so a leading `_`
  // is an unambiguous escape marker rather than something a scope can produce.
  if (RESERVED_STEM.test(stem)) stem = `_${stem}`;
  if (stem.length > MAX_SCOPE_STEM) {
    stem = `${DIGEST_MARK}${createHash('sha256').update(scope, 'utf8').digest('hex').slice(0, 32)}`;
  }
  return `${stem}${SUFFIX}`;
}

/**
 * Null for a digest stem: that scope is only recoverable from the file's own
 * header, which is why every file carries one. Callers that need the scope for
 * an arbitrary filename should parse the file (`MemoryStore.scopes`).
 */
export function filenameToScope(filename: string): string | null {
  const stem = filename.endsWith(SUFFIX) ? filename.slice(0, -SUFFIX.length) : filename;
  if (stem.startsWith(DIGEST_MARK)) return null;
  const body = stem.startsWith('_') ? stem.slice(1) : stem;
  return percentDecode(body);
}

export function memoryFile(dir: string, scope: string): string {
  return join(dir, scopeToFilename(scope));
}

const BULLET = /^-\s*\[([A-Za-z0-9_-]{1,32})\]\s*\(([^)]*)\)\s*(.*)$/;
const TITLE = /^#\s*Memory for (.*)$/;

function parseBullet(line: string): MemoryEntry | null {
  const match = BULLET.exec(line);
  if (!match) return null;
  const id = match[1];
  const rawMeta = match[2];
  const rawText = match[3];
  if (!id || rawMeta === undefined || rawText === undefined) return null;
  const fields = rawMeta.split(',').map((f) => f.trim());
  const date = fields.shift() ?? '';
  const entry: MemoryEntry = {
    id,
    date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : 'unknown',
    text: rawText.trim(),
    tags: [],
    supersedes: [],
    supersededBy: null,
  };
  for (const field of fields) {
    const colon = field.indexOf(':');
    if (colon < 0) continue;
    const key = field.slice(0, colon).trim().toLowerCase();
    const value = field.slice(colon + 1).trim();
    if (!value) continue;
    if (key === 'tags') entry.tags = value.split(/\s+/).filter(Boolean);
    else if (key === 'supersedes') entry.supersedes = value.split(/\s+/).filter(Boolean);
    else if (key === 'superseded-by') entry.supersededBy = value;
    else if (key === 'time' && /^\d{2}:\d{2}(:\d{2})?$/.test(value)) entry.time = value;
    else if (key === 'caduca' && DIA.test(value)) entry.caduca = value;
    // Unknown metadata is dropped rather than fatal: a hand-written field must
    // not make the whole file unreadable.
  }
  return entry;
}

/**
 * Tolerant on purpose. Every line that is not a title or a bullet becomes a
 * note, so a section the model added by hand survives parse and serialize
 * instead of being deleted by the next `remember`.
 */
export function parseMemory(markdown: string): MemoryDoc {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const doc: MemoryDoc = { scope: '', entries: [], notes: [] };
  for (const [index, line] of lines.entries()) {
    const title = index === 0 ? TITLE.exec(line) : null;
    if (title?.[1] !== undefined) {
      doc.scope = title[1].trim();
      continue;
    }
    if (line.trim() === '') continue;
    const entry = parseBullet(line);
    if (entry) doc.entries.push(entry);
    else doc.notes.push(line.trimEnd());
  }
  return doc;
}

/** Una línea `- [id] (meta) texto`; `chat` va tras la fecha en los ficheros de tema. */
export function serializeEntry(entry: MemoryEntry, chat?: string): string {
  const meta = [
    entry.date,
    chat !== undefined ? `chat: ${codificarChat(chat)}` : null,
    entry.time ? `time: ${entry.time}` : null,
    entry.tags.length > 0 ? `tags: ${entry.tags.join(' ')}` : null,
    entry.supersedes.length > 0 ? `supersedes: ${entry.supersedes.join(' ')}` : null,
    entry.supersededBy ? `superseded-by: ${entry.supersededBy}` : null,
    entry.caduca ? `caduca: ${entry.caduca}` : null,
  ].filter((part): part is string => part !== null);
  return `- [${entry.id}] (${meta.join(', ')}) ${entry.text}`;
}

/** Una línea de un fichero de tema: el hecho y su chat (null si la línea no lo dice). */
export function parseTemaLine(line: string): { entry: MemoryEntry; chat: string | null } | null {
  const m = BULLET.exec(line);
  const entry = m ? parseBullet(line) : null;
  if (!m || !entry) return null;
  let chat: string | null = null;
  for (const field of (m[2] ?? '').split(',')) {
    const f = field.trim();
    if (f.toLowerCase().startsWith('chat:')) {
      const v = f.slice(5).trim();
      if (v) chat = decodificarChat(v);
    }
  }
  return { entry, chat };
}

export function serializeMemory(doc: MemoryDoc): string {
  const out = [`# Memory for ${doc.scope}`, ''];
  for (const entry of doc.entries) {
    const meta = [
      entry.date,
      entry.time ? `time: ${entry.time}` : null,
      entry.tags.length > 0 ? `tags: ${entry.tags.join(' ')}` : null,
      entry.supersedes.length > 0 ? `supersedes: ${entry.supersedes.join(' ')}` : null,
      entry.supersededBy ? `superseded-by: ${entry.supersededBy}` : null,
      entry.caduca ? `caduca: ${entry.caduca}` : null,
    ].filter((part): part is string => part !== null);
    out.push(`- [${entry.id}] (${meta.join(', ')}) ${entry.text}`);
  }
  if (doc.notes.length > 0) out.push('', ...doc.notes);
  return `${out.join('\n')}\n`;
}

export function memoryTitle(scope: string): string {
  return `# Memory for ${scope}`;
}

/** What `read` returns for a scope that has no file yet. */
export function emptyMemoryDoc(scope: string): string {
  return `${memoryTitle(scope)}\n\nNothing remembered yet. One durable fact per bullet, oldest first: \`- [id] (YYYY-MM-DD) fact\`.\n`;
}

function today(): string {
  return localDay();
}

const timeFormatters = new Map<string, Intl.DateTimeFormat>();

/** Hora local `HH:MM:SS` en la misma zona que `localDay()`. */
function nowTime(): string {
  const zone = localTimeZone();
  let fmt = timeFormatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    timeFormatters.set(zone, fmt);
  }
  return fmt.format(new Date());
}

/**
 * Tags travel inside the bullet's parenthesis group as a space-separated list.
 * Commas separate the metadata fields and whitespace separates list members:
 * a tag containing either would be silently truncated on the next parse, so
 * both are stripped on the way in.
 */
function normalizeTags(tags: string[] | undefined): string[] {
  if (!tags) return [];
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw
      .replace(/^#/, '')
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .slice(0, 32)
      .toLowerCase();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/**
 * Lexical scoring, deliberately not a vector search.
 *
 * One human's memory is a few hundred lines. At that size lexical matching is
 * predictable, free, and auditable: you can read why an entry was recalled, and
 * you can find out what the model saw without a second service and an index that
 * has to be rebuilt. Embeddings would add a cost, a failure mode, and a
 * similarity that is hard to argue with when it picks the wrong memory.
 */
/**
 * Palabras vacías es/en: no dicen de qué va la consulta. Con el antiguo casamiento por
 * subcadena, «de», «el» o «la» aparecían dentro de casi cualquier nota y una
 * pregunta SIN respuesta («¿cuántos hijos tiene?») devolvía ~9 de 10 notas
 * (medido en qa/recall-bench). Se comparan en minúsculas y sin tildes.
 */
export const RECALL_STOPWORDS: ReadonlySet<string> = new Set(
  (
    'a al algo algun alguna algunos ante con contra cual cuales cuando cuanto cuantos cuantas ' +
    'como cada de del desde donde el ella ellas ellos en entre era es esta estan este esto estos ' +
    'fue ha han hay la las le les lo los me mi mis muy ni no nos o para pero por porque que quien ' +
    'quienes se ser si sin sobre son su sus te tiene tienen tu tus un una unas uno unos y ya yo ' +
    'the of and or to in on at is are was be for with by from as it its this that these those ' +
    'what which who whom how when where why do does did has have had my your his her our their ' +
    'an not'
  ).split(' '),
);

export interface RecallOptions {
  /** Include expired (`caduca < today`) entries when true. Defaults to false. */
  includeExpired?: boolean;
  /** Override local day (`YYYY-MM-DD`) used for expiration checks (useful for tests). */
  today?: string;
}

/**
 * Muletillas de petición y palabras marco que por sí solas no identifican un
 * recuerdo: el verbo genérico de la pregunta («¿a qué hora se levanta?»,
 * «¿cuánto paga de alquiler?», «¿cómo va a la terminal?») no es el tema, y
 * si puntúa arrastra notas que solo comparten ese verbo («va» en otra nota,
 * «mal» en «duerme mal» ante «qué medicamentos le sientan mal»).
 */
const REQUEST_WORDS = new Set(
  (
    'cuanta ese esa eso has tener tengo quiero quieres quiere puedes puede puedo hacer dime sabes ' +
    'recuerdas tambien mas menos nada todo toda todos todas hola tal usa utiliza ' +
    'hora horas dia dias mal bien hace hacen va voy vas van vamos ir queda quedan deberia debe deben ' +
    'sienta sientan paga pagar pagas pagan sale salen salgo salir hoy ayer ahora mucho mucha muchos muchas poco poca favor gracias ' +
    'please thanks today'
  ).split(' '),
);

export function isMemoryTerm(t: string): boolean {
  return (t.length >= 2 || /^\d$/.test(t)) && !RECALL_STOPWORDS.has(t) && !REQUEST_WORDS.has(t);
}

/**
 * Palabras marco de la pregunta: nombran la categoría o el encuadre, no el
 * tema («qué idioma quiere estudiar», «qué entidad bancaria usa», «por qué
 * canal quiere los avisos», «qué alimentos evita»). Siguen puntuando si la
 * nota las trae, pero no cuentan como tema a la hora de abstenerse: basta
 * que case el tema de verdad.
 */
const FRAME_WORDS = new Set(
  'idioma lengua entidad canal medio grupo tipo clase categoria lugar sitio fecha nombre vez veces evita evitar documento presentar presenten presenta toma tomar toman lleva llevar'.split(
    ' ',
  ),
);

export interface RecallEvidence {
  score: number;
  /** Términos distintos de la consulta que casaron con la nota. */
  matched: number;
  /** Términos de tema de la consulta (sin vacías, muletillas ni marco). */
  topicTerms: number;
  /** Términos con contenido (sin vacías ni muletillas, marco incluido). */
  contentTerms: number;
  /** Palabras de la consulta tal cual, vacías incluidas. */
  queryTerms: number;
  /** La consulta entera aparece literal en la nota o en una etiqueta. */
  literal: boolean;
}

/**
 * Abstención: una nota solo responde si la evidencia cubre la pregunta.
 * Casar una sola palabra de una pregunta con varios temas no basta
 * («¿qué talla de pantalón usa?» no lo responde la talla de zapatos, ni
 * «color favorito de su abuelo» el restaurante favorito): antes eso
 * devolvía algo en 2 de 6 preguntas sin respuesta de la batería. Pasa si
 * la frase es literal, si casan 2+ términos, o si casa todo el tema de la
 * pregunta (una paráfrasis de un solo tema: «¿dónde queda su domicilio?»).
 */
export function passesRecallGate(evidence: RecallEvidence): boolean {
  // Una frase de solo vacías («qué tal») no es un tema aunque aparezca
  // literal; una sola palabra buscada sí («té», que al plegar acentos cae
  // en la vacía «te» y solo se reconoce por la frase literal).
  if (evidence.literal && (evidence.contentTerms > 0 || evidence.queryTerms === 1)) return true;
  if (evidence.matched === 0) return false;
  return evidence.matched >= 2 || evidence.matched >= evidence.topicTerms;
}

export function compileRecallEvidence(query: string, tagWeight = 1) {
  const terms = memoryWords(query);
  const content = [...new Set(terms.filter(isMemoryTerm))];
  const topicTerms = content.filter((t) => !FRAME_WORDS.has(t)).length;
  const match = compileTermMatcher(content, tagWeight);
  // La consulta literal conserva su bonificación incluso si consta de palabras
  // vacías («por qué»), pero solo entre límites de palabra («IVA» ≠ «activa»).
  // Secuencia de palabras, sin construir la cadena de cada nota por búsqueda.
  const includesPhrase = (words: readonly string[]): boolean => {
    if (!terms.length || terms.length > words.length) return false;
    outer: for (let i = 0; i + terms.length <= words.length; i++) {
      for (let j = 0; j < terms.length; j++) {
        if (words[i + j] !== terms[j]) continue outer;
      }
      return true;
    }
    return false;
  };
  return (entry: MemoryEntry): RecallEvidence => {
    const words = memoryWords(entry.text);
    const tags = memoryWords(entry.tags.join(' '));
    const { score, matched } = match(words, tags);
    // Sin ningún término casado la frase no puede estar, salvo consulta de
    // solo vacías («por qué»), donde matched es 0 por construcción.
    const literal =
      (matched > 0 || content.length === 0) && (includesPhrase(words) || includesPhrase(tags));
    return {
      score: (literal ? 4 : 0) + score,
      matched,
      topicTerms,
      contentTerms: content.length,
      queryTerms: terms.length,
      literal,
    };
  };
}

function compileRecall(query: string) {
  const evidence = compileRecallEvidence(query);
  return (entry: MemoryEntry) => evidence(entry).score;
}

export function scoreEntry(entry: MemoryEntry, query: string): number {
  return compileRecall(query)(entry);
}

/** ¿Responde esta nota a la consulta, o hay que abstenerse? */
export function isRecallHit(entry: MemoryEntry, query: string): boolean {
  return passesRecallGate(compileRecallEvidence(query)(entry));
}

/**
 * Ranking léxico con abstención, el mismo que usa `recallIn`: solo notas que
 * pasan la puerta, mejor puntuación primero y empate al más reciente.
 */
export function rankRecall(
  entries: readonly MemoryEntry[],
  query: string,
  limit = 10,
): MemoryEntry[] {
  const evidence = compileRecallEvidence(query);
  return entries
    .map((entry, index) => ({ entry, index, hit: evidence(entry) }))
    .filter(({ hit }) => passesRecallGate(hit))
    .sort((a, b) => b.hit.score - a.hit.score || b.index - a.index)
    .slice(0, Math.max(0, limit))
    .map(({ entry }) => entry);
}

const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 5_000;
const LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(4));

/**
 * After deleting `gone`, no remaining fact may point at them. A deleted
 * correction used to leave the fact it replaced with `superseded-by: <gone id>`:
 * hidden from recall for good, corrected by something that no longer exists.
 * Forgetting the correction makes the older fact current again.
 */
function unlinkRemoved(doc: MemoryDoc, gone: Set<string>): void {
  for (const e of doc.entries) {
    if (e.supersededBy !== null && gone.has(e.supersededBy)) e.supersededBy = null;
    if (e.supersedes.some((x) => gone.has(x)))
      e.supersedes = e.supersedes.filter((x) => !gone.has(x));
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** True when the lock at `lock` can be taken over: owner gone or lock too old. */
function lockIsStale(lock: string): boolean {
  try {
    const age = Date.now() - statSync(lock).mtimeMs;
    if (age > LOCK_STALE_MS) return true;
    const pid = Number.parseInt(readFileSync(lock, 'utf8').trim(), 10);
    // An empty lock is one being written right now by its creator: not stale yet.
    if (Number.isNaN(pid)) return false;
    return !pidAlive(pid);
  } catch {
    // Vanished between the failed open and here: the next attempt will get it.
    return false;
  }
}

/**
 * Run `fn` holding an exclusive cross-process lock on `file`. Synchronous on
 * purpose: MemoryStore methods are synchronous, and a short spin (10 ms steps)
 * is what a CLI racing the daemon needs. After LOCK_WAIT_MS the write goes ahead
 * anyway with a warning: losing one fact is better than a memory that can never
 * be written again because of a lock nobody releases.
 */
function withFileLock<T>(file: string, fn: () => T, onBusy?: () => T): T {
  const lock = `${file}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  let fd: number | null = null;
  for (;;) {
    try {
      fd = openSync(lock, 'wx');
      writeSync(fd, String(process.pid));
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      // El mantenimiento aplazable nunca se abre paso por el timeout
      // de una edición interactiva. Queda para la siguiente pasada.
      if (onBusy) return onBusy();
      if (lockIsStale(lock)) {
        try {
          unlinkSync(lock);
        } catch {
          // someone else took it over first
        }
        continue;
      }
      if (Date.now() > deadline) {
        log.warn('memory lock wait timed out, writing anyway', { file });
        break;
      }
      Atomics.wait(LOCK_SLEEP, 0, 0, 10);
    }
  }
  try {
    return fn();
  } finally {
    if (fd !== null) {
      closeSync(fd);
      try {
        unlinkSync(lock);
      } catch {
        // already gone (stolen as stale): nothing to release
      }
    }
  }
}

/**
 * One markdown file per scope.
 *
 * Concurrency: every method here runs synchronously from the first read to the
 * last rename, so two facts cannot be written over each other inside one
 * process even though the surrounding turn awaits things between calls. Across
 * processes (a `pa` CLI command while the daemon is running) every
 * read-modify-write holds `<file>.lock`, created with O_EXCL, and the temp file
 * is per process: before, both wrote the same `<file>.tmp` and the last rename
 * won, so one of the two facts was lost in silence. A lock whose owner is dead
 * or that is older than LOCK_STALE_MS is taken over.
 */
/**
 * Memoria por chat, no por hilo. Las conversaciones de un chat se reparten en
 * hilos (`<chat>#main`, `<chat>#<tema>`, `<chat>#t<id>` o el hilo de una
 * respuesta), pero un hecho que el usuario cuenta respondiendo a un mensaje es
 * suyo en todo el chat: antes se guardaba bajo la clave del hilo y en el chat
 * principal no se recordaba. Se escribe en `<chat>#main` y se lee la unión con el
 * hilo actual (los hechos viejos guardados en hilos siguen apareciendo). Nunca
 * cruza chats: la parte anterior a `#` (el chatKey) no cambia. Un ámbito sin `#`
 * (p. ej. `local`) se queda tal cual.
 */
export interface MemoryScopes {
  write: string;
  read: readonly string[];
}

export function memoryScopesFor(scope: string): MemoryScopes {
  const hash = scope.indexOf('#');
  if (hash < 0) return { write: scope, read: [scope] };
  const write = `${scope.slice(0, hash)}#main`;
  return { write, read: write === scope ? [write] : [write, scope] };
}

/**
 * De unos ámbitos candidatos, los que NO son el chat propio: un ámbito es
 * propio si su lectura comparte algún ámbito con `read` (el hilo y su
 * `#main` son el mismo chat). Lo usa el recall transversal al dueño: desde
 * su DM, los hechos de sus otros chats; nunca al revés.
 */
export function scopesOutside(read: readonly string[], candidates: readonly string[]): string[] {
  const own = new Set(read);
  return [...new Set(candidates)].filter((s) => !memoryScopesFor(s).read.some((m) => own.has(m)));
}

/** Ámbito que lee y edita el panel sin `scope`: el privado del dueño (o `local` sin dueño). */
export function panelMemoryScopeDefault(ownerId: string | number | undefined | null): string {
  return ownerId === undefined || ownerId === null
    ? 'local'
    : `telegram:dm:${String(ownerId)}#main`;
}

/**
 * Lo que enseña la pestaña Memoria del panel. Sin ámbito elegido muestra el chat
 * privado del dueño (`telegram:dm:<id>#main`, donde escriben Telegram y el chat del
 * panel desde #473), no un ámbito `local` que en el día a día está vacío; con un
 * hilo elegido lee como /memoria: el chat principal más ese hilo.
 */
export function panelMemoryEntries(
  memory: MemoryStore,
  scope: string | undefined,
  ownerId: string | number | undefined,
): MemoryEntry[] {
  return memory.allIn(panelMemoryReadScopes(memory, scope, ownerId));
}

/**
 * Ámbitos que lee el panel. Con uno elegido, como /memoria. Sin elegir: el privado del dueño
 * con la forma antigua (`telegram:dm:<id>#main`) MÁS el chat principal con la clave real
 * (`telegram:<cuenta>:<id>#main`, donde escribe Telegram hoy) si hay recuerdos guardados ahí.
 */
export function panelMemoryReadScopes(
  memory: Pick<MemoryStore, 'scopes'>,
  scope: string | undefined,
  ownerId: string | number | undefined | null,
): string[] {
  const chosen = scope?.trim();
  if (chosen) return [...memoryScopesFor(chosen).read];
  const fallback = panelMemoryScopeDefault(ownerId);
  if (ownerId === undefined || ownerId === null) return [fallback];
  const reales = memory
    .scopes()
    .filter((s) => s.endsWith('#main') && s !== fallback && isOwnerPrivateScope(s, ownerId));
  return [fallback, ...reales];
}

export interface MemoryStoreOptions {
  /**
   * Memoria por temas: `notas/<tema>.md`, cada línea con su `chat:`. Sin esto,
   * un fichero por chat (el formato de siempre). Al abrirla, los ficheros por
   * chat que queden se reparten en temas una vez (migrarATemas).
   */
  porTema?: boolean;
  /** Chat al que pertenece una línea escrita a mano sin `chat:` (por defecto `local`). */
  ambitoSinChat?: string;
  /** Tras cada escritura por temas (p. ej. rehacer indice.md). Un fallo aquí no pierde el hecho. */
  alEscribir?: () => void;
  /**
   * Notas de tema como bóveda de Obsidian (solo con `porTema`): propiedades YAML
   * (tags, updated, caduca) y una línea «Relacionado: [[otro-tema]]…». Lo que
   * Nico escriba en Obsidian se conserva siempre.
   */
  obsidian?: boolean;
  /**
   * Raíz de la bóveda para seguir enlaces (acción `enlaces` de la herramienta de
   * memoria). Sin esto solo se miran las notas de tema de esta carpeta.
   */
  boveda?: string;
  /** Solo para tests: se llama justo después de leer las notas, antes de escribir. */
  trasLeer?: (scope: string) => void;
}

/** Memoria por temas encendida salvo `PA_MEMORY_TEMAS=0` (vuelve a un fichero por chat). */
export function memoriaPorTema(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_MEMORY_TEMAS?.trim() !== '0';
}

/**
 * La memoria del daemon y del CLI: `memoria/notas/` por temas. Lo escrito a mano
 * sin `chat:` es del chat privado del dueño cuando se conoce.
 */
export function abrirMemoriaPrincipal(
  ownerScope?: string | null,
  alEscribir?: () => void,
): MemoryStore {
  const porTema = memoriaPorTema();
  const obsidian = porTema && obsidianActivo();
  const store = new MemoryStore(paths.memory, {
    porTema,
    obsidian,
    boveda: paths.boveda,
    ...(ownerScope ? { ambitoSinChat: ownerScope } : {}),
    ...(alEscribir ? { alEscribir } : {}),
  });
  if (obsidian) {
    try {
      store.prepararObsidian();
    } catch (err) {
      log.warn('memoria: no se pudieron preparar las notas para Obsidian', { err: String(err) });
    }
  }
  return store;
}

/** Firma de un hecho para saber si alguien lo cambió (texto, metadatos y tema). */
function firmaHecho(e: MemoryEntry): string {
  return `${serializeEntry(e)}\u0000${e.tema ?? ''}`;
}

/** Índice efímero de un solo ámbito. Un id ambiguo nunca valida una escritura. */
export function currentMemorySource(
  entries: readonly MemoryEntry[],
  day: string,
): (source: MemoryEntry) => boolean {
  const versions = new Map<string, MemoryEntry | null>();
  for (const e of entries) {
    versions.set(
      e.id,
      versions.has(e.id) || e.supersededBy !== null || memoriaCaducada(e, day) ? null : e,
    );
  }
  return (source) => {
    const current = versions.get(source.id);
    return !!current && firmaHecho(current) === firmaHecho(source);
  };
}

/**
 * Fusión a tres bandas de los hechos de un chat cuando las notas cambiaron por
 * fuera (Nico editando en Obsidian) entre que Asistenta las leyó y las escribe:
 * - lo que Asistenta no tocó se queda como está AHORA en el fichero (su edición,
 *   o borrado si él lo borró);
 * - lo que Asistenta cambió o añadió va como Asistenta lo dejó;
 * - lo que él añadió se queda.
 */
export function fusionarHechos(
  base: ReadonlyMap<string, string>,
  nuestros: readonly MemoryEntry[],
  suyos: readonly MemoryEntry[],
): MemoryEntry[] {
  const suyosPorId = new Map(suyos.map((e) => [e.id, e]));
  const out: MemoryEntry[] = [];
  const vistos = new Set<string>();
  for (const e of nuestros) {
    vistos.add(e.id);
    const antes = base.get(e.id);
    if (antes !== undefined && antes === firmaHecho(e)) {
      const suyo = suyosPorId.get(e.id);
      if (suyo) out.push(suyo);
      continue;
    }
    out.push(e);
  }
  for (const e of suyos) if (!base.has(e.id) && !vistos.has(e.id)) out.push(e);
  return out;
}

/** Cabecera de un fichero de tema. */
export function cabeceraTema(tema: string): string {
  return `# Notas: ${tema}`;
}

/** Carpeta (dentro de notas/) donde quedan los ficheros por chat ya repartidos. */
export const CARPETA_COPIA_TEMAS = '_copia-por-chat';

/** Carpeta (dentro de notas/) donde va lo que ya no cabe en la memoria de un chat. */
export const CARPETA_ARCHIVO = 'archivo';

export interface MigracionTemas {
  chats: number;
  hechos: number;
  copia: string | null;
  errores: string[];
}

export class MemoryStore {
  readonly dir: string;
  readonly porTema: boolean;
  readonly #sinChat: string;
  readonly #alEscribir: (() => void) | undefined;
  /**
   * Grafo de entidades derivado (opcional, se enchufa con attachEntityGraph).
   * Olvidar un hecho tiene que borrar también lo que el grafo sacó de él
   * (nombres y enlaces): «ya no sale en recall» no es «no se conserva».
   */
  #entityGraph: EntityGraphStore | null = null;
  readonly obsidian: boolean;
  /** Raíz de la bóveda de Obsidian para seguir enlaces (undefined = solo esta carpeta). */
  readonly boveda: string | undefined;
  readonly #trasLeer: ((scope: string) => void) | undefined;
  /** Cómo estaba cada hecho (de los ficheros de tema) al leerlo, por documento leído. */
  readonly #leido = new WeakMap<MemoryDoc, Map<string, string>>();

  constructor(dir: string = paths.memory, opts: MemoryStoreOptions = {}) {
    this.dir = dir;
    this.porTema = opts.porTema === true;
    this.obsidian = this.porTema && opts.obsidian === true;
    this.boveda = opts.boveda;
    this.#trasLeer = opts.trasLeer;
    this.#sinChat = opts.ambitoSinChat?.trim() || 'local';
    this.#alEscribir = opts.alEscribir;
    mkdirSync(dir, { recursive: true });
    if (this.porTema) {
      try {
        this.migrarATemas();
      } catch (err) {
        log.warn('memoria por temas: la migración falló; los ficheros por chat se siguen leyendo', {
          err: String(err),
        });
      }
    }
  }

  /** Candado: uno por chat en la memoria por chat; uno para toda la carpeta por temas. */
  #lockFile(scope: string): string {
    return this.porTema ? join(this.dir, '.temas') : this.fileFor(scope);
  }

  /** Ficheros `<tema>.md` (no los por chat que queden, ni `_…` ni `.…`). */
  #temaFiles(): string[] {
    const out: string[] = [];
    for (const name of readdirSync(this.dir).sort()) {
      if (!name.endsWith(SUFFIX) || name.startsWith('_') || name.startsWith('.')) continue;
      const tema = name.slice(0, -SUFFIX.length);
      if (normalizarTema(tema) !== tema) continue;
      const file = join(this.dir, name);
      if (this.#esFicheroPorChat(file)) continue;
      out.push(tema);
    }
    return out;
  }

  #esFicheroPorChat(file: string): boolean {
    try {
      const first =
        readFileSync(file, 'utf8')
          .replace(/^\uFEFF/, '')
          .split(/\r?\n/, 1)[0] ?? '';
      return TITLE.test(first);
    } catch {
      return false;
    }
  }

  /** Ficheros por chat (formato antiguo) que siguen en la carpeta, con su chat. */
  #ficherosPorChat(): Array<{ file: string; doc: MemoryDoc }> {
    const out: Array<{ file: string; doc: MemoryDoc }> = [];
    for (const name of readdirSync(this.dir).sort()) {
      if (!name.endsWith(SUFFIX) || name.startsWith('_') || name.startsWith('.')) continue;
      const file = join(this.dir, name);
      if (!this.#esFicheroPorChat(file)) continue;
      const doc = parseMemory(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      if (doc.scope) out.push({ file, doc });
    }
    return out;
  }

  /** Un tema cuyo nombre choca con un fichero por chat que aún no se ha repartido. */
  #temaLibre(tema: string): string {
    let t = tema;
    while (existsSync(this.#temaPath(t)) && this.#esFicheroPorChat(this.#temaPath(t)))
      t = `${t}-tema`;
    return t;
  }

  #temaPath(tema: string): string {
    return join(this.dir, `${tema}${SUFFIX}`);
  }

  /** El chat al que pertenece lo escrito a mano sin `chat:` (el dueño). */
  get ambitoSinChat(): string {
    return this.#sinChat;
  }

  /** Líneas de un fichero de tema sin el bloque de propiedades de arriba. */
  #lineasTema(tema: string): string[] {
    const text = readFileSync(this.#temaPath(tema), 'utf8').replace(/^\uFEFF/, '');
    return separarFrontmatter(text.split(/\r?\n/)).cuerpo;
  }

  /** Una pasada por los temas de disco para todos los ámbitos autorizados.
   * Sin caché entre turnos: se ven también las ediciones manuales. */
  #agruparTemas(scopes: readonly string[]): Map<string, MemoryEntry[]> {
    const groups = new Map<string, MemoryEntry[]>(scopes.map((s) => [s, []]));
    if (!groups.size) return groups;
    for (const tema of this.#temaFiles()) {
      for (const line of this.#lineasTema(tema)) {
        const hit = parseTemaLine(line);
        if (!hit) continue;
        groups.get(hit.chat ?? this.#sinChat)?.push({ ...hit.entry, tema });
      }
    }
    return groups;
  }

  #hechosEnTemas(scope: string): MemoryEntry[] {
    return this.#agruparTemas([scope]).get(scope) ?? [];
  }

  #completarTemas(scope: string, entries: MemoryEntry[]): MemoryEntry[] {
    // Lo que siga en un fichero por chat (migración pendiente o fallida) también cuenta.
    const legacy = this.fileFor(scope);
    if (existsSync(legacy) && this.#esFicheroPorChat(legacy)) {
      const doc = parseMemory(readFileSync(legacy, 'utf8').replace(/^\uFEFF/, ''));
      const ids = new Set(entries.map((e) => e.id));
      for (const e of doc.entries) if (!ids.has(e.id)) entries.push(e);
    }
    // Orden por fecha (estable): el más antiguo primero, como en un fichero por chat.
    return entries.sort((a, b) => a.date.localeCompare(b.date));
  }

  #loadTemas(scope: string): MemoryDoc {
    const entries = this.#hechosEnTemas(scope);
    const leido = new Map(entries.map((e) => [e.id, firmaHecho(e)]));
    const doc: MemoryDoc = { scope, entries: this.#completarTemas(scope, entries), notes: [] };
    this.#leido.set(doc, leido);
    this.#trasLeer?.(scope);
    return doc;
  }

  /**
   * Si las notas cambiaron por fuera desde que se leyó `doc` (Nico en Obsidian, el
   * Bloc de notas, una sincronización), se fusiona en vez de pisar sus cambios.
   */
  #conCambiosExternos(scope: string, doc: MemoryDoc): MemoryDoc {
    const base = this.#leido.get(doc);
    if (!base) return doc;
    const ahora = this.#hechosEnTemas(scope);
    const igual =
      ahora.length === base.size && ahora.every((e) => base.get(e.id) === firmaHecho(e));
    if (igual) return doc;
    log.info('memoria: las notas cambiaron por fuera mientras escribía; conservo esos cambios', {
      scope,
    });
    return { ...doc, entries: fusionarHechos(base, doc.entries, ahora) };
  }

  /** Lo que hace falta para enlazar temas: etiquetas y textos vigentes de cada uno. */
  #perfilDe(tema: string, cuerpo: readonly string[]): PerfilTema {
    const tags = new Set<string>();
    const textos: string[] = [];
    for (const l of cuerpo) {
      const hit = parseTemaLine(l);
      if (!hit || hit.entry.supersededBy !== null) continue;
      for (const t of hit.entry.tags) tags.add(t);
      textos.push(hit.entry.text);
    }
    return { tema, tags: [...tags], textos };
  }

  /** Propiedades y «Relacionado» de una nota de tema (sin tocar nada de Nico). */
  #decorar(
    tema: string,
    partes: PartesNota,
    perfiles: readonly PerfilTema[],
    hechosCambiados: boolean,
  ): PartesNota {
    const hoy = today();
    let caduca: string | null = null;
    for (const l of partes.cuerpo) {
      const hit = parseTemaLine(l);
      const c = hit?.entry.caduca;
      if (!hit || hit.entry.supersededBy !== null || !c || c < hoy) continue;
      if (caduca === null || c < caduca) caduca = c;
    }
    const tieneUpdated = (leerPropiedad(partes.fm, 'updated') ?? []).length > 0;
    const fm = fijarPropiedades(partes.fm, {
      tags: [ETIQUETA_ASISTENTA, etiquetaTema(tema)],
      ...(hechosCambiados || !tieneUpdated ? { updated: hoy } : {}),
      caduca,
    });
    const cuerpo = fijarRelacionado(
      partes.cuerpo,
      lineaRelacionado(temasRelacionados(tema, perfiles)),
    );
    return { fm, cuerpo };
  }

  /**
   * Deja todas las notas de tema listas para Obsidian (propiedades y enlaces). Solo
   * reescribe un fichero si algo cambia; los hechos y lo escrito a mano no se tocan.
   */
  prepararObsidian(): number {
    if (!this.obsidian) return 0;
    return withFileLock(join(this.dir, '.temas'), () => {
      const notas = this.#temaFiles().map((tema) => {
        const file = this.#temaPath(tema);
        const before = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
        const lines = before.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
        return { tema, file, before, partes: separarFrontmatter(lines) };
      });
      const perfiles = notas.map((n) => this.#perfilDe(n.tema, n.partes.cuerpo));
      let escritos = 0;
      for (const n of notas) {
        const text = `${unirFrontmatter(this.#decorar(n.tema, n.partes, perfiles, false)).join('\n')}\n`;
        if (text !== n.before) {
          writeFileReplacing(n.file, text);
          escritos++;
        }
      }
      return escritos;
    });
  }

  /**
   * Reparte los hechos de un chat en sus ficheros de tema. Las líneas de otros
   * chats y lo escrito a mano (lo que no es un hecho) se quedan donde estaban.
   */
  #saveTemas(scope: string, docLeido: MemoryDoc): void {
    const doc = this.#conCambiosExternos(scope, docLeido);
    const porTema = new Map<string, MemoryEntry[]>();
    for (const e of doc.entries) {
      const tema = this.#temaLibre(normalizarTema(e.tema) ?? clasificarTema(e.text, e.tags));
      e.tema = tema;
      const list = porTema.get(tema) ?? [];
      list.push(e);
      porTema.set(tema, list);
    }
    const temas = new Set([...this.#temaFiles(), ...porTema.keys()]);
    const pendientes: Array<{
      tema: string;
      file: string;
      before: string | null;
      partes: PartesNota;
      cambia: boolean;
    }> = [];
    for (const tema of temas) {
      const file = this.#temaPath(tema);
      const mine = (porTema.get(tema) ?? []).map((e) => serializeEntry(e, scope));
      const before = existsSync(file) ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : null;
      if (before === null) {
        if (mine.length === 0) continue;
        pendientes.push({
          tema,
          file,
          before,
          partes: { fm: null, cuerpo: [cabeceraTema(tema), '', ...mine] },
          cambia: true,
        });
        continue;
      }
      const lines = before.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
      // Las propiedades de arriba (Obsidian) no son hechos: se quedan aparte.
      const { fm, cuerpo } = separarFrontmatter(lines);
      const out: string[] = [];
      let placed = false;
      for (const line of cuerpo) {
        const hit = parseTemaLine(line);
        if (hit && (hit.chat ?? this.#sinChat) === scope) {
          if (!placed) out.push(...mine);
          placed = true;
          continue;
        }
        out.push(line);
      }
      if (!placed && mine.length > 0) {
        if (out.length === 1 && out[0] === cabeceraTema(tema)) out.push('');
        out.push(...mine);
      }
      const soloCabecera = out.every(
        (l) => l.trim() === '' || l === cabeceraTema(tema) || esLineaRelacionadoAuto(l),
      );
      if (soloCabecera && mine.length === 0 && propiedadesSoloNuestras(fm, tema)) {
        // Un tema que se ha quedado vacío desaparece (su cabecera era nuestra).
        unlinkSync(file);
        continue;
      }
      pendientes.push({
        tema,
        file,
        before,
        partes: { fm, cuerpo: out },
        cambia: out.join('\n') !== cuerpo.join('\n'),
      });
    }
    const perfiles = this.obsidian
      ? pendientes.map((p) => this.#perfilDe(p.tema, p.partes.cuerpo))
      : [];
    for (const p of pendientes) {
      // Solo se decora la nota cuyos hechos cambiaron: las demás no se reescriben.
      const partes =
        this.obsidian && p.cambia ? this.#decorar(p.tema, p.partes, perfiles, true) : p.partes;
      const text = `${unirFrontmatter(partes).join('\n')}\n`;
      if (text !== p.before) writeFileReplacing(p.file, text);
    }
    this.#retirarPorChat(scope);
    try {
      this.#alEscribir?.();
    } catch (err) {
      log.warn('memoria por temas: alEscribir falló', { err: String(err) });
    }
  }

  /** El fichero por chat ya repartido se aparta (intacto) a `_copia-por-chat/`. */
  #retirarPorChat(scope: string): void {
    const legacy = this.fileFor(scope);
    if (!existsSync(legacy) || !this.#esFicheroPorChat(legacy)) return;
    const dest = join(this.dir, CARPETA_COPIA_TEMAS, 'retirados');
    mkdirSync(dest, { recursive: true });
    let target = join(dest, scopeToFilename(scope));
    for (let n = 1; existsSync(target); n++) target = join(dest, `${n}-${scopeToFilename(scope)}`);
    renameSync(legacy, target);
  }

  /**
   * Una vez: reparte cada fichero por chat en temas. Antes, copia de todos en
   * `_copia-por-chat/<fecha>/`. Después comprueba, byte a byte, que cada hecho
   * (id, fecha, texto, etiquetas, historia) está en un fichero de tema con su chat;
   * si alguno falta, el fichero por chat se queda donde estaba (se sigue leyendo) y
   * el fallo va a `_migracion-temas-error.txt`.
   */
  migrarATemas(now: Date = new Date()): MigracionTemas {
    const report: MigracionTemas = { chats: 0, hechos: 0, copia: null, errores: [] };
    if (!this.porTema) return report;
    const legacy = this.#ficherosPorChat();
    if (legacy.length === 0) return report;
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const copia = join(this.dir, CARPETA_COPIA_TEMAS, stamp);
    mkdirSync(copia, { recursive: true });
    for (const { file } of legacy) {
      const target = join(copia, file.slice(this.dir.length + 1));
      copyFileSync(file, target);
      if (!readFileSync(target).equals(readFileSync(file))) {
        throw new Error(`la copia de ${file} no coincide byte a byte; no se migra nada`);
      }
    }
    report.copia = copia;
    withFileLock(join(this.dir, '.temas'), () => {
      for (const { file, doc } of legacy) {
        const scope = doc.scope;
        try {
          const merged = this.#loadTemas(scope);
          // Hand-written prose of a per-chat file stays in its copy; facts move.
          this.#saveTemasSinRetirar(scope, merged);
          const after = this.#loadTemasSolo(scope);
          const faltan = doc.entries.filter((e) => {
            const want = serializeEntry(e);
            return !after.some((a) => serializeEntry(a) === want);
          });
          if (faltan.length > 0) {
            throw new Error(
              `${faltan.length} hecho(s) no aparecen en los temas: ${faltan.map((e) => e.id).join(' ')}`,
            );
          }
          const temasText = this.#temaFiles()
            .map((t) => readFileSync(this.#temaPath(t)))
            .reduce((acc, b) => Buffer.concat([acc, b]), Buffer.alloc(0));
          for (const e of doc.entries) {
            if (!temasText.includes(Buffer.from(e.text, 'utf8'))) {
              throw new Error(`el texto de ${e.id} no está byte a byte en los temas`);
            }
          }
          this.#retirarPorChat(scope);
          report.chats++;
          report.hechos += doc.entries.length;
        } catch (err) {
          report.errores.push(`${file}: ${String(err)}`);
        }
      }
    });
    if (report.errores.length > 0) {
      writeFileSync(
        join(this.dir, '_migracion-temas-error.txt'),
        `${now.toISOString()}\n${report.errores.join('\n')}\nLos ficheros por chat que fallaron siguen en su sitio y se siguen leyendo; copia en ${copia}\n`,
        'utf8',
      );
      log.warn('memoria por temas: migración con errores', { errores: report.errores.length });
    } else {
      log.info('memoria por temas: migración hecha', {
        chats: report.chats,
        hechos: report.hechos,
        copia,
      });
    }
    return report;
  }

  #saveTemasSinRetirar(scope: string, doc: MemoryDoc): void {
    const legacy = this.fileFor(scope);
    const hold = `${legacy}.migrando`;
    // Retiring happens only after the check: move the per-chat file out of the
    // way of #saveTemas's own retire, then put it back.
    const had = existsSync(legacy);
    if (had) renameSync(legacy, hold);
    try {
      this.#saveTemas(scope, doc);
    } finally {
      if (had) renameSync(hold, legacy);
    }
  }

  /** Solo lo que está en ficheros de tema (sin el fichero por chat). */
  #loadTemasSolo(scope: string): MemoryEntry[] {
    return this.#hechosEnTemas(scope);
  }

  /** Temas con cuántos hechos vigentes tiene cada uno (todos los chats o los dados). */
  temas(scopes?: readonly string[]): Array<{ tema: string; hechos: number }> {
    if (!this.porTema) return [];
    const want = scopes ? new Set(scopes) : null;
    return this.#temaFiles().map((tema) => {
      let hechos = 0;
      for (const line of this.#lineasTema(tema)) {
        const hit = parseTemaLine(line);
        if (!hit || hit.entry.supersededBy !== null) continue;
        if (want && !want.has(hit.chat ?? this.#sinChat)) continue;
        hechos++;
      }
      return { tema, hechos };
    });
  }

  /**
   * La pasada nocturna: lo que quedó en `general` y el clasificador ya sabe
   * colocar pasa a su tema. Nunca borra: el hecho se mueve entero (mismo id).
   */
  reclasificar(): number {
    if (!this.porTema) return 0;
    let movidos = 0;
    for (const scope of this.scopes()) {
      withFileLock(
        this.#lockFile(scope),
        () => {
          const doc = this.#load(scope);
          let count = 0;
          for (const e of doc.entries) {
            if (e.tema !== TEMA_GENERAL) continue;
            const nuevo = clasificarTema(e.text, e.tags);
            if (nuevo !== TEMA_GENERAL) {
              e.tema = nuevo;
              count++;
            }
          }
          // Si alguien editó las notas a mano, reintentaremos la próxima noche.
          if (count && this.#conCambiosExternos(scope, doc) === doc) {
            this.#saveTemas(scope, doc);
            movidos += count;
          }
        },
        () => undefined,
      );
    }
    return movidos;
  }

  /** Ficheros donde vive la memoria de un chat (para copias antes de tocarla). */
  filesFor(scope: string): string[] {
    if (!this.porTema) return existsSync(this.fileFor(scope)) ? [this.fileFor(scope)] : [];
    const out = this.#temaFiles()
      .filter((tema) =>
        readFileSync(this.#temaPath(tema), 'utf8')
          .split(/\r?\n/)
          .some((l) => {
            const hit = parseTemaLine(l);
            return hit !== null && (hit.chat ?? this.#sinChat) === scope;
          }),
      )
      .map((tema) => this.#temaPath(tema));
    if (existsSync(this.fileFor(scope))) out.push(this.fileFor(scope));
    return out;
  }

  fileFor(scope: string): string {
    return memoryFile(this.dir, scope);
  }

  read(scope: string): string {
    if (this.porTema) {
      const doc = this.#loadTemas(scope);
      return doc.entries.length > 0 ? serializeMemory(doc) : emptyMemoryDoc(scope);
    }
    const file = this.fileFor(scope);
    if (!existsSync(file)) return emptyMemoryDoc(scope);
    return readFileSync(file, 'utf8');
  }

  all(scope: string): MemoryEntry[] {
    return this.#load(scope).entries;
  }

  /**
   * One entry by id, inside the scope's own shelf. The context index and
   * recall/list hand out ids, so the tool needs an exact lookup that never
   * crosses scopes. Returns null when the id is unknown here.
   */
  get(scope: string, id: string): MemoryEntry | null {
    return this.#load(scope).entries.find((e) => e.id === id) ?? null;
  }

  #checkedText(text: string, opts: RememberOptions): string {
    const clean = text.trim();
    if (!clean) throw new Error('refusing to store an empty memory');
    if (looksLikeCredential(clean)) {
      throw new Error('refusing to store what looks like a credential; it belongs in the vault');
    }
    // The file is read line by line, so a wrapped fact re-parses as two broken
    // bullets and the second half of a sentence becomes its own "memory".
    if (/[\r\n]/.test(clean)) {
      throw new Error('a memory must be a single line');
    }
    if (clean.length > MAX_ENTRY_CHARS) {
      throw new Error(`memory is ${clean.length} chars, limit is ${MAX_ENTRY_CHARS}`);
    }
    if (opts.caduca !== undefined && !isValidISODate(opts.caduca)) {
      throw new Error('caduca must be a real date (YYYY-MM-DD)');
    }

    return clean;
  }

  remember(scope: string, text: string, opts: RememberOptions = {}): MemoryEntry {
    const clean = this.#checkedText(text, opts);
    return withFileLock(this.#lockFile(scope), () => this.#rememberLocked(scope, clean, opts));
  }

  /**
   * La agrupación y el embedder ya terminaron. Bajo el candado, compara con
   * las versiones leídas ANTES de esperar; una baja, edición o caducidad
   * cancela solo este grupo. No se bloquea al usuario por mantenimiento.
   */
  mergeCurrent(scope: string, sources: readonly MemoryEntry[], tag: string): boolean {
    const canonical = sources[0];
    if (
      !canonical ||
      sources.length < 2 ||
      PINNED_MEMORY_TAGS.includes(tag) ||
      sources.some(
        (e) =>
          e.caduca !== canonical.caduca ||
          e.tema !== canonical.tema ||
          e.tags.some((t) => PINNED_MEMORY_TAGS.includes(t)),
      )
    ) {
      return false;
    }
    const ids = new Set(sources.map((e) => e.id));
    if (ids.size !== sources.length) return false;
    const opts: RememberOptions = {
      tags: [...new Set([...sources.flatMap((e) => e.tags), tag])],
      supersedes: [...ids],
      tema: canonical.tema,
      caduca: canonical.caduca,
    };
    const clean = this.#checkedText(canonical.text, opts);
    return withFileLock<boolean>(
      this.#lockFile(scope),
      () => {
        const doc = this.#load(scope);
        if (this.porTema && this.#conCambiosExternos(scope, doc) !== doc) return false;
        if (!sources.every(currentMemorySource(doc.entries, today()))) return false;
        this.#rememberLocked(scope, clean, opts, doc);
        return true;
      },
      () => false,
    );
  }

  #rememberLocked(
    scope: string,
    clean: string,
    opts: RememberOptions,
    doc = this.#load(scope),
  ): MemoryEntry {
    const id = opts.id ?? this.#newId(doc);
    const tags = normalizeTags(opts.tags);
    const supersedes = [...(opts.supersedes ?? [])];
    const index = doc.entries.findIndex((e) => e.id === id);
    const previous = index >= 0 ? doc.entries[index] : undefined;
    const tema = normalizarTema(opts.tema) ?? undefined;
    if (previous) {
      // Explicit id means "correct that line": same slot, same date, new text.
      const corrected: MemoryEntry = {
        ...previous,
        text: clean,
        tags,
        ...(tema ? { tema } : {}),
        ...(opts.caduca ? { caduca: opts.caduca } : {}),
      };
      doc.entries[index] = corrected;
      this.#save(scope, doc);
      // El texto viejo ya no existe: sus derivados tampoco pueden quedarse.
      // La consolidación volverá a enlazar lo que diga el texto nuevo.
      this.#olvidarDerivados(scope, [id]);
      return corrected;
    }
    const entry: MemoryEntry = {
      id,
      date: today(),
      ...(opts.stampTime ? { time: nowTime() } : {}),
      text: clean,
      tags,
      supersedes,
      supersededBy: null,
      ...(tema ? { tema } : {}),
      ...(opts.caduca ? { caduca: opts.caduca } : {}),
    };
    for (const oldId of supersedes) {
      const target = doc.entries.find((e) => e.id === oldId);
      if (!target) {
        log.warn('supersede target not found', { scope, oldId });
        continue;
      }
      target.supersededBy = id;
    }
    doc.entries.push(entry);
    this.#save(scope, doc);
    return entry;
  }

  /** Add a fact that replaces an older one, keeping both visible in the file. */
  supersede(
    scope: string,
    oldId: string,
    text: string,
    opts: { tags?: string[]; tema?: string; caduca?: string } = {},
  ): MemoryEntry {
    const doc = this.#load(scope);
    const old = doc.entries.find((e) => e.id === oldId);
    if (!old) {
      throw new Error(`no memory with id ${oldId} in ${scope}`);
    }
    // La corrección se queda en el tema del hecho viejo salvo que se diga otro.
    const tema = opts.tema ?? old.tema;
    // Una corrección de texto no convierte una preferencia temporal en permanente.
    return this.remember(scope, text, {
      ...opts,
      caduca: opts.caduca ?? old.caduca,
      ...(tema ? { tema } : {}),
      supersedes: [oldId],
    });
  }

  /**
   * Enchufa el grafo de entidades derivado para que TODOS los borrados de
   * este almacén (tool, /memoria olvidar, panel, reglas aprendidas, borrado
   * por texto) limpien también los derivados del hecho. Sin esto cada
   * superficie tendría que acordarse de limpiar por su cuenta, y cualquiera
   * que no lo hiciera conservaría nombres de un hecho olvidado.
   */
  attachEntityGraph(graph: EntityGraphStore | null): void {
    this.#entityGraph = graph;
  }

  /**
   * Borra los derivados del grafo de los hechos dados. Fail-open a
   * propósito: olvidar es una promesa de privacidad y un fallo del índice
   * derivado nunca puede impedir que el hecho se borre.
   */
  #olvidarDerivados(scope: string, ids: readonly string[]): void {
    const graph = this.#entityGraph;
    if (!graph || ids.length === 0) return;
    try {
      for (const id of ids) graph.unlinkSource('fact', `${scope}:${id}`);
      graph.pruneOrphans();
    } catch (err) {
      log.warn('memoria: no se pudieron borrar los derivados del grafo', { err: String(err) });
    }
  }

  /**
   * Con revisión: borra solo la versión que se seleccionó en ese ámbito.
   * Sin revisión se conserva el borrado por ID de los demás llamadores.
   */
  forget(scope: string, id: string, expected?: MemoryEntry): boolean {
    return withFileLock(this.#lockFile(scope), () => {
      const doc = this.#load(scope);
      if (expected) {
        const matches = doc.entries.filter((e) => e.id === id);
        const current = matches[0];
        if (
          matches.length !== 1 ||
          !current ||
          firmaHecho(current) !== firmaHecho(expected) ||
          (this.porTema && this.#conCambiosExternos(scope, doc) !== doc)
        ) {
          return false;
        }
      }
      const before = doc.entries.length;
      doc.entries = doc.entries.filter((e) => e.id !== id);
      if (doc.entries.length === before) return false;
      unlinkRemoved(doc, new Set([id]));
      this.#save(scope, doc);
      this.#olvidarDerivados(scope, [id]);
      return true;
    });
  }

  /**
   * Delete by text, because that is how a user says it ("forget that I moved to
   * Valencia"). Returns the ids removed so the caller can report exactly what
   * went, since the fuzzy match is the user's problem to see.
   */
  forgetMatching(scope: string, needle: string): string[] {
    // Sin tildes a los dos lados: «olvida que vivo en malaga», escrito deprisa en el móvil,
    // no borraba «Vivo en Málaga» y la respuesta era que no había nada que olvidar.
    const clean = foldAccents(needle.trim().toLowerCase());
    if (!clean) return [];
    return withFileLock(this.#lockFile(scope), () => {
      const doc = this.#load(scope);
      const removed = doc.entries
        .filter((e) => foldAccents(e.text.toLowerCase()).includes(clean))
        .map((e) => e.id);
      if (removed.length === 0) return [];
      const gone = new Set(removed);
      doc.entries = doc.entries.filter((e) => !gone.has(e.id));
      unlinkRemoved(doc, gone);
      this.#save(scope, doc);
      this.#olvidarDerivados(scope, removed);
      return removed;
    });
  }

  clear(scope: string): number {
    return withFileLock(this.#lockFile(scope), () => {
      const doc = this.#load(scope);
      const removed = doc.entries.length;
      const ids = doc.entries.map((e) => e.id);
      doc.entries = [];
      this.#save(scope, doc);
      this.#olvidarDerivados(scope, ids);
      return removed;
    });
  }

  /**
   * Superseded facts are hidden: a fact that was corrected must not win a recall.
   * Expired facts (`caduca < today`) are also hidden by default unless `includeExpired: true`.
   */
  recall(
    scope: string,
    query: string,
    limit: number = DEFAULT_RECALL,
    opts: RecallOptions = {},
  ): MemoryEntry[] {
    return this.recallIn([scope], query, limit, opts);
  }

  /** Mantiene el ámbito de cada nota para la deduplicación y la telemetría.
   * Al ser solo lectura no se calculan las firmas de la fusión de escrituras. */
  allByScope(scopes: readonly string[]): Map<string, MemoryEntry[]> {
    if (!this.porTema) return new Map([...new Set(scopes)].map((s) => [s, this.all(s)]));
    const groups = this.#agruparTemas(scopes);
    for (const [scope, entries] of groups) {
      this.#completarTemas(scope, entries);
      this.#trasLeer?.(scope);
    }
    return groups;
  }

  /** Every entry across several scopes (see memoryScopesFor), file order kept per scope. */
  allIn(scopes: readonly string[]): MemoryEntry[] {
    return [...this.allByScope(scopes).values()].flat();
  }

  getIn(scopes: readonly string[], id: string): MemoryEntry | null {
    for (const scope of new Set(scopes)) {
      const entry = this.get(scope, id);
      if (entry) return entry;
    }
    return null;
  }

  forgetIn(scopes: readonly string[], id: string): boolean {
    for (const scope of new Set(scopes)) if (this.forget(scope, id)) return true;
    return false;
  }

  /** recall over several scopes, merged by score (the first scope wins a tie). */
  recallIn(
    scopes: readonly string[],
    query: string,
    limit: number = DEFAULT_RECALL,
    opts: RecallOptions = {},
  ): MemoryEntry[] {
    return this.recallWithScope(scopes, query, limit, opts).map((hit) => hit.entry);
  }

  /** Conserva el origen durante el ranking, sin reabrir una nota por resultado. */
  recallWithScope(
    scopes: readonly string[],
    query: string,
    limit: number = DEFAULT_RECALL,
    opts: RecallOptions = {},
  ): ScopedMemoryEntry[] {
    const cap = Math.max(1, Math.min(MAX_RECALL, Math.floor(limit)));
    const day = opts.today ?? today();
    const evidence = compileRecallEvidence(query);
    const hits: (ScopedMemoryEntry & { score: number })[] = [];
    // El orden estable resuelve empates: primero el ámbito propio y, dentro
    // de cada uno, las aclaraciones más recientes.
    for (const [scope, entries] of this.allByScope(scopes)) {
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (!entry || entry.supersededBy !== null) continue;
        if (!opts.includeExpired && memoriaCaducada(entry, day)) continue;
        const hit = evidence(entry);
        // Abstención: sin evidencia que cubra la pregunta, vacío.
        if (passesRecallGate(hit)) hits.push({ scope, entry, score: hit.score });
      }
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, cap).map(({ scope, entry }) => ({ scope, entry }));
  }

  /** Every scope that has a file, including digest-stemmed ones. */
  scopes(): string[] {
    if (this.porTema) {
      const set = new Set<string>();
      for (const tema of this.#temaFiles()) {
        for (const line of this.#lineasTema(tema)) {
          const hit = parseTemaLine(line);
          if (hit) set.add(hit.chat ?? this.#sinChat);
        }
      }
      for (const { doc } of this.#ficherosPorChat()) set.add(doc.scope);
      return [...set].sort();
    }
    const out: string[] = [];
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith(SUFFIX)) continue;
      const doc = parseMemory(readFileSync(join(this.dir, name), 'utf8'));
      if (doc.scope) out.push(doc.scope);
    }
    return out.sort();
  }

  #newId(doc: MemoryDoc): string {
    for (let attempt = 0; attempt < 8; attempt++) {
      const id = `m${randomBytes(4).toString('hex')}`;
      if (!doc.entries.some((e) => e.id === id)) return id;
    }
    throw new Error('could not allocate a memory id');
  }

  /**
   * Read errors are allowed to propagate. Treating "cannot read" as "empty" and
   * then writing would silently replace a memory file the agent merely could not
   * open, and losing memory quietly is worse than failing a turn.
   */
  #load(scope: string): MemoryDoc {
    if (this.porTema) return this.#loadTemas(scope);
    const file = this.fileFor(scope);
    if (!existsSync(file)) return { scope, entries: [], notes: [] };
    const doc = parseMemory(readFileSync(file, 'utf8'));
    doc.scope = scope;
    return doc;
  }

  /**
   * Lo que no cabe ya en la memoria (tope de 64 KB por chat) no se pierde: se
   * apunta, entero y con su id, en `archivo/<tema>.md` (o `archivo/<chat>.md` en
   * la memoria por chat). No vuelve al contexto, pero sigue en un fichero que Nico
   * abre en Obsidian o con el Bloc de notas.
   */
  #archivar(scope: string, fuera: readonly MemoryEntry[]): void {
    if (fuera.length === 0) return;
    const dirArchivo = join(this.dir, CARPETA_ARCHIVO);
    mkdirSync(dirArchivo, { recursive: true });
    const porFichero = new Map<string, { titulo: string; lineas: string[] }>();
    for (const e of fuera) {
      const tema = this.porTema ? (normalizarTema(e.tema) ?? clasificarTema(e.text, e.tags)) : null;
      const file = tema
        ? join(dirArchivo, `${tema}${SUFFIX}`)
        : join(dirArchivo, scopeToFilename(scope));
      const grupo = porFichero.get(file) ?? {
        titulo: tema ? `# Archivo: ${tema}` : `# Archivo de ${scope}`,
        lineas: [],
      };
      grupo.lineas.push(this.porTema ? serializeEntry(e, scope) : serializeEntry(e));
      porFichero.set(file, grupo);
    }
    for (const [file, { titulo, lineas }] of porFichero) {
      const antes = existsSync(file) ? readFileSync(file, 'utf8') : null;
      const nuevas = lineas.filter((l) => !antes?.includes(l));
      if (nuevas.length === 0) continue;
      const cabecera =
        antes === null
          ? `${this.obsidian ? `---\ntags:\n  - ${ETIQUETA_ASISTENTA}\n  - memoria/archivo\n---\n` : ''}${titulo}\n\nLo que ya no cabía en la memoria (tope de ${MAX_MEMORY_BYTES / 1024} KB por chat). No entra en el contexto; nada se ha borrado.\n\n`
          : antes.endsWith('\n') || antes === ''
            ? ''
            : '\n';
      appendFileSync(file, `${cabecera}${nuevas.join('\n')}\n`, 'utf8');
    }
    log.info('memoria: lo que no cabía va al archivo', { scope, hechos: fuera.length });
  }

  /**
   * Busca en el archivo (lo que ya no cabía): solo hechos de estos chats, mejor
   * puntuados primero. No vuelven al contexto; sirven cuando recall no encuentra.
   */
  buscarArchivo(scopes: readonly string[], query: string, limit = 5): MemoryEntry[] {
    const dirArchivo = join(this.dir, CARPETA_ARCHIVO);
    if (!query.trim() || !existsSync(dirArchivo)) return [];
    const legacy = new Map(scopes.map((s) => [scopeToFilename(s), s]));
    const allowed = new Set(scopes);
    const rank = compileRecallEvidence(query);
    const day = today();
    const hits: Array<{ e: MemoryEntry; score: number }> = [];
    const vistos = new Set<string>();
    for (const name of readdirSync(dirArchivo).sort()) {
      if (!name.endsWith(SUFFIX)) continue;
      const text = readFileSync(join(dirArchivo, name), 'utf8');
      for (const line of text.split(/\r?\n/)) {
        const hit = parseTemaLine(line);
        if (!hit) continue;
        const chat = hit.chat ?? legacy.get(name) ?? this.#sinChat;
        if (
          !chat ||
          !allowed.has(chat) ||
          hit.entry.supersededBy !== null ||
          memoriaCaducada(hit.entry, day)
        )
          continue;
        if (vistos.has(hit.entry.id)) continue;
        const evidence = rank(hit.entry);
        if (!passesRecallGate(evidence)) continue;
        vistos.add(hit.entry.id);
        hits.push({ e: hit.entry, score: evidence.score });
      }
    }
    return hits
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(1, limit))
      .map((h) => h.e);
  }

  #save(scope: string, doc: MemoryDoc): void {
    let evicted = 0;
    const fuera: MemoryEntry[] = [];
    let droppedNotes = false;
    let text = serializeMemory(doc);
    const over = (): boolean => Buffer.byteLength(text, 'utf8') > MAX_MEMORY_BYTES;
    // Orden de sacrificio: primero los hechos ya corregidos (superseded: ocultos en
    // recall, solo historia), después las notas a mano y solo al final los hechos
    // vigentes más antiguos. Antes se vaciaban los hechos vigentes hasta dejar uno
    // ANTES de mirar las notas: unas notas grandes se llevaban toda la memoria.
    while (over()) {
      const idx = doc.entries.findIndex((e) => e.supersededBy !== null);
      if (idx < 0 || doc.entries.length <= 1) break;
      fuera.push(...doc.entries.splice(idx, 1));
      evicted++;
      text = serializeMemory(doc);
    }
    if (over() && doc.notes.length > 0) {
      // Prose the model wrote by hand is the first thing to go: the entries are
      // the part that has no other copy.
      doc.notes = [];
      droppedNotes = true;
      text = serializeMemory(doc);
    }
    // Las reglas aprendidas (/aprendido) suelen ser lo más antiguo del archivo y
    // tienen su propio tope pequeño: se echan los hechos normales antes que ellas.
    while (over() && doc.entries.length > 1) {
      const idx = doc.entries.findIndex((e) => !e.tags.some((t) => PINNED_MEMORY_TAGS.includes(t)));
      fuera.push(...doc.entries.splice(idx < 0 ? 0 : idx, 1));
      evicted++;
      text = serializeMemory(doc);
    }
    if (evicted > 0) {
      log.warn('memory file hit its cap, evicted oldest entries', {
        scope,
        evicted,
        capBytes: MAX_MEMORY_BYTES,
      });
    }
    if (droppedNotes) {
      log.warn('memory file hit its cap, dropped hand-written notes', {
        scope,
        capBytes: MAX_MEMORY_BYTES,
      });
    }
    // Primero al archivo: si la escritura de después falla, el hecho sigue a salvo.
    this.#archivar(scope, fuera);
    if (this.porTema) {
      this.#saveTemas(scope, doc);
      log.debug('memory written (temas)', { scope, entries: doc.entries.length });
      return;
    }
    const file = this.fileFor(scope);
    // tmp + rename: a crash mid-write must leave the previous memory intact
    // rather than a half-written file the parser would read as "no memories".
    // Per-process (and per-call) temp name: a shared `${file}.tmp` let a CLI and
    // the daemon write into the same temp file and rename each other's bytes.
    // writeFileReplacing también borra el tmp si el rename falla (Windows, destino abierto).
    writeFileReplacing(file, text);
    log.debug('memory written', { scope, entries: doc.entries.length, bytes: text.length });
  }
}
