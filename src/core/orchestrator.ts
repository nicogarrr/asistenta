/**
 * Orquestación multiagente con presupuestos y síntesis.
 *
 * El padre declara un plan: subtareas con dependencias (DAG), cada una con su
 * techo de llamadas a herramientas, y un presupuesto total para el conjunto.
 * El orquestador las lanza en cuanto sus dependencias terminan (con un tope de
 * concurrencia), reparte el presupuesto sin pasarse jamás del total, salta lo
 * que ya no cabe o depende de algo fallido, y al final sintetiza un único
 * resultado ordenado por el plan —no por orden de llegada— con los fallos y el
 * gasto a la vista. Cada evento deja recibo encadenado (receipt-chain.ts).
 *
 * El ejecutor es inyectado: en producción es el SubagentPool (ver `poolRunner`),
 * en tests una función en memoria. Los hijos no heredan aprobaciones ni el
 * transcript del padre: solo reciben su tarea y, si dependen de otras, el texto
 * de esas subtareas ya terminadas.
 */
import { randomUUID } from 'node:crypto';
import { type Receipt, ReceiptChain } from './receipt-chain.js';
import type { SubagentPool } from './subagent.js';

export interface OrchestratedTask {
  id: string;
  title: string;
  /** Tarea autocontenida para el hijo. */
  task: string;
  /** Ids de subtareas que deben terminar antes; su texto se pasa como contexto. */
  dependsOn?: string[];
  /** Si esta subtarea falla, las que dependen de ella siguen igualmente. */
  optional?: boolean;
  /** Techo de llamadas a herramientas de esta subtarea. */
  budgetToolCalls?: number;
  role?: string;
  /** Lista blanca de herramientas sin efectos para el hijo. */
  tools?: string[];
}

export interface OrchestrationBudget {
  /** Techo total de llamadas a herramientas entre todas las subtareas. */
  maxToolCalls: number;
  /** Subtareas en paralelo (por defecto 2, como el pool). */
  maxConcurrent?: number;
}

export interface OrchestrationRunRequest {
  task: OrchestratedTask;
  /** Presupuesto asignado a esta subtarea (nunca más de lo que queda del total). */
  budgetToolCalls: number;
  /** Textos de las dependencias ya terminadas, por id. */
  context: Record<string, string>;
  signal?: AbortSignal;
}

export interface OrchestrationRunResult {
  text: string;
  /** Llamadas reales; si el ejecutor no las reporta se carga la asignación entera. */
  toolCalls?: number;
  error?: string | null;
}

export type OrchestrationRunner = (
  request: OrchestrationRunRequest,
) => Promise<OrchestrationRunResult>;

export type TaskOutcomeStatus =
  | 'done'
  | 'failed'
  | 'skipped-budget'
  | 'skipped-dependency'
  | 'skipped-aborted';

export interface TaskOutcome {
  id: string;
  title: string;
  status: TaskOutcomeStatus;
  text: string;
  error?: string;
  /** Presupuesto asignado y gasto cargado contra el total. */
  allocatedToolCalls: number;
  spentToolCalls: number;
}

export interface OrchestrationResult {
  status: 'done' | 'partial' | 'failed';
  outcomes: TaskOutcome[];
  /** Síntesis única para el padre, en orden del plan. */
  synthesis: string;
  spentToolCalls: number;
  budgetToolCalls: number;
  receipts: Receipt[];
}

export interface OrchestrationOptions {
  budget: OrchestrationBudget;
  signal?: AbortSignal;
  now?: () => number;
  newId?: () => string;
  /**
   * Síntesis a medida (p. ej. con modelo). Si lanza o devuelve vacío se usa la
   * síntesis determinista y queda constancia en los recibos.
   */
  synthesize?: (outcomes: readonly TaskOutcome[]) => Promise<string> | string;
}

