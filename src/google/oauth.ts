/**
 * Conexión con la cuenta de Google del dueño (OAuth 2.0 para apps instaladas).
 *
 * Gratis y sin claves de terceros: el dueño crea una vez su propio cliente OAuth
 * («App de escritorio») en Google Cloud y Asistenta usa el flujo con PKCE (S256) y
 * redirección a 127.0.0.1 en un puerto libre (RFC 8252). El id/secreto del cliente y el
 * refresh token viven en la bóveda; el access token solo en memoria. Nada de esto se
 * escribe en el log ni sale a ningún sitio que no sea Google.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { avisarConexionCaida } from '../conexion-caida.js';
import { createServer } from '../node-http.js';

export const GOOGLE_KEYS = {
  clientId: 'google:clientId',
  clientSecret: 'google:clientSecret',
  refreshToken: 'google:refreshToken',
  scopes: 'google:scopes',
} as const;

const CAL = 'https://www.googleapis.com/auth/calendar';
export const GOOGLE_SCOPES = {
  calendar: [`${CAL}.readonly`],
  /** Crear, mover y borrar eventos (cada cambio pide aprobación en el chat). */
  calendarWrite: [`${CAL}.events`],
  contacts: ['https://www.googleapis.com/auth/contacts.readonly'],
  drive: ['https://www.googleapis.com/auth/drive.readonly'],
  gmailRead: ['https://www.googleapis.com/auth/gmail.readonly'],
} as const;
/** Paquete histórico de /google en Telegram. La CLI elige funciones explícitas. */
export const DEFAULT_SCOPES: string[] = [
  ...GOOGLE_SCOPES.calendar,
  ...GOOGLE_SCOPES.calendarWrite,
  ...GOOGLE_SCOPES.contacts,
  ...GOOGLE_SCOPES.drive,
];

/** Permiso de Google que pide cada función, para decir cuál falta. */
export type GooglePermiso = 'calendar' | 'calendarWrite' | 'contacts' | 'drive' | 'gmail';
export const PERMISO_TEXTO: Record<GooglePermiso, string> = {
  calendar: 'leer tu Google Calendar',
  calendarWrite: 'apuntar, mover y borrar eventos en tu Google Calendar',
  contacts: 'buscar en tus contactos de Google',
  drive: 'buscar y leer tus archivos de Google Drive',
  // Solo lo usa el marco de conectores tras PA_CONECTORES_OAUTH=1 (src/conexiones/oauth-marco.ts):
  // NO entra en DEFAULT_SCOPES, así que conectar Google como hasta ahora no pide Gmail.
  gmail: 'leer tu Gmail (solo lectura, por API)',
};

/** ¿Los permisos concedidos cubren esta función? */
export function tienePermiso(granted: readonly string[], p: GooglePermiso): boolean {
  // Escribir eventos también deja leerlos.
  if (p === 'calendar' && GOOGLE_SCOPES.calendarWrite.every((s) => granted.includes(s)))
    return true;
  const scopes = p === 'gmail' ? GOOGLE_SCOPES.gmailRead : GOOGLE_SCOPES[p];
  return scopes.every((s) => granted.includes(s));
}

/** Frase para cuando falta un permiso: el siguiente paso, sin jerga. */
export function faltaPermiso(p: GooglePermiso, marco = false): string {
  if (p === 'gmail') {
    // Consentimiento por función del marco de conectores: solo la casilla de Gmail.
    return 'Para leer tu Gmail (solo lectura, por API) necesito tu permiso de Google (una vez). En el PC, con PA_CONECTORES_OAUTH=1: pa conexiones oauth conectar gmail, y acepta solo la casilla de Gmail. Pasos en docs/conectores-oauth.md.';
  }
  if (marco && (p === 'calendar' || p === 'drive')) {
    // Por el marco de conectores el consentimiento es por función: solo la
    // casilla readonly de ese conector, no «todas las casillas» de /google.
    const id = p === 'calendar' ? 'calendario' : 'drive';
    const nombre = p === 'calendar' ? 'Google Calendar' : 'Google Drive';
    return `Para ${PERMISO_TEXTO[p]} (solo lectura, por el marco de conectores) necesito tu permiso de Google (una vez). En el PC, con PA_CONECTORES_OAUTH=1: pa conexiones oauth conectar ${id}, y acepta solo la casilla de ${nombre}. Pasos en docs/conectores-oauth.md.`;
  }
  return `Para ${PERMISO_TEXTO[p]} necesito que vuelvas a darle permiso a Google (una vez). Escribe /google conectar estando en el PC y acepta todas las casillas.`;
}

