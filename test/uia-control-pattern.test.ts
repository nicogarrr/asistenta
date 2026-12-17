import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import {
  type ElementLookup,
  parseMap,
  parseUiaPatternResult,
  shareMap,
  type UiaControlPatternAction,
  type UiaPatternResult,
  uiaControlPatternScript,
} from '../src/screen/ui-map.js';
import type { Screenshot } from '../src/screen/verify.js';
import { createComputerTool, type ScreenBackend } from '../src/tools/computer.js';

const DUMP = readFileSync(join(__dirname, 'fixtures', 'uia-guardar-como.txt'), 'utf8');

function cfg(over: Partial<Config> = {}): Config {
  return {
    screenshotMaxEdge: 1280,
    screenshotQuality: 80,
    verifyActions: false,
    verifySettleMs: 1,
    ...over,
  } as Config;
}

function fake(
  opts: {
    lookup?: (n: number, op: string) => ElementLookup;
    pattern?: (id: string, n: number, action: UiaControlPatternAction) => Promise<UiaPatternResult>;
  } = {},
) {
  const calls: string[] = [];
  let lastMap = '';
  const backend: ScreenBackend = {
    screenshot: async (): Promise<Screenshot> => {
      calls.push('screenshot');
      return {
        image: Buffer.from('frame'),
        mimeType: 'image/jpeg',
        width: 1280,
        height: 720,
        nativeWidth: 1920,
        nativeHeight: 1080,
      };
    },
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
    },
    screenSize: async () => ({ width: 1920, height: 1080 }),
    uiMap: async (id: string) => {
      calls.push('map');
      lastMap = id;
      return parseMap(DUMP, id);
    },
    elementLookup: async (id: string, n: number, op: 'point' | 'focus') => {
      calls.push(`lookup:${n}:${op}`);
      if (id !== lastMap) return { state: 'nomap' };
      return opts.lookup ? opts.lookup(n, op) : { state: 'nomap' };
    },
  };
  const pattern = opts.pattern;
  if (pattern) {
    backend.controlPattern = async (id, n, action) => {
      calls.push(`pattern:${n}:${action.pattern}`);
      return pattern(id, n, action);
    };
  }
  return { backend, calls };
}

function text(out: { content: Array<{ type: string; text?: string }> }): string {
  return out.content
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n');
}

beforeEach(() => {
  shareMap(null);
});

describe('UIA Control Patterns · script y parseo', () => {
  it('invoke/toggle/select/setValue usan su patrón y escapan el valor', () => {
    const invoke = uiaControlPatternScript('m1', 3, { pattern: 'invoke' });
    expect(invoke).toContain('InvokePattern');
    expect(invoke).toContain('$global:paMapSig[2]');
    expect(invoke.indexOf('UIPAT NOSIG')).toBeLessThan(invoke.indexOf('$pat.Invoke()'));
    expect(invoke).toContain("Write-Output 'UIPAT OK invoke'");

    const toggle = uiaControlPatternScript('m1', 4, { pattern: 'toggle' });
    expect(toggle).toContain('TogglePattern');
    expect(toggle).toContain('$pat.Toggle()');

    const select = uiaControlPatternScript('m1', 5, { pattern: 'select' });
    expect(select).toContain('SelectionItemPattern');
    expect(select).toContain('$pat.Select()');

    const setValue = uiaControlPatternScript('m1', 6, {
      pattern: 'setValue',
      value: "O'Brien",
    });
    expect(setValue).toContain('ValuePattern');
    expect(setValue).toContain("$pat.SetValue('O''Brien')");
    expect(setValue).toContain('IsReadOnly');
    expect(setValue).toContain('$mayHaveRun = $true\n  $pat.SetValue');
    expect(setValue).toContain(
      "if ($mayHaveRun) { Write-Output 'UIPAT UNKNOWN' } else { Write-Output 'UIPAT GONE' }",
    );
  });

  it('parseUiaPatternResult entiende OK, UNSUPPORTED, GONE y NOMAP', () => {
    expect(parseUiaPatternResult('UIPAT OK toggle On\n', 'toggle')).toEqual({
      state: 'ok',
      pattern: 'toggle',
      detail: 'On',
    });
    expect(
      parseUiaPatternResult('UIPAT UNSUPPORTED invoke pattern-not-supported\n', 'invoke'),
    ).toEqual({
      state: 'unsupported',
      pattern: 'invoke',
      fallback: true,
      reason: 'pattern-not-supported',
    });
    expect(parseUiaPatternResult('UIPAT GONE\n', 'select')).toEqual({ state: 'gone' });
    expect(parseUiaPatternResult('UIPAT NOMAP\n', 'select')).toEqual({ state: 'nomap' });
  });
});

