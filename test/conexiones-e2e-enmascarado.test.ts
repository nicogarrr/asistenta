import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { comandoConexiones } from '../src/conexiones/comando.js';
import { conectarGithub } from '../src/conexiones/conectar.js';
import { RegistroConexiones, type TokenStore } from '../src/conexiones/ficha.js';
import { atenderConexiones, CB_HISTORIAL, CB_REVOCAR } from '../src/conexiones/panel.js';
import {
  persistenciaEnFichero,
  persistenciaUsosEnFichero,
} from '../src/conexiones/persistencia.js';
import { manejarTokenPegado } from '../src/conexiones/token-pegado.js';
import { log } from '../src/log.js';
import { createConexionesLeerTool } from '../src/tools/conexiones-leer.js';

/**
 * C6: de punta a punta, con las piezas reales (registro con ficheros, comando, herramienta,
 * panel, detector) y solo el fetch falso: el token NO sale ni en la terminal, ni en el chat
 * (panel y herramienta, que es lo que ve el modelo), ni en el log, ni en errores, ni en disco
 * fuera del almacén de secretos; tras revocar no sale ninguna llamada; y ampliar lo concedido
 * pide confirmación y no se puede hacer a escondidas.
 */
const TOKEN = 'github_pat_E2E_SECRETO_9f8e7d6c5b4a';
const HOST_OK = ['api.github.com'];

let dir: string;
let volcado: string[];
let llamadas: Array<{ url: string; auth: string; redirect?: RequestRedirect; metodo?: string }>;
let modo: 'ok' | 'caida' | '401';
let vault: Map<string, string>;
let registro: RegistroConexiones;
let espias: Array<ReturnType<typeof vi.spyOn>>;

const fetchFalso = (async (url: string, init?: RequestInit) => {
  const h = (init?.headers ?? {}) as Record<string, string>;
  llamadas.push({
    url: String(url),
    auth: h.authorization ?? '',
    redirect: init?.redirect,
    metodo: init?.method,
  });
  if (modo === 'caida') throw new Error(`socket cerrado con ${h.authorization}`);
  if (modo === '401') return new Response('{}', { status: 401 });
  if (String(url).endsWith('/pulls'))
    return new Response(JSON.stringify([{ number: 1, title: 'Cambio', draft: false }]), {
      status: 200,
    });
  return new Response(JSON.stringify({ permissions: { push: false } }), { status: 200 });
}) as unknown as typeof fetch;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cx-e2e-'));
  volcado = [];
  llamadas = [];
  modo = 'ok';
  vault = new Map();
  const tokens: TokenStore = {
    get: async (k) => vault.get(k),
    set: async (k, v) => {
      vault.set(k, v);
    },
    delete: async (k) => vault.delete(k),
  };
  let n = 0;
  registro = new RegistroConexiones({
    tokens,
    newId: () => `e${++n}`,
    now: () => 1_000_000 + n * 120_000,
    persistencia: persistenciaEnFichero(join(dir, 'conexiones.json')),
    persistenciaUsos: persistenciaUsosEnFichero(join(dir, 'conexiones-usos.json')),
  });
  espias = (['debug', 'info', 'warn', 'error'] as const).map((nivel) =>
    vi.spyOn(log, nivel).mockImplementation((msg: string, campos?: Record<string, unknown>) => {
      volcado.push(`${nivel} ${msg} ${JSON.stringify(campos ?? {})}`);
    }),
  );
});

