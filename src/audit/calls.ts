import { createHash } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  type Stats,
  statSync,
} from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { log } from '../log.js';
import { paths } from '../paths.js';

/**
 * Durable, tamper-evident record of every tool call.
 *
 * The action log records what happened per TURN (tool names, coarse detail). It
 * cannot answer "who approved this exact call, with which arguments, and when did
 * it finish": for an always-on agent that spends money, sends mail and drives the
 * desktop, that is the question incident response starts with.
 *
 * One JSONL line per call: tool, a HASH of the arguments (never the arguments: a
 * shell command can carry a token), the gate verdict and reason, whether the tool
 * failed, how long it ran, and when. Lines are chained: each carries the previous
 * line's hash and its own, so deleting or editing one in the middle breaks the
 * chain and `verifyCallAudit` can say where.
 *
 * Appends are best-effort: an audit write failure must never break the turn, but
 * it is logged loudly because it is a real loss of evidence.
 */

export type CallVerdict = 'allow' | 'deny';

export interface CallAuditEntry {
  /** Provider/tool-call id, so a start and its end can be correlated. */
  callId: string;
  tool: string;
  /** sha256 of the stable JSON of the arguments. Never the arguments themselves. */
  argsHash: string;
  verdict: CallVerdict;
  /** Why the gate allowed or denied it (the gate's own reason). */
  reason?: string;
  /** True when the tool itself failed. */
  isError?: boolean;
  /** Wall-clock duration in ms, when the call actually ran. */
  ms?: number;
}

export interface CallAuditLine extends CallAuditEntry {
  v: 1;
  ts: string;
  /** Hash of the previous line (empty for the first one). */
  prev: string;
  /** sha256(prev + canonical payload of this line without `h`). */
  h: string;
}

export function auditLedgerPath(): string {
  return join(paths.state, 'audit', 'calls.jsonl');
}

/** Stable JSON: object keys sorted, so the same args always hash the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
    .join(',')}}`;
}

/** Hash of the arguments only: what is needed to compare two calls, nothing to leak. */
export function hashArgs(args: unknown): string {
  let body: string;
  try {
    body = canonicalJson(args ?? {});
  } catch {
    body = '[unserializable]';
  }
  return createHash('sha256').update(body).digest('hex').slice(0, 32);
}

/**
 * The entry without its `undefined` fields. JSON.stringify drops them from the line on
 * disk, but `canonicalJson` used to hash them as `null`: a caller passing
 * `ms: undefined` (the agent does when a call finishes without a recorded start) wrote
 * a line whose stored hash could never be reproduced, and the whole ledger then read
 * as "corrupt" from that line on. Hash exactly what is written.
 */
function definedOnly(entry: CallAuditEntry): CallAuditEntry {
  return Object.fromEntries(
    Object.entries(entry).filter(([, value]) => value !== undefined),
  ) as unknown as CallAuditEntry;
}

/** Optional fields a line written before the fix may have hashed as `null`. */
const LEGACY_NULLABLE = ['reason', 'isError', 'ms'] as const;

/**
 * Lines appended before the fix hashed an absent optional field as `null`. Accept a
 * line whose hash matches with some of its ABSENT optional fields put back as null:
 * that is exactly what the old writer hashed, so an untouched old ledger verifies,
 * while an edited field (a present value changed, a present field removed) still
 * fails, because no combination of nulls reproduces the original value.
 */
function matchesLegacyHash(rest: Omit<CallAuditLine, 'h'>, h: string): boolean {
  const absent = LEGACY_NULLABLE.filter((key) => !(key in rest));
  for (let mask = 1; mask < 1 << absent.length; mask++) {
    const candidate: Record<string, unknown> = { ...rest };
    absent.forEach((key, i) => {
      if (mask & (1 << i)) candidate[key] = null;
    });
    if (lineHash(candidate as Omit<CallAuditLine, 'h'>) === h) return true;
  }
  return false;
}

function lineHash(entry: Omit<CallAuditLine, 'h'>): string {
  return createHash('sha256')
    .update(`${entry.prev}\n${canonicalJson(entry)}`)
    .digest('hex');
}

/** How much of the ledger tail is read at a time to find the last line. */
const TAIL_CHUNK = 64 * 1024;

/**
 * Por qué esta línea parseada no encaja después de `expectedPrev`, o null cuando
 * la línea encadena bien ahí. La comparte el verificador completo y el lector
 * incremental (`query.ts`) para que ambos rechacen la misma manipulación con el
 * mismo motivo.
 */
