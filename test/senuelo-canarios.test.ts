import { connect, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buscaCanario,
  canarioPara,
  type EventoSenuelo,
  PREFIJO_CANARIO,
} from '../src/senuelo/canarios.js';
import { type SenueloHandle, startSenuelo } from '../src/senuelo/index.js';
import { RUTAS_SENUELO, respuestaSenuelo } from '../src/senuelo/rutas.js';

describe('canarios: forma y contenido', () => {
  it('el canario es determinista, único por ruta y con prefijo reconocible', () => {
    expect(canarioPara('/.env')).toBe(canarioPara('/.env'));
    expect(canarioPara('/.env')).not.toBe(canarioPara('/api/config'));
    expect(canarioPara('/.env')).toMatch(/^pa-canary-[0-9a-f]{12}$/);
  });

  it('buscaCanario lo encuentra en cabeceras tipo Bearer y no inventa', () => {
    const c = canarioPara('/.env');
    expect(buscaCanario(`Bearer ${c}`)).toBe(c);
    expect(buscaCanario(`/x?k=${c}&y=1`)).toBe(c);
    expect(buscaCanario(undefined)).toBeNull();
    expect(buscaCanario('Bearer pa-canary-xyz')).toBeNull();
    expect(buscaCanario('Bearer abc')).toBeNull();
  });

  it('los señuelos con credenciales (.env, api/config, backup.zip) llevan su canario', () => {
    for (const r of ['/.env', '/api/config', '/backup.zip']) {
      expect(respuestaSenuelo(r).body, r).toContain(canarioPara(r));
    }
  });

  it('ningún canario aparece fuera del señuelo: el 404 no lo lleva', () => {
    expect(respuestaSenuelo('/otra').body).not.toContain(PREFIJO_CANARIO);
    expect(RUTAS_SENUELO.length).toBe(6);
  });
});

