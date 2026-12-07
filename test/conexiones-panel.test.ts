import { describe, expect, it } from 'vitest';
import { type Ficha, RegistroConexiones, type TokenStore } from '../src/conexiones/ficha.js';
import {
  atenderConexiones,
  CB_CONECTAR_GITHUB,
  CB_LISTA,
  CB_REVOCAR,
  CB_REVOCAR_TODO,
  CONEXIONES_CALLBACK_PREFIX,
  pulsarConexiones,
  SOLO_DUENO,
  vistaConexiones,
} from '../src/conexiones/panel.js';

const TOKEN = 'ghp_SECRETO_panel_555';

/** Los botones de cuenta, sin el de «Conectar GitHub» (que va siempre al final). */
const sinCn = (bs: Array<{ label: string; action: string }>) =>
  bs.filter((b) => b.action !== CB_CONECTAR_GITHUB);

function setup(
  o: { proveedorFalla?: boolean; sinProveedor?: boolean; fallaDelete?: boolean } = {},
) {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => mapa.get(k),
    set: async (k, v) => {
      mapa.set(k, v);
    },
    delete: async (k) => {
      if (o.fallaDelete) throw new Error('x');
      return mapa.delete(k);
    },
  };
  let n = 0;
  const avisados: string[] = [];
  const reg = new RegistroConexiones({
    tokens,
    newId: () => `c${++n}`,
    revocarEnProveedor: o.sinProveedor
      ? undefined
      : async (c) => {
          if (o.proveedorFalla) throw new Error('caído');
          avisados.push(c);
        },
  });
  return { reg, mapa, avisados };
}
async function conectar(
  reg: RegistroConexiones,
  conector: 'github' | 'gmail' | 'calendario',
  cuenta: string,
  recursos: string[] = [],
) {
  const f = reg.crear(conector, cuenta);
  await reg.confirmar(f.id, { alcances: ['leer'], recursos, token: `${TOKEN}-${f.id}` });
  return f.id;
}

describe('vistaConexiones', () => {
  it('sin cuentas: todo apagado y ningún botón', () => {
    const v = vistaConexiones(setup().reg);
    expect(v.text).toContain('No hay ninguna cuenta conectada');
    expect(v.text).toContain('apagado');
    expect(sinCn(v.buttons)).toEqual([]);
  });
  it('una cuenta conectada: estado, solo lectura, recursos y botón de revocar', async () => {
    const { reg } = setup();
    const id = await conectar(reg, 'github', 'nico@example.test', ['a/b', 'c/d']);
    const v = vistaConexiones(reg);
    expect(v.text).toBe(
      'Cuentas conectadas:\n• GitHub (nico@example.test) · conectada ✓ · solo lectura · solo: a/b, c/d',
    );
    expect(sinCn(v.buttons)).toEqual([
      { label: 'Revocar GitHub (nico@example.test)', action: `${CB_REVOCAR}${id}` },
    ]);
  });
  it('con varias: botón por cuenta y «Revocar todo» al final; con una sola no hay «todo»', async () => {
    const { reg } = setup();
    const a = await conectar(reg, 'github', 'a');
    const b = await conectar(reg, 'gmail', 'b');
    const v = vistaConexiones(reg);
    expect(sinCn(v.buttons).map((x) => x.action)).toEqual([
      `${CB_REVOCAR}${a}`,
      `${CB_REVOCAR}${b}`,
      CB_REVOCAR_TODO,
    ]);
    expect(sinCn(vistaConexiones(setup().reg).buttons)).toEqual([]);
  });
  it('cada estado se dice en claro; las revocadas no tienen botón', async () => {
    const { reg } = setup();
    reg.crear('calendario', '');
    const cad = await conectar(reg, 'gmail', 'g');
    reg.marcarCaducada(cad);
    const rev = await conectar(reg, 'github', 'h');
    await reg.revocar(rev);
    const v = vistaConexiones(reg);
    expect(v.text).toContain('• Calendario · pendiente de tu autorización');
    expect(v.text).toContain('• Gmail (g) · caducada: hay que reconectar');
    expect(v.text).toContain('• GitHub (h) · revocada');
    expect(v.buttons.map((b) => b.action)).not.toContain(`${CB_REVOCAR}${rev}`);
    expect(sinCn(v.buttons).map((b) => b.action)).toEqual([
      `${CB_REVOCAR}c1`,
      `${CB_REVOCAR}${cad}`,
      CB_REVOCAR_TODO,
    ]);
  });
  it('si todas están revocadas no hay botones', async () => {
    const { reg } = setup();
    await reg.revocar(reg.crear('github', 'x').id);
    expect(sinCn(vistaConexiones(reg).buttons)).toEqual([]);
  });
  it('recorta cuentas largas y espacios raros; el aviso va arriba', async () => {
    const { reg } = setup();
    await conectar(reg, 'github', `${'x'.repeat(100)}\n  y`);
    const v = vistaConexiones(reg, 'Hecho.');
    expect(v.text.startsWith('Hecho.\n\nCuentas conectadas:')).toBe(true);
    expect(v.text).toContain(`${'x'.repeat(59)}…`);
    expect(v.text).not.toContain('\n  y');
    expect(v.buttons[0]?.label).toBe(`Revocar GitHub (${'x'.repeat(19)}…)`);
  });
  it('ni la vista ni los datos de los botones contienen el token', async () => {
    const { reg } = setup();
    await conectar(reg, 'github', 'a');
    await conectar(reg, 'gmail', 'b');
    expect(JSON.stringify(vistaConexiones(reg))).not.toContain('SECRETO');
  });
  it('los datos de callback caben en los 64 bytes de Telegram, también con id de 40', async () => {
    const mapa = new Map<string, string>();
    const reg = new RegistroConexiones({
      tokens: {
        get: async (k) => mapa.get(k),
        set: async (k, v) => {
          mapa.set(k, v);
        },
        delete: async (k) => mapa.delete(k),
      },
      newId: () => 'a'.repeat(40),
    });
    await reg.confirmar(reg.crear('github', 'x').id, { alcances: ['leer'], token: 't' });
    for (const b of vistaConexiones(reg).buttons) {
      expect(Buffer.byteLength(b.action)).toBeLessThanOrEqual(64);
      expect(b.action.startsWith(CONEXIONES_CALLBACK_PREFIX)).toBe(true);
    }
  });
});

