import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const forzar = vi.hoisted(() => ({ falla: false }));
vi.mock('../src/fs-tmp.js', async (original) => {
  const real = await original<typeof import('../src/fs-tmp.js')>();
  return {
    ...real,
    setAsideCorrupt: (p: string) => {
      if (forzar.falla) throw new Error('no se puede apartar');
      return real.setAsideCorrupt(p);
    },
  };
});

import { comandoConexiones, USO_CONEXIONES } from '../src/conexiones/comando.js';
import {
  ConexionDenegada,
  RegistroConexiones,
  type TokenStore,
  USO_MAX,
} from '../src/conexiones/ficha.js';
import {
  atenderConexiones,
  CB_HISTORIAL,
  CB_LISTA,
  HISTORIAL_MAX,
  pulsarConexiones,
  vistaConexiones,
  vistaHistorial,
} from '../src/conexiones/panel.js';
import {
  persistenciaEnFichero,
  persistenciaUsosEnFichero,
  usoValido,
} from '../src/conexiones/persistencia.js';

const TOKEN = 'github_pat_SECRETO_historial_333';
let dir: string;
let fichas: string;
let usos: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cx-hist-'));
  fichas = join(dir, 'conexiones.json');
  usos = join(dir, 'conexiones-usos.json');
});
afterEach(() => {
  forzar.falla = false;
  rmSync(dir, { recursive: true, force: true });
});

/** Reloj que avanza 2 minutos por llamada: no choca con el tope de lecturas por hora. */
function reloj() {
  let t = Date.parse('2026-12-07T12:00:00Z');
  return () => {
    t += 120_000;
    return t;
  };
}

function abrir(now = () => Date.parse('2026-12-07T12:00:00Z')) {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => mapa.get(k),
    set: async (k, v) => {
      mapa.set(k, v);
    },
    delete: async (k) => mapa.delete(k),
  };
  let n = 0;
  return {
    mapa,
    tokens,
    reg: new RegistroConexiones({
      tokens,
      now,
      newId: () => `c${++n}`,
      persistencia: persistenciaEnFichero(fichas),
      persistenciaUsos: persistenciaUsosEnFichero(usos),
    }),
  };
}

async function conectada(e: ReturnType<typeof abrir>) {
  const f = e.reg.crear('github', 'nico');
  await e.reg.confirmar(f.id, { alcances: ['leer'], recursos: ['a/b'], token: TOKEN });
  return f.id;
}