describe('computer · patrón UIA cableado a la acción element', () => {
  it('click element con pattern invoca el control nativo y NO mueve el ratón', async () => {
    const { backend, calls } = fake({
      pattern: async (_id, _n, action) => ({ state: 'ok', pattern: action.pattern }),
    });
    const tool = createComputerTool(cfg(), backend);
    await tool.execute('1', { action: 'screenshot', map: true });
    const out = await tool.execute('2', {
      action: 'click',
      element: 8,
      pattern: 'invoke',
    } as never);
    expect(calls.filter((c) => c.startsWith('pattern:'))).toEqual(['pattern:8:invoke']);
    expect(calls.some((c) => c.startsWith('click:'))).toBe(false);
    expect(text(out)).toContain('Patrón invoke');
    expect(out.details).toMatchObject({ uia: true, fallback: false, element: 8 });
  });

  it('type element con setValue escribe por ValuePattern sin teclado', async () => {
    const { backend, calls } = fake({
      pattern: async (_id, _n, action) => ({ state: 'ok', pattern: action.pattern }),
    });
    const tool = createComputerTool(cfg(), backend);
    await tool.execute('1', { action: 'screenshot', map: true });
    const out = await tool.execute('2', {
      action: 'type',
      element: 6,
      text: 'notas.txt',
      pattern: 'setValue',
    } as never);
    expect(calls.filter((c) => c.startsWith('pattern:'))).toEqual(['pattern:6:setValue']);
    expect(calls.some((c) => c.startsWith('type:'))).toBe(false);
    expect(text(out)).toContain('Patrón setValue');
    expect(out.details).toMatchObject({ uia: true, chars: 9, element: 6 });
  });

  it('si el control no soporta el patrón, hace fallback a ratón/teclado', async () => {
    const { backend, calls } = fake({
      lookup: () => ({ state: 'ok', x: 1455, y: 936 }),
      pattern: async (_id, _n, action) => ({
        state: 'unsupported',
        pattern: action.pattern,
        fallback: true,
        reason: 'pattern-not-supported',
      }),
    });
    const tool = createComputerTool(cfg(), backend);
    await tool.execute('1', { action: 'screenshot', map: true });
    const out = await tool.execute('2', {
      action: 'click',
      element: 8,
      pattern: 'invoke',
    } as never);
    expect(calls).toContain('click:1455,936');
    expect(text(out)).toContain('Clic en el elemento 8');
    expect(out.details).toMatchObject({ fallback: true });
  });

  it('un elemento que desapareció entre mapa y patrón se reporta sin clic a ciegas', async () => {
    const { backend, calls } = fake({
      pattern: async (_id, _n, action) => ({ state: 'gone', pattern: action.pattern }),
    });
    const tool = createComputerTool(cfg(), backend);
    await tool.execute('1', { action: 'screenshot', map: true });
    await expect(
      tool.execute('2', { action: 'click', element: 8, pattern: 'invoke' } as never),
    ).rejects.toThrow(/ya no está en pantalla/);
    expect(calls.some((c) => c.startsWith('click:'))).toBe(false);
  });
});

