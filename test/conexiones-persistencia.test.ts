import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ProveedorNoAutoriza,
  RegistroConexiones,
  type TokenStore,
} from '../src/conexiones/ficha.js';
import { fichaValida, persistenciaEnFichero } from '../src/conexiones/persistencia.js';
import { log } from '../src/log.js';

const forzar = vi.hoisted(() => ({ falla: false }));
vi.mock('../src/fs-tmp.js', async (original) => {
  const real = await original<typeof import('../src/fs-tmp.js')>();
  return {
    ...real,
    setAsideCorrupt: (path: string) => {
      if (forzar.falla) throw new Error('no se puede apartar');
      return real.setAsideCorrupt(path);
    },
  };
});

const TOKEN = 'ghp_SECRETO_de_prueba_123456';
let dir = '';
let file = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-cx-'));
  file = join(dir, 'estado', 'conexiones.json');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function vault() {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => mapa.get(k),
    set: async (k, v) => {
      mapa.set(k, v);
    },
    delete: async (k) => mapa.delete(k),
  };
  return { mapa, tokens };
}
function abrir(tokens: TokenStore, extra: { now?: () => number; newId?: () => string } = {}) {
  let n = 0;
  return new RegistroConexiones({
    tokens,
    persistencia: persistenciaEnFichero(file),
    now: extra.now ?? (() => 5000),
    newId: extra.newId ?? (() => `c${++n}`),
  });
}
const leer = () =>
  JSON.parse(readFileSync(file, 'utf8')) as { v: number; fichas: Array<Record<string, unknown>> };
const bueno = {
  id: 'ok1',
  conector: 'github',
  cuenta: 'nico',
  estado: 'conectada',
  alcances: ['leer'],
  recursos: ['a/b'],
  conectadaEn: 10,
  ultimoUso: 20,
  revocadaEn: null,
  tokenSinBorrar: false,
};