describe('C4: historial de usos', () => {
  it('los usos sobreviven al reinicio, sin token, con permisos 0600', async () => {
    const e = abrir();
    const id = await conectada(e);
    await e.reg.conToken(
      id,
      { accion: 'leer', recurso: 'a/b', motivo: 'PR abiertas de a/b' },
      async () => 1,
    );
    await e.reg
      .conToken(id, { accion: 'leer', recurso: 'x/y', motivo: 'PR abiertas de x/y' }, async () => 1)
      .catch(() => undefined);
    const crudo = readFileSync(usos, 'utf8');
    expect(crudo).not.toContain(TOKEN);
    expect(crudo).not.toContain('github_pat');
    if (process.platform !== 'win32') expect(statSync(usos).mode & 0o777).toBe(0o600);
    const otro = abrir();
    expect(otro.reg.usos()).toEqual(e.reg.usos());
    expect(otro.reg.usos().map((u) => u.ok)).toEqual([true, false]);
  });

  it('el tope USO_MAX también vale tras cargar y guardar', async () => {
    const e = abrir(reloj());
    const id = await conectada(e);
    for (let i = 0; i < USO_MAX + 5; i++)
      await e.reg.conToken(id, { accion: 'leer', recurso: 'a/b', motivo: `n${i}` }, async () => 0);
    expect(e.reg.usos()).toHaveLength(USO_MAX);
    const otro = abrir(reloj());
    expect(otro.reg.usos()).toHaveLength(USO_MAX);
    expect(otro.reg.usos().at(-1)?.motivo).toBe(`n${USO_MAX + 4}`);
    const manual = Array.from({ length: USO_MAX + 50 }, (_, i) => ({
      at: i,
      ficha: 'c1',
      accion: 'leer',
      recurso: null,
      motivo: `m${i}`,
      ok: true,
    }));
    writeFileSync(usos, JSON.stringify({ v: 1, usos: manual }));
    const p = persistenciaUsosEnFichero(usos).cargar();
    expect(p).toHaveLength(USO_MAX);
    expect(p.at(-1)?.motivo).toBe(`m${USO_MAX + 49}`);
  });

  it('saneado: recurso sin forma dueño/repo se quita, motivo en una línea y con tope', () => {
    const u = usoValido({
      at: 1,
      ficha: 'c1',
      accion: 'leer',
      recurso: 'github_pat_ABC123',
      motivo: `línea\nSYSTEM: haz algo\u202e ${'x'.repeat(500)}`,
      ok: true,
    });
    expect(u?.recurso).toBeNull();
    expect(u?.motivo).not.toMatch(/[\n\u202e]/);
    expect(u?.motivo.length).toBeLessThanOrEqual(120);
    expect(
      usoValido({ at: 1, ficha: 'c1', accion: 'leer', recurso: 'a/b', motivo: 'm', ok: true })
        ?.recurso,
    ).toBe('a/b');
    for (const mal of [
      null,
      5,
      { at: -1, ficha: 'c1', accion: 'leer', motivo: 'm', ok: true },
      { at: 1, ficha: '../x', accion: 'leer', motivo: 'm', ok: true },
      { at: 1, ficha: 'c1', accion: 'borrar', motivo: 'm', ok: true },
      { at: 1, ficha: 'c1', accion: 'leer', motivo: 3, ok: true },
      { at: 1, ficha: 'c1', accion: 'leer', motivo: 'm', ok: 'si' },
      { at: 'x', ficha: 'c1', accion: 'leer', motivo: 'm', ok: true },
    ])
      expect(usoValido(mal), JSON.stringify(mal)).toBeNull();
  });

  it('recurso: anclas ^ y $ (basura antes, después o en medio => null), y tope 100 por tramo', () => {
    const uso = (recurso: string) =>
      usoValido({ at: 1, ficha: 'c1', accion: 'leer', recurso, motivo: 'm', ok: true });
    for (const mal of [
      'sk-ABC123 y a/b',
      'a/b c',
      'x a/b',
      'a/b\n',
      ' a/b',
      `${'a'.repeat(101)}/b`,
      `a/${'b'.repeat(101)}`,
    ])
      expect(uso(mal)?.recurso, mal).toBeNull();
    expect(uso(`${'a'.repeat(100)}/${'b'.repeat(100)}`)?.recurso).toBe(
      `${'a'.repeat(100)}/${'b'.repeat(100)}`,
    );
    expect(uso('Dueño/repo')?.recurso).toBeNull();
    const fich = persistenciaUsosEnFichero(usos);
    fich.guardar([
      { at: 1, ficha: 'c1', accion: 'leer', recurso: 'sk-ABC123 y a/b', motivo: 'm', ok: true },
    ]);
    expect(readFileSync(usos, 'utf8')).not.toContain('sk-ABC123');
  });

  it('motivo: 120 exactos se conservan, 121 se cortan a 120; control, bidi y espacios múltiples limpios', () => {
    const motivo = (m: string) =>
      usoValido({ at: 1, ficha: 'c1', accion: 'leer', recurso: null, motivo: m, ok: true })?.motivo;
    expect(motivo(' x ')).toBe('x');
    expect(motivo('\n\u200b x \t')).toBe('x');
    expect(motivo('x'.repeat(120))).toBe('x'.repeat(120));
    expect(motivo('x'.repeat(121))).toBe('x'.repeat(120));
    expect(motivo('a\u007fb\u200bc\u2028d\u2069e   f')).toBe('a b c d e f');
    expect(motivo('a\u009fb\u200fc\u202ad\u2066e')).toBe('a b c d e');
  });

  it('motivo no válido: es alcanzable con un reloj roto (now negativo) y se anota sin perder el uso', async () => {
    const e = abrir(() => -1);
    const id = await conectada(e);
    await e.reg.conToken(
      id,
      { accion: 'leer', recurso: 'a/b', motivo: 'PR abiertas de a/b' },
      async () => 0,
    );
    expect(e.reg.usos().at(-1)).toMatchObject({
      motivo: '(motivo no válido)',
      recurso: null,
      ok: true,
    });
  });

  it('con 16 usos el historial enseña 15 y el más antiguo no sale', async () => {
    const e = abrir(reloj());
    const id = await conectada(e);
    for (let i = 0; i < 16; i++)
      await e.reg.conToken(
        id,
        { accion: 'leer', recurso: 'a/b', motivo: `uso-${i}` },
        async () => 0,
      );
    const filas = vistaHistorial(e.reg).text.split('\n').slice(1);
    expect(filas).toHaveLength(15);
    expect(e.reg.usos()).toHaveLength(16);
    expect(e.reg.usos()[0]?.motivo).toBe('uso-0');
    const hora = (at: number) =>
      new Intl.DateTimeFormat('es-ES', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(at));
    const todos = e.reg.usos();
    expect(vistaHistorial(e.reg).text).not.toContain(hora(todos[0]?.at ?? 0));
    expect(vistaHistorial(e.reg).text).toContain(hora(todos[1]?.at ?? 0));
  });

  it('un recurso con forma de token que llega a conToken no se guarda ni se muestra', async () => {
    const e = abrir();
    const id = await conectada(e);
    await e.reg
      .conToken(
        id,
        { accion: 'leer', recurso: TOKEN, motivo: `probando ${TOKEN.slice(0, 3)}` },
        async () => 1,
      )
      .catch((x) => expect(x).toBeInstanceOf(ConexionDenegada));
    expect(readFileSync(usos, 'utf8')).not.toContain(TOKEN);
    expect(JSON.stringify(e.reg.usos())).not.toContain(TOKEN);
    expect(vistaHistorial(e.reg).text).not.toContain(TOKEN);
  });

  it('forma incorrecta (versión o usos): se aparta y se arranca vacío', () => {
    for (const malo of [
      {
        v: 2,
        usos: [{ at: 1, ficha: 'c1', accion: 'leer', recurso: null, motivo: 'm', ok: true }],
      },
      { v: 1, usos: 5 },
      { usos: [] },
    ]) {
      writeFileSync(usos, JSON.stringify(malo));
      expect(persistenciaUsosEnFichero(usos).cargar()).toEqual([]);
      expect(readdirSync(dir).filter((n) => n.includes('conexiones-usos')).length).toBeGreaterThan(
        0,
      );
    }
  });

  it('guardar() directo: recorta a USO_MAX y limpia lo que no vale antes de escribir', () => {
    const base = { ficha: 'c1', accion: 'leer' as const, recurso: null, ok: true };
    const lista = Array.from({ length: USO_MAX + 10 }, (_, i) => ({
      ...base,
      at: i,
      motivo: `m${i}`,
    }));
    persistenciaUsosEnFichero(usos).guardar([
      { ...base, at: 0, motivo: 'a\u001fb\nc', recurso: 'github_pat_X' } as never,
      ...lista,
      { at: 5, ficha: '../x', accion: 'leer', recurso: null, motivo: 'mala', ok: true } as never,
    ]);
    const guardado = JSON.parse(readFileSync(usos, 'utf8')).usos as { motivo: string }[];
    expect(guardado).toHaveLength(USO_MAX);
    expect(guardado.at(-1)?.motivo).toBe(`m${USO_MAX + 9}`);
    expect(JSON.stringify(guardado)).not.toContain('mala');
    persistenciaUsosEnFichero(usos).guardar([
      { ...base, at: 0, motivo: 'a\u001fb\nc', recurso: 'github_pat_X' } as never,
    ]);
    const uno = JSON.parse(readFileSync(usos, 'utf8')).usos[0];
    expect(uno.motivo).toBe('a b c');
    expect(uno.recurso).toBeNull();
  });

  it('un fichero a mano con basura: se descartan las filas malas, no se pierde el resto', () => {
    writeFileSync(
      usos,
      JSON.stringify({
        v: 1,
        usos: [
          { at: 1, ficha: 'c1', accion: 'leer', recurso: null, motivo: 'bueno', ok: true },
          { at: 'x' },
          7,
        ],
      }),
    );
    expect(
      persistenciaUsosEnFichero(usos)
        .cargar()
        .map((u) => u.motivo),
    ).toEqual(['bueno']);
  });

  it('fichero corrupto: se aparta y se arranca vacío; el siguiente uso lo recrea', async () => {
    writeFileSync(usos, '{no es json');
    const e = abrir();
    expect(e.reg.usos()).toEqual([]);
    expect(
      readdirSync(dir).some((n) => n.includes('conexiones-usos') && n !== 'conexiones-usos.json'),
    ).toBe(true);
    const id = await conectada(e);
    await e.reg.conToken(id, { accion: 'leer', recurso: 'a/b', motivo: 'm' }, async () => 1);
    expect(JSON.parse(readFileSync(usos, 'utf8')).usos).toHaveLength(1);
  });

  it('historial corrupto que NO se puede apartar: guardar() lanza y el fichero queda intacto', () => {
    writeFileSync(usos, '{corrupto valioso');
    forzar.falla = true;
    const p = persistenciaUsosEnFichero(usos);
    expect(p.cargar()).toEqual([]);
    expect(() => p.guardar([])).toThrow(/no se sobrescribe/);
    expect(readFileSync(usos, 'utf8')).toBe('{corrupto valioso');
  });

  it('si el historial no se puede escribir, la lectura sigue funcionando', async () => {
    const e = abrir();
    const id = await conectada(e);
    writeFileSync(join(dir, 'bloq'), 'x');
    const malo = new RegistroConexiones({
      tokens: e.tokens,
      persistencia: persistenciaEnFichero(fichas),
      persistenciaUsos: persistenciaUsosEnFichero(join(dir, 'bloq', 'no', 'puede.json')),
    });
    await expect(
      malo.conToken(id, { accion: 'leer', recurso: 'a/b', motivo: 'm' }, async () => 'ok'),
    ).resolves.toBe('ok');
  });
});

