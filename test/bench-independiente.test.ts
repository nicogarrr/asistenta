import { expect, it } from 'vitest';
import { evaluarIndependiente, solapesConDesarrollo } from '../qa/bench-independiente.js';

// La batería independiente es una medición, no una puerta: sus fallos son
// hallazgos que se documentan en docs/benchmark-agente.md, así que aquí solo
// se fija su forma (120 casos, ids únicos, sin solape con desarrollo). Si se
// arregla un hallazgo, la mejora se ve ejecutando `npm run bench:independiente`;
// no se re-etiquetan casos para que pase.
it('benchmark independiente · 120 casos sin solape con las baterías de desarrollo', async () => {
  const categorias = await evaluarIndependiente();
  const casos = Object.values(categorias).flat();
  expect(casos).toHaveLength(120);
  expect(new Set(casos.map((c) => c.id)).size).toBe(120);
  for (const lista of Object.values(categorias)) expect(lista.length).toBeGreaterThan(0);
  expect(solapesConDesarrollo()).toEqual([]);
});
