import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { gatewayFeatures, resolveAppStaticFile } from '../src/webui/openclaw-gateway.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';

const TOKEN = 'token-de-prueba-gateway';

let distDir: string;
let ui: Awaited<ReturnType<typeof startWebUi>>;
const approvalsState = [
  {
    id: 'apr-1',
    tool: 'exec',
    reason: 'borrar un archivo',
    question: '¿Borro /tmp/x?',
    createdAt: 1_700_000_000_000,
    expiresAt: 1_700_000_300_000,
    onceOnly: true,
  },
];
const resolved: { id: string; decision: string }[] = [];

const deps: WebUiDeps = {
  token: TOKEN,
  status: () => ({ ok: true, modelo: 'prueba' }),
  sessions: () => [
    {
      id: 's1',
      scope: 'telegram:dm:1#main',
      title: 'Cita del DNI',
      startedAt: 1_700_000_000_000,
      endedAt: 1_700_000_060_000,
      summary: 'Resumen',
    },
  ],
  memory: () => ({}),
  auditVerify: () => ({ ok: true }),
  chat: async (text, opts) => {
    if (text === 'espera') {
      await new Promise<void>((resolveWait) => {
        opts?.signal?.addEventListener('abort', () => resolveWait(), { once: true });
      });
      return { text: '' };
    }
    opts?.onDelta?.('Ho');
    opts?.onDelta?.('Hola');
    return { text: 'Hola' };
  },
  approvals: () => approvalsState,
  approve: async (id, decision) => {
    const index = approvalsState.findIndex((a) => a.id === id);
    if (index === -1) return false;
    approvalsState.splice(index, 1);
    resolved.push({ id, decision });
    return true;
  },
};

beforeAll(async () => {
  distDir = mkdtempSync(join(tmpdir(), 'asistenta-app-dist-'));
  mkdirSync(join(distDir, 'assets'));
  writeFileSync(join(distDir, 'index.html'), '<title>Asistenta</title><div id="app"></div>');
  writeFileSync(join(distDir, 'assets', 'app-abc.js'), 'console.log(1)');
  writeFileSync(join(distDir, 'assets', 'app-abc.js.map'), '{}');
  writeFileSync(join(distDir, 'secreto.txt'), 'no');
  ui = await startWebUi(deps, { appUiDist: distDir, gatewayTickMs: 25 });
});

afterAll(async () => {
  await ui.close();
  rmSync(distDir, { recursive: true, force: true });
});

type Frame = Record<string, unknown> & {
  type?: string;
  event?: string;
  id?: string;
  ok?: boolean;
  payload?: Record<string, unknown>;
  error?: { code?: string; message?: string };
};

class Client {
  readonly frames: Frame[] = [];
  private waiters: { match: (f: Frame) => boolean; resolve: (f: Frame) => void }[] = [];
  private seq = 0;

