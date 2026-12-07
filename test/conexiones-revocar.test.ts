import { describe, expect, it } from 'vitest';
import {
  type Conector,
  ConexionDenegada,
  ProveedorNoAutoriza,
  RegistroConexiones,
  type TokenStore,
} from '../src/conexiones/ficha.js';

const TOKEN = 'ghp_SECRETO_revocar_987';
const uso = { accion: 'leer', motivo: 'test' } as const;

function setup(
  o: {
    revocarEnProveedor?: (c: Conector, t: string) => Promise<void>;
    fallaDelete?: boolean;
    fallaGet?: boolean;
    sinProveedor?: boolean;
  } = {},
) {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => {
      if (o.fallaGet) throw new Error('vault ilegible');
      return mapa.get(k);
    },
    set: async (k, v) => {
      mapa.set(k, v);
    },
    delete: async (k) => {
      if (o.fallaDelete) throw new Error('vault ilegible');
      return mapa.delete(k);
    },
  };
  let t = 5_000;
  let n = 0;
  const llamadas: { c: Conector; token: string }[] = [];
  const reg = new RegistroConexiones({
    tokens,
    now: () => t++,
    newId: () => `c${++n}`,
    revocarEnProveedor: o.sinProveedor
      ? undefined
      : (o.revocarEnProveedor ??
        (async (c, token) => {
          llamadas.push({ c, token });
        })),
  });
  return { reg, mapa, llamadas };
}

