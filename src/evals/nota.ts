/**
 * Nota comparable de la suite de evals: un número entre 0 y 1 que se puede
 * poner al lado del de la semana pasada y que signifique lo mismo.
 *
 * Dos decisiones para que la comparación sea honesta:
 * 1. **Media por categoría, no por tarea.** Si memoria tiene 10 tareas y voz
 *    5, contar por tarea haría que memoria pesara el doble sin que nadie lo
 *    hubiera decidido. Cada categoría presente pesa lo mismo (o lo que digan
 *    los pesos explícitos), así añadir tareas a una categoría afina su nota
 *    sin inflar su peso en la global.
 * 2. **Huella de la suite.** La nota viaja con la versión y una huella de los
 *    (las tareas se pasan explícitas: este módulo no importa la batería, así
 *    la puerta local puede cargarlo desde src/ sin compilar).
 *    ids+categorías de las tareas. Si la batería cambia, la huella cambia y
 *    `compareScores()` lo dice: comparar notas de baterías distintas es
 *    comparar exámenes distintos, y hay que saberlo al mirar el delta.
 */

import { createHash } from 'node:crypto';
import type { EvalReport, EvalTask } from './harness.js';

/** Sube cuando la batería cambie de forma que rompa la comparación. */
export const EVAL_SUITE_VERSION = 2;

/** Huella corta de la batería: ids y categorías, ordenados. */
export function suiteFingerprint(tasks: readonly EvalTask[]): string {
  const lines = tasks.map((t) => `${t.category}:${t.id}`).sort();
  return createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex').slice(0, 12);
}

export interface EvalScore {
  /** Nota global 0..1, o null si no se evaluó ninguna tarea. */
  nota: number | null;
  /** Nota 0..1 por categoría presente en el informe. */
  porCategoria: Record<string, number>;
  suiteVersion: number;
  huella: string;
  total: number;
}

export function scoreReport(
  report: EvalReport,
  options: { weights?: Record<string, number>; tasks: readonly EvalTask[] },
): EvalScore {
  const porCategoria: Record<string, number> = {};
  let weighted = 0;
  let weightSum = 0;
  for (const [category, bucket] of Object.entries(report.byCategory)) {
    if (bucket.total === 0) continue;
    const rate = bucket.passed / bucket.total;
    porCategoria[category] = rate;
    const weight = options.weights?.[category] ?? 1;
    if (weight > 0) {
      weighted += rate * weight;
      weightSum += weight;
    }
  }
  return {
    nota: weightSum === 0 ? null : weighted / weightSum,
    porCategoria,
    suiteVersion: EVAL_SUITE_VERSION,
    huella: suiteFingerprint(options.tasks),
    total: report.passed + report.failed,
  };
}

export interface ScoreComparison {
  /** True solo si ambas notas salieron de la misma batería. */
  comparable: boolean;
  /** Nota nueva menos nota vieja; null si alguna no tiene nota. */
  delta: number | null;
  porCategoria: Record<string, number>;
}

export function compareScores(before: EvalScore, after: EvalScore): ScoreComparison {
  const porCategoria: Record<string, number> = {};
  for (const category of new Set([
    ...Object.keys(before.porCategoria),
    ...Object.keys(after.porCategoria),
  ])) {
    const a = before.porCategoria[category];
    const b = after.porCategoria[category];
    if (a !== undefined && b !== undefined) porCategoria[category] = b - a;
  }
  return {
    comparable: before.huella === after.huella && before.suiteVersion === after.suiteVersion,
    delta: before.nota === null || after.nota === null ? null : after.nota - before.nota,
    porCategoria,
  };
}

/** «0,83» como se escriben las notas aquí; sin nota, «sin nota». */
export function formatNota(nota: number | null): string {
  if (nota === null) return 'sin nota';
  return nota.toFixed(2).replace('.', ',');
}
