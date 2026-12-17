/**
 * Ahorro, pieza 2: registro local (SQLite) de las señales de suscripción leídas del
 * correo y del estado que se le da a cada suscripción. Sin red, sin cuentas y sin
 * ninguna acción de cancelar: los estados son solo de seguimiento.
 *
 * Idempotente: una señal se guarda una sola vez por `msgId` (el mismo correo leído dos
 * veces, o desde dos carpetas, no suma). Las suscripciones no se guardan: se recalculan
 * con `groupSubscriptions` desde las señales, y solo el estado que marca Nico persiste.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  groupSubscriptions,
  type Period,
  type Signal,
  type SignalKind,
  type Subscription,
} from './detector.js';

/** Seguimiento, nunca una acción: no existe «cancelada». */
export const SUBSCRIPTION_STATES = ['vista', 'propuesta', 'descartada', 'en_uso'] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

export interface TrackedSubscription extends Subscription {
  state: SubscriptionState;
}

const BASELINE_KEY = 'ahorro_baseline_at';

export function initAhorroStore(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ahorro_signals (
      msg_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      merchant TEXT NOT NULL,
      cents INTEGER,
      period TEXT,
      at INTEGER NOT NULL,
      renews_at INTEGER,
      created_at INTEGER NOT NULL
    )
  `);
  // Columnas añadidas después: una base ya creada se migra sin perder datos.
  const cols = new Set(
    (db.prepare('PRAGMA table_info(ahorro_signals)').all() as Array<{ name: string }>).map(
      (c) => c.name,
    ),
  );
  if (!cols.has('neutral')) db.exec('ALTER TABLE ahorro_signals ADD COLUMN neutral INTEGER');
  if (!cols.has('refund_done'))
    db.exec('ALTER TABLE ahorro_signals ADD COLUMN refund_done INTEGER');
  if (!cols.has('descriptor')) db.exec('ALTER TABLE ahorro_signals ADD COLUMN descriptor TEXT');
  if (!cols.has('strong_descriptor')) {
    db.exec('ALTER TABLE ahorro_signals ADD COLUMN strong_descriptor INTEGER');
  }
  db.exec(
    'CREATE TABLE IF NOT EXISTS ahorro_subs (merchant TEXT PRIMARY KEY, state TEXT NOT NULL, updated_at INTEGER NOT NULL)',
  );
  db.exec('CREATE TABLE IF NOT EXISTS ahorro_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
}

/** Guarda las señales nuevas; devuelve cuántas eran nuevas. */
export function saveSignals(
  db: DatabaseSync,
  signals: readonly Signal[],
  now = Date.now(),
): number {
  initAhorroStore(db);
  const insert = db.prepare(
    `INSERT OR IGNORE INTO ahorro_signals (msg_id, kind, merchant, cents, period, at, renews_at, created_at, neutral, descriptor, strong_descriptor, refund_done)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let added = 0;
  for (const s of signals) {
    const r = insert.run(
      s.msgId,
      s.kind,
      s.merchant,
      s.cents,
      s.period,
      s.at,
      s.renewsAt ?? null,
      now,
      s.neutral ? 1 : null,
      s.descriptor ?? null,
      s.strongDescriptor ? 1 : null,
      s.refundDone === undefined ? null : s.refundDone ? 1 : 0,
    );
    added += Number(r.changes);
  }
  return added;
}

export function loadSignals(db: DatabaseSync): Signal[] {
  initAhorroStore(db);
  const rows = db
    .prepare(
      'SELECT msg_id, kind, merchant, cents, period, at, renews_at, neutral, descriptor, strong_descriptor, refund_done FROM ahorro_signals ORDER BY at',
    )
    .all() as Array<{
    msg_id: string;
    kind: SignalKind;
    merchant: string;
    cents: number | null;
    period: Period | null;
    at: number;
    renews_at: number | null;
    neutral: number | null;
    descriptor: string | null;
    strong_descriptor: number | null;
    refund_done: number | null;
  }>;
  return rows.map((r) => ({
    kind: r.kind,
    merchant: r.merchant,
    cents: r.cents,
    period: r.period,
    at: r.at,
    msgId: r.msg_id,
    ...(r.renews_at !== null ? { renewsAt: r.renews_at } : {}),
    ...(r.neutral ? { neutral: true } : {}),
    ...(r.descriptor !== null ? { descriptor: r.descriptor } : {}),
    ...(r.strong_descriptor ? { strongDescriptor: true } : {}),
    ...(r.refund_done === null ? {} : { refundDone: r.refund_done === 1 }),
  }));
}

function isState(value: string): value is SubscriptionState {
  return (SUBSCRIPTION_STATES as readonly string[]).includes(value);
}

/** Suscripciones recalculadas desde las señales guardadas, con su estado (por defecto «vista»). */
export function listSubscriptions(db: DatabaseSync): TrackedSubscription[] {
  initAhorroStore(db);
  const states = new Map(
    (
      db.prepare('SELECT merchant, state FROM ahorro_subs').all() as Array<{
        merchant: string;
        state: string;
      }>
    )
      .filter((r) => isState(r.state))
      .map((r) => [r.merchant, r.state as SubscriptionState]),
  );
  return groupSubscriptions(loadSignals(db)).map((s) => ({
    ...s,
    state: states.get(s.merchant) ?? 'vista',
  }));
}

/** Marca el estado de seguimiento; un comercio que no es una suscripción conocida se ignora. */
export function setSubscriptionState(
  db: DatabaseSync,
  merchant: string,
  state: SubscriptionState,
  now = Date.now(),
): void {
  if (!isState(state)) throw new Error(`estado de suscripción no válido: ${String(state)}`);
  initAhorroStore(db);
  if (!listSubscriptions(db).some((s) => s.merchant === merchant)) return;
  db.prepare(
    `INSERT INTO ahorro_subs (merchant, state, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(merchant) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
  ).run(merchant, state, now);
}

export function baselineAt(db: DatabaseSync): number | null {
  initAhorroStore(db);
  const row = db.prepare('SELECT value FROM ahorro_settings WHERE key = ?').get(BASELINE_KEY) as
    | { value: string }
    | undefined;
  const n = Number(row?.value);
  return row && Number.isFinite(n) ? n : null;
}

/** La primera vez fija la marca de siembra (lo anterior no se avisa); después no la mueve. */
export function markBaseline(db: DatabaseSync, now = Date.now()): void {
  initAhorroStore(db);
  db.prepare('INSERT OR IGNORE INTO ahorro_settings (key, value) VALUES (?, ?)').run(
    BASELINE_KEY,
    String(now),
  );
}
