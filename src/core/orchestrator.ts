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
 * - Contrato de salida verificado (2026-12-13): una subtarea puede declarar
 *   qué debe traer su texto (secciones, menciones literales, tamaño, fuentes
 *   con URL). Se comprueba de forma determinista antes de darla por hecha:
 *   si falta algo, no entra en la síntesis ni alimenta a sus dependientes;
 *   se reintenta (si quedan reintentos) diciéndole al hijo exactamente qué
 *   falta. Sin contrato, el comportamiento es el de siempre.
 * - Aprendizaje con puerta de eval: la traza estructurada (tool/acción/ok,
 *   saneada, sin texto) solo sube al padre desde subtareas HECHAS —y con
 *   contrato cumplido si lo había—. Lo que falló o no verificó no enseña:
 *   que una herramienta respondiera a mitad de una subtarea fallida no prueba
 *   que esa vía resolviera nada. Así `recordLessons` aprende de planes igual
 *   que de delegaciones sueltas, sin que el texto del hijo pueda plantar
 *   lecciones (solo viajan etiquetas cortas, ver skills/lessons.ts).
 */
import { randomUUID } from 'node:crypto';
import type { RunStep } from '../skills/lessons.js';
import { type Receipt, ReceiptChain } from './receipt-chain.js';
import { type SubagentPool, sanitizeSteps } from './subagent.js';

/**
 * Contrato de salida de una subtarea: lo que su texto debe traer para contar
 * como hecha. Todo literal y acotado (nada de regex del modelo: un patrón
 * arbitrario sería lento, frágil y difícil de explicar al hijo al reintentar).
 */
export interface OutputContract {
  /** Encabezados que deben aparecer como línea propia (p. ej. «Fuentes»). */
  sections?: string[];
  /** Menciones literales que deben aparecer en el texto. */
  mustContain?: string[];
  /** Tamaño mínimo del texto (caracteres, sin espacios de borde). */
  minChars?: number;
  /** Tamaño máximo del texto: obliga a resumir en vez de volcar. */
  maxChars?: number;
  /** Exige al menos una fuente con URL (http/https o enlace markdown). */
  requireSources?: boolean;
}

/** Veredicto del contrato: qué falta, en frases que el hijo puede corregir. */
export interface ContractVerdict {
  ok: boolean;
  missing: string[];
}

