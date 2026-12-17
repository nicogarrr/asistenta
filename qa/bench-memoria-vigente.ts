/**
 * node --import tsx qa/bench-memoria-vigente.ts
 * Latencia de la herramienta local, no del modelo. No usa notas reales,
 * embeddings, red ni cuentas. Casos de calidad: test/memory-validity.test.ts.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'pa-vigencia-'));
process.env.PA_STATE_DIR = dir;
process.env.PA_OBSIDIAN_VAULT = '';
try {
  const { MemoryStore } = await import('../src/memory.js');
  const { createMemoryTool } = await import('../src/tools/memory.js');
  const scope = 'telegram:prueba:71#main';
  for (const porTema of [false, true]) {
    const store = new MemoryStore(join(dir, porTema ? 'temas' : 'chat'), { porTema });
    for (let i = 0; i < 128; i++) {
      store.remember(scope, `Muestra de acuarela número ${i} para el catálogo`, {
        tema: 'pintura',
      });
    }
    const tool = createMemoryTool(store, () => scope);
    for (const [query, expected] of [
      ['acuarela', 10],
      ['', 128],
    ] as const) {
      const ms: number[] = [];
      for (let i = -5; i < 60; i++) {
        const start = performance.now();
        const result = await tool.execute('bench', { action: 'recall', query });
        const elapsed = performance.now() - start;
        if ((result.details as { count: number }).count !== expected) {
          throw new Error('Cambió el número de resultados del banco');
        }
        if (i >= 0) ms.push(elapsed);
      }
      ms.sort((a, b) => a - b);
      const quantile = (q: number) => ms[Math.ceil(q * ms.length) - 1]?.toFixed(3);
      console.log({
        porTema,
        expected,
        n: ms.length,
        p50_ms: quantile(0.5),
        p95_ms: quantile(0.95),
      });
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
