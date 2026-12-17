import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Móvil nativo (Capacitor) + guía de conectores en 1 paso: la cáscara vive
 * fuera del daemon, nace tras PA_MOVIL_NATIVO=1 exacto, solo navega al panel
 * por Tailscale y no guarda el token. Las guías atan costes/checklist de
 * tiendas y la lista exacta de Google/Telegram para que no caduquen en
 * silencio.
 */

const root = join(import.meta.dirname, '..');
const leer = (rel: string) => readFileSync(join(root, rel), 'utf8');

describe('cáscara Capacitor tras flag', () => {
  it('config: solo navega a *.ts.net y no trae URL de servidor', () => {
    const config = JSON.parse(leer('movil/capacitor.config.json')) as {
      appId: string;
      webDir: string;
      server: { allowNavigation: string[]; url?: string };
    };
    expect(config.webDir).toBe('www');
    expect(config.server.allowNavigation).toEqual(['*.ts.net']);
    expect(config.server.url).toBeUndefined();
    const pkg = JSON.parse(leer('movil/package.json')) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies['@capacitor/core']).toMatch(/^\^8\./);
  });

  it('primer uso: valida https *.ts.net y guarda solo la URL, nunca el token', () => {
    const html = leer('movil/www/index.html');
    expect(html).toContain('validarUrlPanel');
    expect(html).toContain("url.protocol !== 'https:'");
    expect(html).toContain('ts\\.net');
    expect(html).toContain('asistenta.movil.url');
    expect(html).not.toMatch(/setItem\([^)]*token/i);
    expect(html).not.toMatch(/(?:src|href)\s*=\s*"https?:/); // sin recursos externos
  });

  it('generador: sin PA_MOVIL_NATIVO=1 exacto se niega y no escribe', () => {
    const assets = join(root, 'movil', 'assets');
    rmSync(assets, { recursive: true, force: true });
    for (const valor of [undefined, 'true', '0']) {
      const env = { ...process.env };
      delete env.PA_MOVIL_NATIVO;
      if (valor !== undefined) env.PA_MOVIL_NATIVO = valor;
      const r = spawnSync(process.execPath, [join(root, 'movil', 'generar-recursos.mjs')], {
        env,
        encoding: 'utf8',
      });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('PA_MOVIL_NATIVO');
      expect(existsSync(assets)).toBe(false);
    }
  });

  it('generador: con el flag crea iconos 1024 y splash 2732 desde el logo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'movil-icono-'));
    const fixture = join(dir, 'pwa.mjs');
    // Logo falso con el mismo formato que iconoPng: RGBA, filtro 0 por fila.
    writeFileSync(
      fixture,
      [
        "import { deflateSync } from 'node:zlib';",
        'const CRC = Array.from({ length: 256 }, (_, n) => {',
        '  let c = n;',
        '  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;',
        '  return c;',
        '});',
        'function crc32(b) { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }',
        'function trozo(t, d) { const h = Buffer.alloc(8); h.writeUInt32BE(d.length, 0); h.write(t, 4); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([h.subarray(4), d])), 0); return Buffer.concat([h, d, c]); }',
        'export function iconoPng(size) {',
        '  const crudo = Buffer.alloc(size * (1 + size * 4), 200);',
        '  for (let y = 0; y < size; y++) crudo[y * (1 + size * 4)] = 0;',
        '  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;',
        "  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), trozo('IHDR', ihdr), trozo('IDAT', deflateSync(crudo)), trozo('IEND', Buffer.alloc(0))]);",
        '}',
      ].join('\n'),
    );
    const assets = join(root, 'movil', 'assets');
    try {
      const r = spawnSync(process.execPath, [join(root, 'movil', 'generar-recursos.mjs')], {
        env: { ...process.env, PA_MOVIL_NATIVO: '1', PA_MOVIL_ICONO_JS: fixture },
        encoding: 'utf8',
      });
      expect(r.status, r.stderr).toBe(0);
      const dims = (nombre: string) => {
        const png = readFileSync(join(assets, nombre));
        expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
        return [png.readUInt32BE(16), png.readUInt32BE(20)];
      };
      expect(dims('icon-only.png')).toEqual([1024, 1024]);
      expect(dims('icon-foreground.png')).toEqual([1024, 1024]);
      expect(dims('icon-background.png')).toEqual([1024, 1024]);
      expect(dims('splash.png')).toEqual([2732, 2732]);
      expect(dims('splash-dark.png')).toEqual([2732, 2732]);
    } finally {
      rmSync(assets, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('guías: tiendas y conectores en 1 paso', () => {
  it('tiendas: decisión TWA/Capacitor, costes exactos y bloqueos declarados', () => {
    const doc = leer('docs/movil-nativo-tiendas.md');
    expect(doc).toContain('TWA');
    expect(doc).toContain('Descartada hoy');
    expect(doc).toContain('US$25, una sola vez');
    expect(doc).toContain('99 USD por año');
    expect(doc).toContain('US$124');
    expect(doc).toContain('12 testers');
    expect(doc).toContain('14 días');
    expect(doc).toContain('PA_MOVIL_NATIVO=1');
    expect(doc).toContain('Modo demo para revisores');
  });

  it('conectores: flags, scopes readonly y lista exacta Google/Telegram', () => {
    const doc = leer('docs/conectores-1-paso.md');
    expect(doc).toContain('PA_CONECTORES_OAUTH=1');
    expect(doc).toContain('PA_CONECTORES_REALES=1');
    expect(doc).toContain('gmail.readonly');
    expect(doc).toContain('calendar.readonly');
    expect(doc).toContain('drive.readonly');
    expect(doc).toContain('pa conexiones oauth conectar gmail');
    expect(doc).toContain('@BotFather');
    expect(doc).toContain('pa vault set-stdin telegram:botToken');
    expect(doc).toContain('pa conexiones conectar mensajeria');
    expect(doc).not.toContain('aún no está inyectada');
  });
});
