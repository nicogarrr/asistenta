/**
 * `equipo`: build grande multi-archivo con el equipo EXPLORER -> PLANNER ->
 * IMPLEMENTER (ROADMAP.md, «Multi-agente», patron Hermes).
 *
 * No es un agente nuevo ni tiene permisos propios: es una orquestacion sobre la
 * tool `delegate` ya cableada en el hilo (mismo pool, mismos limites, mismos
 * subagentes de solo lectura). Cada fase es una llamada a `delegate`, asi que
 * pasa por la misma puerta y el mismo presupuesto que una delegacion suelta.
 *
 * Lo que devuelve son PROPUESTAS, nunca cambios aplicados: el equipo no escribe.
 * El agente principal aplica cada archivo con su `write` de siempre (y su puerta
 * de permisos), tras ensenar el plan al usuario si procede.
 */
import type { AgentTool } from '@earendil-works/pi-agent-core';
import {
  EQUIPO_DEFAULT_LIMITS,
  type EquipoBuildResult,
  type EquipoJournalLike,
  type EquipoRunner,
  runEquipoBuild,
} from '../core/equipo-build.js';
import { lazySchema, Type } from '../core/lazy-schema.js';
import { sliceSafe } from '../text.js';

export const EQUIPO_TOOL_NAME = 'equipo';
export const EQUIPO_DELEGATE_NAME = 'delegate';
/** Nombre bajo el que las fases pasan por la guarda de bucle del run. */
const EQUIPO_GUARD_TOOL = 'delegate';
/** Techo de cada propuesta en el texto de salida; el resto queda en details. */
const EQUIPO_PROPUESTA_CHARS = 12_000;

const EquipoParams = lazySchema(() =>
  Type.Object({
    objetivo: Type.String({
      minLength: 1,
      maxLength: EQUIPO_DEFAULT_LIMITS.maxObjetivoChars,
      description:
        'Qué hay que construir o cambiar, en una frase autocontenida (el equipo no ve esta conversación).',
    }),
    pistas: Type.Optional(
      Type.String({
        maxLength: EQUIPO_DEFAULT_LIMITS.maxObjetivoChars,
        description:
          'Zona del proyecto o archivos por los que empezar a mirar, si la sabes (acelera al explorador).',
      }),
    ),
  }),
);

export interface EquipoToolDeps {
  /** Las herramientas del agente en este momento (de ahí sale `delegate`). */
  tools: () => readonly AgentTool[];
  /** Cada fase gasta una iteración del presupuesto, como una llamada suelta. */
  consume?: () => void;
  /** Guardas de bucle del run, como en `varias`: motivo de parada o null. */
  guard?: (tool: string, args: Record<string, unknown>) => string | null;
  /** Diario de builds en marcha: un reinicio retoma el mismo objetivo por donde iba. */
  journal?: EquipoJournalLike;
  /** Chat del hilo: entra en la clave del diario para no mezclar builds entre chats. */
  sesion?: string;
}

interface DelegateDetails {
  error?: string;
}

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ type?: string; text?: unknown }> } | undefined)
    ?.content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n');
}

