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
