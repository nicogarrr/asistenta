import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConexionDenegada, RegistroConexiones, type TokenStore } from '../src/conexiones/ficha.js';
import {
  GITHUB_API,
  GITHUB_MAX_PR,
  leerPrsAbiertas,
  repoValido,
  resumirPrs,
} from '../src/conexiones/github.js';

const TOKEN = 'ghp_SECRETO_github_888';
const REPO = 'nicogarrr/asistenta';

function setup(o: { recursos?: string[]; conector?: 'github' | 'calendario' } = {}) {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => mapa.get(k),
    set: async (k, v) => {
      mapa.set(k, v);
    },
    delete: async (k) => mapa.delete(k),
  };
  const reg = new RegistroConexiones({ tokens, newId: () => 'gh1' });
  const f = reg.crear(o.conector ?? 'github', 'nico');
  return {
    reg,
    mapa,
    id: f.id,
    conectar: () =>
      reg.confirmar(f.id, { alcances: ['leer'], recursos: o.recursos ?? [REPO], token: TOKEN }),
  };
}

type Llamada = { url: string; init?: RequestInit };
function falso(respuesta: () => Response | Promise<Response>) {
  const llamadas: Llamada[] = [];
  const fetchFalso = (async (url: string, init?: RequestInit) => {
    llamadas.push({ url: String(url), init });
    return respuesta();
  }) as unknown as typeof fetch;
  return { llamadas, fetch: fetchFalso };
}
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });

describe('repoValido', () => {
  it('acepta dueño/repo y rechaza rutas, vacíos y puntos', () => {
    for (const r of ['a/b', 'nicogarrr/asistenta', 'a-b/c.d_e', 'x1/y']) {
      expect(repoValido(r), r).toBe(true);
    }
    for (const r of [
      '',
      'a',
      'a/',
      '/b',
      'a/b/c',
      '../x',
      'a/..',
      'a/.',
      '-a/b',
      'a b/c',
      'a/b?x=1',
      'a/b#c',
      'a/b\n',
      `${'a'.repeat(40)}/b`,
      `a/${'b'.repeat(101)}`,
    ]) {
      expect(repoValido(r), JSON.stringify(r)).toBe(false);
    }
  });
});

describe('resumirPrs', () => {
  it('deja número, título, borrador y fecha; nada más', () => {
    const r = resumirPrs([
      {
        number: 7,
        title: ' Arregla ',
        draft: true,
        updated_at: '2026-12-07T10:00:00Z',
        body: 'privado',
        user: { login: 'otro' },
        html_url: 'https://x',
      },
      { number: 8, title: 5, updated_at: 'ayer' },
      { number: 0, title: 'cero' },
      { number: 1.5, title: 'decimal' },
      { number: '9', title: 'texto' },
      { title: 'sin número' },
      null,
    ]);
    expect(r).toEqual([
      { numero: 7, titulo: 'Arregla', borrador: true, actualizada: '2026-12-07T10:00:00Z' },
      { numero: 8, titulo: '(sin título)', borrador: false, actualizada: null },
    ]);
    expect(JSON.stringify(r)).not.toMatch(/privado|otro|https/);
  });
  it('recorta título a 120 y total a 30', () => {
    const r = resumirPrs(
      Array.from({ length: 50 }, (_, i) => ({ number: i + 1, title: 'x'.repeat(200) })),
    );
    expect(r).toHaveLength(GITHUB_MAX_PR);
    expect(r[0]?.titulo).toHaveLength(120);
  });
});

