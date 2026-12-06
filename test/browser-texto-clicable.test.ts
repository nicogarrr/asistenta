import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { BrowserService } from '../src/browser/service.js';
import { createBrowserTool } from '../src/tools/browser.js';
import { describeBrowser } from './helpers/real-browser.js';

const PAGE = `<!doctype html><meta charset=utf-8><title>Calendario</title>
<style>td{cursor:pointer;padding:8px}</style>
<table><tr>
<td role=gridcell id=a>17</td>
<td id=b>18</td>
<td id=c>Marzo</td>
</tr></table>
<ul><li id=l style="cursor:pointer">Opción libre</li><li id=n>Texto suelto</li></ul>
<p id=r></p>
<script>
for (const id of ['a','b','c','l'])
  document.getElementById(id).addEventListener('click',()=>{document.getElementById('r').textContent='clic '+id});
</script>`;

describeBrowser('texto clicable que no es botón ni enlace', () => {
  const root = mkdtempSync(join(tmpdir(), 'pa-txtclic-'));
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
  const scope = 'tc#main';
  const tool = createBrowserTool(service, () => scope);
  const server = createServer((_q, r) => {
    r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    r.end(PAGE);
  });
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await service.open(scope, base, { visible: false });
  });
  afterAll(async () => {
    await service.closeAll();
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const call = async (args: Record<string, unknown>): Promise<string> =>
    ((await tool.execute('id', args as never)).content[0] as { text: string }).text;
  const result = async (): Promise<string> =>
    (await service.execJs(scope, "return await page.locator('#r').textContent();")).text;

  it('clic por el texto "18" en un td sin rol ni nombre de botón, en menos de 1,5 s', async () => {
    const t0 = Date.now();
    const out = await call({ action: 'click', selector: '18' });
    const ms = Date.now() - t0;
    expect(out).not.toContain('no he podido');
    expect(await result()).toContain('clic b');
    expect(ms).toBeLessThan(1500);
  });

  it('clic en un gridcell por su texto', async () => {
    await call({ action: 'click', selector: '17' });
    expect(await result()).toContain('clic a');
  });

  it('clic en un li clicable por su texto', async () => {
    await call({ action: 'click', selector: 'Opción libre' });
    expect(await result()).toContain('clic l');
  });

  it('el snapshot lista celdas y li con cursor pointer, y no los que no lo tienen', async () => {
    const snap = await call({ action: 'snapshot' });
    expect(snap).toContain('"18"');
    expect(snap).toContain('"17"');
    expect(snap).toContain('"Opción libre"');
    expect(snap).not.toContain('"Texto suelto"');
  });

  it('un texto que no existe sigue fallando, y rápido', async () => {
    const t0 = Date.now();
    const out = await call({ action: 'click', selector: 'No existe 999' });
    expect(out).toMatch(/no he podido|not found|no encontr/i);
    expect(Date.now() - t0).toBeLessThan(6000);
  });
});