function validatePlan(plan: readonly OrchestratedTask[]): void {
  if (plan.length === 0) throw new Error('Plan de orquestación vacío: no hay subtareas.');
  const ids = new Set<string>();
  for (const task of plan) {
    if (!task.id.trim() || ids.has(task.id)) {
      throw new Error(`Plan rechazado: subtarea con id vacío o repetido («${task.id}»).`);
    }
    if (!task.task.trim())
      throw new Error(`Plan rechazado: «${task.id}» no dice qué hay que hacer.`);
    if (
      task.budgetToolCalls !== undefined &&
      (!Number.isInteger(task.budgetToolCalls) || task.budgetToolCalls < 0)
    ) {
      throw new Error(`Plan rechazado: presupuesto de «${task.id}» no es un entero no negativo.`);
    }
    ids.add(task.id);
  }
  for (const task of plan) {
    for (const dep of task.dependsOn ?? []) {
      if (!ids.has(dep)) {
        throw new Error(
          `Plan rechazado: «${task.id}» depende de «${dep}», que no está en el plan.`,
        );
      }
      if (dep === task.id) throw new Error(`Plan rechazado: «${task.id}» depende de sí misma.`);
    }
  }
  // Ciclos: DFS con colores; un ciclo dejaría subtareas esperando para siempre.
  const byId = new Map(plan.map((t) => [t.id, t]));
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string, path: string[]): void => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') {
      throw new Error(`Plan rechazado: ciclo de dependencias (${[...path, id].join(' → ')}).`);
    }
    state.set(id, 'visiting');
    for (const dep of byId.get(id)?.dependsOn ?? []) visit(dep, [...path, id]);
    state.set(id, 'done');
  };
  for (const task of plan) visit(task.id, []);
}

const STATUS_LABEL: Record<TaskOutcomeStatus, string> = {
  done: 'hecha',
  failed: 'falló',
  'skipped-budget': 'saltada (sin presupuesto)',
  'skipped-dependency': 'saltada (dependencia fallida)',
  'skipped-aborted': 'saltada (cancelada)',
};

/**
 * Síntesis determinista: secciones en orden del plan, párrafos repetidos entre
 * subtareas una sola vez, fallos y gasto al final. Nunca inventa contenido.
 */
export function synthesizeOutcomes(
  outcomes: readonly TaskOutcome[],
  spentToolCalls: number,
  budgetToolCalls: number,
): string {
  const seenParagraphs = new Map<string, string>();
  const sections: string[] = [];
  for (const outcome of outcomes) {
    const lines = [`## ${outcome.title} (${STATUS_LABEL[outcome.status]})`];
    if (outcome.status === 'done') {
      const kept: string[] = [];
      for (const paragraph of outcome.text
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)) {
        const firstSeenIn = seenParagraphs.get(paragraph);
        if (firstSeenIn && firstSeenIn !== outcome.id) {
          kept.push(`_(repetido de «${firstSeenIn}», omitido)_`);
        } else {
          seenParagraphs.set(paragraph, outcome.id);
          kept.push(paragraph);
        }
      }
      lines.push(kept.length > 0 ? kept.join('\n\n') : '_(sin texto)_');
    } else if (outcome.error) {
      lines.push(outcome.error);
    }
    sections.push(lines.join('\n'));
  }
  const done = outcomes.filter((o) => o.status === 'done').length;
  sections.push(
    `---\n${done}/${outcomes.length} subtareas hechas · presupuesto: ${spentToolCalls}/${budgetToolCalls} llamadas a herramientas.`,
  );
  return sections.join('\n\n');
}

