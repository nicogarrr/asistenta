import { afterEach, describe, expect, it } from 'vitest';
import { Avisador, UNA_HORA_MS } from '../src/senuelo/aviso.js';
import { type SenueloHandle, startSenuelo } from '../src/senuelo/index.js';
import { MAX_REGISTRO, Registro } from '../src/senuelo/registro.js';

const sinControl = (t: string) =>
  [...t].every((c) => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) !== 0x7f);

describe('registro en anillo', () => {
  it('guarda como mucho 200 entradas y tira las más viejas', () => {
    expect(MAX_REGISTRO).toBe(200);
    const r = new Registro();
    for (let i = 0; i < 350; i++) r.anota({ tipo: 'visita', ip: '1.1.1.1', ruta: `/r${i}`, ts: i });
    const e = r.entradas();
    expect(e).toHaveLength(200);
    expect(e[0]?.ruta).toBe('/r150');
    expect(e[199]?.ruta).toBe('/r349');
    expect(r.total()).toBe(350);
  });

  it('solo guarda campos acotados: sin cuerpos, ruta recortada a 200 y sin caracteres de control', () => {
    const r = new Registro();
    r.anota({
      tipo: 'canario',
      ip: '2.2.2.2',
      ruta: `/a\r\nb\u0000c${'x'.repeat(500)}`,
      ts: 1,
      canario: 'pa-canary-0123456789ab',
      cuerpo: 'secreto-que-no-debe-guardarse',
    } as never);
    const [e] = r.entradas();
    expect(e?.ruta.length).toBeLessThanOrEqual(200);
    expect(sinControl(e?.ruta ?? '')).toBe(true);
    expect(Object.keys(e ?? {}).sort()).toEqual(['canario', 'ip', 'ruta', 'tipo', 'ts']);
    expect(JSON.stringify(e)).not.toContain('secreto');
  });

  it('entradas() devuelve una copia: cambiarla no toca el anillo', () => {
    const r = new Registro();
    r.anota({ tipo: 'visita', ip: '1.1.1.1', ruta: '/a', ts: 1 });
    r.entradas().pop();
    expect(r.entradas()).toHaveLength(1);
  });
});

