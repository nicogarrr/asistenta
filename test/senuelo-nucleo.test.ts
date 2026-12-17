import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type SenueloHandle, senueloActivo, startSenuelo } from '../src/senuelo/index.js';

const DIR = join(import.meta.dirname, '..', 'src', 'senuelo');
const fuentes = () =>
  readdirSync(DIR)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => ({ f, src: readFileSync(join(DIR, f), 'utf8') }));

/** Todo lo que el señuelo puede importar. Nada de db, credenciales, tools, memoria ni canales. */
const PERMITIDOS = new Set([
  // node:http por require (sin cargar undici al arrancar); solo reexporta
  // createServer/request y no abre nada por su cuenta.
  '../node-http.js',
  'node:crypto',
  './canarios.js',
  './aviso.js',
  './registro.js',
  './index.js',
  './rutas.js',
  './tarpit.js',
]);
/**
 * Este guard es contra descuido, no contra intención: un atacante que escribe código a mano lo
 * esquiva (p. ej. con strings partidos). Atrapa los atajos habituales de un cambio sin querer.
 */
const importsDe = (src: string) => [
  // `import type … from 'node:http'` se borra al compilar: no carga nada ni
  // rompe el aislamiento, así que no cuenta como dependencia.
  ...[...src.replace(/^\s*import\s+type\b[^;]*;/gm, '').matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map(
    (m) => m[1] ?? '',
  ),
  // import 'x' sin from (efecto lateral)
  ...[...src.matchAll(/(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g)].map((m) => m[1] ?? ''),
];

describe('señuelo: aislamiento por construcción', () => {
  it('hay código que mirar (el test no pasa por vacío)', () => {
    expect(fuentes().length).toBeGreaterThan(0);
  });

  it('solo importa de una lista corta', () => {
    for (const { f, src } of fuentes()) {
      for (const dep of importsDe(src)) {
        expect(PERMITIDOS.has(dep), `${f} importa ${dep}`).toBe(true);
      }
    }
  });

  it('no usa import dinámico ni require', () => {
    for (const { f, src } of fuentes()) {
      expect(/\bimport\s*\(/.test(src), `${f} import()`).toBe(false);
      expect(/\brequire\s*\(/.test(src), `${f} require()`).toBe(false);
    }
  });

  it('no abre sockets salientes, no toca disco, entorno ni procesos', () => {
    const prohibido = [
      /\bfetch\s*\(/,
      /\.request\s*\(/,
      /\.connect\s*\(/,
      /\bconnect\s*\(/,
      /createConnection/,
      /node:fs|node:child_process|node:dns|node:https|node:tls|node:dgram/,
      /\bprocess\b/,
      /\bglobalThis\b/,
      /\bWebSocket\b|\bEventSource\b|XMLHttpRequest/,
      /\bhttp\.(get|request)\b|\{[^}]*\b(get|request)\b[^}]*\}\s*from\s*['"]node:http['"]/,
      /\bFunction\s*\(|\beval\s*\(/,
      /\[\s*['"]env['"]\s*\]/,
    ];
    for (const { f, src } of fuentes()) {
      for (const re of prohibido) expect(re.test(src), `${f} ${re}`).toBe(false);
    }
  });
});

describe('señuelo: apagado por defecto', () => {
  it('solo PA_SENUELO=1 lo enciende', () => {
    expect(senueloActivo({})).toBe(false);
    expect(senueloActivo({ PA_SENUELO: '' })).toBe(false);
    expect(senueloActivo({ PA_SENUELO: '0' })).toBe(false);
    expect(senueloActivo({ PA_SENUELO: 'true' })).toBe(false);
    expect(senueloActivo({ PA_SENUELO: '1' })).toBe(true);
  });

  it('sin la variable no se abre ningún puerto', async () => {
    expect(await startSenuelo({ env: {} })).toBeNull();
  });
});

describe('señuelo: listener propio', () => {
  let h: SenueloHandle | null = null;
  afterEach(async () => {
    await h?.close();
    h = null;
  });
  const abrir = async (extra: Record<string, unknown> = {}) => {
    const r = await startSenuelo({ env: { PA_SENUELO: '1' }, ...extra });
    if (!r) throw new Error('el señuelo no arrancó con PA_SENUELO=1');
    h = r;
    return r;
  };

  it('escucha solo en loopback y en puerto efímero', async () => {
    const s = await abrir();
    expect(s.host).toBe('127.0.0.1');
    expect(s.port).toBeGreaterThan(0);
    const r = await fetch(`http://127.0.0.1:${s.port}/`);
    expect(r.status).toBeGreaterThanOrEqual(200);
  });

  it('rechaza una dirección que no es loopback salvo opción explícita lan', async () => {
    await expect(startSenuelo({ env: { PA_SENUELO: '1' }, host: '0.0.0.0' })).rejects.toThrow(
      /loopback/,
    );
    await expect(startSenuelo({ env: { PA_SENUELO: '1' }, host: '192.168.1.5' })).rejects.toThrow(
      /loopback/,
    );
  });

  it('responde igual a la misma ruta, con tope de bytes y sin datos del dueño', async () => {
    process.env.PA_SENUELO_TEST_SECRETO = 'sk-secreto-del-dueno-123';
    try {
      const s = await abrir();
      const a = await (await fetch(`http://127.0.0.1:${s.port}/cualquier/cosa`)).text();
      const b = await (await fetch(`http://127.0.0.1:${s.port}/cualquier/cosa`)).text();
      expect(a).toBe(b);
      expect(Buffer.byteLength(a)).toBeLessThanOrEqual(4096);
      expect(a).not.toContain('sk-secreto-del-dueno-123');
      const larga = await fetch(`http://127.0.0.1:${s.port}/${'a'.repeat(5000)}`);
      expect(Buffer.byteLength(await larga.text())).toBeLessThanOrEqual(4096);
    } finally {
      delete process.env.PA_SENUELO_TEST_SECRETO;
    }
  });

  it('solo atiende GET y HEAD', async () => {
    const s = await abrir();
    const r = await fetch(`http://127.0.0.1:${s.port}/`, { method: 'POST', body: 'x' });
    expect(r.status).toBe(405);
  });

  it('al cerrar libera el puerto', async () => {
    const s = await abrir();
    const puerto = s.port;
    await s.close();
    h = null;
    await expect(fetch(`http://127.0.0.1:${puerto}/`)).rejects.toThrow();
  });
});
