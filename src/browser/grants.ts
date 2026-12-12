/**
 * Dominios aprobados del navegador: con fecha, caducidad y revocación.
 *
 * Antes `grants.json` era `{scope: ["dominio", …]}` para siempre: un sí de hace
 * un año valía igual que uno de hoy y no había forma de verlo ni quitarlo.
 * Ahora cada concesión lleva cuándo se dio y cuándo caduca (90 días); al
 * caducar se vuelve a preguntar, que es la dirección segura. El formato viejo
 * (lista de textos) se lee y se migra: esas concesiones cuentan desde la
 * primera lectura con este código, así no se pierde ningún sí ya dado pero
 * ninguno queda eterno.
 */

export const DOMAIN_GRANT_TTL_MS = 90 * 24 * 60 * 60_000;

export interface DomainGrant {
  host: string;
  grantedAt: number;
  expiresAt: number;
}

const HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export function normalizeGrantHost(raw: string): string | null {
  const host = raw
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '')
    .replace(/^www\./, '');
  return HOST_RE.test(host) ? host : null;
}

export function makeGrant(host: string, now: number = Date.now()): DomainGrant | null {
  const normalized = normalizeGrantHost(host);
  if (!normalized) return null;
  return { host: normalized, grantedAt: now, expiresAt: now + DOMAIN_GRANT_TTL_MS };
}

/**
 * Lee la entrada de un ámbito de `grants.json` (formato nuevo u viejo).
 * Lo que no encaja se descarta: un fichero corrupto significa re-preguntar.
 * Las caducadas no vuelven.
 */
export function parseGrants(entry: unknown, now: number = Date.now()): DomainGrant[] {
  if (!Array.isArray(entry)) return [];
  const byHost = new Map<string, DomainGrant>();
  for (const item of entry) {
    let grant: DomainGrant | null = null;
    if (typeof item === 'string') {
      grant = makeGrant(item, now);
    } else if (typeof item === 'object' && item !== null) {
      const rec = item as Record<string, unknown>;
      const host = typeof rec.host === 'string' ? normalizeGrantHost(rec.host) : null;
      const grantedAt = typeof rec.grantedAt === 'number' ? rec.grantedAt : Number.NaN;
      const expiresAt = typeof rec.expiresAt === 'number' ? rec.expiresAt : Number.NaN;
      if (
        host &&
        Number.isFinite(grantedAt) &&
        Number.isFinite(expiresAt) &&
        expiresAt > grantedAt &&
        // Una caducidad absurda (fichero tocado a mano) no compra eternidad.
        expiresAt - grantedAt <= DOMAIN_GRANT_TTL_MS
      ) {
        grant = { host, grantedAt, expiresAt };
      }
    }
    if (grant && grant.expiresAt > now) byHost.set(grant.host, grant);
  }
  return [...byHost.values()].sort((a, b) => a.host.localeCompare(b.host));
}

/** Quita las caducadas de un mapa vivo; devuelve si cambió algo. */
export function pruneGrants(grants: Map<string, DomainGrant>, now: number = Date.now()): boolean {
  let changed = false;
  for (const [host, grant] of grants) {
    if (grant.expiresAt <= now) {
      grants.delete(host);
      changed = true;
    }
  }
  return changed;
}

/**
 * Revoca `host` y todo lo que ese sí cubría (subdominios concedidos aparte):
 * quitar «ejemplo.es» y que siga valiendo «cuenta.ejemplo.es» sería una
 * revocación de mentira. Devuelve los dominios quitados.
 */
export function revokeGrant(
  grants: Map<string, DomainGrant>,
  host: string,
  covers: (domain: string, host: string) => boolean,
): string[] {
  const normalized = normalizeGrantHost(host);
  if (!normalized) return [];
  const removed: string[] = [];
  for (const granted of [...grants.keys()]) {
    if (granted === normalized || covers(normalized, granted)) {
      grants.delete(granted);
      removed.push(granted);
    }
  }
  return removed.sort();
}