/** Texto para el modelo: plan, propuestas y qué falta. Nunca dice «hecho». */
export function equipoResultText(result: EquipoBuildResult): string {
  const out: string[] = [];
  if (result.error !== undefined) {
    out.push(`El equipo de build no terminó: ${result.error}`);
    if (result.exploracion !== '')
      out.push('', 'Lo que exploró antes de fallar:', result.exploracion);
    if (result.metricas && result.metricas.length > 0) {
      const totalMs = result.metricas.reduce((a, m) => a + m.ms, 0);
      out.push(
        '',
        `Tiempos medidos hasta el fallo (total ${fmtDur(totalMs)}): ${result.metricas.map((m) => `${m.fase} ${fmtDur(m.ms)}`).join(' · ')}.`,
      );
    }
    out.push('', 'No se aplicó nada. Puedes reintentar o hacerlo tú paso a paso.');
    return out.join('\n');
  }
  if (result.reanudado && result.reanudado.length > 0) {
    out.push(
      `Build retomado tras un reinicio: ya estaban hechas estas fases y no se repitieron: ${result.reanudado.join(', ')}.`,
      '',
    );
  }
  out.push('Plan del equipo (sin aplicar todavía):');
  for (const [i, paso] of result.plan.entries()) out.push(`${i + 1}. ${paso}`);
  if (result.pasosSinImplementar.length > 0) {
    out.push('', 'Pasos del plan que quedaron fuera por el tope del equipo:');
    for (const [i, paso] of result.pasosSinImplementar.entries()) {
      out.push(`${result.plan.length + i + 1}. ${paso}`);
    }
  }
  if (result.propuestas.length > 0) {
    out.push('', `Propuestas (${result.propuestas.length} archivo(s), NADA escrito aún):`);
    for (const p of result.propuestas) {
      const aviso = p.recortado ? ' [CONTENIDO RECORTADO: revísalo antes de aplicarlo]' : '';
      out.push(
        '',
        `Archivo: ${p.path} (paso ${p.paso})${aviso}`,
        '```',
        p.contenido.length > EQUIPO_PROPUESTA_CHARS
          ? `${sliceSafe(p.contenido, EQUIPO_PROPUESTA_CHARS)}… [recortado en esta vista]`
          : p.contenido,
        '```',
      );
    }
    out.push(
      '',
      'Para aplicarlas: enseña el plan al usuario si procede y escribe cada archivo con `write`, que pedirá permiso como siempre. Nada de esto se ha escrito ni ejecutado.',
    );
  } else {
    out.push('', 'El equipo no produjo ninguna propuesta de archivo aplicable.');
  }
  if (result.revision) {
    if (result.revision.limpia) {
      out.push('', 'Revisión cruzada: OK (otro subagente contrastó las propuestas con el plan).');
    } else {
      out.push(
        '',
        `Revisión cruzada: señaló problemas${result.revision.reparados.length > 0 ? `; se re-propusieron los pasos ${result.revision.reparados.join(', ')} con sus notas` : ''}. Notas:`,
        result.revision.notas,
      );
    }
  }
  if (result.fallos.length > 0) {
    out.push('', 'Incidencias:');
    for (const f of result.fallos) {
      out.push(`- ${f.fase}${f.paso !== undefined ? ` (paso ${f.paso})` : ''}: ${f.error}`);
    }
  }
  if (result.metricas && result.metricas.length > 0) {
    // Tiempos medidos, nunca estimados: cuánto tardó cada llamada al subagente.
    const totalMs = result.metricas.reduce((a, m) => a + m.ms, 0);
    out.push(
      '',
      `Tiempos medidos (total ${fmtDur(totalMs)}): ${result.metricas.map((m) => `${m.fase} ${fmtDur(m.ms)}`).join(' · ')}.`,
    );
  }
  return out.join('\n');
}

/** Duración corta para el texto: 340 ms, 12,3 s, 2,1 min. */
function fmtDur(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1).replace('.', ',')} s`;
  return `${(s / 60).toFixed(1).replace('.', ',')} min`;
}

/**
 * La tool `equipo`. Sin `delegate` entre las herramientas devuelve un aviso
 * claro: el equipo no puede correr (harness de pruebas, hilo sin delegación).
 */
export function createEquipoTool(deps: EquipoToolDeps): AgentTool<ReturnType<typeof EquipoParams>> {
  return {
    name: EQUIPO_TOOL_NAME,
    label: 'Equipo de build',
    description: [
      'Build grande de código que toca varios archivos: un explorador lee el proyecto, un planificador hace el plan y un implementer propone cada cambio por archivo.',
      'Nada se escribe ni se ejecuta: te devuelve el plan y las propuestas, y los cambios los aplicas tú con `write` (con el permiso de siempre) después de enseñar el plan si procede.',
      'Si el daemon se reinicia a mitad, vuelve a llamarla con la misma peticion (mismo objetivo y mismas pistas): retoma el build por la primera fase sin hacer, sin repetir trabajo.',
      'No la uses para cambios de un solo archivo ni para nada fuera del código.',
    ].join(' '),
    parameters: EquipoParams(),
    executionMode: 'sequential',
    execute: async (_id, args, signal) => {
      const delegate = deps.tools().find((t) => t.name === EQUIPO_DELEGATE_NAME);
      if (!delegate) {
        return {
          content: [
            {
              type: 'text',
              text: 'El equipo de build necesita la herramienta `delegate`, que no está disponible en este hilo. Haz el build tú paso a paso.',
            },
          ],
          details: { error: 'delegate-unavailable' },
        };
      }
      const runner: EquipoRunner = {
        run: async ({ task, role, signal: s }) => {
          deps.consume?.();
          const parar = deps.guard?.(EQUIPO_GUARD_TOOL, { task, role });
          if (parar) return { text: '', error: parar };
          const r = await delegate.execute(`equipo-${role}-${Date.now()}`, { task, role }, s);
          const details = (r as { details?: DelegateDetails } | undefined)?.details;
          const text = textOf(r);
          return details?.error !== undefined ? { text, error: details.error } : { text };
        },
      };
      const result = await runEquipoBuild(args.objetivo, args.pistas, runner, {
        ...(signal ? { signal } : {}),
        ...(deps.journal ? { journal: deps.journal } : {}),
        ...(deps.sesion ? { sesion: deps.sesion } : {}),
      });
      return {
        content: [{ type: 'text', text: equipoResultText(result) }],
        details: {
          pasos: result.plan.length,
          propuestas: result.propuestas.length,
          fallos: result.fallos.length,
          ...(result.error !== undefined ? { error: result.error } : {}),
        },
      };
    },
  };
}