describe('recuperación de patrones UIA sin repetir efectos', () => {
  it.each([
    'UIPAT UNKNOWN',
    'UIPAT UNSUPPORTED invoke provider-error-after-dispatch',
    'UIPAT OK toggle On',
    'UIPAT OK invoke\nUIPAT UNSUPPORTED invoke pattern-not-supported',
    'salida truncada',
  ])('un resultado ambiguo no repite una acción ya aplicada (%s)', async (stdout) => {
    let applied = 0;
    const { backend, calls } = fake({
      lookup: () => ({ state: 'ok', x: 1455, y: 936 }),
      pattern: async () => {
        applied++;
        return parseUiaPatternResult(stdout, 'invoke');
      },
    });
    backend.click = async () => {
      applied++;
    };
    const tool = createComputerTool(cfg(), backend);
    await tool.execute('obs', { action: 'screenshot', map: true });
    await expect(
      tool.execute('accion', { action: 'click', element: 8, pattern: 'invoke' }),
    ).rejects.toThrow(/puede haberse ejecutado.*comprueba.*antes de repetir/);
    expect(applied).toBe(1);
    expect(calls.filter((c) => c.startsWith('lookup:'))).toEqual([]);
  });

  it('la pérdida de respuesta al escribir no vuelve a enfocar ni teclear', async () => {
    let value = '';
    const { backend, calls } = fake({
      lookup: () => ({ state: 'ok', x: 1455, y: 936 }),
      pattern: async (_id, _n, action) => {
        if (action.pattern === 'setValue') value = action.value;
        throw new Error('conexión perdida');
      },
    });
    backend.type = async (text) => {
      value += text;
    };
    const tool = createComputerTool(cfg(), backend);
    await tool.execute('obs', { action: 'screenshot', map: true });
    await expect(
      tool.execute('accion', {
        action: 'type',
        element: 6,
        text: 'notas.txt',
        pattern: 'setValue',
      }),
    ).rejects.toThrow(/puede haberse ejecutado.*comprueba.*antes de repetir/);
    expect(value).toBe('notas.txt');
    expect(calls.filter((c) => c.startsWith('lookup:'))).toEqual([]);
  });

  it.each([
    { stdout: 'UIPAT UNSUPPORTED invoke disabled', error: /deshabilitado/ },
    { stdout: 'UIPAT NOMAP', error: /captura/ },
  ])('no pulsa el elemento tras $stdout', async ({ stdout, error }) => {
    const { backend, calls } = fake({
      lookup: () => ({ state: 'ok', x: 1455, y: 936 }),
      pattern: async () => parseUiaPatternResult(stdout, 'invoke'),
    });
    const tool = createComputerTool(cfg(), backend);
    await tool.execute('obs', { action: 'screenshot', map: true });
    await expect(
      tool.execute('accion', { action: 'click', element: 8, pattern: 'invoke' }),
    ).rejects.toThrow(error);
    expect(calls.filter((c) => c.startsWith('lookup:') || c.startsWith('click:'))).toEqual([]);
  });

  it('solo cae al teclado cuando se sabe que no se intentó el patrón', async () => {
    const { backend, calls } = fake({
      lookup: () => ({ state: 'ok', x: 1455, y: 936 }),
      pattern: async () =>
        parseUiaPatternResult('UIPAT UNSUPPORTED setValue pattern-not-supported', 'setValue'),
    });
    const tool = createComputerTool(cfg(), backend);
    await tool.execute('obs', { action: 'screenshot', map: true });
    const out = await tool.execute('accion', {
      action: 'type',
      element: 6,
      text: 'notas.txt',
      pattern: 'setValue',
    });
    expect(calls.filter((c) => /^(pattern:|lookup:|type:)/.test(c))).toEqual([
      'pattern:6:setValue',
      'lookup:6:focus',
      'type:notas.txt',
    ]);
    expect(out.details).toMatchObject({ fallback: true });
  });

  it('en un lote conserva el paso anterior y no repite ni ejecuta el siguiente', async () => {
    let applied = 0;
    const { backend, calls } = fake({
      lookup: () => ({ state: 'ok', x: 1455, y: 936 }),
      pattern: async () => {
        applied++;
        return parseUiaPatternResult('UIPAT UNKNOWN', 'invoke');
      },
    });
    const tool = createComputerTool(cfg({ verifyActions: true }), backend, () => ({
      verdict: 'allow',
      reason: '',
    }));
    await tool.execute('obs', { action: 'screenshot', map: true });
    const out = await tool.execute('lote', {
      action: 'batch',
      actions: [
        { action: 'key', key: 'tab' },
        { action: 'click', element: 8, pattern: 'invoke' },
        { action: 'key', key: 'enter' },
      ],
    });
    expect(applied).toBe(1);
    expect(calls.filter((c) => /^(key:|lookup:|click:)/.test(c))).toEqual(['key:tab']);
    expect(text(out)).toContain('1 ok, 1 sin ejecutar, 1 con resultado incierto');
    expect(text(out)).not.toContain('VERIFICACION:');
    expect(out.details).toMatchObject({
      verified: null,
      results: [
        { index: 0, ok: true },
        {
          index: 1,
          ok: false,
          outcome: 'unknown',
          error: expect.stringMatching(/puede haberse ejecutado/),
        },
        { index: 2, ok: false, error: expect.stringMatching(/omitida/) },
      ],
    });
  });
});
