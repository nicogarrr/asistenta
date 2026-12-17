/**
 * `varias`: una sola llamada que ejecuta una secuencia corta de herramientas.
 *
 * Ahorra viajes al modelo (cada herramienta suelta es un turno con todo el historial a
 * cuestas): leer tres cosas, o abrir una página y leerla, es un turno y no tres. No es un
 * intérprete de código y no esquiva nada: cada paso pasa por la MISMA puerta de permisos
 * que una llamada suelta (`check`), con la herramienta y los argumentos del paso, y se
 * valida contra el esquema de esa herramienta antes de correr. Se detiene en el primer
 * paso bloqueado, inválido o fallido, y no ejecuta el resto.
 *
 * No puede llamarse a sí misma ni a las que terminan o reparten el turno (`done`,
 * `preguntar`, `delegate`): ahí el modelo tiene que decidir con el resultado en la mano.
 */
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { lazySchema, Type } from '../core/lazy-schema.js';
import type { Decision, ToolCall } from '../permissions.js';
import { sliceSafe } from '../text.js';

export const MULTI_TOOL_NAME = 'varias';
export const MULTI_MAX_STEPS = 8;
/** Tope de texto por paso en el resultado: un paso enorme no se come a los demás. */
export const MULTI_STEP_CHARS = 4000;

const NOT_ALLOWED = new Set([MULTI_TOOL_NAME, 'done', 'preguntar', 'delegate']);

const MultiParams = lazySchema(() =>
  Type.Object({
    pasos: Type.Array(
      Type.Object({
        tool: Type.String({ minLength: 1, description: 'Nombre de la herramienta.' }),
        args: Type.Record(Type.String(), Type.Unknown(), {
          description: 'Argumentos exactos de esa herramienta.',
        }),
      }),
      { minItems: 1, maxItems: MULTI_MAX_STEPS },
    ),
  }),
);

export interface MultiDeps {
  /** Las herramientas del agente en este momento (se lee en cada llamada). */
  tools: () => readonly AgentTool[];
  check: (call: ToolCall) => Promise<Decision>;
  settle: (call: ToolCall, isError: boolean, resultText: string, pageUrl?: string) => void;
  actor: string;
  /** Cada paso gasta una iteración del presupuesto, como una llamada suelta. */
  consume?: () => void;
  /**
   * Guardas de bucle del run (misma cuenta que una llamada suelta): devuelve el motivo si hay
   * que parar. Se llama una vez por paso, ya validado y antes de la puerta.
   */
  guard?: (tool: string, args: Record<string, unknown>) => string | null;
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

function cap(text: string): string {
  return text.length > MULTI_STEP_CHARS
    ? `${sliceSafe(text, MULTI_STEP_CHARS)}… [recortado]`
    : text;
}

export function createMultiTool(deps: MultiDeps): AgentTool<ReturnType<typeof MultiParams>> {
  return {
    name: MULTI_TOOL_NAME,
    label: 'Varias',
    description: `Ejecuta hasta ${MULTI_MAX_STEPS} herramientas seguidas en una sola llamada (pasos independientes entre sí: no puedes usar el resultado de uno como argumento del siguiente). Cada paso pide los mismos permisos que si lo llamaras suelto. Se para en el primer fallo o bloqueo. Úsala para leer varias cosas o encadenar pasos que ya sabes; si el siguiente paso depende de lo que salga, llama las herramientas sueltas.`,
    parameters: MultiParams(),
    executionMode: 'sequential',
    execute: async (id, args, signal) => {
      // Perezoso: pi-ai arrastra typebox y `pa ayuda` no debe cargarlo (#1777).
      const { validateToolArguments } = await import('@earendil-works/pi-ai');
      const out: string[] = [];
      let stopped: string | null = null;
      const tools = deps.tools();
      for (let i = 0; i < args.pasos.length; i++) {
        const paso = args.pasos[i] as { tool: string; args: Record<string, unknown> };
        const tag = `${i + 1}/${args.pasos.length} ${paso.tool}`;
        if (signal?.aborted) {
          stopped = `${tag}: cancelado`;
          break;
        }
        const tool = tools.find((t) => t.name === paso.tool);
        if (!tool || NOT_ALLOWED.has(paso.tool)) {
          stopped = `${tag}: herramienta no disponible aquí`;
          break;
        }
        let callArgs: Record<string, unknown>;
        try {
          const prep = (tool as { prepareArguments?: (a: unknown) => unknown }).prepareArguments;
          const prepared = prep ? prep(paso.args) : paso.args;
          callArgs = validateToolArguments(
            tool as never,
            {
              type: 'toolCall',
              id: `${id}:${i}`,
              name: paso.tool,
              arguments: prepared,
            } as never,
          ) as Record<string, unknown>;
        } catch (err) {
          stopped = `${tag}: argumentos inválidos (${err instanceof Error ? err.message.split('\n')[0] : 'error'})`;
          break;
        }
        deps.consume?.();
        const call: ToolCall = { tool: paso.tool, args: callArgs, actor: deps.actor };
        const hinter = tool as { gateHint?: (a: Record<string, unknown>) => Promise<string> };
        if (hinter.gateHint) {
          const hint = await hinter.gateHint(call.args).catch(() => '[destino ilegible]');
          if (hint) call.args = { ...call.args, _target: hint };
        }
        const stop = deps.guard?.(paso.tool, callArgs) ?? null;
        if (stop) {
          stopped = `${tag}: parado por la guarda de bucles (${stop.split('.')[0]})`;
          break;
        }
        const decision = await deps.check(call);
        if (decision.verdict !== 'allow') {
          stopped = `${tag}: bloqueado (${decision.reason})`;
          break;
        }
        // El turno pudo abortarse mientras la puerta esperaba (aprobación del dueño, /stop).
        // El bucle normal lo mira antes de ejecutar; aquí también.
        if (signal?.aborted) {
          deps.settle(call, true, '');
          stopped = `${tag}: cancelado mientras se esperaba el permiso`;
          break;
        }
        try {
          const result = await tool.execute(`${id}:${i}`, callArgs as never, signal);
          const text = textOf(result);
          const rawPageUrl =
            (result as { details?: { pageUrl?: unknown; url?: unknown } } | undefined)?.details
              ?.pageUrl ?? (result as { details?: { url?: unknown } } | undefined)?.details?.url;
          const pageUrl =
            typeof rawPageUrl === 'string' && rawPageUrl.trim() ? rawPageUrl : undefined;
          // Una herramienta puede devolver el fallo como resultado (isError) sin lanzar:
          // es un fallo igual, no un éxito para la puerta ni para los pasos siguientes.
          if ((result as { isError?: unknown } | undefined)?.isError === true) {
            deps.settle(call, true, '', pageUrl);
            out.push(`[${tag}] ERROR: ${cap(text) || '(sin texto)'}`);
            stopped = `${tag}: devolvió un error`;
            break;
          }
          deps.settle(call, false, text, pageUrl);
          out.push(`[${tag}] ${cap(text) || '(sin texto)'}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          deps.settle(call, true, '');
          stopped = `${tag}: falló (${cap(msg)})`;
          break;
        }
      }
      const done = out.length;
      const total = args.pasos.length;
      const tail = stopped
        ? `\nSe paró en el paso ${done + 1} de ${total}, los siguientes NO se ejecutaron: ${stopped}`
        : `\nHechos los ${total} pasos.`;
      return {
        content: [{ type: 'text', text: out.join('\n\n') + tail }],
        details: { steps: done, total, stopped },
      };
    },
  };
}
