/**
 * Convergencia de las tres piezas que crecieron por separado:
 *
 * 1. **Bindings**: `BindingsAgente` (canales/registro.ts, fail-closed,
 *    peer dm/grupo/canal/hilo) y `AgentRegistry` (multiagente/bindings.ts,
 *    agente por defecto, peer direct/group/channel) decían lo mismo con
 *    dos vocabularios. Aquí se traducen en los dos sentidos y se resuelve
 *    con una sola semántica declarada: gana el binding más específico;
 *    la ambigüedad no enruta a nadie nunca; sin binding solo se cae al
 *    agente por defecto si el llamante lo pide expresamente
 *    (`permitirDefecto`), porque en canales «sin binding» era denegar.
 * 2. **SKILL.md sobre skills/**: una skill de terceros en formato
 *    OpenClaw/agentskills solo entra en el almacén de skills si pasa
 *    `admitirSkill` (licencia + hash del cuerpo + requisitos del entorno).
 *    El resultado es un `SkillDraft` normal: una vez admitida es una skill
 *    más, sin puerta trasera ni formato paralelo en disco.
 * 3. **Plugins sobre ChannelRegistry**: registrar un adaptador real exige
 *    manifiesto válido y activo en `RegistroPlugins` antes de tocar el
 *    `ChannelRegistry` que enruta mensajes; si el registro de canales
 *    rechaza el adaptador, el plugin se detiene y desregistra (nada queda
 *    activo sin canal ni canal sin manifiesto).
 */
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelAdapter } from '../channels/types.js';
import type { AgentBinding, AgentRegistry, BindingQuery } from '../multiagente/bindings.js';
import type { SkillDraft } from '../skills/types.js';
import type { CapacidadPlugin, TipoPeer } from './manifiesto.js';
import { CAPACIDADES_CON_GATE } from './manifiesto.js';
import type { BindingAgente, BindingsAgente, DestinoMensaje, RegistroPlugins } from './registro.js';
import type { AdmisionSkill, EntornoSkill, SkillMd } from './skill-md.js';
import { admitirSkill, parsearSkillMd } from './skill-md.js';

/* ------------------------------------------------------------------ */
/* Bindings: un vocabulario, una semántica                             */
/* ------------------------------------------------------------------ */

const PEER_A_MULTIAGENTE: Record<TipoPeer, string> = {
  dm: 'direct',
  grupo: 'group',
  canal: 'channel',
  hilo: 'thread',
};

const PEER_DESDE_MULTIAGENTE: Record<string, TipoPeer> = {
  direct: 'dm',
  dm: 'dm',
  group: 'grupo',
  grupo: 'grupo',
  channel: 'canal',
  canal: 'canal',
  thread: 'hilo',
  hilo: 'hilo',
};

export function peerTipoMultiagente(peerTipo: TipoPeer): string {
  return PEER_A_MULTIAGENTE[peerTipo];
}

export function peerTipoDesdeMultiagente(peerKind: string | undefined): TipoPeer | undefined {
  return peerKind ? PEER_DESDE_MULTIAGENTE[peerKind] : undefined;
}

/** Binding de canales → binding multiagente (cuenta «*» = sin cuenta). */
export function bindingAgenteAMultiagente(binding: BindingAgente): AgentBinding {
  return {
    agentId: binding.agenteId,
    match: {
      channel: binding.canal,
      ...(binding.cuentaId !== '*' ? { accountId: binding.cuentaId } : {}),
      ...(binding.peerTipo ? { peerKind: peerTipoMultiagente(binding.peerTipo) } : {}),
      ...(binding.peerId !== undefined ? { peerId: binding.peerId } : {}),
    },
  };
}

/** Binding multiagente → binding de canales (hace falta id y canal). */
export function bindingMultiagenteACanales(id: string, binding: AgentBinding): BindingAgente {
  if (!binding.match.channel) {
    throw new Error(
      'binding multiagente sin canal: en canales el canal es obligatorio (fail-closed)',
    );
  }
  const peerTipo = peerTipoDesdeMultiagente(binding.match.peerKind);
  return {
    id,
    canal: binding.match.channel,
    cuentaId: binding.match.accountId ?? '*',
    ...(binding.match.peerId !== undefined ? { peerId: binding.match.peerId } : {}),
    ...(peerTipo ? { peerTipo } : {}),
    agenteId: binding.agentId,
    habilitado: true,
  };
}

