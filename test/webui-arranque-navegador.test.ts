import { chromium } from 'playwright';
import { expect } from 'vitest';
import { renderPage } from '../src/webui/page.js';
import { itBrowser } from './helpers/real-browser.js';

// Compilar el script no detecta una referencia inexistente al arrancar. Se sirve la
// página completa sin instalar una PWA ni contactar con servicios reales.
itBrowser('el panel arranca y carga las aprobaciones sin intervención en la PWA', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      serviceWorkers: 'block',
      viewport: { width: 390, height: 844 },
    });
    const errores: string[] = [];
    page.on('pageerror', (error) => errores.push(error.message));
    await page.route('**/*', (ruta) => {
      const url = new URL(ruta.request().url());
      if (url.origin !== 'https://panel.test' || ruta.request().method() !== 'GET') {
        return ruta.abort();
      }
      if (url.pathname === '/') {
        return ruta.fulfill({ contentType: 'text/html; charset=utf-8', body: renderPage() });
      }
      if (url.pathname === '/api/approvals') {
        return ruta.fulfill({ json: [{ id: 'demo', question: 'Revisar el borrador' }] });
      }
      return ruta.fulfill({ json: [] });
    });

    await page.goto('https://panel.test/?token=demo');
    expect(errores).toEqual([]);
    const titulo = page.locator('#panel-aprobaciones .pregunta');
    await titulo.waitFor({ timeout: 5000 });
    expect(await titulo.textContent()).toBe('Revisar el borrador');
    expect(await page.locator('#contador-aprobaciones').textContent()).toBe('1');
    // La guía gestiona el evento también si la instalación se inició fuera de la cabecera.
    await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
    expect(await page.locator('#instalar').isHidden()).toBe(true);
    expect(errores).toEqual([]);
  } finally {
    await browser.close();
  }
});

// Dos barras fijas con el mismo z-index pueden parecer visibles pero interceptar
// los toques de la otra. Medir el rectángulo de cada enlace no basta.
itBrowser('una sola barra móvil deja pulsables los cuatro destinos y conserva Estado', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    await page.route('**/*', (ruta) => ruta.abort());
    await page.setContent(renderPage());
    const barra = page.locator('nav.nav-movil');
    expect(await barra.count()).toBe(1);
    const enlaces = barra.locator('a');
    for (const width of [320, 390, 761, 780]) {
      await page.setViewportSize({ width, height: 844 });
      const medidas = await enlaces.evaluateAll((lista) =>
        lista.map((a) => {
          const r = a.getBoundingClientRect();
          const centro = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return {
            destino: a.getAttribute('href'),
            recibeToque: centro?.closest('a') === a,
            cabe: r.left >= 0 && r.right <= innerWidth && r.height >= 48,
          };
        }),
      );
      expect(medidas.map((m) => m.destino)).toEqual([
        '#tarjeta-chat',
        '/voz',
        '#tarjeta-objetivos',
        '#tarjeta-aprobaciones',
      ]);
      expect(
        medidas.every((m) => m.recibeToque && m.cabe),
        String(width),
      ).toBe(true);
    }
    await barra.getByRole('link', { name: 'Aprobar' }).click({ timeout: 3000 });
    expect(await page.evaluate(() => location.hash)).toBe('#tarjeta-aprobaciones');
    await page.locator('a[href="#tarjeta-estado"]').click({ timeout: 3000 });
    expect(await page.evaluate(() => location.hash)).toBe('#tarjeta-estado');
    await page.setViewportSize({ width: 781, height: 844 });
    expect(await barra.isVisible()).toBe(false);
  } finally {
    await browser.close();
  }
});
