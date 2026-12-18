// Agentes aislados y bindings, estilo OpenClaw: varios agentes conviven en
// el mismo proceso, cada uno con su workspace, su estado y sus herramientas,
// y un binding decide qué agente atiende cada canal/cuenta/par. Gana el
// binding más específico; sin binding, el agente por defecto.
//
// El aislamiento no es decorativo: el contexto de un agente solo puede tocar
// sesiones suyas (la session key lleva el agente dentro) y rutas dentro de
// su workspace/estado. `assertOwnsSession` y `resolveInside` son las dos
// puertas; todo lo demás debería pasar por ellas.

import { isAbsolute, join, resolve, sep } from 'node:path';
import { isValidSegment, sessionBelongsToAgent } from './session-key.js';

export interface AgentDefinition {
  id: string;
  /** Directorio de trabajo propio (ficheros, skills locales). */
  workspaceDir: string;
  /** Directorio de estado propio (sesiones, memoria). */
  stateDir: string;
  /** Herramientas permitidas; vacío/ausente = todas las del proceso. */
  toolsAllow?: string[];
  /** Herramientas prohibidas aunque estén permitidas. */
  toolsDeny?: string[];
  model?: string;
}

export interface AgentBinding {
  agentId: string;
  match: {
    channel?: string;
    accountId?: string;
    /** Tipo de par: 'direct' | 'group' | 'channel'. */
    peerKind?: string;
    peerId?: string;
  };
}

export interface BindingQuery {
  channel: string;
  accountId?: string;
  peerKind?: string;
  peerId?: string;
}

export interface AgentContext {
  agent: AgentDefinition;
  /** Lanza si la sesión no es de este agente. */
  assertOwnsSession(sessionKey: string): void;
  /** Ruta dentro del workspace del agente; lanza si se sale de él. */
  workspacePath(...parts: string[]): string;
  /** Ruta dentro del estado del agente; lanza si se sale de él. */
  statePath(...parts: string[]): string;
  /** ¿Puede usar esta herramienta? Deny gana a allow. */
  canUseTool(tool: string): boolean;
}

function specificity(binding: AgentBinding): number {
  const m = binding.match;
  return (m.peerId ? 8 : 0) + (m.peerKind ? 4 : 0) + (m.accountId ? 2 : 0) + (m.channel ? 1 : 0);
}

function matches(binding: AgentBinding, query: BindingQuery): boolean {
  const m = binding.match;
  if (m.channel !== undefined && m.channel !== query.channel) return false;
  if (m.accountId !== undefined && m.accountId !== query.accountId) return false;
  if (m.peerKind !== undefined && m.peerKind !== query.peerKind) return false;
  if (m.peerId !== undefined && m.peerId !== query.peerId) return false;
  return true;
}

function resolveInside(base: string, parts: string[]): string {
  if (parts.some((part) => isAbsolute(part))) {
    throw new Error(`ruta fuera del directorio del agente: ${parts.join('/')}`);
  }
  const root = resolve(base);
  const target = resolve(join(root, ...parts));
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error(`ruta fuera del directorio del agente: ${parts.join('/')}`);
  }
  return target;
}

export class AgentRegistry {
  private readonly agents = new Map<string, AgentDefinition>();
  private readonly bindings: AgentBinding[] = [];
  private readonly defaultAgentId: string;

  constructor(agents: AgentDefinition[], bindings: AgentBinding[] = [], defaultAgentId?: string) {
    if (agents.length === 0) throw new Error('hace falta al menos un agente');
    const workspaces = new Set<string>();
    const states = new Set<string>();
    for (const agent of agents) {
      if (!isValidSegment(agent.id)) throw new Error(`id de agente inválido: ${agent.id}`);
      if (this.agents.has(agent.id)) throw new Error(`agente duplicado: ${agent.id}`);
      // Dos agentes compartiendo workspace o estado no están aislados.
      const workspace = resolve(agent.workspaceDir);
      const state = resolve(agent.stateDir);
      if (workspaces.has(workspace)) throw new Error(`workspace compartido: ${workspace}`);
      if (states.has(state)) throw new Error(`estado compartido: ${state}`);
      workspaces.add(workspace);
      states.add(state);
      this.agents.set(agent.id, agent);
    }
    for (const binding of bindings) {
      if (!this.agents.has(binding.agentId)) {
        throw new Error(`binding hacia un agente desconocido: ${binding.agentId}`);
      }
      this.bindings.push(binding);
    }
    const fallback = defaultAgentId ?? (agents[0] as AgentDefinition).id;
    if (!this.agents.has(fallback)) throw new Error(`agente por defecto desconocido: ${fallback}`);
    this.defaultAgentId = fallback;
  }

  get(agentId: string): AgentDefinition | undefined {
    return this.agents.get(agentId);
  }

  list(): AgentDefinition[] {
    return [...this.agents.values()];
  }

  /** Agente que atiende esta conversación: el binding más específico que
   * encaje, o el por defecto. A igual especificidad gana el primero
   * declarado, para que el orden de la config signifique algo. */
  resolveAgent(query: BindingQuery): AgentDefinition {
    let best: AgentBinding | undefined;
    let bestScore = -1;
    for (const binding of this.bindings) {
      if (!matches(binding, query)) continue;
      const score = specificity(binding);
      if (score > bestScore) {
        best = binding;
        bestScore = score;
      }
    }
    const agentId = best?.agentId ?? this.defaultAgentId;
    return this.agents.get(agentId) as AgentDefinition;
  }

  context(agentId: string): AgentContext {
    const agent = this.agents.get(agentId);
    if (!agent) throw new Error(`agente desconocido: ${agentId}`);
    return {
      agent,
      assertOwnsSession(sessionKey: string): void {
        if (!sessionBelongsToAgent(sessionKey, agent.id)) {
          throw new Error(`la sesión ${sessionKey} no pertenece al agente ${agent.id}`);
        }
      },
      workspacePath: (...parts: string[]) => resolveInside(agent.workspaceDir, parts),
      statePath: (...parts: string[]) => resolveInside(agent.stateDir, parts),
      canUseTool(tool: string): boolean {
        if (agent.toolsDeny?.includes(tool)) return false;
        if (agent.toolsAllow && agent.toolsAllow.length > 0) {
          return agent.toolsAllow.includes(tool);
        }
        return true;
      },
    };
  }
}