export type ResolucionConvergente =
  | { ok: true; agenteId: string; via: 'binding' | 'defecto'; bindingId?: string }
  | { ok: false; motivo: 'sin-binding' | 'ambiguo' | 'agente-desconocido'; detalle: string };

/**
 * Qué agente atiende un destino, con las dos piezas de acuerdo: resuelven
 * los bindings de canales (especificidad + ambigüedad fail-closed) y el
 * agente resultante tiene que existir en el registro multiagente. Sin
 * binding, el defecto multiagente solo entra con `permitirDefecto`.
 */
export function resolverAgenteConvergente(
  bindings: BindingsAgente,
  agentes: AgentRegistry,
  destino: DestinoMensaje,
  opciones: { permitirDefecto?: boolean } = {},
): ResolucionConvergente {
  const resolucion = bindings.resolver(destino);
  if (resolucion.ok) {
    if (!agentes.get(resolucion.agenteId)) {
      return {
        ok: false,
        motivo: 'agente-desconocido',
        detalle: `el binding «${resolucion.binding.id}» apunta al agente desconocido «${resolucion.agenteId}»`,
      };
    }
    return {
      ok: true,
      agenteId: resolucion.agenteId,
      via: 'binding',
      bindingId: resolucion.binding.id,
    };
  }
  if (resolucion.motivo === 'ambiguo' || !opciones.permitirDefecto) {
    return { ok: false, motivo: resolucion.motivo, detalle: resolucion.detalle };
  }
  const consulta: BindingQuery = {
    channel: destino.canal,
    accountId: destino.cuentaId,
    peerKind: peerTipoMultiagente(destino.peerTipo),
    peerId: destino.peerId,
  };
  return { ok: true, agenteId: agentes.resolveAgent(consulta).id, via: 'defecto' };
}

/** Destino de binding desde un entrante normalizado del ChannelRegistry. */
export function destinoDeEntrante(entrante: {
  channel: string;
  account: string;
  chatId: string;
  isGroup?: boolean;
  threadId?: string;
}): DestinoMensaje {
  return {
    canal: entrante.channel,
    cuentaId: entrante.account,
    peerId: entrante.chatId,
    peerTipo: entrante.threadId ? 'hilo' : entrante.isGroup ? 'grupo' : 'dm',
  };
}

/* ------------------------------------------------------------------ */
/* SKILL.md: admisión antes de entrar en skills/                       */
/* ------------------------------------------------------------------ */

