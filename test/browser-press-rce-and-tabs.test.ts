import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserService as BrowserServiceType } from '../src/browser/service.js';
import { createBrowserTool } from '../src/tools/browser.js';

interface FakeLocator {
  first: () => FakeLocator;
  isVisible: () => Promise<boolean>;
  press: (key: string) => Promise<void>;
  click: () => Promise<void>;
  scrollIntoViewIfNeeded: () => Promise<void>;
  evaluate: <T, A>(fn: (el: unknown, arg: A) => T, arg: A) => Promise<T>;
}

interface FakePage {
  urlValue: string;
  titleValue: string;
  closed: boolean;
  scrollX: number;
  scrollY: number;
  maxScrollY: number;
  maxScrollX: number;
  visibleSelectors: Set<string>;
  scrollableContainers: Map<
    string,
    {
      scrollLeft: number;
      scrollTop: number;
      scrollWidth: number;
      clientWidth: number;
      scrollHeight: number;
      clientHeight: number;
      overflowX: string;
      overflowY: string;
    }
  >;
  scanElements: Array<{
    index: number;
    tag: string;
    kind: string;
    role: string | null;
    name: string;
    value: string | null;
    selector: string;
    openSuggestions: number;
  }>;
  pressedKeys: Array<{ selector: string; key: string }>;
  scrolledIntoView: string[];
  bringToFrontCalls: number;
  listeners: Map<string, Array<(...args: unknown[]) => void>>;
  on: (event: string, cb: (...args: unknown[]) => void) => void;
  emit: (event: string, ...args: unknown[]) => void;
  url: () => string;
  title: () => Promise<string>;
  isClosed: () => boolean;
  close: () => Promise<void>;
  bringToFront: () => Promise<void>;
  goto: (url: string) => Promise<{ status: () => number; serverAddr: () => Promise<null> }>;
  goBack: () => Promise<null>;
  mainFrame: () => object;
  frames: () => object[];
  addInitScript: () => Promise<void>;
  addScriptTag: () => Promise<void>;
  locator: (selector: string) => FakeLocator;
  getByRole: () => FakeLocator;
  getByText: () => FakeLocator;
  getByLabel: () => FakeLocator;
  getByPlaceholder: () => FakeLocator;
  evaluate: <T, A>(fn: (arg: A) => T, arg?: A) => Promise<T>;
}

const state = vi.hoisted(() => ({
  pages: [] as FakePage[],
  contextListeners: new Map<string, Array<(...args: unknown[]) => void>>(),
  newPageFactory: null as (() => FakePage) | null,
}));

function invisibleLocator(): FakeLocator {
  const loc: FakeLocator = {
    first: () => loc,
    isVisible: async () => false,
    press: async () => undefined,
    click: async () => undefined,
    scrollIntoViewIfNeeded: async () => undefined,
    evaluate: async () => {
      throw new Error('not visible');
    },
  };
  return loc;
}

function makeFakeLocator(page: FakePage, selector: string): FakeLocator {
  const loc: FakeLocator = {
    first: () => loc,
    isVisible: async () => page.visibleSelectors.has(selector),
    press: async (key: string) => {
      page.pressedKeys.push({ selector, key });
    },
    click: async () => undefined,
    scrollIntoViewIfNeeded: async () => {
      page.scrolledIntoView.push(selector);
      page.scrollY = Math.min(page.maxScrollY, 950);
    },
    evaluate: async <T, A>(fn: (el: unknown, arg: A) => T, arg: A): Promise<T> => {
      const box = page.scrollableContainers.get(selector);
      if (!box) {
        return runWithDom(page, null, () => fn(fakeElement(null), arg));
      }
      return runWithDom(page, box, () => fn(fakeElement(box), arg));
    },
  };
  return loc;
}

