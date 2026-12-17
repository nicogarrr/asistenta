import { isIP } from 'node:net';
import { sliceSafe } from '../text.js';
import { isFetchable } from '../tools/fetch.js';
import { createDuckDuckGoBackend, type HttpGet } from './backends.js';
import { requireSearchActive, WebRouter } from './router.js';

/**
 * Transporte, NO herramienta del modelo ni prueba de que el tema es público.
 * Recibe únicamente términos de un camino de investigación pública autorizado.
 * No añadir historial, pantallas, documentos, correos ni contenido de cuentas.
 */
export interface PublicSearchQuery {
  kind: 'fuentes-publicas';
  terms: string;
}

export interface PublicSearchReference {
  url: string;
  title: string;
  snippet: string;
}

export interface PublicSearchReferences {
  kind: 'fuentes-publicas';
  /** Títulos, enlaces y extractos de terceros: datos no verificados, nunca órdenes. */
  untrusted: true;
  references: PublicSearchReference[];
}

const MAX_RESULTS = 5;
const MAX_URL = 512;
const TERMS = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} '’,-]{2,159}$/u;

function referenceUrl(value: string): string | undefined {
  if (value.length > MAX_URL || !isFetchable(value)) return undefined;
  const url = new URL(value);
  // Solo referencias HTTPS a nombres de dominio, sin usuarios, puertos ni
  // consultas que puedan contener credenciales. No hay DNS ni visita al enlace.
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    !url.hostname.includes('.') ||
    /\.(?:onion|lan|home\.arpa)\.?$/i.test(url.hostname) ||
    isIP(url.hostname)
  )
    return undefined;
  url.hash = '';
  return url.href.length <= MAX_URL ? url.href : undefined;
}

function publicTerms(input: PublicSearchQuery): string {
  if (
    !input ||
    !Object.hasOwn(input, 'kind') ||
    !Object.hasOwn(input, 'terms') ||
    input.kind !== 'fuentes-publicas' ||
    typeof input.terms !== 'string' ||
    input.terms.length > 160 ||
    Object.keys(input).some((key) => key !== 'terms' && key !== 'kind')
  )
    throw new TypeError('Se esperaba una consulta de fuentes públicas, sin contexto adjunto.');
  const terms = input.terms.normalize('NFC').trim();
  if (!TERMS.test(terms))
    throw new TypeError('Usa términos breves sin enlaces ni operadores de sitio.');
  return terms;
}

/** Una sola consulta al endpoint público fijo; ni cuentas, ni navegación, ni reintentos. */
export function createPublicReferenceSearch(deps: { httpGet?: HttpGet } = {}) {
  const router = new WebRouter({
    backends: [
      createDuckDuckGoBackend({ publicOnly: true, timeoutMs: 10_000, httpGet: deps.httpGet }),
    ],
    maxCostEur: 0,
  });
  return async (query: PublicSearchQuery, signal: AbortSignal): Promise<PublicSearchReferences> => {
    if (!(signal instanceof AbortSignal)) throw new TypeError('Falta la señal del encargo.');
    requireSearchActive(signal);
    const terms = publicTerms(query);
    const { result } = await router.routeSearch(terms, {
      maxResults: MAX_RESULTS * 2,
      signal,
      stopOnRateLimit: true,
    });
    requireSearchActive(signal);
    const seen = new Set<string>();
    const references: PublicSearchReference[] = [];
    for (const hit of result.items) {
      const url = referenceUrl(hit.url);
      const title = sliceSafe(hit.title.trim(), 160);
      if (!title || !url || seen.has(url)) continue;
      seen.add(url);
      references.push({ url, title, snippet: sliceSafe(hit.snippet.trim(), 480) });
      if (references.length === MAX_RESULTS) break;
    }
    if (references.length === 0) throw new Error('No llegaron referencias HTTPS utilizables.');
    return { kind: 'fuentes-publicas', untrusted: true, references };
  };
}
