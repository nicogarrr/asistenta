import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryStore } from '../src/memory.js';
import { createMemoryTool } from '../src/tools/memory.js';

/**
 * Parada segura de memoria: un remember/update/forget que entra tras cerrarse el
 * turno es un efecto que ya nadie pidió (caso demostrado: un remember completado
 * después del cierre). Las lecturas siguen permitidas, como la captura en computer.
 */

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-memory-abort-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('memory · parada segura', () => {
  it('un remember que llega ya abortado no escribe nada', async () => {
    const store = new MemoryStore(dir);
    const tool = createMemoryTool(store, () => 's');
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(
      tool.execute('id', { action: 'remember', text: 'prefiere té' } as never, ctrl.signal),
    ).rejects.toThrow(/cancelada/);
    expect(store.recall('s', 'té', 3)).toEqual([]);
  });

  it('las lecturas sí se permiten con el turno parado', async () => {
    const store = new MemoryStore(dir);
    store.remember('s', 'prefiere té');
    const tool = createMemoryTool(store, () => 's');
    const ctrl = new AbortController();
    ctrl.abort();
    const r = await tool.execute('id', { action: 'recall', query: 'té' } as never, ctrl.signal);
    const text = (r.content[0] as { text: string }).text;
    expect(text).toMatch(/té/);
  });

  it('sin parada, remember escribe como siempre', async () => {
    const store = new MemoryStore(dir);
    const tool = createMemoryTool(store, () => 's');
    const r = await tool.execute('id', { action: 'remember', text: 'prefiere té' } as never);
    const text = (r.content[0] as { text: string }).text;
    expect(text).toMatch(/Recordado/);
    expect(store.recall('s', 'té', 3).length).toBe(1);
  });
});
