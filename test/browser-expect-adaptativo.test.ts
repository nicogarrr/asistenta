/**
 * Corroboración del `expect` tras un clic, adaptativa: antes un sleep fijo de
 * 800 ms y UNA lectura de página; ahora sondeo cada ~100 ms con el mismo
 * presupuesto (800 ms) y salida en cuanto la página muestra lo esperado.
 *
 * Tres propiedades, con servicio guionizado:
 *  1. corroboración inmediata → responde en ~100 ms, no en 800;
 *  2. la página nunca muestra lo esperado → NO_CORROBORADA solo tras agotar el
 *     presupuesto (el bloqueo de la sesión es el contrato de seguridad);
 *  3. la página lo muestra TARDE → se corrobora igualmente.
 */
import { describe, expect, it } from 'vitest';
import type { BrowserService } from '../src/browser/service.js';
import { createBrowserTool } from '../src/tools/browser.js';

// Un scope por test: la selección NO corroborada BLOQUEA el scope (contrato de
// seguridad) y el estado es compartido; reutilizarlo contaminaría los demás.
function stub(pageShowsSeq: boolean[], scope: string) {
  let polls = 0;
  const svc = {
    clickTarget: async () => ({ ok: true, target: '#b', how: 'selector', waitedMs: 5 }),
    pageShows: async () => {
      const v = pageShowsSeq[Math.min(polls, pageShowsSeq.length - 1)] ?? false;
      polls += 1;
      return v;
    },
    isVisible: () => false,
  } as unknown as BrowserService;
  return { tool: createBrowserTool(svc, () => scope), polls: () => polls };
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('\n');
}

describe('expect del clic: corroboración adaptativa', () => {
  it('corroboración inmediata: sale en el primer sondeo, no a los 800 ms', async () => {
    const { tool, polls } = stub([true], 'inmediata');
    const t0 = Date.now();
    const r = await tool.execute('1', { action: 'click', selector: '#b', expect: 'ok' } as never);
    const elapsed = Date.now() - t0;
    // Antes: 800 ms fijos siempre. Ahora: un sondeo a ~100 ms. El margen (500)
    // absorbe máquinas cargadas sin admitir el comportamiento viejo.
    expect(elapsed).toBeLessThan(500);
    expect(polls()).toBe(1);
    expect(textOf(r)).toMatch(/SELECCION_CORROBORADA/);
  }, 15_000);

  it('nunca lo muestra: NO_CORROBORADA solo tras el presupuesto completo', async () => {
    const { tool, polls } = stub([false], 'nunca');
    const t0 = Date.now();
    const r = await tool.execute('1', { action: 'click', selector: '#b', expect: 'ok' } as never);
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeGreaterThanOrEqual(780);
    expect(polls()).toBeGreaterThanOrEqual(7); // ~100 ms por sondeo sobre 800 ms
    expect(textOf(r)).toMatch(/SELECCION_NO_CORROBORADA/);
  }, 15_000);

  it('lo muestra tarde (4.º sondeo): se corrobora sin pagar el presupuesto entero', async () => {
    const { tool, polls } = stub([false, false, false, true], 'tarde');
    const t0 = Date.now();
    const r = await tool.execute('1', { action: 'click', selector: '#b', expect: 'ok' } as never);
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(700);
    expect(elapsed).toBeGreaterThanOrEqual(350);
    expect(polls()).toBe(4);
    expect(textOf(r)).toMatch(/SELECCION_CORROBORADA/);
  }, 15_000);
});
