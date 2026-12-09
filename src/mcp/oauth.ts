/**
 * OAuth 2.1 para servidores MCP remotos (HTTP): el dueño autoriza una vez y
 * Asistenta renueva el acceso sola.
 *
 * Flujo (especificación de autorización de MCP):
 *  1. Un servidor responde 401. Se descubre el servidor de autorización:
 *     metadatos del recurso protegido (RFC 9728) y del servidor (RFC 8414).
 *  2. Registro dinámico del cliente (RFC 7591), o un `mcp:<nombre>:clientId`
 *     guardado a mano si el servidor no lo admite.
 *  3. Código de autorización con PKCE S256 y redirección a 127.0.0.1 en un
 *     puerto libre (RFC 8252), con `state` y el parámetro `resource` (RFC 8707).
 *  4. Los tokens van a la bóveda: `mcp:<nombre>:token` (acceso, el mismo sitio
 *     que un token fijo), `mcp:<nombre>:refresh` y `mcp:<nombre>:oauth` (JSON
 *     con cliente y endpoints). Nada de esto sale en logs ni en errores.
 *
 * Seguridad: todos los endpoints deben ser https (o http a localhost), no se
 * siguen redirecciones, las respuestas tienen tope de tamaño y plazo, y se
 * exige PKCE S256 si el servidor anuncia sus métodos.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createServer } from '../node-http.js';
import { checkMcpUrl } from './http-client.js';

export interface McpOAuthVault {
  get: (key: string) => Promise<string | null | undefined>;
  set: (key: string, value: string) => Promise<void>;
  delete: (key: string) => Promise<unknown>;
}

export const mcpKeys = (name: string) => ({
  token: `mcp:${name}:token`,
  refresh: `mcp:${name}:refresh`,
  oauth: `mcp:${name}:oauth`,
  clientId: `mcp:${name}:clientId`,
});

export interface McpOAuthMeta {
  clientId: string;
  clientSecret?: string;
  tokenEndpoint: string;
  /** URL canónica del servidor MCP (parámetro `resource`). */
  resource: string;
}

export interface AuthServerInfo {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
}

const HTTP_TIMEOUT_MS = 15_000;
const MAX_BODY = 1024 * 1024;

type FetchFn = typeof fetch;

/** Misma URL ignorando una barra final y el fragmento (comparación de identificadores). */
function sameId(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const norm = (x: string) => {
    try {
      const u = new URL(x);
      u.hash = '';
      return u.toString().replace(/\/$/, '');
    } catch {
      return x;
    }
  };
  return norm(a) === norm(b);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const b64url = (buf: Buffer) => buf.toString('base64url');

export function pkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(48));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

function normalizeHostname(hostname: string): string {
  const lower = hostname.trim().toLowerCase().replace(/\.$/, '');
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const nums = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] as const;
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function mappedIpv4Octets(host: string): [number, number, number, number] | null {
  if (!host.startsWith('::ffff:')) return null;
  const tail = host.slice('::ffff:'.length);
  const dotted = parseIpv4Octets(tail);
  if (dotted) return dotted;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (!hex?.[1] || !hex[2]) return null;
  const hi = Number.parseInt(hex[1], 16);
  const lo = Number.parseInt(hex[2], 16);
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

/** ¿El host apunta a loopback (`localhost`, `127.0.0.0/8`, `::1`, `::ffff:127.*`)? */
export function isLoopbackHostname(hostname: string): boolean {
  const h = normalizeHostname(hostname);
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0:0:0:0:0:0:0:1') {
    return true;
  }
  const v4 = parseIpv4Octets(h) ?? mappedIpv4Octets(h);
  return v4 !== null && v4[0] === 127;
}

/** ¿El host es loopback, red privada (RFC1918/CGNAT/ULA), link-local (metadatos cloud) o 0.0.0.0? */
export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = normalizeHostname(hostname);
  if (!h) return true;
  if (isLoopbackHostname(h)) return true;
  if (h === '::' || h === '0:0:0:0:0:0:0:0') return true;
  if (h.endsWith('.local') || h.endsWith('.internal')) return true;
  const v4 = parseIpv4Octets(h) ?? mappedIpv4Octets(h);
  if (v4) {
    const [a, b] = v4;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  // IPv6 link-local (fe80::/10) y unique-local (fc00::/7)
  if (/^(?:fe[89ab][0-9a-f]?|f[cd][0-9a-f]{2}):/i.test(h)) return true;
  return false;
}

