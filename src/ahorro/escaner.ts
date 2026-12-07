/**
 * Ahorro, pieza 3: escáner de correo de SOLO LECTURA.
 *
 * Recibe un lector inyectable (`MailSource`, una sola operación: leer mensajes desde una
 * fecha), pasa cada correo por `detectSignal`, guarda las señales en el registro y devuelve
 * las suscripciones que han aparecido desde la pasada anterior. No envía, mueve, borra ni
 * marca nada en el correo, y no cancela ni propone nada: proponer es de otra pieza.
 *
 * - La primera pasada solo siembra el historial (marca de siembra): lo anterior no se avisa.
 * - Si el lector falla, la marca de la última pasada no se mueve y no se siembra: nada se pierde.
 *   El error que se devuelve es fijo: el del lector puede llevar datos de la cuenta.
 * - Se vuelve a leer desde un día antes de la última pasada; el registro es idempotente por
 *   `msgId`, así que el solape no duplica.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { MailMessage } from '../mail/types.js';
import { detectSignal, type Signal } from './detector.js';
import {
  baselineAt,
  initAhorroStore,
  listSubscriptions,
  markBaseline,
  saveSignals,
  type TrackedSubscription,
} from './registro.js';

export interface MailSource {
  /** Mensajes con fecha >= `since` (todos si es null). Solo lectura. */
  fetchSince(since: number | null): Promise<MailMessage[]>;
}

export interface ScanResult {
  ok: boolean;
  seeded: boolean;
  scanned: number;
  newSignals: number;
  /** Hay más correos sin procesar: hay que repetir la pasada hasta que sea `false`. */
  hasMore: boolean;
  /** Suscripciones que no existían antes de esta pasada (vacío al sembrar). */
  nuevas: TrackedSubscription[];
  error?: string;
}

export const MAX_SCAN_MESSAGES = 2000;
const OVERLAP_MS = 86_400_000;
const LAST_SCAN_KEY = 'ahorro_last_scan_at';
/** `1` si la marca es el último correo procesado de una pasada cortada por el tope (sin margen). */
const PARTIAL_KEY = 'ahorro_last_scan_partial';
/** Ids ya procesados con `at` igual a la marca (JSON): evita quedarse atascado en un empate. */
const SKIP_KEY = 'ahorro_scan_done_at_mark';

export function lastScanAt(db: DatabaseSync): number | null {
  const row = db.prepare('SELECT value FROM ahorro_settings WHERE key = ?').get(LAST_SCAN_KEY) as
    | { value: string }
    | undefined;
  const n = Number(row?.value);
  return row && Number.isFinite(n) ? n : null;
}

function setting(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM ahorro_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

function setLastScan(db: DatabaseSync, mark: number, partial: boolean, doneAtMark: string[]): void {
  const put = db.prepare('INSERT OR REPLACE INTO ahorro_settings (key, value) VALUES (?, ?)');
  put.run(LAST_SCAN_KEY, String(mark));
  put.run(PARTIAL_KEY, partial ? '1' : '0');
  put.run(SKIP_KEY, JSON.stringify(partial ? doneAtMark : []));
}

function doneAtMark(db: DatabaseSync): Set<string> {
  try {
    const parsed: unknown = JSON.parse(setting(db, SKIP_KEY) ?? '[]');
    return new Set(
      Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [],
    );
  } catch {
    return new Set();
  }
}

export async function scanMail(
  db: DatabaseSync,
  source: MailSource,
  now = Date.now(),
): Promise<ScanResult> {
  initAhorroStore(db);
  const seeding = baselineAt(db) === null;
  const last = lastScanAt(db);
  // Tras una pasada cortada por el tope se sigue justo desde el último correo procesado
  // (sin margen: con margen podría no avanzar nunca); tras una completa, con un día de solape.
  const since = last === null ? null : setting(db, PARTIAL_KEY) === '1' ? last : last - OVERLAP_MS;
  let fetched: MailMessage[];
  try {
    fetched = await source.fetchSince(since);
  } catch {
    return {
      ok: false,
      seeded: false,
      scanned: 0,
      newSignals: 0,
      hasMore: false,
      nuevas: [],
      error: 'no se pudo leer el correo',
    };
  }
  // Del más antiguo al más nuevo: lo que queda fuera del tope es lo más reciente, y la marca
  // puede avanzar solo hasta lo realmente procesado.
  // Tras una pasada cortada, los ya procesados con `at` == marca vuelven a llegar (since es
  // inclusivo): se descartan, o más de 2000 correos con la misma marca no avanzarían nunca.
  const partialBefore = setting(db, PARTIAL_KEY) === '1';
  const skip = partialBefore ? doneAtMark(db) : new Set<string>();
  const ordered = fetched
    .filter((m) => !(partialBefore && m.at === last && skip.has(m.id)))
    .sort((a, b) => a.at - b.at);
  const messages = ordered.slice(0, MAX_SCAN_MESSAGES);
  const hasMore = ordered.length > MAX_SCAN_MESSAGES;
  const before = new Set(listSubscriptions(db).map((s) => s.merchant));
  const signals = messages.map(detectSignal).filter((s): s is Signal => s !== null);
  const newSignals = saveSignals(db, signals, now);
  const mark = hasMore ? (messages[messages.length - 1] as MailMessage).at : now;
  const done = new Set(partialBefore && mark === last ? skip : []);
  if (hasMore) for (const m of messages) if (m.at === mark) done.add(m.id);
  setLastScan(db, mark, hasMore, [...done]);
  // La siembra termina cuando una pasada llega al final; hasta entonces nada se propone.
  const seeded = seeding && !hasMore;
  if (seeded) markBaseline(db, now);
  const nuevas = seeding ? [] : listSubscriptions(db).filter((s) => !before.has(s.merchant));
  return { ok: true, seeded, scanned: messages.length, newSignals, hasMore, nuevas };
}