describe('pulsarConexiones', () => {
  it('revocar una: la revoca, avisa al proveedor, borra el token y lo dice', async () => {
    const { reg, mapa, avisados } = setup();
    const a = await conectar(reg, 'github', 'a');
    const b = await conectar(reg, 'gmail', 'b');
    const v = await pulsarConexiones(reg, `${CB_REVOCAR}${a}`);
    expect(
      v.text.startsWith('GitHub: revocada. Ya no puedo leerla ni usarla.\n\nCuentas conectadas:'),
    ).toBe(true);
    expect(v.text).not.toContain('proveedor');
    expect(reg.ver(a)?.estado).toBe('revocada');
    expect(reg.ver(b)?.estado).toBe('conectada');
    expect(avisados).toEqual(['github']);
    expect(mapa.has(`conexion:${a}:token`)).toBe(false);
    expect(mapa.has(`conexion:${b}:token`)).toBe(true);
    expect(sinCn(v.buttons).map((x) => x.action)).toEqual([`${CB_REVOCAR}${b}`]);
  });
  it('si el proveedor falla lo dice y manda a revocar desde su web', async () => {
    const { reg } = setup({ proveedorFalla: true });
    const a = await conectar(reg, 'github', 'a');
    const v = await pulsarConexiones(reg, `${CB_REVOCAR}${a}`);
    expect(v.text).toContain(
      'No he podido avisar al proveedor: revoca el acceso también desde su web.',
    );
    expect(reg.ver(a)?.estado).toBe('revocada');
  });
  it('sin proveedor configurado, recuerda revocar en su web', async () => {
    const { reg } = setup({ sinProveedor: true });
    const a = await conectar(reg, 'github', 'a');
    expect((await pulsarConexiones(reg, `${CB_REVOCAR}${a}`)).text).toContain(
      'Revoca el acceso también desde la web del proveedor.',
    );
  });
  it('si el vault no deja borrar la clave, lo avisa', async () => {
    const { reg } = setup({ fallaDelete: true });
    const a = await conectar(reg, 'github', 'a');
    const v = await pulsarConexiones(reg, `${CB_REVOCAR}${a}`);
    expect(v.text).toContain('no he podido borrar la clave guardada');
    expect(reg.ver(a)?.estado).toBe('revocada');
  });
  it('pulsar otra vez una ya revocada: lo dice y no vuelve a llamar al proveedor', async () => {
    const { reg, avisados } = setup();
    const a = await conectar(reg, 'github', 'a');
    await pulsarConexiones(reg, `${CB_REVOCAR}${a}`);
    const v = await pulsarConexiones(reg, `${CB_REVOCAR}${a}`);
    expect(v.text.startsWith('GitHub ya estaba revocada.')).toBe(true);
    expect(avisados).toHaveLength(1);
  });
  it('revocar todo: una línea por cuenta, todas revocadas, sin botones', async () => {
    const { reg, mapa, avisados } = setup();
    const a = await conectar(reg, 'github', 'a');
    await conectar(reg, 'gmail', 'b');
    await reg.revocar(a);
    const v = await pulsarConexiones(reg, CB_REVOCAR_TODO);
    expect(v.text).toContain('Gmail: revocada.');
    expect(v.text).not.toContain('GitHub: revocada');
    expect(avisados).toEqual(['github', 'gmail']);
    expect(mapa.size).toBe(0);
    expect(sinCn(v.buttons)).toEqual([]);
  });
  it('revocar todo sin nada activo: lo dice', async () => {
    const { reg } = setup();
    expect(
      (await pulsarConexiones(reg, CB_REVOCAR_TODO)).text.startsWith('No había nada que revocar.'),
    ).toBe(true);
    const a = await conectar(reg, 'github', 'a');
    await reg.revocar(a);
    expect(
      (await pulsarConexiones(reg, CB_REVOCAR_TODO)).text.startsWith('No había nada que revocar.'),
    ).toBe(true);
  });
  it('id inexistente o mal formado: no revoca nada y avisa', async () => {
    const { reg, avisados } = setup();
    const a = await conectar(reg, 'github', 'a');
    for (const id of ['nada', '', '../x', 'A', 'x'.repeat(41), 'a:b']) {
      const v = await pulsarConexiones(reg, `${CB_REVOCAR}${id}`);
      expect(v.text.startsWith('Esa cuenta ya no existe.'), id).toBe(true);
    }
    expect(reg.ver(a)?.estado).toBe('conectada');
    expect(avisados).toEqual([]);
  });
  it('datos desconocidos o de otro prefijo: solo la lista, sin cambiar nada', async () => {
    const { reg, avisados } = setup();
    const a = await conectar(reg, 'github', 'a');
    for (const data of [
      CB_LISTA,
      'cx:',
      'cx:zz',
      'cx:rtx',
      `cx:ok:${a}`,
      `cx:rvx:${a}`,
      'fn:x',
      '',
      `${CB_REVOCAR_TODO} `,
    ]) {
      const v = await pulsarConexiones(reg, data);
      expect(v.text.startsWith('Cuentas conectadas:'), data).toBe(true);
    }
    expect(reg.ver(a)?.estado).toBe('conectada');
    expect(avisados).toEqual([]);
  });
  it('ningún botón puede conceder ni ampliar: tras cualquier pulsación nadie gana alcance', async () => {
    const { reg } = setup();
    const p = reg.crear('github', 'x');
    for (const data of [
      `cx:ok:${p.id}`,
      `cx:conectar:${p.id}`,
      `cx:escribir:${p.id}`,
      `cx:cf:${p.id}`,
    ]) {
      await pulsarConexiones(reg, data);
    }
    expect(reg.ver(p.id)).toMatchObject({ estado: 'pendiente', alcances: [] });
  });
});

