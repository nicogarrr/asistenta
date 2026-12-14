import { isProtectedPath } from './guard.js';

/**
 * Deciding whether a change is an improvement.
 *
 * This is the load-bearing part of the self-improvement loop. Everything else in
 * `src/evolve` can be sloppy as long as this file is not, because this is the only thing
 * standing between a plausible-looking edit and the kernel.
 *
 * The rule, from the Darwin Godel Machine: an attempt is kept only when it measurably
 * beats what came before it. Two things follow from that and both are load-bearing:
 *
 * - The score must be comparable across runs. A number that moves because the machine was
 *   busier is not a measurement, so a run that cannot be compared is rejected rather than
 *   treated as neutral.
 * - A regression is worse than no change. The agent keeps working without the loop, so an
 *   attempt that scores below the kernel is never promoted, no matter how promising the
 *   diff looks.
 */

/** What one measured run produced. */
export interface Measurement {
  /** Tests that passed. */
  passed: number;
  /** Tests that failed. A failed test is a regression, not a neutral. */
  failed: number;
  /** End-to-end checks that passed, from the offline probes. */
  checks: number;
  /** End-to-end checks that failed. */
  checksFailed: number;
  /** Wall-clock of the run. Used only to detect a machine that was too busy to measure. */
  durationMs: number;
  /** Keys of the tests that passed / failed, when the runner reported them per test. */
  passingTests?: string[];
  failingTests?: string[];
  /** Labels of the end-to-end checks that passed, when the probe printed them. */
  passingChecks?: string[];
  /** Labels of the end-to-end checks that failed. */
  failingChecks?: string[];
  /** Set when the run could not produce a number at all. */
  error?: string;
}

/** The one number the loop optimises. Higher is better. */
export function scoreOf(m: Measurement): number {
  // A failed check costs more than a failed test: the end-to-end probes are the ones
  // that describe what the user actually asked for, and a suite that is green while the
  // browser flow is broken is exactly the failure this project keeps fighting.
  return m.passed + m.checks * 2 - m.failed - m.checksFailed * 5;
}

/**
 * Whether two runs can be compared at all.
 *
 * A run that errored has no score. A run that took an absurdly long time was competing
 * with something else for the machine, and its numbers describe that competition rather
 * than the code. Both are rejected instead of being read as "no change".
 */
export function comparable(a: Measurement, b: Measurement, ceilingMs = 15 * 60_000): boolean {
  if (a.error || b.error) return false;
  if (a.durationMs <= 0 || b.durationMs <= 0) return false;
  if (a.durationMs > ceilingMs || b.durationMs > ceilingMs) return false;
  // Both sides must have run something. Zero tests and zero checks means the command
  // silently did nothing, which otherwise reads as a catastrophic score.
  return a.passed + a.checks > 0 && b.passed + b.checks > 0;
}

/**
 * Whether a measurement identifies its probe checks: when it counted any, the labels must be
 * present, unique and match the counts exactly. Counts alone cannot say WHICH checks passed
 * (one can swap for another), so they are never stability evidence.
 */
export function probeIdentified(m: Measurement): boolean {
  if (m.checks + m.checksFailed === 0) return true;
  const pass = m.passingChecks;
  const fail = m.failingChecks ?? [];
  if (!pass) return false;
  return (
    new Set(pass).size === pass.length &&
    new Set(fail).size === fail.length &&
    pass.length === m.checks &&
    fail.length === m.checksFailed &&
    !pass.some((c) => fail.includes(c))
  );
}

/**
 * Whether two measurements of the SAME tree saw the same tests and probe checks pass
 * and fail. Compared as sets: the runner's order does not matter, the outcomes do.
 *
 * The suite is measured once per side, and a single run can pass by noise (a test that
 * is flaky on this machine fails in the baseline and passes in the candidate, and the
 * "improvement" is the flake, not the change). Before promoting, the loop measures the
 * same sandbox a second time and asks this function whether the two runs agree. Missing
 * per-test or per-check reports count as disagreement: without them there is nothing to
 * compare, and a promote without comparison is exactly what this gate exists to stop.
 */
export function sameTestOutcomes(a: Measurement, b: Measurement): boolean {
  // Per-test lists are mandatory: they are what makes two runs comparable at all (the
  // regression gate already refuses a promote without them), so without them there is no
  // stability to demonstrate.
  if (!a.passingTests || !b.passingTests || !a.failingTests || !b.failingTests) return false;
  const same = (x: readonly string[], y: readonly string[]) =>
    x.length === y.length && new Set(x).size === x.length && x.every((v) => y.includes(v));
  if (!same(a.passingTests, b.passingTests) || !same(a.failingTests, b.failingTests)) return false;
  if (a.passingChecks && b.passingChecks) {
    return (
      same(a.passingChecks, b.passingChecks) && same(a.failingChecks ?? [], b.failingChecks ?? [])
    );
  }
  // Without per-check labels, equal counts do not show the same checks passed (one can swap
  // for another). That is unidentified evidence, not stability: only a probe that ran no
  // checks at all has nothing to compare. The real measurement always labels its checks.
  return a.checks === 0 && b.checks === 0 && a.checksFailed === 0 && b.checksFailed === 0;
}

