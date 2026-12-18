import { sliceSafe } from '../text.js';
import { fetchPage, type HostResolver, isFetchableResolved } from '../tools/fetch.js';
import {
  requireFetchActive,
  requireSearchActive,
  type WebBackend,
  type WebFetchResult,
  WebSearchHttpError,
  type WebSearchItem,
  type WebSearchResult,
} from './router.js';

/**
 * Backends gratuitos del enrutador web. Cada uno declara coste 0; el router
 * (router.ts) vuelve a comprobarlo antes de llamar (tope €0 fail-closed).
 *
 * - `directo`: la lectura directa de siempre (misma puerta SSRF que la tool
 *   fetch, ver tools/fetch.ts). Sin limites ni clave.
 * - `tinyfish`: Search + Fetch API de TinyFish, gratuitas siempre (no tocan el
 *   wallet; fuente: https://www.tinyfish.ai/pricing y
 *   https://docs.tinyfish.ai/search-api — 17-oct-2026). Requiere clave en el
 *   vault (web:tinyfishApiKey); sin clave el backend no se registra.
 * - `ddg`: busqueda HTML de DuckDuckGo sin clave, ultimo fallback de busqueda.
 */

/** HTTP inyectable para tests; en produccion es fetch de Node. */
export type HttpGet = (
  url: string,
  init: {
    headers: Record<string, string>;
    signal: AbortSignal;
    redirect?: 'manual';
    credentials?: 'omit';
  },
) => Promise<{ status: number; body?: ReadableStream<Uint8Array> | null; text(): Promise<string> }>;

export type HttpPost = (
  url: string,
  init: { headers: Record<string, string>; body: string; signal: AbortSignal; redirect?: 'manual' },
) => Promise<{ status: number; text(): Promise<string> }>;

const defaultGet: HttpGet = (url, init) => fetch(url, init);
// El metodo vive en el default, no en cada llamada: fetch() sin method usa GET
// y un GET con body rompe ("Request with GET/HEAD method cannot have body").
const defaultPost: HttpPost = (url, init) => fetch(url, { ...init, method: 'POST' });

