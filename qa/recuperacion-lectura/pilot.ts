import type { DatabaseSync } from 'node:sqlite';

// Fixed QA task: count two bundled sample notes and summarize them. No dispatch table,
// tools, user-controlled inputs, external requests, or recovery at daemon startup.
const VERSION = 'synthetic-note-count:v1';

type Phase = 'ready' | 'reading-a' | 'a-saved' | 'reading-b' | 'notes-saved' | 'answering' | 'done';
export type Boundary =
  | 'ready'
  | 'a-claimed'
  | 'a-read'
  | 'a-saved'
  | 'b-read'
  | 'notes-saved'
  | 'answer-generated'
  | 'done';
export type PilotResult =
  | { status: 'done'; answer: string; recovered: boolean }
  | {
      status: 'unverified';
      reason: 'missing' | 'already-exists' | 'in-flight' | 'invalid-state' | 'lost-claim';
    };

type Row = {
  version: unknown;
  phase: unknown;
  count_a: unknown;
  count_b: unknown;
  answer: unknown;
};

const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const answerText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 500;

function valid(row: Row): boolean {
  if (row.version !== VERSION) return false;
  const { phase, count_a: a, count_b: b, answer } = row;
  switch (phase) {
    case 'ready':
    case 'reading-a':
      return a === null && b === null && answer === null;
    case 'a-saved':
    case 'reading-b':
      return count(a) && b === null && answer === null;
    case 'notes-saved':
    case 'answering':
      return count(a) && count(b) && answer === null;
    case 'done':
      return count(a) && count(b) && answerText(answer);
    default:
      return false;
  }
}

export async function runPilot(
  db: DatabaseSync,
  mode: 'start' | 'resume',
  local: {
    readNote: (note: 'a' | 'b') => number;
    scriptedAnswer: (a: number, b: number) => Promise<string>;
    boundary: (point: Boundary) => Promise<void>;
  },
): Promise<PilotResult> {
  db.exec(`CREATE TABLE IF NOT EXISTS recovery_pilot (
    id INTEGER PRIMARY KEY CHECK (id = 1), version TEXT NOT NULL, phase TEXT NOT NULL,
    count_a INTEGER, count_b INTEGER, answer TEXT
  ) STRICT`);
  if (mode === 'start') {
    const inserted = db
      .prepare("INSERT OR IGNORE INTO recovery_pilot (id, version, phase) VALUES (1, ?, 'ready')")
      .run(VERSION);
    if (inserted.changes !== 1) return { status: 'unverified', reason: 'already-exists' };
    await local.boundary('ready');
  }
  const read = db.prepare(
    'SELECT version, phase, count_a, count_b, answer FROM recovery_pilot WHERE id = 1',
  );
  const claim = db.prepare(
    'UPDATE recovery_pilot SET phase = ? WHERE id = 1 AND version = ? AND phase = ?',
  );
  const move = (from: Phase, to: Phase) => claim.run(to, VERSION, from).changes === 1;
  const lost: PilotResult = { status: 'unverified', reason: 'lost-claim' };
  const first = read.get() as Row | undefined;
  if (!first) return { status: 'unverified', reason: 'missing' };
  if (!valid(first)) return { status: 'unverified', reason: 'invalid-state' };
  if (first.phase === 'done' && answerText(first.answer)) {
    return { status: 'done', answer: first.answer, recovered: true };
  }
  if (first.phase === 'reading-a' || first.phase === 'reading-b' || first.phase === 'answering') {
    return { status: 'unverified', reason: 'in-flight' };
  }

  let a = first.count_a;
  let b = first.count_b;
  if (first.phase === 'ready') {
    if (!move('ready', 'reading-a')) return lost;
    await local.boundary('a-claimed');
    a = local.readNote('a');
    if (!count(a)) return { status: 'unverified', reason: 'invalid-state' };
    await local.boundary('a-read');
    const stored = db
      .prepare(
        "UPDATE recovery_pilot SET phase = 'a-saved', count_a = ? WHERE id = 1 AND version = ? AND phase = 'reading-a'",
      )
      .run(a, VERSION);
    if (stored.changes !== 1) return lost;
    await local.boundary('a-saved');
  }
  if (first.phase === 'ready' || first.phase === 'a-saved') {
    if (!move('a-saved', 'reading-b')) return lost;
    b = local.readNote('b');
    if (!count(b)) return { status: 'unverified', reason: 'invalid-state' };
    await local.boundary('b-read');
    const stored = db
      .prepare(
        "UPDATE recovery_pilot SET phase = 'notes-saved', count_b = ? WHERE id = 1 AND version = ? AND phase = 'reading-b'",
      )
      .run(b, VERSION);
    if (stored.changes !== 1) return lost;
    await local.boundary('notes-saved');
  }
  if (!count(a) || !count(b)) return { status: 'unverified', reason: 'invalid-state' };
  if (!move('notes-saved', 'answering')) return lost;
  const answer = await local.scriptedAnswer(a, b);
  if (!answerText(answer)) return { status: 'unverified', reason: 'invalid-state' };
  await local.boundary('answer-generated');
  const stored = db
    .prepare(
      "UPDATE recovery_pilot SET phase = 'done', answer = ? WHERE id = 1 AND version = ? AND phase = 'answering'",
    )
    .run(answer, VERSION);
  if (stored.changes !== 1) return lost;
  await local.boundary('done');
  return { status: 'done', answer, recovered: false };
}
