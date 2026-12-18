import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { avatarConfig, avatarPng, avatarSvg } from '../src/webui/avatar.js';
import { renderManifest, renderPage, renderServiceWorker } from '../src/webui/page.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';
import { renderVozPage } from '../src/webui/voz-page.js';

describe('avatar configurable', () => {
  it('por defecto es Asistenta con la A y los colores de siempre', () => {
    expect(avatarConfig({})).toEqual({
      nombre: 'Asistenta',
      inicial: 'A',
      color: '#4f8cff',
      fondo: '#0b0f14',
    });
  });

  it('acepta nombre, inicial y colores del dueño', () => {
    const cfg = avatarConfig({
      PA_AVATAR_NOMBRE: 'Chochi',
      PA_AVATAR_COLOR: '#FF0000',
      PA_AVATAR_FONDO: '#101010',
    });
    expect(cfg).toEqual({ nombre: 'Chochi', inicial: 'C', color: '#ff0000', fondo: '#101010' });
    expect(avatarSvg(cfg)).toContain('>C</text>');
    expect(avatarSvg(cfg)).toContain('#ff0000');
  });

  it('un valor raro no rompe el HTML: se limpia o cae al defecto', () => {
    const cfg = avatarConfig({
      PA_AVATAR_NOMBRE: '<script>alert(1)</script>',
      PA_AVATAR_COLOR: 'rojo;}</style>',
      PA_AVATAR_FONDO: 'url(x)',
    });
    expect(cfg.nombre).not.toContain('<');
    expect(cfg.color).toBe('#4f8cff');
    expect(cfg.fondo).toBe('#0b0f14');
    expect(renderPage(cfg)).not.toContain('<script>alert(1)');
  });

  it('genera PNG válidos del tamaño pedido, distintos por inicial', () => {
    for (const size of [180, 192, 512]) {
      const png = avatarPng(avatarConfig({}), size);
      expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(png.readUInt32BE(16)).toBe(size);
      expect(png.readUInt32BE(20)).toBe(size);
      // IDAT descomprime a size filas de (1 + size*3) bytes.
      const idatStart = png.indexOf('IDAT') + 4;
      const idatLen = png.readUInt32BE(png.indexOf('IDAT') - 4);
      const raw = inflateSync(png.subarray(idatStart, idatStart + idatLen));
      expect(raw.length).toBe(size * (1 + size * 3));
    }
    const a = avatarPng(avatarConfig({}), 192);
    const c = avatarPng(avatarConfig({ PA_AVATAR_NOMBRE: 'Chochi' }), 192);
    expect(a.equals(c)).toBe(false);
    const maskable = avatarPng(avatarConfig({}), 512, true);
    expect(maskable.equals(avatarPng(avatarConfig({}), 512))).toBe(false);
  });
});

describe('PWA instalable', () => {
  it('el manifest trae PNG 192/512 + maskable y atajos a voz/chat/estado', () => {
    const manifest = JSON.parse(renderManifest(avatarConfig({ PA_AVATAR_NOMBRE: 'Chochi' })));
    expect(manifest.name).toBe('Chochi');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }),
        expect.objectContaining({ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }),
        expect.objectContaining({ purpose: 'maskable' }),
      ]),
    );
    expect(manifest.shortcuts.map((s: { url: string }) => s.url)).toEqual([
      '/voz?llamar=1',
      '/#tarjeta-chat',
      '/#tarjeta-estado',
    ]);
  });

  it('la página ofrece instalar, una sola barra móvil, acceso a Estado y avatar', () => {
    const html = renderPage(avatarConfig({ PA_AVATAR_NOMBRE: 'Chochi' }));
    expect(html).toContain('<h1>Chochi</h1>');
    expect(html).toContain('id="instalar"');
    expect(html).toContain('beforeinstallprompt');
    expect(html.match(/<nav class="nav-movil"/g)).toHaveLength(1);
    expect(html).toContain('href="#tarjeta-estado"');
    expect(html).toContain('href="/voz"');
    expect(html).toContain('id="tarjeta-chat"');
    expect(html).toContain('id="tarjeta-estado"');
    expect(html).toContain('/icon-180.png');
    expect(html).toContain('viewport-fit=cover');
  });

  it('el service worker cachea /voz y los iconos, nunca la API', () => {
    const sw = renderServiceWorker();
    expect(sw).toContain("'/voz'");
    expect(sw).toContain("'/icon-512.png'");
    expect(sw).toContain("url.pathname.indexOf('/api/') === 0");
    expect(sw).toContain('.match(url.pathname)');
  });
});

describe('voz móvil: interrupción y superficie', () => {
  const html = renderVozPage(avatarConfig({ PA_AVATAR_NOMBRE: 'Chochi' }));

  it('lleva avatar, manifest y vuelta al panel', () => {
    expect(html).toContain('Chochi · Voz');
    expect(html).toContain('rel="manifest"');
    expect(html).toContain('href="/"');
    expect(html).toContain("navigator.serviceWorker.register('/sw.js')");
  });

  it('pensando también se puede interrumpir (botón habilitado y aborta)', () => {
    expect(html).toContain('estaHablando() || peticionActiva');
    const pensando = html.slice(html.indexOf("fase === 'pensando'"));
    expect(pensando.slice(0, 300)).toContain('boton.disabled = false');
    expect(html).toContain('peticionActiva.abort()');
  });

  it('los callbacks de una respuesta interrumpida no reviven (generación)', () => {
    expect(html).toContain('generacion += 1');
    expect(html).toContain('gen === generacion');
    expect(html).toContain('if (gen !== generacion) return; // interrumpido mientras esperaba');
  });

  it('manos libres y leer en voz alta se recuerdan', () => {
    expect(html).toContain("localStorage.getItem('asistenta.voz.manos')");
    expect(html).toContain("localStorage.setItem('asistenta.voz.leer'");
  });
});

describe('iconos servidos por el panel', () => {
  let ui: Awaited<ReturnType<typeof startWebUi>>;
  beforeAll(async () => {
    const deps: WebUiDeps = {
      token: 'token-de-prueba-123',
      status: () => ({ ok: true }),
      sessions: () => ({ sessions: [] }),
      memory: () => ({ items: [] }),
      auditVerify: async () => ({ ok: true }),
      approve: async () => false,
    };
    ui = await startWebUi(deps);
  });
  afterAll(async () => {
    await ui.close();
  });

  it('sirve los PNG del manifest sin token (los pide el navegador al instalar)', async () => {
    for (const path of [
      '/icon-180.png',
      '/icon-192.png',
      '/icon-512.png',
      '/icon-maskable-512.png',
    ]) {
      const res = await fetch(new URL(path, ui.url));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      const bytes = Buffer.from(await res.arrayBuffer());
      expect(bytes[0]).toBe(0x89);
      expect(bytes.length).toBeGreaterThan(200);
    }
  });
});
