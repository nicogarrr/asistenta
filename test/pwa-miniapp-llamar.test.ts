import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { avatarConfig } from '../src/webui/avatar.js';
import {
  avisoEntornoLlamada,
  detectarEntornoLlamada,
  microEnSegundoPlano,
  renderEntornoLlamadaScript,
} from '../src/webui/entorno-llamada.js';
import { renderMiniAppScript, rutaLlamarMiniApp } from '../src/webui/miniapp.js';
import { renderManifest } from '../src/webui/page.js';
import { avisoLlamadaPush, cuerpoAviso } from '../src/webui/push.js';
import { renderManifestPwa, renderServiceWorkerPwa } from '../src/webui/pwa.js';
import { renderVozPage } from '../src/webui/voz-page.js';

/**
 * Puerta de llamada PWA + Mini App: atajo «Llamar», share_target, protocolo,
 * push tipo llamada con deep-link a /voz, enlace Mini App sin token en la URL
 * y detección honesta de entorno (sin prometer segundo plano ni CallKit).
 */
describe('manifest: puerta de llamada', () => {
  it('el manifest servido (page.ts) trae Llamar, share_target y protocolo', () => {
    const m = JSON.parse(renderManifest(avatarConfig({})));
    expect(m.shortcuts[0]).toMatchObject({
      name: 'Llamar',
      short_name: 'Llamar',
      url: '/voz?llamar=1',
    });
    expect(m.share_target).toEqual({
      action: '/voz',
      method: 'GET',
      params: { title: 'titulo', text: 'texto', url: 'enlace' },
    });
    expect(m.protocol_handlers).toEqual([
      { protocol: 'web+asistenta', url: '/voz?llamar=1&protocolo=%s' },
    ]);
    // Iconos de siempre, sin tocar.
    expect(m.icons.map((i: { src: string }) => i.src)).toContain('/icon-512.png');
  });

  it('el manifest de pwa.ts coincide en la puerta de llamada', () => {
    const m = JSON.parse(renderManifestPwa('data:image/svg+xml,x'));
    expect(m.shortcuts[0]).toMatchObject({ name: 'Llamar', url: '/voz?llamar=1' });
    expect(m.share_target.action).toBe('/voz');
    expect(m.protocol_handlers[0].protocol).toBe('web+asistenta');
  });
});

describe('push de llamada', () => {
  it('avisoLlamadaPush apunta a /voz?llamar=1 y cuerpoAviso lleva el tipo', () => {
    const aviso = avisoLlamadaPush('Asistenta', '  Es la hora  de la pastilla ');
    expect(aviso).toMatchObject({
      titulo: 'Asistenta te llama',
      cuerpo: 'Es la hora de la pastilla',
      url: '/voz?llamar=1',
      tipo: 'llamada',
      urgencia: 'high',
    });
    const datos = JSON.parse(cuerpoAviso(aviso).toString('utf8'));
    expect(datos).toMatchObject({ tipo: 'llamada', url: '/voz?llamar=1' });
  });

  it('un aviso normal no cambia de forma (sin tipo)', () => {
    const datos = JSON.parse(
      cuerpoAviso({ titulo: 'Hola', cuerpo: 'x', url: '/' }).toString('utf8'),
    );
    expect(datos.tipo).toBeUndefined();
  });

  it('el SW pinta la llamada persistente con botones y descarta sin abrir', () => {
    const sw = renderServiceWorkerPwa();
    expect(sw).toContain("datos.tipo === 'llamada'");
    expect(sw).toContain('requireInteraction: esLlamada');
    expect(sw).toContain("{ action: 'llamar', title: 'Llamar' }");
    expect(sw).toContain("{ action: 'descartar', title: 'Descartar' }");
    expect(sw).toContain("if (event.action === 'descartar') return;");
    expect(sw).toContain("'/voz?llamar=1'");
    // Deep-link solo a rutas propias: //otro-host no cuela.
    expect(sw).toContain('[^\\s\\\\]');
  });
});

