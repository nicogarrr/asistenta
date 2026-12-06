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

// Si el «Siempre» no se puede guardar, la acción sigue adelante pero el usuario tiene
// que enterarse: si no, volverá a preguntar sin explicación.
describe('«Siempre» que no se pudo guardar', () => {
  let dir: string;
  let db: string;
  let lock: DatabaseSync | null = null;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pa-siempre-aviso-'));
    db = join(dir, 'approvals.db');
  });
  afterEach(() => {
    lock?.close();
    lock = null;
    rmSync(dir, { recursive: true, force: true });
  });
  const shell = { tool: 'shell', args: { command: 'Get-Date' }, actor: 'local' } as never;
  const make = (scope: 'always' | 'once', onScopeNotSaved: () => void) =>
    createDaemonGate({
      threadKey: 'telegram:dm:1#main',
      dbPath: db,
      onScopeNotSaved,
      ask: async () => ({ approved: true, scope }) as never,
    });
  const hold = (): void => {
    lock = new DatabaseSync(db);
    lock.exec('BEGIN EXCLUSIVE');
  };

  it('avisa una vez y la acción aprobada se ejecuta', async () => {
    const notice = vi.fn();
    const gate = make('always', notice);
    hold();
    const d = await gate.check('telegram:dm:1#main', shell);
    expect(d.verdict).toBe('allow');
    expect(notice).toHaveBeenCalledTimes(1);
  }, 40_000);

  it('no avisa si se guarda bien ni con «Una vez»', async () => {
    const notice = vi.fn();
    expect((await make('always', notice).check('telegram:dm:1#main', shell)).verdict).toBe('allow');
    expect((await make('once', notice).check('telegram:dm:1#x', shell)).verdict).toBe('allow');
    expect(notice).not.toHaveBeenCalled();
  });
});
