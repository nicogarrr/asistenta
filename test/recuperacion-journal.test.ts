import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  openRecoveryJournal,
  RecoveryJournal,
  recuperacionEnabled,
} from '../src/recuperacion/journal.js';
import { planResume, resumeOnBoot, watchdogJournal } from '../src/recuperacion/reanudar.js';
import { Watchdog } from '../src/watchdog.js';

function journalFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'pa-recuperacion-')), 'journal.jsonl');
}

const HOUR = 60 * 60_000;

describe('diario de recuperación', () => {
  it('viene apagado: sin PA_RECUPERACION no se abre diario', () => {
    expect(recuperacionEnabled({})).toBe(false);
    expect(openRecoveryJournal(journalFile(), {})).toBeNull();
    expect(openRecoveryJournal(journalFile(), { PA_RECUPERACION: '1' })).not.toBeNull();
  });

  it('apunta y relee, ignora la línea rasgada y tacha secretos del payload', () => {
    const file = journalFile();
    const journal = new RecoveryJournal(file, { now: () => 1000 });
    journal.record({
      id: 'turno-1',
      kind: 'inicio',
      attempt: 1,
      payload: { chat: 'dueno', apiKey: 'no-debe-salir', token: 'tampoco' },
    });
    journal.record({ id: 'turno-1', kind: 'fin', attempt: 1 });
    appendFileSync(file, '{"v":1,"id":"rasgado","kind":"ini'); // corte a mitad

    const entries = journal.entries();
    expect(entries.map((e) => e.kind)).toEqual(['inicio', 'fin']);
    expect(entries[0]?.payload).toEqual({ chat: 'dueno', apiKey: '[tachado]', token: '[tachado]' });
    expect(readFileSync(file, 'utf8')).not.toContain('no-debe-salir');
  });

  it.each(['rasgado', 'JSON completo sin separador'])(
    'conserva el cierre tras un último registro %s',
    async (tail) => {
      const file = journalFile();
      const before = new RecoveryJournal(file, { now: () => 1000 });
      before.record({ id: 'tarea', kind: 'inicio' });
      appendFileSync(
        file,
        tail === 'rasgado'
          ? '{"v":1,"id":"nota incompleta'
          : JSON.stringify({ v: 1, id: 'nota', kind: 'nota', at: 1001 }),
      );
      const after = new RecoveryJournal(file, { now: () => 1002 });
      after.record({ id: 'tarea', kind: 'fin' });
      after.record({ id: 'siguiente', kind: 'nota' });
      expect(
        after
          .entries()
          .filter((entry) => entry.id === 'tarea')
          .map((entry) => entry.kind),
      ).toEqual(['inicio', 'fin']);
      expect(after.entries().some((entry) => entry.id === 'nota')).toBe(tail !== 'rasgado');
      expect(after.entries().some((entry) => entry.id === 'siguiente')).toBe(true);
      const ran: string[] = [];
      await resumeOnBoot({
        journal: after,
        now: 1002,
        run: async ({ id }) => {
          ran.push(id);
        },
      });
      expect(ran).toEqual([]);
    },
  );

  it('planResume: abierto reciente se reanuda, viejo caduca, fallado 3 veces se agota', () => {
    const now = 100 * HOUR;
    const journal = new RecoveryJournal(journalFile());
    journal.record({
      id: 'abierto',
      kind: 'inicio',
      at: now - HOUR,
      attempt: 1,
      payload: { x: 1 },
    });
    journal.record({ id: 'cerrado', kind: 'inicio', at: now - HOUR, attempt: 1 });
    journal.record({ id: 'cerrado', kind: 'fin', at: now - HOUR + 1, attempt: 1 });
    journal.record({ id: 'viejo', kind: 'inicio', at: now - 25 * HOUR, attempt: 1 });
    journal.record({ id: 'roto', kind: 'inicio', at: now - HOUR, attempt: 1 });
    journal.record({ id: 'roto', kind: 'fallo', at: now - HOUR + 1, attempt: 1 });
    journal.record({ id: 'roto', kind: 'reanudacion', at: now - HOUR + 2, attempt: 2 });
    journal.record({ id: 'roto', kind: 'fallo', at: now - HOUR + 3, attempt: 2 });
    journal.record({ id: 'roto', kind: 'reanudacion', at: now - HOUR + 4, attempt: 3 });
    journal.record({ id: 'roto', kind: 'fallo', at: now - HOUR + 5, attempt: 3 });

    const plan = planResume(journal.entries(), { now });
    expect(plan.resume).toEqual([
      { id: 'abierto', attempt: 2, startedAt: now - HOUR, payload: { x: 1 } },
    ]);
    expect(plan.expired.map((i) => i.id)).toEqual(['viejo']);
    expect(plan.exhausted.map((i) => i.id)).toEqual(['roto']);
  });

  it('resumeOnBoot ejecuta en serie, apunta desenlaces y no repite lo cerrado', async () => {
    const now = 100 * HOUR;
    const journal = new RecoveryJournal(journalFile(), { now: () => now });
    journal.record({ id: 'bien', kind: 'inicio', at: now - HOUR, attempt: 1 });
    journal.record({ id: 'mal', kind: 'inicio', at: now - HOUR, attempt: 1 });
    journal.record({ id: 'viejo', kind: 'inicio', at: now - 48 * HOUR, attempt: 1 });

    const ran: string[] = [];
    const summary = await resumeOnBoot({
      journal,
      now,
      run: async (item) => {
        ran.push(`${item.id}#${item.attempt}`);
        if (item.id === 'mal') throw new Error('sigue roto');
      },
    });
    expect(ran).toEqual(['bien#2', 'mal#2']);
    expect(summary.resumedOk).toEqual(['bien']);
    expect(summary.resumedFailed).toEqual(['mal']);
    expect(summary.expired.map((i) => i.id)).toEqual(['viejo']);

    // Segundo arranque: 'bien' y 'viejo' ya no salen; 'mal' tiene otro intento.
    const plan2 = planResume(journal.entries(), { now });
    expect(plan2.resume.map((i) => [i.id, i.attempt])).toEqual([['mal', 3]]);
    expect(plan2.expired).toEqual([]);
  });

  it('compactar conserva lo abierto y recorta el historial cerrado', () => {
    const file = journalFile();
    const journal = new RecoveryJournal(file, { now: () => 7 });
    for (let i = 0; i < 250; i++) {
      journal.record({ id: `cerrado-${i}`, kind: 'inicio', attempt: 1 });
      journal.record({ id: `cerrado-${i}`, kind: 'fin', attempt: 1 });
    }
    journal.record({ id: 'abierto', kind: 'inicio', attempt: 1 });
    journal.compact(new Set(['abierto']));
    const entries = journal.entries();
    expect(entries.some((e) => e.id === 'abierto')).toBe(true);
    expect(entries.length).toBeLessThanOrEqual(201);
  });
});