/** Nombres aceptados por la CLI. Gmail solo se autoriza desde el marco de lectura. */
export const CLI_GOOGLE = {
  calendario: { scope: GOOGLE_SCOPES.calendar[0], nombre: 'leer el calendario' },
  'editar-calendario': {
    scope: GOOGLE_SCOPES.calendarWrite[0],
    nombre: 'crear, mover y borrar eventos',
  },
  contactos: { scope: GOOGLE_SCOPES.contacts[0], nombre: 'buscar contactos' },
  drive: { scope: GOOGLE_SCOPES.drive[0], nombre: 'buscar y leer archivos de Drive' },
  gmail: { scope: GOOGLE_SCOPES.gmailRead[0], nombre: 'leer Gmail' },
} as const;

/**
 * Un solo refresh por cuenta. Google no admite autorización incremental en
 * escritorio: no se pueden unir en local los permisos de dos tokens distintos.
 * Si faltan los anteriores, no iniciamos el flujo: que el dueño elija el conjunto.
 */
function exigirContinuidad(previos: string[], solicitados: string[], marco: boolean): void {
  if (previos.length && previos.every((s) => solicitados.includes(s))) return;
  const todos = new Set([...previos, ...solicitados]);
  const ids = [...todos].map(
    (scope) => Object.entries(CLI_GOOGLE).find(([, v]) => v.scope === scope)?.[0],
  );
  const soloLectura = marco || ids.includes('gmail');
  const aviso = 'No he cambiado tu conexión ni sus permisos.';
  if (
    !previos.length ||
    ids.includes(undefined) ||
    (soloLectura && ids.some((id) => id === 'editar-calendario' || id === 'contactos'))
  ) {
    throw new Error(
      `${aviso} No hay una combinación segura para estos permisos. Revisa «pa google estado» y docs/google.md.`,
    );
  }
  const ruta = soloLectura ? 'pa conexiones oauth conectar' : 'pa google conectar';
  const flag = soloLectura ? ' (con PA_CONECTORES_OAUTH=1)' : '';
  throw new Error(
    `${aviso} Para conservarlos, indica todas las funciones: «${ruta} ${ids.join(' ')}»${flag}.`,
  );
}

export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

/** Únicos hosts a los que habla este módulo (y sus clientes de Calendar y Gmail). */
export const GOOGLE_HOSTS = new Set([
  'accounts.google.com',
  'oauth2.googleapis.com',
  'www.googleapis.com',
  'gmail.googleapis.com',
  'people.googleapis.com',
]);

export const NOT_CONNECTED =
  'Tu cuenta de Google no está conectada. Se conecta una vez desde el PC: abre una terminal y escribe «pa google conectar» (los pasos están en docs/google.md).';

export class GoogleNotConnectedError extends Error {
  constructor(message = NOT_CONNECTED) {
    super(message);
    this.name = 'GoogleNotConnectedError';
  }
}

export interface GoogleVault {
  get: (key: string) => Promise<string | undefined>;
  set: (key: string, value: string) => Promise<void>;
  delete: (key: string) => Promise<unknown>;
  setMany?: (values: Record<string, string>) => Promise<void>;
}

/** Las dos entradas de la CLI usan la escritura atómica ya disponible en la bóveda. */
export async function googleLocalVault(): Promise<GoogleVault> {
  const { ensureDirs } = await import('../paths.js');
  const { envSecretName, vaultDelete, vaultGet, vaultSet, vaultSetMany } = await import(
    '../vault.js'
  );
  ensureDirs();
  return {
    get: vaultGet,
    set: vaultSet,
    delete: vaultDelete,
    setMany: async (entries) => {
      // Una variable de entorno prevalece sobre el fichero: no mezclar dos pares.
      if (Object.keys(entries).some((k) => process.env[envSecretName(k)])) {
        throw new Error(
          'Google ya se configura por variables de entorno. Revisa la configuración del PC.',
        );
      }
      await vaultSetMany(entries);
    },
  };
}

