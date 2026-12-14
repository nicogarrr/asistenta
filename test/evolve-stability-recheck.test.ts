import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runWeek } from '../src/evolve/loop.js';
import type { Measurement } from '../src/evolve/score.js';
import { sameTestOutcomes } from '../src/evolve/score.js';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

const m = (over: Partial<Measurement> = {}): Measurement => ({
  passed: 100,
  failed: 0,
  checks: 10,
  checksFailed: 0,
  durationMs: 1000,
  passingTests: ['t::a'],
  failingTests: [],
  ...over,
});

let root: string;
let state: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'evo-repo-'));
  state = mkdtempSync(join(tmpdir(), 'evo-state-'));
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

const battery = {
  cases: [{ id: 'ok', prompt: 'p', machine: { mustMention: ['hola'] } }],
  run: async () => ({ reply: 'hola', toolCalls: [], approvalsAsked: 0 }),
};

/**
 * Medición por tandas: la base (cwd === root) siempre devuelve `base`; la copia del
 * intento devuelve cada elemento de `candidateRuns` en orden y repite el último.
 */
const measureScript = (base: Measurement, candidateRuns: Measurement[], calls?: { n: number }) => {
  let i = 0;
  return async (o: { cwd: string }) => {
    if (o.cwd === root) return base;
    if (calls) calls.n += 1;
    const r = candidateRuns[Math.min(i, candidateRuns.length - 1)];
    i += 1;
    return r;
  };
};

const week = (measure: ReturnType<typeof measureScript>) =>
  runWeek({
    root,
    stateDir: state,
    maxTries: 1,
    propose: async (dir) => {
      writeFileSync(join(dir, 'src', 'b.ts'), 'export const b = 2;\n');
    },
    hypotheses: async () => ['añadir b para cubrir el caso nuevo'],
    measure,
    battery,
  });

describe('re-medición de estabilidad antes de promover', () => {
  it('promueve cuando la segunda medición del mismo árbol es idéntica y sigue sobre el umbral', async () => {
    const calls = { n: 0 };
    // La mejora: diez checks nuevos que pasan (score 120 -> 140, +16,7 %).
    const better = m({ checks: 20 });
    const report = await week(measureScript(m(), [better], calls));
    expect(report.promoted).toBe(true);
    expect(report.attempts[0].reason).toContain('segunda medición');
    // Dos mediciones del candidato: la original y la re-medición de estabilidad.
    expect(calls.n).toBe(2);
  });

  it('no promueve cuando la segunda medición mueve un test que pasaba (inestable)', async () => {
    const first = m({ checks: 20 });
    const second = m({
      checks: 20,
      passed: 99,
      failed: 1,
      passingTests: ['t::a'],
      failingTests: ['t::b'],
    });
    // El primer run cuenta t::a sola y el segundo mueve t::b a fallo: mismos totales de
    // checks pero distintos tests que pasan.
    const firstWithB = m({ checks: 20, passingTests: ['t::a', 't::b'] });
    const report = await week(measureScript(m(), [firstWithB, second]));
    expect(report.promoted).toBe(false);
    expect(report.attempts[0].verdict).not.toBe('promote');
    expect(report.attempts[0].reason).toContain('inestable');
    expect(first.checks).toBe(20);
  });

  it('no promueve cuando la segunda medición mueve la cuenta de checks de la sonda', async () => {
    const first = m({ checks: 20 });
    const second = m({ checks: 19, checksFailed: 1 });
    const report = await week(measureScript(m(), [first, second]));
    expect(report.promoted).toBe(false);
    expect(report.attempts[0].reason).toContain('inestable');
  });

  it('no promueve cuando la segunda medición, con los mismos resultados por test, ya no supera el umbral', async () => {
    // Base alta (score 140): el primer run llega justo al 5 % (147) y el segundo, con
    // los mismos tests y checks que pasan pero menos tests contados, se queda en 4,3 %.
    const base = m({ checks: 20 });
    const first = m({ checks: 20, passed: 107, passingTests: ['t::a', 't::b'] });
    const second = m({ checks: 20, passed: 106, passingTests: ['t::a', 't::b'] });
    const report = await week(measureScript(base, [first, second]));
    expect(report.promoted).toBe(false);
    expect(report.attempts[0].reason).toContain('ya no supera la regla');
  });

  it('sin informe por test en la segunda medición no hay estabilidad demostrable: no promueve', async () => {
    const first = m({ checks: 20 });
    const second = m({ checks: 20, passingTests: undefined, failingTests: undefined });
    const report = await week(measureScript(m(), [first, second]));
    expect(report.promoted).toBe(false);
    expect(report.attempts[0].reason).toContain('inestable');
  });

  it('la re-medición solo corre cuando hay un candidato a promover', async () => {
    const calls = { n: 0 };
    // Sin mejora (misma medición que la base): descarte directo, una sola medición.
    const report = await week(measureScript(m(), [m()], calls));
    expect(report.promoted).toBe(false);
    expect(calls.n).toBe(1);
  });
});

describe('sameTestOutcomes', () => {
  it('mismos tests y checks en distinto orden: estable', () => {
    expect(
      sameTestOutcomes(
        m({
          passingTests: ['a', 'b'],
          failingTests: ['c'],
          passingChecks: ['x', 'y'],
          failingChecks: [],
        }),
        m({
          passingTests: ['b', 'a'],
          failingTests: ['c'],
          passingChecks: ['y', 'x'],
          failingChecks: [],
        }),
      ),
    ).toBe(true);
  });

  it('un test que cambia de lado: inestable', () => {
    expect(
      sameTestOutcomes(
        m({ passingTests: ['a'], failingTests: [] }),
        m({ passingTests: [], failingTests: ['a'] }),
      ),
    ).toBe(false);
  });

  it('con etiquetas por check, una que aparece o desaparece: inestable', () => {
    expect(
      sameTestOutcomes(
        m({ passingChecks: ['x'], failingChecks: [] }),
        m({ passingChecks: ['x', 'z'], failingChecks: [] }),
      ),
    ).toBe(false);
  });

  it('sin etiquetas por check, la cuenta es lo comparable: si se mueve, inestable', () => {
    expect(sameTestOutcomes(m({ checks: 10 }), m({ checks: 10 }))).toBe(true);
    expect(sameTestOutcomes(m({ checks: 10 }), m({ checks: 9, checksFailed: 1 }))).toBe(false);
  });

  it('un check que pasa a fallar entre corridas con etiquetas: inestable', () => {
    expect(
      sameTestOutcomes(
        m({ passingChecks: ['x'], failingChecks: [] }),
        m({ passingChecks: [], failingChecks: ['x'] }),
      ),
    ).toBe(false);
  });

  it('sin informe por test en cualquiera de los dos lados: no comparable', () => {
    expect(sameTestOutcomes(m({ passingTests: undefined }), m())).toBe(false);
    expect(sameTestOutcomes(m(), m({ failingTests: undefined }))).toBe(false);
  });
});
