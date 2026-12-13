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
 *
 * Contratos que el plan cumple por construcción (2026-12-13, frente
 * multiagente):
 * - El presupuesto asignado a cada subtarea se IMPONE al hijo (techo del pool),
 *   no solo se le cuenta en el prompt; y el gasto real que reporta vuelve al
 *   fondo común, así lo no gastado financia subtareas posteriores en vez de
 *   cargarse entero y saltarlas sin necesidad.
 * - Sin presupuesto propio, el reparto es equitativo entre las subtareas que
 *   quedan: la primera no se queda todo el fondo y deja a las demás a cero.
 * - Un fallo transitorio (timeout, red, 429/5xx, cola llena) se reintenta
 *   hasta `maxRetries` veces si queda presupuesto; un fallo de contrato
 *   (permiso, presupuesto superado, cancelación) no se reintenta jamás.
 * - Texto vacío sin error NO es «hecha»: es un fallo (reintentable), y quien
 *   dependa de ella no sigue con un contexto vacío fingiendo que lo tiene.
 * - Cada hijo del plan queda en el registro del pool con dueño y etiqueta,
 *   igual que una delegación suelta: `listar`/`parte`/`enviar`/`cerrar` lo ven.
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
  /** Techo de llamadas a herramientas de esta subtarea (por intento). */
  budgetToolCalls?: number;
  /**
   * Reintentos ante fallo transitorio (0-3, por defecto 0 en el núcleo; la
   * tool `delegate` pone 1). Cada intento gasta del presupuesto total: sin
   * fondo no hay reintento, y el gasto de cada intento queda en los recibos.
   */
  maxRetries?: number;
  /** Timeout de esta subtarea; el pool lo recorta a su propio techo. */
  timeoutMs?: number;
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
  /** Presupuesto asignado a este intento (nunca más de lo que queda del total). */
  budgetToolCalls: number;
  /** Textos de las dependencias ya terminadas, por id. */
  context: Record<string, string>;
  /** Intento en curso, desde 1. */
  attempt: number;
  /** Error del intento anterior, para que el hijo no repita lo mismo. */
  previousError?: string;
  signal?: AbortSignal;
}

