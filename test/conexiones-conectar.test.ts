import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { comandoConexiones, USO_CONEXIONES } from '../src/conexiones/comando.js';
import { CONECTAR_MAX_REPOS, conectarGithub, reposElegidos } from '../src/conexiones/conectar.js';
import { RegistroConexiones, type TokenStore } from '../src/conexiones/ficha.js';
import {
  atenderConexiones,
  CB_APPS,
  CB_CONECTAR_GITHUB,
  GUIA_CONECTAR_GITHUB,
  pulsarConexiones,
  vistaConexiones,
} from '../src/conexiones/panel.js';

const TOKEN = 'github_pat_SECRETO_de_prueba_987654';

function entorno(over: { delete?: boolean; setFalla?: boolean } = {}) {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => mapa.get(k),
    set: async (k, v) => {
      if (over.setFalla) throw new Error(`disco lleno al guardar ${v}`);
      mapa.set(k, v);
    },
    delete: async (k) => mapa.delete(k),
  };
  let n = 0;
  const registro = new RegistroConexiones({ tokens, newId: () => `c${++n}`, now: () => 1000 });
  return { mapa, registro };
}

interface Llamada {
  url: string;
  init: RequestInit;
}
function fetchFalso(respuestas: Record<string, { status: number; json?: unknown } | 'red'>) {
  const llamadas: Llamada[] = [];
  const f = (async (url: string, init: RequestInit) => {
    llamadas.push({ url, init });
    const clave = String(url).replace('https://api.github.com/repos/', '');
    const r = respuestas[clave] ?? { status: 200, json: { permissions: { push: false } } };
    if (r === 'red') throw new Error(`fallo de red con ${TOKEN}`);
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status });
  }) as unknown as typeof fetch;
  return { f, llamadas };
}

function deps(
  e: ReturnType<typeof entorno>,
  o: { si?: boolean; token?: string; fetch?: typeof fetch } = {},
) {
  const dicho: string[] = [];
  const preguntas: string[] = [];
  return {
    dicho,
    preguntas,
    d: {
      registro: e.registro,
      leerToken: async () => o.token ?? TOKEN,
      confirmar: async (t: string) => {
        preguntas.push(t);
        return o.si ?? true;
      },
      decir: (t: string) => void dicho.push(t),
      fetch: o.fetch ?? fetchFalso({}).f,
    },
  };
}