describe('diario de recuperación: secretos anidados', () => {
  it('tacha claves sensibles a cualquier profundidad y recorta cadenas largas', () => {
    const file = journalFile();
    const journal = new RecoveryJournal(file, { now: () => 1000 });
    journal.record({
      id: 'tarea-1',
      kind: 'inicio',
      payload: {
        tarea: { id: 'abc', credenciales: { password: 'no-debe-salir' } },
        pasos: [{ vaultToken: 'tampoco' }, { nota: 'x'.repeat(900) }],
      },
    });
    const raw = readFileSync(file, 'utf8');
    expect(raw).not.toContain('no-debe-salir');
    expect(raw).not.toContain('tampoco');
    const payload = journal.entries()[0]?.payload as {
      tarea: { id: string };
      pasos: Array<{ nota?: string }>;
    };
    expect(payload.tarea.id).toBe('abc');
    expect(payload.pasos[1]?.nota?.length).toBeLessThanOrEqual(500);
  });
});

describe('watchdog con diario', () => {
  function heartbeatFile(ageMs: number, now: number): string {
    const file = join(mkdtempSync(join(tmpdir(), 'pa-wd-')), 'heartbeat');
    writeFileSync(file, String(now - ageMs));
    return file;
  }

  it('apunta el reinicio y el informe una sola vez por motivo', async () => {
    const now = 1_760_000_000_000;
    const journal = new RecoveryJournal(journalFile(), { now: () => now });
    let restarts = 0;
    const watchdog = new Watchdog({
      heartbeatFile: heartbeatFile(10 * 60_000, now),
      now: () => now,
      restart: () => {
        restarts++;
      },
      maxRestarts: 1,
      journal: watchdogJournal(journal),
    });

    await watchdog.check(); // reinicia (presupuesto 1)
    await watchdog.check(); // presupuesto gastado: informe
    await watchdog.check(); // mismo informe: no se repite en el diario
    expect(restarts).toBe(1);
    const kinds = journal.entries().map((e) => e.kind);
    expect(kinds).toEqual(['reinicio-watchdog', 'informe-watchdog']);
    expect(journal.entries()[0]?.detail).toContain('reinicio');
  });

  it('un diario que lanza no impide el reinicio', async () => {
    const now = 1_760_000_000_000;
    let restarts = 0;
    const watchdog = new Watchdog({
      heartbeatFile: heartbeatFile(10 * 60_000, now),
      now: () => now,
      restart: () => {
        restarts++;
      },
      journal: () => {
        throw new Error('disco lleno');
      },
    });
    const verdict = await watchdog.check();
    expect(verdict.action).toBe('restart');
    expect(restarts).toBe(1);
  });

  it('apunta el fallo al reiniciar', async () => {
    const now = 1_760_000_000_000;
    const journal = new RecoveryJournal(journalFile(), { now: () => now });
    const watchdog = new Watchdog({
      heartbeatFile: heartbeatFile(10 * 60_000, now),
      now: () => now,
      restart: () => {
        throw new Error('no arranca');
      },
      journal: watchdogJournal(journal),
    });
    const verdict = await watchdog.check();
    expect(verdict.action).toBe('report');
    expect(journal.entries()[0]?.detail).toContain('fallo-reinicio');
    expect(journal.entries()[0]?.detail).toContain('no arranca');
  });
});
