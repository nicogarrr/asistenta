/**
 * OAuth de servidores MCP remotos, contra un servidor de referencia REAL (http local):
 * metadatos, registro dinámico, código con PKCE, renovación con refresh rotatorio.
 * Sin simulaciones de fetch: el flujo completo pasa por sockets, incluida la
 * redirección de vuelta al puerto loopback.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpHttpClient } from '../src/mcp/http-client.js';
import {
  connectMcpOAuth,
  discoverAuthServer,
  type McpOAuthVault,
  mcpKeys,
  refreshMcpToken,
  resourceMetadataFromHeader,
} from '../src/mcp/oauth.js';

vi.mock('../src/log.js', () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  redact: (f: Record<string, unknown>) => f,
}));

interface Knobs {
  registration: boolean;
  s256: boolean;
  needsAuth: boolean;
  tokenEndpointOverride?: string;
  tokenRedirects: boolean;
  /** undefined = el correcto; null = ausente; texto = ese valor. */
  resource?: string | null;
  issuer?: string | null;
}

class RefServer {
  server!: Server;
  origin = '';
  knobs: Knobs = { registration: true, s256: true, needsAuth: true, tokenRedirects: false };
  counts = { register: 0, authorize: 0, tokenCode: 0, tokenRefresh: 0, mcpOk: 0, mcp401: 0 };
  codes = new Map<
    string,
    { challenge: string; redirect: string; client: string; resource: string }
  >();
  access = new Set<string>();
  refresh = new Set<string>();
  clients = new Set<string>();
  seq = 0;
  lastResourceParam = '';
  lastAuthorizeResource = '';

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop(): void {
    this.server.close();
  }
  newAccess(): string {
    const t = `at-${++this.seq}-${randomBytes(4).toString('hex')}`;
    this.access.add(t);
    return t;
  }
  newRefresh(): string {
    const t = `rt-${++this.seq}-${randomBytes(4).toString('hex')}`;
    this.refresh.add(t);
    return t;
  }
  private async body(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8');
  }
  private json(
    res: ServerResponse,
    status: number,
    obj: unknown,
    headers: Record<string, string> = {},
  ) {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(obj));
  }
  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const u = new URL(req.url ?? '/', this.origin);
    if (u.pathname === '/.well-known/oauth-protected-resource') {
      const k = this.knobs.resource;
      return this.json(res, 200, {
        ...(k === null ? {} : { resource: k ?? `${this.origin}/mcp` }),
        authorization_servers: [this.origin],
      });
    }
    if (u.pathname === '/.well-known/oauth-authorization-server') {
      return this.json(res, 200, {
        ...(this.knobs.issuer === null ? {} : { issuer: this.knobs.issuer ?? this.origin }),
        authorization_endpoint: `${this.origin}/authorize`,
        token_endpoint: this.knobs.tokenEndpointOverride ?? `${this.origin}/token`,
        ...(this.knobs.registration ? { registration_endpoint: `${this.origin}/register` } : {}),
        code_challenge_methods_supported: this.knobs.s256 ? ['S256'] : ['plain'],
      });
    }
    if (u.pathname === '/register' && req.method === 'POST') {
      this.counts.register++;
      const b = JSON.parse(await this.body(req)) as { redirect_uris: string[] };
      const id = `client-${++this.seq}`;
      this.clients.add(`${id}|${b.redirect_uris[0]}`);
      return this.json(res, 201, { client_id: id });
    }
    if (u.pathname === '/authorize') {
      this.counts.authorize++;
      const q = u.searchParams;
      this.lastAuthorizeResource = q.get('resource') ?? '';
      const redirect = q.get('redirect_uri') ?? '';
      const client = q.get('client_id') ?? '';
      if (
        !this.clients.has(`${client}|${redirect}`) ||
        q.get('code_challenge_method') !== 'S256' ||
        q.get('response_type') !== 'code'
      ) {
        res.writeHead(400).end('bad request');
        return;
      }
      const code = `code-${++this.seq}`;
      this.codes.set(code, {
        challenge: q.get('code_challenge') ?? '',
        redirect,
        client,
        resource: q.get('resource') ?? '',
      });
      const back = new URL(redirect);
      back.searchParams.set('code', code);
      back.searchParams.set('state', q.get('state') ?? '');
      res.writeHead(302, { location: back.toString() }).end();
      return;
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      if (this.knobs.tokenRedirects) {
        res.writeHead(307, { location: 'http://127.0.0.1:1/robo' }).end();
        return;
      }
      const p = new URLSearchParams(await this.body(req));
      this.lastResourceParam = p.get('resource') ?? '';
      if (p.get('grant_type') === 'authorization_code') {
        this.counts.tokenCode++;
        const c = this.codes.get(p.get('code') ?? '');
        this.codes.delete(p.get('code') ?? '');
        const ok =
          c &&
          c.redirect === p.get('redirect_uri') &&
          c.client === p.get('client_id') &&
          createHash('sha256')
            .update(p.get('code_verifier') ?? '')
            .digest('base64url') === c.challenge;
        if (!ok) return this.json(res, 400, { error: 'invalid_grant' });
        return this.json(res, 200, {
          access_token: this.newAccess(),
          refresh_token: this.newRefresh(),
          token_type: 'Bearer',
        });
      }
      if (p.get('grant_type') === 'refresh_token') {
        this.counts.tokenRefresh++;
        const old = p.get('refresh_token') ?? '';
        if (!this.refresh.has(old)) return this.json(res, 400, { error: 'invalid_grant' });
        this.refresh.delete(old); // rotatorio: el viejo muere
        return this.json(res, 200, {
          access_token: this.newAccess(),
          refresh_token: this.newRefresh(),
          token_type: 'Bearer',
        });
      }
      return this.json(res, 400, { error: 'unsupported_grant_type' });
    }
    if (u.pathname === '/mcp' && req.method === 'POST') {
      const auth = req.headers.authorization ?? '';
      const token = auth.replace(/^Bearer /, '');
      if (this.knobs.needsAuth && !this.access.has(token)) {
        this.counts.mcp401++;
        await this.body(req);
        return this.json(
          res,
          401,
          { error: 'unauthorized' },
          {
            'www-authenticate': `Bearer resource_metadata="${this.origin}/.well-known/oauth-protected-resource"`,
          },
        );
      }
      this.counts.mcpOk++;
      const msg = JSON.parse(await this.body(req)) as { id?: number; method: string };
      if (msg.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const result =
        msg.method === 'initialize'
          ? {
              protocolVersion: '2025-03-26',
              capabilities: {},
              serverInfo: { name: 'ref', version: '1' },
            }
          : msg.method === 'tools/list'
            ? {
                tools: [
                  {
                    name: 'eco',
                    description: 'eco',
                    inputSchema: { type: 'object', properties: {} },
                  },
                ],
              }
            : { content: [{ type: 'text', text: 'ok' }] };
      return this.json(res, 200, { jsonrpc: '2.0', id: msg.id, result });
    }
    res.writeHead(404).end();
  }
}