export async function guardarParGoogle(vault: GoogleVault, entries: Record<string, string>) {
  try {
    if (vault.setMany) return await vault.setMany(entries);
    // Adaptadores anteriores (Telegram y dobles de prueba) sin escritura en bloque.
    for (const [k, v] of Object.entries(entries)) await vault.set(k, v);
  } catch {
    throw new Error(
      'No he podido guardar la configuración de Google. Revisa la bóveda y las variables de entorno del PC.',
    );
  }
}

export interface GoogleDeps {
  vault: GoogleVault;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** fetch que se niega a salir de los hosts oficiales de Google. */
export function googleFetch(deps: Pick<GoogleDeps, 'fetch'>, url: string, init?: RequestInit) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !GOOGLE_HOSTS.has(u.hostname)) {
    throw new Error('Destino no permitido para Google.');
  }
  return (deps.fetch ?? fetch)(url, init);
}

const b64url = (buf: Buffer) => buf.toString('base64url');

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(48));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

export function buildAuthUrl(o: {
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  challenge: string;
  porFuncion?: boolean;
}): string {
  const q = new URLSearchParams({
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    response_type: 'code',
    scope: o.scopes.join(' '),
    state: o.state,
    code_challenge: o.challenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    ...(o.porFuncion ? {} : { include_granted_scopes: 'true' }),
    prompt: 'consent',
  });
  return `${AUTH_URL}?${q}`;
}

/** Lee el JSON que Google deja descargar al crear el cliente («client_secret_….json»). */
export function parseClientJson(text: string): { clientId: string; clientSecret: string } {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!data || typeof data !== 'object') throw new Error();
  } catch {
    throw new Error('Ese fichero no es el JSON del cliente de Google.');
  }
  const d = data as Record<string, { client_id?: unknown; client_secret?: unknown }>;
  if (!d.installed && d.web) {
    throw new Error(
      'Ese JSON es de un cliente «Aplicación web» y no sirve para el flujo local: crea un cliente «App de escritorio» en Google Cloud y descarga su JSON (docs/google.md).',
    );
  }
  const c = d.installed;
  if (
    !c ||
    typeof c.client_id !== 'string' ||
    !c.client_id.trim() ||
    typeof c.client_secret !== 'string' ||
    !c.client_secret.trim()
  ) {
    throw new Error('Ese fichero no es el JSON del cliente de Google.');
  }
  return { clientId: c.client_id, clientSecret: c.client_secret };
}

