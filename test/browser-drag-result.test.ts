import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { BrowserService } from '../src/browser/service.js';
import { createBrowserTool } from '../src/tools/browser.js';
import { itBrowser } from './helpers/real-browser.js';

function board(staticDest: boolean, accept = true) {
  return `<!doctype html><title>Organizar cajas</title>
  <ul id="list" style="width:280px"><li id="a" draggable="true">Alfa</li><li id="b" draggable="true">Beta</li><li id="c" draggable="true">Gamma</li></ul>
  <div id="dest" style="width:240px;height:90px;border:1px solid #999; margin-left:30px">Destino</div><output id="state">Sin guardar</output>
  <style>li{padding:10px;border:1px solid #999}</style>
  <script>
  const list=document.querySelector('#list'), fixed=document.querySelector('#dest');
  const dest=${staticDest ? 'fixed' : 'list'};
  const counts=window.counts={dragstart:0,dragover:0,drop:0};let source;
  list.addEventListener('dragstart',e=>{counts.dragstart++;source=e.target.closest('li');e.dataTransfer.setData('text/plain',source.id);e.dataTransfer.effectAllowed='move';});
  dest.addEventListener('dragover',e=>{
    ${accept ? "e.preventDefault();e.dataTransfer.dropEffect='move';" : ''}counts.dragover++;
    const over=e.target.closest('li');
    if(over&&source&&over!==source) list.insertBefore(source,over);
  });
  dest.addEventListener('drop',e=>{e.preventDefault();counts.drop++;document.querySelector('#state').textContent='Guardado: '+e.dataTransfer.getData('text/plain');});
  </script>`;
}

itBrowser(
  'distingue el gesto enviado del guardado en tres variantes de arrastre local',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'pa-drop-'));
    const service = new BrowserService({
      channel: process.env.PA_BROWSER_CHANNEL === 'chrome' ? 'chrome' : 'chromium',
      policy: {
        autoApprove: true,
        allowPrivateHosts: true,
        adSkipIntervalMs: 0,
        approve: async () => true,
      },
      profilesDir: root,
      timeoutMs: 6_000,
    });
    const server = createServer((q, r) => {
      r.setHeader('Content-Type', 'text/html');
      r.end(board(q.url === '/fixed', q.url !== '/rejected'));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const scope = 'testdrop#main';
    const tool = createBrowserTool(service, () => scope);
    try {
      for (const route of [
        '/fixed',
        '/reorder',
        '/rejected',
        '/fixed',
        '/reorder',
        '/rejected',
        '/fixed',
        '/reorder',
        '/rejected',
      ]) {
        await service.open(scope, base + route, { visible: false });
        const result = await tool.execute('id', {
          action: 'drag',
          selector: '#c',
          dest: route === '/fixed' ? '#dest' : '#a',
        } as never);
        const oracle = await service.execJs(
          scope,
          `return await page.evaluate(() => ({ counts: window.counts, order: [...document.querySelectorAll('#list li')].map(e=>e.id).join(''), committed: document.querySelector('#state').textContent }));`,
        );
        expect(result.details).toMatchObject({ ok: true, outcomeVerified: false });
        expect(oracle.text).toContain('dragstart: 1');
        expect(result.content[0]).toMatchObject({
          text: expect.stringContaining('No he comprobado que la página guardara el cambio'),
        });
        if (route === '/rejected') {
          expect(oracle.text).toContain('order: cab');
          expect(oracle.text).toContain('drop: 0');
          expect(oracle.text).toContain('committed: Sin guardar');
        } else {
          expect(oracle.text).toContain('drop: 1');
          expect(oracle.text).toContain('committed: Guardado: c');
        }
      }
    } finally {
      await service.closeAll();
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
  40000,
);
