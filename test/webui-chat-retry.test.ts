import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderPage } from '../src/webui/page.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';

const base: WebUiDeps = {
  token: 'test-only',
  status: () => ({}),
  sessions: () => [],
  memory: () => [],
  auditVerify: () => ({}),
};
const headers = { Authorization: 'Bearer test-only', 'Content-Type': 'application/json' };
const post = (url: string, h: Record<string, string> = headers) =>
  fetch(`${url}/api/chat/retry`, {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ recibo: 'a'.repeat(32) }),
  });

describe('panel: «Reintentar» repite el último turno (POST /api/chat/retry)', () => {
  it('503 sin dependencia; 401 sin token', async () => {
    const ui = await startWebUi(base);
    try {
      expect((await post(ui.url)).status).toBe(503);
      expect((await post(ui.url, { 'Content-Type': 'application/json' })).status).toBe(401);
    } finally {
      await ui.close();
    }
  });

  it('409 si no hay nada que repetir; si lo hay, devuelve la nueva respuesta', async () => {
    let siguiente: { text: string } | null = null;
    let llamadas = 0;
    const ui = await startWebUi({
      ...base,
      retry: async () => {
        llamadas++;
        return siguiente;
      },
    });
    try {
      const vacio = await post(ui.url);
      expect(vacio.status).toBe(409);
      expect(await vacio.json()).toEqual({
        error: 'Ese intento ya no está disponible. No se repitió el mensaje.',
      });
      siguiente = { text: 'otra respuesta' };
      const ok = await post(ui.url);
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ text: 'otra respuesta' });
      expect(llamadas).toBe(2);
      expect((await fetch(`${ui.url}/api/chat/retry`, { headers })).status).not.toBe(200);
    } finally {
      await ui.close();
    }
  });

  it('el botón repite solo con recibo, sin adivinar qué se mandó cuando falló la conexión', () => {
    const html = renderPage();
    expect(html).toContain("enviar('/api/chat/retry', { recibo: recibo }, 90000)");
    expect(html).toContain('repetirUltimo(undefined, recibo);');
    expect(html).not.toContain('enviarChat(null, texto);');
  });

  it('cli.ts cablea retry con el rebobinado de /reintentar y sin fotos', () => {
    const src = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');
    const i = src.indexOf('retry: async (signal, recibo) => {');
    expect(i).toBeGreaterThan(0);
    const bloque = src.slice(i, i + 2600);
    expect(bloque).toContain('lastTurns.get(thread.key)');
    expect(bloque).toContain('last.panelVigente?.() === false');
    expect(bloque).toMatch(/runPanelChat\(thread, last\.text, \{\s*signal,/);
    expect(bloque).toContain("last.images?.length) return 'con-fotos'");
    expect(bloque).toContain('panelStop.reintentos.tomar(last.intentoPanel, recibo)');
    expect(bloque.indexOf('panelStop.reintentos.tomar(')).toBeLessThan(
      bloque.indexOf('runPanelChat('),
    );
    expect(bloque).toContain('panelStop.reintentos.vigente(intentoPanel)');
    expect(bloque).toContain('rewindLastTurn(last');
    expect(bloque).toContain('runPanelChat(thread, last.text');
  });
});