export function auditLineProblem(line: CallAuditLine, expectedPrev: string): string | null {
  if (line.prev !== expectedPrev) return 'prev no coincide (línea borrada o reordenada)';
  const { h, ...rest } = line;
  if (typeof h !== 'string') return 'hash no coincide (línea editada)';
  if (h !== lineHash(rest) && !matchesLegacyHash(rest, h)) {
    return 'hash no coincide (línea editada)';
  }
  return null;
}

export interface LedgerTail {
  /** Las últimas `maxLines` líneas (sin el salto final), de más antigua a más reciente. */
  lines: string[];
  /** True cuando la ventana empieza en la primera línea del fichero. */
  startsAtBeginning: boolean;
  /** Hash de la línea inmediatamente anterior a la ventana ('' cuando empieza en la 1). */
  anchorHash: string;
}

/**
 * Cuántas líneas completas hay en el buffer de cola. Un segmento es una línea
 * completa cuando termina en '\n'; el primer segmento del buffer puede estar
 * cortado a mitad de línea (salvo que ya estemos al inicio del fichero), así
 * que nunca cuenta.
 */
function completeTailLines(tail: Buffer, start: number): number {
  const segments = tail.toString('utf8').split('\n');
  if (segments.length > 0 && segments[segments.length - 1] === '') segments.pop();
  return start === 0 ? segments.length : Math.max(0, segments.length - 1);
}

/**
 * Recorta el buffer de cola a la ventana pedida y extrae el hash de ancla (la
 * línea inmediatamente anterior a la ventana, o '' cuando empieza en la 1).
 */
function splitTail(tail: Buffer, start: number, maxLines: number): LedgerTail {
  let segments = tail.toString('utf8').split('\n');
  if (segments.length > 0 && segments[segments.length - 1] === '') segments.pop();
  const startsAtBeginning = start === 0;
  if (!startsAtBeginning) segments = segments.slice(1);
  const window = segments.slice(-maxLines);
  const anchor = segments.length > maxLines ? segments[segments.length - maxLines - 1] : undefined;
  let anchorHash = '';
  if (anchor !== undefined) {
    try {
      const parsed = JSON.parse(anchor) as { h?: unknown };
      if (typeof parsed.h === 'string') anchorHash = parsed.h;
    } catch {
      // Ancla corrupta: el verificador la denuncia; aquí no se inventa nada.
    }
  }
  return { lines: window, startsAtBeginning, anchorHash };
}

/**
 * Las últimas `maxLines` líneas del ledger, leídas hacia atrás en chunks de
 * 64 KB: el coste depende de la ventana, no del tamaño del fichero. Se lee una
 * línea más de las pedidas para anclar la ventana al resto de la cadena (su
 * hash es lo que la primera línea de la ventana debe llevar en `prev`).
 *
 * Una línea rota al final (escritura a medias) se devuelve tal cual: quien la
 * parsea decide; `lastHash` la ignora y el verificador la denuncia.
 */
