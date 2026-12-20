import { afterEach, expect, it, vi } from 'vitest';
import { decodeEntities, fetchPage } from '../src/tools/fetch.js';
import { WebRouter } from '../src/web/router.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('decodifica entidades españolas preservando mayúsculas y desconocidas', () => {
  expect(decodeEntities('&Aacute;&aacute; &Eacute;&eacute; &Ntilde;&ntilde; &iquest;&iexcl; &laquo;&raquo; &desconocida;')).toBe('Áá Éé Ññ ¿¡ «» &desconocida;');
});

it('cancela el cuerpo directo aunque aún no haya llegado ningún byte', async () => {
  const parent = new AbortController();
  const started = Promise.withResolvers<void>();
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({ pull() { started.resolve(); }, cancel }, { highWaterMark: 0 });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(stream)));
  vi.stubEnv('PA_FETCH_ALLOWED_HOSTS', '');
  const pending = fetchPage('https://ejemplo.es', { signal: parent.signal });
  const result = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await started.promise;
  parent.abort();
  await result;
  expect(cancel).toHaveBeenCalledOnce();
});

it('una cancelación no inicia un segundo backend y no devuelve la respuesta tardía', async () => {
  const parent = new AbortController();
  const started = Promise.withResolvers<AbortSignal | undefined>();
  const finished = Promise.withResolvers<{ text: string; chars: number }>();
  const fallback = vi.fn(async () => ({ text: 'fallback', chars: 8 }));
  const router = new WebRouter({
    validateFetchUrl: async () => true,
    backends: [
      { id: 'primero', ops: ['fetch'], costPerCallEur: 0, fetch: async (_url, { signal }) => { started.resolve(signal); return finished.promise; } },
      { id: 'segundo', ops: ['fetch'], costPerCallEur: 0, fetch: fallback },
    ],
  });
  const promise = router.routeFetch('https://ejemplo.es', { signal: parent.signal });
  const result = expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  expect(await started.promise).toBe(parent.signal);
  parent.abort();
  finished.resolve({ text: 'tardío', chars: 6 });
  await result;
  expect(fallback).not.toHaveBeenCalled();
});
