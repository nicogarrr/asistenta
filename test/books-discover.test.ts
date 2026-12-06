import { describe, expect, it } from 'vitest';
import { discoverBotHandle, extractBotHandles, invalidateBotCache } from '../src/books/discover.js';

const TELEGRAPH_HTML = `<html><body>
<p>Bot actual: <a href="https://t.me/BibliotecaSecretaBot">@BibliotecaSecretaBot</a></p>
<p>Canal de avisos: <a href="https://t.me/bibliotecasecreta">canal</a></p>
<p>Soporte: <a href="https://telegram.me/bs_soporte">contacto</a></p>
</body></html>`;

const open = async () => true;

function fakeFetch(html: string, status = 200): typeof fetch {
  return (() => Promise.resolve(new Response(html, { status }))) as unknown as typeof fetch;
}

describe('extractBotHandles', () => {
  it('extrae solo handles que acaban en bot, no canales ni soporte', () => {
    expect(extractBotHandles(TELEGRAPH_HTML)).toEqual(['BibliotecaSecretaBot']);
  });
  it('sin handle devuelve lista vacia, nunca inventa', () => {
    expect(extractBotHandles('<p>sin enlaces</p>')).toEqual([]);
  });
});

describe('discoverBotHandle', () => {
  it('devuelve el handle y lo cachea', async () => {
    invalidateBotCache();
    let calls = 0;
    const f = (() => {
      calls += 1;
      return Promise.resolve(new Response(TELEGRAPH_HTML, { status: 200 }));
    }) as unknown as typeof fetch;
    const h1 = await discoverBotHandle({ guard: open, fetchImpl: f, now: 1000 });
    const h2 = await discoverBotHandle({ guard: open, fetchImpl: f, now: 1000 + 60_000 });
    expect(h1).toBe('BibliotecaSecretaBot');
    expect(h2).toBe(h1);
    expect(calls).toBe(1);
  });

  it('force=true ignora la cache (bot rotado)', async () => {
    invalidateBotCache();
    let calls = 0;
    const f = (() => {
      calls += 1;
      return Promise.resolve(new Response(TELEGRAPH_HTML, { status: 200 }));
    }) as unknown as typeof fetch;
    await discoverBotHandle({ guard: open, fetchImpl: f, now: 1000 });
    await discoverBotHandle({ guard: open, fetchImpl: f, force: true, now: 2000 });
    expect(calls).toBe(2);
  });

  it('cache expirada re-descubre', async () => {
    invalidateBotCache();
    let calls = 0;
    const f = (() => {
      calls += 1;
      return Promise.resolve(new Response(TELEGRAPH_HTML, { status: 200 }));
    }) as unknown as typeof fetch;
    await discoverBotHandle({ guard: open, fetchImpl: f, now: 1000 });
    await discoverBotHandle({ guard: open, fetchImpl: f, now: 1000 + 16 * 60 * 1000 });
    expect(calls).toBe(2);
  });

  it('HTTP no-ok es error explicito, nunca un handle inventado', async () => {
    invalidateBotCache();
    await expect(
      discoverBotHandle({ guard: open, fetchImpl: fakeFetch('x', 502), force: true }),
    ).rejects.toThrow(/502/);
  });

  it('pagina sin handle de bot es error explicito', async () => {
    invalidateBotCache();
    await expect(
      discoverBotHandle({ guard: open, fetchImpl: fakeFetch('<p>roto</p>'), force: true }),
    ).rejects.toThrow(/handle/);
  });

  it('varios handles distintos = ambiguo, jamas autopick', async () => {
    invalidateBotCache();
    const html = '<a href="https://t.me/BotUnoBot">a</a><a href="https://t.me/OtroBot">b</a>';
    await expect(
      discoverBotHandle({ guard: open, fetchImpl: fakeFetch(html), force: true }),
    ).rejects.toThrow(/ambig/i);
  });

  it('pagina gigante se rechaza por el tope de body', async () => {
    invalidateBotCache();
    const huge = `${'x'.repeat(600 * 1024)} t.me/BibliotecaSecretaBot`;
    await expect(
      discoverBotHandle({ guard: open, fetchImpl: fakeFetch(huge), force: true }),
    ).rejects.toThrow(/grande/);
  });
});

describe('discoverBotHandle: redirecciones', () => {
  const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

  function chain(routes: Record<string, () => Response>, seen: string[]): typeof fetch {
    return (async (input: string | URL | Request, init?: RequestInit) => {
      const u = String(input);
      seen.push(u);
      expect(init?.redirect).toBe('manual');
      const r = routes[u];
      if (!r) throw new Error(`ruta inesperada ${u}`);
      return r();
    }) as typeof fetch;
  }

  it('sigue la redirección a telegra.ph y lee el handle', async () => {
    invalidateBotCache();
    const seen: string[] = [];
    const f = chain(
      {
        'https://bibliotecasecreta.nl': () => redirect('https://telegra.ph/Bot-123'),
        'https://telegra.ph/Bot-123': () => new Response(TELEGRAPH_HTML, { status: 200 }),
      },
      seen,
    );
    expect(await discoverBotHandle({ fetchImpl: f, guard: open })).toBe('BibliotecaSecretaBot');
    expect(seen).toEqual(['https://bibliotecasecreta.nl', 'https://telegra.ph/Bot-123']);
  });

  it('una redirección a http se corta sin pedirla', async () => {
    invalidateBotCache();
    const seen: string[] = [];
    const f = chain(
      { 'https://bibliotecasecreta.nl': () => redirect('http://telegra.ph/x') },
      seen,
    );
    await expect(discoverBotHandle({ fetchImpl: f, guard: open })).rejects.toThrow(/no permitida/);
    expect(seen).toEqual(['https://bibliotecasecreta.nl']);
  });

  it('una redirección a una dirección no pública se corta sin pedirla', async () => {
    invalidateBotCache();
    const seen: string[] = [];
    const f = chain(
      { 'https://bibliotecasecreta.nl': () => redirect('https://192.168.1.1/admin') },
      seen,
    );
    const guard = async (u: string) => !u.includes('192.168.');
    await expect(discoverBotHandle({ fetchImpl: f, guard })).rejects.toThrow(/no permitida/);
    expect(seen).toEqual(['https://bibliotecasecreta.nl']);
  });

  it('redirección sin destino, ilegible o en bucle falla con mensaje claro', async () => {
    invalidateBotCache();
    const noLoc = (async () => new Response(null, { status: 301 })) as unknown as typeof fetch;
    await expect(discoverBotHandle({ fetchImpl: noLoc, guard: open })).rejects.toThrow(
      /sin destino/,
    );
    const loop = (async () => redirect('https://bibliotecasecreta.nl')) as unknown as typeof fetch;
    await expect(discoverBotHandle({ fetchImpl: loop, guard: open })).rejects.toThrow(
      /demasiadas redirecciones/,
    );
  });

  it('el primer salto también pasa por la puerta', async () => {
    invalidateBotCache();
    let called = false;
    const f = (async () => {
      called = true;
      return new Response(TELEGRAPH_HTML);
    }) as unknown as typeof fetch;
    await expect(discoverBotHandle({ fetchImpl: f, guard: async () => false })).rejects.toThrow(
      /no permitida/,
    );
    expect(called).toBe(false);
  });
});