async function tokenCall(deps: GoogleDeps, body: Record<string, string>) {
  const res = await googleFetch(deps, TOKEN_URL, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {}
  return { status: res.status, json };
}

export interface LoopbackFlow {
  url: string;
  /** Resuelve con los permisos concedidos cuando el refresh token ya está en la bóveda. */
  done: Promise<{ scopes: string[] }>;
  close: () => void;
}

/**
 * Abre 127.0.0.1:<puerto libre>, devuelve el enlace de consentimiento y espera la vuelta
 * de Google. Comprueba `state`, cambia el código por tokens con el verificador PKCE y
 * guarda el refresh token. Caduca a los `timeoutMs` (5 min por defecto).
 */
export async function startLoopbackFlow(
  deps: GoogleDeps,
  opts: { scopes?: string[]; timeoutMs?: number; marco?: boolean } = {},
): Promise<LoopbackFlow> {
  const clientId = await deps.vault.get(GOOGLE_KEYS.clientId);
  const clientSecret = await deps.vault.get(GOOGLE_KEYS.clientSecret);
  if (!clientId || !clientSecret) {
    throw new GoogleNotConnectedError(
      'Falta el cliente de Google. Sigue los pasos de docs/google.md y ejecuta en el PC: pa google importar <ruta del JSON>',
    );
  }
  const { verifier, challenge } = pkcePair();
  const state = b64url(randomBytes(16));
  const scopes = [...(opts.scopes ?? DEFAULT_SCOPES)];
  const porFuncion = opts.scopes !== undefined;
  const inicial = porFuncion ? await deps.vault.get(GOOGLE_KEYS.refreshToken) : undefined;
  const inicialScopes = porFuncion ? await deps.vault.get(GOOGLE_KEYS.scopes) : undefined;
  if (inicial) {
    exigirContinuidad(
      (inicialScopes ?? '').split(' ').filter(Boolean),
      scopes,
      opts.marco === true,
    );
  }
  let finish!: (v: { scopes: string[] }) => void;
  let fail!: (e: Error) => void;
  const done = new Promise<{ scopes: string[] }>((res, rej) => {
    finish = res;
    fail = rej;
  });
  done.catch(() => {});
  let redirectUri = '';
  let cerrado = false;
  let canjeando = false;
  const server = createServer((req, res) => {
    let u: URL;
    try {
      u = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      // Una línea de petición malformada no debe tumbar la conexión en curso.
      res.writeHead(400).end();
      return;
    }
    if (u.pathname !== '/') {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405, { allow: 'GET' }).end();
      return;
    }
    const reply = (ok: boolean, text: string) => {
      res.writeHead(ok ? 200 : 400, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      });
      res.end(`<!doctype html><meta charset="utf-8"><p style="font:18px sans-serif">${text}</p>`);
    };
    const recibido = Buffer.from(u.searchParams.get('state') ?? '');
    const esperado = Buffer.from(state);
    if (recibido.length !== esperado.length || !timingSafeEqual(recibido, esperado)) {
      reply(false, 'Enlace no válido. Vuelve a escribir «pa google conectar» en el PC.');
      return;
    }
    if (cerrado || canjeando) {
      reply(false, 'Este enlace ya se ha usado. Puedes cerrar esta pestaña.');
      return;
    }
    if (u.searchParams.get('error')) {
      // El dueño canceló o Google denegó: no se guarda nada y el flujo termina.
      reply(false, 'No se ha dado permiso. Puedes cerrar esta pestaña.');
      close();
      fail(new Error('No se ha dado permiso a Google.'));
      return;
    }
    const code = u.searchParams.get('code');
    if (!code) {
      reply(false, 'No se ha dado permiso. Puedes cerrar esta pestaña.');
      close();
      fail(new Error('No se ha dado permiso a Google.'));
      return;
    }
    canjeando = true;
    tokenCall(deps, {
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    })
      .catch(() => {
        throw new Error(
          'No he podido completar la autorización con Google. No he cambiado tu conexión.',
        );
      })
      .then(async ({ status, json }) => {
        const refresh = json?.refresh_token;
        if (
          status !== 200 ||
          typeof refresh !== 'string' ||
          !refresh.trim() ||
          typeof json.access_token !== 'string' ||
          !json.access_token.trim()
        )
          throw new Error('Google no ha dado acceso.');
        // RFC 6749 §5.1: solo se puede omitir si coincide con lo pedido.
        // Un campo presente pero vacío o mal formado NO equivale a omitirlo.
        const granted =
          json.scope === undefined
            ? scopes
            : typeof json.scope === 'string'
              ? json.scope.split(' ').filter(Boolean)
              : [];
        if (porFuncion) {
          if (
            !scopes.every((s) => granted.includes(s)) ||
            granted.some((s) => !scopes.includes(s))
          ) {
            throw new Error(
              'Los permisos que devolvió Google no coinciden con los elegidos. No he cambiado tu conexión.',
            );
          }
          if (
            (await deps.vault.get(GOOGLE_KEYS.refreshToken)) !== inicial ||
            (await deps.vault.get(GOOGLE_KEYS.scopes)) !== inicialScopes ||
            (await deps.vault.get(GOOGLE_KEYS.clientId)) !== clientId ||
            (await deps.vault.get(GOOGLE_KEYS.clientSecret)) !== clientSecret
          ) {
            throw new Error(
              'La conexión de Google ha cambiado mientras dabas permiso. No la he sustituido.',
            );
          }
        }
        if (cerrado) throw new Error('El enlace de Google ya no está activo.');
        await guardarParGoogle(deps.vault, {
          [GOOGLE_KEYS.refreshToken]: refresh,
          [GOOGLE_KEYS.scopes]: granted.join(' '),
        });
        reply(
          true,
          porFuncion
            ? 'Permisos guardados. Ya puedes cerrar esta pestaña.'
            : 'Listo, Google conectado. Ya puedes cerrar esta pestaña.',
        );
        finish({ scopes: granted });
      })
      .catch((err: Error) => {
        reply(false, 'No se ha podido conectar con Google. Inténtalo otra vez.');
        fail(err);
      })
      .finally(close);
  });
  const timer = setTimeout(() => {
    close();
    fail(new Error('Ha caducado el enlace de Google (5 min). Pide otro.'));
  }, opts.timeoutMs ?? 300_000);
  timer.unref?.();
  function close() {
    cerrado = true;
    clearTimeout(timer);
    server.close();
  }
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const url = buildAuthUrl({ clientId, redirectUri, scopes, state, challenge, porFuncion });
  return { url, done, close };
}