describe('Mini App: enlace Llamar sin token en la URL', () => {
  it('rutaLlamarMiniApp conserva la firma en el fragmento', () => {
    const hash = '#tgWebAppData=query_id%3D1%26hash%3Dabc&tgWebAppVersion=8.0';
    const ruta = rutaLlamarMiniApp(hash);
    expect(ruta).toBe('/voz?llamar=1#tgWebAppData=query_id%3D1%26hash%3Dabc');
    expect(ruta).not.toContain('token=');
    expect(rutaLlamarMiniApp('#otra=cosa')).toBeNull();
    expect(rutaLlamarMiniApp('')).toBeNull();
  });

  it('el script del panel reescribe los enlaces a /voz con la firma', async () => {
    const enlaces = [
      {
        href: '/voz',
        setAttribute(_k: string, v: string) {
          this.href = v;
        },
      },
    ];
    const store = new Map<string, string>();
    const window: Record<string, unknown> = {
      location: {
        hash: '#tgWebAppData=query_id%3D1%26hash%3Dabc',
        pathname: '/',
        replace: () => {},
      },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    };
    window.parent = window;
    runInNewContext(renderMiniAppScript(), {
      window,
      URLSearchParams,
      JSON,
      encodeURIComponent,
      document: {
        getElementById: () => null,
        querySelectorAll: () => enlaces,
      },
      fetch: async () => ({ ok: true, status: 200, json: async () => ({ token: 't' }) }),
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(enlaces[0]?.href).toBe('/voz?llamar=1#tgWebAppData=query_id%3D1%26hash%3Dabc');
  });
});

describe('entorno de llamada', () => {
  it('detecta telegram > capacitor > standalone > navegador', () => {
    expect(detectarEntornoLlamada({ hash: '#tgWebAppData=x', standaloneMedia: true })).toBe(
      'telegram',
    );
    expect(detectarEntornoLlamada({ telegramWebApp: true })).toBe('telegram');
    expect(detectarEntornoLlamada({ capacitor: true, standaloneMedia: true })).toBe('capacitor');
    expect(detectarEntornoLlamada({ standaloneMedia: true })).toBe('pwa-standalone');
    expect(detectarEntornoLlamada({ navigatorStandalone: true })).toBe('pwa-standalone');
    expect(detectarEntornoLlamada({})).toBe('navegador');
    // Un hash parecido pero sin la clave no es Telegram.
    expect(detectarEntornoLlamada({ hash: '#xtgWebAppData=x' })).toBe('navegador');
  });

  it('ningún entorno promete micro en segundo plano y el aviso lo dice', () => {
    for (const e of ['telegram', 'capacitor', 'pwa-standalone', 'navegador'] as const) {
      expect(microEnSegundoPlano(e)).toBe(false);
      expect(avisoEntornoLlamada(e)).toMatch(/micrófono se corta|puede cortarse/);
    }
  });

  it('el script de cliente expone el entorno y pinta el aviso', () => {
    const caja = { textContent: '', hidden: true };
    const window: Record<string, unknown> = {
      location: { hash: '#tgWebAppData=x' },
      navigator: {},
      matchMedia: () => ({ matches: false }),
    };
    runInNewContext(renderEntornoLlamadaScript(), {
      window,
      document: { getElementById: () => caja },
    });
    expect(window.asistentaEntornoLlamada).toMatchObject({
      entorno: 'telegram',
      microEnSegundoPlano: false,
    });
    expect(caja.hidden).toBe(false);
    expect(caja.textContent).toContain('Telegram');
  });

  it('/voz lleva el aviso de entorno y atiende ?llamar=1 y lo compartido', () => {
    const html = renderVozPage();
    expect(html).toContain('id="aviso-entorno"');
    expect(html).toContain('asistentaEntornoLlamada');
    expect(html).toContain("q.get('llamar') === '1'");
    expect(html).toContain('el micrófono no se abre solo');
    expect(html).toContain("q.get('texto')");
    // La firma de Telegram crea la cookie de sesión, sin token en el WebView.
    expect(html).toContain('/api/miniapp');
    expect(html).not.toContain('habiaToken');
  });
});