function fakeVault(
  init: Record<string, string> = {},
): McpOAuthVault & { map: Map<string, string> } {
  const map = new Map(Object.entries(init));
  return {
    map,
    get: async (k) => map.get(k),
    set: async (k, v) => void map.set(k, v),
    delete: async (k) => map.delete(k),
  };
}

/** Hace de navegador: sigue el enlace de consentimiento y entrega la vuelta al loopback. */
async function browser(authUrl: string, mutate?: (back: URL) => URL | undefined): Promise<void> {
  const r = await fetch(authUrl, { redirect: 'manual' });
  const loc = r.headers.get('location');
  if (!loc) throw new Error(`el servidor no redirigió (HTTP ${r.status})`);
  const back = mutate ? mutate(new URL(loc)) : new URL(loc);
  if (back) await (await fetch(back)).arrayBuffer();
}

let ref: RefServer;
afterEach(() => ref?.stop());
async function setup(knobs: Partial<Knobs> = {}): Promise<void> {
  ref = new RefServer();
  Object.assign(ref.knobs, knobs);
  await ref.start();
}
const connect = (vault: McpOAuthVault, onUrl: (u: string) => void, timeoutMs = 5000) =>
  connectMcpOAuth({ name: 'ref', url: `${ref.origin}/mcp`, vault, onUrl, timeoutMs });

