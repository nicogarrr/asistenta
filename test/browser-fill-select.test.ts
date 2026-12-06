import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserService } from '../src/browser/service.js';
import { buildFillScript, createBrowserTool } from '../src/tools/browser.js';
import { describeBrowser } from './helpers/real-browser.js';

type Opt = { text: string; value: string; disabled?: boolean; groupDisabled?: boolean };

/** Un <select> falso con la API mínima que usa el script: evaluate, selectOption, fill. */
function fakeSelect(options: Opt[], opts: { ignoreSelect?: boolean } = {}) {
  let selected = 0;
  const calls: string[] = [];
  const el = {
    tagName: 'SELECT',
    get options() {
      return options.map((o) => ({
        text: ` ${o.text} `,
        value: o.value,
        // Como el DOM real: el atributo propio no cambia por estar en un optgroup desactivado.
        disabled: !!o.disabled,
        parentElement: o.groupDisabled ? { tagName: 'OPTGROUP', disabled: true } : null,
      }));
    },
    get selectedIndex() {
      return selected;
    },
  };
  const loc = {
    first: () => loc,
    evaluate: async (fn: (e: typeof el) => unknown) => fn(el),
    selectOption: async (o: { index: number }) => {
      calls.push(`select:${o.index}`);
      if (!opts.ignoreSelect) selected = o.index;
    },
    fill: async () => {
      calls.push('fill');
      throw new Error('Element is not an <input>');
    },
  };
  return { calls, page: { locator: () => loc, waitForTimeout: async () => {} } };
}

async function run(script: string, page: unknown): Promise<string> {
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  return new AsyncFunction('page', script)(page);
}

const CLASES: Opt[] = [
  { text: 'Elige', value: '' },
  { text: 'Turista', value: 't' },
  { text: 'Turista Plus', value: 'tp' },
  { text: 'Preferente', value: 'p' },
  { text: 'Agotada', value: 'x', disabled: true },
];

describe('buildFillScript con <select> nativo', () => {
  it('elige por texto exacto, sin mayúsculas ni espacios, y lo lee de vuelta', async () => {
    const { page, calls } = fakeSelect(CLASES);
    expect(await run(buildFillScript('#clase', ' preferente '), page)).toBe(
      'filled #clase (opción "Preferente")',
    );
    expect(calls).toEqual(['select:3']);
  });

  it('el texto exacto gana al parcial aunque cambien las mayúsculas', async () => {
    const { page, calls } = fakeSelect(CLASES);
    expect(await run(buildFillScript('#c', 'tURISTA'), page)).toBe('filled #c (opción "Turista")');
    expect(calls).toEqual(['select:1']);
  });

  it('elige por value', async () => {
    const { page, calls } = fakeSelect(CLASES);
    expect(await run(buildFillScript('#clase', 'p'), page)).toContain('Preferente');
    expect(calls).toEqual(['select:3']);
  });

  it('un texto parcial único vale; uno ambiguo no elige nada y lista las opciones', async () => {
    const a = fakeSelect(CLASES);
    expect(await run(buildFillScript('#c', 'prefer'), a.page)).toContain('Preferente');
    const b = fakeSelect(CLASES);
    const out = await run(buildFillScript('#c', 'turi'), b.page);
    // "Turista" es exacto para "turista", pero "turi" casa con dos: ambiguo.
    expect(out).toContain('no tiene la opción "turi"');
    expect(out).toContain('"Turista", "Turista Plus"');
    expect(b.calls).toEqual([]);
  });

  it('una opción inexistente o desactivada no se elige', async () => {
    const a = fakeSelect(CLASES);
    expect(await run(buildFillScript('#c', 'Business'), a.page)).toContain('no tiene la opción');
    const b = fakeSelect(CLASES);
    expect(await run(buildFillScript('#c', 'Agotada'), b.page)).toContain('no tiene la opción');
    expect(a.calls).toEqual([]);
    expect(b.calls).toEqual([]);
  });

  it('una opción dentro de un optgroup desactivado tampoco se elige', async () => {
    const { page, calls } = fakeSelect([
      ...CLASES.slice(0, 2),
      { text: 'Cabina VIP', value: 'vip', groupDisabled: true },
    ]);
    const out = await run(buildFillScript('#c', 'Cabina VIP'), page);
    expect(out).toContain('no tiene la opción');
    expect(out).not.toContain('Cabina VIP",');
    expect(calls).toEqual([]);
  });

  it('si la página no deja cambiar la lista, avisa en vez de decir filled', async () => {
    const { page } = fakeSelect(CLASES, { ignoreSelect: true });
    const out = await run(buildFillScript('#c', 'Preferente'), page);
    expect(out).toContain('ATENCIÓN');
    expect(out).toContain('quedó en "Elige"');
  });

  it('nunca llama a fill() sobre un select', async () => {
    const { page, calls } = fakeSelect(CLASES);
    await run(buildFillScript('#c', 'Turista'), page);
    expect(calls).not.toContain('fill');
  });
});

describeBrowser('fill sobre <select> en un navegador real', () => {
  const root = mkdtempSync(join(tmpdir(), 'pa-select-'));
  const service = new BrowserService({
    policy: {
      autoApprove: true,
      allowPrivateHosts: true,
      adSkipIntervalMs: 0,
      approve: async () => true,
    },
    channel: (process.env.PA_BROWSER_CHANNEL ?? 'chromium') as 'chrome' | 'msedge' | 'chromium',
    profilesDir: join(root, 'p'),
    timeoutMs: 15_000,
  });
  const tool = createBrowserTool(service, () => 'sel#main');
  const server = createServer((_q, r) => {
    r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    r.end(
      '<!doctype html><meta charset=utf-8><label for=clase>Clase</label><select id=clase><option value="">Elige</option><option value=t>Turista</option><option value=p>Preferente</option><optgroup label=Cerrado disabled><option value=vip>Cabina VIP</option></optgroup></select><select id=fijo disabled><option>Uno</option></select>',
    );
  });
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await service.open('sel#main', base, { visible: false });
  });
  afterAll(async () => {
    await service.closeAll();
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const call = async (args: Record<string, unknown>): Promise<string> =>
    ((await tool.execute('id', args as never)).content[0] as { text: string }).text;

  it('fill por selector y por etiqueta cambia el valor real del select', async () => {
    expect(await call({ action: 'fill', selector: '#clase', text: 'Preferente' })).toContain(
      'filled',
    );
    let v = await service.execJs('sel#main', 'return await page.locator("#clase").inputValue();');
    expect(v.text).toBe('p');
    expect(await call({ action: 'fill', selector: 'Clase', text: 'Turista' })).toContain('filled');
    v = await service.execJs('sel#main', 'return await page.locator("#clase").inputValue();');
    expect(v.text).toBe('t');
  });

  it('una opción de un optgroup desactivado no se elige (el atributo de la opción no lo dice)', async () => {
    const out = await call({ action: 'fill', selector: '#clase', text: 'Cabina VIP' });
    expect(out).toContain('no tiene la opción');
    const v = await service.execJs('sel#main', 'return await page.locator("#clase").inputValue();');
    expect(v.text).not.toBe('vip');
  });

  it('una opción que no existe deja el valor como estaba y lista las opciones', async () => {
    const out = await call({ action: 'fill', selector: '#clase', text: 'Business' });
    expect(out).toContain('"Turista", "Preferente"');
    const v = await service.execJs('sel#main', 'return await page.locator("#clase").inputValue();');
    expect(v.text).toBe('t');
  });
});