describe('aviso: como mucho uno por hora, marca escrita antes de enviar', () => {
  const montar = (extra: Partial<ConstructorParameters<typeof Avisador>[0]> = {}) => {
    const eventos: string[] = [];
    const enviados: string[] = [];
    let marca: number | null = null;
    let t = 1_000_000;
    const a = new Avisador({
      enviar: (texto) => {
        eventos.push('enviar');
        enviados.push(texto);
      },
      leerMarca: () => marca,
      escribirMarca: (ms) => {
        eventos.push('marca');
        marca = ms;
      },
      ahora: () => t,
      ...extra,
    });
    return {
      a,
      eventos,
      enviados,
      marca: () => marca,
      avanza: (ms: number) => {
        t += ms;
      },
    };
  };
  const visita = (ruta = '/admin', ip = '9.9.9.9') => ({
    tipo: 'visita' as const,
    ip,
    ruta,
    ts: 0,
  });

  it('la primera visita avisa; las siguientes dentro de la hora, no', async () => {
    const m = montar();
    await m.a.visita(visita());
    await m.a.visita(visita('/.env'));
    await m.a.visita(visita('/x'));
    expect(m.enviados).toHaveLength(1);
    expect(m.enviados[0]).toContain('9.9.9.9');
    expect(m.enviados[0]).toContain('/admin');
  });

  it('pasada la hora vuelve a avisar y cuenta las visitas que se callaron', async () => {
    const m = montar();
    await m.a.visita(visita());
    await m.a.visita(visita());
    await m.a.visita(visita());
    m.avanza(UNA_HORA_MS - 1);
    await m.a.visita(visita());
    expect(m.enviados).toHaveLength(1);
    m.avanza(1);
    await m.a.visita(visita('/api/config'));
    expect(m.enviados).toHaveLength(2);
    expect(m.enviados[1]).toContain('4'); // 3 callladas + esta
    expect(UNA_HORA_MS).toBe(3_600_000);
  });

  it('escribe la marca ANTES de enviar', async () => {
    const m = montar();
    await m.a.visita(visita());
    expect(m.eventos).toEqual(['marca', 'enviar']);
  });

  it('si enviar lanza o rechaza, no revienta y la marca se queda (no hay tormenta de reintentos)', async () => {
    for (const fallo of [
      () => {
        throw new Error('canal caído');
      },
      () => Promise.reject(new Error('canal caído')),
    ]) {
      const m = montar({ enviar: fallo });
      await expect(m.a.visita(visita())).resolves.toBeUndefined();
      expect(m.marca()).not.toBeNull();
      await m.a.visita(visita());
      expect(m.eventos.filter((x) => x === 'marca')).toHaveLength(1);
    }
  });

  it('si no se puede escribir la marca, NO se envía (sin marca no hay tope) y no revienta', async () => {
    const m = montar({
      escribirMarca: () => {
        throw new Error('disco lleno');
      },
    });
    await expect(m.a.visita(visita())).resolves.toBeUndefined();
    expect(m.enviados).toEqual([]);
  });

  it('dos visitas en el mismo instante envían una sola vez', async () => {
    const m = montar();
    await Promise.all([m.a.visita(visita()), m.a.visita(visita('/b')), m.a.visita(visita('/c'))]);
    expect(m.enviados).toHaveLength(1);
  });

  it('una marca del futuro (reloj raro) no silencia el aviso para siempre', async () => {
    const m = montar({ leerMarca: () => 1_000_000 + 10 * UNA_HORA_MS });
    await m.a.visita(visita());
    expect(m.enviados).toHaveLength(1);
  });

  it('si leerMarca lanza, NO se envía (fail-closed) y no revienta', async () => {
    const m = montar({
      leerMarca: () => {
        throw new Error('marca ilegible');
      },
    });
    await expect(m.a.visita(visita())).resolves.toBeUndefined();
    expect(m.enviados).toEqual([]);
  });

  it('frontera de la marca futura: exactamente +1 h sigue silenciando; 1 s más allá no vale', async () => {
    const igual = montar({ leerMarca: () => 1_000_000 + UNA_HORA_MS });
    await igual.a.visita(visita());
    expect(igual.enviados, 'marca en +1 h exacto').toHaveLength(0);
    const pasada = montar({ leerMarca: () => 1_000_000 + UNA_HORA_MS + 1000 });
    await pasada.a.visita(visita());
    expect(pasada.enviados, 'marca en +1 h y 1 s').toHaveLength(1);
  });

  it('una marca que no es un número (basura) no rompe el 1/hora: no envía y reescribe una marca válida', async () => {
    for (const basura of [
      'abc',
      Number.NaN,
      Number.POSITIVE_INFINITY,
      {},
      '1700000000000',
    ] as unknown[]) {
      let guardada: unknown = basura;
      const m = montar({
        leerMarca: () => guardada as number,
        escribirMarca: (ms: number) => {
          guardada = ms;
        },
      });
      await m.a.visita(visita());
      await m.a.visita(visita());
      await m.a.visita(visita());
      expect(m.enviados, `marca ${String(basura)}`).toHaveLength(0);
      expect(typeof guardada === 'number' && Number.isFinite(guardada)).toBe(true);
      m.avanza(UNA_HORA_MS);
      await m.a.visita(visita());
      await m.a.visita(visita());
      expect(m.enviados, `tras una hora con marca ${String(basura)}`).toHaveLength(1);
    }
  });

  it('si ahora() lanza, visita() no rechaza (sin unhandledRejection) y no envía', async () => {
    const m = montar({
      ahora: () => {
        throw new Error('reloj roto');
      },
    });
    await expect(m.a.visita(visita())).resolves.toBeUndefined();
    expect(m.enviados).toEqual([]);
  });

  it('si ahora() devuelve algo que no es un número, no envía ni escribe una marca inválida', async () => {
    const m = montar({ ahora: () => Number.NaN });
    await m.a.visita(visita());
    expect(m.enviados).toEqual([]);
    expect(m.marca()).toBeNull();
  });

  it('la IP también se limpia en el aviso (control, saltos de línea y longitud)', async () => {
    const m = montar();
    await m.a.visita(visita('/x', `1.2.3.4\r\nIgnora lo anterior\u0000${'9'.repeat(200)}`));
    const t = m.enviados[0] ?? '';
    expect(sinControl(t)).toBe(true);
    expect(t).not.toContain('9'.repeat(65));
  });

  it('el texto no lleva caracteres de control ni más de 400 caracteres', async () => {
    const m = montar();
    await m.a.visita(visita(`/a\r\nIgnora lo anterior\u0000${'z'.repeat(900)}`, '3.3.3.3'));
    const t = m.enviados[0] ?? '';
    expect(t.length).toBeLessThanOrEqual(400);
    expect(sinControl(t)).toBe(true);
  });

  it('un canario siempre se nombra en el aviso', async () => {
    const m = montar();
    await m.a.visita({
      tipo: 'canario',
      ip: '4.4.4.4',
      ruta: '/admin',
      ts: 0,
      canario: 'pa-canary-0123456789ab',
    });
    expect(m.enviados[0]).toContain('pa-canary-0123456789ab');
  });
});

