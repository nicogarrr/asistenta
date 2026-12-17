import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserService } from '../src/browser/service.js';
import { createBrowserTool, TARGET_RECHECK_AFTER_MS } from '../src/tools/browser.js';

/**
 * Parada segura del navegador: la herramienta ignoraba la señal de aborto, así que
 * un /stop (o el timeout del turno) no impedía que un clic o un fill llegaran
 * DESPUÉS de cerrado el turno. Ahora se mira al entrar y justo antes de despachar
 * la acción, tras las relecturas anti-cambio (drift), que son la parte lenta.
 */

function stub(over: Partial<Record<'describeTarget' | 'clickTarget', unknown>> = {}) {
  const clicked: string[] = [];
  const svc = {
    describeTarget: async () => 'button «Añadir al carrito»',
    describeContext: async () => '',
    summarisePage: async () => '',
    clickTarget: async (_s: string, sel: string) => {
      clicked.push(sel);
      throw new Error('stop-after-click');
    },
    ...over,
  } as unknown as BrowserService;
  return { tool: createBrowserTool(svc, () => 't'), clicked };
}

describe('browser · parada segura', () => {
  afterEach(() => vi.restoreAllMocks());

  it('un clic que llega ya abortado no toca la página', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const { tool, clicked } = stub();
    await expect(
      tool.execute('id', { action: 'click', selector: '#b' } as never, ctrl.signal),
    ).rejects.toThrow(/cancelada/);
    expect(clicked).toEqual([]);
  });

  it('/stop durante la relectura anti-cambio tampoco despacha el clic', async () => {
    const ctrl = new AbortController();
    const { tool, clicked } = stub({
      describeTarget: async () => {
        // La parada llega mientras se relee el elemento aprobado (espera lenta).
        ctrl.abort();
        return 'button «Añadir al carrito»';
      },
    });
    const t0 = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(t0);
    await tool.gateHint({ action: 'click', selector: '#b' });
    now.mockReturnValue(t0 + TARGET_RECHECK_AFTER_MS + 30_000);
    await expect(
      tool.execute('id', { action: 'click', selector: '#b' } as never, ctrl.signal),
    ).rejects.toThrow(/cancelada/);
    expect(clicked).toEqual([]);
  });

  it('sin parada todo sigue igual: el clic se despacha', async () => {
    const { tool, clicked } = stub();
    await tool
      .execute('id', { action: 'click', selector: '#b' } as never, new AbortController().signal)
      .catch(() => null);
    expect(clicked).toEqual(['#b']);
  });
});