/**
 * Una URL de endpoint solo vale si pasa la misma regla que el servidor MCP y
 * además no apunta a redes privadas ni loopback (salvo que el propio servidor
 * MCP sea loopback y el destino también sea loopback).
 */
function okUrl(raw: unknown, what: string, allowLoopback = false): string {
  const u = typeof raw === 'string' ? checkMcpUrl(raw) : null;
  if (!u) throw new Error(`OAuth: ${what} no permitido (https, o http solo a localhost).`);
  if (isPrivateOrLoopbackHost(u.hostname)) {
    if (!(allowLoopback && isLoopbackHostname(u.hostname))) {
      throw new Error(`OAuth: ${what} apunta a una dirección privada o local no permitida.`);
    }
  }
  return u.toString();
}

async function readJson(res: Response): Promise<unknown> {
  const reader = res.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY) {
      await reader.cancel();
      throw new Error('OAuth: respuesta demasiado grande.');
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

async function call(
  f: FetchFn,
  url: string,
  init: RequestInit = {},
): Promise<{ status: number; json: unknown; headers: Headers }> {
  const res = await f(url, {
    ...init,
    redirect: 'manual',
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    throw new Error('OAuth: el servidor intentó redirigir; no se sigue.');
  }
  return { status: res.status, json: await readJson(res), headers: res.headers };
}

/** `resource_metadata="…"` de la cabecera WWW-Authenticate de un 401. */
export function resourceMetadataFromHeader(header: string | null | undefined): string | undefined {
  const m = /resource_metadata="([^"]+)"/i.exec(header ?? '');
  return m?.[1];
}

/** Descubre el servidor de autorización de un servidor MCP. */
export async function discoverAuthServer(
  serverUrl: string,
  wwwAuthenticate: string | null | undefined,
  f: FetchFn = fetch,
): Promise<AuthServerInfo> {
  const server = new URL(serverUrl);
  const allowLoopback = isLoopbackHostname(server.hostname);
  const origin = server.origin;
  const candidates: string[] = [];
  const hinted = resourceMetadataFromHeader(wwwAuthenticate);
  // La pista del servidor solo vale si es del mismo origen que él.
  if (hinted) {
    try {
      if (new URL(hinted).origin === origin) candidates.push(hinted);
    } catch {}
  }
  const path = server.pathname.replace(/\/$/, '');
  if (path) candidates.push(`${origin}/.well-known/oauth-protected-resource${path}`);
  candidates.push(`${origin}/.well-known/oauth-protected-resource`);
  let issuer: string | undefined;
  for (const c of candidates) {
    const r = await call(f, okUrl(c, 'metadatos del recurso', allowLoopback)).catch(
      () => undefined,
    );
    if (r?.status === 200 && isRecord(r.json) && Array.isArray(r.json.authorization_servers)) {
      // RFC 9728 §3.3: el `resource` de los metadatos debe ser el recurso consultado;
      // si no, esos metadatos son de otro recurso (mix-up) y no se usan.
      if (!sameId(r.json.resource, serverUrl)) {
        throw new Error(
          'OAuth: los metadatos del recurso no corresponden a este servidor (campo resource); no continúo.',
        );
      }
      const first = r.json.authorization_servers.find((x) => typeof x === 'string');
      if (typeof first === 'string') {
        issuer = okUrl(first, 'servidor de autorización', allowLoopback);
        break;
      }
    }
  }
  // Sin metadatos del recurso, la especificación manda usar el propio origen.
  issuer ??= okUrl(origin, 'servidor de autorización', allowLoopback);
  const iss = new URL(issuer);
  const ipath = iss.pathname.replace(/\/$/, '');
  const metaUrls = [
    `${iss.origin}/.well-known/oauth-authorization-server${ipath}`,
    `${iss.origin}/.well-known/openid-configuration${ipath}`,
  ];
  for (const u of metaUrls) {
    const r = await call(f, okUrl(u, 'metadatos del servidor', allowLoopback)).catch(
      () => undefined,
    );
    if (r?.status !== 200 || !isRecord(r.json)) continue;
    const j = r.json;
    // RFC 8414 §3.3: el `issuer` devuelto debe ser idéntico al que originó la URL.
    if (!sameId(j.issuer, issuer)) {
      throw new Error(
        'OAuth: el issuer de los metadatos del servidor no coincide con el esperado; no continúo.',
      );
    }
    const methods = j.code_challenge_methods_supported;
    if (Array.isArray(methods) && !methods.includes('S256')) {
      throw new Error('OAuth: el servidor no admite PKCE S256; no lo uso.');
    }
    return {
      authorizationEndpoint: okUrl(
        j.authorization_endpoint,
        'authorization_endpoint',
        allowLoopback,
      ),
      tokenEndpoint: okUrl(j.token_endpoint, 'token_endpoint', allowLoopback),
      ...(typeof j.registration_endpoint === 'string'
        ? {
            registrationEndpoint: okUrl(
              j.registration_endpoint,
              'registration_endpoint',
              allowLoopback,
            ),
          }
        : {}),
    };
  }
  // Servidores sin metadatos: los endpoints por defecto de la especificación 2025-03-26.
  return {
    authorizationEndpoint: okUrl(`${iss.origin}/authorize`, 'authorize', allowLoopback),
    tokenEndpoint: okUrl(`${iss.origin}/token`, 'token', allowLoopback),
    registrationEndpoint: okUrl(`${iss.origin}/register`, 'register', allowLoopback),
  };
}