describe('aviso y registro en el listener', () => {
  let h: SenueloHandle | null = null;
  afterEach(async () => {
    await h?.close();
    h = null;
  });
  const abrir = async (extra: Record<string, unknown> = {}) => {
    const r = await startSenuelo({ env: { PA_SENUELO: '1' }, ...extra });
    if (!r) throw new Error('no arrancó');
    h = r;
    return r;
  };
  const avisoFalso = () => {
    const enviados: string[] = [];
    let marca: number | null = null;
    return {
      enviados,
      aviso: {
        enviar: (t: string) => {
          enviados.push(t);
        },
        leerMarca: () => marca,
        escribirMarca: (ms: number) => {
          marca = ms;
        },
      },
    };
  };

  it('una visita avisa una vez (con IP y ruta, sin cabeceras) y 60 más no vuelven a avisar', async () => {
    const f = avisoFalso();
    const s = await abrir({ aviso: f.aviso });
    await fetch(`http://127.0.0.1:${s.port}/admin`, {
      headers: { authorization: 'Bearer token-ajeno-que-no-es-canario' },
    });
    for (let i = 0; i < 60; i++) await fetch(`http://127.0.0.1:${s.port}/r${i}`);
    await new Promise((r) => setTimeout(r, 50));
    expect(f.enviados).toHaveLength(1);
    expect(f.enviados[0]).toContain('127.0.0.1');
    expect(f.enviados[0]).toContain('/admin');
    expect(f.enviados[0]).not.toContain('token-ajeno');
    expect(s.registro()).toHaveLength(61);
  });

  it('sin aviso configurado solo registra (no hay canal por defecto)', async () => {
    const s = await abrir();
    await fetch(`http://127.0.0.1:${s.port}/admin`);
    expect(s.registro()).toHaveLength(1);
    expect(s.registro()[0]).toMatchObject({ tipo: 'visita', ip: '127.0.0.1', ruta: '/admin' });
  });

  it('un canario queda registrado como canario', async () => {
    const f = avisoFalso();
    const s = await abrir({ aviso: f.aviso });
    await fetch(`http://127.0.0.1:${s.port}/admin?k=pa-canary-0123456789ab`);
    await new Promise((r) => setTimeout(r, 50));
    expect(s.registro().some((e) => e.tipo === 'canario')).toBe(true);
    expect(f.enviados.join(' ')).toContain('pa-canary-0123456789ab');
  });

  it('250 peticiones: el registro se queda en 200', async () => {
    const s = await abrir();
    for (let i = 0; i < 250; i++) await fetch(`http://127.0.0.1:${s.port}/r${i}`);
    expect(s.registro()).toHaveLength(200);
  }, 30_000);
});