export interface OrchestrationRunResult {
  text: string;
  /** Llamadas reales; si el ejecutor no las reporta se carga la asignación entera. */
  toolCalls?: number;
  error?: string | null;
  /**
   * El fallo es transitorio y merece otro intento si la subtarea lo permite.
   * Sin marcar, no se reintenta: reintentar a ciegas quema presupuesto.
   */
  retryable?: boolean;
  /** Id del hijo en el registro del pool (para parte/enviar/cerrar). */
  childId?: string;
  /** Duración medida del intento. */
  durationMs?: number;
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
  /** Presupuesto asignado (suma de intentos) y gasto cargado contra el total. */
  allocatedToolCalls: number;
  spentToolCalls: number;
  /** Intentos ejecutados (1 + reintentos usados; 0 si se saltó sin ejecutar). */
  attempts: number;
  /** Id del último hijo en el registro del pool, si el ejecutor lo da. */
  childId?: string;
  /** Duración medida del último intento, si el ejecutor la da. */
  durationMs?: number;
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

/** Tope de subtareas por plan en el núcleo (la tool pone uno menor). */
export const ORCHESTRATION_MAX_TASKS = 32;
/** Tope de reintentos por subtarea: más es quemar presupuesto a ciegas. */
export const ORCHESTRATION_MAX_RETRIES = 3;

function validatePlan(plan: readonly OrchestratedTask[]): void {
  if (plan.length === 0) throw new Error('Plan de orquestación vacío: no hay subtareas.');
  if (plan.length > ORCHESTRATION_MAX_TASKS) {
    throw new Error(
      `Plan rechazado: ${plan.length} subtareas superan el tope de ${ORCHESTRATION_MAX_TASKS}; parte el objetivo en planes menores.`,
    );
  }
  const ids = new Set<string>();
  for (const task of plan) {
    if (!task.id.trim() || ids.has(task.id)) {
      throw new Error(`Plan rechazado: subtarea con id vacío o repetido («${task.id}»).`);
    }
    if (!task.title?.trim())
      throw new Error(`Plan rechazado: «${task.id}» no tiene título para la síntesis.`);
    if (!task.task.trim())
      throw new Error(`Plan rechazado: «${task.id}» no dice qué hay que hacer.`);
    if (
      task.budgetToolCalls !== undefined &&
      (!Number.isInteger(task.budgetToolCalls) || task.budgetToolCalls < 0)
    ) {
      throw new Error(`Plan rechazado: presupuesto de «${task.id}» no es un entero no negativo.`);
    }
    if (
      task.maxRetries !== undefined &&
      (!Number.isInteger(task.maxRetries) ||
        task.maxRetries < 0 ||
        task.maxRetries > ORCHESTRATION_MAX_RETRIES)
    ) {
      throw new Error(
        `Plan rechazado: reintentos de «${task.id}» debe ser un entero entre 0 y ${ORCHESTRATION_MAX_RETRIES}.`,
      );
    }
    if (
      task.timeoutMs !== undefined &&
      (!Number.isInteger(task.timeoutMs) || task.timeoutMs <= 0)
    ) {
      throw new Error(`Plan rechazado: timeout de «${task.id}» debe ser un entero positivo.`);
    }
    const deps = task.dependsOn ?? [];
    if (new Set(deps).size !== deps.length) {
      throw new Error(`Plan rechazado: «${task.id}» repite una dependencia.`);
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
    const tries = outcome.attempts > 1 ? `, ${outcome.attempts} intentos` : '';
    const lines = [`## ${outcome.title} (${STATUS_LABEL[outcome.status]}${tries})`];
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
        attempts: outcome.attempts,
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
            attempts: 0,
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
              attempts: 0,
            });
          }
        }
      }

      // Reparto equitativo sin presupuesto propio: lo que queda entre las
      // subtareas sin terminar (esta incluida). Con presupuesto propio manda
      // el suyo, recortado a lo que queda del fondo común.
      // `sinAsignar`: subtareas que aún no tienen reserva (esta incluida).
      // Las activas ya apartaron la suya; contarlas otra vez encogería el
      // reparto y dejaría fondo sin usar.
      const allocate = (task: OrchestratedTask, sinAsignar: number): number => {
        const remaining = budgetTotal - spent;
        if (remaining <= 0) return 0;
        if (task.budgetToolCalls !== undefined) return Math.min(task.budgetToolCalls, remaining);
        return Math.min(remaining, Math.ceil(remaining / Math.max(1, sinAsignar)));
      };

      for (const id of [...pending]) {
        if (active >= maxConcurrent) break;
        const task = byId.get(id);
        if (!task || !depsSettled(task)) continue;
        const allocated = allocate(task, pending.size);
        if (allocated <= 0 && (task.budgetToolCalls ?? 1) > 0) {
          record({
            id,
            title: task.title,
            status: 'skipped-budget',
            text: '',
            error: `Sin presupuesto: quedan ${budgetTotal - spent} de ${budgetTotal} llamadas.`,
            allocatedToolCalls: 0,
            spentToolCalls: 0,
            attempts: 0,
          });
          continue;
        }
        pending.delete(id);
        active++;
        const context: Record<string, string> = {};
        for (const dep of task.dependsOn ?? []) {
          const depOutcome = outcomes.get(dep);
          if (depOutcome?.status === 'done') context[dep] = depOutcome.text;
        }
        void (async () => {
          const maxAttempts = 1 + (task.maxRetries ?? 0);
          let attempt = 0;
          let allocatedTotal = 0;
          let spentTotal = 0;
          let previousError: string | undefined;
          let outcome: TaskOutcome | undefined;
          while (outcome === undefined) {
            attempt++;
            // Reserva por intento: se aparta ya, para que dos subtareas en
            // paralelo no se gasten el mismo presupuesto dos veces. El
            // primer intento usa la asignación calculada al lanzar; los
            // reintentos piden de nuevo al fondo ya descontado su gasto.
            const attemptAllocated = attempt === 1 ? allocated : allocate(task, pending.size + 1);
            if (attemptAllocated <= 0 && (task.budgetToolCalls ?? 1) > 0) {
              outcome = {
                id,
                title: task.title,
                status: 'failed',
                text: '',
                error: `${previousError ?? 'Falló.'} Sin presupuesto para reintentar: quedan ${budgetTotal - spent} de ${budgetTotal} llamadas.`,
                allocatedToolCalls: allocatedTotal,
                spentToolCalls: spentTotal,
                attempts: attempt - 1,
              };
              break;
            }
            allocatedTotal += attemptAllocated;
            spent += attemptAllocated;
            let result: OrchestrationRunResult;
            try {
              result = await runner({
                task,
                budgetToolCalls: attemptAllocated,
                context,
                attempt,
                ...(previousError ? { previousError } : {}),
                ...(options.signal ? { signal: options.signal } : {}),
              });
            } catch (error) {
              // Un ejecutor que lanza no reporta gasto: se carga la
              // asignación entera (fail-closed) y no se reintenta a ciegas.
              result = {
                text: '',
                error: error instanceof Error ? error.message : String(error),
              };
            }
            const reported =
              typeof result.toolCalls === 'number' && Number.isFinite(result.toolCalls)
                ? Math.max(0, Math.floor(result.toolCalls))
                : attemptAllocated;
            // Se devuelve la reserva no usada; el gasto real manda, con
            // techo en lo asignado más lo que quedaba libre (nunca sobre el
            // total). Lo liberado financia reintentos y subtareas siguientes.
            const charged = Math.min(reported, attemptAllocated + (budgetTotal - spent));
            spent += charged - attemptAllocated;
            spentTotal += charged;
            const empty = !result.error?.trim() && result.text.trim() === '';
            const error = result.error?.trim()
              ? result.error.trim()
              : empty
                ? 'Terminó sin devolver ninguna respuesta; no se da por hecha.'
                : undefined;
            if (error === undefined) {
              outcome = {
                id,
                title: task.title,
                status: 'done',
                text: result.text,
                allocatedToolCalls: allocatedTotal,
                spentToolCalls: spentTotal,
                attempts: attempt,
                ...(result.childId ? { childId: result.childId } : {}),
                ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
              };
              break;
            }
            const aborted = options.signal?.aborted === true;
            const retryable = !aborted && (result.retryable ?? empty);
            if (retryable && attempt < maxAttempts) {
              chain.append({
                taskId: orchestrationId,
                kind: 'subtask-retry',
                actor: `subagente:${id}`,
                summary: `${task.title}: intento ${attempt} falló (${error}); se reintenta`,
                data: {
                  subtask: id,
                  attempt,
                  allocated: attemptAllocated,
                  spent: charged,
                  spentTotal: spent,
                },
              });
              previousError = error;
              continue;
            }
            outcome = {
              id,
              title: task.title,
              status: aborted ? 'skipped-aborted' : 'failed',
              text: '',
              error,
              allocatedToolCalls: allocatedTotal,
              spentToolCalls: spentTotal,
              attempts: attempt,
              ...(result.childId ? { childId: result.childId } : {}),
              ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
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
 * Fallos del pool que merece la pena reintentar: el entorno falló, no el
 * contrato. Timeout, red caída, límite del proveedor (429), error del
 * servidor (5xx) y cola llena son transitorios; permiso denegado, presupuesto
 * superado, cancelación, profundidad o rol desconocido volverían a fallar
 * igual y reintentarlos solo quemaría presupuesto.
 */
const RETRYABLE_ERROR =
  /tiempo agotado|timeout|sin red|network|fetch failed|econn|etimedout|enotfound|eai_again|socket|429|rate.?limit|demasiadas peticiones|\b5\d\d\b|cola de subagentes llena/i;
const NEVER_RETRYABLE =
  /cerrado|cancelada|se paró|permiso|denegad|supero el limite|profundidad|desconocido|no valido|esta vacia/i;

export function isRetryableSubagentError(message: string): boolean {
  return RETRYABLE_ERROR.test(message) && !NEVER_RETRYABLE.test(message);
}

export interface PoolRunnerOptions {
  /** Chat dueño del plan: sus hijos se ven en listar/parte y solo él los toca. */
  owner?: string;
  /** Extracto acotado del padre para todos los hijos del plan. */
  contexto?: string;
  /** Herramientas del hilo que delega (se aíslan dentro del runner del hijo). */
  parentTools?: () => readonly unknown[];
}

/**
 * Ejecutor sobre el SubagentPool real.
 *
 * La asignación del orquestador se impone como techo del hijo
 * (`maxToolCalls`), el gasto real vuelve para liberar fondo, y el hijo queda
 * registrado con dueño y etiqueta como cualquier delegación suelta. El texto
 * de las dependencias y el contexto del padre viajan por el canal `contexto`
 * del pool (acotado a 4000 caracteres, enmarcado como material), nunca
 * pegados a la tarea sin tope. Sin `approve` en el contexto: los hijos del
 * plan son de lectura y no heredan aprobaciones.
 */
export function poolRunner(
  pool: SubagentPool,
  parentDepth = 0,
  opts: PoolRunnerOptions = {},
): OrchestrationRunner {
  return async ({ task, budgetToolCalls, context, attempt, previousError, signal }) => {
    const depsText = Object.entries(context)
      .map(([id, text]) => `--- Resultado de «${id}» ---\n${text}`)
      .join('\n\n');
    const contexto = [opts.contexto?.trim(), depsText].filter(Boolean).join('\n\n');
    const fullTask = [
      task.task,
      attempt > 1 && previousError
        ? `\nIntento ${attempt}: el anterior falló (${previousError}). Cambia de enfoque o de fuentes; no repitas lo mismo.`
        : '',
      `\nPresupuesto: máximo ${budgetToolCalls} llamadas a herramientas.`,
    ].join('');
    const result = await pool.run({
      task: fullTask,
      label: task.title,
      parentDepth,
      maxToolCalls: budgetToolCalls,
      ...(task.timeoutMs !== undefined ? { timeoutMs: task.timeoutMs } : {}),
      ...(task.role ? { role: task.role } : {}),
      ...(task.tools ? { tools: task.tools } : {}),
      ...(contexto ? { contexto } : {}),
      ...(opts.owner ? { owner: opts.owner } : {}),
      ...(signal ? { signal } : {}),
      context: {
        ...(opts.parentTools ? { parentTools: opts.parentTools } : {}),
        ...(opts.owner ? { owner: opts.owner } : {}),
      },
    });
    return {
      text: result.error ? '' : result.text,
      ...(result.error
        ? { error: result.error, retryable: isRetryableSubagentError(result.error) }
        : {}),
      ...(result.toolCalls !== undefined ? { toolCalls: result.toolCalls } : {}),
      childId: result.id,
      durationMs: result.durationMs,
    };
  };
}