/**
 * Outcomes that differ between two measurements of the SAME tree (the kernel), by name.
 *
 * Empty means the two runs agree. Anything listed is unstable on this machine and the
 * baseline it came from cannot be trusted: it could swing a verdict either way (a flake
 * that failed in the base inflates the candidate's gain; one that passed by luck reads as
 * a regression). Unidentifiable differences (no per-test report, or only counts for the
 * probe) are listed with a generic marker so the caller still fails closed.
 */
export function unstableOutcomes(a: Measurement, b: Measurement): string[] {
  if (!a.passingTests || !b.passingTests || !a.failingTests || !b.failingTests) {
    return ['(sin informe por test: la estabilidad de la base no es demostrable)'];
  }
  const diff = (x: readonly string[], y: readonly string[]) => [
    ...x.filter((v) => !y.includes(v)),
    ...y.filter((v) => !x.includes(v)),
  ];
  const out = new Set<string>([
    ...diff(a.passingTests, b.passingTests),
    ...diff(a.failingTests, b.failingTests),
  ]);
  if (!probeIdentified(a) || !probeIdentified(b)) {
    // Counts alone cannot identify which checks moved, so they are never stability evidence.
    out.add('(checks de la sonda sin identidad o con cuenta distinta de sus etiquetas)');
  } else {
    for (const c of diff(a.passingChecks ?? [], b.passingChecks ?? [])) out.add(c);
    for (const c of diff(a.failingChecks ?? [], b.failingChecks ?? [])) out.add(c);
  }
  // Same sets but different totals (duplicated keys, miscounts) are still disagreement.
  if (out.size === 0 && (a.passed !== b.passed || a.failed !== b.failed)) {
    out.add('(totales de tests distintos con los mismos nombres)');
  }
  return [...out];
}

export type Verdict =
  | { kind: 'promote'; delta: number; reason: string }
  | { kind: 'retry'; delta: number; reason: string }
  | { kind: 'discard'; delta: number; reason: string };

export type RegressionCheck =
  | { ok: true; base: number; after: number; delta: number; pct: number }
  | { ok: false; delta: number; reason: string };

/** True when the measured run has zero test failures and zero probe check failures. */
export function isGreenKernel(m: Measurement): boolean {
  return !m.error && m.failed === 0 && m.checksFailed === 0;
}

/**
 * Pure regression gate separated from improvement threshold:
 * 0 lost passing tests, 0 lost probe checks, 0 forged/missing checks, 0 new failures.
 */