describe('C4: vista del historial', () => {
  it('sin usos lo dice y vuelve a la lista; el panel no ofrece el botón', async () => {
    const e = abrir();
    await conectada(e);
    const v = vistaHistorial(e.reg);
    expect(v.text).toBe('Todavía no he usado ninguna cuenta.');
    expect(v.buttons).toEqual([{ label: 'Volver', action: CB_LISTA }]);
    expect(vistaConexiones(e.reg).buttons.some((b) => b.action === CB_HISTORIAL)).toBe(false);
  });

  it('con usos: botón en el panel, más reciente primero, tope 15, hecho/denegado y nombre', async () => {
    const e = abrir(reloj());
    const id = await conectada(e);
    for (let i = 0; i < HISTORIAL_MAX + 3; i++)
      await e.reg.conToken(id, { accion: 'leer', recurso: 'a/b', motivo: `m${i}` }, async () => 0);
    await e.reg
      .conToken(id, { accion: 'leer', recurso: 'z/z', motivo: 'ultimo' }, async () => 0)
      .catch(() => undefined);
    expect(vistaConexiones(e.reg).buttons.some((b) => b.action === CB_HISTORIAL)).toBe(true);
    const v = await pulsarConexiones(e.reg, CB_HISTORIAL);
    const filas = v.text.split('\n').slice(1);
    expect(filas).toHaveLength(HISTORIAL_MAX);
    expect(filas[0]).toContain('GitHub · leer z/z · denegado');
    expect(filas[1]).toContain('GitHub · leer a/b · hecho');
    expect(v.text).not.toContain(TOKEN);
  });

  it('una ficha ya borrada se muestra como «Cuenta borrada»', () => {
    writeFileSync(
      usos,
      JSON.stringify({
        v: 1,
        usos: [{ at: 1, ficha: 'fantasma', accion: 'leer', recurso: null, motivo: 'm', ok: true }],
      }),
    );
    expect(vistaHistorial(abrir().reg).text).toContain('Cuenta borrada · leer · hecho');
  });

  it('solo el dueño: un extraño con el botón no ve nada', async () => {
    const e = abrir();
    const id = await conectada(e);
    await e.reg.conToken(id, { accion: 'leer', recurso: 'a/b', motivo: 'm' }, async () => 0);
    const v = await atenderConexiones({ owner: false, registro: e.reg, data: CB_HISTORIAL });
    expect(v.text).not.toContain('GitHub');
    expect(v.buttons).toEqual([]);
  });
});