  private readonly socket: WebSocket;

  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on('message', (data) => {
      const frame = JSON.parse(data.toString()) as Frame;
      this.frames.push(frame);
      this.waiters = this.waiters.filter((w) => {
        if (!w.match(frame)) return true;
        w.resolve(frame);
        return false;
      });
    });
  }

  static async open(url: string): Promise<Client> {
    const socket = new WebSocket(url);
    // Handler antes del open: el challenge llega nada más conectar.
    const client = new Client(socket);
    await new Promise<void>((resolveOpen, reject) => {
      socket.once('open', resolveOpen);
      socket.once('error', reject);
    });
    return client;
  }

  waitFor(match: (f: Frame) => boolean, label: string): Promise<Frame> {
    const existing = this.frames.find(match);
    if (existing) return Promise.resolve(existing);
    return new Promise<Frame>((resolveWait, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout esperando ${label}`)), 5_000);
      this.waiters.push({
        match,
        resolve: (frame) => {
          clearTimeout(timer);
          resolveWait(frame);
        },
      });
    });
  }

  async request(method: string, params: Record<string, unknown> = {}): Promise<Frame> {
    this.seq += 1;
    const id = `req-${this.seq}`;
    this.socket.send(JSON.stringify({ type: 'req', id, method, params }));
    return this.waitFor((f) => f.type === 'res' && f.id === id, method);
  }

  async connect(token: string): Promise<Frame> {
    const challenge = await this.waitFor(
      (f) => f.type === 'event' && f.event === 'connect.challenge',
      'connect.challenge',
    );
    const nonce = String(challenge.payload?.nonce ?? '');
    expect(nonce.length).toBeGreaterThan(10);
    expect(typeof challenge.payload?.ts).toBe('number');
    return this.request('connect', {
      minProtocol: 4,
      maxProtocol: 4,
      client: {
        id: 'openclaw-control-ui',
        version: 'control-ui',
        platform: 'web',
        mode: 'webchat',
      },
      role: 'operator',
      scopes: ['operator.admin', 'operator.read', 'operator.write', 'operator.approvals'],
      caps: ['approvals'],
      device: {
        id: 'device-1',
        publicKey: 'pk',
        signature: 'sig',
        signedAt: Number(challenge.payload?.ts),
        nonce,
      },
      auth: { token },
    });
  }

  close(): void {
    this.socket.close();
  }
}

function wsUrl(path = '/app'): string {
  return `${ui.url.replace('http://', 'ws://')}${path}`;
}

describe('/app estático', () => {
  it('sirve index, assets inmutables, fallback SPA y config', async () => {
    const index = await fetch(`${ui.url}/app/`);
    expect(index.status).toBe(200);
    expect(await index.text()).toContain('<title>Asistenta</title>');
    expect(index.headers.get('content-security-policy')).toContain("default-src 'self'");

    const asset = await fetch(`${ui.url}/app/assets/app-abc.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('cache-control')).toContain('immutable');

    const spa = await fetch(`${ui.url}/app/chat/main`);
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('<title>Asistenta</title>');

    const config = await fetch(`${ui.url}/app/control-ui-config.json`);
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({ basePath: '/app', assistantName: 'Asistenta' });
  });

  it('no sirve traversal, sourcemaps ni dotfiles', async () => {
    for (const path of [
      '/app/%2e%2e/secreto.txt',
      '/app/assets/%2e%2e%2fsecreto.txt',
      '/app/assets/app-abc.js.map',
      '/app/.env',
      '/app/no-existe.js',
    ]) {
      const res = await fetch(`${ui.url}${path}`);
      expect(res.status, path).toBe(404);
    }
    expect(resolveAppStaticFile(distDir, '/app/../secreto.txt')).toBeNull();
    expect(resolveAppStaticFile(distDir, '/app/%2e%2e%5csecreto.txt')).toBeNull();
    expect(resolveAppStaticFile(distDir, '/otra')).toBeNull();
  });

  it('sin dist responde 503 con el comando de build', async () => {
    const empty = await startWebUi(deps, { appUiDist: join(distDir, 'no-existe') });
    try {
      const res = await fetch(`${empty.url}/app/`);
      expect(res.status).toBe(503);
      expect(await res.text()).toContain('npm run app:build');
    } finally {
      await empty.close();
    }
  });
});