/** Binarios de la lista que existen de verdad en el PATH (sin ejecutar nada). */
export function binsEnPath(
  bins: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Set<string> {
  const directorios = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const extensiones = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  const presentes = new Set<string>();
  for (const bin of bins) {
    const existe = directorios.some((dir) =>
      extensiones.some((ext) => {
        try {
          accessSync(join(dir, `${bin}${ext}`), constants.X_OK);
          return true;
        } catch {
          return false;
        }
      }),
    );
    if (existe) presentes.add(bin);
  }
  return presentes;
}

/**
 * Entorno real para `admitirSkill`: nombres de variables presentes (nunca
 * valores), plataforma y capacidades concedidas por el dueño. Los binarios
 * se comprueban contra el PATH solo para los que la skill declara.
 */
export function entornoSkillDesdeProceso(
  skill: SkillMd,
  opciones: {
    env?: NodeJS.ProcessEnv;
    capacidadesConcedidas?: Iterable<CapacidadPlugin>;
    sandboxDisponible?: boolean;
  } = {},
): EntornoSkill {
  const env = opciones.env ?? process.env;
  return {
    binsDisponibles: binsEnPath(skill.requisitos.bins, env),
    envPresentes: new Set(Object.keys(env).filter((clave) => env[clave] !== undefined)),
    plataforma: process.platform,
    capacidadesConcedidas: new Set(opciones.capacidadesConcedidas ?? []),
    sandboxDisponible: opciones.sandboxDisponible ?? false,
  };
}

export type AdmisionSkillParaStore =
  | { ok: true; skill: SkillMd; draft: SkillDraft }
  | { ok: false; errores: string[] };

/**
 * Puerta única de una SKILL.md de terceros hacia el almacén de skills:
 * parseo acotado → admisión (licencia, hash, requisitos) → `SkillDraft`.
 * Sin admisión no hay draft: el llamante no puede guardar «casi» una skill.
 * Los pasos salen de las líneas del cuerpo (sin títulos); una skill con
 * scripts o capacidades con Gate nace `outward` (pide permiso al usarse).
 */
export function admitirSkillMdParaStore(
  texto: string,
  opciones: {
    env?: NodeJS.ProcessEnv;
    capacidadesConcedidas?: Iterable<CapacidadPlugin>;
    sandboxDisponible?: boolean;
    entorno?: EntornoSkill;
  } = {},
): AdmisionSkillParaStore {
  const parseo = parsearSkillMd(texto);
  if (!parseo.ok) return { ok: false, errores: parseo.errores };
  const skill = parseo.valor;
  const entorno = opciones.entorno ?? entornoSkillDesdeProceso(skill, opciones);
  const admision: AdmisionSkill = admitirSkill(skill, entorno);
  if (!admision.ok) return { ok: false, errores: admision.errores };
  const pasos = skill.cuerpo
    .split('\n')
    .map((linea) => linea.trim())
    .filter((linea) => linea.length > 0 && !linea.startsWith('#'))
    .map((linea) => linea.replace(/^[-*]\s+/, '').replace(/^\d+[.)]\s+/, ''))
    .slice(0, 50);
  if (pasos.length === 0) {
    return { ok: false, errores: ['la skill no trae pasos utilizables en el cuerpo'] };
  }
  const outward =
    skill.scripts || skill.requisitos.capacidades.some((cap) => CAPACIDADES_CON_GATE.has(cap));
  return {
    ok: true,
    skill,
    draft: {
      name: skill.nombre,
      description: skill.descripcion,
      category: 'importada',
      whenToUse: skill.descripcion,
      steps: pasos,
      notes: [
        `Importada como SKILL.md admitida (licencia ${skill.licencia}, sha256 ${skill.sha256}).`,
      ],
      outward,
      ...(skill.requisitos.env.length || skill.requisitos.bins.length
        ? { needs: [...skill.requisitos.bins, ...skill.requisitos.env] }
        : {}),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Plugins de canal sobre ChannelRegistry                              */
/* ------------------------------------------------------------------ */

/**
 * Registra un adaptador real pasando antes por el manifiesto: el plugin
 * queda activo en `RegistroPlugins` y el adaptador en `ChannelRegistry`,
 * o no queda ninguno de los dos. Es la puerta que deben usar los
 * adaptadores nuevos (Slack/Discord/Matrix/WebChat) en vez de registrarse
 * por su cuenta saltándose licencia/hash/capacidades.
 */
export async function registrarAdaptadorConManifiesto(
  canales: ChannelRegistry,
  plugins: RegistroPlugins,
  adaptador: ChannelAdapter,
  manifiestoCrudo: unknown,
  opciones: { concedidas?: Iterable<CapacidadPlugin> } = {},
): Promise<{ pluginId: string }> {
  const registrado = plugins.registrar(manifiestoCrudo, {}, opciones.concedidas);
  const pluginId = registrado.manifiesto.id;
  if (registrado.manifiesto.canal?.id !== adaptador.name) {
    plugins.desregistrar(pluginId);
    throw new Error(
      `el manifiesto «${pluginId}» declara el canal «${registrado.manifiesto.canal?.id ?? 'ninguno'}» ` +
        `pero el adaptador es «${adaptador.name}»`,
    );
  }
  try {
    await plugins.activar(pluginId);
    canales.register(adaptador);
  } catch (error) {
    await plugins.detener(pluginId).catch(() => {});
    try {
      plugins.desregistrar(pluginId);
    } catch {
      // Ya detenido arriba; si desregistrar también falla, manda el error original.
    }
    throw error;
  }
  return { pluginId };
}
