/**
 * node --import tsx qa/recall-bench/context.ts
 *
 * Mide el camino de memoria sin LLM, sin descargar modelos y sin abrir el
 * estado del usuario. Separa el tiempo de construir el índice en memoria
 * de las lecturas sobre ficheros de temas. Las latencias son orientativas.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ranking, RecallQuery } from '../../src/memory/recall-metrics.js';
import type { MemoryEntry } from '../../src/memory.js';

const day = '2026-12-13';
const dir = mkdtempSync(join(tmpdir(), 'pa-context-bench-'));
process.env.PA_STATE_DIR = dir;

function fact(id: string, text: string, tags: string[] = []): MemoryEntry {
  return { id, date: day, text, tags, supersedes: [], supersededBy: null };
}

function profile(run: () => unknown) {
  for (let i = 0; i < 3; i++) run();
  const ms = Array.from({ length: 21 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  }).sort((a, b) => a - b);
  return { medianMs: Number(ms[10]?.toFixed(3)), p95Ms: Number(ms[19]?.toFixed(3)) };
}

async function benchmark() {
  const { MemoryStore, serializeEntry, scoreEntry } = await import('../../src/memory.js');
  const { renderMemoryContext } = await import('../../src/memory/context.js');
  const { metricsByClass } = await import('../../src/memory/recall-metrics.js');
  const data = JSON.parse(readFileSync(new URL('./dataset.json', import.meta.url), 'utf8')) as {
    facts: Array<Pick<MemoryEntry, 'id' | 'text' | 'tags'>>;
    queries: RecallQuery[];
  };
  const samples = data.facts.map(({ id, text, tags }) => fact(id, text, tags));
  // El bloque volátil omite los dos últimos hechos si ya van enteros en el
  // núcleo estable. Fijarlos con dos notas ajenas evita penalizar ese ahorro.
  const fillers = [fact('n1', 'Apunte neutro'), fact('n2', 'Apunte neutro')];
  const probe = (facts: MemoryEntry[], queries: RecallQuery[]) => {
    const lexical: Ranking = {};
    const selective: Ranking = {};
    for (const { id, q } of queries) {
      lexical[id] = facts
        .map((e, i) => ({ id: e.id, score: scoreEntry(e, q), i }))
        .filter((hit) => hit.score > 0)
        .sort((a, b) => b.score - a.score || b.i - a.i)
        .slice(0, 10)
        .map((hit) => hit.id);
      const body = renderMemoryContext([...facts, ...fillers], day, {
        selective: true,
        query: q,
      })?.relevantBody;
      selective[id] = Array.from((body ?? '').matchAll(/^- \[([^\]]+)\]/gm), (m) => m[1] ?? '');
    }
    return {
      lexical: metricsByClass(queries, lexical),
      selective: metricsByClass(queries, selective),
    };
  };
  const challenge = [
    fact('ana', 'Ana llega el lunes'),
    fact('iva', 'El IVA ya está incluido'),
    fact('itv', 'La ITV vence en julio'),
    fact('tv', 'El mando está junto a la TV'),
    fact('rio', 'Las llaves se quedaron junto al río'),
    fact('precio', 'El abono cuesta 43 euros'),
    fact('codigo', 'La línea de vuelta es la 950'),
    fact('tren', 'El tren sale de Chamartín'),
    fact('musica', 'Las canciones están en el disco externo'),
    fact('luz', 'La luz del pasillo funciona con un sensor'),
    fact('paso', 'La reunión anual se hace en abril'),
    fact('pan', 'La masa reposa una noche', ['pan']),
    fact('d1', 'Mañana la profesora avisará del horario de 1950 a 2043'),
    fact('d2', 'Las alternativas al coche ayudan al medio ambiente'),
    fact('d3', 'Quiero ir a la feria de artesanía en marzo'),
    fact('d4', 'Los campeonatos de natación son los martes'),
    fact('d5', 'Las videoconsolas están en reparación'),
    fact('d6', 'La mudanza será en primavera'),
    fact('d7', 'La casa tiene una chimenea'),
    fact('d8', 'Las zapatillas tienen la suela gastada'),
  ];
  const cases: Array<[string, string | null]> = [
    ['¿Y Ana?', 'ana'],
    ['IVA', 'iva'],
    ['¿Cuándo es la ITV?', 'itv'],
    ['¿Y la TV?', 'tv'],
    ['rio', 'rio'],
    ['43', 'precio'],
    ['950', 'codigo'],
    ['trenes', 'tren'],
    ['canción', 'musica'],
    ['luces', 'luz'],
    ['reuniones', 'paso'],
    ['pan', 'pan'],
    ['mar', null],
    ['sol', null],
    ['pato', null],
    ['cine', null],
    ['195', null],
    ['pilla', null],
  ];
  const size = [64, 256, 512];
  const render = size.map((count) => {
    const entries = Array.from({ length: count }, (_, i) =>
      fact(`a${i}`, `Apunte ${i} sobre la revisión anual de la bicicleta y el próximo viaje.`, [
        'ocio',
      ]),
    );
    return {
      count,
      ...profile(() =>
        renderMemoryContext(entries, day, { selective: true, query: 'revisión de la bicicleta' }),
      ),
    };
  });
  const store = new MemoryStore(join(dir, 'memory'), { porTema: true });
  const scopes = Array.from({ length: 8 }, (_, i) => `local#tema${i}`);
  for (let i = 0; i < 8; i++) {
    const lines = scopes.flatMap((scope, j) =>
      samples.slice(0, 8).map((e) => serializeEntry({ ...e, id: `t${i}s${j}${e.id}` }, scope)),
    );
    writeFileSync(join(store.dir, `tema${i}.md`), lines.join('\n'), 'utf8');
  }
  if (store.allIn(scopes).length !== 512) throw new Error('Corpus de temas incompleto');
  return {
    node: process.version,
    corpus: probe(samples, data.queries),
    challenge: probe(
      challenge,
      cases.map(([q, target], i) => ({
        id: `q${i}`,
        q,
        target,
        class: target ? 'con_respuesta' : 'sin_respuesta',
      })),
    ),
    render,
    read: {
      topics: 8,
      scopes: scopes.length,
      count: 512,
      allIn: profile(() => store.allIn(scopes)),
      recallIn: profile(() => store.recallIn(scopes, '¿Cuánto cuesta el alquiler?')),
    },
  };
}

try {
  console.log(JSON.stringify(await benchmark(), null, 2));
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