describe('conexiones: las fichas sobreviven al reinicio', () => {
  it('conectada: vuelve igual, el token NO está en el fichero y sigue sirviendo del vault', async () => {
    const { tokens } = vault();
    const a = abrir(tokens);
    const f = a.crear('github', 'nico');
    await a.confirmar(f.id, { alcances: ['leer'], recursos: ['a/b', 'c/d'], token: TOKEN });
    const antes = a.ver(f.id);
    const b = abrir(tokens);
    expect(b.listar()).toEqual([antes]);
    expect(b.ver(f.id)).toMatchObject({
      estado: 'conectada',
      alcances: ['leer'],
      recursos: ['a/b', 'c/d'],
      conectadaEn: 5000,
    });
    expect(readFileSync(file, 'utf8')).not.toContain(TOKEN);
    expect(
      await b.conToken(f.id, { accion: 'leer', recurso: 'a/b', motivo: 'x' }, async (t) => t),
    ).toBe(TOKEN);
  });

  it('pendiente queda pendiente; sin persistencia no se escribe nada', async () => {
    const { tokens } = vault();
    abrir(tokens).crear('calendario', 'cal');
    expect(
      abrir(tokens)
        .listar()
        .map((x) => x.estado),
    ).toEqual(['pendiente']);
    const sola = new RegistroConexiones({ tokens });
    sola.crear('gmail', 'g');
    expect(readdirSync(join(dir, 'estado'))).toEqual(['conexiones.json']);
  });

  it('revocada sigue revocada tras reiniciar y ninguna llamada sale', async () => {
    const { tokens } = vault();
    const a = abrir(tokens);
    const f = a.crear('github', 'n');
    await a.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
    await a.revocar(f.id);
    const b = abrir(tokens);
    expect(b.ver(f.id)).toMatchObject({
      estado: 'revocada',
      alcances: [],
      recursos: [],
      revocadaEn: 5000,
      tokenSinBorrar: false,
    });
    await expect(b.conToken(f.id, { accion: 'leer', motivo: 'x' }, async (t) => t)).rejects.toThrow(
      /revocada/,
    );
  });

  it('borrado de token fallido: tokenSinBorrar persiste y se reintenta tras reiniciar', async () => {
    const { tokens, mapa } = vault();
    let falla = true;
    const roto: TokenStore = {
      ...tokens,
      delete: async (k) => {
        if (falla) throw new Error('disco');
        return mapa.delete(k);
      },
    };
    const a = abrir(roto);
    const f = a.crear('github', 'n');
    await a.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
    await a.revocar(f.id);
    expect(leer().fichas[0]?.tokenSinBorrar).toBe(true);
    falla = false;
    const b = abrir(roto);
    expect(b.ver(f.id)?.tokenSinBorrar).toBe(true);
    const r = await b.revocar(f.id);
    expect(r.tokenBorrado).toBe(true);
    expect(mapa.size).toBe(0);
    expect(leer().fichas[0]?.tokenSinBorrar).toBe(false);
  });

  it('caducada (marcarCaducada, 401 y falta de token) persiste', async () => {
    const { tokens, mapa } = vault();
    const a = abrir(tokens);
    const f1 = a.crear('github', '1');
    const f2 = a.crear('github', '2');
    const f3 = a.crear('github', '3');
    for (const f of [f1, f2, f3]) await a.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
    a.marcarCaducada(f1.id);
    await expect(
      a.conToken(f2.id, { accion: 'leer', motivo: 'x' }, async () => {
        throw new ProveedorNoAutoriza();
      }),
    ).rejects.toThrow();
    mapa.delete(`conexion:${f3.id}:token`);
    await expect(
      a.conToken(f3.id, { accion: 'leer', motivo: 'x' }, async (t) => t),
    ).rejects.toThrow(/reconectar/);
    const b = abrir(tokens);
    expect([f1, f2, f3].map((f) => b.ver(f.id)?.estado)).toEqual([
      'caducada',
      'caducada',
      'caducada',
    ]);
  });

  it('marcarCaducada sobre una no conectada no cambia ni guarda', async () => {
    const { tokens } = vault();
    const a = abrir(tokens);
    const f = a.crear('github', '1');
    const antes = readFileSync(file, 'utf8');
    a.marcarCaducada(f.id);
    expect(readFileSync(file, 'utf8')).toBe(antes);
    expect(abrir(tokens).ver(f.id)?.estado).toBe('pendiente');
  });

  it('el último uso persiste', async () => {
    const { tokens } = vault();
    let t = 1000;
    const a = abrir(tokens, { now: () => t });
    const f = a.crear('github', 'n');
    await a.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
    t = 7777;
    await a.conToken(f.id, { accion: 'leer', motivo: 'x' }, async () => 1);
    expect(abrir(tokens).ver(f.id)?.ultimoUso).toBe(7777);
  });

  it('un fallo de disco al guardar no tumba la operación ni cuela el token', async () => {
    const { tokens } = vault();
    const r = new RegistroConexiones({
      tokens,
      persistencia: {
        cargar: () => [],
        guardar: () => {
          throw new Error(`disco lleno ${TOKEN}`);
        },
      },
    });
    const f = r.crear('github', 'n');
    await r.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
    expect(r.ver(f.id)?.estado).toBe('conectada');
  });
});

