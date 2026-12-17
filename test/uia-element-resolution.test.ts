import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Selección segura de controles (v3): el PowerShell solo extrae HECHOS o ejecuta
 * operaciones protegidas; la política de identidad vive en TS
 * (`decideCachedElement`/`decideRefind`/`resolveElementLookup`), así que aquí se
 * ejercita la lógica REAL de producción con salidas sintéticas. Reglas:
 * - lookup solo-lectura; el foco revalida identidad + contenedor en la llamada nativa;
 * - identidad a precisión completa (sin sanear ni truncar), contenedor real, no strings;
 * - cualquier duda (sin firma, ambiguo, no coincide) falla cerrado: sin clic ni foco.
 * Ningún test toca un escritorio real.
 */

const compareFrames = vi.fn();
vi.mock('../src/screen/verify.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/screen/verify.js')>();
  return { ...real, compareFrames: (...args: unknown[]) => compareFrames(...args) };
});

import type { Config } from '../src/config.js';
import {
  decideCachedElement,
  decideRefind,
  type ElementFact,
  type ElementFactLookup,
  type ElementLookup,
  elementIdentityResolvePs,
  elementScript,
  expectedElementOf,
  focusScript,
  mapScript,
  parseElementFact,
  parseFocus,
  parseMap,
  parseRefind,
  refindScript,
  resolveElementLookup,
  shareMap,
  type UiElement,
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

function fake(opts: { lookup?: (n: number, op: string) => ElementLookup } = {}) {
  const calls: string[] = [];
  const mapIds: string[] = [];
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
    key: async () => {},
    screenSize: async () => ({ width: 1920, height: 1080 }),
    uiMap: async (id: string) => {
      calls.push('map');
      mapIds.push(id);
      return parseMap(DUMP, id);
    },
    elementLookup: async (id: string, n: number, op: 'point' | 'focus') => {
      calls.push(`lookup:${n}:${op}`);
      if (id !== mapIds.at(-1)) return { state: 'nomap' };
      return opts.lookup ? opts.lookup(n, op) : { state: 'nomap' };
    },
  };
  return { backend, calls };
}

function text(out: { content: Array<{ type: string; text?: string }> }): string {
  return out.content
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n');
}

/** Un elemento del mapa con su identidad a precisión completa (como lo registra parseMap). */
function el(over: Partial<UiElement> = {}): UiElement {
  return {
    n: 8,
    section: 'ventana',
    type: 'Button',
    name: 'Guardar',
    automationId: '1',
    value: '',
    x: 1355,
    y: 936,
    left: 1300,
    top: 920,
    width: 110,
    height: 32,
    enabled: true,
    focused: false,
    identity: { type: 'Button', name: 'Guardar', automationId: '1' },
    ...over,
  };
}

/** Hechos vivos como los devuelve elementScript: por defecto el mismo control y contenedor. */
function fact(
  over: Partial<{ state: 'ok'; x: number; y: number }> & { fact?: Partial<ElementFact> } = {},
): ElementFactLookup {
  const { fact: factOver, ...rest } = over;
  return {
    state: 'ok',
    x: 1355,
    y: 936,
    ...rest,
    fact: {
      x: 1355,
      y: 936,
      type: 'Button',
      name: 'Guardar',
      automationId: '1',
      sameRoot: true,
      enabled: true,
      ...(factOver ?? {}),
    },
  };
}

beforeEach(() => {
  compareFrames.mockReset();
  shareMap(null);
});

