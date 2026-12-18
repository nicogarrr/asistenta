import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  admitirSkillMdParaStore,
  bindingAgenteAMultiagente,
  bindingMultiagenteACanales,
  registrarAdaptadorConManifiesto,
  resolverAgenteConvergente,
} from '../src/canales/convergencia.js';
import { BindingsAgente, RegistroPlugins } from '../src/canales/registro.js';
import { hashCuerpoSkill } from '../src/canales/skill-md.js';
import { capabilitiesFor, channelIds } from '../src/channels/capabilities.js';
import { parseDiscordMessage } from '../src/channels/discord.js';
import { manifiestoCanalExterno, registrarCanalesExternos } from '../src/channels/externos.js';
import { parseMatrixSync } from '../src/channels/matrix.js';
import { ChannelRegistry } from '../src/channels/registry.js';
import { parseSlackEvent } from '../src/channels/slack.js';
import type { ChannelAdapter, Inbound } from '../src/channels/types.js';
import { WebChatChannel } from '../src/channels/webchat.js';
import { aprobadorGateNodosDaemon, arrancarNodosDaemon } from '../src/daemon/nodos-wiring.js';
import { DeviceRegistry } from '../src/dispositivos/registro.js';
import { AgentRegistry } from '../src/multiagente/bindings.js';
import { PairingNodos } from '../src/nodos/pairing.js';
import { RegistroNodos } from '../src/nodos/registro.js';
import {
  configNodosWs,
  esHostNodoPermitido,
  scopesDeDispositivo,
  TransporteNodosWs,
} from '../src/nodos/transporte-ws.js';