export async function runOrchestration(
  plan: readonly OrchestratedTask[],
  runner: OrchestrationRunner,
  options: OrchestrationOptions,
): Promise<OrchestrationResult> {
  validatePlan(plan);
  const budgetTotal = options.budget.maxToolCalls;
  if (!Number.isInteger(budgetTotal) || budgetTotal < 0) {
    throw new Error('Presupuesto total no válido: debe ser un entero no negativo.');
  }
  const maxConcurrent = Math.max(1, Math.floor(options.budget.maxConcurrent ?? 2));
  const chain = new ReceiptChain([], {
    now: options.now ?? Date.now,
    newId: options.newId ?? randomUUID,
  });
  const orchestrationId = (options.newId ?? randomUUID)();
  chain.append({
    taskId: orchestrationId,
    kind: 'orchestration-started',
    summary: `Orquestación de ${plan.length} subtarea(s) con presupuesto de ${budgetTotal} llamadas`,
    data: { tasks: plan.length, budgetToolCalls: budgetTotal, maxConcurrent },
  });

  const byId = new Map(plan.map((t) => [t.id, t]));
  const outcomes = new Map<string, TaskOutcome>();
  let spent = 0;
  let active = 0;
  const pending = new Set(plan.map((t) => t.id));

  const record = (outcome: TaskOutcome): void => {
    outcomes.set(outcome.id, outcome);
    pending.delete(outcome.id);
    chain.append({
      taskId: orchestrationId,
      kind: `subtask-${outcome.status}`,
      actor: `subagente:${outcome.id}`,
      summary: `${outcome.title}: ${STATUS_LABEL[outcome.status]}`,
      data: {
        subtask: outcome.id,
        allocated: outcome.allocatedToolCalls,
        spent: outcome.spentToolCalls,
        spentTotal: spent,
      },
    });
  };

  const depsSettled = (task: OrchestratedTask): boolean =>
    (task.dependsOn ?? []).every((dep) => outcomes.has(dep));
  const depsBlocked = (task: OrchestratedTask): string | undefined =>
    (task.dependsOn ?? []).find((dep) => {
      const outcome = outcomes.get(dep);
      return outcome !== undefined && outcome.status !== 'done' && !byId.get(dep)?.optional;
    });

  await new Promise<void>((resolveAll) => {
    const pump = (): void => {
      // Saltos que no necesitan ejecutor: cancelación y dependencias fallidas.
      for (const id of [...pending]) {
        const task = byId.get(id);
        if (!task || !depsSettled(task)) continue;
        if (options.signal?.aborted) {
          record({
            id,
            title: task.title,
            status: 'skipped-aborted',
            text: '',
            error: 'Cancelada antes de empezar.',
            allocatedToolCalls: 0,
            spentToolCalls: 0,
          });
        } else {
          const blockedBy = depsBlocked(task);
          if (blockedBy) {
            record({
              id,
              title: task.title,
              status: 'skipped-dependency',
              text: '',
              error: `Depende de «${blockedBy}», que no terminó bien.`,
              allocatedToolCalls: 0,
              spentToolCalls: 0,
            });
          }
        }
      }

      for (const id of [...pending]) {
        if (active >= maxConcurrent) break;
        const task = byId.get(id);
        if (!task || !depsSettled(task)) continue;
        const remaining = budgetTotal - spent;
        const allocated = Math.min(task.budgetToolCalls ?? remaining, remaining);
        if (allocated <= 0 && (task.budgetToolCalls ?? 1) > 0) {
          record({
            id,
            title: task.title,
            status: 'skipped-budget',
            text: '',
            error: `Sin presupuesto: quedan ${remaining} de ${budgetTotal} llamadas.`,
            allocatedToolCalls: 0,
            spentToolCalls: 0,
          });
          continue;
        }
        pending.delete(id);
        active++;
        // Reserva: la asignación se aparta ya, para que dos subtareas en
        // paralelo no se gasten el mismo presupuesto dos veces.
        spent += allocated;
        const context: Record<string, string> = {};
        for (const dep of task.dependsOn ?? []) {
          const depOutcome = outcomes.get(dep);
          if (depOutcome?.status === 'done') context[dep] = depOutcome.text;
        }
        void (async () => {
          let outcome: TaskOutcome;
          try {
            const result = await runner({
              task,
              budgetToolCalls: allocated,
              context,
              ...(options.signal ? { signal: options.signal } : {}),
            });
            const reported =
              typeof result.toolCalls === 'number' && Number.isFinite(result.toolCalls)
                ? Math.max(0, Math.floor(result.toolCalls))
                : allocated;
            // Se devuelve la reserva no usada; el gasto real manda, con techo
            // en lo asignado más lo que quedaba libre (nunca sobre el total).
            const charged = Math.min(reported, allocated + (budgetTotal - spent));
            spent += charged - allocated;
            const error = result.error?.trim() ? result.error.trim() : undefined;
            outcome = {
              id,
              title: task.title,
              status: error ? 'failed' : 'done',
              text: error ? '' : result.text,
              ...(error ? { error } : {}),
              allocatedToolCalls: allocated,
              spentToolCalls: charged,
            };
          } catch (error) {
            outcome = {
              id,
              title: task.title,
              status: 'failed',
              text: '',
              error: error instanceof Error ? error.message : String(error),
              allocatedToolCalls: allocated,
              spentToolCalls: allocated,
            };
          }
          active--;
          record(outcome);
          pump();
        })();
      }

      if (pending.size === 0 && active === 0) resolveAll();
    };
    pump();
  });

  const ordered = plan.map((task) => {
    const outcome = outcomes.get(task.id);
    if (!outcome) throw new Error(`Orquestación incompleta: falta «${task.id}».`);
    return outcome;
  });
  const doneCount = ordered.filter((o) => o.status === 'done').length;
  const status: OrchestrationResult['status'] =
    doneCount === ordered.length ? 'done' : doneCount === 0 ? 'failed' : 'partial';

  let synthesis = synthesizeOutcomes(ordered, spent, budgetTotal);
  if (options.synthesize) {
    try {
      const custom = (await options.synthesize(ordered))?.trim();
      if (custom) synthesis = custom;
      else throw new Error('síntesis vacía');
    } catch (error) {
      chain.append({
        taskId: orchestrationId,
        kind: 'synthesis-fallback',
        summary: `Síntesis a medida falló (${error instanceof Error ? error.message : String(error)}); se usa la determinista`,
        data: {},
      });
    }
  }
  chain.append({
    taskId: orchestrationId,
    kind: 'orchestration-finished',
    summary: `Orquestación ${status}: ${doneCount}/${ordered.length} hechas, ${spent}/${budgetTotal} llamadas`,
    data: { done: doneCount, total: ordered.length, spentToolCalls: spent },
  });

  return {
    status,
    outcomes: ordered,
    synthesis,
    spentToolCalls: spent,
    budgetToolCalls: budgetTotal,
    receipts: chain.receipts,
  };
}

/**
 * Ejecutor sobre el SubagentPool real. El pool no reporta llamadas usadas, así
 * que el orquestador carga la asignación entera (fail-closed) y el techo del
 * pool sigue mandando dentro de cada hijo.
 */
export function poolRunner(pool: SubagentPool, parentDepth = 0): OrchestrationRunner {
  return async ({ task, budgetToolCalls, context, signal }) => {
    const contextText = Object.entries(context)
      .map(([id, text]) => `--- Resultado de «${id}» ---\n${text}`)
      .join('\n\n');
    const fullTask = [
      task.task,
      contextText ? `\nContexto de subtareas previas:\n${contextText}` : '',
      `\nPresupuesto: máximo ${budgetToolCalls} llamadas a herramientas.`,
    ].join('');
    const result = await pool.run({
      task: fullTask,
      parentDepth,
      ...(task.role ? { role: task.role } : {}),
      ...(task.tools ? { tools: task.tools } : {}),
      ...(signal ? { signal } : {}),
    });
    return result.error ? { text: '', error: result.error } : { text: result.text };
  };
}