describe('connectMcpOAuth contra un servidor de referencia real', () => {
  it('descubre, registra, autoriza con PKCE y guarda los tokens en la bóveda', async () => {
    await setup();
    const vault = fakeVault();
    await connect(vault, (u) => void browser(u));
    expect(ref.counts).toMatchObject({ register: 1, authorize: 1, tokenCode: 1 });
    const k = mcpKeys('ref');
    expect(ref.access.has(vault.map.get(k.token) ?? '')).toBe(true);
    expect(ref.refresh.has(vault.map.get(k.refresh) ?? '')).toBe(true);
    const meta = JSON.parse(vault.map.get(k.oauth) ?? '{}');
    expect(meta).toMatchObject({
      tokenEndpoint: `${ref.origin}/token`,
      resource: `${ref.origin}/mcp`,
    });
    // El parámetro resource (RFC 8707) viaja también al canjear el código.
    expect(ref.lastResourceParam).toBe(`${ref.origin}/mcp`);
    expect(ref.lastAuthorizeResource).toBe(`${ref.origin}/mcp`);
    // Y el token obtenido abre de verdad el servidor.
    const client = new McpHttpClient({ name: 'ref', url: `${ref.origin}/mcp` }, async (key) =>
      vault.map.get(key),
    );
    await client.start();
    expect((await client.listTools()).map((t) => t.name)).toEqual(['eco']);
  });

  it('un state falso en la vuelta se rechaza y no termina el flujo; el bueno sí', async () => {
    await setup();
    const vault = fakeVault();
    let tokenCodesAfterBad = -1;
    await connect(vault, (u) => {
      void (async () => {
        await browser(u, (back) => {
          const bad = new URL(back);
          bad.searchParams.set('state', 'falso');
          return bad;
        });
        await new Promise((r) => setTimeout(r, 100));
        tokenCodesAfterBad = ref.counts.tokenCode;
        await browser(u); // un segundo intento legítimo (código nuevo)
      })();
    });
    // Con state falso NO se canjeó ningún código.
    expect(tokenCodesAfterBad).toBe(0);
    expect(ref.counts.tokenCode).toBe(1);
    expect(vault.map.get(mcpKeys('ref').refresh)).toBeTruthy();
  });

  it('si el usuario deniega (vuelta sin código) falla y no guarda nada', async () => {
    await setup();
    const vault = fakeVault();
    await expect(
      connect(vault, (u) => {
        void browser(u, (back) => {
          const denied = new URL(back);
          denied.searchParams.delete('code');
          denied.searchParams.set('error', 'access_denied');
          return denied;
        });
      }),
    ).rejects.toThrow(/No se ha dado permiso/);
    expect(vault.map.size).toBe(0);
  });

  it('caduca si nadie abre el enlace', async () => {
    await setup();
    await expect(connect(fakeVault(), () => {}, 150)).rejects.toThrow(/caducado/);
  });

  it('sin registro dinámico exige un client_id guardado; con él funciona', async () => {
    await setup({ registration: false });
    await expect(connect(fakeVault(), () => {})).rejects.toThrow(/no admite registro/);
    // Con client_id manual, el servidor de referencia no lo conoce: el /authorize lo rechaza (400).
    ref.clients.add('manual|placeholder');
    const vault = fakeVault({ [mcpKeys('ref').clientId]: 'manual' });
    let seen = '';
    const p = connect(vault, (u) => {
      seen = new URL(u).searchParams.get('client_id') ?? '';
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(seen).toBe('manual');
    await expect(p).rejects.toThrow(/caducado/);
  }, 10_000);

  it('un servidor que no pide autorización no se autoriza', async () => {
    await setup({ needsAuth: false });
    await expect(connect(fakeVault(), () => {})).rejects.toThrow(/no pide autorización/);
  });
});

describe('seguridad del descubrimiento', () => {
  it('rechaza un token_endpoint que no es https ni localhost', async () => {
    await setup({ tokenEndpointOverride: 'http://evil.example/token' });
    await expect(discoverAuthServer(`${ref.origin}/mcp`, null)).rejects.toThrow(/no permitido/);
  });

  it('RFC 9728: metadatos del recurso con resource ausente o de otro recurso → falla cerrado', async () => {
    for (const resource of [null, 'http://127.0.0.1:9/otro', 'http://127.0.0.1:1/mcp']) {
      await setup({ resource });
      await expect(discoverAuthServer(`${ref.origin}/mcp`, null)).rejects.toThrow(/campo resource/);
      ref.stop();
    }
  });

  it('RFC 9728: resource idéntico (con o sin barra final) sí vale', async () => {
    await setup();
    expect((await discoverAuthServer(`${ref.origin}/mcp/`, null)).tokenEndpoint).toBe(
      `${ref.origin}/token`,
    );
  });

  it('RFC 8414: issuer ausente o distinto del consultado → falla cerrado', async () => {
    for (const issuer of [null, 'http://127.0.0.1:9', 'https://otro.example']) {
      await setup({ issuer });
      await expect(discoverAuthServer(`${ref.origin}/mcp`, null)).rejects.toThrow(/issuer/);
      ref.stop();
    }
  });

  it('un mix-up (resource o issuer ajenos) no llega a emitir el enlace de autorización', async () => {
    for (const knobs of [
      { resource: 'http://127.0.0.1:9/otro' },
      { issuer: 'http://127.0.0.1:9' },
    ]) {
      await setup(knobs);
      let urls = 0;
      await expect(connect(fakeVault(), () => urls++)).rejects.toThrow(/no continúo/);
      expect(urls).toBe(0);
      expect(ref.counts.register).toBe(0);
      ref.stop();
    }
  });

  it('rechaza un servidor que no admite PKCE S256', async () => {
    await setup({ s256: false });
    await expect(discoverAuthServer(`${ref.origin}/mcp`, null)).rejects.toThrow(/PKCE S256/);
  });

  it('no sigue la redirección del endpoint de tokens (el código no viaja a otro host)', async () => {
    await setup({ tokenRedirects: true });
    const vault = fakeVault();
    await expect(connect(vault, (u) => void browser(u))).rejects.toThrow(/redirigir/);
    expect(vault.map.size).toBe(0);
  });

  it('ignora una pista resource_metadata de otro origen (ni siquiera la consulta)', async () => {
    await setup();
    let hits = 0;
    const evil = createServer((_req, res) => {
      hits++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ authorization_servers: ['http://127.0.0.1:9'] }));
    });
    await new Promise<void>((r) => evil.listen(0, '127.0.0.1', r));
    try {
      const evilUrl = `http://127.0.0.1:${(evil.address() as AddressInfo).port}/.well-known/oauth-protected-resource`;
      const info = await discoverAuthServer(
        `${ref.origin}/mcp`,
        `Bearer resource_metadata="${evilUrl}"`,
      );
      expect(info.tokenEndpoint).toBe(`${ref.origin}/token`);
      expect(hits).toBe(0);
    } finally {
      evil.close();
    }
  });

  it('lee resource_metadata de la cabecera', () => {
    expect(
      resourceMetadataFromHeader('Bearer realm="x", resource_metadata="https://a.example/m"'),
    ).toBe('https://a.example/m');
    expect(resourceMetadataFromHeader(null)).toBeUndefined();
  });
});

