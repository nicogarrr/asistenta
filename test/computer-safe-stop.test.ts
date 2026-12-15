import { describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { parseMap } from '../src/screen/ui-map.js';
import {
  type ActionGate,
  type BatchItemResult,
  createComputerTool,
  type ScreenBackend,
} from '../src/tools/computer.js';

/**
 * Parada segura: /stop aborta la ejecución del agente, pero un `batch` ya en marcha
 * seguía haciendo clic y tecleando todos sus pasos. Ahora mira la señal antes de
 * cada paso: el que está en curso termina y ninguno nuevo empieza.
 */

function backendWith(onKey?: (key: string) => void) {
  const calls: string[] = [];
  const backend: ScreenBackend = {
    screenshot: async () => ({
      image: Buffer.from('f'),
      mimeType: 'image/jpeg',
      width: 100,
      height: 100,
      nativeWidth: 100,
      nativeHeight: 100,
    }),
    click: async (x, y) => {
      calls.push(`click:${x},${y}`);
    },
    move: async () => {},
    drag: async () => {},
    type: async (t) => {
      calls.push(`type:${t}`);
    },
    key: async (k) => {
      calls.push(`key:${k}`);
      onKey?.(k);
    },
    screenSize: async () => ({ width: 100, height: 100 }),
  };
  return { backend, calls };
}

const allow: ActionGate = () => ({ verdict: 'allow', reason: '' });
const config = { verifyActions: false } as Config;

describe('computer · parada segura', () => {
  it('un batch se corta en cuanto se aborta la ejecución', async () => {
    const ctrl = new AbortController();
    const { backend, calls } = backendWith((k) => {
      if (k === 'b') ctrl.abort();
    });
    const tool = createComputerTool(config, backend, allow);
    const r = await tool.execute(
      't',
      {
        action: 'batch',
        actions: [
          { action: 'key', key: 'a' },
          { action: 'key', key: 'b' },
          { action: 'key', key: 'c' },
          { action: 'type', text: 'no' },
        ],
      },
      ctrl.signal,
    );
    expect(calls).toEqual(['key:a', 'key:b']);
    const results = (r.details as { results: BatchItemResult[] }).results;
    expect(results.map((x) => x.ok)).toEqual([true, true, false, false]);
    expect(results[2]?.error).toMatch(/cancelada/);
    const text = r.content[0]?.type === 'text' ? r.content[0].text : '';
    expect(text).toMatch(/2 ok, 2 sin ejecutar/);
  });

  it.each(['gate', 'captura previa'])(
    'no empieza el paso si se aborta durante %s',
    async (punto) => {
      const ctrl = new AbortController();
      const { backend, calls } = backendWith();
      const screenshot = backend.screenshot.bind(backend);
      let captures = 0;
      backend.screenshot = async (...args) => {
        captures += 1;
        const frame = await screenshot(...args);
        if (punto === 'captura previa') ctrl.abort();
        return frame;
      };
      const gate: ActionGate = async (call) => {
        await Promise.resolve();
        if (punto === 'gate') ctrl.abort();
        return allow(call);
      };
      const tool = createComputerTool(
        { ...config, verifyActions: true, verifySettleMs: 0 },
        backend,
        gate,
      );
      const r = await tool.execute(
        't',
        {
          action: 'batch',
          actions: [
            { action: 'key', key: 'a' },
            { action: 'key', key: 'b' },
          ],
        },
        ctrl.signal,
      );
      expect(calls).toEqual([]);
      // Si el permiso llega tras /stop no se inicia ninguna captura; si /stop
      // llega durante la captura previa, termina esa captura y no empieza otra.
      expect(captures).toBe(punto === 'gate' ? 0 : 1);
      const { results, verified } = r.details as { results: BatchItemResult[]; verified: unknown };
      expect(results).toHaveLength(2);
      expect(results.every((item) => !item.ok && item.error?.includes('cancelada'))).toBe(true);
      expect(verified).toBeNull();
    },
  );

  it('un batch que llega ya abortado no ejecuta nada', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const { backend, calls } = backendWith();
    const tool = createComputerTool(config, backend, allow);
    await tool.execute(
      't',
      { action: 'batch', actions: [{ action: 'click', x: 1, y: 1 }] },
      ctrl.signal,
    );
    expect(calls).toEqual([]);
  });

  it('una acción suelta tras la parada no toca ratón ni teclado; una captura sí se permite', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const { backend, calls } = backendWith();
    const tool = createComputerTool(config, backend, allow);
    await expect(tool.execute('t', { action: 'key', key: 'enter' }, ctrl.signal)).rejects.toThrow(
      /cancelada/,
    );
    await expect(tool.execute('t', { action: 'click', x: 1, y: 1 }, ctrl.signal)).rejects.toThrow(
      /cancelada/,
    );
    await tool.execute('s', { action: 'screenshot' }, ctrl.signal);
    expect(calls).toEqual([]);
  });

  it('sin señal todo sigue igual', async () => {
    const { backend, calls } = backendWith();
    const tool = createComputerTool(config, backend, allow);
    await tool.execute('t', {
      action: 'batch',
      actions: [
        { action: 'key', key: 'a' },
        { action: 'key', key: 'b' },
      ],
    });
    expect(calls).toEqual(['key:a', 'key:b']);
  });

  it('/stop a mitad de un type largo corta el texto y cancela el resto del batch', async () => {
    const ctrl = new AbortController();
    const { backend, calls } = backendWith();
    // Backend que respeta la señal entre trozos, como el de Windows.
    backend.type = async (t: string, opts?: { signal?: AbortSignal }) => {
      for (const ch of t) {
        if (opts?.signal?.aborted) {
          throw new Error(
            'cancelada: la ejecución se paró mientras se escribía (parada solicitada)\n' +
              'Parcial: se habían escrito algunos caracteres antes de la parada',
          );
        }
        calls.push(`char:${ch}`);
        if (ch === 'c') ctrl.abort();
      }
    };
    const tool = createComputerTool(config, backend, allow);
    const r = await tool.execute(
      't',
      {
        action: 'batch',
        actions: [
          { action: 'type', text: 'abcdef' },
          { action: 'key', key: 'b' },
          { action: 'key', key: 'c' },
        ],
      },
      ctrl.signal,
    );
    // El type se cortó tras 'c'; ninguna tecla posterior se pulsó.
    expect(calls).toEqual(['char:a', 'char:b', 'char:c']);
    const results = (r.details as { results: BatchItemResult[] }).results;
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.error).toMatch(/cancelada/);
    expect(results[0]?.error).toMatch(/Parcial/);
    // Las siguientes son canceladas, no «la anterior falló»: el modelo sabe que
    // debe esperar al usuario, no reintentar el lote.
    expect(results[1]?.error).toMatch(/cancelada/);
    expect(results[2]?.error).toMatch(/cancelada/);
  });

  it('/stop a mitad de un type suelto devuelve el parcial en vez de «falló»', async () => {
    const ctrl = new AbortController();
    const { backend, calls } = backendWith();
    backend.type = async (t: string, opts?: { signal?: AbortSignal }) => {
      for (const ch of t) {
        if (opts?.signal?.aborted) {
          throw new Error('cancelada: la ejecución se paró mientras se escribía');
        }
        calls.push(`char:${ch}`);
        if (ch === 'a') ctrl.abort();
      }
    };
    const tool = createComputerTool(config, backend, allow);
    await expect(
      tool.execute('t', { action: 'type', text: 'abcdef' }, ctrl.signal),
    ).rejects.toThrow(/cancelada/);
    expect(calls).toEqual(['char:a']);
  });

  it('/stop entre el foco y el texto de un type con element no escribe nada', async () => {
    const ctrl = new AbortController();
    const { backend, calls } = backendWith();
    backend.uiMap = async (id) =>
      parseMap(
        'UIMAP {"w":"Bloc","c":1,"i":[{"t":"Edit","n":"Campo","l":100,"o":200,"w":300,"h":40,"e":true,"f":false}]}',
        id,
      );
    backend.elementLookup = async () => {
      // El foco ya se dio; la parada llega antes de teclear.
      ctrl.abort();
      return { state: 'ok', x: 250, y: 220 };
    };
    const tool = createComputerTool(config, backend, allow);
    await tool.execute('m', { action: 'screenshot', map: true });
    await expect(
      tool.execute('t', { action: 'type', element: 1, text: 'no' }, ctrl.signal),
    ).rejects.toThrow(/cancelada/);
    expect(calls.filter((c) => c.startsWith('type:'))).toEqual([]);
  });
});