describe('gateway WS v4', () => {
  it('challenge + connect con token del panel devuelve hello-ok con features reales', async () => {
    const client = await Client.open(wsUrl());
    try {
      const hello = await client.connect(TOKEN);
      expect(hello.ok).toBe(true);
      const payload = hello.payload as Record<string, unknown>;
      expect(payload.type).toBe('hello-ok');
      expect(payload.protocol).toBe(4);
      const features = payload.features as {
        methods: string[];
        events: string[];
        capabilities: string[];
      };
      expect(features.methods).toContain('chat.send');
      expect(features.methods).toContain('exec.approval.resolve');
      // Sin cableado real no se anuncia: nada de huérfanos.
      for (const orphan of [
        'config.get',
        'plugin.approval.list',
        'openclaw.approval.list',
        'node.list',
        'canvas.present',
        'agents.spawn',
      ]) {
        expect(features.methods).not.toContain(orphan);
      }
      expect(features.events).toContain('tick');
      expect(features.events).not.toContain('node.updated');
      expect(features.capabilities).toEqual(['approvals']);
      const auth = payload.auth as { role: string; scopes: string[]; deviceToken?: string };
      expect(auth.role).toBe('operator');
      expect(auth.scopes).toEqual(['operator.read', 'operator.write', 'operator.approvals']);
      expect(auth.deviceToken).toBeUndefined();
      const snapshot = payload.snapshot as { sessionDefaults: { mainSessionKey: string } };
      expect(snapshot.sessionDefaults.mainSessionKey).toBe('agent:main:main');
      await client.waitFor((f) => f.type === 'event' && f.event === 'tick', 'tick');
    } finally {
      client.close();
    }
  });

  it('token malo y método antes de connect fallan cerrados', async () => {
    const bad = await Client.open(wsUrl());
    const rejected = await bad.connect('token-malo');
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe('FORBIDDEN');
    bad.close();

    const early = await Client.open(wsUrl());
    await early.waitFor((f) => f.event === 'connect.challenge', 'challenge');
    const res = await early.request('health');
    expect(res.ok).toBe(false);
    early.close();
  });

  it('health, status, sessions.list y método desconocido', async () => {
    const client = await Client.open(wsUrl());
    try {
      await client.connect(TOKEN);
      const health = await client.request('health');
      expect(health.payload).toMatchObject({ ok: true, defaultAgentId: 'main' });
      const status = await client.request('status');
      expect(status.payload).toMatchObject({ ok: true, asistenta: { modelo: 'prueba' } });
      const sessions = await client.request('sessions.list', {});
      const rows = sessions.payload?.sessions as { key: string; label?: string }[];
      expect(rows[0]?.key).toBe('agent:main:main');
      expect(rows[1]?.label).toBe('Cita del DNI');
      expect(sessions.payload?.defaults).toMatchObject({ model: null });
      const unknown = await client.request('config.get', {});
      expect(unknown.ok).toBe(false);
      expect(unknown.error?.message).toContain('no implementado');
    } finally {
      client.close();
    }
  });

  it('chat.send emite delta y final, y chat.history lo recuerda', async () => {
    const client = await Client.open(wsUrl());
    try {
      await client.connect(TOKEN);
      const ack = await client.request('chat.send', {
        sessionKey: 'agent:main:main',
        message: 'hola',
        idempotencyKey: 'idem-1',
      });
      expect(ack.ok).toBe(true);
      expect(ack.payload).toMatchObject({ status: 'accepted' });
      const runId = String(ack.payload?.runId);
      const delta = await client.waitFor(
        (f) =>
          f.event === 'chat' &&
          f.payload?.runId === runId &&
          f.payload?.state === 'delta' &&
          f.payload?.deltaText === 'la',
        'delta',
      );
      expect(delta.payload?.seq).toBeGreaterThan(0);
      const final = await client.waitFor(
        (f) => f.event === 'chat' && f.payload?.runId === runId && f.payload?.state === 'final',
        'final',
      );
      expect(final.payload?.message).toMatchObject({
        role: 'assistant',
        content: [{ type: 'text', text: 'Hola' }],
      });
      const again = await client.request('chat.send', {
        sessionKey: 'agent:main:main',
        message: 'hola',
        idempotencyKey: 'idem-1',
      });
      expect(again.payload?.runId).toBe(runId);
      const history = await client.request('chat.history', {
        sessionKey: 'agent:main:main',
        limit: 10,
      });
      const messages = history.payload?.messages as { role: string }[];
      expect(messages.map((m) => m.role)).toContain('user');
      expect(messages.map((m) => m.role)).toContain('assistant');
      const historica = await client.request('chat.send', {
        sessionKey: 'agent:main:hist-s1',
        message: 'hola',
        idempotencyKey: 'idem-2',
      });
      expect(historica.ok).toBe(false);
    } finally {
      client.close();
    }
  });

  it('chat.abort corta el turno en marcha', async () => {
    const client = await Client.open(wsUrl());
    try {
      await client.connect(TOKEN);
      const ack = await client.request('chat.send', {
        sessionKey: 'main',
        message: 'espera',
        idempotencyKey: 'idem-abort',
      });
      const runId = String(ack.payload?.runId);
      const aborted = await client.request('chat.abort', {
        sessionKey: 'agent:main:main',
        runId,
      });
      expect(aborted.payload).toMatchObject({ aborted: true });
      await client.waitFor(
        (f) => f.event === 'chat' && f.payload?.runId === runId && f.payload?.state === 'aborted',
        'aborted',
      );
      const sinRun = await client.request('sessions.abort', { key: 'agent:main:main' });
      expect(sinRun.payload).toMatchObject({ aborted: false, status: 'no-active-run' });
    } finally {
      client.close();
    }
  });

  it('aprobaciones: lista, onceOnly rechaza allow-always y resolve aplica', async () => {
    const client = await Client.open(wsUrl());
    try {
      await client.connect(TOKEN);
      const list = await client.request('exec.approval.list', {});
      const approvals = list.payload?.approvals as {
        id: string;
        request: { command: string; allowedDecisions: string[] };
      }[];
      expect(approvals).toHaveLength(1);
      expect(approvals[0]?.request.command).toContain('¿Borro');
      expect(approvals[0]?.request.allowedDecisions).toEqual(['allow-once', 'deny']);

      const always = await client.request('exec.approval.resolve', {
        id: 'apr-1',
        decision: 'allow-always',
      });
      expect(always.ok).toBe(false);
      expect(resolved).toHaveLength(0);

      const plugin = await client.request('plugin.approval.list', {});
      expect(plugin.ok).toBe(false);
      expect(plugin.error?.message).toContain('no implementado');

      const once = await client.request('exec.approval.resolve', {
        id: 'apr-1',
        decision: 'allow-once',
      });
      expect(once.ok).toBe(true);
      expect(resolved).toEqual([{ id: 'apr-1', decision: 'once' }]);
      const otraVez = await client.request('exec.approval.resolve', {
        id: 'apr-1',
        decision: 'deny',
      });
      expect(otraVez.ok).toBe(false);
      expect(otraVez.error?.code).toBe('APPROVAL_NOT_FOUND');
    } finally {
      client.close();
    }
  });
  it('sin deps opcionales no se anuncian chat ni aprobaciones', () => {
    const features = gatewayFeatures({});
    expect(features.methods).toContain('health');
    expect(features.methods).not.toContain('chat.send');
    expect(features.methods).not.toContain('exec.approval.list');
    expect(features.events).toEqual(['connect.challenge', 'tick']);
    expect(features.capabilities).toEqual([]);
  });

  it('los hooks tipados solo anuncian y sirven lo inyectado', async () => {
    const withHooks = await startWebUi(deps, {
      appUiDist: distDir,
      gatewayExtensions: {
        nodes: [
          {
            method: 'node.list',
            scope: 'operator.read',
            events: ['node.updated'],
            capabilities: ['nodes'],
            handle: (_params, context) => {
              context.broadcast('node.updated', { nodes: [] });
              return { nodes: [] };
            },
          },
          {
            method: 'node.roto',
            scope: 'operator.read',
            handle: (_params, context) => {
              context.emit('node.no-declarado', {});
              return {};
            },
          },
        ],
      },
    });
    try {
      const client = await Client.open(`${withHooks.url.replace('http://', 'ws://')}/app`);
      try {
        const hello = await client.connect(TOKEN);
        const features = (
          hello.payload as {
            features: { methods: string[]; events: string[]; capabilities: string[] };
          }
        ).features;
        expect(features.methods).toContain('node.list');
        expect(features.methods).not.toContain('canvas.present');
        expect(features.events).toContain('node.updated');
        expect(features.capabilities).toContain('nodes');
        const list = await client.request('node.list', {});
        expect(list.payload).toEqual({ nodes: [] });
        await client.waitFor((f) => f.event === 'node.updated', 'node.updated');
        const roto = await client.request('node.roto', {});
        expect(roto.ok).toBe(false);
        const canvas = await client.request('canvas.present', {});
        expect(canvas.ok).toBe(false);
        expect(canvas.error?.message).toContain('no implementado');
      } finally {
        client.close();
      }
    } finally {
      await withHooks.close();
    }
  });

  it('un hook reservado, duplicado o con ámbito no concedido no arranca', () => {
    const handle = () => ({});
    expect(() =>
      gatewayFeatures({
        extensions: { nodes: [{ method: 'chat.send', scope: 'operator.write', handle }] },
      }),
    ).toThrow(/reservado/);
    expect(() =>
      gatewayFeatures({
        extensions: {
          nodes: [{ method: 'node.list', scope: 'operator.read', handle }],
          canvas: [{ method: 'node.list', scope: 'operator.read', handle }],
        },
      }),
    ).toThrow(/duplicado/);
    expect(() =>
      gatewayFeatures({
        extensions: {
          multiagent: [
            {
              method: 'agents.spawn',
              scope: 'operator.admin' as never,
              handle,
            },
          ],
        },
      }),
    ).toThrow(/ámbito/);
  });
});
