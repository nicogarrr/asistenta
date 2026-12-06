import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDaemonGate } from '../src/daemon/gate.js';

vi.mock('../src/log.js', () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  logHost: vi.fn(),
  redact: (fields: Record<string, unknown>): Record<string, unknown> => fields,
}));

// approvals.db cogida por otro proceso (`pa permisos`, un antivirus, el panel) más de
// los 5 s de espera de SQLite: ni el hilo nuevo ni la aprobación que el usuario acaba de
// dar pueden perderse por eso.
describe('approvals.db bloqueada', () => {
  let dir: string;
  let db: string;
  let lock: DatabaseSync | null = null;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pa-db-lock-'));
    db = join(dir, 'approvals.db');
  });
  afterEach(() => {
    lock?.close();
    lock = null;
    rmSync(dir, { recursive: true, force: true });
  });
  const hold = (): void => {
    lock = new DatabaseSync(db);
    lock.exec('BEGIN EXCLUSIVE');
  };
  const shell = { tool: 'shell', args: { command: 'Get-Date' }, actor: 'local' } as never;

  it('crear la gate de un hilo nuevo no revienta, y sin permisos guardados pregunta', async () => {
    createDaemonGate({
      threadKey: 'telegram:dm:1#main',
      dbPath: db,
      ask: async () => ({ approved: false, scope: 'once' }) as never,
    });
    hold();
    let asked = 0;
    const gate = createDaemonGate({
      threadKey: 'telegram:dm:1#otro',
      dbPath: db,
      ask: async () => {
        asked++;
        return { approved: false, scope: 'once' } as never;
      },
    });
    const d = await gate.check('telegram:dm:1#otro', shell);
    expect(asked).toBe(1);
    expect(d.verdict).toBe('deny');
  }, 40_000);

  it('un «Siempre» que no se puede guardar no tumba la acción aprobada', async () => {
    const gate = createDaemonGate({
      threadKey: 'telegram:dm:1#main',
      dbPath: db,
      ask: async () => ({ approved: true, scope: 'always' }) as never,
    });
    hold();
    const d = await gate.check('telegram:dm:1#main', shell);
    expect(d.verdict).toBe('allow');
  }, 40_000);
});