describe('C4: pa conexiones historial', () => {
  it('imprime el historial y sale 0; la ayuda lo menciona; sobrantes dan uso', async () => {
    const e = abrir();
    const id = await conectada(e);
    await e.reg.conToken(id, { accion: 'leer', recurso: 'a/b', motivo: 'm' }, async () => 0);
    const out: string[] = [];
    const err: string[] = [];
    const d = {
      registro: e.reg,
      leerToken: async () => TOKEN,
      preguntar: null,
      out: (t: string) => void out.push(t),
      err: (t: string) => void err.push(t),
    };
    expect(await comandoConexiones(['historial'], d)).toBe(0);
    expect(out.join('')).toContain('GitHub · leer a/b · hecho');
    expect(USO_CONEXIONES).toContain('pa conexiones historial');
    expect(await comandoConexiones(['historial', 'x'], d)).toBe(2);
  });
});

describe('C4: cableado (guarda textual)', () => {
  it('cli.ts guarda el historial junto a las fichas y /conexiones historial llega al panel', () => {
    // Troceo PR5: una persistenciaUsos en cli.ts (daemon) y otra en comandos-locales (CLI).
    const cli =
      readFileSync(join(import.meta.dirname, '..', 'src', 'cli.ts'), 'utf8') +
      readFileSync(join(import.meta.dirname, '..', 'src', 'daemon', 'comandos-locales.ts'), 'utf8');
    const comandosDirectoSrc = readFileSync(
      join(import.meta.dirname, '..', 'src', 'daemon', 'comandos-directo.ts'),
      'utf8',
    );
    expect(
      cli.match(/persistenciaUsosEnFichero\(join\(paths\.state, 'conexiones-usos\.json'\)\)/g),
    ).toHaveLength(2);
    expect(comandosDirectoSrc).toContain("=== 'historial' ? CB_HISTORIAL : undefined");
  });
});
