import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { type HttpGet, PUBLIC_SEARCH_MAX_BYTES } from '../src/web/backends.js';
import { createPublicReferenceSearch, type PublicSearchQuery } from '../src/web/public-search.js';

const query: PublicSearchQuery = { kind: 'fuentes-publicas', terms: 'Cartografía lunar española' };
const html = (href: string, title = 'Archivo cartográfico', snippet = 'Resumen público') =>
  '<div class="result results_links">' +
  '<a class="result__a" href="' +
  href +
  '">' +
  title +
  '</a>' +
  '<a class="result__snippet" href="#fragment">' +
  snippet +
  '</a></div>';

it('solo consulta al buscador fijo, sin cuenta, y devuelve candidatas externas acotadas', async () => {
  const page = [
    html('http://example.org/inseguro'),
    html('https://biblioteca.local/ficha'),
    html('https://archivo.example.org/?ref=parametro'),
    html('https://nombre:contra@example.org/ficha'),
    html('https://example.org:9443/ficha'),
    html('https://biblioteca.example.org/ficha#apartado', 'x'.repeat(200), 'á'.repeat(600)),
    html('https://biblioteca.example.org/ficha'),
    html('https://museo.example.org/luna'),
  ].join('');
  const fake = vi.fn<HttpGet>(async () => new Response(page));
  const search = createPublicReferenceSearch({ httpGet: fake });
  const result = await search(query, new AbortController().signal);
  expect(fake).toHaveBeenCalledTimes(1);
  const call = fake.mock.calls[0];
  const destination = new URL(call?.[0] ?? '');
  expect(destination.origin + destination.pathname).toBe('https://html.duckduckgo.com/html/');
  expect(destination.searchParams.get('q')).toBe(query.terms);
  expect(call?.[1]).toMatchObject({ redirect: 'manual', credentials: 'omit' });
  expect(Object.keys(call?.[1].headers ?? {}).sort()).toEqual(['Accept-Language', 'User-Agent']);
  expect(result.kind).toBe('fuentes-publicas');
  expect(result.untrusted).toBe(true);
  expect(result.references.map((r) => r.url)).toEqual([
    'https://biblioteca.example.org/ficha',
    'https://museo.example.org/luna',
  ]);
  expect(result.references[0]?.title).toHaveLength(160);
  expect(result.references[0]?.snippet).toHaveLength(480);
});

it.each([
  { kind: 'fuentes-publicas', terms: 'https://example.org' },
  { kind: 'fuentes-publicas', terms: 'site:example.org' },
  { kind: 'fuentes-publicas', terms: 'Dirección noreply@example.org' },
  { kind: 'fuentes-publicas', terms: 'Notas del museo', contexto: 'apunte privado sintético' },
  { kind: 'correo', terms: 'Notas del museo' },
  { kind: 'fuentes-publicas', terms: 'a'.repeat(161) },
])('rechaza formas no admitidas antes de HTTP: %j', async (request) => {
  const fake = vi.fn<HttpGet>();
  const search = createPublicReferenceSearch({ httpGet: fake });
  await expect(search(request as PublicSearchQuery, new AbortController().signal)).rejects.toThrow(
    TypeError,
  );
  expect(fake).not.toHaveBeenCalled();
});

it('corta antes del primer envío si llega cancelada o sin señal del encargo', async () => {
  const fake = vi.fn<HttpGet>();
  const search = createPublicReferenceSearch({ httpGet: fake });
  await expect(search(query, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
  await expect(search(query, undefined as unknown as AbortSignal)).rejects.toThrow(/señal/);
  expect(fake).not.toHaveBeenCalled();
});

it.each([302, 429])(
  'HTTP %s detiene la consulta sin seguir enlace ni reintentar',
  async (status) => {
    const fake = vi.fn<HttpGet>(
      async () =>
        new Response('', {
          status,
          headers: { Location: 'https://otro.example.org/' },
        }),
    );
    const search = createPublicReferenceSearch({ httpGet: fake });
    const result = search(query, new AbortController().signal);
    if (status === 429)
      await expect(result).rejects.toMatchObject({
        name: 'WebSearchBackpressure',
        retryable: false,
      });
    else await expect(result).rejects.toThrow();
    expect(fake).toHaveBeenCalledTimes(1);
    expect(fake.mock.calls[0]?.[1].redirect).toBe('manual');
  },
);

it('no declara éxito si la salida no trae ninguna referencia admisible', async () => {
  const fake = vi.fn<HttpGet>(async () => new Response(html('http://example.org/sin-tls')));
  const search = createPublicReferenceSearch({ httpGet: fake });
  await expect(search(query, new AbortController().signal)).rejects.toThrow(/referencias HTTPS/);
  expect(fake).toHaveBeenCalledTimes(1);
});

it('recorta a cinco referencias y no visita los resultados', async () => {
  const fake = vi.fn<HttpGet>(
    async () =>
      new Response(
        Array.from({ length: 10 }, (_, i) => html(`https://example.org/documento-${i}`)).join(''),
      ),
  );
  const search = createPublicReferenceSearch({ httpGet: fake });
  expect((await search(query, new AbortController().signal)).references).toHaveLength(5);
  expect(fake).toHaveBeenCalledTimes(1);
});

it('el exceso de bytes detiene la lectura del stream antes de devolver resultados', async () => {
  const cancel = vi.fn();
  const wholeBody = vi.fn(async () => html('https://example.org/no-leer'));
  const fake = vi.fn<HttpGet>(async () => ({
    status: 200,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(PUBLIC_SEARCH_MAX_BYTES));
        controller.enqueue(new Uint8Array(1));
      },
      cancel,
    }),
    text: wholeBody,
  }));
  const search = createPublicReferenceSearch({ httpGet: fake });
  await expect(search(query, new AbortController().signal)).rejects.toThrow();
  expect(wholeBody).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('al abortar durante el cuerpo, espera la confirmación del stream; no entrega datos tardíos', async () => {
  let ack = () => {};
  const waitForClose = new Promise<void>((done) => {
    ack = done;
  });
  const cancel = vi.fn(async () => waitForClose);
  const seen = vi.fn();
  const ctl = new AbortController();
  const fake = vi.fn<HttpGet>(
    async () =>
      new Response(
        new ReadableStream({
          start(channel) {
            channel.enqueue(new TextEncoder().encode(html('https://example.org/parcial')));
          },
          cancel,
        }),
      ),
  );
  const search = createPublicReferenceSearch({ httpGet: fake });
  const done = search(query, ctl.signal).then(seen, seen);
  await setImmediate();
  try {
    ctl.abort();
    await setImmediate();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(seen).not.toHaveBeenCalled();
    expect(fake.mock.calls[0]?.[1].signal.aborted).toBe(true);
  } finally {
    ack();
  }
  await done;
  expect(seen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'AbortError' }));
  expect(fake).toHaveBeenCalledTimes(1);
});

it('el transporte público también cancela HTTP al alcanzar su propio tope', async () => {
  vi.useFakeTimers();
  try {
    const fake = vi.fn<HttpGet>(
      async (_url, { signal }) =>
        new Promise((_ok, fail) => {
          signal.addEventListener('abort', () => fail(signal.reason), { once: true });
        }),
    );
    const search = createPublicReferenceSearch({ httpGet: fake });
    const result = search(query, new AbortController().signal).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(10_001);
    expect(await result).toBeInstanceOf(Error);
    expect(fake.mock.calls[0]?.[1].signal.aborted).toBe(true);
    expect(fake).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
