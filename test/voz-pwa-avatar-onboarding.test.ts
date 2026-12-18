import { createContext, runInContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  avatarSvgCliente as avatarSvg,
  glifoAvatar,
  normalizarAvatar,
  parseAvatar,
  renderAvatarScript,
  serializarAvatar,
} from '../src/webui/avatar.js';
import { crearDetectorBargeIn, renderBargeInScript } from '../src/webui/barge-in.js';
import {
  anteriorOnboarding,
  debeMostrarOnboarding,
  ONBOARDING_INICIAL,
  PASOS_ONBOARDING,
  parseOnboarding,
  progresoOnboarding,
  saltarOnboarding,
  siguienteOnboarding,
} from '../src/webui/onboarding.js';
import { renderPage } from '../src/webui/page.js';
import { iconoPng, renderManifestPwa, renderServiceWorkerPwa } from '../src/webui/pwa.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';
import { renderVozPage } from '../src/webui/voz-page.js';

describe('avatar configurable', () => {
  it('normaliza contra listas cerradas y sanea el nombre', () => {
    const c = normalizarAvatar({
      nombre: '  <b>Nico</b>   "la"  ',
      estilo: 'emoji',
      emoji: '🦉',
      color: 'violeta',
    });
    expect(c).toEqual({
      version: 1,
      nombre: 'bNico/b la',
      estilo: 'emoji',
      emoji: '🦉',
      color: 'violeta',
    });
    expect(glifoAvatar(c)).toBe('🦉');
  });

  it('un valor manipulado cae al avatar por defecto, nunca tal cual', () => {
    const c = parseAvatar('{"nombre":"","estilo":"url","emoji":"<script>","color":"red;}"}');
    expect(c.nombre).toBe('Asistenta');
    expect(c.estilo).toBe('orbe');
    expect(c.emoji).toBe('✨');
    expect(c.color).toBe('azul');
    expect(parseAvatar('no-json')).toEqual(parseAvatar(null));
    expect(parseAvatar(serializarAvatar({ ...c, estilo: 'inicial', nombre: 'luna' })).nombre).toBe(
      'luna',
    );
    expect(glifoAvatar({ ...c, estilo: 'inicial', nombre: 'luna' })).toBe('L');
  });

  it('el SVG del avatar no incrusta marcas del nombre', () => {
    const svg = avatarSvg({ nombre: '<script>alert(1)</script>', estilo: 'inicial' });
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('<svg');
  });

  it('el script del navegador es JS válido y aplica el avatar guardado', () => {
    const nodos: Array<Record<string, unknown>> = [];
    const nodo = () => {
      const n: Record<string, unknown> = {
        textContent: '',
        style: { setProperty: () => {} },
        setAttribute: () => {},
      };
      nodos.push(n);
      return n;
    };
    const almacen = new Map([
      ['asistenta.avatar.v1', JSON.stringify({ nombre: 'Luna', estilo: 'inicial', color: 'rosa' })],
    ]);
    const contexto = createContext({
      window: {},
      document: {
        title: 'Asistenta · Panel local',
        documentElement: { style: { setProperty: () => {} } },
        querySelectorAll: (sel: string) => (sel === '[data-avatar]' ? [nodo()] : [nodo()]),
        dispatchEvent: () => true,
      },
      localStorage: {
        getItem: (k: string) => almacen.get(k) ?? null,
        setItem: (k: string, v: string) => almacen.set(k, v),
      },
      CustomEvent: class {
        tipo: string;
        init: unknown;
        constructor(tipo: string, init: unknown) {
          this.tipo = tipo;
          this.init = init;
        }
      },
    });
    runInContext(renderAvatarScript(), contexto);
    expect(nodos[0]?.textContent).toBe('L');
    expect(nodos[1]?.textContent).toBe('Luna');
    const api = (contexto.window as { asistentaAvatar: { guardar: (p: object) => unknown } })
      .asistentaAvatar;
    expect(api.guardar({ color: 'no-existe' })).toMatchObject({ color: 'azul', nombre: 'Luna' });
  });
});

