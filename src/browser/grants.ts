/**
 * Solo un «Siempre» explícito del navegador se guarda, por host exacto e hilo.
 * grants.json no distinguía modalidades. No se modifica ni se usa como prueba
 * de un permiso permanente; los síes nuevos viven en un fichero aparte.
 */
export const DOMAIN_GRANTS_FILE = 'grants-explicitos.json';
export const DOMAIN_SESSION_MS = 90_000;

export const DOMAIN_GRANT_TTL_MS = 90 * 24 * 60 * 60_000;

export interface DomainGrant {
  scope: 'always';
  origin: string;
  host: string;
  grantedAt: number;
  expiresAt: number;
}

const HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export function normalizeGrantHost(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/\.+$/, '');
  return HOST_RE.test(host) ? host : null;
}

export function makeGrant(
  host: string,
  now = Date.now(),
  origin = `https://${host}`,
): DomainGrant | null {
  const normalized = normalizeGrantHost(host);
  if (!normalized || !validOrigin(origin, normalized)) return null;
  return {
    origin,
    scope: 'always',
    host: normalized,
    grantedAt: now,
    expiresAt: now + DOMAIN_GRANT_TTL_MS,
  };
}

/** Origen canónico literal. Nunca quitarle una ruta o consulta a lo que escribió el dueño. */
export function isGrantOrigin(origin: string): boolean {
  try {
    const host = normalizeGrantHost(new URL(origin).hostname);
    return host !== null && validOrigin(origin, host);
  } catch {
    return false;
  }
}

function validOrigin(origin: string, host: string): boolean {
  try {
    const url = new URL(origin);
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.origin === origin &&
      normalizeGrantHost(url.hostname) === host
    );
  } catch {
    return false;
  }
}

/**
 * Lee solo decisiones permanentes explícitas. Ni textos ni filas sin modalidad.
 * Lo que no encaja se descarta: un fichero corrupto significa re-preguntar.
 * Las caducadas no vuelven.
 */
export function parseGrants(entry: unknown, now: number = Date.now()): DomainGrant[] {
  if (!Array.isArray(entry)) return [];
  const byOrigin = new Map<string, DomainGrant>();
  for (const item of entry) {
    let grant: DomainGrant | null = null;
    if (typeof item === 'object' && item !== null) {
      const rec = item as Record<string, unknown>;
      const host = typeof rec.host === 'string' ? normalizeGrantHost(rec.host) : null;
      const grantedAt = typeof rec.grantedAt === 'number' ? rec.grantedAt : Number.NaN;
      const expiresAt = typeof rec.expiresAt === 'number' ? rec.expiresAt : Number.NaN;
      if (
        rec.scope === 'always' &&
        host &&
        typeof rec.origin === 'string' &&
        validOrigin(rec.origin, host) &&
        Number.isFinite(grantedAt) &&
        grantedAt <= now &&
        Number.isFinite(expiresAt) &&
        expiresAt > grantedAt &&
        // Una caducidad absurda (fichero tocado a mano) no compra eternidad.
        expiresAt - grantedAt <= DOMAIN_GRANT_TTL_MS
      ) {
        grant = { scope: 'always', origin: rec.origin, host, grantedAt, expiresAt };
      }
    }
    if (grant && grant.expiresAt > now) byOrigin.set(grant.origin, grant);
  }
  return [...byOrigin.values()].sort((a, b) => a.host.localeCompare(b.host));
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
  for (const [key, grant] of grants) {
    if (grant.host === normalized || covers(normalized, grant.host)) {
      grants.delete(key);
      if (!removed.includes(grant.host)) removed.push(grant.host);
    }
  }
  return removed.sort();
}
