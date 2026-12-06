/**
 * Métricas del recall de memoria sobre un conjunto de preguntas con respuesta conocida.
 * Puras: no cargan el modelo. La batería real (qa/recall-bench, test/recall-bench.test.ts)
 * las alimenta con el ranking léxico y con el híbrido para medir cuánto aporta el semántico.
 */
export interface RecallQuery {
  id: string;
  class: string;
  q: string;
  /** Id del hecho que responde; null si la memoria NO tiene la respuesta. */
  target: string | null;
}

export interface ClassMetrics {
  n: number;
  /** Con respuesta: proporción en que el hecho correcto sale en las k primeras. */
  recallAt1: number;
  recallAt3: number;
  recallAt5: number;
  /** Rango recíproco medio (0 si no sale). */
  mrr: number;
  /** Sin respuesta: media de resultados devueltos y proporción de preguntas con alguno. */
  meanReturned: number;
  shareWithAny: number;
}

export type Ranking = Record<string, string[]>;

export function metricsByClass(
  queries: readonly RecallQuery[],
  ranking: Ranking,
): Record<string, ClassMetrics> {
  const out: Record<string, ClassMetrics> = {};
  const classes = [...new Set(queries.map((q) => q.class))];
  for (const cls of classes) {
    const qs = queries.filter((q) => q.class === cls);
    let r1 = 0;
    let r3 = 0;
    let r5 = 0;
    let rr = 0;
    let returned = 0;
    let any = 0;
    for (const q of qs) {
      const hits = ranking[q.id] ?? [];
      returned += hits.length;
      if (hits.length > 0) any++;
      if (q.target === null) continue;
      const pos = hits.indexOf(q.target);
      if (pos === 0) r1++;
      if (pos >= 0 && pos < 3) r3++;
      if (pos >= 0 && pos < 5) r5++;
      if (pos >= 0) rr += 1 / (pos + 1);
    }
    const n = qs.length;
    out[cls] = {
      n,
      recallAt1: n ? r1 / n : 0,
      recallAt3: n ? r3 / n : 0,
      recallAt5: n ? r5 / n : 0,
      mrr: n ? rr / n : 0,
      meanReturned: n ? returned / n : 0,
      shareWithAny: n ? any / n : 0,
    };
  }
  return out;
}