describe('conexiones: el fichero', () => {
  it('permisos 0600, sin temporales y con la forma v1', async () => {
    const { tokens } = vault();
    abrir(tokens).crear('github', 'n');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, 'estado'))).toEqual(['conexiones.json']);
    expect(leer().v).toBe(1);
  });

  const escribirCrudo = (texto: string) => {
    mkdirSync(join(dir, 'estado'), { recursive: true });
    writeFileSync(file, texto);
  };
  const apartados = () => readdirSync(join(dir, 'estado')).filter((n) => n.includes('.corrupt-'));

  it('inexistente: vacío y no crea nada', () => {
    expect(persistenciaEnFichero(file).cargar()).toEqual([]);
    expect(existsSync(file)).toBe(false);
  });

  it('corrupto o de otra forma: se aparta, arranca vacío y se conserva la copia', async () => {
    const { tokens } = vault();
    for (const malo of [
      '{no es json',
      '[]',
      '{"v":2,"fichas":[]}',
      '{"v":1,"fichas":"x"}',
      'null',
      '',
    ]) {
      rmSync(join(dir, 'estado'), { recursive: true, force: true });
      escribirCrudo(malo);
      const r = abrir(tokens);
      expect(r.listar(), malo).toEqual([]);
      expect(existsSync(file), malo).toBe(false);
      expect(apartados(), malo).toHaveLength(1);
      expect(readFileSync(join(dir, 'estado', apartados()[0] as string), 'utf8')).toBe(malo);
      r.crear('github', 'n');
      expect(leer().fichas).toHaveLength(1);
      expect(apartados(), malo).toHaveLength(1);
    }
  });

  it('descarta entradas inválidas y repetidas, conserva las buenas', () => {
    escribirCrudo(
      JSON.stringify({
        v: 1,
        fichas: [
          bueno,
          { ...bueno, id: 'ok1', cuenta: 'repetida' },
          { ...bueno, id: '../x' },
          { ...bueno, id: 'A' },
          { ...bueno, id: 'x'.repeat(41) },
          { ...bueno, id: 'c2', conector: 'bitwarden' },
          { ...bueno, id: 'c3', estado: 'rara' },
          { ...bueno, id: 'c4', cuenta: 5 },
          { ...bueno, id: 'c5', alcances: 'leer' },
          { ...bueno, id: 'c6', recursos: null },
          'texto',
          null,
          7,
          { ...bueno, id: 'c7' },
        ],
      }),
    );
    expect(
      persistenciaEnFichero(file)
        .cargar()
        .map((f) => [f.id, f.cuenta]),
    ).toEqual([
      ['ok1', 'nico'],
      ['c7', 'nico'],
    ]);
  });

  it('un fichero editado a mano no concede más de lo permitido en v1', () => {
    expect(fichaValida({ ...bueno, alcances: ['leer', 'escribir'] })?.alcances).toEqual(['leer']);
    expect(fichaValida({ ...bueno, alcances: ['escribir'] })?.alcances).toEqual([]);
    expect(fichaValida({ ...bueno, estado: 'pendiente', alcances: ['leer'] })?.alcances).toEqual(
      [],
    );
    expect(
      fichaValida({ ...bueno, estado: 'caducada', alcances: ['leer'], recursos: ['a/b'] }),
    ).toMatchObject({ alcances: [], recursos: [] });
    expect(
      fichaValida({ ...bueno, estado: 'revocada', alcances: ['leer'], recursos: ['a/b'] }),
    ).toMatchObject({ alcances: [], recursos: [] });
    expect(fichaValida({ ...bueno, recursos: ['a/b', 3, '', null] })?.recursos).toEqual(['a/b']);
    expect(fichaValida(bueno)).toEqual(bueno);
  });

  it('fechas inválidas pasan a null; tokenSinBorrar solo si es true', () => {
    const f = fichaValida({
      ...bueno,
      conectadaEn: -1,
      ultimoUso: Number.NaN,
      revocadaEn: '5',
      tokenSinBorrar: 'true',
    });
    expect(f).toMatchObject({
      conectadaEn: null,
      ultimoUso: null,
      revocadaEn: null,
      tokenSinBorrar: false,
    });
    expect(fichaValida({ ...bueno, conectadaEn: 0 })?.conectadaEn).toBe(0);
    expect(fichaValida({ ...bueno, tokenSinBorrar: true })?.tokenSinBorrar).toBe(true);
    expect(fichaValida(null)).toBeNull();
    expect(fichaValida('x')).toBeNull();
  });

  it('un token escrito a mano en el fichero no se conserva al guardar de nuevo', async () => {
    const { tokens } = vault();
    escribirCrudo(JSON.stringify({ v: 1, fichas: [{ ...bueno, token: TOKEN, secreto: TOKEN }] }));
    const r = abrir(tokens);
    r.crear('calendario', 'c');
    expect(readFileSync(file, 'utf8')).not.toContain(TOKEN);
  });

  it('cli.ts guarda las fichas en conexiones.json (guard textual declarado: cli.ts no se arranca en tests)', () => {
    const cli = readFileSync(join(import.meta.dirname, '..', 'src/cli.ts'), 'utf8');
    expect(cli).toContain(
      "persistencia: persistenciaEnFichero(join(paths.state, 'conexiones.json'))",
    );
  });

  it('la forma del fichero es exactamente {v, fichas}', async () => {
    const { tokens } = vault();
    abrir(tokens).crear('github', 'n');
    expect(Object.keys(leer())).toEqual(['v', 'fichas']);
  });

  it('infinito no es una fecha', () => {
    expect(fichaValida({ ...bueno, ultimoUso: Number.POSITIVE_INFINITY })?.ultimoUso).toBeNull();
  });

  it('sin fichero o sin persistencia no hay avisos en el log', async () => {
    const aviso = vi.spyOn(log, 'warn');
    try {
      persistenciaEnFichero(file).cargar();
      const { tokens } = vault();
      const sola = new RegistroConexiones({ tokens });
      const f = sola.crear('github', 'n');
      await sola.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
      expect(aviso).not.toHaveBeenCalled();
    } finally {
      aviso.mockRestore();
    }
  });
});

