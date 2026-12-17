import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { createWebTool } from '../src/tools/web.js';
import {
  createDuckDuckGoBackend,
  createTinyfishBackend,
  type HttpGet,
} from '../src/web/backends.js';
import { WebRouter } from '../src/web/router.js';

const title = 'Archivo lunar';
const html =
  '<div class="result results_links"><a class="result__a" href="https://example.org/luna">Archivo lunar</a></div>';

function classic(result: 'luna' | '429' = 'luna') {
  return vi.fn<HttpGet>(async () => ({
    status: result === '429' ? 429 : 200,
    text: async () => html,
  }));
}

it('la tool no construye backends ni consulta el vault cuando ya se canceló la búsqueda', async () => {
  const request = classic();
  const buildBackends = vi.fn(async () => [createDuckDuckGoBackend({ httpGet: request })]);
  const web = createWebTool({ webMaxCostEur: 0 }, { buildBackends });
  await expect(
    web.execute('cierre', { action: 'search', query: title }, AbortSignal.abort()),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(buildBackends).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it('cancelar en curso corta HTTP y no abre el siguiente buscador', async () => {
  const owner = new AbortController();
  const next = classic();
  let end = () => {};
  let signal: AbortSignal | undefined;
  const first: HttpGet = async (_url, init) => {
    signal = init.signal;
    // Un doble que entrega cabeceras a pesar del aborto (se prueba al parar).
    await new Promise<void>((done) => {
      end = done;
    });
    return { status: 503, text: async () => '' };
  };
  const lookup = new WebRouter({
    backends: [
      createTinyfishBackend({ apiKey: 'sintetica', httpGet: first }),
      createDuckDuckGoBackend({ httpGet: next }),
    ],
  });
  const pending = lookup.routeSearch(title, { signal: owner.signal });
  const result = pending.catch((err: unknown) => err);
  await setImmediate();
  owner.abort();
  const aborted = signal?.aborted;
  end();
  expect(await result).toMatchObject({ name: 'AbortError' });
  expect(aborted).toBe(true);
  expect(next).not.toHaveBeenCalled();
});

it('un resultado que llega tarde desde el cuerpo se descarta, no se marca como leído', async () => {
  const owner = new AbortController();
  const next = classic();
  let end = () => {};
  let signal: AbortSignal | undefined;
  const first: HttpGet = async (_url, init) => {
    signal = init.signal;
    return {
      status: 200,
      text: async () => {
        await new Promise<void>((done) => {
          end = done;
        });
        return html;
      },
    };
  };
  const lookup = new WebRouter({
    backends: [
      createDuckDuckGoBackend({ httpGet: first }),
      createDuckDuckGoBackend({ httpGet: next }),
    ],
  });
  const pending = lookup.routeSearch(title, { signal: owner.signal });
  const settled = vi.fn();
  const result = pending.then(settled, settled);
  await setImmediate();
  owner.abort();
  expect(settled).not.toHaveBeenCalled();
  const aborted = signal?.aborted;
  end();
  await result;
  expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'AbortError' }));
  expect(aborted).toBe(true);
  expect(next).not.toHaveBeenCalled();
});

it('en modo sin fallback, 429 no llama a otro backend ni reusa el mismo', async () => {
  const first = classic('429');
  const second = classic();
  const lookup = new WebRouter({
    backends: [
      createDuckDuckGoBackend({ httpGet: first }),
      createDuckDuckGoBackend({ httpGet: second }),
    ],
  });
  await expect(lookup.routeSearch(title, { stopOnRateLimit: true })).rejects.toMatchObject({
    name: 'WebSearchBackpressure',
    retryable: false,
  });
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).not.toHaveBeenCalled();
});

it('el camino clásico conserva el fallback configurado tras HTTP 429', async () => {
  const first = classic('429');
  const second = classic();
  const lookup = new WebRouter({
    backends: [
      createDuckDuckGoBackend({ httpGet: first }),
      createDuckDuckGoBackend({ httpGet: second }),
    ],
  });
  const result = await lookup.routeSearch(title);
  expect(result.result.items[0]?.title).toBe(title);
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);
});