function fakeElement(
  box: {
    scrollLeft: number;
    scrollTop: number;
    scrollWidth: number;
    clientWidth: number;
    scrollHeight: number;
    clientHeight: number;
    overflowX: string;
    overflowY: string;
  } | null,
) {
  if (!box) {
    return {
      scrollLeft: 0,
      scrollTop: 0,
      scrollWidth: 100,
      clientWidth: 100,
      scrollHeight: 40,
      clientHeight: 40,
      scrollBy: () => undefined,
      scrollTo: () => undefined,
    };
  }
  return {
    get scrollLeft() {
      return box.scrollLeft;
    },
    get scrollTop() {
      return box.scrollTop;
    },
    scrollWidth: box.scrollWidth,
    clientWidth: box.clientWidth,
    scrollHeight: box.scrollHeight,
    clientHeight: box.clientHeight,
    scrollBy(opts: { left?: number; top?: number }) {
      const maxX = Math.max(0, box.scrollWidth - box.clientWidth);
      const maxY = Math.max(0, box.scrollHeight - box.clientHeight);
      if (typeof opts.left === 'number') {
        box.scrollLeft = Math.max(0, Math.min(maxX, box.scrollLeft + opts.left));
      }
      if (typeof opts.top === 'number') {
        box.scrollTop = Math.max(0, Math.min(maxY, box.scrollTop + opts.top));
      }
    },
    scrollTo(opts: { left?: number; top?: number }) {
      const maxX = Math.max(0, box.scrollWidth - box.clientWidth);
      const maxY = Math.max(0, box.scrollHeight - box.clientHeight);
      if (typeof opts.left === 'number') {
        box.scrollLeft = Math.max(0, Math.min(maxX, opts.left));
      }
      if (typeof opts.top === 'number') {
        box.scrollTop = Math.max(0, Math.min(maxY, opts.top));
      }
    },
  };
}

function runWithDom<T>(
  page: FakePage,
  box: { overflowX: string; overflowY: string } | null,
  cb: () => T,
): T {
  const g = globalThis as Record<string, unknown>;
  const prevWindow = g.window;
  const prevDocument = g.document;
  const prevGetComputedStyle = g.getComputedStyle;
  g.window = {
    innerHeight: 600,
    innerWidth: 800,
    get scrollX() {
      return page.scrollX;
    },
    get scrollY() {
      return page.scrollY;
    },
    scrollBy(opts: { left?: number; top?: number }) {
      if (typeof opts.left === 'number') {
        page.scrollX = Math.max(0, Math.min(page.maxScrollX, page.scrollX + opts.left));
      }
      if (typeof opts.top === 'number') {
        page.scrollY = Math.max(0, Math.min(page.maxScrollY, page.scrollY + opts.top));
      }
    },
    scrollTo(opts: { left?: number; top?: number }) {
      if (typeof opts.left === 'number') {
        page.scrollX = Math.max(0, Math.min(page.maxScrollX, opts.left));
      }
      if (typeof opts.top === 'number') {
        page.scrollY = Math.max(0, Math.min(page.maxScrollY, opts.top));
      }
    },
  };
  const queriedStyles = new WeakMap<object, { overflowX: string; overflowY: string }>();
  g.document = {
    querySelectorAll: (selector: string) => {
      const matches: Array<ReturnType<typeof fakeElement> & { getClientRects: () => number[] }> =
        [];
      if (page.visibleSelectors.has(selector)) {
        const panel = page.scrollableContainers.get(selector) ?? null;
        const node = Object.assign(fakeElement(panel), { getClientRects: () => [1] });
        if (panel) queriedStyles.set(node, panel);
        matches.push(node);
      }
      return { length: matches.length, item: (index: number) => matches[index] };
    },
    body: { innerText: '' },
    scrollingElement: {
      scrollHeight: page.maxScrollY + 600,
      scrollWidth: page.maxScrollX + 800,
    },
    documentElement: {
      scrollHeight: page.maxScrollY + 600,
      scrollWidth: page.maxScrollX + 800,
    },
  };
  g.getComputedStyle = (node?: object) => {
    const style = (node ? queriedStyles.get(node) : undefined) ?? box;
    return { overflowX: style?.overflowX ?? 'visible', overflowY: style?.overflowY ?? 'visible' };
  };
  try {
    return cb();
  } finally {
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
    if (prevDocument === undefined) delete g.document;
    else g.document = prevDocument;
    if (prevGetComputedStyle === undefined) delete g.getComputedStyle;
    else g.getComputedStyle = prevGetComputedStyle;
  }
}