describe('revocada antes con el vault roto', () => {
  it('pulsar de nuevo reintenta el borrado y dice el estado real', async () => {
    let falla = true;
    const mapa = new Map<string, string>();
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
    await reg.confirmar(reg.crear('github', 'a').id, { alcances: ['leer'], token: TOKEN });
    await pulsarConexiones(reg, `${CB_REVOCAR}c1`);
    const otra = await pulsarConexiones(reg, `${CB_REVOCAR}c1`);
    expect(otra.text).toContain('GitHub ya estaba revocada.');
    expect(otra.text).toContain('no he podido borrar la clave guardada');
    const todo = await pulsarConexiones(reg, CB_REVOCAR_TODO);
    expect(todo.text).toContain('no he podido borrar la clave guardada');
    falla = false;
    const ok = await pulsarConexiones(reg, CB_REVOCAR_TODO);
    expect(ok.text.startsWith('No había nada que revocar.')).toBe(true);
    expect(mapa.size).toBe(0);
  });
});

describe('con un registro que devuelve casos que la API no produce hoy', () => {
  const ficha = (alcances: Ficha['alcances']): Ficha => ({
    id: 'z1',
    conector: 'github',
    cuenta: 'x',
    estado: 'conectada',
    alcances,
    recursos: [],
    conectadaEn: 1,
    ultimoUso: null,
    revocadaEn: null,
    tokenSinBorrar: false,
  });
  const falso = (f: Ficha[]) =>
    ({ listar: () => f, usos: () => [] }) as unknown as RegistroConexiones;
  it('dice la verdad del alcance: escritura se muestra, y sin permisos también', () => {
    expect(vistaConexiones(falso([ficha(['leer', 'escribir'])])).text).toContain(
      'lectura y escritura',
    );
    expect(vistaConexiones(falso([ficha(['leer'])])).text).toContain('solo lectura');
    expect(vistaConexiones(falso([ficha([])])).text).toContain('sin permisos');
  });
  it('revocar todo con un id que no estaba en la lista: dice «La cuenta»', async () => {
    const reg = {
      listar: () => [],
      revocarTodo: async () => [{ id: 'q9', tokenBorrado: true, proveedor: 'revocado' }],
    } as unknown as RegistroConexiones;
    expect((await pulsarConexiones(reg, CB_REVOCAR_TODO)).text).toContain('La cuenta: revocada.');
  });
});

