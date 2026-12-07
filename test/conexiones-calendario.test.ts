import { describe, expect, it, vi } from 'vitest';

const espia = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock('../src/google/oauth.js', async (orig) => {
  const real = await orig<typeof import('../src/google/oauth.js')>();
  return {
    ...real,
    googleFetch: (
      deps: Parameters<typeof real.googleFetch>[0],
      url: string,
      init?: RequestInit,
    ) => {
      espia.urls.push(url);
      return real.googleFetch(deps, url, init);
    },
  };
});

import {
  CALENDARIO_DIAS,
  CALENDARIO_MAX_EVENTOS,
  CALENDARIO_URL,
  leerCalendario,
  resumirEventos,
} from '../src/conexiones/calendario.js';
import { ConexionDenegada, RegistroConexiones, type TokenStore } from '../src/conexiones/ficha.js';

const TOKEN = 'ya29.SECRETO_calendario_777';
const AHORA = Date.parse('2026-12-07T12:00:00Z');

function setup(o: { alcances?: ('leer' | 'escribir')[]; conector?: 'calendario' | 'github' } = {}) {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => mapa.get(k),
    set: async (k, v) => {
      mapa.set(k, v);
    },
    delete: async (k) => mapa.delete(k),
  };
  const reg = new RegistroConexiones({ tokens, newId: () => 'cal1' });
  const f = reg.crear(o.conector ?? 'calendario', 'nico@example.com');
  return {
    reg,
    mapa,
    id: f.id,
    conectar: () => reg.confirmar(f.id, { alcances: o.alcances ?? ['leer'], token: TOKEN }),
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
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

describe('resumirEventos', () => {
  it('deja título, inicio y fin; descarta cancelados, sin inicio y datos extra', () => {
    const r = resumirEventos([
      {
        summary: '  Dentista ',
        start: { dateTime: '2026-12-08T09:00:00+01:00' },
        end: { dateTime: '2026-12-08T10:00:00+01:00' },
        attendees: [{ email: 'otro@x.com' }],
        description: 'privado',
        location: 'calle',
        hangoutLink: 'https://meet',
      },
      { summary: 'Cumple', start: { date: '2026-12-09' }, end: { date: '2026-12-10' } },
      { summary: 'Cancelado', status: 'cancelled', start: { date: '2026-12-09' } },
      { summary: 'Sin inicio', start: {} },
      { summary: 'Fecha rara', start: { dateTime: 'mañana' } },
      { summary: 'Día con basura', start: { date: 'x2026-12-01y' } },
      { summary: 'Día con basura detrás', start: { date: '2026-12-01y' } },
      { start: { date: '2026-12-11' } },
      null,
      7,
    ]);
    expect(r).toEqual([
      { titulo: 'Dentista', inicio: '2026-12-08T09:00:00+01:00', fin: '2026-12-08T10:00:00+01:00' },
      { titulo: 'Cumple', inicio: '2026-12-09', fin: '2026-12-10' },
      { titulo: '(sin título)', inicio: '2026-12-11', fin: null },
    ]);
    expect(JSON.stringify(r)).not.toMatch(/otro@x|privado|calle|meet/);
  });
  it('recorta el título a 120 y el total a 50', () => {
    const r = resumirEventos(
      Array.from({ length: 80 }, (_, i) => ({
        summary: 'x'.repeat(200),
        start: { date: `2026-12-${String((i % 28) + 1).padStart(2, '0')}` },
      })),
    );
    expect(r).toHaveLength(CALENDARIO_MAX_EVENTOS);
    expect(r[0]?.titulo).toHaveLength(120);
  });
  it('un título que no es texto cae a (sin título)', () => {
    expect(resumirEventos([{ summary: 5, start: { date: '2026-12-11' } }])[0]?.titulo).toBe(
      '(sin título)',
    );
  });
});

describe('leerCalendario', () => {
  it('pide con GET, el token en la cabecera, ventana de 14 días y solo los campos usados', async () => {
    const s = setup();
    await s.conectar();
    const f = falso(() => json({ items: [{ summary: 'A', start: { date: '2026-12-08' } }] }));
    const r = await leerCalendario(s.reg, s.id, { fetch: f.fetch, now: () => AHORA });
    expect(r).toEqual([{ titulo: 'A', inicio: '2026-12-08', fin: null }]);
    expect(f.llamadas).toHaveLength(1);
    const { url, init } = f.llamadas[0] as Llamada;
    const u = new URL(url);
    expect(`${u.origin}${u.pathname}`).toBe(CALENDARIO_URL);
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeUndefined();
    expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    expect(init?.redirect).toBe('error');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(u.searchParams.get('orderBy')).toBe('startTime');
    // La petición pasa por googleFetch (que solo deja salir a hosts de Google).
    expect(espia.urls).toEqual([url]);
    expect(u.searchParams.get('timeMin')).toBe(new Date(AHORA).toISOString());
    expect(u.searchParams.get('timeMax')).toBe(
      new Date(AHORA + CALENDARIO_DIAS * 86_400_000).toISOString(),
    );
    expect(CALENDARIO_DIAS).toBe(14);
    expect(u.searchParams.get('fields')).toBe('items(status,summary,start,end)');
    expect(u.searchParams.get('maxResults')).toBe('50');
    expect(u.searchParams.get('singleEvents')).toBe('true');
    expect(url).not.toContain(TOKEN);
  });
  it('anota el uso como lectura y sin token', async () => {
    const s = setup();
    await s.conectar();
    await leerCalendario(s.reg, s.id, { fetch: falso(() => json({})).fetch });
    const usos = s.reg.usos();
    expect(usos).toHaveLength(1);
    expect(usos[0]).toMatchObject({ accion: 'leer', ok: true, ficha: s.id });
    expect(JSON.stringify(usos)).not.toContain(TOKEN);
  });
  it('sin items o con items que no son lista devuelve []', async () => {
    const s = setup();
    await s.conectar();
    expect(await leerCalendario(s.reg, s.id, { fetch: falso(() => json({})).fetch })).toEqual([]);
    expect(
      await leerCalendario(s.reg, s.id, { fetch: falso(() => json({ items: 'x' })).fetch }),
    ).toEqual([]);
    expect(
      await leerCalendario(s.reg, s.id, { fetch: falso(() => new Response('no json')).fetch }),
    ).toEqual([]);
  });
  it('una ficha de otro conector se rechaza sin llamar a nada', async () => {
    const s = setup({ conector: 'github' });
    await s.conectar();
    const f = falso(() => json({}));
    await expect(leerCalendario(s.reg, s.id, { fetch: f.fetch })).rejects.toThrow(
      'Esa ficha no es de Calendario.',
    );
    expect(f.llamadas).toEqual([]);
  });
  it('una ficha que no existe se rechaza', async () => {
    const s = setup();
    await expect(leerCalendario(s.reg, 'nada', {})).rejects.toBeInstanceOf(ConexionDenegada);
  });
  it('sin conectar, revocada o sin permiso de lectura: no sale ninguna petición', async () => {
    const f = falso(() => json({}));
    const a = setup();
    await expect(leerCalendario(a.reg, a.id, { fetch: f.fetch })).rejects.toBeInstanceOf(
      ConexionDenegada,
    );
    const b = setup();
    await b.conectar();
    await b.reg.revocar(b.id);
    await expect(leerCalendario(b.reg, b.id, { fetch: f.fetch })).rejects.toThrow(/revocada/);
    // Pedir permiso de escritura ni siquiera deja crear la conexión (v1 es solo lectura).
    const c = setup({ alcances: ['escribir'] });
    await expect(c.conectar()).rejects.toThrow(/solo de lectura/);
    await expect(leerCalendario(c.reg, c.id, { fetch: f.fetch })).rejects.toThrow(/pendiente/);
    expect(f.llamadas).toEqual([]);
  });
  it('un 401 caduca la ficha y borra el token; un 403 y un 500 no', async () => {
    const s = setup();
    await s.conectar();
    await expect(
      leerCalendario(s.reg, s.id, { fetch: falso(() => json({}, 403)).fetch }),
    ).rejects.toThrow('Google no da permiso de calendario a esta conexión.');
    await expect(
      leerCalendario(s.reg, s.id, { fetch: falso(() => json({}, 500)).fetch }),
    ).rejects.toThrow('Google respondió 500 al leer el calendario.');
    expect(s.reg.ver(s.id)?.estado).toBe('conectada');
    expect(s.mapa.size).toBe(1);
    await expect(
      leerCalendario(s.reg, s.id, { fetch: falso(() => json({}, 401)).fetch }),
    ).rejects.toThrow();
    expect(s.reg.ver(s.id)?.estado).toBe('caducada');
    expect(s.mapa.size).toBe(0);
  });
  it('un fallo de red sale en castellano y sin el token', async () => {
    const s = setup();
    await s.conectar();
    const roto = (async () => {
      throw new Error(`fallo con ${TOKEN}`);
    }) as unknown as typeof fetch;
    const e = await leerCalendario(s.reg, s.id, { fetch: roto }).catch((x) => x as Error);
    expect((e as Error).message).toBe(
      'No he podido leer el calendario: no hay conexión o Google no responde.',
    );
    expect((e as Error).message).not.toContain(TOKEN);
  });
  it('el destino es https y de un host que googleFetch admite; uno ajeno lo corta googleFetch', async () => {
    const { googleFetch, GOOGLE_HOSTS } = await import('../src/google/oauth.js');
    expect(new URL(CALENDARIO_URL).protocol).toBe('https:');
    expect(GOOGLE_HOSTS.has(new URL(CALENDARIO_URL).hostname)).toBe(true);
    let llamado = false;
    const f = (async () => {
      llamado = true;
      return new Response('{}');
    }) as unknown as typeof fetch;
    expect(() => googleFetch({ fetch: f }, 'https://evil.example/x')).toThrow(
      'Destino no permitido para Google.',
    );
    expect(llamado).toBe(false);
  });
});