function createFakePage(initialUrl = 'about:blank', initialTitle = ''): FakePage {
  const mainFrameObj = {};
  const page: FakePage = {
    urlValue: initialUrl,
    titleValue: initialTitle,
    closed: false,
    scrollX: 0,
    scrollY: 0,
    maxScrollY: 1800,
    maxScrollX: 800,
    visibleSelectors: new Set<string>(),
    scrollableContainers: new Map(),
    scanElements: [],
    pressedKeys: [],
    scrolledIntoView: [],
    bringToFrontCalls: 0,
    listeners: new Map(),
    on(event, cb) {
      const list = page.listeners.get(event) ?? [];
      list.push(cb);
      page.listeners.set(event, list);
    },
    emit(event, ...args) {
      for (const cb of page.listeners.get(event) ?? []) {
        cb(...args);
      }
    },
    url: () => page.urlValue,
    title: async () => page.titleValue,
    isClosed: () => page.closed,
    close: async () => {
      if (page.closed) return;
      page.closed = true;
      state.pages = state.pages.filter((p) => p !== page);
      page.emit('close');
    },
    bringToFront: async () => {
      page.bringToFrontCalls++;
    },
    goto: async (url: string) => {
      page.urlValue = url;
      page.titleValue = `Title for ${url}`;
      return {
        status: () => 200,
        serverAddr: async () => null,
      };
    },
    goBack: async () => null,
    mainFrame: () => mainFrameObj,
    frames: () => [mainFrameObj],
    addInitScript: async () => undefined,
    addScriptTag: async () => undefined,
    locator: (selector: string) => makeFakeLocator(page, selector),
    getByRole: () => invisibleLocator(),
    getByText: () => invisibleLocator(),
    getByLabel: () => invisibleLocator(),
    getByPlaceholder: () => invisibleLocator(),
    evaluate: async <T, A>(fn: (arg: A) => T, arg?: A): Promise<T> => {
      if (Array.isArray(arg) && arg[0] === '__paScanPage') {
        return {
          title: page.titleValue,
          url: page.urlValue,
          total: page.scanElements.length,
          openSuggestions: 0,
          openPanels: 0,
          suggestions: [],
          elements: page.scanElements,
        } as unknown as T;
      }
      if (typeof fn === 'string') {
        return 'ok' as unknown as T;
      }
      return runWithDom(page, null, () => fn(arg as A));
    },
  };
  return page;
}

vi.mock('playwright', () => ({
  chromium: {
    launchPersistentContext: async () => {
      const first = createFakePage();
      state.pages = [first];
      state.contextListeners = new Map();
      return {
        pages: () => [...state.pages],
        newPage: async () => {
          const next = state.newPageFactory ? state.newPageFactory() : createFakePage();
          state.pages.push(next);
          for (const cb of state.contextListeners.get('page') ?? []) {
            cb(next);
          }
          return next;
        },
        setDefaultTimeout: () => undefined,
        setDefaultNavigationTimeout: () => undefined,
        route: async () => undefined,
        on: (event: string, cb: (...args: unknown[]) => void) => {
          const list = state.contextListeners.get(event) ?? [];
          list.push(cb);
          state.contextListeners.set(event, list);
        },
        close: async () => {
          for (const p of [...state.pages]) {
            p.closed = true;
          }
          state.pages = [];
        },
      };
    },
  },
}));

const { BrowserService, MAX_OPEN_TABS } = await import('../src/browser/service.js');