const transient = (status: number) => status === 429 || status >= 500;

/** Access tokens en memoria, renovados con el refresh token de la bóveda. */
export class GoogleAuth {
  #cache?: { token: string; until: number };
  private deps: GoogleDeps;
  constructor(deps: GoogleDeps) {
    this.deps = deps;
  }

  async connected(): Promise<boolean> {
    return Boolean(await this.deps.vault.get(GOOGLE_KEYS.refreshToken));
  }

  async scopes(): Promise<string[]> {
    return ((await this.deps.vault.get(GOOGLE_KEYS.scopes)) ?? '').split(' ').filter(Boolean);
  }

  async accessToken(): Promise<string> {
    const now = this.deps.now ?? Date.now;
    if (this.#cache && this.#cache.until > now()) return this.#cache.token;
    const refresh = await this.deps.vault.get(GOOGLE_KEYS.refreshToken);
    const clientId = await this.deps.vault.get(GOOGLE_KEYS.clientId);
    const clientSecret = await this.deps.vault.get(GOOGLE_KEYS.clientSecret);
    if (!refresh || !clientId || !clientSecret) throw new GoogleNotConnectedError();
    const sleep = this.deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    let last = 'Google no responde ahora mismo. Prueba en un rato.';
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await sleep(1000 * 2 ** (attempt - 1));
      let r: Awaited<ReturnType<typeof tokenCall>>;
      try {
        r = await tokenCall(this.deps, {
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refresh,
          grant_type: 'refresh_token',
        });
      } catch {
        last = 'No llego a Google (¿sin conexión?). Prueba en un rato.';
        continue;
      }
      const token = r.json.access_token;
      if (r.status === 200 && typeof token === 'string') {
        const rotado = r.json.refresh_token;
        if (typeof rotado === 'string' && rotado && rotado !== refresh) {
          await this.deps.vault.set(GOOGLE_KEYS.refreshToken, rotado);
        }
        const secs = typeof r.json.expires_in === 'number' ? r.json.expires_in : 3600;
        this.#cache = { token, until: now() + Math.max(0, secs - 60) * 1000 };
        return token;
      }
      if (transient(r.status)) continue;
      if (r.json.error === 'invalid_grant') {
        // Revocado desde la cuenta de Google o caducado: hay que volver a conectar.
        await this.deps.vault.delete(GOOGLE_KEYS.refreshToken);
        avisarConexionCaida('google');
        throw new GoogleNotConnectedError(
          'Google ha retirado el permiso. Para volver a conectarlo: /google conectar en Telegram (o «pa google conectar» en una terminal del PC).',
        );
      }
      throw new Error('Google ha rechazado la conexión. Revisa el cliente en docs/google.md.');
    }
    throw new Error(last);
  }

  /** Revoca en Google (si se puede) y borra el refresh token. El cliente se queda. */
  async disconnect(): Promise<boolean> {
    const refresh = await this.deps.vault.get(GOOGLE_KEYS.refreshToken);
    this.#cache = undefined;
    if (!refresh) return false;
    try {
      await googleFetch(this.deps, REVOKE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: refresh }).toString(),
      });
    } catch {}
    await this.deps.vault.delete(GOOGLE_KEYS.refreshToken);
    await this.deps.vault.delete(GOOGLE_KEYS.scopes);
    return true;
  }
}