describe('mapScript: guarda firma y contenedor original de cada elemento', () => {
  it('guarda paMapSig y paMapRoots (firma cruda + raíz viva), sin cadenas derivadas', () => {
    const s = mapScript('m1');
    expect(s).toContain('$global:paMapSig = $null');
    expect(s).toContain('$global:paMapRoots = $null');
    expect(s).toContain('$global:paMapSig = $rows');
    expect(s).toContain('$global:paMapRoots = $rowRoots');
    expect(s).toContain('[void]$rowRoots.Add($root[0])');
  });

  it('parseMap guarda la identidad a precisión completa, separada del texto de display', () => {
    const nombreConEspacios = 'Guardar   como  está';
    const raw = `UIMAP {"w":"W","p":"p","c":1,"i":[{"s":"w","t":"Button","n":"${nombreConEspacios}","a":"1","v":"","l":1300,"o":920,"w":110,"h":32,"e":true,"f":false}]}`;
    const map = parseMap(raw, 'm');
    // Display saneado (colapsa espacios), identidad intacta:
    expect(map.elements[0]?.name).toBe('Guardar como está');
    expect(map.elements[0]?.identity).toEqual({
      type: 'Button',
      name: nombreConEspacios,
      automationId: '1',
    });
  });
});

describe('elementScript: SOLO lectura de hechos (nunca foco ni clic)', () => {
  it('emite identidad a precisión completa y el veredicto de contenedor (sr)', () => {
    const s = elementScript('m1', 3);
    expect(s).toContain('$els[2]');
    expect(s).toContain("$global:paMapId -ne 'm1'");
    expect(s).toContain('sr = [bool]$sr');
    expect(s).toContain('en = ($enabled -is [bool] -and $enabled)');
    expect(s).toContain('[System.Windows.Automation.Automation]::Compare($topC, $rootR)');
    expect(s).not.toContain('SetFocus');
    expect(s).not.toContain('GetForegroundWindow');
    expect(elementScript("m'1", 3)).toContain("$global:paMapId -ne 'm''1'");
  });
});

describe('elementIdentityResolvePs: helper reusable de resolución estricta', () => {
  const r = elementIdentityResolvePs('m1', 2, 'UIPAT');

  it('verifica identidad a precisión completa (-ceq) Y contenedor original antes de usar $el', () => {
    expect(r).toContain('[string]$cand.Current.AutomationId -ceq [string]$sig.a');
    expect(r).toContain('$ct -ceq [string]$sig.t');
    expect(r).toContain('[string]$cand.Current.Name -ceq [string]$sig.n');
    expect(r).toContain('[System.Windows.Automation.Automation]::Compare($topC, $rootR)');
  });

  it('estados explícitos de no-identidad: NOMAP, NOSIG, GONE, AMBIGUOUS; nunca caché a ciegas', () => {
    expect(r).toContain("Write-Output 'UIPAT NOMAP'; return");
    expect(r).toContain("Write-Output 'UIPAT NOSIG'; return");
    expect(r).toContain("Write-Output 'UIPAT GONE'; return");
    expect(r).toContain("Write-Output 'UIPAT AMBIGUOUS'; return");
    expect(r).not.toContain('} else { $el = $cand }');
  });

  it.each(['UIPAT', 'UIFOC', 'UIFND', 'UITYP'])(
    'comprueba un control reencontrado deshabilitado antes del despacho (%s)',
    (prefix) => {
      const script = elementIdentityResolvePs('m1', 0, prefix);
      const assignment = script.indexOf('$el = $hits[0]');
      const check = script.indexOf(`Write-Output '${prefix} DISABLED'`);
      expect(assignment).toBeGreaterThan(0);
      expect(check).toBeGreaterThan(assignment);
      expect(script.slice(assignment, check)).toContain('Test-PaControlEnabled $el');
      expect(script).toContain('GetCurrentPropertyValue($A::IsEnabledProperty, $true)');
    },
  );

  it('el reencuentro busca SOLO en el contenedor original y exige coincidencia única', () => {
    expect(r).toContain('$global:paMapRoots');
    expect(r).not.toContain('GetForegroundWindow');
    expect(r.indexOf('FocusedElement')).toBeGreaterThan(
      r.indexOf('function Test-PaKeyboardTarget'),
    );
    expect(r).toContain('if ($hits.Count -eq 1) { $el = $hits[0] }');
  });
});

