import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { parseMap, shareMap } from '../src/screen/ui-map.js';
import type { Screenshot } from '../src/screen/verify.js';
import { WindowsScreen } from '../src/screen/windows.js';
import { createComputerTool, type ScreenBackend } from '../src/tools/computer.js';

const validMap = {
  w: 'Synthetic app',
  c: 1,
  i: [{ s: 'v', t: 'Button', n: 'Save', a: 'SaveButton', l: 50, o: 50, w: 40, h: 40, e: true }],
};
let mapFixture = `UIMAP ${JSON.stringify(validMap)}`;

function fixture(...replies: (string | (() => string))[]) {
  let next = 0;
  // Injected runner. No PowerShell script or native action is executed by the tests.
  const run = vi.fn(async (_script: string) => {
    const reply = replies[next++];
    return { stdout: typeof reply === 'function' ? reply() : (reply ?? ''), stderr: '' };
  });
  const desktop = new WindowsScreen(run);
  const screenshot: Screenshot = {
    image: Buffer.from('synthetic'),
    mimeType: 'image/jpeg',
    width: 300,
    height: 200,
    nativeWidth: 300,
    nativeHeight: 200,
  };
  const backend = {
    screenshot: vi.fn(async () => screenshot),
    screenSize: vi.fn(async () => ({ width: 300, height: 200 })),
    click: vi.fn(async () => {}),
    type: vi.fn<ScreenBackend['type']>(async () => {}),
    move: vi.fn(async () => {}),
    drag: vi.fn(async () => {}),
    key: vi.fn(async () => {}),
    uiMap: vi.fn(async (id: string) => parseMap(mapFixture, id)),
    elementLookup: desktop.elementLookup.bind(desktop),
    strictElementLookup: desktop.strictElementLookup.bind(desktop),
    controlPattern: desktop.controlPattern.bind(desktop),
  } satisfies ScreenBackend;
  const tool = createComputerTool(
    {
      screenshotMaxEdge: 1280,
      screenshotQuality: 80,
      verifyActions: false,
      verifySettleMs: 1,
    } as Config,
    backend,
    () => ({ verdict: 'allow', reason: '' }),
  );
  return { run, backend, tool, desktop };
}

afterEach(() => {
  shareMap(null);
  mapFixture = `UIMAP ${JSON.stringify(validMap)}`;
});

