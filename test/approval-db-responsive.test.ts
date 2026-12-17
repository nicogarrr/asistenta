import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDaemonGate } from '../src/daemon/gate.js';
import { approvalScopeKey, runPermisosCommand } from '../src/permissions.js';

// Solo decisiones del gate: no se lanza un navegador ni se ejecutan herramientas.
const main = 'telegram:dm:1#main';
const other = 'telegram:dm:1#otro';
const probe = { tool: 'browser', args: { action: 'wait', ms: 1 }, actor: 'asistenta' };
const key = approvalScopeKey(probe);

describe('«Siempre» sin detener el daemon', () => {
  let dir: string;
  let dbPath: string;
  let writer: DatabaseSync;
  const notice = vi.fn();
  const waiting = vi.fn();
  const open = (threadKey: string) =>
    createDaemonGate({
      threadKey,
      dbPath,
      onScopeNotSaved: notice,
      onAwaiting: waiting,
      ask: async () => ({ approved: threadKey === main, scope: 'always' }),
    });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pa-always-'));
    dbPath = join(dir, 'approvals.db');
    writer = new DatabaseSync(dbPath);
    notice.mockClear();
    waiting.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    writer.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('un timer del mismo hilo puede soltar el candado antes de que termine la aprobación', async () => {
    const gate = open(main);
    writer.exec('BEGIN IMMEDIATE');
    let done = false;
    const pending = gate.check(main, probe).then((decision) => {
      done = true;
      return decision;
    });
    // Sin depender de la velocidad de CI: lo importante es el orden. Con la espera
    // síncrona este temporizador solo corre tras perder el permiso (~16 s).
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(done).toBe(false);
    expect(writer.prepare('SELECT count(*) AS n FROM approval_scopes').get()?.n).toBe(0);
    expect(waiting.mock.calls).toEqual([[true]]);
    expect(gate.scopeFor(main, key)).toBe('unset');
    expect((await open(other).check(other, probe)).verdict).toBe('deny');
    writer.exec('ROLLBACK');
    expect((await pending).verdict).toBe('allow');
    expect(waiting).toHaveBeenLastCalledWith(false);
    expect(notice).not.toHaveBeenCalled();
    const restarted = open(other);
    expect((await restarted.check(other, probe)).reason).toBe('always-allow scope');
    expect(restarted.scopeFor(other, 'browser')).toBe('unset');
    expect(open('telegram:dm:2#main').scopeFor('telegram:dm:2#main', key)).toBe('unset');
  });

  it('sin WAL disponible al abrir, no usa el caché para conceder un «Siempre»', async () => {
    const gate = open(other);
    gate.setScope(other, key, 'always');
    writer.exec('PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE');
    expect((await gate.check(other, probe)).verdict).toBe('deny');
    expect((await open(other).check(other, probe)).verdict).toBe('deny');
    writer.exec('ROLLBACK');
    expect(gate.scopeFor(other, key)).toBe('always');
  });

  it('si se agota el presupuesto solo sigue la acción aprobada y no hay escritura tardía', async () => {
    vi.useFakeTimers();
    const gate = open(main);
    writer.exec('BEGIN IMMEDIATE');
    const pending = gate.check(main, probe);
    await vi.advanceTimersByTimeAsync(16_001);
    expect(notice).toHaveBeenCalledOnce();
    expect((await pending).verdict).toBe('allow');
    expect(gate.scopeFor(main, key)).toBe('unset');
    writer.exec('ROLLBACK');
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await open(other).check(other, probe)).verdict).toBe('deny');
    expect(notice).toHaveBeenCalledOnce();
  });

  it.each(['revocar browser este chat', 'revocar todo', 'fin de turno', 'estrechar'])(
    '%s durante la espera cancela el guardado, aunque aún no figure en /permisos',
    async (operation) => {
      vi.useFakeTimers();
      const gate = open(main);
      writer.exec('BEGIN IMMEDIATE');
      const pending = gate.check(main, probe);
      await vi.advanceTimersByTimeAsync(25);
      writer.exec('ROLLBACK');
      if (operation === 'fin de turno') gate.clearSession(main);
      else if (operation === 'estrechar') open(other).setScope(other, key, 'once');
      else runPermisosCommand([gate], dbPath, operation, 'telegram:dm:1');
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await pending).toMatchObject({ verdict: 'deny', reason: 'approval superseded' });
      expect(notice).not.toHaveBeenCalled();
      expect(gate.scopeFor(main, key)).toBe('unset');
      expect((await open(other).check(other, probe)).verdict).toBe('deny');
      // Cancelar no equivale a que el usuario pulsara «Denegar» en el turno siguiente.
      expect((await gate.check(main, probe)).reason).toBe('approved by asistenta');
    },
  );

  it('revocar en otro chat no cancela ni ensancha el guardado pendiente', async () => {
    vi.useFakeTimers();
    const gate = open(main);
    writer.exec('BEGIN IMMEDIATE');
    const pending = gate.check(main, probe);
    await vi.advanceTimersByTimeAsync(25);
    writer.exec('ROLLBACK');
    runPermisosCommand([gate], dbPath, 'revocar todo este chat', 'telegram:dm:2');
    await vi.advanceTimersByTimeAsync(1000);
    expect((await pending).verdict).toBe('allow');
    expect(open(other).scopeFor(other, key)).toBe('always');
    expect(open('telegram:dm:2#main').scopeFor('telegram:dm:2#main', key)).toBe('unset');
  });
});