const normalizeForContract = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Una sección cuenta si una línea propia la encabeza (#, **, - o «Sección:»). */
function hasSection(text: string, section: string): boolean {
  const wanted = normalizeForContract(section);
  return text.split(/\r?\n/).some((line) => {
    const clean = normalizeForContract(line.replace(/^[#>*\-\s]+/, '').replace(/[*_]+$/g, ''));
    return clean === wanted || clean.startsWith(`${wanted}:`) || clean.startsWith(`${wanted} `);
  });
}

/**
 * Comprueba el contrato de forma determinista. Sin contrato (o vacío) siempre
 * cumple: el contrato es opt-in por subtarea, no una barrera nueva para todo.
 */
export function verifyOutputContract(
  text: string,
  contract: OutputContract | undefined,
): ContractVerdict {
  if (!contract) return { ok: true, missing: [] };
  const missing: string[] = [];
  const body = text.trim();
  for (const section of contract.sections ?? []) {
    if (!hasSection(body, section)) missing.push(`la sección «${section}»`);
  }
  const normalized = normalizeForContract(body);
  for (const mention of contract.mustContain ?? []) {
    if (!normalized.includes(normalizeForContract(mention)))
      missing.push(`la mención «${mention}»`);
  }
  if (contract.minChars !== undefined && body.length < contract.minChars) {
    missing.push(`al menos ${contract.minChars} caracteres (trae ${body.length})`);
  }
  if (contract.maxChars !== undefined && body.length > contract.maxChars) {
    missing.push(`como mucho ${contract.maxChars} caracteres (trae ${body.length})`);
  }
  if (
    contract.requireSources &&
    !/https?:\/\/\S+/.test(body) &&
    !/\[[^\]]+\]\([^)]+\)/.test(body)
  ) {
    missing.push('fuentes con URL');
  }
  return { ok: missing.length === 0, missing };
}

/** Instrucción de contrato para el prompt del hijo (lo que luego se verifica). */
export function contractInstructions(contract: OutputContract | undefined): string {
  if (!contract) return '';
  const parts: string[] = [];
  if (contract.sections?.length)
    parts.push(`incluye estas secciones como encabezado propio: ${contract.sections.join(', ')}`);
  if (contract.mustContain?.length)
    parts.push(`menciona literalmente: ${contract.mustContain.join(', ')}`);
  if (contract.minChars !== undefined) parts.push(`al menos ${contract.minChars} caracteres`);
  if (contract.maxChars !== undefined) parts.push(`como mucho ${contract.maxChars} caracteres`);
  if (contract.requireSources) parts.push('cita las fuentes con su URL');
  if (!parts.length) return '';
  return `\nContrato de salida (se verifica antes de dar la subtarea por hecha): ${parts.join('; ')}.`;
}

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
  /** Contrato de salida verificado antes de darla por hecha (ver OutputContract). */
  contract?: OutputContract;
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
  /** Traza estructurada del intento (tool/acción/ok, sin texto), para aprender. */
  steps?: RunStep[];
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
  /** Veredicto del contrato de salida, si la subtarea declaró uno. */
  contract?: ContractVerdict;
}

export interface OrchestrationResult {
  status: 'done' | 'partial' | 'failed';
  outcomes: TaskOutcome[];
  /** Síntesis única para el padre, en orden del plan. */
  synthesis: string;
  spentToolCalls: number;
  budgetToolCalls: number;
  receipts: Receipt[];
  /**
   * Traza saneada de las subtareas hechas (en orden del plan, con tope), para
   * que el padre aprenda fallos→recuperaciones vía recordLessons. Las fallidas
   * o sin contrato cumplido no aportan: no probaron que su vía funcionara.
   */
  steps: RunStep[];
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
    if (task.contract !== undefined) validateContract(task.id, task.contract);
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

function validateContract(id: string, contract: OutputContract): void {
  const bad = (why: string): never => {
    throw new Error(`Plan rechazado: contrato de «${id}» ${why}.`);
  };
  for (const [name, list] of [
    ['secciones', contract.sections],
    ['menciones', contract.mustContain],
  ] as const) {
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length > 8) bad(`tiene más de 8 ${name}`);
    for (const item of list) {
      if (typeof item !== 'string' || !item.trim() || item.trim().length > 80)
        bad(`trae una entrada de ${name} vacía o de más de 80 caracteres`);
    }
  }
  for (const [name, value] of [
    ['minChars', contract.minChars],
    ['maxChars', contract.maxChars],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > 20_000))
      bad(`tiene ${name} fuera de 0-20000`);
  }
  if (
    contract.minChars !== undefined &&
    contract.maxChars !== undefined &&
    contract.minChars > contract.maxChars
  )
    bad('pide más caracteres mínimos que máximos');
  if (contract.requireSources !== undefined && typeof contract.requireSources !== 'boolean')
    bad('tiene requireSources no booleano');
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
  /** Trazas de subtareas hechas, por id; se ordenan por el plan al final. */
  const learnedSteps = new Map<string, RunStep[]>();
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
        ...(outcome.contract ? { contractOk: outcome.contract.ok } : {}),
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

  const skip = (
    task: OrchestratedTask,
    status: Exclude<TaskOutcomeStatus, 'done' | 'failed'>,
    error: string,
  ): void => {
    record({
      id: task.id,
      title: task.title,
      status,
      text: '',
      error,
      allocatedToolCalls: 0,
      spentToolCalls: 0,
      attempts: 0,
    });
  };

  await new Promise<void>((resolveAll) => {
    const pump = (): void => {
      // Un salto puede desbloquear OTRO salto anterior en el plan. Propágalos
      // antes de lanzar hijos: un informe no puede suplir una lectura fallida.
      // Cada pasada que se repite quita al menos una tarea (máximo 32).
      let before: number;
      do {
        before = pending.size;
        for (const id of pending) {
          const task = byId.get(id);
          if (!task) continue;
          if (options.signal?.aborted) {
            skip(task, 'skipped-aborted', 'Cancelada antes de empezar.');
            continue;
          }
          if (!depsSettled(task)) continue;
          const blockedBy = depsBlocked(task);
          if (blockedBy) {
            skip(task, 'skipped-dependency', `Depende de «${blockedBy}», que no terminó bien.`);
          } else if (active === 0 && spent === budgetTotal && (task.budgetToolCalls ?? 1) > 0) {
            // Mientras haya hijos activos, parte de «spent» puede ser una
            // reserva: espera la liquidación antes de dar el fondo por agotado.
            skip(task, 'skipped-budget', `Sin presupuesto: quedan 0 de ${budgetTotal} llamadas.`);
          }
        }
      } while (pending.size < before);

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

      for (const id of pending) {
        if (active >= maxConcurrent || options.signal?.aborted) break;
        const task = byId.get(id);
        if (!task || !depsSettled(task)) continue;
        const allocated = allocate(task, pending.size);
        // Puede quedar una tarea sin coste, incluso si toda la reserva está ocupada.
        if (allocated <= 0 && (task.budgetToolCalls ?? 1) > 0) continue;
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
          const attemptSteps: RunStep[] = [];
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
            attemptSteps.push(...sanitizeSteps(result.steps));
            // /stop puede llegar entre el final del hijo y la aceptación del
            // resultado: cuenta el gasto, no el texto, el contrato ni la traza.
            const aborted = options.signal?.aborted === true;
            const failure = aborted ? 'Cancelada durante la ejecución.' : result.error?.trim();
            const empty = !failure && result.text.trim() === '';
            // Contrato: texto que no trae lo pactado no es «hecha», aunque el
            // hijo no reporte error. El veredicto dice qué falta para que el
            // reintento lo corrija en vez de repetir a ciegas.
            const verdict =
              !failure && !empty && task.contract
                ? verifyOutputContract(result.text, task.contract)
                : undefined;
            const error = failure
              ? failure
              : empty
                ? 'Terminó sin devolver ninguna respuesta; no se da por hecha.'
                : verdict && !verdict.ok
                  ? `Contrato de salida incumplido: falta ${verdict.missing.join(', ')}.`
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
                ...(verdict ? { contract: verdict } : {}),
              };
              break;
            }
            // Incumplir el contrato sí se reintenta: el hijo recibe qué falta
            // y puede corregirlo. (El fallo de contrato que no se reintenta es
            // el de permisos/presupuesto, que marca retryable=false el pool.)
            const retryable =
              !aborted && (verdict && !verdict.ok ? true : (result.retryable ?? empty));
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
              ...(verdict ? { contract: verdict } : {}),
            };
          }
          // Puerta de eval del aprendizaje: solo la subtarea hecha (contrato
          // cumplido si lo había) deja su traza para recordLessons.
          if (outcome.status === 'done' && attemptSteps.length) {
            learnedSteps.set(id, attemptSteps);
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
    steps: ordered.flatMap((o) => learnedSteps.get(o.id) ?? []).slice(0, 200),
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
      contractInstructions(task.contract),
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
      ...(result.steps?.length ? { steps: result.steps } : {}),
      childId: result.id,
      durationMs: result.durationMs,
    };
  };
}