export function readTailLines(file: string, maxLines: number): LedgerTail {
  const empty: LedgerTail = { lines: [], startsAtBeginning: true, anchorHash: '' };
  if (!existsSync(file)) return empty;
  if (!(maxLines > 0)) return { ...empty, startsAtBeginning: false };
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    let start = fstatSync(fd).size;
    let tail = Buffer.alloc(0);
    while (start > 0 && completeTailLines(tail, start) < maxLines + 1) {
      const len = Math.min(TAIL_CHUNK, start);
      start -= len;
      const chunk = Buffer.alloc(len);
      readSync(fd, chunk, 0, len, start);
      tail = Buffer.concat([chunk, tail]);
    }
    return splitTail(tail, start, maxLines);
  } catch {
    return { ...empty, startsAtBeginning: false };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Lo mismo que `readTailLines`, sin bloquear el event loop: la usa el endpoint
 * `/api/actividad` (#2473). Con un ledger de muchos MB, la lectura de la cola
 * ya no congela el daemon (Telegram incluido) mientras dura.
 */
export async function readTailLinesAsync(file: string, maxLines: number): Promise<LedgerTail> {
  const empty: LedgerTail = { lines: [], startsAtBeginning: true, anchorHash: '' };
  if (!(maxLines > 0)) return { ...empty, startsAtBeginning: false };
  let handle: FileHandle | undefined;
  try {
    handle = await open(file, 'r');
    let start = (await handle.stat()).size;
    let tail = Buffer.alloc(0);
    while (start > 0 && completeTailLines(tail, start) < maxLines + 1) {
      const len = Math.min(TAIL_CHUNK, start);
      start -= len;
      const chunk = Buffer.alloc(len);
      await handle.read(chunk, 0, len, start);
      tail = Buffer.concat([chunk, tail]);
    }
    return splitTail(tail, start, maxLines);
  } catch (err) {
    // Un fichero inexistente es una cola vacía, igual que en la versión síncrona.
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return empty;
    return { ...empty, startsAtBeginning: false };
  } finally {
    await handle?.close();
  }
}

/**
 * Hash of the last line. Reads only the end of the file (the ledger grows with
 * every tool call; reading all of it on each call got slower every day).
 */
function lastHash(file: string): string {
  const tail = readTailLines(file, 1);
  const last = tail.lines[tail.lines.length - 1];
  if (!last) return '';
  try {
    const parsed = JSON.parse(last) as { h?: unknown };
    return typeof parsed.h === 'string' ? parsed.h : '';
  } catch {
    // A corrupt tail must not stop new appends; the verifier will report it.
    return '';
  }
}

/** ~10 MB: un ledger que pasa de aquí se rota en vez de crecer sin techo. */
export const CALL_AUDIT_MAX_BYTES = 10 * 1024 * 1024;

export interface CallAuditRotation {
  /** A dónde fue la generación anterior. */
  rotated: string;
  /** Mes (AAAA-MM) al que pertenece el contenido rotado, según el mtime del fichero. */
  month: string;
}

function monthOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Rota el ledger cuando es demasiado grande o es de un mes anterior, antes del
 * siguiente append. La generación rotada conserva su nombre
 * (`calls-AAAA-MM.jsonl`, con sufijo `-2`, `-3` cuando ese mes ya rotó una vez)
 * y su propia cadena de hashes, así que sigue verificándose sola con
 * `verifyCallAudit`; el fichero vivo empieza una cadena nueva. No hay que leer
 * las generaciones rotadas para la vista de actividad: el panel y `pa
 * auditoria` leen solo la generación viva, y eso es lo que pone el techo.
 *
 * No lanza nunca: si la rotación falla se registra y el append continúa en el
 * fichero actual, igual que cualquier otro fallo de escritura de auditoría.
 */
export function rotateCallAuditIfNeeded(
  file: string = auditLedgerPath(),
  opts: { maxBytes?: number; now?: Date } = {},
): CallAuditRotation | null {
  const maxBytes = opts.maxBytes ?? CALL_AUDIT_MAX_BYTES;
  const now = opts.now ?? new Date();
  let st: Stats;
  try {
    st = statSync(file);
  } catch {
    return null; // Todavía no hay ledger: nada que rotar.
  }
  const month = monthOf(new Date(st.mtimeMs));
  if (st.size < maxBytes && month === monthOf(now)) return null;
  let target = join(dirname(file), `calls-${month}.jsonl`);
  if (existsSync(target)) {
    let n = 2;
    while (existsSync(join(dirname(file), `calls-${month}-${n}.jsonl`))) n += 1;
    target = join(dirname(file), `calls-${month}-${n}.jsonl`);
  }
  try {
    renameSync(file, target);
  } catch (err) {
    log.warn('call audit rotation failed', {
      file,
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
  log.info('call audit rotated', { file, rotated: target, bytes: st.size });
  return { rotated: target, month };
}

/**
 * Append one record. Never throws: the caller is a tool hook, and losing a turn
 * because the ledger disk is full would be worse than losing the line.
 */
export function appendCallAudit(entry: CallAuditEntry, file = auditLedgerPath()): void {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    rotateCallAuditIfNeeded(file);
    const base: Omit<CallAuditLine, 'h'> = {
      v: 1,
      ts: new Date().toISOString(),
      prev: lastHash(file),
      ...definedOnly(entry),
    };
    appendFileSync(file, `${JSON.stringify({ ...base, h: lineHash(base) })}\n`, { mode: 0o600 });
  } catch (err) {
    log.warn('call audit append failed', { err: err instanceof Error ? err.message : String(err) });
  }
}

export interface AuditVerifyResult {
  ok: boolean;
  entries: number;
  /** 1-based line where the chain broke, when it did. */
  brokenAt?: number;
  reason?: string;
}

/**
 * Re-walk the chain and report the first line that does not match. Detects
 * edited, reordered or deleted lines (a deletion breaks the `prev` link).
 */
export function verifyCallAudit(file = auditLedgerPath()): AuditVerifyResult {
  if (!existsSync(file)) return { ok: true, entries: 0 };
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim());
  let prev = '';
  for (let i = 0; i < lines.length; i++) {
    let line: CallAuditLine;
    try {
      line = JSON.parse(lines[i] as string) as CallAuditLine;
    } catch {
      return { ok: false, entries: i, brokenAt: i + 1, reason: 'JSON inválido' };
    }
    const problem = auditLineProblem(line, prev);
    if (problem) {
      return { ok: false, entries: i, brokenAt: i + 1, reason: problem };
    }
    prev = line.h;
  }
  return { ok: true, entries: lines.length };
}