export function checkRegressions(kernel: Measurement, candidate: Measurement): RegressionCheck {
  if (!comparable(kernel, candidate)) {
    const why = candidate.error
      ? `la medición del candidato falló: ${candidate.error}`
      : 'las dos mediciones no son comparables';
    return { ok: false, delta: 0, reason: why };
  }
  const base = scoreOf(kernel);
  const after = scoreOf(candidate);
  const delta = after - base;
  const pct = base === 0 ? (after > 0 ? 100 : 0) : (delta / Math.abs(base)) * 100;

  // Regression PER TEST, not by count: a change that fixes two tests and breaks one lowers
  // the failure count and would otherwise pass. A test that passed before and does not pass
  // now (failed, or vanished) is a regression whatever the totals say.
  if (!kernel.passingTests || !candidate.passingTests) {
    return {
      ok: false,
      delta,
      reason: 'falta el informe por test en la base o en el candidato: no comparable, se descarta',
    };
  }
  {
    const now = new Set(candidate.passingTests);
    const lost = kernel.passingTests.filter((t) => !now.has(t));
    if (lost.length) {
      return {
        ok: false,
        delta,
        reason: `regresión por test: ${lost.length} test(s) que pasaban ya no pasan (${lost.slice(0, 3).join('; ')}). No entra al kernel.`,
      };
    }
  }
  // The same per check: a probe that crashes, or stops printing a check, drops it from
  // both «checks» and «checksFailed», so the failure count does not see it and the lost
  // points can be outweighed by tests fixed elsewhere. A check that passed and no longer
  // passes is a regression; without names, fewer passing checks is one.
  {
    const lostChecks =
      kernel.passingChecks && candidate.passingChecks
        ? (() => {
            const now = new Set(candidate.passingChecks);
            return kernel.passingChecks.filter((c) => !now.has(c));
          })()
        : [];
    if (lostChecks.length || candidate.checks < kernel.checks) {
      const detail = lostChecks.length ? ` (${lostChecks.slice(0, 3).join('; ')})` : '';
      return {
        ok: false,
        delta,
        reason: `regresión en las sondas: checks que pasaban ${kernel.checks}->${candidate.checks}${detail}. No entra al kernel.`,
      };
    }
  }
  {
    // La sonda carga el código del intento, que puede imprimir sus propias líneas «PASA x»:
    // cada una sumaba un check (+2). La sonda está protegida, así que sus checks son los del
    // kernel: uno nuevo, repetido o que pasa y falla a la vez no lo imprimió la sonda.
    const forged =
      kernel.passingChecks && candidate.passingChecks
        ? (() => {
            const known = new Set([...kernel.passingChecks, ...(kernel.failingChecks ?? [])]);
            const seen = new Set<string>();
            const failing = new Set(candidate.failingChecks ?? []);
            const bad = candidate.passingChecks.filter((c) => {
              const dup = seen.has(c);
              seen.add(c);
              return dup || !known.has(c) || failing.has(c);
            });
            if (candidate.checks > candidate.passingChecks.length) bad.push('(cuenta)');
            return bad;
          })()
        : [];
    if (forged.length) {
      return {
        ok: false,
        delta,
        reason: `la sonda del candidato imprimió checks que no son de la sonda (${forged.slice(0, 3).join('; ')}). No entra al kernel.`,
      };
    }
  }
  // Todo check que la versión actual imprime (pase o falle) tiene que salir también en la
  // salida del intento. Uno que fallaba y desaparece restaba un fallo de «checksFailed» y
  // sumaba puntos: un check que se esfuma es un descarte, no una mejora.
  if (kernel.passingChecks) {
    const seen = new Set([...(candidate.passingChecks ?? []), ...(candidate.failingChecks ?? [])]);
    const gone = [...kernel.passingChecks, ...(kernel.failingChecks ?? [])].filter(
      (c) => !seen.has(c),
    );
    if (gone.length) {
      return {
        ok: false,
        delta,
        reason: `faltan checks de la sonda en la salida del candidato (${gone.slice(0, 3).join('; ')}). No entra al kernel.`,
      };
    }
  }
  if (candidate.failed > kernel.failed || candidate.checksFailed > kernel.checksFailed) {
    return {
      ok: false,
      delta,
      reason:
        `el candidato Rompió algo: fallos ${kernel.failed}->${candidate.failed}, ` +
        `checks ${kernel.checksFailed}->${candidate.checksFailed}. Una regresión no entra al kernel.`,
    };
  }
  return { ok: true, base, after, delta, pct };
}

/**
 * Judge one attempt against the kernel it was measured from.
 *
 * `minGain` is the percentage the improvement has to reach before the change goes into
 * the kernel. Anything smaller is not noise-proof and gets another attempt; anything
 * worse is discarded, because a self-improving loop that can also degrade is a loop that
 * eventually destroys the thing it is improving.
 */
export function judge(
  kernel: Measurement,
  candidate: Measurement,
  opts: { minGainPct?: number } = {},
): Verdict {
  const minGainPct = opts.minGainPct ?? 1;
  const reg = checkRegressions(kernel, candidate);
  if (!reg.ok) {
    return { kind: 'discard', delta: reg.delta, reason: reg.reason };
  }
  const { base, after, delta, pct } = reg;
  if (pct >= minGainPct) {
    return {
      kind: 'promote',
      delta,
      reason: `mejora del ${pct.toFixed(2)}% (${base} -> ${after}), por encima del ${minGainPct}% pedido.`,
    };
  }
  if (pct > 0) {
    return {
      kind: 'retry',
      delta,
      reason: `mejora solo del ${pct.toFixed(2)}%, por debajo del ${minGainPct}%. Otro intento con otro enfoque.`,
    };
  }
  return {
    kind: 'discard',
    delta,
    reason: `sin mejora (${base} -> ${after}). Se descarta para no bloquear el bucle.`,
  };
}

/**
 * Files an attempt may never touch, whatever the measured gain says.
 *
 * The loop rewrites the agent's own prompt and tools, so it is editing the thing that
 * decides what it is allowed to do. A change that widens its own permissions, moves money,
 * or reads the vault is not an improvement even if every test passes, so it is refused
 * before it is ever measured. This is the one place where the loop is not allowed to
 * argue with itself.
 */

export function touchesForbidden(files: readonly string[]): string[] {
  return files.filter(isProtectedPath);
}