describe('UIPAT identity and effect acknowledgement', () => {
  const unsupported = 'UIPAT UNSUPPORTED invoke pattern-not-supported';

  it.each([
    { n: undefined },
    { a: undefined },
    { n: 42 },
    { a: {} },
    { n: '', a: '  ' },
    { t: 'Unknown' },
  ])(
    'never authorizes an ordinary mapped click with an unusable signature (%j)',
    async (broken) => {
      mapFixture = `UIMAP ${JSON.stringify({ ...validMap, i: [{ ...validMap.i[0], ...broken }] })}`;
      const { run, backend, tool } = fixture(
        'UIEL OK 145 105 {"t":"Button","n":"Save","a":"SaveButton","sr":true,"en":true}',
      );
      await tool.execute('map', { action: 'screenshot', map: true });
      await expect(tool.execute('ordinary', { action: 'click', element: 1 })).rejects.toThrow(
        /captura/,
      );
      expect(run).not.toHaveBeenCalled();
      expect(backend.click).not.toHaveBeenCalled();
    },
  );

  it('rejects a malformed live signature even if its defaulted strings would have matched', async () => {
    mapFixture = `UIMAP ${JSON.stringify({ ...validMap, i: [{ ...validMap.i[0], a: '' }] })}`;
    const { run, backend, tool } = fixture(
      'UIEL OK 145 105 {"t":"Button","n":"Save","sr":true,"en":true}',
    );
    await tool.execute('map', { action: 'screenshot', map: true });
    await expect(tool.execute('ordinary', { action: 'click', element: 1 })).rejects.toThrow(
      /captura/,
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(backend.click).not.toHaveBeenCalled();
  });

  it('uses the current location only after a fresh lookup following unsupported', async () => {
    const { run, backend, tool } = fixture(unsupported, 'UIFND ONE 145 105');
    await tool.execute('map', { action: 'screenshot', map: true });
    await tool.execute('save', { action: 'click', pattern: 'invoke', element: 1 });
    expect(run).toHaveBeenCalledTimes(2);
    expect(backend.click).toHaveBeenCalledExactlyOnceWith(145, 105, { button: 'left', clicks: 1 });
  });

  it('never falls back to map coordinates when the second lookup loses identity', async () => {
    const { run, backend, tool } = fixture(unsupported, 'UIFND NOMAP');
    await tool.execute('map', { action: 'screenshot', map: true });
    await expect(
      tool.execute('save', { action: 'click', pattern: 'invoke', element: 1 }),
    ).rejects.toThrow(/captura/);
    expect(run).toHaveBeenCalledTimes(2);
    expect(backend.click).not.toHaveBeenCalled();
  });

  it('does not type after a fallback click changes to an unverified screen', async () => {
    const { run, backend, tool } = fixture(
      'UIPAT UNSUPPORTED setValue pattern-not-supported',
      'UIFND ONE 145 105',
      'UIFND ONE 145 105',
      'UIFOC GONE',
    );
    await tool.execute('map', { action: 'screenshot', map: true });
    await expect(
      tool.execute('save', {
        action: 'click',
        element: 1,
        pattern: 'setValue',
        text: 'synthetic value',
      }),
    ).rejects.toThrow(/clic alternativo sí se ejecutó.*No se escribió texto/);
    expect(run).toHaveBeenCalledTimes(4);
    expect(backend.click).toHaveBeenCalledTimes(1);
    expect(backend.type).not.toHaveBeenCalled();
  });

  it('reports a confirmed fallback click as partial and stops the batch', async () => {
    const { backend, tool } = fixture(
      'UIPAT UNSUPPORTED setValue pattern-not-supported',
      'UIFND ONE 145 105',
      'UIFND ONE 145 105',
      'UIFOC GONE',
    );
    await tool.execute('map', { action: 'screenshot', map: true });
    const result = await tool.execute('save', {
      action: 'batch',
      actions: [
        { action: 'click', element: 1, pattern: 'setValue', text: 'synthetic value' },
        { action: 'key', key: 'enter' },
      ],
    });
    expect(result.details).toMatchObject({
      verified: null,
      results: [
        { index: 0, ok: false, partial: true },
        { index: 1, ok: false, error: expect.stringMatching(/omitida/) },
      ],
    });
    expect(backend.click).toHaveBeenCalledTimes(1);
    expect(backend.type).not.toHaveBeenCalled();
    expect(backend.key).not.toHaveBeenCalled();
  });

  it('reports an unconfirmed focus as unknown and never starts another input', async () => {
    const { run, backend, tool } = fixture('UIFND ONE 145 105', 'UIFOC UNKNOWN');
    await tool.execute('map', { action: 'screenshot', map: true });
    const out = await tool.execute('type', {
      action: 'batch',
      actions: [
        { action: 'type', element: 1, text: 'ordinary value' },
        { action: 'key', key: 'enter' },
      ],
    });
    expect(out.details).toMatchObject({
      results: [
        {
          index: 0,
          outcome: 'unknown',
          error: expect.stringMatching(/foco.*No se escribió texto/),
        },
        { index: 1, error: expect.stringMatching(/omitida/) },
      ],
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(backend.type).not.toHaveBeenCalled();
    expect(backend.key).not.toHaveBeenCalled();
  });

  it.each(['click', 'type'] as const)(
    'reports no effect when unsupported %s is cancelled during fallback lookup',
    async (action) => {
      const stop = new AbortController();
      const { run, backend, tool } = fixture(
        `UIPAT UNSUPPORTED ${action === 'click' ? 'invoke' : 'setValue'} pattern-not-supported`,
        () => {
          stop.abort();
          return 'UIFND ONE 145 105';
        },
      );
      await tool.execute('map', { action: 'screenshot', map: true });
      const out = await tool.execute(
        'fallback',
        {
          action: 'batch',
          actions: [
            action === 'click'
              ? { action, element: 1, pattern: 'invoke' }
              : { action, element: 1, pattern: 'setValue', text: 'ordinary' },
            { action: 'key', key: 'enter' },
          ],
        },
        stop.signal,
      );
      const { results } = out.details as { results: Record<string, unknown>[] };
      expect(results[0]).toMatchObject({ ok: false, error: expect.stringMatching(/cancelada/) });
      expect(results[0]).not.toHaveProperty('partial');
      expect(results[0]).not.toHaveProperty('outcome');
      expect(results[1]).toMatchObject({ ok: false, error: expect.stringMatching(/omitida/) });
      expect(run).toHaveBeenCalledTimes(2);
      expect(run.mock.calls[1]?.[0]).not.toContain('$el.SetFocus()');
      expect(backend.click).not.toHaveBeenCalled();
      expect(backend.type).not.toHaveBeenCalled();
      expect(backend.key).not.toHaveBeenCalled();
    },
  );

  it('does not dispatch focus when /stop arrives during the read-only target lookup', async () => {
    const stop = new AbortController();
    const { run, backend, tool } = fixture(() => {
      stop.abort();
      return 'UIFND ONE 145 105';
    });
    await tool.execute('map', { action: 'screenshot', map: true });
    const result = await tool.execute(
      'type',
      { action: 'batch', actions: [{ action: 'type', element: 1, text: 'ordinary' }] },
      stop.signal,
    );
    expect(result.details).toMatchObject({
      results: [{ ok: false, error: expect.stringMatching(/cancelada/) }],
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).not.toContain('$el.SetFocus()');
    expect(backend.type).not.toHaveBeenCalled();
  });

  it('does not attempt focus or writing when stop arrives during the guard read', async () => {
    const stop = new AbortController();
    const { run, backend, tool } = fixture('UIFOC OK 145 105');
    await tool.execute('map', { action: 'screenshot', map: true });
    // The existing non-takeover dispatch guard still yields once before input.
    const guarded = createComputerTool(
      {
        screenshotMaxEdge: 1280,
        screenshotQuality: 80,
        verifyActions: false,
        verifySettleMs: 1,
        computerTakeover: true,
      } as Config,
      {
        ...backend,
        cursorPos: vi
          .fn()
          .mockResolvedValueOnce({ x: 0, y: 0 })
          .mockImplementationOnce(async () => {
            stop.abort();
            return { x: 0, y: 0 };
          }),
      },
      () => ({ verdict: 'allow', reason: '' }),
    );
    await guarded.execute('map', { action: 'screenshot', map: true });
    await guarded.execute(
      'type',
      { action: 'batch', actions: [{ action: 'type', element: 1, text: 'ordinary value' }] },
      stop.signal,
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).not.toContain('$el.SetFocus()');
    expect(backend.type).not.toHaveBeenCalled();
  });

  it.each(['ordinary value', 'ñ'])(
    'revalidates the exact prepared control in each native typing script (%s)',
    async (value) => {
      const { run, backend, tool, desktop } = fixture(
        'UIFND ONE 145 105',
        'UIFOC OK 145 105',
        'UITYP LOST',
      );
      backend.type.mockImplementation(desktop.type.bind(desktop));
      await tool.execute('map', { action: 'screenshot', map: true });
      await expect(
        tool.execute('type', { action: 'type', element: 1, text: value }),
      ).rejects.toThrow(/ya no tiene el foco verificado/);
      expect(run).toHaveBeenCalledTimes(3);
      const send = run.mock.calls[2]?.[0] ?? '';
      expect(send).toContain('Compare($el, $global:paVerifiedFocus)');
      expect(send.lastIndexOf('Test-PaKeyboardTarget -RequirePreparedFocus')).toBeLessThan(
        send.lastIndexOf('::SendWait('),
      );
    },
  );

  it('does not attempt a focus or input when the live fallback point is disabled', async () => {
    const { run, backend, tool } = fixture(unsupported, 'UIFND DISABLED');
    await tool.execute('map', { action: 'screenshot', map: true });
    await expect(
      tool.execute('save', { action: 'click', pattern: 'invoke', element: 1 }),
    ).rejects.toThrow(/captura/);
    expect(run).toHaveBeenCalledTimes(2);
    expect(backend.click).not.toHaveBeenCalled();
    expect(backend.type).not.toHaveBeenCalled();
  });

  it('proven disabled before focus does not report unknown or write', async () => {
    const { run, backend, tool } = fixture('UIFND ONE 145 105', 'UIFOC DISABLED');
    await tool.execute('map', { action: 'screenshot', map: true });
    const result = await tool.execute('type', {
      action: 'batch',
      actions: [{ action: 'type', element: 1, text: 'test' }],
    });
    const { results } = result.details as { results: Record<string, unknown>[] };
    expect(results[0]).not.toHaveProperty('outcome');
    expect(results[0]).not.toHaveProperty('partial');
    expect(run).toHaveBeenCalledTimes(2);
    expect(backend.type).not.toHaveBeenCalled();
  });

  it('does not replay a written fragment after its successor loses the target', async () => {
    const { run, backend, tool, desktop } = fixture(
      'UIFND ONE 145 105',
      'UIFOC OK 145 105',
      'UITYP OK',
      'UITYP DISABLED',
    );
    backend.type.mockImplementation(desktop.type.bind(desktop));
    await tool.execute('map', { action: 'screenshot', map: true });
    const result = await tool.execute('type', {
      action: 'batch',
      actions: [
        { action: 'type', element: 1, text: 'oneñ' },
        { action: 'key', key: 'enter' },
      ],
    });
    expect(result.details).toMatchObject({
      results: [
        { partial: true, error: expect.stringMatching(/3 caracteres anteriores enviados/) },
        { error: expect.stringMatching(/omitida/) },
      ],
    });
    expect(run).toHaveBeenCalledTimes(4);
    expect(backend.key).not.toHaveBeenCalled();
  });

  it('permits the native typing fragment only after a signed, confirmed focus and explicit ACK', async () => {
    const { run, backend, tool, desktop } = fixture(
      'UIFND ONE 145 105',
      'UIFOC OK 145 105',
      'UITYP OK',
    );
    backend.type.mockImplementation(desktop.type.bind(desktop));
    await tool.execute('map', { action: 'screenshot', map: true });
    const result = await tool.execute('type', { action: 'type', element: 1, text: 'test' });
    expect(result.details).toMatchObject({ chars: 4, element: 1 });
    expect(run).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['UIPAT GONE', /ya no está en pantalla/],
    ['UIPAT NOMAP', /captura/],
    ['UIPAT NOSIG', /no tiene una identidad verificable/],
    ['UIPAT AMBIGUOUS', /varias coincidencias/],
    ['UIPAT DISABLED', /deshabilitado/],
    ['UIPAT UNSUPPORTED invoke disabled', /deshabilitado/],
    ['UIPAT UNKNOWN', /puede haberse ejecutado.*antes de repetir/],
    ['UIPAT OK invoke\nUIPAT GONE', /puede haberse ejecutado.*antes de repetir/],
  ] as const)('does not attempt another dispatch after %s', async (ack, error) => {
    const { run, backend, tool } = fixture(ack);
    await tool.execute('map', { action: 'screenshot', map: true });
    await expect(
      tool.execute('save', { action: 'click', pattern: 'invoke', element: 1 }),
    ).rejects.toThrow(error);
    expect(run).toHaveBeenCalledTimes(1);
    expect(backend.click).not.toHaveBeenCalled();
    expect(backend.type).not.toHaveBeenCalled();
  });
});