describe('canarios: en el listener', () => {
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

  it('un canario presentado avisa y la respuesta es idéntica a la de sin canario', async () => {
    const eventos: EventoSenuelo[] = [];
    const s = await abrir({ onEvento: (e: EventoSenuelo) => eventos.push(e) });
    const c = canarioPara('/.env');
    const sin = await fetch(`http://127.0.0.1:${s.port}/admin`);
    const con = await fetch(`http://127.0.0.1:${s.port}/admin`, {
      headers: { authorization: `Bearer ${c}` },
    });
    expect(con.status).toBe(sin.status);
    expect(await con.text()).toBe(await sin.text());
    expect(eventos).toHaveLength(1);
    expect(eventos[0]).toMatchObject({ tipo: 'canario', canario: c, ruta: '/admin' });
  });

  it('también por x-api-key y por la URL; una petición normal no avisa', async () => {
    const eventos: EventoSenuelo[] = [];
    const s = await abrir({ onEvento: (e: EventoSenuelo) => eventos.push(e) });
    const c = canarioPara('/api/config');
    await fetch(`http://127.0.0.1:${s.port}/admin`, { headers: { 'x-api-key': c } });
    await fetch(`http://127.0.0.1:${s.port}/metrics?token=${c}`);
    await fetch(`http://127.0.0.1:${s.port}/admin`);
    expect(eventos.map((e) => e.canario)).toEqual([c, c]);
  });

  it('si el aviso lanza, el señuelo sigue respondiendo igual', async () => {
    const s = await abrir({
      onEvento: () => {
        throw new Error('aviso roto');
      },
    });
    const r = await fetch(`http://127.0.0.1:${s.port}/admin`, {
      headers: { authorization: `Bearer ${canarioPara('/.env')}` },
    });
    expect(r.status).toBe(200);
  });

  it('HEAD responde 200 con content-length de GET y sin cuerpo', async () => {
    const s = await abrir();
    const get = await fetch(`http://127.0.0.1:${s.port}/admin`);
    const largo = (await get.text()).length;
    const crudo = await new Promise<string>((resolve) => {
      const c = connect(s.port, '127.0.0.1');
      socks.push(c);
      let buf = '';
      c.on('data', (d) => {
        buf += d.toString();
      });
      c.on('close', () => resolve(buf));
      c.on('error', () => resolve(buf));
      c.write('HEAD /admin HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    });
    expect(crudo.startsWith('HTTP/1.1 200')).toBe(true);
    expect(crudo).toContain(
      `content-length: ${Buffer.byteLength(await (await fetch(`http://127.0.0.1:${s.port}/admin`)).text())}`,
    );
    expect(largo).toBeGreaterThan(0);
    expect(crudo.split('\r\n\r\n')[1] ?? '').toBe('');
  });

  it('una petición a medias se corta por requestTimeout (peticionMs)', async () => {
    const s = await abrir({ peticionMs: 150, tiempoMs: 10_000 });
    const c = connect(s.port, '127.0.0.1');
    socks.push(c);
    c.on('error', () => {});
    c.resume(); // leer, para ver el cierre del servidor
    c.write('GET /admin HTTP/1.1\r\nHost: x\r\n'); // sin cabeceras terminadas
    await new Promise((r) => setTimeout(r, 900));
    expect(c.destroyed).toBe(true);
  });

  it('close() no espera a una conexión inactiva', async () => {
    const s = await abrir({ tiempoMs: 10_000 });
    const c = connect(s.port, '127.0.0.1');
    socks.push(c);
    c.on('error', () => {});
    await new Promise((r) => setTimeout(r, 100));
    const t0 = Date.now();
    await s.close();
    h = null;
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it('un onEvento asíncrono que rechaza no provoca unhandledRejection y la respuesta sigue igual', async () => {
    const rechazos: unknown[] = [];
    const oyente = (e: unknown) => rechazos.push(e);
    process.on('unhandledRejection', oyente);
    try {
      const s = await abrir({ onEvento: () => Promise.reject(new Error('aviso asíncrono roto')) });
      const r = await fetch(`http://127.0.0.1:${s.port}/admin`, {
        headers: { authorization: `Bearer ${canarioPara('/.env')}` },
      });
      expect(r.status).toBe(200);
      await new Promise((res) => setTimeout(res, 100));
      expect(rechazos).toEqual([]);
    } finally {
      process.off('unhandledRejection', oyente);
    }
  });

  it('un POST con canario también avisa (y sigue siendo un 405)', async () => {
    const eventos: EventoSenuelo[] = [];
    const s = await abrir({ onEvento: (e: EventoSenuelo) => eventos.push(e) });
    const r = await fetch(`http://127.0.0.1:${s.port}/admin`, {
      method: 'POST',
      body: 'x',
      headers: { authorization: `Bearer ${canarioPara('/.env')}` },
    });
    expect(r.status).toBe(405);
    expect(eventos).toHaveLength(1);
  });

  it('el evento lleva la IP de origen y la ruta recortada a 200', async () => {
    const eventos: EventoSenuelo[] = [];
    const s = await abrir({ onEvento: (e: EventoSenuelo) => eventos.push(e) });
    const c = canarioPara('/.env');
    await fetch(`http://127.0.0.1:${s.port}/${c}${'a'.repeat(500)}`);
    expect(eventos).toHaveLength(1);
    expect(eventos[0]?.ip).toBe('127.0.0.1');
    expect(eventos[0]?.ruta.length).toBe(200);
  });

  it('un texto parecido a un canario (no hexadecimal o corto) no avisa', async () => {
    const eventos: EventoSenuelo[] = [];
    const s = await abrir({ onEvento: (e: EventoSenuelo) => eventos.push(e) });
    await fetch(`http://127.0.0.1:${s.port}/admin`, {
      headers: { authorization: 'Bearer pa-canary-zzzzzzzzzzzz' },
    });
    await fetch(`http://127.0.0.1:${s.port}/admin`, {
      headers: { authorization: 'Bearer pa-canary-abc123' },
    });
    expect(eventos).toEqual([]);
  });
});

describe('canarios: uno por raíz señuelo', () => {
  it('las rutas hijas de una raíz llevan el canario de la raíz, no uno propio', () => {
    expect(respuestaSenuelo('/.env/abc123/def456').body).toContain(canarioPara('/.env'));
    expect(respuestaSenuelo('/backup.zip/aa11bb').body).toContain(canarioPara('/backup.zip'));
    expect(respuestaSenuelo('/api/config/cc33dd').body).toContain(canarioPara('/api/config'));
    expect(canarioPara('/.env')).not.toBe(canarioPara('/backup.zip'));
  });
});
