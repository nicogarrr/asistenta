import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { doctorLinesEs } from '../src/doctor-labels.js';
import { subsistemasDoctorLines } from '../src/doctor-subsistemas.js';

const SECRET_PUENTE = 'SECRET_STARDIVE_TOKEN_XYZ_987654';
const SECRET_WEB = 'SECRET_WEB_TOKEN_ABC_123456789012';

describe('Doctor 360° de subsistemas', () => {
  it('muestra todos los subsistemas activos y alcanzables', async () => {
    const lines = await subsistemasDoctorLines({
      env: {
        PA_MOVIL_PUENTE: '1',
        PA_MOVIL_PUENTE_TOKEN: SECRET_PUENTE,
        PA_ORBIT_PORT: '8791',
        PA_ORBIT_CONECTORES: '1',
        PA_VOZ_LIVE: '1',
        PA_PANEL_EDIT: '1',
        PA_MOVIL_VISION_LOCAL: '1',
        PA_BROWSER_CDP_URL: 'http://127.0.0.1:9222',
      },
      probeStardive: async () => ({ ok: true, backends: ['iphone', 'android'], ocupado: {} }),
      probeTcp: async (port) => port === 8791,
      mediapipeReady: () => true,
      appUiReady: () => true,
      probeCdp: async (url) => {
        expect(url).toBe('http://127.0.0.1:9222');
        return { ok: true, browser: 'Chrome/131.0' };
      },
    });

    expect(lines).toEqual([
      'stardive        conectado (backends: iphone, android)',
      'orbit           activo en 127.0.0.1:8791 (conectores: activados; MediaPipe listo)',
      'voz live        encendida (/api/voz/live)',
      'panel editable  encendido (PA_PANEL_EDIT=1)',
      'movil vision    encendida',
      'app /app        compilada y lista',
      'chrome cdp      conectado (Chrome/131.0)',
    ]);
    expect(doctorLinesEs(lines)).toEqual(lines);
  });

  it('muestra todos los subsistemas apagados / fuera de línea', async () => {
    const lines = await subsistemasDoctorLines({
      env: {},
      probeTcp: async () => false,
      mediapipeReady: () => false,
      appUiReady: () => false,
    });

    expect(lines).toEqual([
      'stardive        apagado (activa PA_MOVIL_PUENTE=1 y PA_MOVIL_PUENTE_TOKEN en .env)',
      'orbit           en espera (abre con: pa orbit --abrir; conectores: apagados; sin MediaPipe)',
      'voz live        apagada (PA_VOZ_LIVE=1 para activar)',
      'panel editable  solo lectura (PA_PANEL_EDIT=1 para editar)',
      'movil vision    apagada (PA_MOVIL_VISION_LOCAL=1 opcional)',
      'app /app        sin compilar (ejecuta: npm run app:build)',
      'chrome cdp      no configurado (usa perfil propio; opcional PA_BROWSER_CDP_URL=http://127.0.0.1:9222)',
    ]);
  });

  it('Stardive ocupado, sin backends todavía y cuando no responde o lanza error', async () => {
    const busy = await subsistemasDoctorLines({
      env: { PA_MOVIL_PUENTE: '1', PA_MOVIL_PUENTE_TOKEN: SECRET_PUENTE },
      probeStardive: async () => ({
        ok: true,
        backends: [],
        ocupado: { iphone: true, android: false },
      }),
      probeTcp: async () => false,
      mediapipeReady: () => false,
      appUiReady: () => false,
    });
    expect(busy[0]).toBe('stardive        conectado (backends: ninguno todavía · ocupado: iphone)');

    const down = await subsistemasDoctorLines({
      env: { PA_MOVIL_PUENTE: '1', PA_MOVIL_PUENTE_TOKEN: SECRET_PUENTE },
      probeStardive: async () => ({ ok: false, error: `Fallo con token ${SECRET_PUENTE}` }),
      probeTcp: async () => false,
      mediapipeReady: () => false,
      appUiReady: () => false,
    });
    expect(down[0]).toBe('stardive        no responde (arranca: npm run movil)');

    const threw = await subsistemasDoctorLines({
      env: { PA_MOVIL_PUENTE: '1', PA_MOVIL_PUENTE_TOKEN: SECRET_PUENTE },
      probeStardive: async () => {
        throw new Error(`ECONNREFUSED ${SECRET_PUENTE}`);
      },
      probeTcp: async () => false,
      mediapipeReady: () => false,
      appUiReady: () => false,
    });
    expect(threw[0]).toBe('stardive        no responde (arranca: npm run movil)');
  });

  it('Orbit avisa de conflicto de puerto con el panel y no abre TCP', async () => {
    const probeTcp = vi.fn(async () => true);
    const lines = await subsistemasDoctorLines({
      env: { PA_ORBIT_PORT: '8787' },
      probeTcp,
      mediapipeReady: () => true,
      appUiReady: () => true,
    });
    expect(probeTcp).not.toHaveBeenCalled();
    expect(lines[1]).toBe('orbit           conflicto de puerto con panel (8787)');

    const customCollision = await subsistemasDoctorLines({
      env: { PA_ORBIT_PORT: '9100', PA_WEB_PORT: '9100' },
      probeTcp,
      mediapipeReady: () => true,
      appUiReady: () => true,
    });
    expect(customCollision[1]).toBe('orbit           conflicto de puerto con panel (9100)');
  });

  it('Chrome CDP soporta puerto, no responde y bloquea URLs fuera de loopback', async () => {
    const byPort = await subsistemasDoctorLines({
      env: { PA_BROWSER_CDP_PORT: '9222' },
      probeTcp: async () => false,
      mediapipeReady: () => false,
      appUiReady: () => false,
      probeCdp: async (url) => {
        expect(url).toBe('http://127.0.0.1:9222');
        return { ok: true, browser: 'Chromium/130.0' };
      },
    });
    expect(byPort[6]).toBe('chrome cdp      conectado (Chromium/130.0)');

    const unreachable = await subsistemasDoctorLines({
      env: { PA_BROWSER_CDP_URL: 'http://localhost:9333/' },
      probeTcp: async () => false,
      mediapipeReady: () => false,
      appUiReady: () => false,
      probeCdp: async (url) => {
        expect(url).toBe('http://localhost:9333');
        return { ok: false, error: 'timeout' };
      },
    });
    expect(unreachable[6]).toBe(
      'chrome cdp      sin respuesta en http://localhost:9333 (abre Chrome con --remote-debugging-port=9222)',
    );

    const probeCdp = vi.fn(async () => ({ ok: true, browser: 'Chrome' }));
    const remoteBlocked = await subsistemasDoctorLines({
      env: { PA_BROWSER_CDP_URL: 'http://example.com:9222' },
      probeTcp: async () => false,
      mediapipeReady: () => false,
      appUiReady: () => false,
      probeCdp,
    });
    expect(probeCdp).not.toHaveBeenCalled();
    expect(remoteBlocked[6]).toBe('chrome cdp      ignorado (solo loopback 127.0.0.1 o localhost)');
  });

  it('nunca filtra PA_MOVIL_PUENTE_TOKEN ni PA_WEB_TOKEN en ninguna línea', async () => {
    const lines = await subsistemasDoctorLines({
      env: {
        PA_MOVIL_PUENTE: '1',
        PA_MOVIL_PUENTE_TOKEN: SECRET_PUENTE,
        PA_WEB_TOKEN: SECRET_WEB,
        PA_ORBIT_PORT: '8791',
        PA_VOZ_LIVE: '1',
        PA_PANEL_EDIT: '1',
        PA_MOVIL_VISION_LOCAL: '1',
        PA_BROWSER_CDP_URL: `http://user:${SECRET_WEB}@127.0.0.1:9222`,
      },
      probeStardive: async () => ({ ok: false, error: SECRET_PUENTE }),
      probeTcp: async () => false,
      mediapipeReady: () => false,
      appUiReady: () => false,
      probeCdp: async () => ({ ok: false, error: SECRET_WEB }),
    });
    const joined = lines.join('\n');
    expect(joined).not.toContain(SECRET_PUENTE);
    expect(joined).not.toContain(SECRET_WEB);
  });

  it('comandos-locales.ts cablea subsistemasDoctorLines tras panelDoctorLines', () => {
    const src = readFileSync(
      join(__dirname, '..', 'src', 'daemon', 'comandos-locales.ts'),
      'utf8',
    );
    expect(src).toContain("await import('../doctor-subsistemas.js')");
    expect(src).toContain('lines.push(...(await subsistemasDoctorLines().catch(() => [])));');
  });

  it.skipIf(process.platform !== 'win32')(
    'deploy/windows/run-hidden.ps1 tiene sintaxis PowerShell 5.1 válida y timeout de 30s',
    () => {
      const psPath = resolve(__dirname, '..', 'deploy', 'windows', 'run-hidden.ps1');
      const content = readFileSync(psPath, 'utf8');
      expect(content).toContain("autostart-notify '+$event) 30 $repo");

      const cmd = `$err = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${psPath.replace(/'/g, "''")}', [ref]$null, [ref]$err); if ($err -and $err.Count -gt 0) { $err | ForEach-Object { $_.Message }; exit 1 }`;
      const res = spawnSync('powershell.exe', ['-NoProfile', '-Command', cmd], {
        encoding: 'utf8',
      });
      expect(res.status).toBe(0);
    },
  );
});