describe('P3: reintento de borrado, prefijos literales, alcance y recortes', () => {
  function vaultRoto() {
    let falla = true;
    let n = 0;
    const mapa = new Map<string, string>();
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
      newId: () => `c${++n}`,
    });
    return {
      reg,
      mapa,
      arreglar: () => {
        falla = false;
      },
    };
  }
  it('revocada con la clave sin borrar: sigue habiendo botón (aunque sea la única) y se retira al borrarse', async () => {
    const { reg, mapa, arreglar } = vaultRoto();
    await reg.confirmar(reg.crear('github', 'a').id, { alcances: ['leer'], token: TOKEN });
    const tras = await pulsarConexiones(reg, `${CB_REVOCAR}c1`);
    expect(sinCn(tras.buttons)).toEqual([
      { label: 'Reintentar borrar la clave de GitHub (a)', action: `${CB_REVOCAR}c1` },
    ]);
    expect(vistaConexiones(reg).buttons).toEqual(tras.buttons);
    arreglar();
    const ok = await pulsarConexiones(reg, tras.buttons[0]?.action ?? '');
    expect(ok.text).toContain('GitHub ya estaba revocada.');
    expect(ok.text).not.toContain('no he podido borrar');
    expect(sinCn(ok.buttons)).toEqual([]);
    expect(mapa.size).toBe(0);
  });
  it('con una revocada sin borrar y otra conectada: dos botones y «Revocar todo»', async () => {
    const { reg } = vaultRoto();
    await reg.confirmar(reg.crear('github', 'a').id, { alcances: ['leer'], token: TOKEN });
    await reg.revocar('c1');
    const otra = reg.crear('gmail', 'b');
    await reg.confirmar(otra.id, { alcances: ['leer'], token: 'otro' });
    expect(sinCn(vistaConexiones(reg).buttons).map((b) => b.action)).toEqual([
      `${CB_REVOCAR}c1`,
      `${CB_REVOCAR}${otra.id}`,
      CB_REVOCAR_TODO,
    ]);
  });
  it('cx:rv: solo cuenta al principio: con basura delante no revoca nada', async () => {
    const { reg, avisados } = setup();
    const a = await conectar(reg, 'github', 'a');
    for (const data of [`x${CB_REVOCAR}${a}`, ` ${CB_REVOCAR}${a}`, `cx:cx:rv:${a}`]) {
      const v = await pulsarConexiones(reg, data);
      expect(reg.ver(a)?.estado, data).toBe('conectada');
      expect(v.text.startsWith('Cuentas conectadas:'), data).toBe(true);
    }
    const cola = await pulsarConexiones(reg, `${CB_REVOCAR}${a} `);
    expect(cola.text.startsWith('Esa cuenta ya no existe.')).toBe(true);
    expect(reg.ver(a)?.estado).toBe('conectada');
    expect(avisados).toEqual([]);
  });
  it("los datos de callback son literales: 'cx:', 'cx:rv:', 'cx:rt', 'cx:ls'", () => {
    expect(CONEXIONES_CALLBACK_PREFIX).toBe('cx:');
    expect(CB_REVOCAR).toBe('cx:rv:');
    expect(CB_REVOCAR_TODO).toBe('cx:rt');
    expect(CB_LISTA).toBe('cx:ls');
  });
  it('el alcance solo se muestra en fichas conectadas: pendiente, caducada y revocada no lo dicen', () => {
    const f = (estado: Ficha['estado']): Ficha => ({
      id: `z-${estado}`,
      conector: 'gmail',
      cuenta: 'x',
      estado,
      alcances: ['leer', 'escribir'],
      recursos: ['a/b'],
      conectadaEn: 1,
      ultimoUso: null,
      revocadaEn: null,
      tokenSinBorrar: false,
    });
    const falso = (x: Ficha[]) =>
      ({ listar: () => x, usos: () => [] }) as unknown as RegistroConexiones;
    for (const estado of ['pendiente', 'caducada', 'revocada', 'no_conectada'] as const) {
      const t = vistaConexiones(falso([f(estado)])).text;
      expect(t, estado).not.toMatch(/lectura|escritura|permisos|solo: /);
    }
    expect(vistaConexiones(falso([f('conectada')])).text).toContain(
      'lectura y escritura · solo: a/b',
    );
  });
  it('los repos elegidos se cortan en 80 caracteres exactos con «…»', async () => {
    const { reg } = setup();
    const largos = ['a'.repeat(30), 'b'.repeat(30), 'c'.repeat(30)];
    await conectar(reg, 'github', 'x', largos);
    const juntos = largos.join(', ');
    const linea = vistaConexiones(reg).text.split('\n')[1] ?? '';
    const tras = linea.split('solo: ')[1] ?? '';
    expect(juntos.length).toBeGreaterThan(80);
    expect(tras).toBe(`${juntos.slice(0, 79)}…`);
    expect(tras).toHaveLength(80);
    // Justo 80: sin cortar.
    const { reg: r2 } = setup();
    const justo = ['a'.repeat(38), 'b'.repeat(40)];
    await conectar(r2, 'github', 'x', justo);
    expect(vistaConexiones(r2).text).toContain(`solo: ${justo.join(', ')}`);
    expect(justo.join(', ')).toHaveLength(80);
  });
});