describe('focusScript y refindScript: operaciones nativas protegidas', () => {
  it('focusScript revalida identidad, contenedor y habilitado antes de SetFocus, y confirma el foco real', () => {
    const s = focusScript('m1', 3);
    expect(s).toContain('UIFOC NOMAP');
    expect(s).toContain('UIFOC NOSIG');
    expect(s).toContain('UIFOC GONE');
    expect(s).toContain('$el.SetFocus()');
    expect(s).toContain('IsEnabled');
    // Revalidación estricta ANTES del SetFocus, y confirmación de foco real DESPUÉS:
    expect(s.indexOf('-ceq')).toBeLessThan(s.indexOf('$el.SetFocus()'));
    expect(s.indexOf('$el.SetFocus()')).toBeLessThan(s.lastIndexOf('Test-PaKeyboardTarget'));
  });

  it('refindScript devuelve el punto del elemento verificado; focus enfoca al reencontrado', () => {
    const s = refindScript('m1', 3, 'point');
    expect(s).toContain('UIFND ONE');
    expect(s).toContain('UIFND AMBIGUOUS');
    expect(s).not.toContain('SetFocus');
    expect(refindScript('m1', 3, 'focus')).toContain('$el.SetFocus()');
  });
});

describe('parseElementFact / parseFocus / parseRefind', () => {
  it('parseElementFact: hechos OK (sr), GONE, NOMAP y json roto => gone', () => {
    expect(
      parseElementFact(
        'UIEL OK 10 20 {"t":"Button","n":"Guardar","a":"1","sr":true,"en":true}\r\n',
      ),
    ).toEqual({
      state: 'ok',
      x: 10,
      y: 20,
      fact: {
        x: 10,
        y: 20,
        type: 'Button',
        name: 'Guardar',
        automationId: '1',
        sameRoot: true,
        enabled: true,
      },
    });
    expect(
      parseElementFact('UIEL OK 10 20 {"t":"Button","n":"Guardar","a":"1","sr":true}'),
    ).toMatchObject({ fact: { enabled: false } });
    expect(parseElementFact('UIEL OK 10 20 {roto}')).toEqual({ state: 'gone' });
    expect(parseElementFact('UIEL GONE')).toEqual({ state: 'gone' });
    expect(parseElementFact('UIEL NOMAP')).toEqual({ state: 'nomap' });
    expect(parseElementFact('basura')).toEqual({ state: 'nomap' });
  });

  it('parseFocus: OK/GONE/NOSIG/NOMAP', () => {
    expect(parseFocus('UIFOC OK 10 20\n')).toEqual({ state: 'ok', x: 10, y: 20 });
    expect(parseFocus('UIFOC GONE')).toEqual({ state: 'gone' });
    expect(parseFocus('UIFOC NOSIG')).toEqual({ state: 'gone' });
    expect(parseFocus('UIFOC NOMAP')).toEqual({ state: 'nomap' });
    expect(parseFocus('basura')).toEqual({ state: 'unknown' });
  });

  it('parseRefind: ONE/AMBIGUOUS/GONE/NOSIG/NOMAP', () => {
    expect(parseRefind('UIFND ONE 30 40\n')).toEqual({ state: 'one', x: 30, y: 40 });
    expect(parseRefind('UIFND AMBIGUOUS')).toEqual({ state: 'many' });
    expect(parseRefind('UIFND NOSIG')).toEqual({ state: 'gone' });
    expect(parseRefind('UIFND GONE')).toEqual({ state: 'gone' });
    expect(parseRefind('UIFND NOMAP')).toEqual({ state: 'nomap' });
    expect(parseRefind('basura')).toEqual({ state: 'unknown' });
  });
});

