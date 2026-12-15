import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  // Latencia por llamada a la tool (no por tarea): guía qué primitiva conviene
  // acelerar en la siguiente iteración. p50/p95 por acción y global en el JSON.
  const actionMs: Array<{ action: string; ms: number }> = [];
  let server: Server;
  let serverB: Server;
  let base = '';
  let baseB = '';

  const call = async (args: Record<string, unknown>): Promise<string> => {
    const started = Date.now();
    const res = await tool.execute('id', args as never);
    actionMs.push({ action: String(args.action ?? '?'), ms: Date.now() - started });
    return (res.content[0] as { text: string }).text;
  };
  const dom = async (js: string): Promise<string> =>
    (await service.execJs(scope, `return String(await page.evaluate(() => { ${js} }));`)).text;

  beforeAll(async () => {
    // Dos orígenes: el segundo sirve la pasarela del iframe cross-origin (/pago).
    serverB = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      const html = ROUTES[path];
      res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html ?? 'no');
    });
    await new Promise<void>((r) => serverB.listen(0, '127.0.0.1', r));
    baseB = `http://127.0.0.1:${(serverB.address() as AddressInfo).port}`;
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      const html = ROUTES[path];
      res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html ? html.replaceAll('__PAGO__', baseB) : 'no');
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
    serverB.close();
    configurarAdjuntos(null);
    rmSync(root, { recursive: true, force: true });
    const ok = results.filter((r) => r.ok).length;
    console.log(
      `BATERIA ${ok}/${results.length}\n${results.map((r) => `${r.ok ? 'OK ' : 'FALLA'} ${r.id} ${r.ms}ms ${r.ok ? '' : r.detail}`).join('\n')}`,
    );
    const pct = (xs: number[], p: number): number => {
      if (!xs.length) return 0;
      const s = [...xs].sort((a, b) => a - b);
      return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] ?? 0;
    };
    const porAccion: Record<string, { n: number; p50: number; p95: number }> = {};
    for (const a of [...new Set(actionMs.map((x) => x.action))].sort()) {
      const xs = actionMs.filter((x) => x.action === a).map((x) => x.ms);
      porAccion[a] = { n: xs.length, p50: pct(xs, 50), p95: pct(xs, 95) };
    }
    const latency = {
      porAccion,
      global: {
        n: actionMs.length,
        p50: pct(
          actionMs.map((x) => x.ms),
          50,
        ),
        p95: pct(
          actionMs.map((x) => x.ms),
          95,
        ),
      },
    };
    console.log(
      `LATENCIA por acción (ms): ${Object.entries(porAccion)
        .map(([a, v]) => `${a} p50=${v.p50} p95=${v.p95} n=${v.n}`)
        .join(' | ')}`,
    );
    const out = process.env.PA_BENCH_OUT;
    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify({ channel, results, latency }, null, 2));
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

  task(
    'lista ordenable con drag and drop HTML5 nativo',
    '/soltar-html5',
    async () => {
      await call({ action: 'drag', selector: 'Gamma', dest: 'Alfa' });
    },
    async () => {
      // El orden REAL de la lista, no el rótulo: un drop nativo puede no llegar.
      const v = await dom(
        "return [...document.querySelectorAll('#lista li')].map((li) => li.dataset.id).join(',')",
      );
      return [v === 'c,a,b', `orden=${v}`];
    },
  );

  task(
    'formulario dentro de un iframe de otro origen',
    '/pago',
    async () => {
      await call({ action: 'fill', selector: 'Número de tarjeta (prueba)', text: '0000' });
      await call({ action: 'click', selector: 'Pagar (prueba)' });
    },
    async () => {
      const r = await service.execJs(
        scope,
        "const f = page.frames().find((x) => x.url().includes('/pasarela')); return f ? await f.evaluate(() => document.getElementById('fin').textContent) : 'sin marco';",
      );
      return [r.text === 'Pago aceptado (PRUEBA): 0000', `texto=${r.text}`];
    },
  );

  task(
    'lista virtualizada (solo las filas visibles existen)',
    '/virtualizada',
    async () => {
      await call({ action: 'wait_for', with: 'Fila 1 de 1000' });
      for (let i = 0; i < 10; i++) {
        await call({ action: 'scroll', selector: '#caja', direction: 'down', amount: 1500 });
      }
      await call({ action: 'wait_for', with: 'Fila 500 de 1000' });
    },
    async () => {
      const v = await dom("return document.getElementById('filas').innerText");
      return [v.includes('Fila 500 de 1000'), `visibles=${v.slice(0, 80)}`];
    },
  );

  task(
    'combobox ARIA con sugerencias tardías',
    '/combo',
    async () => {
      await call({ action: 'choose', selector: 'Ciudad', text: 'Logroño' });
    },
    async () => {
      const v = await dom("return document.getElementById('elegida').textContent");
      return [v === 'Destino: Logroño', `texto=${v}`];
    },
  );

  task(
    'exportación CSV (descarga generada con blob)',
    '/exportar',
    async () => {
      await call({ action: 'download', selector: 'Exportar CSV' });
    },
    async () => {
      let contenido = '';
      try {
        for (const entry of readdirSync(join(root, 'profiles'), { recursive: true })) {
          const name = String(entry);
          if (name.includes('informe') && name.endsWith('.csv')) {
            contenido = readFileSync(join(root, 'profiles', name), 'utf8');
            break;
          }
        }
      } catch {
        contenido = '';
      }
      return [contenido.includes('teclado,60'), `contenido=${contenido.slice(0, 60)}`];
    },
  );

  task(
    'diálogo de confirmación: cancelar una acción destructiva',
    '/confirmar',
    async () => {
      await call({ action: 'click', selector: 'Eliminar cuenta (prueba)' });
      await call({ action: 'click', selector: 'Cancelar' });
    },
    async () => {
      const v = await dom("return document.getElementById('estado').textContent");
      return [v === 'Cuenta de prueba activa', `estado=${v}`];
    },
  );

  task(
    'tabla que se ordena al pulsar la cabecera',
    '/tabla',
    async () => {
      await call({ action: 'click', selector: 'Precio' });
    },
    async () => {
      const v = await dom("return document.querySelector('#t tbody tr td').textContent");
      return [v === 'Monitor', `primero=${v}`];
    },
  );

  task(
    'carrito: dos productos y total',
    '/carrito',
    async () => {
      await call({ action: 'click', selector: 'Añadir Ratón' });
      await call({ action: 'click', selector: 'Añadir Teclado' });
      await call({ action: 'click', selector: 'Añadir Ratón' });
    },
    async () => {
      const v = await dom("return document.getElementById('total').textContent");
      return [v === 'Total: 110 € (3 artículos)', `total=${v}`];
    },
  );

  task(
    'búsqueda con Enter, navegación y resultado',
    '/buscador',
    async () => {
      await call({ action: 'fill', selector: 'Buscar libro', text: 'rosa' });
      await call({ action: 'press', selector: 'Buscar libro', key: 'Enter' });
      await call({ action: 'wait_for', with: 'El nombre de la rosa' });
      await call({ action: 'click', selector: 'El nombre de la rosa' });
    },
    async () => {
      const v = await dom("return document.getElementById('disp').textContent");
      return [v === 'Disponible en sala', `texto=${v}`];
    },
  );

  task(
    'botón deshabilitado hasta que el formulario es válido',
    '/validacion',
    async () => {
      await call({ action: 'fill', selector: 'Email', text: 'nico@example.com' });
      await call({ action: 'fill', selector: 'Edad', text: '23' });
      await call({ action: 'click', selector: 'Crear cuenta' });
    },
    async () => {
      const v = await dom("return document.getElementById('ok').hidden");
      return [v === 'false', `hidden=${v}`];
    },
  );

  task(
    'contenido que aparece tarde (skeleton)',
    '/tarde',
    async () => {
      await call({ action: 'wait_for', with: 'Saldo disponible' });
    },
    async () => {
      const v = await dom("return document.getElementById('dato').textContent");
      return [v === 'Saldo disponible: 1.234 €', `texto=${v}`];
    },
  );

  task(
    'el objetivo se mueve al hacer hover sobre otro elemento',
    '/objetivo-movil',
    async () => {
      await call({ action: 'hover', selector: 'Hogar' });
      await call({ action: 'click', selector: 'Jardín' });
    },
    async () => {
      const v = await dom("return document.getElementById('elegida').textContent");
      return [v === 'Categoría: Jardín', `texto=${v}`];
    },
  );

  task(
    'botón que solo tiene un icono SVG (aria-label)',
    '/icono',
    async () => {
      await call({ action: 'click', selector: 'Reproducir' });
    },
    async () => {
      const v = await dom("return document.getElementById('estado').textContent");
      return [v === 'Sonando', `estado=${v}`];
    },
  );

  task(
    'formulario en un iframe dentro de otro iframe',
    '/nido-1',
    async () => {
      await call({ action: 'fill', selector: 'Código postal', text: '33201' });
      await call({ action: 'click', selector: 'Validar código' });
    },
    async () => {
      const r = await service.execJs(
        scope,
        "const f = page.frames().find((x) => x.url().endsWith('/nido-3')); return f ? await f.evaluate(() => document.getElementById('r').textContent) : 'sin marco';",
      );
      return [r.text === 'Código válido: 33201', `texto=${r.text}`];
    },
  );

  task(
    'shadow DOM anidado (componente dentro de componente)',
    '/sombra-nido',
    async () => {
      await call({ action: 'fill', selector: 'Nombre interno', text: 'nico' });
      await call({ action: 'click', selector: 'Guardar interno' });
    },
    async () => {
      const v = await dom(
        "return document.querySelector('mi-panel').shadowRoot.querySelector('mi-inner').shadowRoot.getElementById('ok').textContent",
      );
      return [v === 'Interno: nico', `texto=${v}`];
    },
  );

  task(
    'menú con dos niveles de hover',
    '/hover-cadena',
    async () => {
      await call({ action: 'hover', selector: 'Productos' });
      await call({ action: 'hover', selector: 'Ofertas' });
      await call({ action: 'click', selector: 'Ver ofertas' });
    },
    async () => {
      const v = await dom("return document.getElementById('titulo').textContent");
      return [v === 'Ofertas de la semana', `titulo=${v}`];
    },
  );

  task(
    'corrección asíncrona: la página reformatea el valor después',
    '/correccion',
    async () => {
      const r = await call({
        action: 'fill',
        selector: 'IBAN de prueba',
        text: 'ES9121000418450200051332',
      });
      // La tool tiene que haber verificado el estado FINAL (con espacios), no la
      // primera lectura anterior a la corrección.
      if (!r.includes('ES91 2100 0418 4502 0005 1332')) {
        throw new Error(`la tool no verificó el valor final: ${r.slice(0, 120)}`);
      }
    },
    async () => {
      const v = await dom("return document.getElementById('iban').value");
      return [v === 'ES91 2100 0418 4502 0005 1332', `valor=${v}`];
    },
  );

  task(
    'grupo de radios y textarea multilínea',
    '/radios',
    async () => {
      await call({ action: 'click', selector: 'Envío express' });
      await call({ action: 'fill', selector: 'Nota', text: 'sin ascensor\ntercera planta' });
      await call({ action: 'click', selector: 'Guardar preferencias' });
    },
    async () => {
      const v = await dom("return document.getElementById('r').textContent");
      return [v === 'Preferido: express / nota: sin ascensor\ntercera planta', `texto=${v}`];
    },
  );
});
