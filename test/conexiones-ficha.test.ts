import { describe, expect, it } from 'vitest';
import {
  ConexionDenegada,
  claveToken,
  LECTURAS_POR_HORA,
  RegistroConexiones,
  type TokenStore,
  USO_MAX,
  vaultTokenStore,
} from '../src/conexiones/ficha.js';

const TOKEN = 'ghp_SECRETO_de_prueba_123456';

function setup(start = 1_000_000) {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => mapa.get(k),
    set: async (k, v) => {
      mapa.set(k, v);
    },
    delete: async (k) => mapa.delete(k),
  };
  let t = start;
  let n = 0;
  const reg = new RegistroConexiones({ tokens, now: () => t, newId: () => `c${++n}` });
  return {
    reg,
    mapa,
    avanzar: (ms: number) => {
      t += ms;
    },
  };
}

async function conectada(o: { recursos?: string[] } = {}) {
  const s = setup();
  const f = s.reg.crear('github', 'nico@example.test');
  await s.reg.confirmar(f.id, { alcances: ['leer'], recursos: o.recursos, token: TOKEN });
  return { ...s, id: f.id };
}
const uso = { accion: 'leer', motivo: 'test' } as const;
const denegado = (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(ConexionDenegada);

describe('ficha y estados', () => {
  it('una ficha nueva queda pendiente, sin alcance ni token', () => {
    const { reg, mapa } = setup();
    const f = reg.crear('gmail', '  yo@example.test ');
    expect(f).toMatchObject({
      estado: 'pendiente',
      alcances: [],
      recursos: [],
      conectadaEn: null,
      ultimoUso: null,
      cuenta: 'yo@example.test',
    });
    expect(mapa.size).toBe(0);
  });
  it('conector desconocido: denegado', () => {
    const { reg } = setup();
    expect(() => reg.crear('banco' as never, 'x')).toThrow(ConexionDenegada);
  });
  it('confirmar guarda el token bajo la clave de la ficha y conecta con ese alcance exacto', async () => {
    const { reg, mapa, id } = await conectada({ recursos: [' a/b ', 'a/b', ''] });
    expect(mapa.get(`conexion:${id}:token`)).toBe(TOKEN);
    expect(reg.ver(id)).toMatchObject({
      estado: 'conectada',
      alcances: ['leer'],
      recursos: ['a/b'],
      conectadaEn: 1_000_000,
    });
  });
  it('confirmar solo vale desde pendiente', async () => {
    const { reg, id } = await conectada();
    await denegado(reg.confirmar(id, { alcances: ['leer'], token: 'otro' }));
  });
  it('confirmar sin alcance o sin token: denegado y nada guardado', async () => {
    const { reg, mapa } = setup();
    const f = reg.crear('github', 'x');
    await denegado(reg.confirmar(f.id, { alcances: [], token: TOKEN }));
    await denegado(reg.confirmar(f.id, { alcances: ['leer'], token: '' }));
    expect(mapa.size).toBe(0);
    expect(reg.ver(f.id)?.estado).toBe('pendiente');
  });
  it('v1 es solo lectura: pedir escribir (solo o junto a leer) se deniega y no guarda nada', async () => {
    const { reg, mapa } = setup();
    const f = reg.crear('github', 'x');
    await denegado(reg.confirmar(f.id, { alcances: ['escribir'], token: TOKEN }));
    await denegado(reg.confirmar(f.id, { alcances: ['leer', 'escribir'], token: TOKEN }));
    expect(mapa.size).toBe(0);
    expect(reg.ver(f.id)?.estado).toBe('pendiente');
  });
  it('crear devuelve una copia: mutarla no altera la ficha interna', () => {
    const { reg } = setup();
    const f = reg.crear('github', 'x');
    f.estado = 'conectada';
    f.cuenta = 'otro';
    f.alcances.push('escribir');
    f.recursos.push('a/b');
    expect(reg.ver(f.id)).toMatchObject({
      estado: 'pendiente',
      cuenta: 'x',
      alcances: [],
      recursos: [],
    });
  });
  it('ver y listar devuelven copias: mutarlas no cambia la ficha', async () => {
    const { reg, id } = await conectada({ recursos: ['a/b'] });
    const v = reg.ver(id);
    v?.alcances.push('escribir');
    v?.recursos.push('x/y');
    const l = reg.listar();
    l[0]?.alcances.push('escribir');
    expect(reg.ver(id)).toMatchObject({ alcances: ['leer'], recursos: ['a/b'] });
    expect(reg.ver('nada')).toBeUndefined();
  });
  it('ids no válidos no forman clave del vault', () => {
    for (const id of ['', 'a/b', 'A', 'x:y', '../x', 'a'.repeat(41), 'a b']) {
      expect(() => claveToken(id), id).toThrow(ConexionDenegada);
    }
    expect(claveToken('abc-1')).toBe('conexion:abc-1:token');
  });
  it('un id inválido o repetido del generador se rechaza al crear', () => {
    const tokens = { get: async () => undefined, set: async () => {}, delete: async () => true };
    const malo = new RegistroConexiones({ tokens, newId: () => '../x' });
    expect(() => malo.crear('github', 'x')).toThrow(ConexionDenegada);
    const igual = new RegistroConexiones({ tokens, newId: () => 'dup' });
    igual.crear('github', 'x');
    expect(() => igual.crear('gmail', 'y')).toThrow(/repetido/);
  });
});

describe('valores por defecto', () => {
  it('sin reloj ni generador propios: id válido y fecha real', async () => {
    const mapa = new Map<string, string>();
    const reg = new RegistroConexiones({
      tokens: {
        get: async (k) => mapa.get(k),
        set: async (k, v) => {
          mapa.set(k, v);
        },
        delete: async (k) => mapa.delete(k),
      },
    });
    const a = reg.crear('calendario', 'x');
    const b = reg.crear('calendario', 'y');
    expect(a.id).toMatch(/^[a-z0-9-]{1,40}$/);
    expect(a.id).not.toBe(b.id);
    const antes = Date.now();
    const f = await reg.confirmar(a.id, { alcances: ['leer'], token: 't' });
    expect(f.conectadaEn).toBeGreaterThanOrEqual(antes);
    expect(f.conectadaEn).toBeLessThanOrEqual(Date.now());
  });
});

describe('puerta de alcance (conToken)', () => {
  it('conectada y dentro de alcance: entrega el token a la función y anota el uso', async () => {
    const { reg, id } = await conectada({ recursos: ['a/b'] });
    const r = await reg.conToken(
      id,
      { accion: 'leer', recurso: 'a/b', motivo: 'listar PR' },
      async (t) => t.length,
    );
    expect(r).toBe(TOKEN.length);
    expect(reg.usos()).toEqual([
      { at: 1_000_000, ficha: id, accion: 'leer', recurso: 'a/b', motivo: 'listar PR', ok: true },
    ]);
    expect(reg.ver(id)?.ultimoUso).toBe(1_000_000);
  });
  it('fuera de alcance (escribir): denegado, la función no corre y el intento queda anotado', async () => {
    const { reg, id } = await conectada();
    let corrio = false;
    await denegado(
      reg.conToken(id, { accion: 'escribir', motivo: 'abrir PR' }, async () => {
        corrio = true;
      }),
    );
    expect(corrio).toBe(false);
    expect(reg.usos()).toMatchObject([{ accion: 'escribir', ok: false }]);
    expect(reg.ver(id)?.ultimoUso).toBeNull();
  });
  it('recurso no elegido o sin recurso cuando hay lista: denegado', async () => {
    const { reg, id } = await conectada({ recursos: ['a/b'] });
    await denegado(reg.conToken(id, { ...uso, recurso: 'a/otro' }, async () => 1));
    await denegado(reg.conToken(id, uso, async () => 1));
  });
  it('sin lista de recursos, cualquier recurso vale', async () => {
    const { reg, id } = await conectada();
    expect(await reg.conToken(id, { ...uso, recurso: 'x/y' }, async () => 7)).toBe(7);
  });
  it('ficha pendiente: no saca token', async () => {
    const { reg } = setup();
    const f = reg.crear('github', 'x');
    await denegado(reg.conToken(f.id, uso, async () => 1));
  });
  it('ficha caducada: no saca token aunque el vault aún lo tenga', async () => {
    const { reg, id, mapa } = await conectada();
    reg.marcarCaducada(id);
    expect(reg.ver(id)?.estado).toBe('caducada');
    expect(mapa.size).toBe(1);
    await denegado(reg.conToken(id, uso, async () => 1));
  });
  it('marcarCaducada solo afecta a una ficha conectada', () => {
    const { reg } = setup();
    const f = reg.crear('github', 'x');
    reg.marcarCaducada(f.id);
    expect(reg.ver(f.id)?.estado).toBe('pendiente');
  });
  it('conexión inexistente: denegado', async () => {
    const { reg } = setup();
    await denegado(reg.conToken('nada', uso, async () => 1));
  });
  it('el token desapareció del vault: caducada y denegado, sin llamar a la función', async () => {
    const { reg, id, mapa } = await conectada();
    mapa.clear();
    let corrio = false;
    await denegado(
      reg.conToken(id, uso, async () => {
        corrio = true;
      }),
    );
    expect(corrio).toBe(false);
    expect(reg.ver(id)?.estado).toBe('caducada');
  });
  it('un token vacío en el vault cuenta como ausente: caducada y denegado', async () => {
    const { reg, id, mapa } = await conectada();
    mapa.set(`conexion:${id}:token`, '');
    let corrio = false;
    await denegado(
      reg.conToken(id, uso, async () => {
        corrio = true;
      }),
    );
    expect(corrio).toBe(false);
    expect(reg.ver(id)?.estado).toBe('caducada');
  });
  it(`tope de ${LECTURAS_POR_HORA} lecturas por hora y conector; pasada la hora se reanuda`, async () => {
    const { reg, id, avanzar } = await conectada();
    for (let i = 0; i < LECTURAS_POR_HORA; i++) await reg.conToken(id, uso, async () => i);
    await denegado(reg.conToken(id, uso, async () => 1));
    avanzar(3_599_000);
    await denegado(reg.conToken(id, uso, async () => 1));
    avanzar(2_000);
    expect(await reg.conToken(id, uso, async () => 9)).toBe(9);
  });
  it('literal: 60 lecturas pasan y la 61 se deniega (sin usar la constante)', async () => {
    const { reg, id } = await conectada();
    let corridas = 0;
    for (let i = 0; i < 60; i++) {
      await reg.conToken(id, uso, async () => {
        corridas++;
      });
    }
    expect(corridas).toBe(60);
    await denegado(
      reg.conToken(id, uso, async () => {
        corridas++;
      }),
    );
    expect(corridas).toBe(60);
    expect(LECTURAS_POR_HORA).toBe(60);
  });
  it('borde de ventana: a 3_599_999 ms la lectura aún cuenta; a 3_600_000 ya no', async () => {
    const { reg, id, avanzar } = await conectada();
    for (let i = 0; i < 60; i++) await reg.conToken(id, uso, async () => i);
    avanzar(3_599_999);
    await denegado(reg.conToken(id, uso, async () => 1));
    avanzar(1);
    expect(await reg.conToken(id, uso, async () => 2)).toBe(2);
  });
  it('un uso denegado por token ausente no gasta cupo del conector', async () => {
    const { reg, id, mapa } = await conectada();
    const otra = reg.crear('github', 'otra');
    await reg.confirmar(otra.id, { alcances: ['leer'], token: 'tok-otra' });
    mapa.delete(`conexion:${otra.id}:token`);
    for (let i = 0; i < 5; i++) await denegado(reg.conToken(otra.id, uso, async () => 1));
    let ok = 0;
    for (let i = 0; i < 60; i++) {
      await reg.conToken(id, uso, async () => {
        ok++;
      });
    }
    expect(ok).toBe(60);
  });
  it('concurrencia: con 59 usadas, dos llamadas a la vez dejan pasar UNA y deniegan la otra', async () => {
    const { reg, id } = await conectada();
    for (let i = 0; i < 59; i++) await reg.conToken(id, uso, async () => i);
    let corridas = 0;
    const llamar = () =>
      reg.conToken(id, uso, async () => {
        corridas++;
      });
    const r = await Promise.allSettled([llamar(), llamar()]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(corridas).toBe(1);
    await denegado(llamar());
  });
  it('concurrencia: la reserva de una llamada sin token se devuelve al fallar', async () => {
    const { reg, id, mapa } = await conectada();
    const otra = reg.crear('github', 'otra');
    await reg.confirmar(otra.id, { alcances: ['leer'], token: 'tok-otra' });
    for (let i = 0; i < 59; i++) await reg.conToken(id, uso, async () => i);
    mapa.delete(`conexion:${otra.id}:token`);
    const [sinToken, queQuedaSinPlaza] = await Promise.allSettled([
      reg.conToken(otra.id, uso, async () => 'a'),
      reg.conToken(id, uso, async () => 'b'),
    ]);
    // La primera reservó la plaza 60 antes de esperar al vault: la segunda ve el tope lleno.
    expect(sinToken.status).toBe('rejected');
    expect(queQuedaSinPlaza.status).toBe('rejected');
    // Al fallar por falta de token, la plaza vuelve: la siguiente llamada sí sale.
    expect(await reg.conToken(id, uso, async () => 'c')).toBe('c');
    expect(reg.usos().filter((u) => u.ok)).toHaveLength(60);
  });
  it('devolver una plaza no toca las de otras llamadas en vuelo', async () => {
    const { reg, id, mapa } = await conectada();
    const otra = reg.crear('github', 'otra');
    await reg.confirmar(otra.id, { alcances: ['leer'], token: 'tok-otra' });
    for (let i = 0; i < 58; i++) await reg.conToken(id, uso, async () => i);
    mapa.delete(`conexion:${otra.id}:token`);
    let soltar: () => void = () => {};
    const puerta = new Promise<void>((r) => {
      soltar = r;
    });
    const enVuelo = reg.conToken(id, uso, async () => {
      await puerta;
      return 'lenta';
    });
    const sinToken = reg.conToken(otra.id, uso, async () => 'x').catch((e: unknown) => e);
    expect(await sinToken).toBeInstanceOf(ConexionDenegada);
    // 58 usadas + la lenta en vuelo = 59: cabe UNA más y la siguiente ya no.
    expect(await reg.conToken(id, uso, async () => 'c')).toBe('c');
    await denegado(reg.conToken(id, uso, async () => 'd'));
    soltar();
    expect(await enVuelo).toBe('lenta');
  });
  it('el tope es por conector: otro conector sigue libre', async () => {
    const { reg, id } = await conectada();
    const g = reg.crear('gmail', 'x');
    await reg.confirmar(g.id, { alcances: ['leer'], token: 'otro-token' });
    for (let i = 0; i < LECTURAS_POR_HORA; i++) await reg.conToken(id, uso, async () => i);
    await denegado(reg.conToken(id, uso, async () => 1));
    expect(await reg.conToken(g.id, uso, async () => 5)).toBe(5);
  });
  it('un uso denegado no gasta cupo', async () => {
    const { reg, id } = await conectada();
    for (let i = 0; i < LECTURAS_POR_HORA + 5; i++) {
      await denegado(reg.conToken(id, { accion: 'escribir', motivo: 'x' }, async () => 1));
    }
    expect(await reg.conToken(id, uso, async () => 3)).toBe(3);
  });
  it(`el registro de uso se corta en ${USO_MAX} entradas, las más recientes`, async () => {
    const { reg, id } = await conectada();
    for (let i = 0; i < USO_MAX + 10; i++) {
      await denegado(reg.conToken(id, { accion: 'escribir', motivo: `m${i}` }, async () => 1));
    }
    const u = reg.usos();
    expect(u).toHaveLength(USO_MAX);
    expect(u[0]?.motivo).toBe('m10');
    expect(u.at(-1)?.motivo).toBe(`m${USO_MAX + 9}`);
  });
});

describe('el token no se filtra', () => {
  it('ficha, listado, registro de uso y errores de denegación no contienen el token', async () => {
    const { reg, id } = await conectada({ recursos: ['a/b'] });
    await reg.conToken(id, { ...uso, recurso: 'a/b' }, async () => 1);
    const errores: string[] = [];
    for (const o of [
      { accion: 'escribir', motivo: 'x', recurso: 'a/b' },
      { accion: 'leer', motivo: 'x', recurso: 'z/z' },
    ] as const) {
      await reg
        .conToken(id, o, async () => 1)
        .catch((e: Error) => errores.push(e.message, e.stack ?? ''));
    }
    const todo = JSON.stringify([reg.ver(id), reg.listar(), reg.usos(), errores]);
    expect(errores.length).toBeGreaterThan(0);
    expect(todo).not.toContain(TOKEN);
    expect(todo).not.toContain('SECRETO');
  });
  it('si la función falla con el token en el mensaje, sale enmascarado (varias veces)', async () => {
    const { reg, id } = await conectada();
    const e = await reg
      .conToken(id, uso, async (t) => {
        throw new Error(`fallo con ${t} y otra vez ${t}`);
      })
      .catch((x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).toBe('fallo con [oculto] y otra vez [oculto]');
    expect(`${(e as Error).stack}`).not.toContain(TOKEN);
  });
  it('un fallo que no es Error también se enmascara', async () => {
    const { reg, id } = await conectada();
    const e = await reg
      .conToken(id, uso, async (t) => {
        throw `texto ${t}`;
      })
      .catch((x: Error) => x);
    expect((e as Error).message).toBe('texto [oculto]');
  });
});

describe('vaultTokenStore', () => {
  it('delega en las funciones del vault tal cual', async () => {
    const llamadas: string[] = [];
    const s = vaultTokenStore({
      vaultGet: async (k) => {
        llamadas.push(`get ${k}`);
        return 'v';
      },
      vaultSet: async (k, v) => {
        llamadas.push(`set ${k} ${v}`);
      },
      vaultDelete: async (k) => {
        llamadas.push(`del ${k}`);
        return true;
      },
    });
    expect(await s.get('k')).toBe('v');
    await s.set('k', 'x');
    expect(await s.delete('k')).toBe(true);
    expect(llamadas).toEqual(['get k', 'set k x', 'del k']);
  });
});