describe('atenderConexiones (puerta del dueño)', () => {
  const intocable = new Proxy(
    {},
    {
      get() {
        throw new Error('el registro no debe tocarse');
      },
    },
  ) as unknown as RegistroConexiones;
  it('quien no es el dueño recibe el aviso, sin botones, y el registro ni se toca', async () => {
    for (const data of [undefined, '', CB_REVOCAR_TODO, `${CB_REVOCAR}c1`, 'cx:ls']) {
      expect(await atenderConexiones({ owner: false, registro: intocable, data })).toEqual({
        text: SOLO_DUENO,
        buttons: [],
      });
    }
  });
  it('el dueño sin datos abre el panel; con datos atiende el botón', async () => {
    const { reg } = setup();
    const id = await conectar(reg, 'github', 'a');
    const abre = await atenderConexiones({ owner: true, registro: reg });
    expect(abre.text.startsWith('Cuentas conectadas:')).toBe(true);
    expect((await atenderConexiones({ owner: true, registro: reg, data: '' })).text).toBe(
      abre.text,
    );
    const revoca = await atenderConexiones({
      owner: true,
      registro: reg,
      data: `${CB_REVOCAR}${id}`,
    });
    expect(revoca.text).toContain('GitHub: revocada.');
    expect(reg.ver(id)?.estado).toBe('revocada');
  });
});
