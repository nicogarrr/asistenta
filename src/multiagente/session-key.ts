// Session keys jerárquicas, estilo OpenClaw:
//
//   agent:<agentId>:<channel>:<kind>:<id>[:thread:<threadId>]
//   agent:<agentId>:subagent:<id>            (hijo de una sesión del agente)
//   agent:<agentId>:cron:<jobId>
//   agent:<agentId>:main                     (sesión principal del agente)
//
// La clave lleva el agente dentro: una sesión pertenece a un único agente y
// eso se puede comprobar sin consultar ningún registro (aislamiento). Los
// segmentos son slugs cerrados; nada de `..`, espacios ni separadores que
// permitan colarse en la sesión de otro.

export type SessionKind = 'direct' | 'group' | 'channel' | 'thread';

export interface ParsedSessionKey {
  agentId: string;
  /** 'main' | 'subagent' | 'cron' | canal (telegram, whatsapp, web…). */
  scope: string;
  kind?: SessionKind | 'subagent' | 'cron' | 'main';
  id?: string;
  threadId?: string;
  raw: string;
}

const SEGMENT_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const KINDS: ReadonlySet<string> = new Set(['direct', 'group', 'channel', 'thread']);

export function isValidSegment(value: unknown): value is string {
  return typeof value === 'string' && SEGMENT_RE.test(value) && !value.includes('..');
}

function requireSegment(value: string, name: string): string {
  if (!isValidSegment(value)) {
    throw new Error(`${name} inválido: ${JSON.stringify(value)} (slug minúscula, máx. 64)`);
  }
  return value;
}

export function mainSessionKey(agentId: string): string {
  return `agent:${requireSegment(agentId, 'agentId')}:main`;
}

export function channelSessionKey(input: {
  agentId: string;
  channel: string;
  kind: SessionKind;
  id: string;
  threadId?: string;
}): string {
  const base = [
    'agent',
    requireSegment(input.agentId, 'agentId'),
    requireSegment(input.channel, 'channel'),
    input.kind,
    requireSegment(input.id, 'id'),
  ].join(':');
  return input.threadId ? `${base}:thread:${requireSegment(input.threadId, 'threadId')}` : base;
}

export function subagentSessionKey(agentId: string, subagentId: string): string {
  return `agent:${requireSegment(agentId, 'agentId')}:subagent:${requireSegment(subagentId, 'subagentId')}`;
}

export function cronSessionKey(agentId: string, jobId: string): string {
  return `agent:${requireSegment(agentId, 'agentId')}:cron:${requireSegment(jobId, 'jobId')}`;
}

/** Parsea y valida una session key. `undefined` si no encaja en la gramática. */
export function parseSessionKey(raw: unknown): ParsedSessionKey | undefined {
  if (typeof raw !== 'string' || raw.length > 320) return undefined;
  const parts = raw.split(':');
  if (parts[0] !== 'agent' || !isValidSegment(parts[1])) return undefined;
  const agentId = parts[1] as string;
  const scope = parts[2];
  if (!isValidSegment(scope)) return undefined;

  if (scope === 'main') {
    return parts.length === 3 ? { agentId, scope, kind: 'main', raw } : undefined;
  }
  if (scope === 'subagent' || scope === 'cron') {
    if (parts.length !== 4 || !isValidSegment(parts[3])) return undefined;
    return { agentId, scope, kind: scope, id: parts[3], raw };
  }
  // Canal: agent:<id>:<channel>:<kind>:<id>[:thread:<threadId>]
  const kind = parts[3];
  if (!kind || !KINDS.has(kind) || !isValidSegment(parts[4])) return undefined;
  if (parts.length === 5) {
    return { agentId, scope, kind: kind as SessionKind, id: parts[4], raw };
  }
  if (parts.length === 7 && parts[5] === 'thread' && isValidSegment(parts[6])) {
    return {
      agentId,
      scope,
      kind: kind as SessionKind,
      id: parts[4],
      threadId: parts[6],
      raw,
    };
  }
  return undefined;
}

export function isValidSessionKey(raw: unknown): raw is string {
  return parseSessionKey(raw) !== undefined;
}

/** Agente dueño de la sesión, o `undefined` si la clave no es válida. */
export function sessionAgentId(raw: unknown): string | undefined {
  return parseSessionKey(raw)?.agentId;
}

/** ¿Pertenece la sesión a este agente? La comprobación de aislamiento básica:
 * un agente nunca opera sobre sesiones de otro. */
export function sessionBelongsToAgent(raw: unknown, agentId: string): boolean {
  return sessionAgentId(raw) === agentId;
}

/** Sesión padre de un hilo (sin `:thread:<id>`); `undefined` si no es hilo. */
export function parentSessionKey(raw: string): string | undefined {
  const parsed = parseSessionKey(raw);
  if (!parsed?.threadId) return undefined;
  return raw.slice(0, raw.length - `:thread:${parsed.threadId}`.length);
}

export function isThreadOf(raw: string, parent: string): boolean {
  return parentSessionKey(raw) === parent;
}
