import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { BrowserService } from '../src/browser/service.js';

import { createBrowserTool } from '../src/tools/browser.js';
import { describeBrowser } from './helpers/real-browser.js';

describeBrowser('wait in an explicit iframe', () => {
  const root = mkdtempSync(join(tmpdir(), 'pa-wait-frame-'));
  const scope = 'wait-frame#main';
  const target = { selector: '', text: 'Turno confirmado' };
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
  const server = createServer((req, res) => {
    const pending = '<p>En trámite</p>';
    const confirmed = '<p id="result">Turno confirmado</p>';
    const clipped = (html: string) =>
      `<section style="height:0; overflow:hidden">${html}</section>`;
    const firstCopy = '<p id="first-copy">Turno confirmado</p>';
    const secondCopy = '<p id="second-copy">Turno confirmado</p>';
    const frame = (id: string, source: string, attrs = '') =>
      `<iframe id="${id}" class="form" src="/${source}" ${attrs}></iframe>`;
    const advance = (body: string) => `<script>window.advance = () => { ${body} };</script>`;
    const replaceText = advance(
      `document.querySelector('iframe').contentDocument.body.innerHTML = ${JSON.stringify(confirmed)}`,
    );
    const fixtures: Record<string, string> = {
      '/pending': pending,
      '/confirmed': confirmed,
      '/hidden-text': '<p style="opacity:0">Turno confirmado</p>',
      '/normal': `<p>Panel principal</p>${frame('wanted', 'pending')}${replaceText}`,
      '/other': `${frame('wanted', 'pending')}${frame('other', 'confirmed')}`,
      '/hidden': `${frame('wanted', 'confirmed', 'style="display:none"')}`,
      '/hidden-ancestor': `<section style="opacity:0">${frame('wanted', 'confirmed')}</section>`,
      '/hidden-message': frame('wanted', 'hidden-text'),
      '/clipped-frame': `<section style="height:0; overflow:hidden">${frame('wanted', 'confirmed')}</section>`,
      '/partly-clipped-frame': `<section style="height:6px; overflow:hidden">${frame('wanted', 'confirmed')}</section>`,
      '/opening-frame': `<section id="panel" style="height:0; overflow:hidden">${frame('wanted', 'confirmed')}</section>${advance("document.querySelector('#panel').style.height = '200px'")}`,
      '/clipped-content':
        '<section style="height:0; overflow:hidden"><p id="result">Turno confirmado</p></section>',
      '/clipped-message': frame('wanted', 'clipped-content'),
      '/clipped-text-only':
        '<p id="result" style="height:20px;overflow:hidden;padding:0;text-indent:400px;white-space:nowrap">Turno confirmado</p>',
      '/clipped-run': frame('wanted', 'clipped-text-only'),
      '/copy-visible': clipped(firstCopy) + secondCopy,
      '/copies-clipped': clipped(firstCopy) + clipped(secondCopy),
      '/first-copy-clipped': frame('wanted', 'copy-visible'),
      '/all-copies-clipped': frame('wanted', 'copies-clipped'),
      '/swap': `${frame('wanted', 'pending')}${advance(`document.querySelector('#wanted').outerHTML = ${JSON.stringify(frame('wanted', 'confirmed'))}`)}`,
      '/renavigate': `${frame('wanted', 'pending')}${advance("document.querySelector('#wanted').src = '/confirmed'")}`,
      '/too-late': `${frame('wanted', 'pending')}${replaceText}`,
      '/sandbox': frame('wanted', 'confirmed', 'sandbox'),
    };
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><body>${fixtures[req.url ?? ''] ?? pending}</body>`);
  });
  let base: string;

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await service.closeAll();
    server.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function open(fixture: string): Promise<void> {
    await service.open(scope, `${base}/${fixture}`, { visible: false });
  }

  async function readFrame(id: string, expected: string): Promise<void> {
    const oracle = await service.execJs(
      scope,
      `return await page.frameLocator('#${id}').locator('p').innerText();`,
    );
    expect(oracle.text).toBe(expected);
  }

  async function arm(ms: number): Promise<void> {
    const armed = await service.execJs(
      scope,
      `return await page.evaluate(() => { setTimeout(window.advance, ${ms}); return 'armed'; });`,
    );
    expect(armed.text).toBe('armed');
  }

  it('waits for text in the selected frame and keeps the no-frame path', async () => {
    await open('normal');
    expect((await service.waitFor(scope, { text: 'Panel principal' }, 500)).ok).toBe(true);
    await readFrame('wanted', 'En trámite');
    await arm(350);
    const tool = createBrowserTool(service, () => scope);
    const result = await tool.execute('wait-fixture', {
      action: 'wait_for',
      frame: '#wanted',
      with: target.text,
      timeoutMs: 1300,
    });
    expect(result.details).toMatchObject({ ok: true, waitedFor: target.text });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('iframe «#wanted»') });
    await readFrame('wanted', target.text);
    expect(
      (await service.waitForInFrame(scope, '#wanted', { selector: '#result', text: '' }, 600)).ok,
    ).toBe(true);
  }, 15000);

  it('does not match in other frames or accept a non-unique frame selector', async () => {
    await open('other');
    await readFrame('other', target.text);
    await readFrame('wanted', 'En trámite');
    expect((await service.waitForInFrame(scope, '#wanted', target, 300)).ok).toBe(false);
    const ambiguous = await service.waitForInFrame(scope, '.form', target, 400);
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.reason).toContain('único');
  });

  it.each(['hidden', 'hidden-ancestor', 'hidden-message', 'sandbox'])(
    'does not confirm %s content',
    async (fixture) => {
      await open(fixture);
      await readFrame('wanted', target.text);
      const result = await service.waitForInFrame(scope, '#wanted', target, 250);
      expect(result.ok).toBe(false);
      expect(result.reason).toContain('No comprobado');
    },
  );

  it.each(['clipped-frame', 'partly-clipped-frame', 'clipped-message', 'clipped-run'])(
    'does not confirm %s even though the DOM contains the text',
    async (fixture) => {
      await open(fixture);
      await readFrame('wanted', target.text);
      const budget = 220;
      const result = await service.waitForInFrame(scope, '#wanted', target, budget);
      expect(result.ok).toBe(false);
      expect(result.reason).toContain('No comprobado');
      expect(result.waitedMs).toBeGreaterThanOrEqual(budget - 10);
      expect(result.waitedMs).toBeLessThan(budget + 200);
      if (fixture !== 'clipped-run') {
        const bySelector = await service.waitForInFrame(
          scope,
          '#wanted',
          { selector: '#result', text: '' },
          budget,
        );
        expect(bySelector.ok).toBe(false);
        expect(bySelector.waitedMs).toBeLessThan(budget + 200);
      }
    },
  );

  it.each([
    ['first-copy-clipped', true],
    ['all-copies-clipped', false],
  ] as const)('checks every matching copy in the same frame: %s', async (fixture, expected) => {
    await open(fixture);
    const loaded = await service.execJs(
      scope,
      `return await page.frameLocator('#wanted').locator('#second-copy').innerText();`,
    );
    expect(loaded.text).toBe(target.text);
    // Independent DOM and hit-test oracle: both copies exist in this order,
    // but only the second can be painted at the center of its text.
    const oracle = await service.execJs(
      scope,
      `return await page.evaluate(() => {
      const doc = document.querySelector('#wanted').contentDocument;
      const readings = Array.from(doc.querySelectorAll('p')).map((el) => {
        const range = doc.createRange();
        range.selectNodeContents(el);
        const rect = range.getBoundingClientRect();
        return { text: el.textContent, hit: doc.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === el };
      });
      return JSON.stringify(readings);
    });`,
    );
    expect(JSON.parse(oracle.text)).toEqual([
      { text: target.text, hit: false },
      { text: target.text, hit: expected },
    ]);
    const budget = 400;
    const result = await service.waitForInFrame(scope, '#wanted', target, budget);
    expect(result.ok).toBe(expected);
    expect(result.waitedMs).toBeLessThan(budget + 200);
    if (!expected) {
      expect(result.reason).toContain('No comprobado');
      expect(result.waitedMs).toBeGreaterThanOrEqual(budget - 10);
    }
  });

  it('confirms the original frame when its panel opens within the same wait', async () => {
    await open('opening-frame');
    await readFrame('wanted', target.text);
    await arm(350);
    const result = await service.waitForInFrame(scope, '#wanted', target, 1300);
    expect(result.ok).toBe(true);
    expect(result.waitedMs).toBeGreaterThan(200);
  });

  it.each(['swap', 'renavigate'])('does not match new content after %s', async (fixture) => {
    await open(fixture);
    await readFrame('wanted', 'En trámite');
    await arm(350);
    const result = await service.waitForInFrame(scope, '#wanted', target, 1300);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('cambió');
    await readFrame('wanted', target.text);
  });

  it('returns unverified at the original deadline even though text appears later', async () => {
    await open('too-late');
    await readFrame('wanted', 'En trámite');
    await arm(650);
    const result = await service.waitForInFrame(scope, '#wanted', target, 220);
    expect(result.ok).toBe(false);
    expect(result.waitedMs).toBeGreaterThanOrEqual(210);
    expect(result.waitedMs).toBeLessThan(500);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await readFrame('wanted', target.text);
  });
});