export async function registerClient(
  endpoint: string,
  redirectUri: string,
  f: FetchFn = fetch,
): Promise<{ clientId: string; clientSecret?: string }> {
  const r = await call(f, endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'Asistenta',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  if ((r.status !== 200 && r.status !== 201) || !isRecord(r.json)) {
    throw new Error(`OAuth: el registro del cliente falló (HTTP ${r.status}).`);
  }
  const id = r.json.client_id;
  if (typeof id !== 'string' || !id) throw new Error('OAuth: el registro no devolvió client_id.');
  const secret = r.json.client_secret;
  return {
    clientId: id,
    ...(typeof secret === 'string' && secret ? { clientSecret: secret } : {}),
  };
}

interface TokenReply {
  access: string;
  refresh?: string;
}

async function tokenCall(
  f: FetchFn,
  meta: McpOAuthMeta,
  params: Record<string, string>,
): Promise<{ status: number; error?: string; tokens?: TokenReply }> {
  const body = new URLSearchParams({
    ...params,
    client_id: meta.clientId,
    resource: meta.resource,
    ...(meta.clientSecret ? { client_secret: meta.clientSecret } : {}),
  });
  const r = await call(f, meta.tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: body.toString(),
  });
  const j = isRecord(r.json) ? r.json : {};
  if (r.status === 200 && typeof j.access_token === 'string' && j.access_token) {
    return {
      status: 200,
      tokens: {
        access: j.access_token,
        ...(typeof j.refresh_token === 'string' && j.refresh_token
          ? { refresh: j.refresh_token }
          : {}),
      },
    };
  }
  return { status: r.status, ...(typeof j.error === 'string' ? { error: j.error } : {}) };
}

export const NEEDS_CONNECT = (name: string) =>
  `El servidor MCP "${name}" necesita que lo autorices: escribe «pa mcp conectar ${name}» en el PC.`;

/**
 * Renueva el token de acceso con el refresh token guardado. Devuelve el token
 * nuevo, o undefined si no hay refresh token. Si el servidor lo rechaza
 * (`invalid_grant`) borra los tokens y pide volver a conectar.
 */
export async function refreshMcpToken(
  name: string,
  vault: McpOAuthVault,
  f: FetchFn = fetch,
): Promise<string | undefined> {
  const keys = mcpKeys(name);
  const refresh = (await vault.get(keys.refresh))?.trim();
  const rawMeta = await vault.get(keys.oauth);
  if (!refresh || !rawMeta) return undefined;
  let meta: McpOAuthMeta;
  try {
    const parsed: unknown = JSON.parse(rawMeta);
    if (
      !isRecord(parsed) ||
      typeof parsed.clientId !== 'string' ||
      typeof parsed.tokenEndpoint !== 'string' ||
      typeof parsed.resource !== 'string'
    ) {
      return undefined;
    }
    const allowLoopback = isLoopbackHostname(new URL(parsed.resource).hostname);
    meta = {
      clientId: parsed.clientId,
      tokenEndpoint: okUrl(parsed.tokenEndpoint, 'token_endpoint', allowLoopback),
      resource: parsed.resource,
      ...(typeof parsed.clientSecret === 'string' ? { clientSecret: parsed.clientSecret } : {}),
    };
  } catch {
    return undefined;
  }
  const r = await tokenCall(f, meta, { grant_type: 'refresh_token', refresh_token: refresh });
  if (!r.tokens) {
    if (r.error === 'invalid_grant') {
      await vault.delete(keys.token);
      await vault.delete(keys.refresh);
      throw new Error(`La autorización del servidor MCP "${name}" caducó. ${NEEDS_CONNECT(name)}`);
    }
    throw new Error(`No se pudo renovar el acceso al servidor MCP "${name}" (HTTP ${r.status}).`);
  }
  await vault.set(keys.token, r.tokens.access);
  // Algunos servidores rotan el refresh token: el nuevo sustituye al viejo.
  if (r.tokens.refresh) await vault.set(keys.refresh, r.tokens.refresh);
  return r.tokens.access;
}

