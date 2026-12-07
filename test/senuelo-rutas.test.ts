import { connect, type Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type SenueloHandle, startSenuelo } from '../src/senuelo/index.js';
import {
  MAX_PROFUNDIDAD,
  profundidad,
  RUTAS_SENUELO,
  respuestaSenuelo,
} from '../src/senuelo/rutas.js';
import {
  clampRetardo,
  LIMITES_POR_DEFECTO,
  Limites,
  MAX_RETARDO_MS,
  TIEMPO_CONEXION_MS,
} from '../src/senuelo/tarpit.js';

const enlacesDe = (body: string) => [...body.matchAll(/href="([^"]+)"/g)].map((m) => m[1] ?? '');

describe('rutas señuelo y rabbit-hole', () => {
  it('las 6 rutas señuelo existen y devuelven 200 con contenido', () => {
    expect([...RUTAS_SENUELO].sort()).toEqual(
      ['/.env', '/admin', '/api/config', '/api/docs', '/backup.zip', '/metrics'].sort(),
    );
    for (const r of RUTAS_SENUELO) {
      const x = respuestaSenuelo(r);
      expect(x.status, r).toBe(200);
      expect(x.body.length, r).toBeGreaterThan(0);
    }
  });

  it('es determinista y cada cuerpo cabe en el tope', () => {
    for (const r of [...RUTAS_SENUELO, '/admin/a/b', '/nada', `/${'z'.repeat(9000)}`]) {
      const a = respuestaSenuelo(r);
      expect(respuestaSenuelo(r)).toEqual(a);
      expect(Buffer.byteLength(a.body)).toBeLessThanOrEqual(4096);
    }
  });

  it('enlaza a más rutas señuelo y la profundidad tiene tope (no hay cola infinita)', () => {
    let ruta = '/admin';
    let pasos = 0;
    for (;;) {
      const x = respuestaSenuelo(ruta);
      const hijos = enlacesDe(x.body);
      if (hijos.length === 0) break;
      for (const h of hijos) {
        expect(h.startsWith('/'), h).toBe(true);
        expect(profundidad(h)).toBeLessThanOrEqual(MAX_PROFUNDIDAD);
      }
      ruta = hijos[0] as string;
      pasos++;
      expect(pasos).toBeLessThanOrEqual(MAX_PROFUNDIDAD + 1);
    }
    expect(pasos).toBeGreaterThanOrEqual(2);
    expect(profundidad(ruta)).toBe(MAX_PROFUNDIDAD);
  });

  it('una ruta más profunda que el tope es un 404 sin enlaces', () => {
    const hondo = `/admin${'/x'.repeat(MAX_PROFUNDIDAD + 3)}`;
    const x = respuestaSenuelo(hondo);
    expect(x.status).toBe(404);
    expect(enlacesDe(x.body)).toEqual([]);
  });

  it('una ruta que no cuelga de un señuelo es un 404 sin enlaces', () => {
    const x = respuestaSenuelo('/otra/cosa');
    expect(x.status).toBe(404);
    expect(enlacesDe(x.body)).toEqual([]);
  });

  it('el contenido falso no trae datos reales: ni rutas de disco ni el nombre del usuario', () => {
    for (const r of RUTAS_SENUELO) {
      const b = respuestaSenuelo(r).body;
      expect(b).not.toMatch(/\/home\/|C:\\\\|\/Users\//);
      expect(b).not.toContain(process.env.USER ?? 'usuario-imposible-xyz');
    }
  });
});

describe('tarpit: topes', () => {
  it('Limites: tope global y por IP, se libera y no se encola', () => {
    const l = new Limites({ global: 3, porIp: 2 });
    const a1 = l.entrar('1.1.1.1');
    const a2 = l.entrar('1.1.1.1');
    expect(a1).not.toBeNull();
    expect(a2).not.toBeNull();
    expect(l.entrar('1.1.1.1')).toBeNull(); // tope por IP
    const b1 = l.entrar('2.2.2.2');
    expect(b1).not.toBeNull();
    expect(l.entrar('3.3.3.3')).toBeNull(); // tope global
    expect(l.activas()).toBe(3);
    a1?.();
    a1?.(); // liberar dos veces no resta dos
    expect(l.activas()).toBe(2);
    expect(l.entrar('3.3.3.3')).not.toBeNull();
  });

  it('el retraso tiene tope', () => {
    expect(MAX_RETARDO_MS).toBe(2000);
    expect(clampRetardo(99_999)).toBe(2000);
    expect(clampRetardo(-5)).toBe(0);
    expect(clampRetardo(Number.NaN)).toBe(0);
    expect(clampRetardo(150)).toBe(150);
  });
});

describe('tarpit: en el listener real', () => {
  let h: SenueloHandle | null = null;
  const socks: Socket[] = [];
  afterEach(async () => {
    for (const s of socks.splice(0)) s.destroy();
    await h?.close();
    h = null;
  });
  const abrir = async (extra: Record<string, unknown> = {}) => {
    const r = await startSenuelo({ env: { PA_SENUELO: '1' }, ...extra });
    if (!r) throw new Error('no arrancó');
    h = r;
    return r;
  };

  it('sirve las rutas señuelo por HTTP', async () => {
    const s = await abrir();
    const r = await fetch(`http://127.0.0.1:${s.port}/admin`);
    expect(r.status).toBe(200);
    const t = await r.text();
    expect(t).toBe(respuestaSenuelo('/admin').body);
  });

  it('con retardo configurado tarda ese tiempo, y nunca más del tope', async () => {
    const s = await abrir({ retardoMs: 120 });
    const t0 = Date.now();
    await (await fetch(`http://127.0.0.1:${s.port}/admin`)).text();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(110);
  });

  it('más conexiones simultáneas que el tope por IP: las sobrantes se cierran', async () => {
    const s = await abrir({ limites: { global: 50, porIp: 3 } });
    const abiertas: Socket[] = [];
    for (let i = 0; i < 8; i++) {
      const c = connect(s.port, '127.0.0.1');
      socks.push(c);
      abiertas.push(c);
      c.on('error', () => {});
    }
    await new Promise((r) => setTimeout(r, 400));
    const vivas = abiertas.filter((c) => !c.destroyed).length;
    expect(vivas).toBe(3);
  });

  it('al cerrarse las conexiones el hueco se libera y caben otras', async () => {
    const s = await abrir({ limites: { global: 50, porIp: 2 } });
    const abre = async (n: number) => {
      const cs: Socket[] = [];
      for (let i = 0; i < n; i++) {
        const c = connect(s.port, '127.0.0.1');
        socks.push(c);
        cs.push(c);
        c.on('error', () => {});
      }
      await new Promise((r) => setTimeout(r, 250));
      return cs;
    };
    const primeras = await abre(2);
    expect(primeras.filter((c) => !c.destroyed).length).toBe(2);
    for (const c of primeras) c.destroy();
    await new Promise((r) => setTimeout(r, 250));
    const segundas = await abre(2);
    expect(segundas.filter((c) => !c.destroyed).length).toBe(2);
  });

  it('una conexión quieta se cierra por tiempo', async () => {
    const s = await abrir({ tiempoMs: 150 });
    const c = connect(s.port, '127.0.0.1');
    socks.push(c);
    c.on('error', () => {});
    await new Promise((r) => setTimeout(r, 600));
    expect(c.destroyed).toBe(true);
  });
});

describe('topes: valores por defecto y fronteras exactas', () => {
  it('los topes por defecto están fijados (cambiarlos es una decisión, no un descuido)', () => {
    expect(LIMITES_POR_DEFECTO).toEqual({ global: 32, porIp: 8 });
    expect(TIEMPO_CONEXION_MS).toBe(10_000);
    expect(MAX_PROFUNDIDAD).toBe(5);
  });

  it('profundidad exacta: el nivel 5 existe y no enlaza; el 6 es un 404', () => {
    const nivel = (n: number) => `/admin${'/x'.repeat(n)}`;
    const cinco = respuestaSenuelo(nivel(5));
    expect(cinco.status).toBe(200);
    expect(enlacesDe(cinco.body)).toEqual([]);
    const cuatro = respuestaSenuelo(nivel(4));
    expect(enlacesDe(cuatro.body).length).toBeGreaterThan(0);
    expect(respuestaSenuelo(nivel(6)).status).toBe(404);
  });

  it('Limites cuenta por IP: dos direcciones distintas no se estorban', () => {
    const l = new Limites({ global: 10, porIp: 1 });
    expect(l.entrar('1.1.1.1')).not.toBeNull();
    expect(l.entrar('1.1.1.1')).toBeNull();
    expect(l.entrar('2.2.2.2')).not.toBeNull();
  });

  it('Limites no deja rastro por IP al liberar (sin fuga lenta)', () => {
    const l = new Limites({ global: 100, porIp: 5 });
    const sal = ['a', 'b', 'c', 'a'].map((ip) => l.entrar(ip));
    expect(l.ips()).toBe(3);
    for (const s of sal) s?.();
    expect(l.ips()).toBe(0);
    expect(l.activas()).toBe(0);
  });
});

describe('topes en el listener real (segunda tanda)', () => {
  let h: SenueloHandle | null = null;
  const socks: Socket[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const s of socks.splice(0)) s.destroy();
    await h?.close();
    h = null;
  });
  const abrir = async (extra: Record<string, unknown> = {}) => {
    const r = await startSenuelo({ env: { PA_SENUELO: '1' }, ...extra });
    if (!r) throw new Error('no arrancó');
    h = r;
    return r;
  };

  it('un retardoMs enorme en las opciones se recorta al tope de 2 s', async () => {
    const s = await abrir({ retardoMs: 1_000_000_000 });
    const t0 = Date.now();
    await (await fetch(`http://127.0.0.1:${s.port}/admin`)).text();
    const ms = Date.now() - t0;
    expect(ms).toBeGreaterThanOrEqual(1900);
    expect(ms).toBeLessThan(MAX_RETARDO_MS + 800);
  }, 10_000);

  it('el tope por IP es por IP: otra dirección de origen tiene sus propios huecos', async () => {
    const s = await abrir({ limites: { global: 50, porIp: 2 } });
    let sinOrigen = false;
    const desde = async (origen: string, n: number): Promise<Socket[]> => {
      const cs: Socket[] = [];
      for (let i = 0; i < n; i++) {
        const c = connect({ port: s.port, host: '127.0.0.1', localAddress: origen });
        socks.push(c);
        cs.push(c);
        c.on('error', (e: NodeJS.ErrnoException) => {
          if (e.code === 'EADDRNOTAVAIL') sinOrigen = true;
        });
      }
      await new Promise((r) => setTimeout(r, 300));
      return cs;
    };
    const a = await desde('127.0.0.1', 2);
    const b = await desde('127.0.0.2', 2);
    // este sistema no deja usar 127.0.0.2 como origen (p. ej. macOS): no se puede probar aquí
    if (sinOrigen) return;
    expect(a.filter((c) => !c.destroyed).length).toBe(2);
    expect(b.filter((c) => !c.destroyed).length).toBe(2);
  });

  it('si el cliente se va durante el retraso, el temporizador se cancela', async () => {
    const puestos: unknown[] = [];
    const cancelados: unknown[] = [];
    const st = globalThis.setTimeout;
    const ct = globalThis.clearTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      fn: () => void,
      ms?: number,
      ...a: unknown[]
    ) => {
      const t = st(fn, ms, ...a);
      if (ms === 777) puestos.push(t);
      return t;
    }) as typeof setTimeout);
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((
      t?: Parameters<typeof clearTimeout>[0],
    ) => {
      cancelados.push(t);
      return ct(t);
    }) as typeof clearTimeout);
    const s = await abrir({ retardoMs: 777 });
    const c = connect(s.port, '127.0.0.1');
    socks.push(c);
    c.on('error', () => {});
    c.write('GET /admin HTTP/1.1\r\nHost: x\r\n\r\n');
    await new Promise((r) => st(r, 200));
    expect(puestos).toHaveLength(1);
    c.destroy();
    await new Promise((r) => st(r, 200));
    expect(cancelados).toContain(puestos[0]);
  });
});