describe('onboarding de primer uso', () => {
  it('recorre los pasos y se completa al final o al saltar', () => {
    let e = ONBOARDING_INICIAL;
    expect(progresoOnboarding(e)).toEqual({
      actual: 1,
      total: PASOS_ONBOARDING.length,
      porcentaje: 20,
    });
    for (let i = 0; i < PASOS_ONBOARDING.length; i += 1) e = siguienteOnboarding(e);
    expect(e.completado).toBe(true);
    expect(progresoOnboarding(e).porcentaje).toBe(100);
    expect(saltarOnboarding(ONBOARDING_INICIAL).completado).toBe(true);
    expect(anteriorOnboarding({ version: 1, paso: 2, completado: true })).toEqual({
      version: 1,
      paso: 1,
      completado: false,
    });
  });

  it('solo se muestra con token y sin completar; el estado corrupto se sanea', () => {
    expect(debeMostrarOnboarding(ONBOARDING_INICIAL, { hayToken: true })).toBe(true);
    expect(debeMostrarOnboarding(ONBOARDING_INICIAL, { hayToken: false })).toBe(false);
    expect(debeMostrarOnboarding(saltarOnboarding(ONBOARDING_INICIAL), { hayToken: true })).toBe(
      false,
    );
    expect(parseOnboarding('{"paso":99}').paso).toBe(PASOS_ONBOARDING.length - 1);
    expect(parseOnboarding('{roto')).toEqual(ONBOARDING_INICIAL);
  });

  it('la guía se autoabre tras el load, no antes de que se guarde el token de la URL', () => {
    const html = renderPage();
    // El script de la guía corre antes que el que guarda ?token=; el chequeo
    // de primer uso tiene que esperar al load o la primera visita no vería
    // nunca la guía (regresión medida con navegador real 2026-12-15).
    expect(html).toContain("window.addEventListener('load', autoAbrirPrimerUso)");
    expect(html).toContain("document.readyState === 'complete'");
  });

  it('todas las secciones de lo programado tienen texto de vacío', () => {
    const html = renderPage();
    expect(html).toContain('El ojo de águila no vigila nada.');
  });

  it('el panel trae la guía, el avatar y la navegación móvil', () => {
    const html = renderPage();
    expect(html).toContain('<dialog id="guia"');
    expect(html).toContain('data-abrir-guia');
    expect(html).toContain('data-instalar');
    expect(html).toContain('data-avatar');
    expect(html).toContain('class="nav-movil"');
    expect(html).toContain('href="/voz"');
    expect(html).toContain('id="tarjeta-chat"');
    expect(html).toContain('id="tarjeta-objetivos"');
    expect(html).toContain('/apple-touch-icon.png');
    expect(html).toContain('beforeinstallprompt');
  });
});

describe('PWA instalable', () => {
  it('el manifest trae iconos PNG 192/512/maskable y atajos a voz/chat/objetivos', () => {
    const manifest = JSON.parse(renderManifestPwa('data:image/svg+xml,x')) as {
      icons: Array<{ src: string; sizes: string; purpose: string }>;
      shortcuts: Array<{ url: string }>;
      display: string;
    };
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons).toContainEqual(
      expect.objectContaining({ src: '/icono-192.png', sizes: '192x192' }),
    );
    expect(manifest.icons).toContainEqual(
      expect.objectContaining({ src: '/icono-512.png', sizes: '512x512' }),
    );
    expect(manifest.icons).toContainEqual(expect.objectContaining({ purpose: 'maskable' }));
    expect(manifest.shortcuts.map((s) => s.url)).toEqual([
      '/voz?llamar=1',
      '/#tarjeta-chat',
      '/#tarjeta-objetivos',
    ]);
  });

  it('el service worker cachea la cáscara (panel y /voz) y nunca la API', () => {
    const sw = renderServiceWorkerPwa();
    expect(sw).toContain("'/voz'");
    expect(sw).toContain("'/icono-192.png'");
    expect(sw).toContain("indexOf('/api/')");
    expect(sw).toContain('asistenta-webui-v4');
    // Rotación de suscripción push: se recrea en el SW, no muere en silencio.
    expect(sw).toContain("addEventListener('pushsubscriptionchange'");
  });

  it('los iconos son PNG válidos del tamaño pedido', () => {
    for (const [size, maskable] of [
      [192, false],
      [512, false],
      [512, true],
      [180, true],
    ] as const) {
      const png = iconoPng(size, maskable);
      expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(png.readUInt32BE(16)).toBe(size);
      expect(png.readUInt32BE(20)).toBe(size);
      expect(png.length).toBeGreaterThan(500);
    }
    expect(iconoPng(512, true).equals(iconoPng(512, false))).toBe(false);
    expect(() => iconoPng(8)).toThrow();
  });
});