describe('conectar: repos elegidos', () => {
  it('válidos, sin repetir (sin mayúsculas) y recortados', () => {
    expect(reposElegidos([' a/b ', 'A/B', 'c/d'])).toEqual(['a/b', 'c/d']);
  });
  it('vacío, inválido y demasiados', () => {
    expect(() => reposElegidos([])).toThrow(/Di qué repos/);
    for (const mal of ['abc', 'a/b/c', '../x', 'a/..', 'a/', '/b', 'a b/c', ''])
      expect(() => reposElegidos([mal]), mal).toThrow(/El repo número 1 no es válido/);
    const once = Array.from({ length: CONECTAR_MAX_REPOS + 1 }, (_, i) => `o/r${i}`);
    expect(() => reposElegidos(once)).toThrow(/Como mucho 10/);
    expect(reposElegidos(once.slice(0, CONECTAR_MAX_REPOS))).toHaveLength(10);
    // Sin eco: un token pegado como repo no sale en el error (A1, reserva a).
    const secreto = 'github_pat_NOESUNREPO_123456';
    let msg = '';
    try {
      reposElegidos(['a/b', secreto]);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toBe('El repo número 2 no es válido. Usa dueño/repo.');
    expect(msg).not.toContain('github_pat');
  });
});

describe('conectar GitHub', () => {
  it('con sí: prueba cada repo con GET y el token, enseña lo que podrá y no, y conecta solo lectura', async () => {
    const e = entorno();
    const { f, llamadas } = fetchFalso({});
    const { d, dicho, preguntas } = deps(e, { fetch: f });
    const r = await conectarGithub(['a/b', 'c/d'], d);
    expect(r.conectada).toBe(true);
    expect(llamadas.map((l) => l.url)).toEqual([
      'https://api.github.com/repos/a/b',
      'https://api.github.com/repos/c/d',
    ]);
    for (const l of llamadas) {
      expect(l.init.method).toBe('GET');
      expect(l.init.redirect).toBe('error');
      expect((l.init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    }
    expect(preguntas).toEqual([
      'Voy a poder: leer las PR de a/b, c/d. No podré: escribir, borrar ni mergear. ¿Confirmas?',
    ]);
    expect(dicho).toEqual([
      'Acceso comprobado a a/b.',
      'Acceso comprobado a c/d.',
      'GitHub conectada (solo lectura): a/b, c/d.',
    ]);
    expect(e.registro.listar()).toHaveLength(1);
    expect(e.registro.listar()[0]).toMatchObject({
      conector: 'github',
      estado: 'conectada',
      alcances: ['leer'],
      recursos: ['a/b', 'c/d'],
      cuenta: 'GitHub',
    });
    expect(e.mapa.get('conexion:c1:token')).toBe(TOKEN);
  });

  it('el token se recorta; vacío no vale', async () => {
    const e = entorno();
    await conectarGithub(['a/b'], deps(e, { token: `  ${TOKEN}\n` }).d);
    expect(e.mapa.get('conexion:c1:token')).toBe(TOKEN);
    await expect(conectarGithub(['a/b'], deps(entorno(), { token: '   ' }).d)).rejects.toThrow(
      /Falta el token/,
    );
  });

  it('sin sí: no queda ficha ni token y lo dice', async () => {
    const e = entorno();
    const { d, dicho } = deps(e, { si: false });
    expect(await conectarGithub(['a/b'], d)).toEqual({ conectada: false, motivo: 'cancelada' });
    expect(e.registro.listar()).toEqual([]);
    expect(e.mapa.size).toBe(0);
    expect(dicho.at(-1)).toBe('Cancelado: no he guardado nada.');
  });

  it('cada fallo de GitHub corta antes de guardar y no filtra el token', async () => {
    const casos: Array<[Record<string, { status: number } | 'red'>, RegExp]> = [
      [{ 'a/b': { status: 401 } }, /rechaza ese token \(401\)/],
      [{ 'a/b': { status: 403 } }, /no da acceso a a\/b/],
      [{ 'a/b': { status: 404 } }, /no da acceso a a\/b/],
      [{ 'a/b': { status: 500 } }, /respondió 500 al probar a\/b/],
      [{ 'a/b': 'red' }, /no hay conexión o no responde/],
    ];
    for (const [resp, re] of casos) {
      const e = entorno();
      const { d, dicho, preguntas } = deps(e, { fetch: fetchFalso(resp).f });
      const err = await conectarGithub(['a/b'], d).catch((x: Error) => x);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(re);
      expect((err as Error).message).toContain('No he guardado nada');
      expect((err as Error).message).not.toContain(TOKEN);
      expect(preguntas).toEqual([]);
      expect(dicho.join()).not.toContain(TOKEN);
      expect(e.registro.listar()).toEqual([]);
      expect(e.mapa.size).toBe(0);
    }
  });

  it('el segundo repo falla: no se guarda nada de ninguno', async () => {
    const e = entorno();
    const { d, dicho } = deps(e, { fetch: fetchFalso({ 'c/d': { status: 404 } }).f });
    await expect(conectarGithub(['a/b', 'c/d'], d)).rejects.toThrow(/c\/d/);
    expect(dicho).toEqual(['Acceso comprobado a a/b.']);
    expect(e.mapa.size).toBe(0);
    expect(e.registro.listar()).toEqual([]);
  });

  it('avisa si el token también podría escribir (push o admin) y sigue pidiendo confirmación', async () => {
    for (const permissions of [{ push: true }, { admin: true }]) {
      const e = entorno();
      const { d, dicho, preguntas } = deps(e, {
        fetch: fetchFalso({ 'a/b': { status: 200, json: { permissions } } }).f,
      });
      await conectarGithub(['a/b'], d);
      expect(dicho.some((t) => t.startsWith('Ojo: este token también podría escribir'))).toBe(true);
      expect(preguntas).toHaveLength(1);
    }
    const e = entorno();
    const { d, dicho } = deps(e, {
      fetch: fetchFalso({
        'a/b': { status: 200, json: { permissions: { push: false, admin: false } } },
      }).f,
    });
    await conectarGithub(['a/b'], d);
    expect(dicho.some((t) => t.startsWith('Ojo'))).toBe(false);
  });

  it('avisa si SOLO el primero de varios repos permite escribir', async () => {
    const e = entorno();
    const { d, dicho } = deps(e, {
      fetch: fetchFalso({
        'a/b': { status: 200, json: { permissions: { push: true } } },
        'c/d': { status: 200, json: { permissions: { push: false } } },
      }).f,
    });
    await conectarGithub(['a/b', 'c/d'], d);
    expect(dicho.some((t) => t.startsWith('Ojo'))).toBe(true);
  });

  it('si guardar falla: la ficha queda revocada, sin token, y el error no lleva el token', async () => {
    const e = entorno({ setFalla: true });
    const { d } = deps(e);
    const err = (await conectarGithub(['a/b'], d).catch((x: Error) => x)) as Error;
    expect(err.message).toContain('[oculto]');
    expect(err.message).not.toContain(TOKEN);
    expect(e.registro.listar().map((f) => f.estado)).toEqual(['revocada']);
    expect(e.mapa.size).toBe(0);
  });
});

describe('pa conexiones (comando)', () => {
  function cmd(
    e: ReturnType<typeof entorno>,
    o: { tty?: 'si' | 'no' | null; fetch?: typeof fetch } = {},
  ) {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      run: (args: string[]) =>
        comandoConexiones(args, {
          registro: e.registro,
          leerToken: async () => TOKEN,
          preguntar: o.tty === null || o.tty === undefined ? null : async () => o.tty === 'si',
          out: (t) => void out.push(t),
          err: (t) => void err.push(t),
          fetch: o.fetch ?? fetchFalso({}).f,
        }),
    };
  }

  it('sin argumentos o «listar»: la lista del panel, código 0', async () => {
    const e = entorno();
    const c = cmd(e);
    expect(await c.run([])).toBe(0);
    expect(await c.run(['listar'])).toBe(0);
    expect(c.out).toEqual([
      `${vistaConexiones(e.registro).text}\n`,
      `${vistaConexiones(e.registro).text}\n`,
    ]);
  });

  it('uso incorrecto: código 2 y la ayuda, sin tocar nada', async () => {
    for (const args of [
      ['otra'],
      ['conectar'],
      ['conectar', 'gmail'],
      ['conectar', 'github', '--raro', 'a/b'],
      ['listar', 'x'],
    ]) {
      const e = entorno();
      const c = cmd(e, { tty: 'si' });
      expect(await c.run(args), args.join(' ')).toBe(2);
      expect(c.err).toEqual([`${USO_CONEXIONES}\n`]);
      expect(e.mapa.size).toBe(0);
    }
  });

  it('con --si conecta sin preguntar y lo deja dicho', async () => {
    const e = entorno();
    const c = cmd(e);
    expect(await c.run(['conectar', 'github', 'a/b', '--si'])).toBe(0);
    expect(c.out.join('')).toContain('(confirmado con --si)');
    expect(e.registro.listar()[0]?.estado).toBe('conectada');
    expect(c.out.join('') + c.err.join('')).not.toContain(TOKEN);
  });

  it('sin terminal y sin --si: no confirma, no guarda, código 1', async () => {
    const e = entorno();
    const c = cmd(e, { tty: null });
    expect(await c.run(['conectar', 'github', 'a/b'])).toBe(1);
    expect(c.err.join('')).toContain('repite con --si');
    expect(e.registro.listar()).toEqual([]);
    expect(e.mapa.size).toBe(0);
  });

  it('con terminal: sí conecta (0) y no cancela (1)', async () => {
    const si = entorno();
    expect(await cmd(si, { tty: 'si' }).run(['conectar', 'github', 'a/b'])).toBe(0);
    expect(si.registro.listar()).toHaveLength(1);
    const no = entorno();
    expect(await cmd(no, { tty: 'no' }).run(['conectar', 'github', 'a/b'])).toBe(1);
    expect(no.registro.listar()).toEqual([]);
  });

  it('un error sale por stderr con código 1 y sin token', async () => {
    const e = entorno();
    const c = cmd(e, { tty: 'si', fetch: fetchFalso({ 'a/b': 'red' }).f });
    expect(await c.run(['conectar', 'github', 'a/b'])).toBe(1);
    expect(c.err.join('')).toContain('no hay conexión');
    expect(c.err.join('') + c.out.join('')).not.toContain(TOKEN);
    expect(await cmd(e, { tty: 'si' }).run(['conectar', 'github'])).toBe(1);
  });

  it('cli.ts enlaza `pa conexiones` al comando y al mismo fichero de fichas (guard textual declarado)', () => {
    // Troceo PR5: el case sigue en cli.ts; conexionesCli/comandoConexiones en comandos-locales.
    const cli =
      readFileSync(join(import.meta.dirname, '..', 'src/cli.ts'), 'utf8') +
      readFileSync(join(import.meta.dirname, '..', 'src/daemon/comandos-locales.ts'), 'utf8');
    expect(cli).toContain("case 'conexiones':\n      return conexionesCli(rest);");
    expect(cli).toContain('return comandoConexiones(args, {');
    expect(
      cli.match(/persistenciaEnFichero\(join\(paths\.state, 'conexiones\.json'\)\)/g),
    ).toHaveLength(2);
    expect(cli).toContain('leerToken: () => readSecretStdin(process.stdin)');
    expect(cli).not.toMatch(/conectar github[^\n]*(token|TOKEN)=/);
  });
});

describe('selector de apps y compatibilidad del antiguo botón «Conectar GitHub»', () => {
  it('siempre al final, y pulsarlo guía sin conectar nada ni pedir el token por chat', async () => {
    const e = entorno();
    expect(vistaConexiones(e.registro).buttons.at(-1)).toEqual({
      label: 'Conectar una app',
      action: CB_APPS,
    });
    await conectarGithub(['a/b'], deps(e).d);
    const v = vistaConexiones(e.registro);
    expect(v.buttons.map((b) => b.action)).toEqual(['cx:rv:c1', CB_APPS]);
    const guia = await pulsarConexiones(e.registro, CB_CONECTAR_GITHUB);
    expect(guia.text).toContain(GUIA_CONECTAR_GITHUB);
    expect(guia.text).toContain('pa conexiones conectar github dueño/repo');
    expect(guia.text).toContain('No lo pegues aquí');
    expect(e.registro.listar()).toHaveLength(1);
  });

  it('un no-dueño no recibe la guía', async () => {
    const e = entorno();
    const r = await atenderConexiones({
      owner: false,
      registro: e.registro,
      data: CB_CONECTAR_GITHUB,
    });
    expect(r.text).not.toContain('pa conexiones');
    expect(r.buttons).toEqual([]);
  });
});
