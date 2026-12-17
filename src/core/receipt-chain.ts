/**
 * Recibos encadenados por hash (cadena de custodia de una tarea).
 *
 * Cada paso relevante de una tarea delegada, de navegador o multiagente deja un
 * recibo: qué pasó, cuándo y a qué tarea pertenece. Cada recibo incluye el hash
 * del anterior, así que alterar, borrar o reordenar un recibo rompe la cadena y
 * `verifyReceipts` lo detecta. Es la prueba que se le enseña a Nicolás de que lo
 * que se cuenta que pasó es lo que quedó registrado, en ese orden.
 *
 * Los recibos NUNCA llevan valores secretos: `data` solo admite escalares con
 * claves inocuas (se rechazan claves tipo password/token/secret/value) y el
 * resumen se recorta y se le quitan las query strings de las URLs, que es donde
 * suelen viajar tokens. Las referencias al vault viajan por nombre de clave
 * (p. ej. `site:ejemplo.es:password` como NOMBRE, nunca su valor).
 */

import { createHash, randomUUID } from 'node:crypto';
import { sliceSafe } from '../text.js';

/** Hash del «recibo cero»: el primero de cada cadena cuelga de aquí. */
export const RECEIPT_GENESIS_HASH = '0'.repeat(64);

/** Claves que jamás pueden aparecer en un recibo: olerían a valor secreto. */
const FORBIDDEN_DATA_KEY = /pass|secret|token|credential|api[-_]?key|private|cookie|session/i;

/** Tope del resumen: un recibo es una línea de custodia, no un volcado. */
const SUMMARY_LIMIT = 500;

export type ReceiptDataValue = string | number | boolean | null;

export interface ReceiptInput {
  /** Tarea a la que pertenece (delegada, de navegador, orquestación…). */
  taskId: string;
  /** Tipo de evento: `step-done`, `paused-approval`, `subtask-done`… */
  kind: string;
  /** Quién lo hizo: `asistenta`, `subagente:explorer`, `humano`… */
  actor?: string;
  /** Una línea legible de qué pasó. Sin secretos: se sanea al guardar. */
  summary: string;
  /** Datos escalares inocuos (ids, conteos, orígenes, nombres de clave vault). */
  data?: Record<string, ReceiptDataValue>;
}

export interface Receipt {
  seq: number;
  id: string;
  taskId: string;
  kind: string;
  actor: string;
  summary: string;
  data: Record<string, ReceiptDataValue>;
  at: number;
  prevHash: string;
  hash: string;
}

export interface ReceiptVerification {
  ok: boolean;
  /** Primer seq que rompe la cadena, si lo hay. */
  brokenAtSeq?: number;
  reason?: string;
}

/** JSON canónico: claves ordenadas, para que el hash no dependa del orden de inserción. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Sanea un resumen antes de que entre en un recibo (y de ahí a logs o al chat):
 * fuera query strings y fragmentos de URL, fuera saltos de línea, recortado.
 */
export function sanitizeReceiptSummary(summary: string): string {
  const cleaned = String(summary)
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > SUMMARY_LIMIT ? `${sliceSafe(cleaned, SUMMARY_LIMIT - 1)}…` : cleaned;
}

function validateData(
  data: Record<string, ReceiptDataValue> | undefined,
): Record<string, ReceiptDataValue> {
  const out: Record<string, ReceiptDataValue> = {};
  for (const [key, value] of Object.entries(data ?? {})) {
    if (FORBIDDEN_DATA_KEY.test(key)) {
      throw new Error(
        `Recibo rechazado: la clave «${key}» parece un valor secreto y los recibos nunca llevan secretos (solo referencias).`,
      );
    }
    if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) {
      throw new Error(
        `Recibo rechazado: «${key}» debe ser un escalar (texto, número, sí/no o nulo).`,
      );
    }
    out[key] = typeof value === 'string' ? sanitizeReceiptSummary(value) : value;
  }
  return out;
}

