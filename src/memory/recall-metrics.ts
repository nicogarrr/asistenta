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

/**
 * Telemetría de recall en producción (#2459): un evento por recall que corre
 * en el daemon, sin el texto de la consulta (una pregunta puede llevar datos
 * personales) y sin el contenido de los aciertos: solo forma, latencia y
 * conteos. La agrega `summarizeRecallEvents`; la escribe
 * `src/memory/recall-telemetry.ts` en `<estado>/recall-metrics/`.
 */
export type RecallSource = 'memory' | 'documents' | 'sessions' | 'context';
export type RecallMode = 'lexical' | 'hybrid';

/** Tope del recall transversal al dueño (P1-13): como mucho 3 aciertos de
 * fuera de los ámbitos propios del chat, siempre marcados como tales. */
export const CROSS_SCOPE_MAX = 3;

export interface RecallEvent {
  /** ISO 8601, cuándo corrió el recall. */
  ts: string;
  source: RecallSource;
  mode: RecallMode;
  /** Latencia de pared en ms (redondeada por quien registra). */
  ms: number;
  /** Aciertos mostrados. */
  returned: number;
  /** Se intentó el semántico pero contestó el léxico (modelo aún sin cargar, fallo). */
  fallback: boolean;
  /** Aciertos de fuera de los ámbitos propios del chat (solo el dueño, con tope). */
  crossScope: number;
  /**
   * Solo fuente `context` (inyección automática de memoria en cada turno):
   * entradas activas que el tope de contexto dejó fuera. Es la presión del
   * tope: si crece, la memoria existe pero no llega al modelo.
   */
  hiddenByCap?: number;
}

export interface RecallSourceSummary {
  n: number;
  meanMs: number;
  meanReturned: number;
  /** Proporción de recalls con al menos un acierto. */
  shareWithAny: number;
  /** Proporción de recalls híbridos que cayeron al léxico. */
  fallbackShare: number;
  meanCrossScope: number;
  /** Media de entradas ocultas por el tope (solo fuente `context`; 0 en el resto). */
  meanHiddenByCap: number;
}

export interface RecallSummary {
  from: string;
  to: string;
  total: number;
  bySource: Partial<Record<RecallSource, RecallSourceSummary>>;
}

function mean2(values: number[]): number {
  if (values.length === 0) return 0;
  return Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100;
}

/** Agregado operativo por fuente: lo que lee el volcado semanal. Sin objetivo
 * conocido no hay recall@k: lo que se mide es latencia, cobertura (¿devuelve
 * algo?) y cuánto cae el semántico al léxico. */
export function summarizeRecallEvents(events: readonly RecallEvent[]): RecallSummary {
  const bySource: Partial<Record<RecallSource, RecallSourceSummary>> = {};
  const stamps = events.map((e) => e.ts).sort();
  for (const source of ['memory', 'documents', 'sessions', 'context'] as const) {
    const rows = events.filter((e) => e.source === source);
    if (rows.length === 0) continue;
    const hybrid = rows.filter((e) => e.mode === 'hybrid');
    bySource[source] = {
      n: rows.length,
      meanMs: mean2(rows.map((e) => e.ms)),
      meanReturned: mean2(rows.map((e) => e.returned)),
      shareWithAny: mean2(rows.map((e) => (e.returned > 0 ? 1 : 0))),
      fallbackShare: hybrid.length === 0 ? 0 : mean2(hybrid.map((e) => (e.fallback ? 1 : 0))),
      meanCrossScope: mean2(rows.map((e) => e.crossScope)),
      meanHiddenByCap: mean2(rows.map((e) => e.hiddenByCap ?? 0)),
    };
  }
  return {
    from: stamps[0] ?? '',
    to: stamps[stamps.length - 1] ?? '',
    total: events.length,
    bySource,
  };
}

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
