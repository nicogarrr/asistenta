import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { ApprovalBroker } from '../src/approvals/broker.js';
import { hashCuerpoSkill } from '../src/canales/skill-md.js';
import { parseApprovalReply } from '../src/channels/gateway.js';
import {
  cargarConfigAgentes,
  EnrutadorAgentes,
  parseConfigAgentes,
} from '../src/integracion/bindings.js';
import {
  onboardCommand,
  securityAuditCommand,
  snapshotReal,
} from '../src/integracion/onboarding-cli.js';
import { IntegracionOpenClaw } from '../src/integracion/servicio.js';
import { admisionSkillImportada } from '../src/skills/import.js';
import { attachOpenClawGateway, gatewayFeatures } from '../src/webui/openclaw-gateway.js';

const CONFIG = parseConfigAgentes({
  defaultAgentId: 'main',
  agents: [
    { id: 'main', workspaceDir: '/tmp/pa/main/ws', stateDir: '/tmp/pa/main/state' },
    {
      id: 'trabajo',
      workspaceDir: '/tmp/pa/trabajo/ws',
      stateDir: '/tmp/pa/trabajo/state',
      toolsDeny: ['shell'],
    },
  ],
  bindings: [
    {
      id: 'grupo-trabajo',
      canal: 'telegram',
      cuentaId: '*',
      peerId: '-100123',
      peerTipo: 'grupo',
      agenteId: 'trabajo',
    },
    { id: 'resto', canal: '*', cuentaId: '*', agenteId: 'main', prioridad: -1 },
  ],
});

function servicio(over: Partial<ConstructorParameters<typeof IntegracionOpenClaw>[0]> = {}) {
  const turnos: { sessionKey: string; text: string }[] = [];
  const approvals = new ApprovalBroker();
  const integracion = new IntegracionOpenClaw({
    config: CONFIG,
    approvals,
    chat: async (text, opts) => {
      turnos.push({ sessionKey: opts.sessionKey, text });
      return { text: `respuesta en ${opts.sessionKey}: ${text}` };
    },
    sessions: () => [{ id: 's1', title: 'Sesión real' }],
    ...over,
  });
  return { integracion, turnos, approvals };
}

describe('bindings unificados', () => {
  it('una config alimenta registro y bindings; el grupo va a trabajo y el resto a main', () => {
    const enrutador = new EnrutadorAgentes(CONFIG);
    const grupo = enrutador.resolverInbound({
      channel: 'telegram',
      account: 'bot',
      chatId: '-100123',
      isGroup: true,
    });
    expect(grupo).toMatchObject({ ok: true, sessionKey: 'agent:trabajo:telegram:group:n-100123' });
    if (grupo.ok) expect(grupo.agent.id).toBe('trabajo');
    const dm = enrutador.resolverInbound({
      channel: 'telegram',
      account: 'bot',
      chatId: '42',
      isGroup: false,
    });
    if (dm.ok) expect(dm.agent.id).toBe('main');
    expect(enrutador.puedeUsarHerramienta('trabajo', 'shell')).toBe(false);
    expect(enrutador.agenteDeSesion('agent:trabajo:main')?.id).toBe('trabajo');
    expect(enrutador.agenteDeSesion('agent:fantasma:main')).toBeUndefined();
  });

  it('con bindings, sin binding o ambiguo no enruta; sin bindings, el de defecto', () => {
    const soloTrabajo = new EnrutadorAgentes(
      parseConfigAgentes({
        agents: CONFIG.agents,
        bindings: [{ id: 'x', canal: 'telegram', cuentaId: '*', agenteId: 'trabajo' }],
      }),
    );
    expect(
      soloTrabajo.resolver({ canal: 'correo', cuentaId: 'a', peerId: '1', peerTipo: 'dm' }),
    ).toMatchObject({ ok: false, motivo: 'sin-binding' });
    const sinBindings = new EnrutadorAgentes(
      parseConfigAgentes({ agents: CONFIG.agents, bindings: [] }),
    );
    expect(
      sinBindings.resolver({ canal: 'correo', cuentaId: 'a', peerId: '1', peerTipo: 'dm' }),
    ).toMatchObject({ ok: true });
  });

  it('carga desde env y rechaza agentes desconocidos en bindings', () => {
    const config = cargarConfigAgentes({
      stateDir: '/tmp/pa/state',
      workspaceDir: '/tmp/pa/ws',
      env: { PA_AGENTES_JSON: JSON.stringify({ agents: CONFIG.agents, bindings: [] }) },
    });
    expect(config.defaultAgentId).toBe('main');
    expect(() =>
      parseConfigAgentes({
        agents: CONFIG.agents,
        bindings: [{ id: 'x', canal: 'telegram', cuentaId: '*', agenteId: 'fantasma' }],
      }),
    ).toThrow(/desconocido/);
    const defecto = cargarConfigAgentes({
      stateDir: '/tmp/pa/state',
      workspaceDir: '/tmp/pa/ws',
      env: {},
      leerFichero: () => null,
    });
    expect(defecto.agents).toEqual([
      { id: 'main', workspaceDir: '/tmp/pa/ws', stateDir: '/tmp/pa/state' },
    ]);
  });
});

