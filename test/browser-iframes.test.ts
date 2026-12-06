import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserService, formatCompactSnapshot, type PageScan } from '../src/browser/service.js';
import { createBrowserTool } from '../src/tools/browser.js';
import { describeBrowser } from './helpers/real-browser.js';

const el = (name: string, kind = 'input', extra: object = {}) => ({
  index: 0,
  tag: kind,
  kind,
  role: null,
  name,
  value: null,
  selector: `#${name}`,
  openSuggestions: 0,
  ...extra,
});

describe('formatCompactSnapshot con iframes', () => {
  const base: PageScan = {
    title: 'Pago',
    url: 'https://tienda.example/pago',
    total: 1,
    openSuggestions: 0,
    openPanels: 0,
    suggestions: [],
    elements: [el('Aviso', 'button')],
  };

  it('sin iframes el texto no cambia', () => {
    expect(formatCompactSnapshot(base)).not.toContain('iframe');
  });

  it('lista lo de dentro del iframe por nombre visible, sin ref ni selector', () => {
    const out = formatCompactSnapshot({
      ...base,
      frames: [
        {
          url: 'https://pagos.example/form',
          elements: [
            el('Titular'),
            el('Número', 'input', { sensitive: true }),
            el('Guardar', 'button'),
          ],
        },
      ],
    });
    expect(out).toContain('Dentro del iframe 1 (https://pagos.example/form)');
    expect(out).toContain('[input] "Titular"');
    expect(out).toContain('"Número" [sensible]');
    expect(out).toContain('[button] "Guardar"');
    expect(out).not.toContain('#Titular');
  });
});

const HOST = (inner: string) =>
  `<!doctype html><meta charset=utf-8><title>Con iframe</title><h1>Pago</h1>
<button id=aviso>Guardar</button><p id=main-r></p>
<script>document.getElementById('aviso').addEventListener('click',()=>{document.getElementById('main-r').textContent='principal'});</script>
${inner}`;
const FRAME = `<!doctype html><meta charset=utf-8><label for=tit>Titular</label><input id=tit>
<button id=ok type=button>Enviar marco</button><button id=g type=button>Guardar</button><p id=r hidden></p>
<script>document.getElementById('ok').addEventListener('click',()=>{const r=document.getElementById('r');r.hidden=false;r.textContent='Guardado: '+document.getElementById('tit').value;});</script>`;

describeBrowser('iframes en un navegador real', () => {
  const root = mkdtempSync(join(tmpdir(), 'pa-iframes-'));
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
  const scope = 'if#main';
  const tool = createBrowserTool(service, () => scope);
  const server = createServer((q, r) => {
    const path = (q.url ?? '/').split('?')[0];
    r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (path === '/marco') r.end(FRAME);
    else if (path === '/dos')
      r.end(
        HOST('<iframe src="/marco" title="a"></iframe><iframe src="/marco" title="b"></iframe>'),
      );
    else if (path === '/sin') r.end(HOST(''));
    else
      r.end(
        HOST('<iframe id=m src="/marco" title="marco" style="width:420px;height:160px"></iframe>'),
      );
  });
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await service.closeAll();
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const call = async (args: Record<string, unknown>): Promise<string> =>
    ((await tool.execute('id', args as never)).content[0] as { text: string }).text;
  const open = async (path: string): Promise<void> => {
    await service.open(scope, `${base}${path}`, { visible: false });
    // The frame loads after the main document.
    await service.waitFor(scope, { text: 'Titular' }, 3000).catch(() => {});
  };
  const frameText = async (): Promise<string> =>
    (
      await service.execJs(
        scope,
        "const f = page.frames().find((x) => x.url().endsWith('/marco')); return f ? await f.evaluate(() => document.getElementById('r').textContent) : 'sin marco';",
      )
    ).text;

  it('el snapshot lista el formulario del iframe', async () => {
    await open('/');
    const snap = await call({ action: 'snapshot' });
    expect(snap).toContain('Dentro del iframe 1');
    expect(snap).toContain('"Titular"');
    expect(snap).toContain('"Enviar marco"');
  });

  it('fill y click por nombre visible actúan dentro del iframe', async () => {
    await open('/');
    expect(await call({ action: 'fill', selector: 'Titular', text: 'Nico Garcia' })).toContain(
      'filled',
    );
    await call({ action: 'click', selector: 'Enviar marco' });
    expect(await frameText()).toBe('Guardado: Nico Garcia');
  });

  it('un elemento de la página principal gana a uno con el mismo nombre del iframe', async () => {
    await open('/');
    await call({ action: 'click', selector: 'Guardar' });
    const main = await service.execJs(scope, 'return await page.locator("#main-r").textContent();');
    expect(main.text).toBe('principal');
  });

  it('una página sin iframes sigue resolviendo igual y un nombre inexistente sigue fallando', async () => {
    await open('/sin');
    const snap = await call({ action: 'snapshot' });
    expect(snap).not.toContain('Dentro del iframe');
    const out = await call({ action: 'click', selector: 'Botón que no existe' });
    expect(out).toContain('No he podido');
  });

  it('con dos iframes iguales actúa en el primero y no revienta', async () => {
    await open('/dos');
    expect(await call({ action: 'fill', selector: 'Titular', text: 'Ana' })).toContain('filled');
  });
});
