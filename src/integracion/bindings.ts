/**
 * Configuración multiagente y resolución única de bindings.
 *
 * Una sola fuente (`<estado>/agentes.json` o `PA_AGENTES_JSON`) alimenta a
 * la vez el registro de agentes aislados (`src/multiagente/`) y los
 * bindings canal/cuenta/peer → agente (`src/canales/`): no hay dos listas
 * que puedan divergir. La resolución es siempre `BindingsAgente`
 * (fail-closed en empate); sin bindings configurados atiende el agente por
 * defecto, como hasta ahora, y con bindings un destino sin binding o
 * ambiguo NO enruta a nadie.
 *
 * Formato:
 * {
 *   "defaultAgentId": "main",
 *   "agents": [
 *     {"id":"main","workspaceDir":"...","stateDir":"..."},
 *     {"id":"trabajo","workspaceDir":"...","stateDir":"...",
 *      "toolsDeny":["shell"],"model":"..."}
 *   ],
 *   "bindings": [
 *     {"id":"tg-trabajo","canal":"telegram","cuentaId":"*",
 *      "peerId":"-100123","peerTipo":"grupo","agenteId":"trabajo"}
 *   ]
 * }
 * Sin fichero ni env: un agente `main` sobre el workspace/estado reales.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TipoPeer } from '../canales/index.js';
import { type BindingAgente, BindingsAgente, type DestinoMensaje } from '../canales/index.js';
import type { Inbound } from '../channels/types.js';
import { type AgentBinding, type AgentDefinition, AgentRegistry } from '../multiagente/index.js';
import { channelSessionKey, mainSessionKey, parseSessionKey } from '../multiagente/index.js';

export interface ConfigAgentes {
  agents: AgentDefinition[];
  bindings: BindingAgente[];
  defaultAgentId: string;
}

export type ResolucionAgente =
  | { ok: true; agent: AgentDefinition; sessionKey: string; binding?: BindingAgente }
  | { ok: false; motivo: 'sin-binding' | 'ambiguo'; detalle: string };

function esObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function texto(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function listaTexto(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === 'string' && x.trim() !== '');
  return out.length ? out : undefined;
}

/** Valida la config cruda. Lanza con el motivo: una config a medias no arranca en silencio. */
export function parseConfigAgentes(crudo: unknown): ConfigAgentes {
  if (!esObjeto(crudo)) throw new Error('agentes: la configuración debe ser un objeto JSON');
  const agentsCrudos = Array.isArray(crudo.agents) ? crudo.agents : [];
  if (agentsCrudos.length === 0) throw new Error('agentes: falta la lista "agents"');
  const agents: AgentDefinition[] = agentsCrudos.map((a, i) => {
    if (!esObjeto(a)) throw new Error(`agentes: agents[${i}] debe ser un objeto`);
    const id = texto(a.id);
    const workspaceDir = texto(a.workspaceDir);
    const stateDir = texto(a.stateDir);
    if (!id || !workspaceDir || !stateDir) {
      throw new Error(`agentes: agents[${i}] necesita id, workspaceDir y stateDir`);
    }
    return {
      id,
      workspaceDir,
      stateDir,
      ...(listaTexto(a.toolsAllow) ? { toolsAllow: listaTexto(a.toolsAllow) } : {}),
      ...(listaTexto(a.toolsDeny) ? { toolsDeny: listaTexto(a.toolsDeny) } : {}),
      ...(texto(a.model) ? { model: texto(a.model) } : {}),
    };
  });
  const ids = new Set(agents.map((a) => a.id));
  const bindingsCrudos = Array.isArray(crudo.bindings) ? crudo.bindings : [];
  const bindings: BindingAgente[] = bindingsCrudos.map((b, i) => {
    if (!esObjeto(b)) throw new Error(`agentes: bindings[${i}] debe ser un objeto`);
    const agenteId = texto(b.agenteId);
    if (!ids.has(agenteId)) {
      throw new Error(`agentes: bindings[${i}] apunta a un agente desconocido: ${agenteId}`);
    }
    const peerTipo = texto(b.peerTipo);
    return {
      id: texto(b.id) || `binding-${i}`,
      canal: texto(b.canal) || '*',
      cuentaId: texto(b.cuentaId) || '*',
      ...(texto(b.peerId) ? { peerId: texto(b.peerId) } : {}),
      ...(peerTipo ? { peerTipo: peerTipo as TipoPeer } : {}),
      agenteId,
      ...(typeof b.prioridad === 'number' ? { prioridad: b.prioridad } : {}),
      ...(typeof b.habilitado === 'boolean' ? { habilitado: b.habilitado } : {}),
    };
  });
  const defaultAgentId = texto(crudo.defaultAgentId) || (agents[0] as AgentDefinition).id;
  if (!ids.has(defaultAgentId)) {
    throw new Error(`agentes: defaultAgentId desconocido: ${defaultAgentId}`);
  }
  return { agents, bindings, defaultAgentId };
}

/** Config por defecto: el agente de siempre, sobre el estado real. */
export function configAgentesPorDefecto(stateDir: string, workspaceDir: string): ConfigAgentes {
  return {
    agents: [{ id: 'main', workspaceDir, stateDir }],
    bindings: [],
    defaultAgentId: 'main',
  };
}

/**
 * Carga la config: `PA_AGENTES_JSON` manda; si no, `<estado>/agentes.json`;
 * si no hay ninguno, el agente por defecto. Un JSON roto lanza (fail-closed:
 * mejor no arrancar multiagente que enrutar al agente equivocado).
 */