describe('conexiones: cada cambio de estado se guarda por sí solo', () => {
  async function conectada(tokens: TokenStore) {
    const a = abrir(tokens);
    const f = a.crear('github', 'n');
    await a.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
    return { a, id: f.id };
  }

  it('marcarCaducada', async () => {
    const { tokens } = vault();
    const { a, id } = await conectada(tokens);
    a.marcarCaducada(id);
    expect(leer().fichas[0]?.estado).toBe('caducada');
  });

  it('401 del proveedor', async () => {
    const { tokens } = vault();
    const { a, id } = await conectada(tokens);
    await expect(
      a.conToken(id, { accion: 'leer', motivo: 'x' }, async () => {
        throw new ProveedorNoAutoriza();
      }),
    ).rejects.toThrow();
    expect(leer().fichas[0]?.estado).toBe('caducada');
  });

  it('falta de token', async () => {
    const { tokens, mapa } = vault();
    const { a, id } = await conectada(tokens);
    mapa.clear();
    await expect(a.conToken(id, { accion: 'leer', motivo: 'x' }, async (t) => t)).rejects.toThrow();
    expect(leer().fichas[0]?.estado).toBe('caducada');
  });

  it('revocar se guarda ANTES de tocar el vault: si el proceso cae a medio borrado, sigue revocada', async () => {
    const { tokens } = vault();
    const colgado: TokenStore = { ...tokens, delete: () => new Promise<boolean>(() => {}) };
    const a = abrir(colgado);
    const f = a.crear('github', 'n');
    await a.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
    void a.revocar(f.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(leer().fichas[0]).toMatchObject({
      estado: 'revocada',
      alcances: [],
      tokenSinBorrar: true,
    });
  });

  it('revocar una ya revocada guarda el estado real del borrado', async () => {
    const { tokens } = vault();
    let falla = true;
    const roto: TokenStore = {
      ...tokens,
      delete: async () => {
        if (falla) throw new Error('x');
        return true;
      },
    };
    const { a, id } = await conectada(roto);
    await a.revocar(id);
    falla = false;
    await a.revocar(id);
    expect(leer().fichas[0]?.tokenSinBorrar).toBe(false);
  });
});

describe('conexiones: corrupto que no se puede apartar, avisos y varios procesos', () => {
  const crudo = (texto: string) => {
    mkdirSync(join(dir, 'estado'), { recursive: true });
    writeFileSync(file, texto);
  };

  afterEach(() => {
    forzar.falla = false;
  });

  it('si el corrupto no se puede apartar, NO se pisa: ni la siguiente operación ni las demás lo escriben', async () => {
    const { tokens } = vault();
    crudo('{corrupto pero valioso');
    forzar.falla = true;
    const aviso = vi.spyOn(log, 'warn');
    try {
      const r = abrir(tokens);
      expect(r.listar()).toEqual([]);
      const f = r.crear('github', 'n');
      await r.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
      expect(r.ver(f.id)?.estado).toBe('conectada');
      expect(readFileSync(file, 'utf8')).toBe('{corrupto pero valioso');
      const mensajes = aviso.mock.calls.map((c) => c[0]);
      expect(mensajes).toContain('conexiones: fichero de fichas ilegible y no se pudo apartar');
      expect(mensajes).toContain('conexiones: no se pudieron guardar las fichas');
      expect(JSON.stringify(aviso.mock.calls)).not.toContain(TOKEN);
    } finally {
      aviso.mockRestore();
    }
  });

  it('guardar() directo tras un corrupto sin apartar lanza y no escribe', () => {
    crudo('xx');
    forzar.falla = true;
    const p = persistenciaEnFichero(file);
    p.cargar();
    expect(() => p.guardar([])).toThrow(/no se sobrescribe/);
    expect(readFileSync(file, 'utf8')).toBe('xx');
  });

  it('si se aparta bien, guardar() funciona después', () => {
    crudo('xx');
    const p = persistenciaEnFichero(file);
    p.cargar();
    p.guardar([]);
    expect(leer().fichas).toEqual([]);
  });

  it('las fichas descartadas se avisan en el log con su número', () => {
    crudo(
      JSON.stringify({
        v: 1,
        fichas: [bueno, { ...bueno, id: '../x' }, 5, { ...bueno, id: 'ok1' }],
      }),
    );
    const aviso = vi.spyOn(log, 'warn');
    try {
      expect(persistenciaEnFichero(file).cargar()).toHaveLength(1);
      expect(aviso).toHaveBeenCalledTimes(1);
      expect(aviso).toHaveBeenCalledWith('conexiones: fichas descartadas por no ser válidas', {
        descartadas: 3,
      });
    } finally {
      aviso.mockRestore();
    }
  });

  it('sin descartadas no hay aviso', () => {
    crudo(JSON.stringify({ v: 1, fichas: [bueno] }));
    const aviso = vi.spyOn(log, 'warn');
    try {
      persistenciaEnFichero(file).cargar();
      expect(aviso).not.toHaveBeenCalled();
    } finally {
      aviso.mockRestore();
    }
  });

  it('otro proceso añade una ficha: el daemon la ve (listar y ver) y no la pierde al guardar', async () => {
    const { tokens } = vault();
    const daemon = abrir(tokens);
    const mia = daemon.crear('calendario', 'cal');
    const cli = abrir(tokens, { newId: () => 'desde-cli' });
    const nueva = cli.crear('github', 'GitHub');
    await cli.confirmar(nueva.id, { alcances: ['leer'], recursos: ['a/b'], token: TOKEN });
    expect(daemon.ver('desde-cli')).toMatchObject({ estado: 'conectada', recursos: ['a/b'] });
    expect(
      daemon
        .listar()
        .map((f) => f.id)
        .sort(),
    ).toEqual(['c1', 'desde-cli'].sort());
    // El daemon guarda (cambio suyo) sin borrar la ficha del otro proceso.
    daemon.marcarCaducada(mia.id);
    expect(
      leer()
        .fichas.map((f) => f.id)
        .sort(),
    ).toEqual(['c1', 'desde-cli']);
  });

  it('el daemon guarda ANTES de listar y aun así no pisa la ficha del otro proceso', async () => {
    const { tokens } = vault();
    const daemon = abrir(tokens);
    const cli = abrir(tokens, { newId: () => 'otra' });
    cli.crear('github', 'GitHub');
    daemon.crear('gmail', 'g');
    expect(
      leer()
        .fichas.map((f) => f.id)
        .sort(),
    ).toEqual(['c1', 'otra']);
  });

  it('lo que está en memoria manda sobre el disco', async () => {
    const { tokens } = vault();
    const a = abrir(tokens);
    const f = a.crear('github', 'n');
    await a.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
    await a.revocar(f.id);
    // Alguien deja en disco una versión «conectada» de la misma ficha: no revive la revocada.
    writeFileSync(file, JSON.stringify({ v: 1, fichas: [{ ...bueno, id: f.id }] }));
    expect(a.ver(f.id)?.estado).toBe('revocada');
    expect(a.listar().find((x) => x.id === f.id)?.estado).toBe('revocada');
  });

  it('una ficha que no existe en ningún sitio sigue sin existir', async () => {
    const { tokens } = vault();
    const a = abrir(tokens);
    expect(a.ver('no-existe')).toBeUndefined();
    await expect(a.revocar('no-existe')).rejects.toThrow(/No existe/);
  });

  it('ver() solo, listar() solo y revocar() solo encuentran la ficha de otro proceso', async () => {
    const { tokens } = vault();
    for (const modo of ['ver', 'listar', 'revocar'] as const) {
      rmSync(file, { force: true });
      const daemon = abrir(tokens);
      const cli = abrir(tokens, { newId: () => 'ext' });
      const f = cli.crear('github', 'GitHub');
      await cli.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
      if (modo === 'ver') expect(daemon.ver('ext')?.estado).toBe('conectada');
      if (modo === 'listar') expect(daemon.listar().map((x) => x.id)).toEqual(['ext']);
      if (modo === 'revocar') {
        await daemon.revocar('ext');
        expect(daemon.ver('ext')?.estado).toBe('revocada');
      }
    }
  });
});
