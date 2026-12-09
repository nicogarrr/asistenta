import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCronCommand } from '../src/daemon/cron-command.js';
import type { Routine, Store } from '../src/db.js';
import { type RoutineRun, routineHistoryAt } from '../src/routine-history.js';

const SCOPE = 'telegram:main:42#main';
const mk = (name: string, over: Partial<Routine> = {}): Routine => ({
  id: name,
  scope: SCOPE,
  name,
  kind: 'schedule',
  params: null,
  steps: null,
  prompt: 'x',
  schedule: '0 8 * * *',
  enabled: true,
  createdAt: '2026-10-30T08:00:00.000Z',
  updatedAt: '2026-10-30T08:00:00.000Z',
  lastRunAt: null,
  ...over,
});
const run = (at: string, over: Partial<RoutineRun> = {}): RoutineRun => ({
  at: Date.parse(at),
  ok: true,
  ms: 1000,
  entrega: 'chat',
  salida: 'listo',
  ...over,
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(routines: Routine[]) {
  const dir = mkdtempSync(join(tmpdir(), 'pa-bandeja-'));
  dirs.push(dir);
  const history = routineHistoryAt(dir);
  const store = {
    listRoutines: () => routines,
    getRoutine: (s: string, n: string) =>
      routines.find((r) => r.scope === s && r.name === n) ?? null,
  } as unknown as Store;
  const deps = {
    store,
    routineRunner: { status: () => [] } as never,
    threadKey: SCOPE,
    chatKey: 'telegram:main:42',
    history,
  };
  return { history, deps };
}

describe('/cron bandeja: resultados recientes de todas las rutinas', () => {
  it('mezcla las rutinas del chat, lo más nuevo primero, con el nombre de cada una', () => {
    const { history, deps } = setup([mk('informe'), mk('correo')]);
    history.record(SCOPE, 'informe', run('2026-11-04T08:00:00Z', { salida: 'ayer' }));
    history.record(SCOPE, 'correo', run('2026-11-05T09:00:00Z', { salida: '3 correos' }));
    history.record(SCOPE, 'informe', run('2026-11-05T08:00:00Z', { salida: 'hoy' }));
    const out = runCronCommand(deps, 'bandeja');
    const lines = out.split('\n');
    expect(lines[0]).toMatch(/Resultados recientes de tus rutinas \(3\)/);
    expect(lines[1]).toMatch(/^correo: .*3 correos/);
    expect(lines[2]).toMatch(/^informe: .*hoy/);
    expect(lines[3]).toMatch(/^informe: .*ayer/);
  });

  it('cuenta aparte lo que falló o no llegó al chat y lo dice en la cabecera', () => {
    const { history, deps } = setup([mk('informe'), mk('correo')]);
    history.record(SCOPE, 'informe', run('2026-11-05T08:00:00Z', { ok: false, salida: 'boom' }));
    history.record(SCOPE, 'correo', run('2026-11-05T09:00:00Z', { entrega: 'pendiente' }));
    history.record(SCOPE, 'correo', run('2026-11-04T09:00:00Z'));
    const head = runCronCommand(deps, 'bandeja').split('\n')[0];
    expect(head).toContain('1 con fallo');
    expect(head).toContain('1 sin entregar');
  });

  it('un número limita cuántos enseña, con tope de 20 y mínimo 1', () => {
    const { history, deps } = setup([mk('informe')]);
    for (let i = 0; i < 10; i++) {
      history.record(
        SCOPE,
        'informe',
        run(`2026-11-0${1 + (i % 9)}T0${i % 9}:00:00Z`, { salida: `n${i}` }),
      );
    }
    expect(runCronCommand(deps, 'bandeja 3').split('\n')).toHaveLength(1 + 3 + 1);
    expect(runCronCommand(deps, 'bandeja 0').split('\n')).toHaveLength(1 + 1 + 1);
    expect(runCronCommand(deps, 'bandeja 999').split('\n').length).toBeLessThanOrEqual(1 + 20 + 1);
    expect(runCronCommand(deps, 'bandeja').split('\n')).toHaveLength(1 + 8 + 1);
  });

  it('el tope de 20 se nota con varias rutinas', () => {
    const { history, deps } = setup([mk('a'), mk('b'), mk('c')]);
    for (const n of ['a', 'b', 'c']) {
      for (let i = 0; i < 10; i++) history.record(SCOPE, n, run(`2026-11-${10 + i}T08:00:00Z`));
    }
    const out = runCronCommand(deps, 'bandeja 999').split('\n');
    expect(out[0]).toContain('(20');
    expect(out).toHaveLength(1 + 20 + 1);
  });

  it('no mezcla rutinas de otro chat ni las de metas ni las que no son programadas', () => {
    const { history, deps } = setup([
      mk('mia'),
      mk('ajena', { scope: 'telegram:main:99#main' }),
      mk('una-vez', { kind: 'once' as never, schedule: null }),
    ]);
    history.record(SCOPE, 'mia', run('2026-11-05T08:00:00Z'));
    history.record('telegram:main:99#main', 'ajena', run('2026-11-05T09:00:00Z'));
    history.record(SCOPE, 'una-vez', run('2026-11-05T10:00:00Z'));
    const out = runCronCommand(deps, 'bandeja');
    expect(out).toContain('mia:');
    expect(out).not.toContain('ajena');
    expect(out).not.toContain('una-vez');
  });

  it('sin ejecuciones o sin historial lo dice, y los alias funcionan', () => {
    const { deps } = setup([mk('informe')]);
    expect(runCronCommand(deps, 'bandeja')).toMatch(/Todavía no hay resultados/);
    expect(runCronCommand(deps, 'resultados')).toMatch(/Todavía no hay resultados/);
    expect(runCronCommand({ ...deps, history: undefined }, 'bandeja')).toMatch(
      /no tengo el historial/,
    );
    const none = setup([]);
    expect(runCronCommand(none.deps, 'bandeja')).toBe('No tienes rutinas programadas.');
  });

  it('el aviso de /cron apunta a la bandeja', () => {
    const { deps } = setup([mk('informe')]);
    expect(runCronCommand(deps, '')).toContain('/cron bandeja');
  });
});
