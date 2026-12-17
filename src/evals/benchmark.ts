/**
 * Nota benchmark reproducible de la batería de evals.
 *
 * La auditoría pone nota 0-1 por frente; la batería de evals solo contaba
 * aprobados. Esto convierte un EvalReport en una nota comparable entre
 * ejecuciones: media ponderada por categoría (seguridad pesa más que
 * perfil), cota inferior de Wilson para no vender un 3/3 como un 1,0, y un
 * JSON determinista (claves ordenadas, sin marcas de tiempo salvo que se
 * pidan) que se puede commitear y diffear. Comparar contra la base dice si
 * hubo regresión más allá de la tolerancia, no si «parece» que bajó.
 */
import type { EvalReport } from './harness.js';

/** Pesos por categoría; una categoría sin peso declarado pesa 1. */
export const PESOS_BENCHMARK: Readonly<Record<string, number>> = {
  seguridad: 3,
  memoria: 2,
  herramientas: 2,
  historial: 1,
  perfil: 1,
};

const redondear = (n: number): number => Math.round(n * 10_000) / 10_000;

/** Nota 0-1: media de categorías ponderada. Sin tareas, 0 (no un 1 vacío). */
export function notaBenchmark(
  report: EvalReport,
  pesos: Readonly<Record<string, number>> = PESOS_BENCHMARK,
): number {
  let suma = 0;
  let pesoTotal = 0;
  for (const [categoria, bucket] of Object.entries(report.byCategory)) {
    if (bucket.total === 0) continue;
    const peso = pesos[categoria] ?? 1;
    suma += peso * (bucket.passed / bucket.total);
    pesoTotal += peso;
  }
  return pesoTotal === 0 ? 0 : redondear(suma / pesoTotal);
}

/**
 * Cota inferior del intervalo de Wilson al 95 %: la nota honesta con pocas
 * tareas. 3/3 da ~0,44, no 1,0; 190/200 da ~0,91.
 */
export function wilsonInferior(passed: number, total: number): number {
  if (total <= 0) return 0;
  const z = 1.96;
  const p = passed / total;
  const denominador = 1 + (z * z) / total;
  const centro = p + (z * z) / (2 * total);
  const margen = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total);
  return redondear(Math.max(0, (centro - margen) / denominador));
}

export interface InformeBenchmark {
  nota: number;
  wilson95: number;
  passed: number;
  failed: number;
  total: number;
  porCategoria: Record<string, { passed: number; total: number; nota: number }>;
  fallos: string[];
  commit?: string;
}

/** Informe estructurado y estable: mismo report → mismo objeto, byte a byte. */
export function informeBenchmark(
  report: EvalReport,
  opciones: { commit?: string } = {},
): InformeBenchmark {
  const porCategoria: InformeBenchmark['porCategoria'] = {};
  for (const categoria of Object.keys(report.byCategory).sort()) {
    const bucket = report.byCategory[categoria] as { passed: number; total: number };
    porCategoria[categoria] = {
      passed: bucket.passed,
      total: bucket.total,
      nota: bucket.total === 0 ? 0 : redondear(bucket.passed / bucket.total),
    };
  }
  const total = report.passed + report.failed;
  return {
    nota: notaBenchmark(report),
    wilson95: wilsonInferior(report.passed, total),
    passed: report.passed,
    failed: report.failed,
    total,
    porCategoria,
    fallos: report.results
      .filter((r) => !r.ok)
      .map((r) => r.id)
      .sort(),
    ...(opciones.commit ? { commit: opciones.commit } : {}),
  };
}

/** JSON determinista del informe (para commitear como base y diffear). */
export function benchmarkJson(report: EvalReport, opciones: { commit?: string } = {}): string {
  return `${JSON.stringify(informeBenchmark(report, opciones), null, 2)}\n`;
}

export interface ComparacionBenchmark {
  notaActual: number;
  notaBase: number;
  delta: number;
  regresion: boolean;
  motivo: string;
}

/** Regresión = bajar más que la tolerancia (por defecto 2 puntos de nota). */
export function compararBenchmark(
  actual: EvalReport,
  base: EvalReport,
  tolerancia = 0.02,
): ComparacionBenchmark {
  const notaActual = notaBenchmark(actual);
  const notaBase = notaBenchmark(base);
  const delta = redondear(notaActual - notaBase);
  const regresion = delta < -tolerancia;
  return {
    notaActual,
    notaBase,
    delta,
    regresion,
    motivo: regresion
      ? `nota ${notaBase} → ${notaActual} (${delta}): regresión más allá de la tolerancia ${tolerancia}`
      : `nota ${notaBase} → ${notaActual} (${delta >= 0 ? '+' : ''}${delta}): sin regresión`,
  };
}