describe('gateway con hooks reales', () => {
  let server: Server | undefined;
  let gateway: ReturnType<typeof attachOpenClawGateway> | undefined;
  afterEach(async () => {
    gateway?.close();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
    gateway = undefined;
  });

  async function conectar(integracion: IntegracionOpenClaw) {
    server = createServer((_req, res) => res.end('ok'));
    gateway = attachOpenClawGateway(server, {
      token: 'token-de-prueba-largo',
      status: () => ({ ok: true }),
      sessions: () => [],
      agents: () => integracion.agentesGateway(),
      chat: async (text, opts) => ({ text: `chat ${opts?.sessionKey}: ${text}` }),
      extensions: integracion.gatewayHooks(),
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/app`);
    const eventos: { event: string; payload: Record<string, unknown> }[] = [];
    const pendientes = new Map<string, (frame: Record<string, unknown>) => void>();
    let seq = 0;
    ws.on('message', (data) => {
      const frame = JSON.parse(String(data)) as Record<string, unknown>;
      if (frame.type === 'event') {
        eventos.push(frame as { event: string; payload: Record<string, unknown> });
        if (frame.event === 'connect.challenge') {
          ws.send(
            JSON.stringify({
              type: 'req',
              id: 'connect',
              method: 'connect',
              params: {
                minProtocol: 4,
                maxProtocol: 4,
                client: { id: 'test', mode: 'operator' },
                auth: { token: 'token-de-prueba-largo' },
              },
            }),
          );
        }
      } else if (frame.type === 'res') {
        pendientes.get(String(frame.id))?.(frame);
        pendientes.delete(String(frame.id));
      }
    });
    await new Promise<void>((resolve) => ws.on('open', resolve));
    const llamar = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve) => {
        seq += 1;
        const id = `r${seq}`;
        pendientes.set(id, resolve);
        ws.send(JSON.stringify({ type: 'req', id, method, params }));
      });
    // Espera al hello-ok
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { ws, eventos, llamar };
  }

  it('anuncia solo lo cableado y agents.list trae los agentes reales', async () => {
    const { integracion } = servicio();
    await integracion.registrarCanalesReales([
      { name: 'telegram', account: 'bot', ready: true },
      { name: 'signal', account: 'puente', ready: true },
    ]);
    const features = gatewayFeatures({
      chat: async () => ({ text: '' }),
      extensions: integracion.gatewayHooks(),
    });
    for (const metodo of [
      'canvas.get',
      'canvas.present',
      'canvas.action',
      'nodes.list',
      'nodes.hello',
      'nodes.invoke',
      'multiagent.agents',
      'multiagent.chat',
      'multiagent.spawn',
      'channels.list',
      'channels.policy',
    ]) {
      expect(features.methods).toContain(metodo);
    }
    const { ws, llamar } = await conectar(integracion);
    const agents = await llamar('agents.list');
    expect(agents.ok).toBe(true);
    const payload = agents.payload as { defaultId: string; agents: { id: string }[] };
    expect(payload.defaultId).toBe('main');
    expect(payload.agents.map((a) => a.id)).toEqual(['main', 'trabajo']);
    const canales = await llamar('channels.list');
    const canalesPayload = canales.payload as {
      plugins: { canal: string; estado: string }[];
      noOficiales: { canal: string }[];
    };
    expect(canalesPayload.plugins.map((p) => p.canal)).toContain('telegram');
    expect(canalesPayload.plugins.every((p) => p.estado === 'activo')).toBe(true);
    expect(canalesPayload.noOficiales.map((c) => c.canal)).toEqual(['signal']);
    ws.close();
  });

  it('canvas.present + canvas.action corre un turno en la sesión del agente', async () => {
    const { integracion, turnos } = servicio();
    const { ws, llamar, eventos } = await conectar(integracion);
    const present = await llamar('canvas.present', {
      sessionKey: 'agent:trabajo:main',
      canvasId: 'resumen',
      revision: 1,
      panels: [
        {
          id: 'estado',
          title: 'Estado',
          components: [{ kind: 'metric', label: 'Tareas', value: '3' }],
          actions: [{ id: 'confirmar', label: 'Confirmar' }],
        },
      ],
    });
    expect(present.ok).toBe(true);
    const accion = await llamar('canvas.action', {
      sessionKey: 'agent:trabajo:main',
      canvasId: 'resumen',
      panelId: 'estado',
      actionId: 'confirmar',
      eventId: 'evt-1',
      payload: {},
    });
    expect(accion.ok).toBe(true);
    expect(turnos).toHaveLength(1);
    expect(turnos[0]?.sessionKey).toBe('agent:trabajo:main');
    expect(turnos[0]?.text).toContain('Confirmar');
    // Reenvío del mismo evento: no corre otro turno.
    const repetida = await llamar('canvas.action', {
      sessionKey: 'agent:trabajo:main',
      canvasId: 'resumen',
      panelId: 'estado',
      actionId: 'confirmar',
      eventId: 'evt-1',
      payload: {},
    });
    expect((repetida.payload as { duplicate?: boolean }).duplicate).toBe(true);
    expect(turnos).toHaveLength(1);
    expect(eventos.some((e) => e.event === 'canvas.changed')).toBe(true);
    // Sesión de agente desconocido: fail-closed.
    const fantasma = await llamar('canvas.get', { sessionKey: 'agent:fantasma:main' });
    expect(fantasma.ok).toBe(false);
    ws.close();
  });

  it('nodos: pairing, hello, invoke no sensible y sensible con Gate del broker', async () => {
    const { integracion, approvals } = servicio();
    const { ws, llamar, eventos } = await conectar(integracion);
    const creado = await llamar('nodes.pairing.create', { scopes: ['device', 'camera'] });
    const codigo = (creado.payload as { codigo: string }).codigo;
    expect(codigo).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const canje = await llamar('nodes.pairing.redeem', { codigo, nodoId: 'movil-nico' });
    const token = (canje.payload as { token: string }).token;
    expect(token.length).toBeGreaterThan(10);
    const hello = await llamar('nodes.hello', {
      nodoId: 'movil-nico',
      nombre: 'Móvil',
      plataforma: 'ios',
      capacidades: ['device', 'camera'],
      token,
    });
    expect(hello.ok).toBe(true);

    // El nodo responde a cada invoke con nodes.result.
    const responder = async () => {
      for (let i = 0; i < 50; i++) {
        const invoke = eventos.find((e) => e.event === 'nodes.invoke');
        if (invoke) {
          eventos.splice(eventos.indexOf(invoke), 1);
          const invocacion = invoke.payload as { invocacionId: string; comando: string };
          await llamar('nodes.result', {
            invocacionId: invocacion.invocacionId,
            ok: true,
            datos: { comando: invocacion.comando, bateria: 87 },
          });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('no llegó nodes.invoke');
    };

    const infoPromise = llamar('nodes.invoke', {
      nodoId: 'movil-nico',
      comando: 'device.info',
      params: {},
      idempotencyKey: 'info-1',
    });
    await responder();
    const info = await infoPromise;
    expect(info.ok).toBe(true);
    expect((info.payload as { datos: { bateria: number } }).datos.bateria).toBe(87);

    // Sensible: pregunta por el broker real; sin aprobación no se entrega.
    const fotoPromise = llamar('nodes.invoke', {
      nodoId: 'movil-nico',
      comando: 'camera.snapshot',
      params: {},
      idempotencyKey: 'foto-1',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(eventos.some((e) => e.event === 'nodes.invoke')).toBe(false);
    const pendientes = approvals.list();
    expect(pendientes).toHaveLength(1);
    expect(pendientes[0]?.onceOnly).toBe(true);
    expect(pendientes[0]?.tool).toBe('nodo:camera.snapshot');
    approvals.resolve(pendientes[0]?.id as string, 'once');
    await responder();
    const foto = await fotoPromise;
    expect(foto.ok).toBe(true);

    // Denegada: no hay entrega.
    const foto2Promise = llamar('nodes.invoke', {
      nodoId: 'movil-nico',
      comando: 'camera.snapshot',
      params: {},
      idempotencyKey: 'foto-2',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const pendientes2 = approvals.list();
    approvals.resolve(pendientes2[0]?.id as string, 'deny');
    const foto2 = await foto2Promise;
    expect(foto2.ok).toBe(false);
    ws.close();
  });

  it('multiagent.chat y spawn corren sobre el chat del core con lanes', async () => {
    const { integracion, turnos } = servicio();
    const { ws, llamar, eventos } = await conectar(integracion);
    const chat = await llamar('multiagent.chat', {
      sessionKey: 'agent:trabajo:main',
      text: 'resume el día',
    });
    expect(chat.ok).toBe(true);
    expect((chat.payload as { reply: string }).reply).toContain('agent:trabajo:main');
    const spawn = await llamar('multiagent.spawn', {
      parentSessionKey: 'agent:main:main',
      task: 'busca precios',
      budget: { maxTokens: 5000, maxToolCalls: 5 },
    });
    expect(spawn.ok).toBe(true);
    const record = (spawn.payload as { record: { sessionKey: string } }).record;
    expect(record.sessionKey).toMatch(/^agent:main:subagent:/);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(turnos.some((t) => t.sessionKey === record.sessionKey)).toBe(true);
    expect(eventos.some((e) => e.event === 'multiagent.announced')).toBe(true);
    const anuncios = await llamar('multiagent.announcements', {
      parentSessionKey: 'agent:main:main',
    });
    expect((anuncios.payload as { announcements: unknown[] }).announcements.length).toBeGreaterThan(
      0,
    );
    ws.close();
  });
});

describe('política de canales en rutas reales', () => {
  it('aprobar por código: WhatsApp Cloud sí; Signal y correo no', () => {
    const env = { PA_WHATSAPP_CANAL: '1', PA_SIGNAL_CANAL: '1', PA_CORREO_CANAL: '1' };
    expect(
      parseApprovalReply({ channel: 'whatsapp', text: 'APROBAR abc123', authorised: true }, env),
    ).toEqual({ id: 'abc123', approved: true });
    expect(
      parseApprovalReply({ channel: 'signal', text: 'APROBAR abc123', authorised: true }, env),
    ).toBeNull();
    expect(
      parseApprovalReply({ channel: 'correo', text: 'APROBAR abc123', authorised: true }, env),
    ).toBeNull();
  });

  it('skill OpenClaw sin licencia/hash no entra; firmada sí; legado sigue', () => {
    const cuerpo = 'Resume la nota en tres frases.';
    const sinFirmar = `---\nname: resumir\ndescription: Resume\nlicense: MIT\n---\n${cuerpo}\n`;
    expect(admisionSkillImportada(sinFirmar, {})).toMatchObject({ ok: false });
    const firmada =
      `---\nname: resumir\ndescription: Resume\nlicense: MIT\n` +
      `sha256: ${hashCuerpoSkill(cuerpo)}\n---\n${cuerpo}\n`;
    expect(admisionSkillImportada(firmada, {})).toEqual({ ok: true });
    const legado = `---\nname: Cocinar pasta\ndescription: Pasta\n---\nHierve agua.\n`;
    expect(admisionSkillImportada(legado, {})).toEqual({ ok: true });
    const conScripts =
      `---\nname: resumir\ndescription: Resume\nlicense: MIT\nscripts: true\n` +
      `sha256: ${hashCuerpoSkill(cuerpo)}\n---\n${cuerpo}\n`;
    expect(admisionSkillImportada(conScripts, {})).toMatchObject({ ok: false });
    expect(admisionSkillImportada(conScripts, { PA_SHELL_SANDBOX: 'docker' })).toEqual({
      ok: true,
    });
  });
});

describe('onboarding/doctor/security sobre la foto real', () => {
  it('snapshot sin secretos: conteos y veredictos, nunca valores', async () => {
    const snapshot = await snapshotReal({
      env: { PA_WEB_TOKEN: 'corto', PA_WHATSAPP_CANAL: '1' },
      vaultKeys: async () => ['telegram:botToken', 'provider:apiKey'],
      allowlistCount: async () => 1,
      duenoIdentificado: async () => true,
    });
    expect(snapshot.modelo.claveEnVault).toBe(true);
    expect(snapshot.canales.activos).toContain('telegram');
    expect(snapshot.canales.allowlist).toBe(1);
    expect(JSON.stringify(snapshot)).not.toContain('corto');
  });

  it('pa onboard --check y pa security audit pintan sin terminal', async () => {
    let salida = '';
    const deps = {
      env: {},
      vaultKeys: async () => ['telegram:botToken', 'provider:apiKey'],
      allowlistCount: async () => 1,
      write: (t: string) => {
        salida += t;
      },
      interactive: false,
    };
    await onboardCommand(['--check'], deps);
    expect(salida).toContain('Onboarding');
    salida = '';
    const codigo = await securityAuditCommand(['audit'], deps);
    expect(salida).toContain('Auditoría de seguridad');
    expect([0, 1]).toContain(codigo);
  });

  it('wizard interactivo completo con respuestas inyectadas', async () => {
    const respuestas = [
      'opencode',
      '',
      'sí',
      '127.0.0.1',
      '8787',
      'sí',
      'telegram,panel',
      '1',
      'sí',
      'no',
      'sí',
    ];
    let salida = '';
    const codigo = await onboardCommand([], {
      env: {},
      vaultKeys: async () => ['provider:apiKey'],
      allowlistCount: async () => 1,
      interactive: true,
      question: async () => respuestas.shift() ?? '',
      write: (t: string) => {
        salida += t;
      },
    });
    expect(salida).toContain('Onboarding terminado');
    expect(salida).toContain('PA_PROVIDER_PRESET=opencode');
    expect([0, 1]).toContain(codigo);
  });
});