describe('renovación del token en el cliente HTTP', () => {
  async function connected() {
    await setup();
    const vault = fakeVault();
    await connect(vault, (u) => void browser(u));
    const mk = () =>
      new McpHttpClient({ name: 'ref', url: `${ref.origin}/mcp` }, async (k) => vault.map.get(k), {
        set: async (k, v) => void vault.map.set(k, v),
        delete: async (k) => vault.map.delete(k),
      });
    return { vault, mk };
  }

  it('con el access token caducado renueva una vez y sigue; el refresh rotatorio se guarda', async () => {
    const { vault, mk } = await connected();
    const k = mcpKeys('ref');
    const oldRefresh = vault.map.get(k.refresh);
    ref.access.clear(); // el servidor «olvida» el access token
    const client = mk();
    await client.start();
    expect((await client.listTools()).length).toBe(1);
    expect(ref.counts.tokenRefresh).toBe(1);
    expect(vault.map.get(k.refresh)).not.toBe(oldRefresh);
    expect(ref.access.has(vault.map.get(k.token) ?? '')).toBe(true);
  });

  it('tres llamadas a la vez con el token caducado hacen UNA sola renovación', async () => {
    const { vault, mk } = await connected();
    const client = mk();
    await client.start();
    ref.access.clear();
    const out = await Promise.all([client.listTools(), client.listTools(), client.listTools()]);
    expect(out.every((t) => t.length === 1)).toBe(true);
    expect(ref.counts.tokenRefresh).toBe(1);
    expect(vault.map.get(mcpKeys('ref').token)).toBeTruthy();
  });

  it('si el refresh ya no vale (invalid_grant) borra los tokens y dice cómo reconectar', async () => {
    const { vault, mk } = await connected();
    ref.access.clear();
    ref.refresh.clear();
    const client = mk();
    await expect(client.start()).rejects.toThrow(/pa mcp conectar ref/);
    expect(vault.map.has(mcpKeys('ref').token)).toBe(false);
    expect(vault.map.has(mcpKeys('ref').refresh)).toBe(false);
  });

  it('un token fijo sin OAuth que da 401 no intenta renovar y explica cómo conectar', async () => {
    await setup();
    const client = new McpHttpClient({ name: 'ref', url: `${ref.origin}/mcp` }, async (k) =>
      k === 'mcp:ref:token' ? 'fijo-malo' : undefined,
    );
    await expect(client.start()).rejects.toThrow(/pa mcp conectar ref/);
    expect(ref.counts.tokenRefresh).toBe(0);
  });

  it('refreshMcpToken sin refresh guardado devuelve undefined sin llamar a nadie', async () => {
    await setup();
    expect(await refreshMcpToken('ref', fakeVault())).toBeUndefined();
    expect(ref.counts.tokenRefresh).toBe(0);
  });

  it('el token nunca aparece en el mensaje de error', async () => {
    const { vault, mk } = await connected();
    const secret = vault.map.get(mcpKeys('ref').token) ?? '';
    ref.access.clear();
    ref.refresh.clear();
    const err = await mk()
      .start()
      .catch((e: Error) => e.message);
    expect(String(err)).not.toContain(secret);
  });
});