describe('browser press RCE fix, multi-tab, scroll, and dialog surfacing', () => {
  const root = mkdtempSync(join(tmpdir(), 'pa-press-tabs-'));
  let service: BrowserServiceType;

  const makeService = (opts?: { allowPrivateHosts?: boolean; approve?: () => Promise<boolean> }) =>
    new BrowserService({
      policy: {
        allowPrivateHosts: opts?.allowPrivateHosts ?? true,
        autoApprove: opts?.approve === undefined,
        adSkipIntervalMs: 0,
        approve: opts?.approve ?? (async () => true),
      },
      profilesDir: join(root, 'profiles'),
      channel: 'chromium',
      headless: true,
      timeoutMs: 5_000,
    });

  beforeEach(() => {
    state.pages = [];
    state.contextListeners = new Map();
    state.newPageFactory = null;
    delete (globalThis as Record<string, unknown>).__pwned;
    service = makeService();
  });

  afterEach(async () => {
    delete (globalThis as Record<string, unknown>).__pwned;
    await service.closeAll().catch(() => undefined);
    vi.restoreAllMocks();
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  describe('[P0 RCE] browser.press never interpolates DOM strings into execJs', () => {
    it('adversarial aria-label payload via similarity resolution never executes JS or calls execJs', async () => {
      const payload = "foo'); globalThis.__pwned = true; //";
      await service.open('rce-scope', 'https://example.com');
      const page = state.pages[0];
      expect(page).toBeDefined();
      if (!page) return;
      page.visibleSelectors.add('#evil-btn');
      page.scanElements = [
        {
          index: 0,
          tag: 'button',
          kind: 'button',
          role: 'button',
          name: payload,
          value: null,
          selector: '#evil-btn',
          openSuggestions: 0,
        },
      ];

      const execSpy = vi.spyOn(service, 'execJs');
      const tool = createBrowserTool(service, () => 'rce-scope');

      // Use a close substring so rescueAttempts returns invisible and #resolveBySimilarity
      // resolves `how` to `similar:"foo'); globalThis.__pwned = true; //"`.
      const result = await tool.execute('call-1', {
        action: 'press',
        selector: "foo'); globalThis.__pwned = true;",
        key: 'Enter',
        timeoutMs: 100,
      } as never);

      expect(execSpy).not.toHaveBeenCalled();
      expect((globalThis as Record<string, unknown>).__pwned).toBeUndefined();
      expect(page.pressedKeys).toEqual([{ selector: '#evil-btn', key: 'Enter' }]);
      const text = (result.content[0] as { text: string }).text;
      expect(text).toContain('pressed Enter');
      expect(text).toContain(payload);
    });

    it('service.press returns ok:false with candidates when target is missing without calling execJs', async () => {
      await service.open('rce-miss', 'https://example.com');
      const page = state.pages[0];
      expect(page).toBeDefined();
      if (!page) return;
      page.scanElements = [
        {
          index: 0,
          tag: 'button',
          kind: 'button',
          role: 'button',
          name: 'Enviar',
          value: null,
          selector: '#send',
          openSuggestions: 0,
        },
      ];
      const execSpy = vi.spyOn(service, 'execJs');
      const res = await service.press('rce-miss', 'Inexistente', 'Enter', { timeoutMs: 100 });
      expect(execSpy).not.toHaveBeenCalled();
      expect(res.ok).toBe(false);
      expect(res.how).toBe('none');
      expect(res.candidates).toContain('Enviar');
      expect(res.reason).toContain('Inexistente');
    });
  });

  describe('multi-tab management (list, new, switch, close, MAX_OPEN_TABS)', () => {
    it('lists, creates, switches, and closes tabs via service and browser tool', async () => {
      const scope = 'tabs-1';
      const tool = createBrowserTool(service, () => scope);

      // Before opening any browser, listTabs returns empty without launching.
      expect(await service.listTabs(scope)).toEqual([]);

      await service.open(scope, 'https://example.com/one');
      const initial = await service.listTabs(scope);
      expect(initial).toEqual([
        {
          index: 0,
          url: 'https://example.com/one',
          title: 'Title for https://example.com/one',
          active: true,
        },
      ]);

      // Open second tab via tool with url
      const newRes = await tool.execute('t-new', {
        action: 'tabs',
        sub: 'new',
        url: 'https://example.org/two',
      } as never);
      expect((newRes.content[0] as { text: string }).text).toContain(
        'Opened tab [1]: https://example.org/two',
      );

      // Open third blank tab
      await service.newTab(scope);
      const listRes = await tool.execute('t-list', { action: 'tabs' } as never);
      const listText = (listRes.content[0] as { text: string }).text;
      expect(listText).toContain('[0]   https://example.com/one');
      expect(listText).toContain('[1]   https://example.org/two');
      expect(listText).toContain('[2] * about:blank');

      // Switch back to tab 0
      const switchRes = await tool.execute('t-sw', {
        action: 'tabs',
        sub: 'switch',
        index: 0,
      } as never);
      expect((switchRes.content[0] as { text: string }).text).toContain(
        'Switched to tab [0]: https://example.com/one',
      );
      expect(state.pages[0]?.bringToFrontCalls).toBe(1);
      expect((await service.listTabs(scope)).map((t) => t.active)).toEqual([true, false, false]);

      // Close tab 0 (active) -> switches active page to remaining tab
      const closeActive = await tool.execute('t-cl1', {
        action: 'tabs',
        sub: 'close',
      } as never);
      expect((closeActive.content[0] as { text: string }).text).toContain(
        'Closed tab [0]; 2 tab(s) remaining.',
      );
      expect((await service.listTabs(scope)).some((t) => t.active)).toBe(true);

      // Close remaining tabs down to 0 -> evicts session
      await service.closeTab(scope, 1);
      const last = await service.closeTab(scope);
      expect(last).toEqual({ closed: 0, remaining: 0 });
      expect(service.isOpen(scope)).toBe(false);
      expect(await service.listTabs(scope)).toEqual([]);
    });

    it('validates switch/close index bounds and enforces MAX_OPEN_TABS cap', async () => {
      const scope = 'tabs-cap';
      await service.open(scope, 'https://example.com');
      await expect(service.switchTab(scope, -1)).rejects.toThrow(/fuera de rango/);
      await expect(service.switchTab(scope, 5)).rejects.toThrow(/fuera de rango/);
      await expect(service.closeTab(scope, 2)).rejects.toThrow(/fuera de rango/);

      for (let i = 1; i < MAX_OPEN_TABS; i++) {
        await service.newTab(scope);
      }
      expect((await service.listTabs(scope)).length).toBe(MAX_OPEN_TABS);
      await expect(service.newTab(scope)).rejects.toThrow(new RegExp(String(MAX_OPEN_TABS)));
    });

    it('newTab enforces SSRF, deniedHosts, and approval policy like open()', async () => {
      const guarded = makeService({
        allowPrivateHosts: false,
        approve: async () => false,
      });
      try {
        await expect(guarded.newTab('sec', 'http://127.0.0.1:8080/')).rejects.toThrow(
          /direccion local o privada/,
        );
        await expect(guarded.newTab('sec', 'https://paypal.com/')).rejects.toThrow(
          /sitios sensibles/,
        );
        await expect(guarded.newTab('sec', 'https://example.com/')).rejects.toThrow(
          /no autorizo el dominio/,
        );
        // Refused before opening any extra tab
        expect((await guarded.listTabs('sec')).length).toBe(1);
      } finally {
        await guarded.closeAll();
      }
    });
  });

  describe('scroll action and service method', () => {
    it('supports down, up, left, right, top, bottom, and default 600px amount', async () => {
      const scope = 'scroll-1';
      const tool = createBrowserTool(service, () => scope);
      await service.open(scope, 'https://example.com/long');

      // Default direction='down', amount=600
      const r1 = await tool.execute('s1', { action: 'scroll' } as never);
      expect((r1.content[0] as { text: string }).text).toContain('scrollY=600/1800');

      const r2 = await service.scroll(scope, { direction: 'down', amount: 400 });
      expect(r2.scrollY).toBe(1000);

      const r3 = await service.scroll(scope, { direction: 'up', amount: 250 });
      expect(r3.scrollY).toBe(750);

      const rRight = await service.scroll(scope, { direction: 'right', amount: 300 });
      expect(rRight.scrollX).toBe(300);

      const rLeft = await service.scroll(scope, { direction: 'left', amount: 120 });
      expect(rLeft.scrollX).toBe(180);

      const rBottom = await tool.execute('s2', { action: 'scroll', direction: 'bottom' } as never);
      expect((rBottom.content[0] as { text: string }).text).toContain('scrollY=1800/1800');

      const rTop = await tool.execute('s3', { action: 'scroll', direction: 'top' } as never);
      expect((rTop.content[0] as { text: string }).text).toContain('scrollY=0/1800');
    });

    it('scrolls a scrollable container or falls back to scrollIntoViewIfNeeded() for non-scrollable selector', async () => {
      const scope = 'scroll-sel';
      await service.open(scope, 'https://example.com/container');
      const page = state.pages[0];
      expect(page).toBeDefined();
      if (!page) return;

      page.visibleSelectors.add('#panel');
      page.scrollableContainers.set('#panel', {
        scrollLeft: 0,
        scrollTop: 0,
        scrollWidth: 300,
        clientWidth: 300,
        scrollHeight: 1200,
        clientHeight: 200,
        overflowX: 'hidden',
        overflowY: 'auto',
      });

      const inBox = await service.scroll(scope, {
        selector: '#panel',
        direction: 'down',
        amount: 350,
      });
      expect(inBox).toEqual({
        scrollX: 0,
        scrollY: 350,
        maxScrollY: 1000,
        visible: false,
        maxScrollX: 0,
        targetScroll: 'moved',
      });

      // Non-scrollable element calls scrollIntoViewIfNeeded
      page.visibleSelectors.add('#footer-btn');
      const tool = createBrowserTool(service, () => scope);
      const intoView = await tool.execute('s4', {
        action: 'scroll',
        selector: '#footer-btn',
      } as never);
      expect(page.scrolledIntoView).toEqual(['#footer-btn']);
      expect((intoView.content[0] as { text: string }).text).toContain('Scrolled (into view)');
    });
  });

  describe('dialog auto-dismissal and surfacing via consumeDialogs()', () => {
    it('surfaces auto-dismissed dialogs on open/click/tabs/scroll and clears once consumed', async () => {
      const scope = 'dlg-1';
      const tool = createBrowserTool(service, () => scope);

      const openRes = await tool.execute('o1', {
        action: 'open',
        url: 'https://example.com',
      } as never);
      expect((openRes.content[0] as { text: string }).text).not.toContain('alert');

      const page = state.pages[0];
      expect(page).toBeDefined();
      if (!page) return;
      page.visibleSelectors.add('#trigger');

      let dismissedCount = 0;
      const emitDialog = (type: string, message: string, defaultValue = '') => {
        page.emit('dialog', {
          type: () => type,
          message: () => message,
          defaultValue: () => defaultValue,
          dismiss: async () => {
            dismissedCount++;
          },
        });
      };

      emitDialog('alert', 'Sesión por caducar');
      const clickRes = await tool.execute('c1', {
        action: 'click',
        selector: '#trigger',
      } as never);
      const clickText = (clickRes.content[0] as { text: string }).text;
      expect(dismissedCount).toBe(1);
      expect(clickText).toContain('alert');
      expect(clickText).toContain('Sesión por caducar');
      expect(clickText).toContain('dismissed');

      // Subsequent action without new dialogs does not repeat previous dialog.
      const scrollRes = await tool.execute('s1', { action: 'scroll', direction: 'down' } as never);
      expect((scrollRes.content[0] as { text: string }).text).not.toContain('Sesión por caducar');

      // New tab also gets dialog listeners attached and surfaces dialogs on open/tabs.
      await service.newTab(scope, 'https://example.com/tab2');
      const tab2 = state.pages[1];
      expect(tab2).toBeDefined();
      if (!tab2) return;
      tab2.emit('dialog', {
        type: () => 'confirm',
        message: () => '¿Continuar?',
        defaultValue: () => '',
        dismiss: async () => {
          dismissedCount++;
        },
      });
      const openAgain = await tool.execute('o2', {
        action: 'open',
        url: 'https://example.com/next',
      } as never);
      const openText = (openAgain.content[0] as { text: string }).text;
      expect(dismissedCount).toBe(2);
      expect(openText).toContain('confirm');
      expect(openText).toContain('¿Continuar?');
    });

    it('stays 100% compatible with minimal mocks that omit consumeDialogs or return async null', async () => {
      const minimalSvc = {
        clickTarget: async () => ({
          ok: true,
          target: '#ok',
          selector: '#ok',
          locatorJs: 'page.locator("#ok")',
          how: 'selector',
          clicked: true,
          waitedMs: 1,
          candidates: [],
          visible: false,
        }),
      } as unknown as BrowserServiceType;
      const tool1 = createBrowserTool(minimalSvc, () => 's');
      const r1 = await tool1.execute('1', { action: 'click', selector: '#ok' } as never);
      expect((r1.content[0] as { text: string }).text).toContain('clicked "#ok"');

      const proxySvc = new Proxy(
        {},
        {
          get: (_t, key) => {
            if (key === 'back') return async () => ({ url: 'https://example.com', title: 'Ex' });
            if (key === 'then') return undefined;
            return async () => null;
          },
        },
      ) as unknown as BrowserServiceType;
      const tool2 = createBrowserTool(proxySvc, () => 's');
      const r2 = await tool2.execute('2', { action: 'back' } as never);
      expect((r2.content[0] as { text: string }).text).toContain('Now at https://example.com');
    });
  });
});