async function conectada(
  s: ReturnType<typeof setup>,
  conector: Conector = 'github',
  token = TOKEN,
) {
  const f = s.reg.crear(conector, 'nico@example.test');
  await s.reg.confirmar(f.id, { alcances: ['leer'], recursos: ['a/b'], token });
  return f.id;
}
const denegado = (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(ConexionDenegada);

describe('revocar', () => {
  it('borra el token, llama al proveedor con él, deja la ficha revocada y sin alcance', async () => {
    const s = setup();
    const id = await conectada(s);
    const r = await s.reg.revocar(id);
    expect(r).toEqual({ id, tokenBorrado: true, proveedor: 'revocado' });
    expect(s.mapa.size).toBe(0);
    expect(s.llamadas).toEqual([{ c: 'github', token: TOKEN }]);
    expect(s.reg.ver(id)).toMatchObject({ estado: 'revocada', alcances: [], recursos: [] });
    expect(s.reg.ver(id)?.revocadaEn).not.toBeNull();
  });
  it('tras revocar ninguna llamada sale: la función no corre y el intento queda anotado', async () => {
    const s = setup();
    const id = await conectada(s);
    await s.reg.revocar(id);
    let corrio = false;
    await denegado(
      s.reg.conToken(id, { ...uso, recurso: 'a/b' }, async () => {
        corrio = true;
      }),
    );
    expect(corrio).toBe(false);
    expect(s.reg.usos().at(-1)).toMatchObject({ ok: false });
  });
  it('una ficha revocada no se puede volver a confirmar con otro token', async () => {
    const s = setup();
    const id = await conectada(s);
    await s.reg.revocar(id);
    await denegado(s.reg.confirmar(id, { alcances: ['leer'], token: 'nuevo' }));
    expect(s.mapa.size).toBe(0);
  });
  it('si el proveedor falla: igualmente revocada en local, token borrado y fallo declarado', async () => {
    const s = setup({
      revocarEnProveedor: async () => {
        throw new Error(`fallo ${TOKEN}`);
      },
    });
    const id = await conectada(s);
    const r = await s.reg.revocar(id);
    expect(r).toEqual({ id, tokenBorrado: true, proveedor: 'fallo' });
    expect(s.reg.ver(id)?.estado).toBe('revocada');
    expect(s.mapa.size).toBe(0);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });
  it('si el vault no deja borrar: revocada igualmente (no sale token) y tokenBorrado=false', async () => {
    const s = setup({ fallaDelete: true });
    const id = await conectada(s);
    const r = await s.reg.revocar(id);
    expect(r.tokenBorrado).toBe(false);
    expect(r.proveedor).toBe('revocado');
    expect(s.reg.ver(id)?.estado).toBe('revocada');
    await denegado(s.reg.conToken(id, { ...uso, recurso: 'a/b' }, async () => 1));
  });
  it('si el vault no se puede leer: revocada, sin llamada al proveedor (no hay token) y se declara', async () => {
    const s = setup({ fallaGet: true });
    const id = await conectada(s);
    const r = await s.reg.revocar(id);
    expect(r.proveedor).toBe('sin_token');
    expect(s.llamadas).toEqual([]);
    expect(s.reg.ver(id)?.estado).toBe('revocada');
  });
  it('sin proveedor configurado: no_aplica; ficha pendiente sin token: sin_token', async () => {
    const s = setup({ sinProveedor: true });
    const id = await conectada(s);
    expect((await s.reg.revocar(id)).proveedor).toBe('no_aplica');
    const p = s.reg.crear('gmail', 'x');
    expect((await s.reg.revocar(p.id)).proveedor).toBe('sin_token');
    expect(s.reg.ver(p.id)?.estado).toBe('revocada');
  });
  it('es idempotente: la segunda vez no vuelve a llamar al proveedor', async () => {
    const s = setup();
    const id = await conectada(s);
    await s.reg.revocar(id);
    const antes = s.reg.ver(id)?.revocadaEn;
    expect(await s.reg.revocar(id)).toEqual({ id, tokenBorrado: true, proveedor: 'ya_revocada' });
    expect(s.llamadas).toHaveLength(1);
    expect(s.reg.ver(id)?.revocadaEn).toBe(antes);
  });
  it('revocar una ya revocada reintenta borrar el token y devuelve el estado real', async () => {
    const mapa = new Map<string, string>();
    let falla = true;
    const intentos: number[] = [];
    const tokens: TokenStore = {
      get: async (k) => mapa.get(k),
      set: async (k, v) => {
        mapa.set(k, v);
      },
      delete: async (k) => {
        intentos.push(1);
        if (falla) throw new Error('vault ocupado');
        return mapa.delete(k);
      },
    };
    const reg = new RegistroConexiones({
      tokens,
      newId: () => 'c1',
      revocarEnProveedor: async () => {},
    });
    await reg.confirmar(reg.crear('github', 'x').id, { alcances: ['leer'], token: TOKEN });
    const primera = await reg.revocar('c1');
    expect(primera).toEqual({ id: 'c1', tokenBorrado: false, proveedor: 'revocado' });
    expect(mapa.size).toBe(1);
    // Segunda vez, el vault sigue fallando: se dice la verdad.
    expect(await reg.revocar('c1')).toEqual({
      id: 'c1',
      tokenBorrado: false,
      proveedor: 'ya_revocada',
    });
    // Tercera, el vault ya responde: se borra y se dice.
    falla = false;
    expect(await reg.revocar('c1')).toEqual({
      id: 'c1',
      tokenBorrado: true,
      proveedor: 'ya_revocada',
    });
    expect(mapa.size).toBe(0);
    expect(intentos).toHaveLength(3);
  });
  it('tokenSinBorrar sigue al borrado real: nace false, true si falla, false al reintentar con éxito', async () => {
    const mapa = new Map<string, string>();
    let falla = true;
    const reg = new RegistroConexiones({
      tokens: {
        get: async (k) => mapa.get(k),
        set: async (k, v) => {
          mapa.set(k, v);
        },
        delete: async (k) => {
          if (falla) throw new Error('x');
          return mapa.delete(k);
        },
      },
      newId: () => 'c1',
    });
    const f = reg.crear('github', 'x');
    expect(f.tokenSinBorrar).toBe(false);
    await reg.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
    expect(reg.ver('c1')?.tokenSinBorrar).toBe(false);
    await reg.revocar('c1');
    expect(reg.ver('c1')?.tokenSinBorrar).toBe(true);
    await reg.revocar('c1');
    expect(reg.ver('c1')?.tokenSinBorrar).toBe(true);
    falla = false;
    await reg.revocar('c1');
    expect(reg.ver('c1')?.tokenSinBorrar).toBe(false);
  });
  it('revocada sin problemas: tokenSinBorrar false', async () => {
    const s = setup();
    const id = await conectada(s);
    await s.reg.revocar(id);
    expect(s.reg.ver(id)?.tokenSinBorrar).toBe(false);
  });
  it('conexión inexistente: denegado', async () => {
    await denegado(setup().reg.revocar('nada'));
  });
  it('revocar una caducada también borra token y revoca en el proveedor', async () => {
    const s = setup();
    const id = await conectada(s);
    s.reg.marcarCaducada(id);
    expect((await s.reg.revocar(id)).proveedor).toBe('revocado');
    expect(s.mapa.size).toBe(0);
  });
});

describe('revocarTodo', () => {
  it('revoca todas, cada una con su token, y no repite las ya revocadas', async () => {
    const s = setup();
    const a = await conectada(s, 'github', 'tok-a');
    const b = await conectada(s, 'gmail', 'tok-b');
    await s.reg.revocar(a);
    const r = await s.reg.revocarTodo();
    expect(r.map((x) => [x.id, x.proveedor])).toEqual([
      [a, 'ya_revocada'],
      [b, 'revocado'],
    ]);
    expect(s.llamadas).toEqual([
      { c: 'github', token: 'tok-a' },
      { c: 'gmail', token: 'tok-b' },
    ]);
    expect(s.mapa.size).toBe(0);
    expect(s.reg.listar().every((f) => f.estado === 'revocada')).toBe(true);
  });
  it('un fallo del proveedor en una no frena a las demás', async () => {
    const s = setup({
      revocarEnProveedor: async (c) => {
        if (c === 'github') throw new Error('caído');
      },
    });
    await conectada(s, 'github', 'tok-a');
    await conectada(s, 'gmail', 'tok-b');
    const r = await s.reg.revocarTodo();
    expect(r.map((x) => x.proveedor)).toEqual(['fallo', 'revocado']);
    expect(s.reg.listar().map((f) => f.estado)).toEqual(['revocada', 'revocada']);
  });
  it('si revocar revienta por dentro (reloj roto): se declara fallo, la ficha ya no sirve y sigue con las demás', async () => {
    const mapa = new Map<string, string>();
    const tokens: TokenStore = {
      get: async (k) => mapa.get(k),
      set: async (k, v) => {
        mapa.set(k, v);
      },
      delete: async (k) => mapa.delete(k),
    };
    let roto = false;
    let n = 0;
    const reg = new RegistroConexiones({
      tokens,
      now: () => {
        if (roto) throw new Error('reloj roto');
        return 1;
      },
      newId: () => `c${++n}`,
    });
    for (const c of ['github', 'gmail'] as const) {
      const f = reg.crear(c, 'x');
      await reg.confirmar(f.id, { alcances: ['leer'], token: `t-${c}` });
    }
    roto = true;
    const r = await reg.revocarTodo();
    expect(r.map((x) => x.proveedor)).toEqual(['fallo', 'fallo']);
    expect(reg.listar().map((f) => f.estado)).toEqual(['revocada', 'revocada']);
    // El token no llegó a borrarse: la ficha lo dice para que el panel ofrezca reintentar.
    expect(reg.listar().map((f) => f.tokenSinBorrar)).toEqual([true, true]);
    roto = false;
    await denegado(reg.conToken('c1', uso, async () => 1));
  });
  it('sin fichas: lista vacía', async () => {
    expect(await setup().reg.revocarTodo()).toEqual([]);
  });
});

describe('401 del proveedor', () => {
  it.each([
    ['ProveedorNoAutoriza', () => new ProveedorNoAutoriza()],
    ['objeto con status 401', () => Object.assign(new Error('Bad credentials'), { status: 401 })],
  ])('%s: caducada, token descartado y sin reintento en bucle', async (_n, fallo) => {
    const s = setup();
    const id = await conectada(s);
    let llamadas = 0;
    await expect(
      s.reg.conToken(id, { ...uso, recurso: 'a/b' }, async () => {
        llamadas++;
        throw fallo();
      }),
    ).rejects.toThrow();
    expect(s.reg.ver(id)?.estado).toBe('caducada');
    expect(s.mapa.size).toBe(0);
    for (let i = 0; i < 3; i++) {
      await denegado(
        s.reg.conToken(id, { ...uso, recurso: 'a/b' }, async () => {
          llamadas++;
        }),
      );
    }
    expect(llamadas).toBe(1);
  });
  it('el mensaje del 401 sale sin el token', async () => {
    const s = setup();
    const id = await conectada(s);
    const e = await s.reg
      .conToken(id, { ...uso, recurso: 'a/b' }, async (t) => {
        throw new ProveedorNoAutoriza(`rechazado ${t}`);
      })
      .catch((x: Error) => x);
    expect((e as Error).message).toBe('rechazado [oculto]');
  });
  it('otros fallos (500, red) no caducan la ficha ni borran el token', async () => {
    const s = setup();
    const id = await conectada(s);
    for (const fallo of [
      Object.assign(new Error('x'), { status: 500 }),
      new Error('red'),
      null,
      'texto',
    ]) {
      await expect(
        s.reg.conToken(id, { ...uso, recurso: 'a/b' }, async () => {
          throw fallo;
        }),
      ).rejects.toThrow();
    }
    expect(s.reg.ver(id)?.estado).toBe('conectada');
    expect(s.mapa.size).toBe(1);
  });
  it('un 401 con el vault roto igualmente caduca la ficha', async () => {
    const s = setup({ fallaDelete: true });
    const id = await conectada(s);
    await expect(
      s.reg.conToken(id, { ...uso, recurso: 'a/b' }, async () => {
        throw new ProveedorNoAutoriza();
      }),
    ).rejects.toThrow();
    expect(s.reg.ver(id)?.estado).toBe('caducada');
  });
  it('un 401 que llega con la ficha ya revocada la deja revocada (no pasa a caducada)', async () => {
    const s = setup();
    const id = await conectada(s);
    await expect(
      s.reg.conToken(id, { ...uso, recurso: 'a/b' }, async () => {
        await s.reg.revocar(id);
        throw new ProveedorNoAutoriza();
      }),
    ).rejects.toThrow();
    expect(s.reg.ver(id)?.estado).toBe('revocada');
  });
});
