import { describe, expect, it } from 'vitest';
import { SubagentPool } from '../src/core/subagent.js';
import { createDelegateTool, parteText } from '../src/tools/delegate.js';

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('delegate accion=parte (partes multiagente)', () => {
  it('parte de todos: cabecera con cuentas y siguiente paso por hijo', async () => {
    let liberar = () => {};
    const puerta = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const pool = new SubagentPool({
      run: async ({ task }) => {
        if (task.includes('lenta')) await puerta;
        return { text: `hecho: ${task}`, toolCalls: 3 };
      },
    });
    const lenta = pool.run({ task: 'tarea lenta', label: 'lenta', parentDepth: 0, owner: 'chat1' });
    await pool.run({ task: 'tarea rápida', label: 'rápida', parentDepth: 0, owner: 'chat1' });
    await flush();

    const { texto, partes } = parteText(pool, 'chat1');
    expect(texto).toContain('1 en marcha/en cola, 1 hechos, 0 con fallo');
    expect(partes).toHaveLength(2);
    const enMarcha = partes.find((p) => p.etiqueta === 'lenta');
    expect(enMarcha).toMatchObject({ estado: 'en-marcha' });
    expect(enMarcha?.siguiente).toContain('sin sondear');
    const hecha = partes.find((p) => p.etiqueta === 'rápida');
    expect(hecha).toMatchObject({ estado: 'hecho', presupuesto: { usadas: 3 } });
    expect(hecha?.resultado).toContain('hecho: tarea rápida');
    // Otro dueño no ve estos partes.
    expect(parteText(pool, 'otro-chat').partes).toEqual([]);

    liberar();
    await lenta;
  });

  it('parte con id desconocido lo dice sin inventar; la tool lo expone en details', async () => {
    const pool = new SubagentPool({ run: async () => ({ text: 'ok', toolCalls: 1 }) });
    await pool.run({ task: 'una', label: 'una', parentDepth: 0, owner: 'chat1' });
    const tool = createDelegateTool(pool, () => 0, {
      parentTools: () => [],
      owner: 'chat1',
    });
    const parte = await tool.execute('t1', { accion: 'parte' }, undefined);
    expect(parte.content[0]).toMatchObject({ type: 'text' });
    expect((parte.content[0] as { text: string }).text).toContain(
      'Parte de subagentes: 0 en marcha',
    );
    expect(parte.details.partes).toHaveLength(1);
    expect(parte.details.partes?.[0]).toMatchObject({ etiqueta: 'una', estado: 'hecho' });

    const desconocido = await tool.execute('t2', { accion: 'parte', id: 'no-existe' }, undefined);
    expect((desconocido.content[0] as { text: string }).text).toContain('No hay ningún subagente');
    expect(desconocido.details.partes).toEqual([]);

    const lista = await tool.execute('t3', { accion: 'listar' }, undefined);
    expect(lista.details.partes).toHaveLength(1);
  });
});
