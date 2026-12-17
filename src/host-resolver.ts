import { lookup as dnsLookup } from 'node:dns/promises';

/**
 * Resolver DNS de la puerta SSRF, en su propio módulo sin dependencias:
 * lo comparten fetch (tools/fetch.ts) y el proxy guardián del navegador
 * (browser/guard-proxy.ts), y el setup de la suite lo importa en cada
 * fichero de test sin arrastrar medio src/.
 */

export type HostResolver = (host: string) => Promise<string[]>;

const realResolver: HostResolver = async (host) =>
  (await dnsLookup(host, { all: true })).map((a) => a.address);

let resolverOverride: HostResolver | null = null;

/**
 * Solo para tests: sustituye el resolver DNS por defecto de la puerta SSRF.
 * La suite no puede depender del DNS real: tras un proxy de salida con DNS
 * sintético, todo nombre público resuelve a 198.18.0.0/15 (privado) y la
 * puerta rechazaba ejemplo.es o github.com como «dirección privada» en 25
 * tests que ya simulan la red. Ningún código de producción lo llama;
 * devuelve la función de restauración.
 */
export function setHostResolverForTests(resolver: HostResolver | null): () => void {
  const previous = resolverOverride;
  resolverOverride = resolver;
  return () => {
    resolverOverride = previous;
  };
}

/** Resolver vigente: el de tests si está puesto, si no el DNS real. */
export function defaultHostResolver(): HostResolver {
  return resolverOverride ?? realResolver;
}
