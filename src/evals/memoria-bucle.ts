/**
 * Eval reproducible del bucle de memoria: aprender → aplicar, recall por
 * relevancia entre superficies y gobierno de instintos.
 *
 * Por qué existe: la auditoría de memoria (0,70) encontró las piezas
 * cableadas pero sin una puerta que mida el bucle entero con números.
 * `test/recall-bench.test.ts` mide el ranking léxico/semántico sobre un
 * dataset, y `src/evals/battery.ts` mide respuestas de un agente vivo;
 * ninguna de las dos comprueba que lo aprendido en una superficie se
 * aplique en la siguiente, que una corrección sustituya a lo anterior o
 * que el dueño pueda gobernar (ver, promover, penalizar, olvidar) lo que
 * el agente da por hecho. Esta eval lo hace offline y determinista:
 * cada caso ejercita los componentes reales (MemoryStore, reglas
 * aprendidas, render de contexto, InstinctStore, lecciones) en
 * directorios temporales, sin modelo ni red, así que corre en CI y un
 * número que baja es una regresión, no ruido de un LLM.
 *
 * Este módulo es solo la puntuación: tipos, agregado por dimensión y
 * por superficie, umbrales y formato del informe. Los casos viven en
 * `test/memoria-bucle-evals.test.ts`, que es quien toca disco.
 */

export type MemoriaDimension =
  | 'aprender-aplicar'
  | 'recall-relevancia'
  | 'instintos-gobierno'
  | 'superficies';

/** Superficie donde se aprende o donde se aplica lo aprendido. */
export type MemoriaSuperficie = 'telegram' | 'panel' | 'hilo' | 'grupo' | 'local';

export interface MemoriaEvalCase {
  id: string;
  dimension: MemoriaDimension;
  superficie: MemoriaSuperficie;
  /** Qué comportamiento del bucle debería cumplirse, en una frase. */
  descripcion: string;
  run: () => { ok: boolean; detail?: string } | Promise<{ ok: boolean; detail?: string }>;
}

export interface MemoriaEvalResult {
  id: string;
  dimension: MemoriaDimension;
  superficie: MemoriaSuperficie;
  ok: boolean;
  detail?: string;
}

export interface MemoriaEvalBucket {
  passed: number;
  total: number;
  /** passed/total; 0 si no hay casos (una dimensión vacía no aprueba). */
  rate: number;
}

export interface MemoriaEvalReport {
  passed: number;
  failed: number;
  total: number;
  rate: number;
  results: MemoriaEvalResult[];
  byDimension: Record<string, MemoriaEvalBucket>;
  bySuperficie: Record<string, MemoriaEvalBucket>;
}

export interface MemoriaEvalThresholds {
  global?: number;
  byDimension?: Partial<Record<MemoriaDimension, number>>;
}

/**
 * Puerta por defecto. No es 1,0 global a propósito: la eval debe poder
 * crecer con casos de huecos conocidos sin ponerse roja entera, pero
 * ninguna dimensión puede caer por debajo de 0,8 ni el conjunto de
 * 0,9 sin que CI lo diga. Subir estos números cuando la eval crezca
 * es parte de cerrar el hueco, no un trámite.
 */
export const MEMORIA_EVAL_THRESHOLDS: MemoriaEvalThresholds = {
  global: 0.9,
  byDimension: {
    'aprender-aplicar': 0.8,
    'recall-relevancia': 0.8,
    'instintos-gobierno': 0.8,
    superficies: 0.8,
  },
};

function bucket(passed: number, total: number): MemoriaEvalBucket {
  return { passed, total, rate: total === 0 ? 0 : passed / total };
}

function aggregate(
  results: readonly MemoriaEvalResult[],
  key: 'dimension' | 'superficie',
): Record<string, MemoriaEvalBucket> {
  const counts = new Map<string, { passed: number; total: number }>();
  for (const r of results) {
    const name = r[key];
    const entry = counts.get(name) ?? { passed: 0, total: 0 };
    entry.total += 1;
    if (r.ok) entry.passed += 1;
    counts.set(name, entry);
  }
  const out: Record<string, MemoriaEvalBucket> = {};
  for (const name of [...counts.keys()].sort()) {
    const entry = counts.get(name) as { passed: number; total: number };
    out[name] = bucket(entry.passed, entry.total);
  }
  return out;
}

/**
 * Corre los casos en orden (determinista: el informe es comparable
 * entre rondas) y agrega. Un caso que lanza cuenta como fallido con
 * el error en `detail` y no detiene el resto: la eval mide el bucle,
 * no se rompe con él.
 */
export async function runMemoriaEval(
  cases: readonly MemoriaEvalCase[],
): Promise<MemoriaEvalReport> {
  const results: MemoriaEvalResult[] = [];
  for (const c of cases) {
    let ok = false;
    let detail: string | undefined;
    try {
      const verdict = await c.run();
      if (!verdict || typeof verdict.ok !== 'boolean') {
        throw new Error('el caso no devolvió { ok: boolean }');
      }
      ok = verdict.ok;
      detail = verdict.detail;
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
    const result: MemoriaEvalResult = {
      id: c.id,
      dimension: c.dimension,
      superficie: c.superficie,
      ok,
    };
    if (detail !== undefined) result.detail = detail;
    results.push(result);
  }
  const passed = results.filter((r) => r.ok).length;
  return {
    passed,
    failed: results.length - passed,
    total: results.length,
    rate: results.length === 0 ? 0 : passed / results.length,
    results,
    byDimension: aggregate(results, 'dimension'),
    bySuperficie: aggregate(results, 'superficie'),
  };
}

/** Fallos de umbral en texto; vacío = puerta verde. */
export function assertMemoriaThresholds(
  report: MemoriaEvalReport,
  thresholds: MemoriaEvalThresholds = MEMORIA_EVAL_THRESHOLDS,
): string[] {
  const failures: string[] = [];
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  if (thresholds.global !== undefined) {
    if (report.total === 0) {
      failures.push(`global: sin casos evaluados (mínimo ${pct(thresholds.global)})`);
    } else if (report.rate < thresholds.global) {
      failures.push(
        `global: ${report.passed}/${report.total} (${pct(report.rate)}) por debajo del mínimo ${pct(thresholds.global)}`,
      );
    }
  }
  for (const [dimension, min] of Object.entries(thresholds.byDimension ?? {})) {
    if (min === undefined) continue;
    const b = report.byDimension[dimension];
    if (!b || b.total === 0) {
      failures.push(`${dimension}: sin casos evaluados (mínimo ${pct(min)})`);
    } else if (b.rate < min) {
      failures.push(
        `${dimension}: ${b.passed}/${b.total} (${pct(b.rate)}) por debajo del mínimo ${pct(min)}`,
      );
    }
  }
  return failures;
}

/** Informe en texto plano con los números por dimensión y superficie. */
export function formatMemoriaEvalReport(report: MemoriaEvalReport): string {
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const lines = [`memoria-bucle: ${report.passed}/${report.total} (${pct(report.rate)})`];
  for (const [name, b] of Object.entries(report.byDimension)) {
    lines.push(`  ${name}: ${b.passed}/${b.total} (${pct(b.rate)})`);
  }
  for (const [name, b] of Object.entries(report.bySuperficie)) {
    lines.push(`  superficie ${name}: ${b.passed}/${b.total} (${pct(b.rate)})`);
  }
  for (const r of report.results) {
    if (!r.ok) lines.push(`  FALLO ${r.id}${r.detail ? `: ${r.detail}` : ''}`);
  }
  return lines.join('\n');
}