describe('política de identidad a precisión completa (lógica real, árbol sintético)', () => {
  it('B: identidad exacta y contenedor original vivo => ok en el punto nuevo', () => {
    expect(decideCachedElement(fact({ fact: { x: 1500, y: 700 } }), el())).toEqual({
      state: 'ok',
      x: 1500,
      y: 700,
    });
  });

  it('A: contenedor distinto o muerto (sameRoot false) => refind, nunca clic a ciegas', () => {
    expect(decideCachedElement(fact({ fact: { sameRoot: false } }), el())).toEqual({
      state: 'refind',
    });
  });

  it('A: control deshabilitado => no se usa; solo cabe reencuentro que confirme habilitado', () => {
    expect(decideCachedElement(fact({ fact: { enabled: false } }), el())).toEqual({
      state: 'refind',
    });
  });

  it('A: la identidad se compara a precisión completa (espacios y longitud importan)', () => {
    // clean() colapsaría 'Guardar  ' a 'Guardar': la comparación es cruda y debe fallar:
    expect(decideCachedElement(fact({ fact: { name: 'Guardar  ' } }), el())).toEqual({
      state: 'refind',
    });
    expect(decideCachedElement(fact({ fact: { name: 'GuardarX' } }), el())).toEqual({
      state: 'refind',
    });
    expect(decideCachedElement(fact({ fact: { automationId: '2' } }), el())).toEqual({
      state: 'refind',
    });
    expect(decideCachedElement(fact({ fact: { type: 'Edit' } }), el())).toEqual({
      state: 'refind',
    });
  });

  it('A: sin firma del mapa NO hay bypass: gone aunque los hechos parezcan buenos', () => {
    expect(decideCachedElement(fact(), undefined)).toEqual({
      state: 'gone',
      reason: 'unsigned',
    });
  });

  it('A: GONE/NOMAP del host pasan tal cual', () => {
    expect(decideCachedElement({ state: 'gone' }, el())).toEqual({ state: 'gone' });
    expect(decideCachedElement({ state: 'nomap' }, el())).toEqual({ state: 'nomap' });
  });

  it('decideRefind: única coincidencia => refound; ambiguo/cero/muerto => fallo cerrado', () => {
    expect(decideRefind({ state: 'one', x: 1500, y: 700 })).toEqual({
      state: 'ok',
      x: 1500,
      y: 700,
      refound: true,
    });
    expect(decideRefind({ state: 'many' })).toEqual({ state: 'gone', reason: 'ambiguous' });
    expect(decideRefind({ state: 'none' })).toEqual({ state: 'gone' });
    expect(decideRefind({ state: 'gone' })).toEqual({ state: 'gone' });
    expect(decideRefind({ state: 'nomap' })).toEqual({ state: 'nomap' });
  });

  it('expectedElementOf solo sirve el elemento del mapa compartido vigente', () => {
    shareMap(parseMap(DUMP, 'm-ok'));
    expect(expectedElementOf('m-ok', 8)?.identity?.name).toBe('Guardar');
    expect(expectedElementOf('otro-mapa', 8)).toBeUndefined();
    expect(expectedElementOf('m-ok', 99)).toBeUndefined();
    shareMap(null);
    expect(expectedElementOf('m-ok', 8)).toBeUndefined();
  });
});