describe('leerPrsAbiertas', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('sin fetch inyectado usa el fetch global, con el mismo destino fijo', async () => {
    const s = setup();
    await s.conectar();
    const f = falso(() => json([{ number: 4, title: 'G' }]));
    vi.stubGlobal('fetch', f.fetch);
    const r = await leerPrsAbiertas(s.reg, s.id, REPO);
    expect(r).toHaveLength(1);
    expect(new URL(f.llamadas[0]?.url ?? '').origin).toBe('https://api.github.com');
  });
  it('GET a api.github.com del repo elegido, con el token solo en la cabecera', async () => {
    const s = setup();
    await s.conectar();
    const f = falso(() => json([{ number: 3, title: 'T' }]));
    const r = await leerPrsAbiertas(s.reg, s.id, REPO, { fetch: f.fetch });
    expect(r).toEqual([{ numero: 3, titulo: 'T', borrador: false, actualizada: null }]);
    const { url, init } = f.llamadas[0] as Llamada;
    const u = new URL(url);
    expect(`${u.origin}${u.pathname}`).toBe(`${GITHUB_API}/repos/${REPO}/pulls`);
    expect(u.searchParams.get('state')).toBe('open');
    expect(u.searchParams.get('per_page')).toBe('30');
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeUndefined();
    expect(init?.redirect).toBe('error');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const h = init?.headers as Record<string, string>;
    expect(h.authorization).toBe(`Bearer ${TOKEN}`);
    expect(h['user-agent']).toBe('asistenta');
    expect(url).not.toContain(TOKEN);
    expect(GITHUB_API).toBe('https://api.github.com');
  });
  it('anota la lectura con el repo y sin token', async () => {
    const s = setup();
    await s.conectar();
    await leerPrsAbiertas(s.reg, s.id, REPO, { fetch: falso(() => json([])).fetch });
    expect(s.reg.usos()[0]).toMatchObject({ accion: 'leer', recurso: REPO, ok: true });
    expect(JSON.stringify(s.reg.usos())).not.toContain(TOKEN);
  });
  it('un repo que no está entre los elegidos se niega sin llamar a nada', async () => {
    const s = setup();
    await s.conectar();
    const f = falso(() => json([]));
    await expect(
      leerPrsAbiertas(s.reg, s.id, 'nicogarrr/otro', { fetch: f.fetch }),
    ).rejects.toThrow(/elegidos/);
    expect(f.llamadas).toEqual([]);
  });
  it('una ficha sin repos elegidos no sirve para nada (no es «todos»)', async () => {
    const s = setup({ recursos: [] });
    await s.conectar();
    const f = falso(() => json([]));
    await expect(leerPrsAbiertas(s.reg, s.id, REPO, { fetch: f.fetch })).rejects.toThrow(
      'Esta conexión no tiene repos elegidos: elige cuáles se leen.',
    );
    expect(f.llamadas).toEqual([]);
  });
  it('repo con formato raro, ficha de otro conector o inexistente: se niega sin red', async () => {
    const f = falso(() => json([]));
    const a = setup({ recursos: ['../x'] });
    await a.conectar();
    await expect(leerPrsAbiertas(a.reg, a.id, '../x', { fetch: f.fetch })).rejects.toThrow(
      'Nombre de repo no válido.',
    );
    const b = setup({ conector: 'calendario' });
    await b.conectar();
    await expect(leerPrsAbiertas(b.reg, b.id, REPO, { fetch: f.fetch })).rejects.toThrow(
      'Esa ficha no es de GitHub.',
    );
    await expect(leerPrsAbiertas(b.reg, 'nada', REPO, { fetch: f.fetch })).rejects.toBeInstanceOf(
      ConexionDenegada,
    );
    expect(f.llamadas).toEqual([]);
  });
  it('sin conectar o revocada, no sale ninguna petición', async () => {
    const f = falso(() => json([]));
    const a = setup();
    await expect(leerPrsAbiertas(a.reg, a.id, REPO, { fetch: f.fetch })).rejects.toBeInstanceOf(
      ConexionDenegada,
    );
    const b = setup();
    await b.conectar();
    await b.reg.revocar(b.id);
    await expect(leerPrsAbiertas(b.reg, b.id, REPO, { fetch: f.fetch })).rejects.toBeInstanceOf(
      ConexionDenegada,
    );
    expect(f.llamadas).toEqual([]);
  });
  it('401 caduca la ficha y borra el token; 403, 404 y 500 no', async () => {
    const s = setup();
    await s.conectar();
    for (const st of [403, 404]) {
      await expect(
        leerPrsAbiertas(s.reg, s.id, REPO, { fetch: falso(() => json({}, st)).fetch }),
      ).rejects.toThrow('GitHub no da acceso a ese repo con esta conexión.');
    }
    await expect(
      leerPrsAbiertas(s.reg, s.id, REPO, { fetch: falso(() => json({}, 500)).fetch }),
    ).rejects.toThrow('GitHub respondió 500 al leer las PR.');
    expect(s.reg.ver(s.id)?.estado).toBe('conectada');
    expect(s.mapa.size).toBe(1);
    await expect(
      leerPrsAbiertas(s.reg, s.id, REPO, { fetch: falso(() => json({}, 401)).fetch }),
    ).rejects.toThrow();
    expect(s.reg.ver(s.id)?.estado).toBe('caducada');
    expect(s.mapa.size).toBe(0);
  });
  it('fallo de red: mensaje en castellano sin el token; cuerpo no JSON o no lista: []', async () => {
    const s = setup();
    await s.conectar();
    const roto = (async () => {
      throw new Error(`fallo ${TOKEN}`);
    }) as unknown as typeof fetch;
    const e = await leerPrsAbiertas(s.reg, s.id, REPO, { fetch: roto }).catch((x) => x as Error);
    expect((e as Error).message).toBe(
      'No he podido leer GitHub: no hay conexión o GitHub no responde.',
    );
    expect(
      await leerPrsAbiertas(s.reg, s.id, REPO, {
        fetch: falso(() => new Response('no json')).fetch,
      }),
    ).toEqual([]);
    expect(
      await leerPrsAbiertas(s.reg, s.id, REPO, { fetch: falso(() => json({ a: 1 })).fetch }),
    ).toEqual([]);
  });
});