export function cargarConfigAgentes(opts: {
  stateDir: string;
  workspaceDir: string;
  env?: NodeJS.ProcessEnv;
  leerFichero?: (ruta: string) => string | null;
}): ConfigAgentes {
  const env = opts.env ?? process.env;
  const leer =
    opts.leerFichero ?? ((ruta: string) => (existsSync(ruta) ? readFileSync(ruta, 'utf8') : null));
  const deEnv = env.PA_AGENTES_JSON?.trim();
  if (deEnv) return parseConfigAgentes(JSON.parse(deEnv) as unknown);
  const deFichero = leer(join(opts.stateDir, 'agentes.json'));
  if (deFichero?.trim()) return parseConfigAgentes(JSON.parse(deFichero) as unknown);
  return configAgentesPorDefecto(opts.stateDir, opts.workspaceDir);
}

const PEER_KIND: Record<TipoPeer, AgentBinding['match']['peerKind']> = {
  dm: 'direct',
  grupo: 'grupo',
  canal: 'channel',
  hilo: 'thread',
};

/** Segmento de session key desde un id de canal real (negativos, mayúsculas, @…). */
export function segmentoSesion(id: string): string {
  const limpio = id
    .toLowerCase()
    .replace(/^-/, 'n-')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return limpio || 'sin-id';
}

/** Destino de binding desde un inbound real. */
export function destinoDeInbound(
  inbound: Pick<Inbound, 'channel' | 'account' | 'chatId' | 'isGroup' | 'threadId'>,
): DestinoMensaje {
  return {
    canal: inbound.channel,
    cuentaId: inbound.account || '*',
    peerId: inbound.chatId,
    peerTipo: inbound.threadId ? 'hilo' : inbound.isGroup ? 'grupo' : 'dm',
  };
}

/** Session key jerárquica de una conversación real atendida por un agente. */
export function sessionKeyDeInbound(
  agentId: string,
  inbound: Pick<Inbound, 'channel' | 'chatId' | 'isGroup' | 'threadId'>,
): string {
  return channelSessionKey({
    agentId,
    channel: segmentoSesion(inbound.channel),
    kind: inbound.threadId ? 'thread' : inbound.isGroup ? 'group' : 'direct',
    id: segmentoSesion(inbound.chatId),
    ...(inbound.threadId ? { threadId: segmentoSesion(inbound.threadId) } : {}),
  });
}

/**
 * El enrutador único: registro de agentes (aislamiento) + bindings de
 * canales (resolución). Lo usan el inbound del daemon, el gateway de /app
 * y Canvas/nodos para validar sesiones.
 */
export class EnrutadorAgentes {
  readonly registry: AgentRegistry;
  readonly #bindings = new BindingsAgente();
  readonly #hayBindings: boolean;
  readonly defaultAgentId: string;

  constructor(config: ConfigAgentes) {
    this.defaultAgentId = config.defaultAgentId;
    this.#hayBindings = config.bindings.length > 0;
    for (const binding of config.bindings) this.#bindings.anadir(binding);
    this.registry = new AgentRegistry(
      config.agents,
      config.bindings.map((b) => ({
        agentId: b.agenteId,
        match: {
          ...(b.canal !== '*' ? { channel: b.canal } : {}),
          ...(b.cuentaId !== '*' ? { accountId: b.cuentaId } : {}),
          ...(b.peerTipo ? { peerKind: PEER_KIND[b.peerTipo] } : {}),
          ...(b.peerId !== undefined ? { peerId: b.peerId } : {}),
        },
      })),
      config.defaultAgentId,
    );
  }

  get hayBindings(): boolean {
    return this.#hayBindings;
  }

  agentes(): AgentDefinition[] {
    return this.registry.list();
  }

  /** Agente dueño de una session key, si la clave es válida y el agente existe. */
  agenteDeSesion(sessionKey: string): AgentDefinition | undefined {
    const parsed = parseSessionKey(sessionKey);
    return parsed ? this.registry.get(parsed.agentId) : undefined;
  }

  /** ¿Puede este agente usar esta herramienta? (deny gana; ver AgentContext). */
  puedeUsarHerramienta(agentId: string, tool: string): boolean {
    return this.registry.context(agentId).canUseTool(tool);
  }

  /**
   * Qué agente atiende un destino. Sin bindings configurados: el de
   * defecto (comportamiento histórico). Con bindings: resolución
   * fail-closed de canales, sin caer al defecto en silencio.
   */
  resolver(destino: DestinoMensaje): ResolucionAgente {
    const sessionKey = (agentId: string) =>
      channelSessionKey({
        agentId,
        channel: segmentoSesion(destino.canal),
        kind:
          destino.peerTipo === 'grupo'
            ? 'group'
            : destino.peerTipo === 'canal'
              ? 'channel'
              : destino.peerTipo === 'hilo'
                ? 'thread'
                : 'direct',
        id: segmentoSesion(destino.peerId),
      });
    if (!this.#hayBindings) {
      const agent = this.registry.get(this.defaultAgentId) as AgentDefinition;
      return { ok: true, agent, sessionKey: sessionKey(agent.id) };
    }
    const resolucion = this.#bindings.resolver(destino);
    if (!resolucion.ok) return resolucion;
    const agent = this.registry.get(resolucion.agenteId) as AgentDefinition;
    return { ok: true, agent, sessionKey: sessionKey(agent.id), binding: resolucion.binding };
  }

  /** Resolución desde un inbound real, con su session key exacta (hilo incluido). */
  resolverInbound(
    inbound: Pick<Inbound, 'channel' | 'account' | 'chatId' | 'isGroup' | 'threadId'>,
  ): ResolucionAgente {
    const resolucion = this.resolver(destinoDeInbound(inbound));
    if (!resolucion.ok) return resolucion;
    return { ...resolucion, sessionKey: sessionKeyDeInbound(resolucion.agent.id, inbound) };
  }

  sessionKeyPrincipal(agentId: string): string {
    return mainSessionKey(agentId);
  }
}