export function createDirectFetchBackend(): WebBackend {
  return {
    id: 'directo',
    ops: ['fetch'],
    costPerCallEur: 0,
    fetch: async (url, opts): Promise<WebFetchResult> => {
      const page = await fetchPage(url, {
        format: 'markdown',
        maxChars: opts.maxChars,
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      return { text: page.text, chars: page.chars, status: page.status };
    },
  };
}

const TINYFISH_SEARCH_URL = 'https://api.search.tinyfish.ai/';
const TINYFISH_FETCH_URL = 'https://api.fetch.tinyfish.ai/';

export function createTinyfishBackend(opts: {
  apiKey: string;
  httpGet?: HttpGet;
  httpPost?: HttpPost;
  timeoutMs?: number;
  /** Puerta SSRF previa a cada URL remota; por defecto la misma que la tool fetch. */
  validateUrl?: (url: string, resolve?: HostResolver) => Promise<boolean>;
  /** Endpoints alternativos (tests con servidor local, proxies). */
  searchUrl?: string;
  fetchUrl?: string;
}): WebBackend {
  const httpGet = opts.httpGet ?? defaultGet;
  const httpPost = opts.httpPost ?? defaultPost;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const validateUrl = opts.validateUrl ?? isFetchableResolved;
  const headers = {
    'X-API-Key': opts.apiKey,
    Accept: 'application/json',
  };

  return {
    id: 'tinyfish',
    ops: ['search', 'fetch'],
    // Declarado 0 tras verificar la fuente publica (17-oct-2026):
    // https://www.tinyfish.ai/pricing ("Search and Fetch free at any Wallet
    // balance") y https://docs.tinyfish.ai/search-api ("Search never draws
    // from your wallet"). OJO: la proteccion del router es DECLARATIVA — corta
    // backends declarados por encima del tope, pero no descubre un cambio de
    // precio del proveedor; si TinyFish cambia su precio hay que actualizar
    // esta declaracion.
    costPerCallEur: 0,
    search: async (query, { maxResults, signal: parent }): Promise<WebSearchResult> => {
      requireSearchActive(parent);
      const controller = new AbortController();
      const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        // La API no admite "cuantos resultados": pagina con `page` y devuelve
        // su tanda; recortamos en cliente al maxResults pedido.
        const params = new URLSearchParams({
          query,
          language: 'es',
          location: 'ES',
        });
        const res = await httpGet(`${opts.searchUrl ?? TINYFISH_SEARCH_URL}?${params}`, {
          headers,
          signal,
          // redirect: 'manual' es parte de la seguridad, no una optimizacion:
          // Node NO quita cabeceras custom en redirects cross-origin, y un
          // 302/307 de la API reenviaria X-API-Key a otro host. Un 3xx aqui es
          // error (abajo, status !== 200), nunca se sigue.
          redirect: 'manual',
        });
        requireSearchActive(signal);
        if (res.status !== 200) throw new WebSearchHttpError('tinyfish', res.status);
        const body = await res.text();
        requireSearchActive(signal);
        const parsed = JSON.parse(body) as {
          results?: Array<{ title?: string; url?: string; snippet?: string; site_name?: string }>;
        };
        const items: WebSearchItem[] = (parsed.results ?? [])
          .filter((r) => r.title && r.url)
          .slice(0, maxResults)
          .map((r) => ({
            title: r.title as string,
            url: r.url as string,
            snippet: r.snippet ?? '',
            siteName: r.site_name,
          }));
        return {
          items,
          chars: items.reduce((s, i) => s + i.title.length + i.snippet.length, 0),
        };
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    },
    fetch: async (url, { maxChars, signal: parent }): Promise<WebFetchResult> => {
      requireFetchActive(parent);
      // Puerta SSRF tambien AQUI, no solo en la tool: este backend lo puede
      // invocar cualquier consumidor (el benchmark lo hace directo) y una URL
      // que el fetch directo rechazaria no debe colarse por la via remota.
      // Limite honesto: cubrimos la URL inicial; los redirects remotos los
      // valida TinyFish en su lado (invalid_url / invalid_redirect_url en su
      // API), no nosotros.
      if (!(await validateUrl(url))) {
        throw new Error(`me niego a leer ${url}: solo URLs http(s) publicas`);
      }
      requireFetchActive(parent);
      const controller = new AbortController();
      const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await httpPost(opts.fetchUrl ?? TINYFISH_FETCH_URL, {
          headers: { ...headers, 'Content-Type': 'application/json' },
          // ttl: 0 = pedir lectura en vivo. Sin ttl la API acepta CUALQUIER entrada
          // de su cache. Residuo declarado por su contrato: aun con 0 puede
          // servir cache si el Cache-Control del origen la cubre (max-age) o
          // el host esta en su allowlist "never-expire"; eso es frescura
          // declarada por el propio origen, no una pagina vieja cualquiera.
          body: JSON.stringify({ urls: [url], format: 'markdown', ttl: 0 }),
          signal,
          // Misma razon que en search: la clave no sigue redirects.
          redirect: 'manual',
        });
        requireFetchActive(signal);
        if (res.status !== 200) {
          throw new Error(`tinyfish fetch HTTP ${res.status}`);
        }
        const body = await res.text();
        requireFetchActive(signal);
        const parsed = JSON.parse(body) as {
          results?: Array<{ url?: string; status?: number; content?: unknown; text?: unknown }>;
          errors?: Array<{ url?: string; error?: string }>;
        };
        const first = parsed.results?.[0];
        // El contrato es `text` (string en markdown/html, objeto en json);
        // `content` se acepta por tolerancia. Null = extraccion fallida.
        const raw = first?.text ?? first?.content ?? '';
        const content = typeof raw === 'string' ? raw : JSON.stringify(raw);
        if (!content) {
          const code = parsed.errors?.[0]?.error ?? 'sin contenido';
          throw new Error(`tinyfish fetch: ${code}`);
        }
        const truncated = content.length > maxChars;
        const text = truncated
          ? `${sliceSafe(content, maxChars)}\n\n[truncated at ${maxChars} chars]`
          : content;
        return { text, chars: content.length, status: first?.status };
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    },
  };
}

const DDG_HTML_URL = 'https://html.duckduckgo.com/html/';

/** Tope de bytes descargados ANTES de parsear en el transporte público. */
export const PUBLIC_SEARCH_MAX_BYTES = 128 * 1024;

async function readPublicSearchHtml(
  body: ReadableStream<Uint8Array> | null | undefined,
  signal: AbortSignal,
): Promise<string> {
  if (!body) throw new Error('No se pudo leer la respuesta pública como flujo acotado.');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let cancellation: Promise<void> | undefined;
  const cancel = () => {
    cancellation ??= reader.cancel().catch(() => undefined);
    return cancellation;
  };
  const onAbort = () => {
    void cancel();
  };
  signal.addEventListener('abort', onAbort, { once: true });
  let bytes = 0;
  let html = '';
  try {
    requireFetchActive(signal);
    for (;;) {
      const { done, value } = await reader.read();
      requireFetchActive(signal);
      if (done) return html + decoder.decode();
      bytes += value.byteLength;
      if (bytes > PUBLIC_SEARCH_MAX_BYTES) {
        throw new Error('La respuesta pública supera el máximo de descarga.');
      }
      html += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    await cancel();
    reader.releaseLock();
  }
}

export function createDuckDuckGoBackend(
  opts: { httpGet?: HttpGet; timeoutMs?: number; publicOnly?: true } = {},
): WebBackend {
  const httpGet = opts.httpGet ?? defaultGet;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  return {
    id: 'ddg',
    ops: ['search'],
    costPerCallEur: 0,
    search: async (query, { maxResults, signal: parent }): Promise<WebSearchResult> => {
      requireFetchActive(parent);
      const controller = new AbortController();
      const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const params = new URLSearchParams({ q: query, kl: 'es-es' });
        const res = await httpGet(`${DDG_HTML_URL}?${params}`, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
            'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
          },

          signal,
          ...(opts.publicOnly ? { redirect: 'manual', credentials: 'omit' } : {}),
        });
        if (res.status !== 200) {
          if (opts.publicOnly) await res.body?.cancel().catch(() => undefined);
          requireFetchActive(signal);
          throw new WebSearchHttpError('ddg', res.status);
        }
        const html = opts.publicOnly
          ? await readPublicSearchHtml(res.body, signal)
          : await res.text();
        requireFetchActive(signal);
        const items = parseDuckDuckGoHtml(html).slice(0, maxResults);
        requireFetchActive(signal);
        return {
          items,
          chars: items.reduce((s, i) => s + i.title.length + i.snippet.length, 0),
        };
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    },
  };
}

/** Parser del HTML de duckduckgo.com/html: enlaces result__a + snippets result__snippet. */
export function parseDuckDuckGoHtml(html: string): WebSearchItem[] {
  const items: WebSearchItem[] = [];
  const blocks = html.split(/<div[^>]*class="[^"]*result[^"]*results_links[^"]*"/i).slice(1);
  for (const block of blocks) {
    const linkMatch =
      /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!linkMatch) continue;
    const rawHref = linkMatch[1] ?? '';
    const uddg = /[?&]uddg=([^&]+)/.exec(rawHref);
    let url = rawHref;
    if (uddg?.[1]) {
      // Un solo resultado con un % mal formado lanzaba URIError y tiraba la búsqueda entera.
      try {
        url = decodeURIComponent(uddg[1]);
      } catch {
        continue;
      }
    }
    if (!/^https?:\/\//i.test(url)) continue;
    const title = stripTags(linkMatch[2] ?? '');
    const snippetMatch = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(
      block,
    );
    const snippet = stripTags(snippetMatch?.[1] ?? '');
    items.push({ title, url, snippet });
  }
  return items;
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}