describe('barge-in por voz', () => {
  function alimentar(
    detector: ReturnType<typeof crearDetectorBargeIn>,
    rms: number,
    desde: number,
    hasta: number,
  ) {
    let disparo = false;
    for (let t = desde; t <= hasta; t += 50) disparo = detector.alimentar(rms, t) || disparo;
    return disparo;
  }

  it('el eco residual de la propia voz no interrumpe', () => {
    const d = crearDetectorBargeIn();
    d.reiniciar(0);
    expect(alimentar(d, 0.02, 0, 5000)).toBe(false);
    expect(d.lineaBase()).toBeGreaterThan(0);
  });

  it('una voz sostenida por encima del eco interrumpe una sola vez', () => {
    const d = crearDetectorBargeIn();
    d.reiniciar(0);
    alimentar(d, 0.02, 0, 1000); // eco de fondo
    expect(alimentar(d, 0.16, 1050, 1250)).toBe(false); // aún no sostenida
    expect(alimentar(d, 0.16, 1300, 1600)).toBe(true);
    expect(d.alimentar(0.16, 2000)).toBe(false); // una sola vez
  });

  it('la gracia inicial y un golpe breve no interrumpen', () => {
    const d = crearDetectorBargeIn();
    d.reiniciar(0);
    expect(alimentar(d, 0.3, 0, 400)).toBe(false); // arranque del altavoz
    expect(alimentar(d, 0.3, 1000, 1100)).toBe(false); // tos/golpe
    expect(alimentar(d, 0.01, 1150, 2000)).toBe(false);
  });

  it('/voz trae el interruptor, el detector, wake lock y el avatar', () => {
    const html = renderVozPage();
    expect(html).toContain('id="barge"');
    expect(html).toContain('Interrumpir hablando');
    expect(html).toContain('asistentaBargeIn');
    expect(html).toContain('wakeLock');
    expect(html).toContain('data-avatar');
    expect(html).toContain('rel="manifest"');
    expect(() => new Function(renderBargeInScript())).not.toThrow();
  });
});

describe('servidor: iconos y manifest de la PWA', () => {
  const deps: WebUiDeps = {
    token: 'token-de-prueba',
    status: () => ({ ok: true }),
    sessions: () => [],
    memory: () => ({}),
    auditVerify: async () => ({ ok: true }),
    approve: async () => true,
  };
  let ui: Awaited<ReturnType<typeof startWebUi>>;
  beforeAll(async () => {
    ui = await startWebUi(deps);
  });
  afterAll(async () => {
    await ui.close();
  });

  it('sirve los PNG sin token, con caché larga', async () => {
    for (const ruta of [
      '/icono-192.png',
      '/icono-512.png',
      '/icono-maskable-512.png',
      '/apple-touch-icon.png',
    ]) {
      const res = await fetch(new URL(ruta, ui.url));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(res.headers.get('cache-control')).toContain('max-age=604800');
      const bytes = Buffer.from(await res.arrayBuffer());
      expect(bytes[0]).toBe(0x89);
    }
  });

  it('el manifest servido es instalable y /voz enlaza el manifest', async () => {
    const manifest = (await (await fetch(new URL('/manifest.webmanifest', ui.url))).json()) as {
      icons: Array<{ type: string }>;
    };
    expect(manifest.icons.some((i) => i.type === 'image/png')).toBe(true);
    const voz = await (await fetch(new URL('/voz', ui.url))).text();
    expect(voz).toContain('rel="manifest"');
  });
});
