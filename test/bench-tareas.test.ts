import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ROUTES } from '../qa/bench-tareas/fixtures.js';
import { BrowserService } from '../src/browser/service.js';
import { configurarAdjuntos } from '../src/mail/adjuntos.js';
import { createBrowserTool } from '../src/tools/browser.js';
import { describeBrowser } from './helpers/real-browser.js';

/**
 * Batería repetible de tareas de navegador (qa/bench-tareas/README.md).
 *
 * Un «agente ideal» guionizado usa las MISMAS acciones de la tool `browser` que el modelo
 * (click, fill, choose, press, wait_for) sobre páginas sintéticas locales. Mide si las
 * primitivas pueden completar cada tarea, NO si el modelo elige bien. El resultado se
 * decide leyendo el DOM final (oráculo), nunca el mensaje de la tool.
 *
 * Solo corre con PA_TEST_REAL_BROWSER=1. PA_BENCH_OUT=<ruta.json> guarda el informe;
 * PA_BENCH_STRICT=1 hace fallar la prueba si alguna tarea no pasa; PA_BROWSER_CHANNEL
 * (chrome|msedge|chromium) elige el navegador.
 */

interface Outcome {
  id: string;
  ok: boolean;
  ms: number;
  detail: string;
}

describeBrowser('batería de tareas del navegador (sintética)', () => {
  const root = mkdtempSync(join(tmpdir(), 'pa-bench-'));
  const channel = (process.env.PA_BROWSER_CHANNEL ?? 'chromium') as
    | 'chrome'
    | 'msedge'
    | 'chromium';
  const service = new BrowserService({
    policy: {
      autoApprove: true,
      allowPrivateHosts: true,
      adSkipIntervalMs: 0,
      approve: async () => true,
    },
    channel,
    profilesDir: join(root, 'profiles'),
    timeoutMs: 15_000,
  });
  const scope = 'bench#main';
  const tool = createBrowserTool(service, () => scope);
  const results: Outcome[] = [];
  let server: Server;
  let base = '';

  const call = async (args: Record<string, unknown>): Promise<string> => {
    const res = await tool.execute('id', args as never);
    return (res.content[0] as { text: string }).text;
  };
  const dom = async (js: string): Promise<string> =>
    (await service.execJs(scope, `return String(await page.evaluate(() => { ${js} }));`)).text;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      const html = ROUTES[path];
      res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html ?? 'no');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // Uploads pasan por la misma cerca que en producción: una carpeta de usuario
    // («Descargas») registrada como raíz de adjuntos, y la foto de aprobación que
    // deja gateHint antes de ejecutar.
    mkdirSync(join(root, 'Descargas'), { recursive: true });
    writeFileSync(join(root, 'Descargas', 'factura.pdf'), '%PDF-1.4 factura de prueba');
    configurarAdjuntos({
      creadosDir: join(root, 'creados'),
      stateDir: join(root, 'estado'),
      roots: [join(root, 'Descargas')],
    });
  });

  afterAll(async () => {
    await service.closeAll();
    server.close();
    configurarAdjuntos(null);
    rmSync(root, { recursive: true, force: true });
    const ok = results.filter((r) => r.ok).length;
    console.log(
      `BATERIA ${ok}/${results.length}\n${results.map((r) => `${r.ok ? 'OK ' : 'FALLA'} ${r.id} ${r.ms}ms ${r.ok ? '' : r.detail}`).join('\n')}`,
    );
    const out = process.env.PA_BENCH_OUT;
    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify({ channel, results }, null, 2));
    }
  });

  const task = (
    id: string,
    path: string,
    steps: () => Promise<void>,
    oracle: () => Promise<[boolean, string]>,
  ): void => {
    it(id, async () => {
      const started = Date.now();
      let ok = false;
      let detail = '';
      try {
        await service.open(scope, `${base}${path}`, { visible: false });
        await steps();
        [ok, detail] = await oracle();
      } catch (err) {
        detail = `excepción: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
      }
      results.push({ id, ok, ms: Date.now() - started, detail });
      if (process.env.PA_BENCH_STRICT === '1') expect(ok, detail).toBe(true);
    }, 60_000);
  };

  task(
    'calendario propio: elegir 17/03/2027 navegando meses',
    '/calendario',
    async () => {
      await call({ action: 'click', selector: '#ida' });
      for (let i = 0; i < 3; i++) await call({ action: 'click', selector: 'Siguiente' });
      await call({ action: 'click', selector: '17' });
    },
    async () => {
      const v = await dom("return document.getElementById('ida').value");
      return [v === '17/03/2027', `valor=${v}`];
    },
  );

  task(
    'fecha nativa type=date: 2027-03-17',
    '/fecha-nativa',
    async () => {
      await call({ action: 'fill', selector: '#dia', text: '2027-03-17' });
    },
    async () => {
      const v = await dom("return document.getElementById('dia').value");
      return [v === '2027-03-17', `valor=${v}`];
    },
  );

  task(
    'aviso de cookies: aceptar y enviar el formulario',
    '/cookies',
    async () => {
      await call({ action: 'click', selector: 'Aceptar todas' });
      await call({ action: 'fill', selector: '#nombre', text: 'Nico' });
      await call({ action: 'click', selector: 'Enviar' });
    },
    async () => {
      const v = await dom("return document.getElementById('ok').textContent");
      return [v === 'Recibido: Nico', `texto=${v}`];
    },
  );

  task(
    'login con redirección tardía',
    '/login',
    async () => {
      await call({ action: 'fill', selector: '#u', text: 'demo' });
      await call({ action: 'fill', selector: '#p', text: 'demo-clave-de-prueba' });
      await call({ action: 'click', selector: 'Entrar' });
      await call({ action: 'wait_for', with: 'Hola, demo' });
    },
    async () => {
      const t = await dom('return document.body.innerText');
      return [t.includes('Hola, demo'), `cuerpo=${t.slice(0, 60)}`];
    },
  );

  task(
    'asistente de 3 pasos con carga diferida',
    '/asistente',
    async () => {
      await call({ action: 'click', selector: 'Plus' });
      await call({ action: 'wait_for', with: '12:00' });
      await call({ action: 'click', selector: '12:00' });
      await call({ action: 'click', selector: 'Confirmar reserva' });
    },
    async () => {
      const t = await dom('return document.body.innerText');
      return [t.includes('Reserva confirmada'), `cuerpo=${t.slice(0, 80)}`];
    },
  );

  task(
    'select nativo y casilla',
    '/select',
    async () => {
      await call({ action: 'fill', selector: '#clase', text: 'Preferente' });
      await call({ action: 'click', selector: 'Viajo con mascota' });
    },
    async () => {
      const v = await dom(
        "return document.getElementById('clase').value + '|' + document.getElementById('mascota').checked",
      );
      return [v === 'p|true', `estado=${v}`];
    },
  );

  task(
    'formulario dentro de un iframe',
    '/iframe',
    async () => {
      await call({ action: 'fill', selector: 'Titular', text: 'Nico Garcia' });
      await call({ action: 'click', selector: 'Guardar' });
    },
    async () => {
      const r = await service.execJs(
        scope,
        "const f = page.frames().find((x) => x.url().endsWith('/marco')); return f ? await f.evaluate(() => document.getElementById('r').textContent) : 'sin marco';",
      );
      return [r.text === 'Guardado: Nico Garcia', `texto=${r.text}`];
    },
  );

  task(
    'campo de fecha con máscara',
    '/mascara',
    async () => {
      await call({ action: 'fill', selector: '#nac', text: '17031990' });
    },
    async () => {
      const v = await dom("return document.getElementById('nac').value");
      return [v === '17/03/1990', `valor=${v}`];
    },
  );

  task(
    'filtro de precio con deslizador (range)',
    '/deslizador',
    async () => {
      await call({ action: 'fill', selector: 'Precio máximo', text: '100' });
    },
    async () => {
      const v = await dom(
        "return document.getElementById('precio').value + '|' + document.getElementById('lista').innerText",
      );
      return [v === '100|Ratón 25 €\nTeclado 60 €', `estado=${v}`];
    },
  );

  task(
    'lista ordenable arrastrando (pointer events)',
    '/ordenar',
    async () => {
      await call({ action: 'drag', selector: 'Enviar el CV', dest: 'Pagar facturas' });
    },
    async () => {
      const v = await dom("return document.getElementById('orden').textContent");
      return [v === 'Orden: c,a,b', `orden=${v}`];
    },
  );

  task(
    'menú que solo se abre al pasar el ratón',
    '/menu-hover',
    async () => {
      await call({ action: 'hover', selector: 'Productos' });
      await call({ action: 'click', selector: 'Ofertas' });
    },
    async () => {
      const v = await dom("return document.getElementById('titulo').textContent");
      return [v === 'Ofertas de temporada', `titulo=${v}`];
    },
  );

  task(
    'scroll infinito dentro de un contenedor',
    '/infinito',
    async () => {
      await call({ action: 'wait_for', with: 'Vuelo 10' });
      await call({ action: 'scroll', selector: '#caja', direction: 'bottom' });
      await call({ action: 'wait_for', with: 'Vuelo 20' });
      await call({ action: 'scroll', selector: '#caja', direction: 'bottom' });
      await call({ action: 'wait_for', with: 'Vuelo 30' });
      await call({ action: 'scroll', selector: '#caja', direction: 'bottom' });
      await call({ action: 'wait_for', with: 'Vuelo 40' });
    },
    async () => {
      const v = await dom("return document.getElementById('lista').children.length");
      return [Number(v) >= 40, `items=${v}`];
    },
  );

  task(
    'input de fichero oculto detrás de una etiqueta',
    '/subida',
    async () => {
      const args = { action: 'upload', selector: 'Subir factura', file: 'factura.pdf' };
      await tool.gateHint(args);
      await call(args);
    },
    async () => {
      const v = await dom("return document.getElementById('subido').textContent");
      return [v === 'Recibida: factura.pdf', `texto=${v}`];
    },
  );

  task(
    'formulario dentro de shadow DOM',
    '/sombra',
    async () => {
      await call({ action: 'fill', selector: 'Alias', text: 'nico' });
      await call({ action: 'click', selector: 'Guardar alias' });
    },
    async () => {
      const v = await dom(
        "return document.querySelector('mi-form').shadowRoot.getElementById('ok').textContent",
      );
      return [v === 'Alias guardado: nico', `texto=${v}`];
    },
  );

  task(
    'enlace que abre una pestaña nueva',
    '/pestana',
    async () => {
      await call({ action: 'click', selector: 'Abrir documento' });
      await call({ action: 'tabs', sub: 'switch', index: 1 });
      await call({ action: 'wait_for', with: 'condiciones' });
    },
    async () => {
      const v = await dom('return document.title');
      return [v === 'Documento', `titulo=${v}`];
    },
  );
});
