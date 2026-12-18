import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Cáscara móvil nativa con llamada directa: plugins oficiales de Capacitor 8,
 * botón «Llamar a Asistenta» y deep-links asistenta://llamar|voz hacia /voz
 * del panel, sin guardar nunca el token y sin abrir la navegación más allá
 * de *.ts.net. La cáscara carga el panel remoto, así que www no importa
 * Capacitor: usa window.Capacitor.Plugins con guardas y degrada en navegador.
 */

const root = join(import.meta.dirname, '..');
const leer = (rel: string) => readFileSync(join(root, rel), 'utf8');

const PLUGINS = [
  '@capacitor/app',
  '@capacitor/haptics',
  '@capacitor/network',
  '@capacitor/push-notifications',
  '@capacitor/splash-screen',
  '@capacitor/status-bar',
];

describe('app móvil nativa: plugins y config', () => {
  it('package.json: plugins oficiales v8 y scripts de plataforma', () => {
    const pkg = JSON.parse(leer('movil/package.json')) as {
      dependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    for (const plugin of PLUGINS) {
      expect(pkg.dependencies[plugin], plugin).toMatch(/^\^8\.0\.0$/);
    }
    expect(pkg.scripts['add:android']).toBe('cap add android');
    expect(pkg.scripts['add:ios']).toBe('cap add ios');
    expect(pkg.scripts.doctor).toBe('cap doctor');
    expect(pkg.scripts.sync).toBe('cap sync');
  });

  it('capacitor.config.json: splash/status/push y navegación solo *.ts.net', () => {
    const config = JSON.parse(leer('movil/capacitor.config.json')) as {
      server: { allowNavigation: string[]; androidScheme?: string; url?: string };
      plugins: {
        SplashScreen: { launchAutoHide: boolean; backgroundColor: string };
        StatusBar: { style: string; backgroundColor: string };
        PushNotifications: { presentationOptions: string[] };
      };
    };
    expect(config.server.allowNavigation).toEqual(['*.ts.net']);
    expect(config.server.androidScheme).toBe('https');
    expect(config.server.url).toBeUndefined();
    // El splash lo cierra www al estar listo; si se auto-ocultara, parpadearía.
    expect(config.plugins.SplashScreen.launchAutoHide).toBe(false);
    expect(config.plugins.SplashScreen.backgroundColor).toBe('#0b0f14');
    expect(config.plugins.StatusBar.style).toBe('DARK');
    expect(config.plugins.PushNotifications.presentationOptions).toEqual([
      'badge',
      'sound',
      'alert',
    ]);
  });
});

describe('app móvil nativa: llamada y deep-link en www', () => {
  const html = leer('movil/www/index.html');

  it('botón Llamar a Asistenta abre /voz y solo aparece con URL válida', () => {
    expect(html).toContain('id="llamar"');
    expect(html).toContain('Llamar a Asistenta');
    expect(html).toContain("ir('/voz')");
    expect(html).toContain('refrescarLlamar');
    expect(html).toContain('validarUrlPanel(urlInput.value');
  });

  it('deep-link asistenta://llamar y asistenta://voz precargan /voz validando el panel', () => {
    expect(html).toContain("url.protocol !== 'asistenta:'");
    expect(html).toContain("ruta !== '/llamar' && ruta !== '/voz'");
    expect(html).toContain("destino = '/voz'");
    expect(html).toContain("url.searchParams.get('panel')");
    // El panel del deep-link pasa la misma validación https *.ts.net.
    expect(html).toContain('validarUrlPanel(panel)');
    expect(html).toContain("'appUrlOpen'");
    expect(html).toContain('getLaunchUrl');
  });

  it('nunca guarda el token: solo viaja si lo escribes, y solo la URL se persiste', () => {
    expect(html).not.toMatch(/setItem\([^)]*token/i);
    expect(html).toContain('localStorage.setItem(CLAVE_URL, base)');
    expect(html).toContain("'?token=' + encodeURIComponent(token)");
    expect(html).not.toMatch(/(?:src|href)\s*=\s*"https?:/); // sin recursos externos
  });

  it('plugins con guardas window.Capacitor, sin importar Capacitor en www', () => {
    expect(html).toContain('window.Capacitor');
    expect(html).toContain('cap.Plugins');
    for (const nombre of ['App', 'Network', 'Haptics', 'SplashScreen', 'StatusBar']) {
      expect(html, nombre).toContain(`plugin('${nombre}')`);
    }
    expect(html).toContain("'networkStatusChange'");
    expect(html).not.toMatch(/from\s+['"]@capacitor\//);
    expect(html).not.toMatch(/import\s*\(/);
  });

  it('primer uso y demo intactos', () => {
    expect(html).toContain('id="entrar"');
    expect(html).toContain('id="ver-demo"');
    expect(html).toContain('DEMO · DATOS DE EJEMPLO');
    expect(html).toContain("url.protocol !== 'https:'");
  });
});
