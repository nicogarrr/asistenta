import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDaemonGate } from '../src/daemon/gate.js';
import { approvalChatOf, Gate } from '../src/permissions.js';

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

  it('si el candado se levanta, el reintento con backoff SÍ guarda el «Siempre»', async () => {
    // Windows: el antivirus o OneDrive retienen approvals.db unos segundos. Antes
    // un solo intento (5 s de busy_timeout) perdía el permiso; ahora el reintento
    // lo caza cuando el fichero se libera. Aquí el candado lo tiene otro proceso;
    // approval-db-responsive cubre además un timer del propio daemon.
    const aviso = vi.fn();
    const gate = createDaemonGate({
      threadKey: 'telegram:dm:1#main',
      dbPath: db,
      onScopeNotSaved: aviso,
      ask: async () => ({ approved: true, scope: 'always' }) as never,
    });
    // Crea la base y el candado exclusivo en un hijo que lo suelta a los ~6,5 s
    // (justo después de que agote la espera el primer intento, de 5 s).
    const holder = spawn(
      process.execPath,
      [
        '-e',
        `const { DatabaseSync } = require('node:sqlite');
         const db = new DatabaseSync(process.argv[1]);
         db.exec('BEGIN EXCLUSIVE');
         process.stdout.write('locked');
         setTimeout(() => process.exit(0), 6500);`,
        db,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    // El hijo ya habrá salido cuando el siguiente intento asíncrono consiga el lock.
    const exited = once(holder, 'exit');
    const acquired = await Promise.race([
      once(holder.stdout, 'data').then(() => true),
      exited.then(() => false),
    ]);
    expect(acquired).toBe(true);
    let d: { verdict: string } | undefined;
    try {
      d = await gate.check('telegram:dm:1#main', shell);
    } finally {
      await exited;
    }
    expect(d?.verdict).toBe('allow');
    expect(aviso).not.toHaveBeenCalled();
    // Y está en disco, no solo en la memoria de esta gate: una gate NUEVA (otro
    // hilo del mismo chat) lo ve sin volver a preguntar.
    let asked = 0;
    const gate2 = createDaemonGate({
      threadKey: 'telegram:dm:1#otro-hilo',
      dbPath: db,
      ask: async () => {
        asked++;
        return { approved: false, scope: 'once' } as never;
      },
    });
    const d2 = await gate2.check('telegram:dm:1#otro-hilo', shell);
    expect(d2.verdict).toBe('allow');
    expect(asked).toBe(0);
  }, 40_000);

  it('un INSERT roto tras el DELETE no pierde el «Siempre» viejo (ROLLBACK)', async () => {
    // El borrado del alcance anterior y el alta del nuevo van en UNA transacción
    // (BEGIN IMMEDIATE): si el INSERT falla a mitad (disco lleno, índice roto), el
    // ROLLBACK tiene que devolver la fila vieja. Con las dos escrituras sueltas de
    // antes, la base se quedaba sin el permiso viejo y sin el nuevo. El trigger
    // aborta TODO insert y así inyecta el fallo exactamente entre ambas.
    const chat = approvalChatOf('telegram:dm:1#main');
    const gate = new Gate({ dbPath: db, approvalChat: chat });
    gate.setScope('telegram:dm:1#main', 'shell-seguro', 'always');
    await new Promise((resolve) => setTimeout(resolve, 10));
    const before = new DatabaseSync(db);
    const oldRow = before
      .prepare('SELECT created_at AS c FROM approval_scopes WHERE grant_key = ?')
      .get('shell-seguro');
    expect(oldRow?.c).toBeTypeOf('number');
    before.exec(`CREATE TRIGGER insert_roto BEFORE INSERT ON approval_scopes
                 BEGIN SELECT RAISE(ABORT, 'insert roto'); END`);
    before.close();
    // Mismo chat y misma clave: la reescritura borra la fila vieja y luego inserta.
    expect(() => gate.setScope('telegram:dm:1#main', 'shell-seguro', 'always')).toThrow();
    const after = new DatabaseSync(db);
    const rows = after.prepare('SELECT grant_key AS g, created_at AS c FROM approval_scopes').all();
    after.exec('DROP TRIGGER insert_roto');
    after.close();
    // La fila VIEJA sigue, con su fecha de alta: no es una reinsertada ni se perdió.
    expect(rows).toHaveLength(1);
    expect(rows[0]?.g).toBe('shell-seguro');
    expect(rows[0]?.c).toBe(oldRow?.c);
  });
});
