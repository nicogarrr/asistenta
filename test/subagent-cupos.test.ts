import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { isRetryableSubagentError } from '../src/core/orchestrator.js';
import { type SubagentBudget, SubagentPool } from '../src/core/subagent.js';
import { createDelegateTool } from '../src/tools/delegate.js';

function pausa() {
  let continuar = () => {};
  const promesa = new Promise<void>((done) => {
    continuar = done;
  });
  return { promesa, continuar };
}

it.each([5, 8, 10])(
  'no sobrepasa el cupo con %s tareas, chats distintos ni cierres tardíos',
  async (solicitadas) => {
    // Capacidad de laboratorio. No cambia la configuración habitual del daemon.
    const limite = Math.min(solicitadas, 8);
    const cerrar = pausa();
    const chatA = new AbortController();
    const chatB = new AbortController();
    const iniciadas: string[] = [];
    let vivas = 0;
    let pico = 0;
    const pool = new SubagentPool(
      {
        run: async ({ task }) => {
          iniciadas.push(task);
          pico = Math.max(pico, ++vivas);
          if (task !== 'hueco') await cerrar.promesa;
          vivas--;
          return { text: 'respuesta tardía o confirmada por el doble', toolCalls: 0 };
        },
      },
      { maxConcurrent: limite },
    );
    try {
      const hijos = Array.from({ length: solicitadas }, (_, i) =>
        pool.spawn({
          task: String(i),
          owner: i % 2 ? 'chat-b' : 'chat-a',
          signal: i % 2 ? chatB.signal : chatA.signal,
        }),
      );
      await setImmediate();
      expect(pico).toBe(limite);
      expect(pool.load).toEqual({ active: limite, queued: solicitadas - limite });
      const primero = hijos[0];
      expect(pool.close(primero?.id ?? '', 'chat-b').ok).toBe(false);
      chatA.abort();
      await setImmediate();
      expect(
        pool.list('chat-b').every((e) => e.status === 'en-marcha' || e.status === 'en-cola'),
      ).toBe(true);
      expect(pool.load.active).toBe(limite);
      chatB.abort();
      const cancelados = await Promise.all(hijos.map((h) => h.result));
      expect(cancelados.every((r) => r.error?.includes('cancelada') && !r.text)).toBe(true);
      expect(vivas).toBe(limite);
      expect(pool.load).toEqual({ active: limite, queued: 0 });
      expect(pool.list().filter((e) => e.draining)).toHaveLength(limite);
      expect(pool.send(primero?.id ?? '', 'repite', 'chat-a')).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/cierre.*sin confirmar/),
      });
      const otro = createDelegateTool(pool, () => 0, { parentTools: () => [], owner: 'chat-b' });
      const parte = await otro.execute('consulta', { accion: 'parte' });
      const text = parte.content[0]?.type === 'text' ? parte.content[0].text : '';
      expect(text).toContain('en cancelación');
      const siguiente = await pool.run({ task: 'hueco', owner: 'chat-c' });
      expect(siguiente.error).toMatch(/sin capacidad/i);
      expect(isRetryableSubagentError(siguiente.error ?? '')).toBe(false);
      expect(iniciadas).toHaveLength(limite);
      cerrar.continuar();
      await setImmediate();
      expect(pool.load).toEqual({ active: 0, queued: 0 });
      expect(pool.list().filter((e) => e.draining)).toHaveLength(0);
      expect((await pool.run({ task: 'hueco' })).error).toBeUndefined();
      expect(pico).toBe(limite);
    } finally {
      cerrar.continuar();
    }
  },
);

it('la cola caduca con su propio reloj sin arrancar un hijo bloqueado por otro chat', async () => {
  vi.useFakeTimers();
  const cerrar = pausa();
  try {
    const started: string[] = [];
    const pool = new SubagentPool(
      {
        run: async ({ task }) => {
          started.push(task);
          await cerrar.promesa;
          return { text: task };
        },
      },
      { maxConcurrent: 1 },
    );
    const primero = pool.run({ task: 'ocupado', owner: 'chat1' });
    const segundo = pool.run({ task: 'caduca', owner: 'chat2', timeoutMs: 40 });
    await vi.advanceTimersByTimeAsync(41);
    const primerTurno = await Promise.race([segundo, setImmediate().then(() => null)]);
    expect(primerTurno?.error).toMatch(/agotado.*cola/i);
    expect(started).toEqual(['ocupado']);
    expect(pool.load).toEqual({ active: 1, queued: 0 });
    cerrar.continuar();
    await primero;
    await segundo;
    expect(started).toEqual(['ocupado']);
  } finally {
    cerrar.continuar();
    vi.useRealTimers();
  }
});

it('si sale de la cola, solo dispone del tiempo que quedaba', async () => {
  vi.useFakeTimers();
  const cerrar = pausa();
  const segundoCierra = pausa();
  try {
    let secondSignal: AbortSignal | undefined;
    const pool = new SubagentPool(
      {
        run: async ({ task, budget }) => {
          if (task === 'primero') await cerrar.promesa;
          else {
            secondSignal = (budget as SubagentBudget).signal;
            await segundoCierra.promesa;
          }
          return { text: task };
        },
      },
      { maxConcurrent: 1 },
    );
    const primero = pool.run({ task: 'primero' });
    const segundo = pool.spawn({ task: 'segundo', timeoutMs: 75 });
    await vi.advanceTimersByTimeAsync(50);
    cerrar.continuar();
    await primero;
    await vi.advanceTimersByTimeAsync(26);
    expect(secondSignal?.aborted).toBe(true);
    expect((await segundo.result).text).toBe('');
    expect(pool.get(segundo.id)?.draining).toBe(true);
    segundoCierra.continuar();
    await vi.advanceTimersByTimeAsync(0);
    expect(pool.load.active).toBe(0);
  } finally {
    cerrar.continuar();
    segundoCierra.continuar();
    await vi.advanceTimersByTimeAsync(100);
    vi.useRealTimers();
  }
});