describe('resolveElementLookup: orquestación real con salidas sintéticas del host', () => {
  function host(outputs: Record<string, string>) {
    const ran: string[] = [];
    return {
      ran,
      runPs: async (script: string) => {
        if (script.includes("'UIEL NOMAP'")) ran.push('facts');
        else if (script.includes("'UIFOC NOMAP'")) ran.push('focus');
        else if (script.includes("'UIFND NOMAP'")) ran.push('refind');
        const key = ran.at(-1) as string;
        return { stdout: outputs[key] ?? 'UIEL NOMAP' };
      },
    };
  }
  const okFacts = 'UIEL OK 1355 936 {"t":"Button","n":"Guardar","a":"1","sr":true,"en":true}';
  const expected = el();

  it('B: hechos verificados => punto directo, sin llamar al script de foco', async () => {
    const h = host({ facts: okFacts });
    await expect(resolveElementLookup(h.runPs, 'm1', 8, 'point', expected)).resolves.toEqual({
      state: 'ok',
      x: 1355,
      y: 936,
    });
    expect(h.ran).toEqual(['facts']);
  });

  it('B: con focus se revalida en la operación protegida antes de enfocar', async () => {
    const h = host({ facts: okFacts, focus: 'UIFOC OK 1355 936' });
    await expect(resolveElementLookup(h.runPs, 'm1', 8, 'focus', expected)).resolves.toEqual({
      state: 'ok',
      x: 1355,
      y: 936,
    });
    expect(h.ran).toEqual(['facts', 'focus']);
  });

  it('A: si la operación de foco falla la revalidación nativa, NO hay foco', async () => {
    const h = host({ facts: okFacts, focus: 'UIFOC GONE' });
    await expect(resolveElementLookup(h.runPs, 'm1', 8, 'focus', expected)).resolves.toEqual({
      state: 'gone',
    });
  });

  it('A: hechos que no coinciden => reencuentro único acotado => refound', async () => {
    const h = host({
      facts: 'UIEL OK 100 100 {"t":"Button","n":"Borrar","a":"9","sr":false,"en":true}',
      refind: 'UIFND ONE 1500 700',
    });
    await expect(resolveElementLookup(h.runPs, 'm1', 8, 'point', expected)).resolves.toEqual({
      state: 'ok',
      x: 1500,
      y: 700,
      refound: true,
    });
    expect(h.ran).toEqual(['facts', 'refind']);
  });

  it('A: ambiguo o sin firma => fallo cerrado sin foco ni clic', async () => {
    const h1 = host({
      facts: 'UIEL OK 100 100 {"t":"Button","n":"Borrar","a":"9","sr":false,"en":true}',
      refind: 'UIFND AMBIGUOUS',
    });
    await expect(resolveElementLookup(h1.runPs, 'm1', 8, 'focus', expected)).resolves.toEqual({
      state: 'gone',
      reason: 'ambiguous',
    });
    expect(h1.ran).toEqual(['facts', 'refind']);
    const h2 = host({ facts: okFacts });
    await expect(resolveElementLookup(h2.runPs, 'm1', 8, 'focus', undefined)).resolves.toEqual({
      state: 'gone',
      reason: 'unsigned',
    });
    expect(h2.ran).toEqual([]);
  });
});

describe('computer: la selección segura queda cableada a las acciones por elemento', () => {
  it('un elemento reencontrado por identidad se clica en su sitio NUEVO, no en el viejo', async () => {
    const f = fake({ lookup: () => ({ state: 'ok', x: 1500, y: 700, refound: true }) });
    const tool = createComputerTool(cfg(), f.backend);
    await tool.execute('1', { action: 'screenshot', map: true });
    const out = await tool.execute('2', { action: 'click', element: 8 });
    expect(f.calls.slice(2)).toEqual(['lookup:8:point', 'click:1500,700']);
    expect(text(out)).toContain('Clic en el elemento 8 (Botón «Guardar») en 1500,700');
  });

  it('identidad ambigua: fallo seguro, sin clic a ciegas ni a coordenadas del mapa', async () => {
    const f = fake({ lookup: () => ({ state: 'gone', reason: 'ambiguous' }) });
    const tool = createComputerTool(cfg(), f.backend);
    await tool.execute('1', { action: 'screenshot', map: true });
    await expect(tool.execute('2', { action: 'click', element: 8 })).rejects.toThrow(
      /ya no está en pantalla/,
    );
    expect(f.calls.some((c) => c.startsWith('click:'))).toBe(false);
  });

  it('sin mapa vivo no hay coordenadas guardadas: pide captura nueva', async () => {
    const f = fake();
    const tool = createComputerTool(cfg(), f.backend);
    await tool.execute('1', { action: 'screenshot', map: true });
    await expect(tool.execute('2', { action: 'click', element: 8 })).rejects.toThrow(
      /no puedo verificar el elemento 8 .*sin el mapa vivo/,
    );
    expect(f.calls.some((c) => c.startsWith('click:'))).toBe(false);
  });
});
