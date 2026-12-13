import { chromium } from 'playwright';
import { expect, it } from 'vitest';
import { renderPage } from '../src/webui/page.js';
import { describeBrowser } from './helpers/real-browser.js';

// Reloj fijo y respuestas locales: una denegación de prueba, sin ejecutar acciones.
describeBrowser('Aprobaciones: respuestas tardías en móvil', () => {
  it.each([
    'entre tics',
    'caducada',
    'retirada',
    'sin respuesta',
    'pendiente',
    'sin confirmar',
    'sin red',
  ])('mantiene bloqueada la tarjeta: %s', async (caso) => {
    const navegador = await chromium.launch();
    const soltar = Promise.withResolvers<void>();
    try {
      const pagina = await navegador.newPage({
        viewport: { width: 390, height: 844 },
        serviceWorkers: 'block',
      });
      const ahora = Date.UTC(2026, 1, 8, 10);
      await pagina.clock.install({ time: new Date(ahora - 1000) });
      await pagina.clock.pauseAt(new Date(ahora));
      const solicitud = {
        id: 'prueba',
        question: 'Revisar el borrador',
        createdAt: ahora - 181_000,
        expiresAt: ahora + (caso === 'caducada' ? 2000 : 320_000),
      };
      let resuelta = false;
      const envios: string[] = [];
      await pagina.route('**/*', async (ruta) => {
        const peticion = ruta.request();
        const url = new URL(peticion.url());
        if (url.origin !== 'https://panel.test') return ruta.abort();
        if (url.pathname === '/') {
          return ruta.fulfill({ contentType: 'text/html; charset=utf-8', body: renderPage() });
        }
        if (url.pathname === '/api/approvals') {
          return ruta.fulfill({ json: resuelta ? [] : [solicitud] });
        }
        if (url.pathname === '/api/approvals/prueba' && peticion.method() === 'POST') {
          envios.push(peticion.postDataJSON().decision);
          await soltar.promise;
          if (caso === 'caducada') return ruta.fulfill({ status: 500, json: {} });
          if (caso === 'sin red') return ruta.abort('failed');
          if (caso === 'retirada') {
            resuelta = true;
            return ruta.fulfill({ status: 404, json: { error: 'Ya no está pendiente' } });
          }
          if (caso === 'sin confirmar') return ruta.fulfill({ json: { ok: false } });
          resuelta = true;
          return ruta.fulfill({ json: { ok: true } });
        }
        return ruta.fulfill({ json: [] });
      });
      await pagina.goto('https://panel.test/?token=demo');
      const panel = pagina.locator('#panel-aprobaciones');
      const denegar = panel.getByRole('button', { name: 'Denegar' });
      await denegar.waitFor({ timeout: 5000 });
      if (caso === 'entre tics') {
        // Cambia la hora sin disparar aún el intervalo de actualización.
        await pagina.clock.setSystemTime(new Date(solicitud.expiresAt));
        await denegar.click();
        expect(await panel.locator('.caduca').textContent()).toBe('Caducada');
        expect(await panel.locator('button:enabled').count()).toBe(0);
        expect(await pagina.locator('#contador-aprobaciones').isHidden()).toBe(true);
        expect(envios).toEqual([]);
        return;
      }
      const post = pagina.waitForRequest((r) => r.method() === 'POST');
      await denegar.click();
      await post;
      if (caso === 'caducada') await pagina.clock.fastForward(3000);
      if (caso === 'pendiente') {
        await pagina.clock.fastForward(15_000);
        await pagina.getByRole('button', { name: 'Refrescar Aprobaciones' }).click();
        expect(await panel.locator('button:enabled').count()).toBe(0);
      }
      if (caso === 'sin respuesta') await pagina.clock.fastForward(31_000);
      else soltar.resolve();
      const mensaje = panel.locator(
        caso === 'pendiente' ? '.resultado.chip.ok' : '.resultado.error',
      );
      await mensaje.waitFor({ timeout: 3000 });
      expect(await panel.locator('button:enabled').count()).toBe(0);
      expect(await mensaje.evaluate((el) => document.activeElement === el)).toBe(
        caso !== 'pendiente',
      );
      expect(await pagina.locator('#contador-aprobaciones').isHidden()).toBe(true);
      expect(await panel.locator('.recordatorio').count()).toBe(0);
      if (caso === 'retirada') {
        await pagina.clock.fastForward(15_000);
        await panel.locator('.aprobacion').waitFor({ state: 'detached', timeout: 3000 });
        expect(await panel.locator('.resultado.chip.ok').count()).toBe(0);
      }
      expect(envios).toEqual(['deny']);
    } finally {
      soltar.resolve();
      await navegador.close();
    }
  });
});