const temporales: string[] = [];
const transportes: TransporteNodosWs[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const transporte of transportes.splice(0)) await transporte.detener();
  for (const dir of temporales.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function dirTemporal(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pr8-nodos-'));
  temporales.push(dir);
  return dir;
}

/** Cliente de nodo de mentira: responde invoke con result y guarda welcome. */
function conectarNodo(
  puerto: number,
  hello: Record<string, unknown>,
  alInvocar: (invocacion: Record<string, unknown>) => unknown = () => ({ ok: true }),
): Promise<{ socket: WebSocket; welcome: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${puerto}`);
    sockets.push(socket);
    socket.once('error', reject);
    socket.once('open', () => socket.send(JSON.stringify(hello)));
    socket.on('message', (crudo) => {
      const mensaje = JSON.parse(crudo.toString('utf8')) as Record<string, unknown>;
      if (mensaje.tipo === 'welcome') resolve({ socket, welcome: mensaje });
      if (mensaje.tipo === 'error') reject(new Error(String(mensaje.mensaje)));
      if (mensaje.tipo === 'invoke') {
        socket.send(
          JSON.stringify({
            tipo: 'result',
            v: 1,
            invocacionId: mensaje.invocacionId,
            ok: true,
            datos: alInvocar(mensaje),
          }),
        );
      }
    });
  });
}

function helloBase(nodoId: string, capacidades: string[]): Record<string, unknown> {
  return {
    tipo: 'hello',
    v: 1,
    nodoId,
    nombre: 'Móvil de Nico',
    plataforma: 'ios',
    capacidades,
  };
}

async function montajeTransporte(
  opciones: {
    aprobadorGate?: ConstructorParameters<typeof RegistroNodos>[0]['aprobadorGate'];
    dispositivos?: DeviceRegistry | null;
  } = {},
) {
  const pairing = new PairingNodos();
  const registro = new RegistroNodos({ pairing, aprobadorGate: opciones.aprobadorGate });
  const transporte = new TransporteNodosWs({
    pairing,
    registro,
    dispositivos: opciones.dispositivos ?? null,
    host: '127.0.0.1',
    port: 0,
  });
  transportes.push(transporte);
  await transporte.arrancar();
  return { pairing, registro, transporte };
}

describe('transporte WS de nodos', () => {
  it('solo escucha en loopback o Tailscale, nunca en público', () => {
    expect(esHostNodoPermitido('127.0.0.1')).toBe(true);
    expect(esHostNodoPermitido('localhost')).toBe(true);
    expect(esHostNodoPermitido('::1')).toBe(true);
    expect(esHostNodoPermitido('100.109.106.23')).toBe(true);
    expect(esHostNodoPermitido('100.63.0.1')).toBe(false);
    expect(esHostNodoPermitido('0.0.0.0')).toBe(false);
    expect(esHostNodoPermitido('192.168.1.50')).toBe(false);
    expect(esHostNodoPermitido('8.8.8.8')).toBe(false);
    expect(configNodosWs({ PA_NODOS_WS_HOST: '0.0.0.0' }).config).toBeNull();
    expect(configNodosWs({}).config).toEqual({ host: '127.0.0.1', port: 18790 });
  });

  it('capacidades de dispositivo se traducen a scopes conservadores', () => {
    expect(scopesDeDispositivo(['avisos'])).toEqual(['notifications.send']);
    expect(scopesDeDispositivo(['voz', 'ubicacion'])).toEqual(['talk', 'location.get']);
    expect(scopesDeDispositivo(['calendario', 'contactos', 'archivos'])).toEqual([]);
  });

  it('hello con token de grant registra e invoca de ida y vuelta', async () => {
    const { pairing, transporte } = await montajeTransporte();
    const { codigo } = pairing.emitirCodigo(['talk', 'notifications.send']);
    const { token } = pairing.canjear(codigo, 'movil-nico');
    const { welcome } = await conectarNodo(
      transporte.puerto,
      { ...helloBase('movil-nico', ['talk', 'notifications']), token },
      (invocacion) => ({ comando: invocacion.comando }),
    );
    expect(welcome.nodoId).toBe('movil-nico');
    const resultado = await transporte.invocar({
      nodoId: 'movil-nico',
      comando: 'talk.speak',
      params: { texto: 'hola' },
      idempotencyKey: 'saludo-1',
    });
    expect(resultado.datos).toEqual({ comando: 'talk.speak' });
    expect(transporte.listar().map((n) => n.nodoId)).toEqual(['movil-nico']);
  });

  it('hello sin credencial o con token de otro nodo se deniega', async () => {
    const { pairing, transporte } = await montajeTransporte();
    await expect(
      conectarNodo(transporte.puerto, helloBase('movil-nico', ['talk'])),
    ).rejects.toThrow(/sin credencial/);
    const { codigo } = pairing.emitirCodigo(['talk']);
    const { token } = pairing.canjear(codigo, 'otro-nodo');
    await expect(
      conectarNodo(transporte.puerto, { ...helloBase('movil-nico', ['talk']), token }),
    ).rejects.toThrow(/no pertenece/);
  });

  it('secreto de dispositivo unifica identidad y revocar corta la sesión', async () => {
    const dispositivos = new DeviceRegistry(join(dirTemporal(), 'dispositivos.json'));
    const { code } = dispositivos.beginPairing(['avisos', 'voz']);
    const canje = dispositivos.confirmPairing(code, { name: 'Móvil', kind: 'movil' });
    if (!canje.ok) throw new Error('pairing de dispositivo falló en el test');
    const { transporte } = await montajeTransporte({ dispositivos });
    const { socket, welcome } = await conectarNodo(transporte.puerto, {
      ...helloBase(canje.device.id, ['talk', 'notifications']),
      dispositivoId: canje.device.id,
      secreto: canje.secret,
    });
    // La puerta del dispositivo devuelve token de sesión para reconectar.
    expect(typeof welcome.token).toBe('string');
    expect(welcome.scopes).toEqual(['notifications.send', 'talk']);
    const resultado = await transporte.invocar({
      nodoId: canje.device.id,
      comando: 'notifications.send',
      params: { texto: 'aviso' },
      idempotencyKey: 'aviso-1',
    });
    expect(resultado.datos).toEqual({ ok: true });
    // Revocar el dispositivo corta la sesión viva en el siguiente heartbeat.
    dispositivos.revoke(canje.device.id);
    const cerrado = new Promise<number>((resolve) => socket.once('close', resolve));
    socket.send(JSON.stringify({ tipo: 'heartbeat', v: 1, nodoId: canje.device.id }));
    await expect(cerrado).resolves.toBe(4401);
  });

  it('comando sensible pasa por la Gate del daemon y sin sí no se invoca', async () => {
    const preguntar = vi.fn(async (_pregunta: string) => false);
    const { pairing, transporte } = await montajeTransporte({
      aprobadorGate: aprobadorGateNodosDaemon(preguntar),
    });
    const { codigo } = pairing.emitirCodigo(['camera']);
    const { token } = pairing.canjear(codigo, 'movil-nico');
    const alInvocar = vi.fn(() => ({ foto: 'x' }));
    await conectarNodo(
      transporte.puerto,
      { ...helloBase('movil-nico', ['camera']), token },
      alInvocar,
    );
    await expect(
      transporte.invocar({
        nodoId: 'movil-nico',
        comando: 'camera.snapshot',
        params: { token: 'no-debe-salir-en-la-pregunta' },
        idempotencyKey: 'foto-1',
      }),
    ).rejects.toMatchObject({ codigo: 'gate-denegado' });
    expect(alInvocar).not.toHaveBeenCalled();
    expect(preguntar).toHaveBeenCalledOnce();
    const pregunta = preguntar.mock.calls[0]?.[0] ?? '';
    expect(pregunta).toContain('camera.snapshot');
    expect(pregunta).not.toContain('no-debe-salir-en-la-pregunta');
  });

  it('arranque del daemon apagado sin flag y declarado con host público', async () => {
    const dir = dirTemporal();
    const apagado = await arrancarNodosDaemon({ stateDir: dir, env: {} });
    expect(apagado.nodos).toBeNull();
    const publico = await arrancarNodosDaemon({
      stateDir: dir,
      env: { PA_NODOS_WS: '1', PA_NODOS_WS_HOST: '0.0.0.0' },
    });
    expect(publico.nodos).toBeNull();
    expect(publico.reason).toContain('no es loopback');
    const encendido = await arrancarNodosDaemon({
      stateDir: dir,
      env: { PA_NODOS_WS: '1', PA_NODOS_WS_PORT: '0' },
    });
    expect(encendido.nodos).not.toBeNull();
    await encendido.nodos?.detener();
  });
});

describe('bindings convergentes', () => {
  function agentes() {
    return new AgentRegistry(
      [
        { id: 'principal', workspaceDir: '/tmp/a', stateDir: '/tmp/a-state' },
        { id: 'laboral', workspaceDir: '/tmp/b', stateDir: '/tmp/b-state' },
      ],
      [],
      'principal',
    );
  }

  it('traduce bindings en los dos sentidos con el mismo vocabulario', () => {
    const binding = {
      id: 'trabajo',
      canal: 'slack',
      cuentaId: 'empresa',
      peerId: 'C123',
      peerTipo: 'grupo' as const,
      agenteId: 'laboral',
    };
    const multi = bindingAgenteAMultiagente(binding);
    expect(multi).toEqual({
      agentId: 'laboral',
      match: { channel: 'slack', accountId: 'empresa', peerKind: 'group', peerId: 'C123' },
    });
    expect(bindingMultiagenteACanales('trabajo', multi)).toMatchObject(binding);
    expect(() => bindingMultiagenteACanales('x', { agentId: 'principal', match: {} })).toThrow(
      /sin canal/,
    );
  });

  it('ambiguo no enruta, sin binding solo defecto si se pide, agente desconocido deniega', () => {
    const bindings = new BindingsAgente();
    bindings.anadir({ id: 'a', canal: 'slack', cuentaId: '*', agenteId: 'laboral' });
    bindings.anadir({ id: 'b', canal: 'slack', cuentaId: '*', agenteId: 'principal' });
    const destino = { canal: 'slack', cuentaId: 'empresa', peerId: 'U1', peerTipo: 'dm' as const };
    expect(
      resolverAgenteConvergente(bindings, agentes(), destino, { permitirDefecto: true }),
    ).toMatchObject({
      ok: false,
      motivo: 'ambiguo',
    });
    const sinBinding = { canal: 'discord', cuentaId: 'x', peerId: '1', peerTipo: 'dm' as const };
    expect(resolverAgenteConvergente(bindings, agentes(), sinBinding)).toMatchObject({
      ok: false,
      motivo: 'sin-binding',
    });
    expect(
      resolverAgenteConvergente(bindings, agentes(), sinBinding, { permitirDefecto: true }),
    ).toMatchObject({ ok: true, agenteId: 'principal', via: 'defecto' });
    const fantasma = new BindingsAgente();
    fantasma.anadir({ id: 'f', canal: 'matrix', cuentaId: '*', agenteId: 'fantasma' });
    expect(
      resolverAgenteConvergente(fantasma, agentes(), {
        canal: 'matrix',
        cuentaId: '@bot:s',
        peerId: '!sala:s',
        peerTipo: 'grupo',
      }),
    ).toMatchObject({ ok: false, motivo: 'agente-desconocido' });
  });

  it('ChannelRegistry adjunta agenteId y no enruta destinos ambiguos', async () => {
    const bindings = new BindingsAgente();
    bindings.anadir({ id: 'slack-laboral', canal: 'webchat', cuentaId: '*', agenteId: 'laboral' });
    const registry = new ChannelRegistry({ bindings, agentes: agentes() });
    const webchat = new WebChatChannel({ ownerId: 'dueno', account: 'panel' });
    registry.register(webchat);
    const recibidos: Inbound[] = [];
    await registry.startAll({
      onMessage: (inbound) => {
        recibidos.push(inbound);
      },
      log: () => {},
    });
    await webchat.recibir('hola');
    expect(recibidos).toHaveLength(1);
    expect(recibidos[0]?.agenteId).toBe('laboral');
    await registry.stopAll();
  });
});

describe('admisión SKILL.md sobre skills/', () => {
  function skillMd(cuerpo: string, extra = ''): string {
    return [
      '---',
      'name: resumir-audio',
      'description: Resume una nota de voz en tres frases.',
      'version: 1.0.0',
      'license: MIT',
      `sha256: ${hashCuerpoSkill(cuerpo)}`,
      extra,
      '---',
      cuerpo,
    ]
      .filter(Boolean)
      .join('\n');
  }

  it('skill firmada y con licencia entra como SkillDraft', () => {
    const cuerpo = '# Resumir audio\n\n- Transcribe el audio.\n- Resume en tres frases.';
    const admision = admitirSkillMdParaStore(skillMd(cuerpo), { env: {} });
    expect(admision.ok).toBe(true);
    if (admision.ok) {
      expect(admision.draft.name).toBe('resumir-audio');
      expect(admision.draft.steps).toEqual(['Transcribe el audio.', 'Resume en tres frases.']);
      expect(admision.draft.category).toBe('importada');
    }
  });

  it('sin licencia, con hash roto o con scripts sin sandbox no entra', () => {
    const cuerpo = 'Haz la cosa con cuidado y verifica el resultado antes de terminar.';
    const sinLicencia = skillMd(cuerpo).replace('license: MIT\n', '');
    expect(admitirSkillMdParaStore(sinLicencia, { env: {} }).ok).toBe(false);
    const hashRoto = skillMd(cuerpo).replace(/sha256: [0-9a-f]{64}/, `sha256: ${'0'.repeat(64)}`);
    expect(admitirSkillMdParaStore(hashRoto, { env: {} }).ok).toBe(false);
    const conScripts = skillMd(cuerpo, 'scripts: true');
    expect(admitirSkillMdParaStore(conScripts, { env: {} }).ok).toBe(false);
    expect(admitirSkillMdParaStore(conScripts, { env: {}, sandboxDisponible: true }).ok).toBe(true);
  });
});

describe('adaptadores externos tras flags', () => {
  it('la tabla de capacidades declara los cuatro con aprobaciones por código', () => {
    for (const canal of ['slack', 'discord', 'matrix', 'webchat']) {
      expect(channelIds()).toContain(canal);
      expect(capabilitiesFor(canal, {})?.approvals).toBe('codigo');
      expect(capabilitiesFor(canal, {})?.state).toBe('flag-apagado');
    }
    expect(capabilitiesFor('slack', { PA_SLACK_CANAL: '1' })?.state).toBe('flag-encendido');
  });

  it('parsers oficiales: solo el dueño autorizado, bots fuera', () => {
    const slack = parseSlackEvent(
      {
        type: 'events_api',
        payload: {
          event: {
            type: 'message',
            user: 'U_DUENO',
            channel: 'D1',
            channel_type: 'im',
            text: 'hola',
            ts: '1700000000.000100',
          },
        },
      },
      { appToken: 'xapp-x', botToken: 'xoxb-x', ownerIds: ['U_DUENO'], account: 'slack' },
    );
    expect(slack).toMatchObject({ channel: 'slack', authorised: true, chatId: 'D1' });
    const discord = parseDiscordMessage(
      {
        op: 0,
        t: 'MESSAGE_CREATE',
        d: {
          id: 'm1',
          channel_id: 'c1',
          content: 'hola',
          author: { id: '999', username: 'otro' },
        },
      },
      { botToken: 'x', ownerIds: ['111'], account: 'discord' },
    );
    expect(discord).toMatchObject({ channel: 'discord', authorised: false });
    const matrix = parseMatrixSync(
      {
        rooms: {
          join: {
            '!sala:servidor': {
              timeline: {
                events: [
                  {
                    type: 'm.room.message',
                    event_id: '$e1',
                    sender: '@dueno:servidor',
                    content: { msgtype: 'm.text', body: 'hola' },
                  },
                  {
                    type: 'm.room.message',
                    event_id: '$e2',
                    sender: '@bot:servidor',
                    content: { msgtype: 'm.text', body: 'eco propio' },
                  },
                ],
              },
            },
          },
        },
      },
      {
        homeserver: 'https://servidor',
        accessToken: 'x',
        botId: '@bot:servidor',
        ownerIds: ['@dueno:servidor'],
      },
    );
    expect(matrix).toHaveLength(1);
    expect(matrix[0]).toMatchObject({ channel: 'matrix', authorised: true });
  });

  it('sin flag no registra nada; con flag y sin cuenta declara el motivo', async () => {
    const registry = new ChannelRegistry({ env: {} });
    const apagados = await registrarCanalesExternos(registry, {});
    expect(apagados.every((e) => !e.registrado && !e.reason)).toBe(true);
    expect(registry.all()).toHaveLength(0);
    const sinCuenta = await registrarCanalesExternos(registry, { PA_SLACK_CANAL: '1' });
    expect(sinCuenta.find((e) => e.canal === 'slack')?.reason).toContain('PA_SLACK_APP_TOKEN');
    expect(registry.all()).toHaveLength(0);
  });

  it('webchat se registra por manifiesto y enruta entrada/salida', async () => {
    const registry = new ChannelRegistry({ env: { PA_WEBCHAT_CANAL: '1' } });
    const estados = await registrarCanalesExternos(registry, { PA_WEBCHAT_CANAL: '1' });
    expect(estados.find((e) => e.canal === 'webchat')).toMatchObject({ registrado: true });
    const webchat = registry.get('webchat') as WebChatChannel;
    const recibidos: Inbound[] = [];
    await registry.startAll({
      onMessage: (inbound) => {
        recibidos.push(inbound);
      },
      log: () => {},
    });
    await webchat.recibir('hola panel');
    await webchat.recibir('soy otro', { userId: 'intruso' });
    expect(recibidos.map((r) => r.authorised)).toEqual([true, false]);
    await registry.broadcast({ channel: 'webchat', chatId: 'panel', text: 'respuesta' });
    expect(webchat.salientes.map((s) => s.text)).toEqual(['respuesta']);
    await registry.stopAll();
  });

  it('manifiesto de otro canal no registra el adaptador y no deja plugin suelto', async () => {
    const registry = new ChannelRegistry({ env: {} });
    const plugins = new RegistroPlugins();
    const adaptador: ChannelAdapter = {
      name: 'slack',
      account: 'slack',
      start: async () => {},
      send: async () => null,
      stop: async () => {},
      isReady: () => false,
    };
    await expect(
      registrarAdaptadorConManifiesto(
        registry,
        plugins,
        adaptador,
        manifiestoCanalExterno('discord'),
      ),
    ).rejects.toThrow(/declara el canal/);
    expect(registry.all()).toHaveLength(0);
    expect(plugins.listar()).toHaveLength(0);
  });
});
