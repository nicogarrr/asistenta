import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { BrowserService } from '../src/browser/service.js';
import { createBrowserTool } from '../src/tools/browser.js';
import { describeBrowser } from './helpers/real-browser.js';

describeBrowser('directional scroll on a named panel', () => {
  const root = mkdtempSync(join(tmpdir(), 'pa-scroll-panel-'));
  const scope = 'scroll-panel#main';
  const service = new BrowserService({
    channel: (process.env.PA_BROWSER_CHANNEL ?? 'chromium') as 'chrome' | 'msedge' | 'chromium',
    profilesDir: root,
    timeoutMs: 6000,
    policy: {
      allowPrivateHosts: true,
      autoApprove: true,
      approve: async () => true,
      adSkipIntervalMs: 0,
    },
  });
  const tool = createBrowserTool(service, () => scope);
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><main id="panel" class="results" data-pa-ref="e812" style="height:160px;overflow:auto"><h2 id="heading">Resultados</h2><div style="height:700px">Listado</div><button id="last">Fin de la lista</button></main>
      <section id="strip" style="width:210px;overflow-x:auto"><div style="width:910px">Productos</div></section>
      <aside id="panel2" class="results" style="height:100px;overflow:auto"><div style="height:600px">Más resultados</div></aside>
      <div style="height:1800px"></div>`);
  });
  let url: string;
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await service.closeAll();
    server.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function scroll(args: { selector?: string; direction?: string; amount?: number }) {
    return tool.execute('scroll-fixture', { action: 'scroll', ...args } as never);
  }

  async function inspect(): Promise<{
    page: number;
    panel: number;
    strip: number;
    tailVisible: boolean;
  }> {
    const result = await service.execJs(
      scope,
      `return await page.evaluate(() => {
      const panel = document.querySelector('#panel');
      const strip = document.querySelector('#strip');
      const tail = document.querySelector('#last').getBoundingClientRect();
      const box = panel.getBoundingClientRect();
      return JSON.stringify({ page: window.scrollY, panel: panel.scrollTop, strip: strip.scrollLeft, tailVisible: tail.top >= box.top && tail.bottom <= box.bottom });
    });`,
    );
    return JSON.parse(result.text);
  }

  it('does not move either panel or the page for ambiguous, missing, or nonliteral CSS', async () => {
    await service.open(scope, url, { visible: false });
    const offsets = async () => {
      const r = await service.execJs(
        scope,
        `return await page.evaluate(() => JSON.stringify([
        window.scrollY, document.querySelector('#panel').scrollTop, document.querySelector('#panel2').scrollTop
      ]));`,
      );
      return JSON.parse(r.text);
    };
    expect(await offsets()).toEqual([0, 0, 0]);
    for (const [selector, reason] of [
      ['.results', 'varios elementos'],
      ['#missing-panel', 'ningún elemento'],
      ['Resultados', 'ningún elemento'],
      ['text=Resultados', 'CSS válido'],
      ['html', 'quita selector'],
    ] as const) {
      await expect(scroll({ selector, direction: 'down', amount: 100 })).rejects.toThrow(reason);
      expect(await offsets()).toEqual([0, 0, 0]);
    }
    const byRef = await scroll({ selector: '@e812', direction: 'down', amount: 100 });
    expect(byRef.details).toMatchObject({ targetScroll: 'moved', scrollY: 100 });
    expect(await offsets()).toEqual([0, 100, 0]);
  }, 15000);

  it('does not scroll the viewport or choose an ancestor for a non-scrollable target', async () => {
    await service.open(scope, url, { visible: false });
    const before = await inspect();
    const heading = await scroll({ selector: '#heading', direction: 'down', amount: 350 });
    expect(heading.details).toMatchObject({
      targetScroll: 'not_scrollable',
      scrollY: 0,
      maxScrollY: 0,
    });
    expect(heading.content[0]).toMatchObject({
      text: expect.stringContaining('no es desplazable'),
    });
    expect(await inspect()).toEqual(before);
    const wrongWay = await scroll({ selector: '#last', direction: 'up', amount: 120 });
    expect(wrongWay.details).toMatchObject({ targetScroll: 'not_scrollable' });
    expect(await inspect()).toEqual(before);
  }, 15000);

  it('measures actual vertical movement and both limits on the named panel', async () => {
    await service.open(scope, url, { visible: false });
    const down = await scroll({ selector: '#panel', direction: 'down', amount: 350 });
    const actual = await inspect();
    expect(actual).toMatchObject({ page: 0, panel: 350, strip: 0, tailVisible: false });
    expect(down.details).toMatchObject({ targetScroll: 'moved', scrollY: actual.panel });
    const bottom = await scroll({ selector: '#panel', direction: 'bottom' });
    const end = await inspect();
    expect(end).toMatchObject({ page: 0, tailVisible: true });
    expect(end.panel).toBeGreaterThan(350);
    expect(bottom.details).toMatchObject({
      targetScroll: 'moved',
      scrollY: end.panel,
      maxScrollY: end.panel,
    });
    const repeat = await scroll({ selector: '#panel', direction: 'bottom' });
    expect(repeat.details).toMatchObject({
      targetScroll: 'unchanged',
      scrollY: end.panel,
      maxScrollY: end.panel,
    });
    expect(repeat.content[0]).toMatchObject({ text: expect.stringContaining('sin movimiento') });
    expect(await inspect()).toEqual(end);
    expect((await scroll({ selector: '#panel', direction: 'top' })).details).toMatchObject({
      targetScroll: 'moved',
      scrollY: 0,
    });
    expect((await scroll({ selector: '#panel', direction: 'up' })).details).toMatchObject({
      targetScroll: 'unchanged',
      scrollY: 0,
    });
    expect(await inspect()).toEqual({ ...end, panel: 0, tailVisible: false });
  });

  it('measures horizontal movement without changing panel or page offset', async () => {
    await service.open(scope, url, { visible: false });
    const right = await scroll({ selector: '#strip', direction: 'right', amount: 250 });
    expect(right.details).toMatchObject({
      targetScroll: 'moved',
      scrollX: 250,
      maxScrollX: 700,
      scrollY: 0,
      maxScrollY: 0,
    });
    expect(await inspect()).toMatchObject({ page: 0, panel: 0, strip: 250 });
    const left = await scroll({ selector: '#strip', direction: 'left', amount: 100 });
    expect(left.details).toMatchObject({ targetScroll: 'moved', scrollX: 150, maxScrollX: 700 });
    const wrongAxis = await scroll({ selector: '#strip', direction: 'down' });
    expect(wrongAxis.details).toMatchObject({
      targetScroll: 'not_scrollable',
      scrollX: 150,
      maxScrollY: 0,
    });
    expect(await inspect()).toMatchObject({ page: 0, panel: 0, strip: 150 });
  });

  it('keeps reveal without direction and viewport scroll without selector', async () => {
    await service.open(scope, url, { visible: false });
    const revealed = await scroll({ selector: '#last' });
    expect(revealed.content[0]).toMatchObject({
      text: expect.stringContaining('Scrolled (into view)'),
    });
    const shown = await inspect();
    expect(shown).toMatchObject({ page: 0, tailVisible: true });
    expect(shown.panel).toBeGreaterThan(0);
    const viewport = await scroll({ direction: 'down', amount: 120 });
    expect(viewport.details).toMatchObject({ scrollY: 120 });
    expect(await inspect()).toMatchObject({ page: 120, panel: shown.panel });
  });
});
