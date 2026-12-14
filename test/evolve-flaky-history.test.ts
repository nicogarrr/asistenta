import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isoWeek } from '../src/evolve/archive.js';
import {
  FLAKY_MAX_BYTES,
  type FlakyRecord,
  readFlaky,
  recordUnstable,
  recurringUnstable,
} from '../src/evolve/flaky-history.js';
import { runWeek, summarize } from '../src/evolve/loop.js';
import type { Measurement } from '../src/evolve/score.js';
import { named } from './evolve-fixture-names.js';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

const m = (over: Partial<Measurement> = {}): Measurement =>
  named({
    passed: 100,
    failed: 0,
    checks: 2,
    checksFailed: 0,
    passingChecks: ['c0', 'c1'],
    failingChecks: [],
    durationMs: 1000,
    passingTests: ['t::a'],
    failingTests: [],
    ...over,
  });

let root: string;
let state: string;
let file: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'evo-flaky-repo-'));
  state = mkdtempSync(join(tmpdir(), 'evo-flaky-state-'));
  file = join(state, 'evolve', 'flaky.jsonl');
  git(root, 'init', '-q', '-b', 'main');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

const rec = (week: string, unstable: string[], source: FlakyRecord['source'] = 'baseline') => ({
  week,
  kernel: 'k',
  source,
  unstable,
});

describe('historial de inestabilidad', () => {
  it('anota y lee; sin nombres no escribe nada', () => {
    expect(recordUnstable(file, rec('2026-W50', []))).toBe(false);
    expect(readFlaky(file)).toEqual([]);
    expect(recordUnstable(file, rec('2026-W50', ['t::x']))).toBe(true);
    expect(readFlaky(file)).toEqual([rec('2026-W50', ['t::x'])]);
  });

  it('ignora líneas rotas o con otra forma y no pierde las buenas', () => {
    recordUnstable(file, rec('2026-W50', ['t::x']));
    appendFileSync(file, 'no es json\n{"week":1}\n\n');
    recordUnstable(file, rec('2026-W51', ['t::x']));
    expect(readFlaky(file).map((r) => r.week)).toEqual(['2026-W50', '2026-W51']);
  });

  it('un fichero que no existe o una ruta imposible no lanzan', () => {
    expect(readFlaky(join(state, 'no-existe.jsonl'))).toEqual([]);
    writeFileSync(join(state, 'bloqueo'), 'x');
    expect(
      recordUnstable(join(state, 'bloqueo', 'sub', 'f.jsonl'), rec('2026-W50', ['t::x'])),
    ).toBe(false);
  });

  it('retiene la ventana por semanas reales, incluso al cruzar el año', () => {
    recordUnstable(file, rec('2026-W40', ['viejo']));
    recordUnstable(file, rec('2026-W52', ['vive']));
    recordUnstable(file, rec('2027-W01', ['vive']));
    expect(readFlaky(file).map((r) => r.week)).toEqual(['2026-W52', '2027-W01']);
    expect(recurringUnstable(readFlaky(file), 2, '2027-W01')).toEqual([{ name: 'vive', weeks: 2 }]);
  });

  it('lee solo la cola, no arrastra una línea parcial y mantiene un tope físico al escribir', () => {
    mkdirSync(join(state, 'evolve'), { recursive: true });
    const first = rec('2026-W50', ['fuera-del-tope']);
    const last = rec('2026-W50', ['dentro']);
    writeFileSync(
      file,
      `${JSON.stringify(first)}\n${'x'.repeat(FLAKY_MAX_BYTES)}\n${JSON.stringify(last)}\n`,
    );
    expect(readFlaky(file)).toEqual([last]);
    const names = Array.from({ length: 64 }, (_, i) => `${i}-${'y'.repeat(170)}`);
    for (let event = 0; event < 27; event++)
      expect(recordUnstable(file, rec('2026-W51', names))).toBe(true);
    expect(statSync(file).size).toBeLessThanOrEqual(FLAKY_MAX_BYTES);
    expect(readFlaky(file).at(-1)?.unstable).toEqual(names);
    expect(readFlaky(file).length).toBeLessThan(28);
  });

  it('persiste solo etiquetas acotadas, sin marcadores, rutas absolutas ni caracteres de control', () => {
    const row = rec('2026-W51', [
      't::x',
      't::x',
      '(/metadata)',
      '/home/me/test',
      'C:/Users/me/file',
      'test/a.ts::/home/me/title',
      'x\u0000y',
      'x'.repeat(181),
    ]);
    expect(recordUnstable(file, row)).toBe(true);
    expect(readFlaky(file)).toEqual([rec('2026-W51', ['t::x'])]);
  });

  it('recurrente = nombre en semanas DISTINTAS; dos eventos de la misma semana no cuentan doble', () => {
    const r = [
      rec('2026-W50', ['t::x', '(totales distintos entre las dos mediciones)']),
      rec('2026-W50', ['t::x'], 'candidate'),
      rec('2026-W51', ['t::x', 't::y']),
      rec('2026-W51', ['(totales distintos entre las dos mediciones)']),
    ];
    expect(recurringUnstable(r)).toEqual([{ name: 't::x', weeks: 2 }]);
    expect(recurringUnstable(r, 1).map((x) => x.name)).toEqual(['t::x', 't::y']);
  });
});

