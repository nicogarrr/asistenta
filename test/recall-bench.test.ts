import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { metricsByClass, type RecallQuery } from '../src/memory/recall-metrics.js';
import { createLocalEmbedder, hybridRank } from '../src/memory/semantic.js';
import { type MemoryEntry, scoreEntry } from '../src/memory.js';

interface Fact {
  id: string;
  text: string;
  tags: string[];
}
const data = JSON.parse(readFileSync('qa/recall-bench/dataset.json', 'utf8')) as {
  facts: Fact[];
  queries: RecallQuery[];
};
const entries = data.facts.map(
  (f, i) =>
    ({
      id: f.id,
      date: '2026-01-01',
      text: f.text,
      tags: f.tags,
      supersedes: [],
      supersededBy: null,
      _i: i,
    }) as unknown as MemoryEntry,
);

/** El ranking léxico de hoy: scoreEntry > 0, empate al más reciente (índice mayor), tope 10. */
function lexicalRanking(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const q of data.queries) {
    out[q.id] = entries
      .map((e, index) => ({ e, index, score: scoreEntry(e, q.q) }))
      .filter((h) => h.score > 0)
      .sort((a, b) => b.score - a.score || b.index - a.index)
      .slice(0, 10)
      .map((h) => h.e.id);
  }
  return out;
}

describe('batería de recall: datos y métricas', () => {
  it('cada pregunta con respuesta apunta a un hecho que existe, y los ids no se repiten', () => {
    const ids = new Set(data.facts.map((f) => f.id));
    expect(ids.size).toBe(data.facts.length);
    expect(new Set(data.queries.map((q) => q.id)).size).toBe(data.queries.length);
    for (const q of data.queries) if (q.target !== null) expect(ids.has(q.target)).toBe(true);
  });

  it('hay preguntas literales, paráfrasis y sin respuesta', () => {
    const by = (c: string) => data.queries.filter((q) => q.class === c).length;
    expect(by('literal')).toBeGreaterThanOrEqual(10);
    expect(by('parafrasis')).toBeGreaterThanOrEqual(25);
    expect(by('sin_respuesta')).toBeGreaterThanOrEqual(5);
  });

  it('las métricas cuentan bien: rango, recall@k y devueltos en preguntas sin respuesta', () => {
    const qs: RecallQuery[] = [
      { id: 'a', class: 'c', q: '', target: 'x' },
      { id: 'b', class: 'c', q: '', target: 'x' },
      { id: 'c', class: 'c', q: '', target: 'x' },
      { id: 'f', class: 'c', q: '', target: 'x' },
      { id: 'g', class: 'c', q: '', target: 'x' },
      { id: 'd', class: 'n', q: '', target: null },
      { id: 'e', class: 'n', q: '', target: null },
    ];
    const m = metricsByClass(qs, {
      a: ['x'], // posición 1
      b: ['y', 'z', 'x'], // posición 3: cuenta en @3
      c: ['y'], // no sale
      f: ['y', 'z', 'w', 'x'], // posición 4: fuera de @3, dentro de @5
      g: ['y', 'z', 'w', 'v', 'u', 'x'], // posición 6: fuera de @5
      d: ['y', 'z'],
      e: [],
    });
    expect(m.c).toMatchObject({ n: 5, recallAt1: 1 / 5, recallAt3: 2 / 5, recallAt5: 3 / 5 });
    expect(m.c?.mrr).toBeCloseTo((1 + 1 / 3 + 1 / 4 + 1 / 6) / 5);
    expect(m.n).toMatchObject({ meanReturned: 1, shareWithAny: 0.5 });
  });
});

describe('batería de recall: léxico sin palabras vacías (offline)', () => {
  it('una pregunta sin respuesta ya no arrastra notas por «de», «el» o «la»', () => {
    const m = metricsByClass(data.queries, lexicalRanking());
    // Antes: 8.8 de 10 notas devueltas de media y 100 % de preguntas con algo.
    expect(m.sin_respuesta?.meanReturned ?? 99).toBeLessThanOrEqual(1);
    expect(m.sin_respuesta?.shareWithAny ?? 1).toBeLessThanOrEqual(0.5);
    // Lo literal no se pierde.
    expect(m.literal?.recallAt3).toBe(1);
  });
});

const real = process.env.PA_TEST_SEMANTIC === '1' ? describe : describe.skip;
real('recall semántico REAL (modelo local, PA_TEST_SEMANTIC=1)', () => {
  it('mide léxico vs híbrido y exige que el híbrido no empeore lo literal y mejore las paráfrasis', async () => {
    const embedder = createLocalEmbedder(process.env.PA_MODELS_DIR ?? '/tmp/pa-models');
    const lex = lexicalRanking();
    const hyb: Record<string, string[]> = {};
    for (const q of data.queries) {
      const hits = await hybridRank({
        query: q.q,
        items: entries,
        text: (e) => `${e.text} ${e.tags.join(' ')}`,
        lexical: scoreEntry,
        embedder,
        limit: 10,
      });
      hyb[q.id] = hits.map((e) => e.id);
    }
    const mLex = metricsByClass(data.queries, lex);
    const mHyb = metricsByClass(data.queries, hyb);
    const report = {
      facts: data.facts.length,
      queries: data.queries.length,
      lexical: mLex,
      hybrid: mHyb,
    };
    const outPath = process.env.PA_RECALL_OUT;
    if (outPath) {
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(join(outPath), JSON.stringify(report, null, 2));
    }
    console.log(JSON.stringify(report, null, 2));
    // Lo literal no puede empeorar con el semántico encendido.
    expect(mHyb.literal?.recallAt3 ?? 0).toBeGreaterThanOrEqual(mLex.literal?.recallAt3 ?? 0);
    // Las paráfrasis son para lo que existe.
    expect(mHyb.parafrasis?.recallAt3 ?? 0).toBeGreaterThan(mLex.parafrasis?.recallAt3 ?? 0);
  }, 300_000);
});