function receiptHash(receipt: Omit<Receipt, 'hash'>): string {
  return sha256Hex(canonicalJson(receipt));
}

/**
 * Verifica una cadena completa: secuencia sin huecos desde 0, cada `prevHash`
 * igual al `hash` anterior y cada hash recomputable. Detecta edición, borrado
 * y reordenación; una cadena truncada por el final solo se detecta comparando
 * el hash de cabecera guardado aparte (`headHash`).
 */
export function verifyReceipts(receipts: readonly Receipt[]): ReceiptVerification {
  let prevHash = RECEIPT_GENESIS_HASH;
  for (let i = 0; i < receipts.length; i++) {
    const receipt = receipts[i];
    if (!receipt) return { ok: false, brokenAtSeq: i, reason: 'recibo ausente' };
    if (receipt.seq !== i) {
      return { ok: false, brokenAtSeq: receipt.seq, reason: `secuencia rota: esperaba ${i}` };
    }
    if (receipt.prevHash !== prevHash) {
      return {
        ok: false,
        brokenAtSeq: receipt.seq,
        reason: 'prevHash no enlaza con el recibo anterior',
      };
    }
    const { hash, ...unsigned } = receipt;
    if (receiptHash(unsigned) !== hash) {
      return { ok: false, brokenAtSeq: receipt.seq, reason: 'hash no coincide: recibo alterado' };
    }
    prevHash = hash;
  }
  return { ok: true };
}

/** Cadena en memoria; se persiste serializándola (JSONL) donde decida el caller. */
export class ReceiptChain {
  readonly #receipts: Receipt[] = [];
  readonly #now: () => number;
  readonly #newId: () => string;

  constructor(
    existing: readonly Receipt[] = [],
    deps: { now?: () => number; newId?: () => string } = {},
  ) {
    const check = verifyReceipts(existing);
    if (!check.ok) {
      throw new Error(`Cadena de recibos rota en seq ${check.brokenAtSeq}: ${check.reason}`);
    }
    this.#receipts.push(...existing.map((r) => ({ ...r, data: { ...r.data } })));
    this.#now = deps.now ?? Date.now;
    this.#newId = deps.newId ?? randomUUID;
  }

  append(input: ReceiptInput): Receipt {
    if (!input.taskId.trim() || !input.kind.trim()) {
      throw new Error('Recibo rechazado: taskId y kind son obligatorios.');
    }
    const unsigned: Omit<Receipt, 'hash'> = {
      seq: this.#receipts.length,
      id: this.#newId(),
      taskId: input.taskId,
      kind: input.kind,
      actor: input.actor?.trim() || 'asistenta',
      summary: sanitizeReceiptSummary(input.summary),
      data: validateData(input.data),
      at: this.#now(),
      prevHash: this.headHash,
    };
    const receipt: Receipt = { ...unsigned, hash: receiptHash(unsigned) };
    this.#receipts.push(receipt);
    return { ...receipt, data: { ...receipt.data } };
  }

  get receipts(): Receipt[] {
    return this.#receipts.map((r) => ({ ...r, data: { ...r.data } }));
  }

  /** Hash del último recibo (o el génesis si no hay ninguno): ancla anti-truncado. */
  get headHash(): string {
    return this.#receipts[this.#receipts.length - 1]?.hash ?? RECEIPT_GENESIS_HASH;
  }

  verify(): ReceiptVerification {
    return verifyReceipts(this.#receipts);
  }

  /** Una línea JSON por recibo, para diarios append-only en disco. */
  toJSONL(): string {
    return this.#receipts.map((r) => JSON.stringify(r)).join('\n');
  }

  static fromJSONL(
    text: string,
    deps: { now?: () => number; newId?: () => string } = {},
  ): ReceiptChain {
    const receipts = text
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Receipt);
    return new ReceiptChain(receipts, deps);
  }
}
