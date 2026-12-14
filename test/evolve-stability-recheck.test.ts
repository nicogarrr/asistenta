import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runWeek, summarize } from '../src/evolve/loop.js';
import type { Measurement } from '../src/evolve/score.js';
import {
  assessRepeat,
  probeIdentified,
  sameTestOutcomes,
  testsIdentified,
  unstableOutcomes,
} from '../src/evolve/score.js';
import { named } from './evolve-fixture-names.js';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

const labels = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);
const m = (over: Partial<Measurement> = {}): Measurement =>
  named({
    passed: 100,
    failed: 0,
    checks: 10,
    checksFailed: 0,
    passingChecks: labels(10),
    failingChecks: [],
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

const okBattery = {
  cases: [{ id: 'ok', prompt: 'p', machine: { mustMention: ['hola'] } }],
  run: async () => ({ reply: 'hola', toolCalls: [], approvalsAsked: 0 }),
  repeats: 1,
};

/** Base: cada medición de la raíz devuelve el siguiente de `baseRuns` (repite el último); idem la copia. */
const script = (
  baseRuns: Measurement[],
  candRuns: Measurement[],
  calls: { base: number; cand: number } = { base: 0, cand: 0 },
) => {
  return async (o: { cwd: string }) => {
    if (o.cwd === root) {
      const r = baseRuns[Math.min(calls.base, baseRuns.length - 1)] as Measurement;
      calls.base += 1;
      return r;
    }
    const r = candRuns[Math.min(calls.cand, candRuns.length - 1)] as Measurement;
    calls.cand += 1;
    return r;
  };
};

const week = (measure: ReturnType<typeof script>, battery = okBattery) =>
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

const raw = (over: Partial<Measurement>): Measurement => ({ ...m(), ...over });

const better = () => m({ passed: 120, passingTests: ['t::a', 't::b'] });

describe('base estable: se mide dos veces y falla cerrado si se mueve', () => {
  it('buen camino: base idéntica dos veces y candidato idéntico dos veces promueve, con evidencia', async () => {
    const calls = { base: 0, cand: 0 };
    const report = await week(script([m()], [better()], calls));
    expect(report.promoted).toBe(true);
    expect(report.baselineUnstable).toBeUndefined();
    expect(calls).toEqual({ base: 2, cand: 2 });
    expect(report.attempts[0]?.reason).toContain('segunda medición');
    const archive = readFileSync(join(state, 'evolve', 'attempts.jsonl'), 'utf8');
    expect(archive).toContain(
      '"repeat":{"basis":"suite","baselineRuns":2,"candidateRuns":2,"stable":true',
    );
    const receipt = readFileSync(report.receiptFile as string, 'utf8');
    expect(receipt).toContain('## Repetición de mediciones');
    expect(receipt).toContain('Estable: sí');
  });

  it('candidato mejor contra base inestable: no se prueba ningún candidato y se nombra el test', async () => {
    // t::flaky falla en la primera medición de la base y pasa en la segunda: el candidato
    // «mejoraría» solo por esa inestabilidad.
    const baseA = m({ passingTests: ['t::a'], failingTests: ['t::flaky'], failed: 1 });
    const baseB = m({ passingTests: ['t::a', 't::flaky'], failingTests: [] });
    let proposed = 0;
    const report = await runWeek({
      root,
      stateDir: state,
      maxTries: 1,
      propose: async () => {
        proposed += 1;
      },
      hypotheses: async () => ['añadir b para cubrir el caso nuevo'],
      measure: script([baseA, baseB], [better()]),
      battery: okBattery,
    });
    expect(report.promoted).toBe(false);
    expect(report.attempts).toEqual([]);
    expect(proposed).toBe(0);
    expect(report.baselineUnstable).toContain('t::flaky');
    expect(summarize(report)).toContain('Base inestable');
  });

  it('base con checks sin etiquetas: no se demuestra estabilidad, falla cerrado', async () => {
    const unlabeled = m({ passingChecks: undefined, failingChecks: undefined });
    const report = await week(script([unlabeled], [better()]));
    expect(report.promoted).toBe(false);
    expect(report.baselineUnstable?.length).toBeGreaterThan(0);
  });
});

describe('re-medición del candidato', () => {
  it('no promueve cuando la segunda medición mueve un test que pasaba', async () => {
    const second = m({ passed: 119, failed: 1, passingTests: ['t::a'], failingTests: ['t::b'] });
    const report = await week(script([m()], [better(), second]));
    expect(report.promoted).toBe(false);
    expect(report.attempts[0]?.reason).toContain('inestable');
  });

  it('no promueve cuando la segunda medición mueve un check identificado', async () => {
    const second = { ...better(), passingChecks: [...labels(9), 'otro'] };
    const report = await week(script([m()], [better(), second]));
    expect(report.promoted).toBe(false);
    expect(report.attempts[0]?.reason).toContain('inestable');
  });

  it('con las mismas identidades pero sin superar el umbral en la segunda: no promueve', async () => {
    const first = m({ passed: 107, passingTests: ['t::a', 't::b'] });
    const second = m({ passed: 100, passingTests: ['t::a', 't::b'] });
    const report = await week(script([m()], [first, second]));
    expect(report.promoted).toBe(false);
  });

  it('sin informe por test en la segunda medición: no hay estabilidad demostrable', async () => {
    const second = { ...better(), passingTests: undefined, failingTests: undefined };
    const report = await week(script([m()], [better(), second]));
    expect(report.promoted).toBe(false);
    expect(report.attempts[0]?.reason).toContain('inestable');
  });

  it('descarte directo sin mejora: una sola medición del candidato', async () => {
    const calls = { base: 0, cand: 0 };
    const report = await week(script([m()], [m()], calls));
    expect(report.promoted).toBe(false);
    expect(calls.cand).toBe(1);
  });
});

describe('promoción por batería con la suite sin cambios (motivo original)', () => {
  const batteryWeek = (measure: ReturnType<typeof script>) =>
    runWeek({
      root,
      stateDir: state,
      maxTries: 1,
      propose: async (dir) => {
        writeFileSync(join(dir, 'src', 'b.ts'), 'export const b = 2;\n');
      },
      hypotheses: async () => ['que el asistente salude bien al abrir la conversación'],
      measure,
      battery: {
        cases: [{ id: 'saluda', prompt: 'p', machine: { mustMention: ['hola'] } }],
        // El kernel no saluda; la copia del intento sí: mejora de batería, suite igual.
        run: async (_c, cwd) => ({
          reply: cwd === root ? 'adios' : 'hola',
          toolCalls: [],
          approvalsAsked: 0,
        }),
        repeats: 1,
      },
    });

  it('sigue promoviendo con la suite igual y estable, sin exigir ganancia de suite', async () => {
    const report = await batteryWeek(script([m()], [m()]));
    expect(report.promoted).toBe(true);
    expect(report.attempts[0]?.reason).toContain('mejora en batería');
    const archive = readFileSync(join(state, 'evolve', 'attempts.jsonl'), 'utf8');
    expect(archive).toContain('"basis":"battery"');
  });

  it('no promueve por batería si la segunda medición de la suite muestra una regresión', async () => {
    const regressed = m({ passed: 99, failed: 1, passingTests: [], failingTests: ['t::a'] });
    const report = await batteryWeek(script([m()], [m(), regressed]));
    expect(report.promoted).toBe(false);
  });
});

describe('evidencia inconsistente nunca promueve (una sola puerta)', () => {
  it('segunda medición con cuenta de tests distinta de sus nombres: no promueve y repeat.stable es false', async () => {
    const inconsistent = raw({ ...better(), passed: 130 });
    const report = await week(script([m()], [better(), inconsistent]));
    expect(report.promoted).toBe(false);
    const archive = readFileSync(join(state, 'evolve', 'attempts.jsonl'), 'utf8');
    expect(archive).toContain('"stable":false');
    expect(archive).not.toContain('"stable":true');
  });

  it('primera medición con nombres repetidos: no promueve', async () => {
    const dup = raw({ ...better(), passingTests: Array(120).fill('t::a') });
    const report = await week(script([m()], [dup]));
    expect(report.promoted).toBe(false);
  });

  it('mismos nombres pero totales distintos entre las dos mediciones: no promueve', async () => {
    const second = raw({ ...better(), failed: 1 });
    const report = await week(script([m()], [better(), second]));
    expect(report.promoted).toBe(false);
  });

  it('la decisión, el archivo y el receipt salen de la misma evaluación (stable<=>sin marcas)', () => {
    const a = m();
    for (const b of [m(), m({ passed: 99 }), raw({ passingChecks: undefined })]) {
      const r = assessRepeat(a, b);
      expect(r.stable).toBe(r.unstable.length === 0);
      expect(sameTestOutcomes(a, b)).toBe(r.stable);
      expect(unstableOutcomes(a, b)).toEqual(r.unstable);
    }
  });

  it('testsIdentified exige nombres únicos, disjuntos y cuenta de passed', () => {
    expect(testsIdentified(m())).toBe(true);
    expect(testsIdentified(raw({ passed: 101 }))).toBe(false);
    expect(
      testsIdentified(
        raw({ passingTests: ['t::a'], passed: 1, failingTests: ['t::a'], failed: 1 }),
      ),
    ).toBe(false);
    expect(testsIdentified(raw({ failingTests: ['x', 'y'], failed: 1 }))).toBe(false);
    expect(testsIdentified(raw({ failingTests: ['x'], failed: 3 }))).toBe(false);
    expect(testsIdentified(raw({ failingTests: ['x', 'y'], failed: 2 }))).toBe(true);
  });

  it('el archivo guarda cuentas, nota e identidad de cada medición repetida', async () => {
    await week(script([m()], [better()]));
    const archive = readFileSync(join(state, 'evolve', 'attempts.jsonl'), 'utf8');
    expect(archive).toContain('"subject":"baseline","run":2');
    expect(archive).toContain('"subject":"candidate","run":2');
    expect(archive).toMatch(/"identity":"[0-9a-f]{16}"/);
    expect(archive).toContain('"score":');
  });
});

describe('fallos repetidos sin nombre (medidor genérico inyectado)', () => {
  const unnamed = () => raw({ failed: 2, failingTests: [] });

  it('dos mediciones idénticas con fallos sin nombre no son estabilidad', () => {
    expect(assessRepeat(unnamed(), unnamed()).stable).toBe(false);
    expect(testsIdentified(unnamed())).toBe(false);
  });

  it('base con fallos sin nombre repetidos: falla cerrado, ningún candidato', async () => {
    const report = await week(script([unnamed()], [better()]));
    expect(report.promoted).toBe(false);
    expect(report.attempts).toEqual([]);
    expect(report.baselineUnstable?.length).toBeGreaterThan(0);
  });

  it('candidato con fallos sin nombre repetidos en las dos mediciones: no promueve', async () => {
    const cand = raw({ ...better(), failed: 1, failingTests: [] });
    const report = await week(script([m()], [cand]));
    expect(report.promoted).toBe(false);
  });
});

describe('identidad de la sonda', () => {
  it('etiquetas únicas y con la misma cardinalidad que las cuentas: identificada', () => {
    expect(probeIdentified(m())).toBe(true);
    expect(probeIdentified(m({ checks: 0, passingChecks: undefined }))).toBe(true);
  });

  it('cuentas sin etiquetas, cardinalidad distinta o duplicados: no identificada', () => {
    expect(probeIdentified(m({ passingChecks: undefined }))).toBe(false);
    expect(probeIdentified(m({ passingChecks: labels(9) }))).toBe(false);
    expect(probeIdentified(m({ passingChecks: [...labels(9), 'c0'] }))).toBe(false);
    expect(probeIdentified(m({ checksFailed: 1, failingChecks: [] }))).toBe(false);
    expect(
      probeIdentified(
        m({ checks: 1, passingChecks: ['x'], checksFailed: 1, failingChecks: ['x'] }),
      ),
    ).toBe(false);
  });

  it('las mismas cuentas con checks distintos no son estabilidad; sin etiquetas tampoco', () => {
    expect(sameTestOutcomes(m(), m())).toBe(true);
    expect(sameTestOutcomes(m(), m({ passingChecks: [...labels(9), 'otro'] }))).toBe(false);
    const bare = m({ passingChecks: undefined, failingChecks: undefined });
    expect(sameTestOutcomes(bare, bare)).toBe(false);
    expect(unstableOutcomes(bare, bare).length).toBeGreaterThan(0);
  });
});

describe('sameTestOutcomes y unstableOutcomes', () => {
  it('mismo contenido en distinto orden es estable', () => {
    const a = m({ passed: 2, passingTests: ['a', 'b'], failed: 1, failingTests: ['c'] });
    const b = m({
      passed: 2,
      failed: 1,
      passingTests: ['b', 'a'],
      failingTests: ['c'],
      passingChecks: [...labels(10)].reverse(),
    });
    expect(sameTestOutcomes(a, b)).toBe(true);
    expect(unstableOutcomes(a, b)).toEqual([]);
  });

  it('un test que cambia de lado se nombra', () => {
    const a = m({ passingTests: ['a'], failingTests: [] });
    const b = m({ passingTests: [], failingTests: ['a'] });
    expect(sameTestOutcomes(a, b)).toBe(false);
    expect(unstableOutcomes(a, b)).toContain('a');
  });

  it('sin informe por test no es comparable', () => {
    expect(sameTestOutcomes(raw({ passingTests: undefined }), m())).toBe(false);
    expect(unstableOutcomes(m(), raw({ failingTests: undefined })).length).toBeGreaterThan(0);
  });
});
