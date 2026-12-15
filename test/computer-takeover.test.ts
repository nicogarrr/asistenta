import { describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { WindowsScreen } from '../src/screen/windows.js';
import {
  type ActionGate,
  type BatchItemResult,
  createComputerTool,
  type ScreenBackend,
  TAKEOVER_TOLERANCE_PX,
  TypePartialCancel,
} from '../src/tools/computer.js';

/**
 * Toma de control (inspirada en Skydive, opt-in con PA_COMPUTER_TAKEOVER=1): si la
 * persona mueve el ratón mientras corre un batch, el lote se para justo antes de
 * despachar el siguiente paso en vez de pelearse con ella por el cursor. Se detecta
 * comparando dónde quedó el cursor tras cada acción con dónde está justo antes del
 * siguiente despacho; un movimiento que no pidió el lote es suyo. UNA lectura por
 * paso, colocada después de todas las esperas del paso (permiso, captura previa).
 */

interface FakeBackend {
  backend: ScreenBackend;
  calls: string[];
  cursor: { x: number; y: number };
  cursorReads: number;
}

function backendAt(x: number, y: number): FakeBackend {
  const calls: string[] = [];
  const state: FakeBackend = {
    calls,
    cursor: { x, y },
    cursorReads: 0,
    backend: {
      screenshot: async () => ({
        image: Buffer.from('f'),
        mimeType: 'image/jpeg',
        width: 100,
        height: 100,
        nativeWidth: 100,
        nativeHeight: 100,
      }),
      click: async (cx, cy) => {
        calls.push(`click:${cx},${cy}`);
        state.cursor = { x: cx, y: cy };
      },
      move: async (mx, my) => {
        calls.push(`move:${mx},${my}`);
        state.cursor = { x: mx, y: my };
      },
      drag: async () => {},
      type: async (t) => {
        calls.push(`type:${t}`);
      },
      key: async (k) => {
        calls.push(`key:${k}`);
      },
      screenSize: async () => ({ width: 100, height: 100 }),
      cursorPos: async () => {
        state.cursorReads += 1;
        return { ...state.cursor };
      },
    },
  };
  return state;
}

const allow: ActionGate = () => ({ verdict: 'allow', reason: '' });
/** Opt-in: la toma de control solo vigila con computerTakeover activado. */
const config = { verifyActions: false, computerTakeover: true } as Config;

function resultsOf(r: { details?: unknown }): BatchItemResult[] {
  return (r.details as { results: BatchItemResult[] }).results;
}

describe('computer · toma de control', () => {
  it('un clic del lote fija la referencia; si el usuario mueve el ratón, el lote se para', async () => {
    const fake = backendAt(0, 0);
    // La persona coge el ratón después del primer clic del lote.
    const click = fake.backend.click?.bind(fake.backend);
    let clicks = 0;
    fake.backend.click = async (x, y, opts) => {
      await click?.(x, y, opts);
      clicks += 1;
      if (clicks === 1) fake.cursor = { x: x + 200, y: y + 200 };
    };
    const tool = createComputerTool(config, fake.backend, allow);
    const r = await tool.execute('t', {
      action: 'batch',
      actions: [
        { action: 'click', x: 10, y: 10 },
        { action: 'click', x: 20, y: 20 },
        { action: 'type', text: 'no' },
      ],
    });
    expect(fake.calls).toEqual(['click:10,10']);
    const results = resultsOf(r);
    expect(results.map((x) => x.ok)).toEqual([true, false, false]);
    expect(results[1]?.error).toMatch(/tomó el control/);
    expect(results[2]?.error).toMatch(/tomó el control/);
    const text = r.content[0]?.type === 'text' ? r.content[0].text : '';
    expect(text).toMatch(/Toma de control/);
    expect(text).toMatch(/1 ok, 2 sin ejecutar/);
  });

  it('regresión: ratón movido DURANTE la captura previa ya no despacha el clic', async () => {
    const fake = backendAt(0, 0);
    // La persona coge el ratón mientras el lote toma la captura previa de
    // verificación: la lectura de toma de control va DESPUÉS de esa espera.
    const screenshot = fake.backend.screenshot.bind(fake.backend);
    fake.backend.screenshot = async (...args) => {
      const shot = await screenshot(...args);
      fake.cursor = { x: 500, y: 500 };
      return shot;
    };
    const tool = createComputerTool(
      { ...config, verifyActions: true, verifySettleMs: 0 },
      fake.backend,
      allow,
    );
    const r = await tool.execute('t', {
      action: 'batch',
      actions: [
        { action: 'click', x: 10, y: 10 },
        { action: 'click', x: 20, y: 20 },
      ],
    });
    expect(fake.calls).toEqual([]);
    const results = resultsOf(r);
    expect(results.every((item) => !item.ok && item.error?.includes('tomó el control'))).toBe(true);
  });

  it('regresión: /stop durante la lectura del cursor manda y se informa como parada', async () => {
    const ctrl = new AbortController();
    const fake = backendAt(0, 0);
    let reads = 0;
    fake.backend.cursorPos = async () => {
      fake.cursorReads += 1;
      reads += 1;
      // La referencia inicial lee donde está el cursor; en la lectura del primer
      // paso la persona se lo ha llevado Y ha llegado /stop: manda la parada.
      if (reads > 1) {
        ctrl.abort();
        return { x: 999, y: 999 };
      }
      return { ...fake.cursor };
    };
    const tool = createComputerTool(config, fake.backend, allow);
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
    expect(fake.calls).toEqual([]);
    const results = resultsOf(r);
    expect(results.every((item) => !item.ok && item.error?.includes('cancelada'))).toBe(true);
    expect(results.every((item) => !item.error?.includes('tomó el control'))).toBe(true);
  });

  it('una lectura de cursor por paso más la referencia inicial', async () => {
    const fake = backendAt(5, 5);
    const tool = createComputerTool(config, fake.backend, allow);
    await tool.execute('t', {
      action: 'batch',
      actions: [
        { action: 'key', key: 'a' },
        { action: 'key', key: 'b' },
        { action: 'key', key: 'c' },
      ],
    });
    expect(fake.calls).toEqual(['key:a', 'key:b', 'key:c']);
    expect(fake.cursorReads).toBe(4);
  });

  it('un movimiento dentro de la tolerancia NO cuenta como toma de control', async () => {
    const fake = backendAt(0, 0);
    const click = fake.backend.click?.bind(fake.backend);
    fake.backend.click = async (x, y, opts) => {
      await click?.(x, y, opts);
      // Temblor dentro del margen (redondeo de SetCursorPos con varios monitores).
      fake.cursor = { x: x + TAKEOVER_TOLERANCE_PX - 1, y };
    };
    const tool = createComputerTool(config, fake.backend, allow);
    await tool.execute('t', {
      action: 'batch',
      actions: [
        { action: 'click', x: 10, y: 10 },
        { action: 'click', x: 20, y: 20 },
      ],
    });
    expect(fake.calls).toEqual(['click:10,10', 'click:20,20']);
  });

  it('un move del lote actualiza la referencia: no se detecta a sí mismo', async () => {
    const fake = backendAt(0, 0);
    const tool = createComputerTool(config, fake.backend, allow);
    await tool.execute('t', {
      action: 'batch',
      actions: [
        { action: 'move', x: 40, y: 40 },
        { action: 'key', key: 'a' },
      ],
    });
    expect(fake.calls).toEqual(['move:40,40', 'key:a']);
  });

  it('una lectura de cursor fallida nunca para el lote a ciegas', async () => {
    const fake = backendAt(0, 0);
    fake.backend.cursorPos = async () => null;
    const tool = createComputerTool(config, fake.backend, allow);
    await tool.execute('t', {
      action: 'batch',
      actions: [
        { action: 'key', key: 'a' },
        { action: 'key', key: 'b' },
      ],
    });
    expect(fake.calls).toEqual(['key:a', 'key:b']);
  });

  it('opt-in: sin PA_COMPUTER_TAKEOVER no hay vigilancia aunque el backend la soporte', async () => {
    const fake = backendAt(0, 0);
    const click = fake.backend.click?.bind(fake.backend);
    fake.backend.click = async (x, y, opts) => {
      await click?.(x, y, opts);
      fake.cursor = { x: x + 500, y: y + 500 };
    };
    // Sin la flag (como viene config por defecto) y con la flag apagada a mano.
    for (const cfg of [
      { verifyActions: false } as Config,
      { verifyActions: false, computerTakeover: false } as Config,
    ]) {
      fake.cursorReads = 0;
      fake.calls.length = 0;
      const tool = createComputerTool(cfg, fake.backend, allow);
      await tool.execute('t', {
        action: 'batch',
        actions: [
          { action: 'click', x: 10, y: 10 },
          { action: 'click', x: 20, y: 20 },
        ],
      });
      expect(fake.calls).toEqual(['click:10,10', 'click:20,20']);
      expect(fake.cursorReads).toBe(0);
    }
  });

  it('backend sin cursorPos: el lote se comporta como antes aun con la flag puesta', async () => {
    const fake = backendAt(0, 0);
    delete (fake.backend as Partial<ScreenBackend>).cursorPos;
    const tool = createComputerTool(config, fake.backend, allow);
    await tool.execute('t', {
      action: 'batch',
      actions: [
        { action: 'key', key: 'a' },
        { action: 'key', key: 'b' },
      ],
    });
    expect(fake.calls).toEqual(['key:a', 'key:b']);
  });

  it('/stop tiene prioridad sobre la toma de control', async () => {
    const ctrl = new AbortController();
    const fake = backendAt(0, 0);
    fake.backend.key = async (k) => {
      fake.calls.push(`key:${k}`);
      ctrl.abort();
      fake.cursor = { x: 999, y: 999 };
    };
    const tool = createComputerTool(config, fake.backend, allow);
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
    expect(fake.calls).toEqual(['key:a']);
    const results = resultsOf(r);
    expect(results[1]?.error).toMatch(/cancelada/);
    expect(results[1]?.error).not.toMatch(/tomó el control/);
  });

  it('regresión: /stop durante la lectura de geometría ya no despacha el clic', async () => {
    const ctrl = new AbortController();
    const fake = backendAt(0, 0);
    fake.backend.screenSize = async () => {
      ctrl.abort();
      return { width: 100, height: 100 };
    };
    const tool = createComputerTool(config, fake.backend, allow);
    await tool.execute(
      'fixture',
      { action: 'batch', actions: [{ action: 'click', x: 10, y: 10 }] },
      ctrl.signal,
    );
    expect(fake.calls).toEqual([]);
  });

  it('regresión: cambio de dueño del cursor durante la lectura de geometría ya no despacha el clic', async () => {
    const fake = backendAt(0, 0);
    fake.backend.screenSize = async () => {
      fake.cursor = { x: 80, y: 80 };
      return { width: 100, height: 100 };
    };
    const tool = createComputerTool(config, fake.backend, allow);
    await tool.execute('fixture', {
      action: 'batch',
      actions: [{ action: 'click', x: 10, y: 10 }],
    });
    expect(fake.calls).toEqual([]);
  });

  it('un type parado con caracteres ya escritos cuenta «a medias», no «sin ejecutar»', async () => {
    const ctrl = new AbortController();
    const fake = backendAt(0, 0);
    fake.backend.type = async (t: string, opts?: { signal?: AbortSignal }) => {
      for (const ch of t) {
        if (opts?.signal?.aborted) {
          throw new TypePartialCancel(
            'cancelada: la ejecución se paró mientras se escribía (parada solicitada)\n' +
              'Parcial: se habían escrito 3 de 6 caracteres antes de la parada',
            3,
            6,
          );
        }
        fake.calls.push(`char:${ch}`);
        if (ch === 'c') ctrl.abort();
      }
    };
    const tool = createComputerTool(config, fake.backend, allow);
    const r = await tool.execute(
      't',
      {
        action: 'batch',
        actions: [
          { action: 'type', text: 'abcdef' },
          { action: 'key', key: 'b' },
        ],
      },
      ctrl.signal,
    );
    const results = resultsOf(r);
    expect(results[0]?.partial).toBe(true);
    expect(results[1]?.partial).toBeUndefined();
    const text = r.content[0]?.type === 'text' ? r.content[0].text : '';
    expect(text).toMatch(/0 ok, 1 sin ejecutar, 1 a medias/);
    expect(text).toMatch(/A MEDIAS/);
  });
});

describe('WindowsScreen · cursor y parada', () => {
  it('cursorPos lee el cursor físico con GetCursorPos y lo devuelve', async () => {
    const scripts: string[] = [];
    const screen = new WindowsScreen(async (s) => {
      scripts.push(s);
      return { stdout: 'PA_CURSOR 123,-456', stderr: '' };
    });
    const pos = await screen.cursorPos();
    expect(pos).toEqual({ x: 123, y: -456 });
    expect(scripts[0]).toContain('CursorPos()');
  });

  it('cursorPos devuelve null, no error, si la salida no se puede leer', async () => {
    const screen = new WindowsScreen(async () => ({ stdout: 'ruido', stderr: '' }));
    await expect(screen.cursorPos()).resolves.toBeNull();
  });

  it('type se corta entre trozos al abortar y no manda más SendKeys', async () => {
    const ctrl = new AbortController();
    const scripts: string[] = [];
    const screen = new WindowsScreen(async (s) => {
      scripts.push(s);
      ctrl.abort();
      return { stdout: '', stderr: '' };
    });
    // 450 caracteres ASCII = 3 trozos de SENDKEYS_CHUNK (200); solo corre el primero.
    const text = 'a'.repeat(450);
    await expect(screen.type(text, { signal: ctrl.signal })).rejects.toThrow(/cancelada/);
    expect(scripts).toHaveLength(1);
    try {
      await screen.type(text, { signal: ctrl.signal });
      expect.unreachable();
    } catch (err) {
      expect(err instanceof Error ? err.message : String(err)).toMatch(
        /Parcial: se habían escrito 0 de 450/,
      );
    }
  });
});