export interface ConnectOptions {
  name: string;
  url: string;
  vault: McpOAuthVault;
  /** Recibe el enlace de consentimiento (se imprime o se abre en el navegador). */
  onUrl: (url: string) => void;
  fetch?: FetchFn;
  timeoutMs?: number;
}

/** Autoriza un servidor MCP remoto y guarda los tokens. */
export async function connectMcpOAuth(o: ConnectOptions): Promise<void> {
  const f = o.fetch ?? fetch;
  const keys = mcpKeys(o.name);
  const parsedServer = checkMcpUrl(o.url);
  const serverUrl = okUrl(
    o.url,
    'URL del servidor',
    parsedServer ? isLoopbackHostname(parsedServer.hostname) : false,
  );
  // Un POST sin credenciales saca la pista WWW-Authenticate del servidor.
  const probe = await call(f, serverUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'ping' }),
  }).catch(() => undefined);
  if (probe && probe.status !== 401 && probe.status !== 403 && probe.status < 400) {
    throw new Error(`El servidor MCP "${o.name}" no pide autorización.`);
  }
  const info = await discoverAuthServer(serverUrl, probe?.headers.get('www-authenticate'), f);

  const { verifier, challenge } = pkce();
  const state = b64url(randomBytes(16));
  let finish!: (code: string) => void;
  let fail!: (e: Error) => void;
  const codePromise = new Promise<string>((res, rej) => {
    finish = res;
    fail = rej;
  });
  codePromise.catch(() => {});
  const server = createServer((req, res) => {
    let u: URL;
    try {
      u = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (u.pathname !== '/callback') {
      res.writeHead(404).end();
      return;
    }
    const reply = (ok: boolean, text: string) => {
      res.writeHead(ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8"><p style="font:18px sans-serif">${text}</p>`);
    };
    if (u.searchParams.get('state') !== state) {
      reply(false, 'Enlace no válido. Vuelve a escribir «pa mcp conectar» en el PC.');
      return;
    }
    const code = u.searchParams.get('code');
    if (!code) {
      reply(false, 'No se ha dado permiso. Puedes cerrar esta pestaña.');
      fail(new Error('No se ha dado permiso al servidor MCP.'));
      return;
    }
    reply(true, 'Listo, servidor conectado. Ya puedes cerrar esta pestaña.');
    finish(code);
  });
  const timer = setTimeout(
    () => fail(new Error('Ha caducado el enlace de autorización (5 min). Pide otro.')),
    o.timeoutMs ?? 300_000,
  );
  timer.unref?.();
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  try {
    const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
    let client: { clientId: string; clientSecret?: string };
    if (info.registrationEndpoint) {
      client = await registerClient(info.registrationEndpoint, redirectUri, f);
    } else {
      const manual = (await o.vault.get(keys.clientId))?.trim();
      if (!manual) {
        throw new Error(
          `El servidor MCP "${o.name}" no admite registro automático: guarda el client_id en ${keys.clientId}.`,
        );
      }
      client = { clientId: manual };
    }
    const meta: McpOAuthMeta = {
      clientId: client.clientId,
      tokenEndpoint: info.tokenEndpoint,
      resource: serverUrl,
      ...(client.clientSecret ? { clientSecret: client.clientSecret } : {}),
    };
    const auth = new URL(info.authorizationEndpoint);
    for (const [k, v] of Object.entries({
      response_type: 'code',
      client_id: meta.clientId,
      redirect_uri: redirectUri,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: serverUrl,
    })) {
      auth.searchParams.set(k, v);
    }
    o.onUrl(auth.toString());
    const code = await codePromise;
    const r = await tokenCall(f, meta, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    if (!r.tokens)
      throw new Error(`El servidor MCP "${o.name}" no ha dado acceso (HTTP ${r.status}).`);
    await o.vault.set(keys.oauth, JSON.stringify(meta));
    await o.vault.set(keys.token, r.tokens.access);
    if (r.tokens.refresh) await o.vault.set(keys.refresh, r.tokens.refresh);
    else await o.vault.delete(keys.refresh);
  } finally {
    clearTimeout(timer);
    server.close();
  }
}