afterEach(() => {
  for (const e of espias) e.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

function terminal(o: { si?: boolean; preguntar?: boolean | null } = {}) {
  return {
    registro,
    leerToken: async () => TOKEN,
    preguntar:
      o.preguntar === null
        ? null
        : async (t: string) => {
            volcado.push(`pregunta ${t}`);
            return o.preguntar ?? true;
          },
    out: (t: string) => void volcado.push(`out ${t}`),
    err: (t: string) => void volcado.push(`err ${t}`),
    fetch: fetchFalso,
  };
}

async function conectar(repos = ['a/b']) {
  const code = await comandoConexiones(['conectar', 'github', ...repos, '--si'], terminal());
  expect(code).toBe(0);
  const f = registro.listar().find((x) => x.estado === 'conectada');
  expect(f).toBeDefined();
  return (f as { id: string }).id;
}

const herramienta = () => createConexionesLeerTool({ registro, fetchFn: fetchFalso });
const texto = async (args: Record<string, unknown>) => {
  const r = await herramienta().execute('t', args as never);
  const t = (r.content[0] as { text: string }).text;
  volcado.push(`modelo ${t}`);
  return t;
};

function ficherosDelEstado(): string {
  return readdirSync(dir)
    .map((n) => readFileSync(join(dir, n), 'utf8'))
    .join('\n');
}

function nadaFiltra() {
  const todo = volcado.join('\n');
  expect(todo).not.toContain(TOKEN);
  expect(todo).not.toContain('github_pat_');
  expect(ficherosDelEstado()).not.toContain(TOKEN);
  expect(ficherosDelEstado()).not.toContain('github_pat_');
  for (const l of llamadas) expect(HOST_OK.includes(new URL(l.url).host), l.url).toBe(true);
}

describe('C6: el token no sale por ningún lado', () => {
  it('conectar + leer + panel + historial: ni terminal, ni modelo, ni log, ni disco, ni errores', async () => {
    const id = await conectar(['a/b', 'c/d']);
    expect(vault.get(`conexion:${id}:token`)).toBe(TOKEN);
    await texto({ accion: 'lista' });
    await texto({ accion: 'prs', ficha: id, repo: 'a/b' });
    modo = 'caida';
    const caida = await texto({ accion: 'prs', ficha: id, repo: 'c/d' });
    expect(caida).not.toContain('socket');
    for (const data of [undefined, CB_HISTORIAL, `${CB_REVOCAR}${id}`]) {
      const v = await atenderConexiones({ owner: true, registro, data });
      volcado.push(`panel ${v.text} ${JSON.stringify(v.buttons)}`);
    }
    nadaFiltra();
    expect(llamadas.every((l) => l.auth === `Bearer ${TOKEN}`)).toBe(true);
    // Solo lectura y sin seguir redirecciones (el token no viaja a otro host).
    expect(llamadas.every((l) => l.redirect === 'error' && l.metodo === 'GET')).toBe(true);
  });

  it('errores con el token dentro (red caída, 401, store que falla) salen siempre limpios', async () => {
    modo = 'caida';
    const code = await comandoConexiones(['conectar', 'github', 'a/b', '--si'], terminal());
    expect(code).toBe(1);
    nadaFiltra();
    modo = 'ok';
    const id = await conectar();
    modo = '401';
    const t = await texto({ accion: 'prs', ficha: id, repo: 'a/b' });
    expect(t).not.toContain(TOKEN);
    expect(registro.ver(id)?.estado).toBe('caducada');
    // Un 401 descarta el token guardado: no queda nada que reutilizar.
    expect(vault.has(`conexion:${id}:token`)).toBe(false);
    nadaFiltra();
  });

  it('el token pegado en el chat no pasa: texto fijo, sin repetirlo, y el log solo lleva el tipo', async () => {
    let avisado = '';
    const corto = await manejarTokenPegado({
      texto: `aquí va: ${TOKEN}`,
      borrar: async () => {},
      avisar: async (t) => {
        avisado = t;
        volcado.push(`chat ${t}`);
      },
    });
    expect(corto).toBe(true);
    expect(avisado.length).toBeGreaterThan(20);
    nadaFiltra();
  });
});

describe('C6: errores de dentro salen enmascarados', () => {
  it('un fallo que lleva el token dentro, lanzado desde la operación, sale con [oculto]', async () => {
    const id = await conectar();
    const e = await registro
      .conToken(id, { accion: 'leer', recurso: 'a/b', motivo: 'm' }, async (t) => {
        throw new Error(`rompió con ${t} dentro`);
      })
      .catch((x: Error) => x);
    expect((e as Error).message).toBe('rompió con [oculto] dentro');
    volcado.push(`error ${(e as Error).message}`);
    // Ni el log (cualquier nivel), ni los ficheros, ni lo devuelto llevan el token.
    nadaFiltra();
  });

  it('si guardar el token falla con el token en el mensaje, el comando no lo enseña', async () => {
    const malo: TokenStore = {
      get: async () => undefined,
      set: async (_k, v) => {
        throw new Error(`disco lleno al guardar ${v}`);
      },
      delete: async () => false,
    };
    const reg = new RegistroConexiones({ tokens: malo });
    const code = await comandoConexiones(['conectar', 'github', 'a/b', '--si'], {
      ...terminal(),
      registro: reg,
    });
    expect(code).toBe(1);
    expect(volcado.join('\n')).toContain('[oculto]');
    nadaFiltra();
  });

  it('caducada a mano (token aún guardado): tampoco sale ninguna llamada', async () => {
    const id = await conectar();
    registro.marcarCaducada(id);
    const n = llamadas.length;
    expect(await texto({ accion: 'prs', ficha: id, repo: 'a/b' })).toContain('«caducada»');
    expect(llamadas).toHaveLength(n);
  });
});

describe('C6: tras revocar no sale ninguna llamada', () => {
  it('revocar corta la herramienta, borra el token y deja la ficha sin permisos', async () => {
    const id = await conectar();
    await texto({ accion: 'prs', ficha: id, repo: 'a/b' });
    const antes = llamadas.length;
    await registro.revocar(id);
    expect(vault.has(`conexion:${id}:token`)).toBe(false);
    for (let i = 0; i < 3; i++) {
      await texto({ accion: 'prs', ficha: id, repo: 'a/b' });
      await texto({ accion: 'calendario', ficha: id });
    }
    expect(llamadas).toHaveLength(antes);
    expect(registro.ver(id)).toMatchObject({ estado: 'revocada', alcances: [], recursos: [] });
    nadaFiltra();
  });

  it('caducada (401) tampoco vuelve a llamar, aunque el modelo insista', async () => {
    const id = await conectar();
    modo = '401';
    await texto({ accion: 'prs', ficha: id, repo: 'a/b' });
    const antes = llamadas.length;
    modo = 'ok';
    for (let i = 0; i < 3; i++) await texto({ accion: 'prs', ficha: id, repo: 'a/b' });
    expect(llamadas).toHaveLength(antes);
  });
});

describe('C6: ampliar lo concedido pide confirmación', () => {
  it('sin confirmar no se guarda nada (ni ficha ni token), con o sin terminal', async () => {
    expect(
      await comandoConexiones(['conectar', 'github', 'a/b'], terminal({ preguntar: false })),
    ).toBe(1);
    expect(
      await comandoConexiones(['conectar', 'github', 'a/b'], terminal({ preguntar: null })),
    ).toBe(1);
    expect(registro.listar()).toEqual([]);
    expect(vault.size).toBe(0);
    expect(volcado.some((l) => l.startsWith('pregunta Voy a poder: leer las PR de a/b'))).toBe(
      true,
    );
  });

  it('otro repo = otra conexión confirmada aparte: la anterior NO se amplía a escondidas', async () => {
    const id = await conectar(['a/b']);
    const n = llamadas.length;
    expect(await texto({ accion: 'prs', ficha: id, repo: 'c/d' })).toContain(
      'no está entre los elegidos',
    );
    expect(llamadas).toHaveLength(n);
    const r = await conectarGithub(['c/d'], {
      registro,
      leerToken: async () => TOKEN,
      decir: () => {},
      fetch: fetchFalso,
      confirmar: async () => false,
    });
    expect(r).toEqual({ conectada: false, motivo: 'cancelada' });
    expect(registro.ver(id)?.recursos).toEqual(['a/b']);
    expect(registro.listar()).toHaveLength(1);
  });

  it('pedir escritura no se concede ni por confirmar ni por la herramienta', async () => {
    const id = await conectar();
    const f = registro.crear('github', 'otra');
    await expect(
      registro.confirmar(f.id, { alcances: ['escribir'], token: TOKEN }),
    ).rejects.toThrow(/solo de lectura/);
    await expect(
      registro.confirmar(f.id, { alcances: ['leer', 'escribir'], token: TOKEN }),
    ).rejects.toThrow(/solo de lectura/);
    expect(vault.has(`conexion:${f.id}:token`)).toBe(false);
    const n = llamadas.length;
    await expect(
      registro.conToken(id, { accion: 'escribir', recurso: 'a/b', motivo: 'm' }, async () => 1),
    ).rejects.toThrow(/no tiene permiso/);
    for (const accion of ['merge', 'comentar', 'escribir'])
      await texto({ accion, ficha: id, repo: 'a/b' });
    expect(llamadas).toHaveLength(n);
  });

  it('un fichero de fichas editado a mano con escritura no concede escritura', async () => {
    const id = await conectar();
    const ruta = join(dir, 'conexiones.json');
    const datos = JSON.parse(readFileSync(ruta, 'utf8'));
    datos.fichas[0].alcances = ['leer', 'escribir'];
    await import('node:fs').then((fs) => fs.writeFileSync(ruta, JSON.stringify(datos)));
    const otro = new RegistroConexiones({
      tokens: { get: async (k) => vault.get(k), set: async () => {}, delete: async () => false },
      persistencia: persistenciaEnFichero(ruta),
    });
    expect(otro.ver(id)?.alcances).toEqual(['leer']);
  });
});