describe('integración en el ciclo (solo registra; no cambia veredictos)', () => {
  const flakyBase = [
    m({ passingTests: ['t::a'], failingTests: ['t::flaky'], failed: 1 }),
    m({ passed: 101, passingTests: ['t::a', 't::flaky'], failingTests: [], failed: 0 }),
  ];
  const run = () =>
    runWeek({
      root,
      stateDir: state,
      maxTries: 1,
      propose: async () => {},
      hypotheses: async () => ['añadir b para cubrir el caso nuevo'],
      measure: (() => {
        let i = 0;
        return async () => flakyBase[Math.min(i++, flakyBase.length - 1)] as Measurement;
      })(),
      battery: {
        cases: [{ id: 'ok', prompt: 'p', machine: { mustMention: ['hola'] } }],
        run: async () => ({ reply: 'hola', toolCalls: [], approvalsAsked: 0 }),
        repeats: 1,
      },
    });

  it('una base inestable queda registrada y, con una semana previa, se cuenta como recurrente', async () => {
    recordUnstable(file, rec(isoWeek(new Date(Date.now() - 7 * 86_400_000)), ['t::flaky']));
    const report = await run();
    expect(report.promoted).toBe(false);
    expect(report.baselineUnstable).toContain('t::flaky');
    expect(report.recurringUnstable).toEqual([{ name: 't::flaky', weeks: 2 }]);
    expect(readFileSync(file, 'utf8')).toContain('"source":"baseline"');
    expect(summarize(report)).toContain(
      'Recurrentes en el historial reciente (hasta 12 semanas): t::flaky (2)',
    );
  });

  it('sin semana previa no hay recurrentes y el resumen no los menciona', async () => {
    const report = await run();
    expect(report.recurringUnstable).toEqual([]);
    expect(summarize(report)).not.toContain('Recurrentes');
  });

  it('un candidato cuya segunda medición se mueve queda registrado como candidate y no promueve', async () => {
    const base = m();
    const first = m({ passed: 120, passingTests: ['t::a', 't::b'] });
    const second = m({ passed: 119, failed: 1, passingTests: ['t::a'], failingTests: ['t::b'] });
    const runs = [first, second];
    let i = 0;
    const report = await runWeek({
      root,
      stateDir: state,
      maxTries: 1,
      propose: async (dir) => writeFileSync(join(dir, 'src', 'b.ts'), 'export const b = 2;\n'),
      hypotheses: async () => ['añadir b para cubrir el caso nuevo'],
      measure: async (o) => (o.cwd === root ? base : (runs[Math.min(i++, 1)] as Measurement)),
      battery: {
        cases: [{ id: 'ok', prompt: 'p', machine: { mustMention: ['hola'] } }],
        run: async () => ({ reply: 'hola', toolCalls: [], approvalsAsked: 0 }),
        repeats: 1,
      },
    });
    expect(report.promoted).toBe(false);
    const rows = readFlaky(file);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.source).toBe('candidate');
    expect(rows[0]?.unstable).toContain('t::b');
  });

  it('una segunda medición incomparable (fuera del tiempo máximo) no archiva stable:true', async () => {
    const base = m();
    const first = m({ passed: 120, passingTests: ['t::a', 't::b'] });
    const slow = m({ passed: 120, passingTests: ['t::a', 't::b'], durationMs: 16 * 60_000 });
    let i = 0;
    const report = await runWeek({
      root,
      stateDir: state,
      maxTries: 1,
      propose: async (dir) => writeFileSync(join(dir, 'src', 'b.ts'), 'export const b = 2;\n'),
      hypotheses: async () => ['añadir b para cubrir el caso nuevo'],
      measure: async (o) => (o.cwd === root ? base : i++ === 0 ? first : slow),
      battery: {
        cases: [{ id: 'ok', prompt: 'p', machine: { mustMention: ['hola'] } }],
        run: async () => ({ reply: 'hola', toolCalls: [], approvalsAsked: 0 }),
        repeats: 1,
      },
    });
    expect(report.promoted).toBe(false);
    const archive = readFileSync(join(state, 'evolve', 'attempts.jsonl'), 'utf8');
    expect(archive).toContain('"stable":false');
    expect(archive).not.toContain('"stable":true');
    expect(archive).toContain('la segunda medición no es comparable');
  });
});
