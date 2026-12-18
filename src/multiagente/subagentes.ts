// Subagentes estilo OpenClaw: una sesión lanza hijos con su propia session
// key (`agent:<id>:subagent:<hijo>`), un presupuesto cerrado y un anuncio de
// vuelta a la sesión padre cuando terminan. El padre no hace polling: el
// anuncio llega por callback y queda registrado.
//
// Presupuesto: tokens y llamadas a herramientas se reservan al lanzar y se
// liquidan al terminar con el consumo real que declare el runner. Un hijo
// que se pasa de presupuesto termina como 'budget-exceeded', no en silencio.
// La profundidad y el número de hijos vivos por padre tienen techo.

import { parseSessionKey, subagentSessionKey } from './session-key.js';

export interface SubagentBudget {
  maxTokens: number;
  maxToolCalls: number;
  timeoutMs?: number;
}

export interface SubagentUsage {
  tokens: number;
  toolCalls: number;
}

export type SubagentStatus = 'running' | 'done' | 'failed' | 'budget-exceeded' | 'timeout';

export interface SubagentRunResult {
  text: string;
  usage: SubagentUsage;
}

export type SubagentRunner = (input: {
  sessionKey: string;
  parentSessionKey: string;
  task: string;
  budget: SubagentBudget;
  depth: number;
  signal: AbortSignal;
}) => Promise<SubagentRunResult>;

export interface SubagentRecord {
  id: string;
  sessionKey: string;
  parentSessionKey: string;
  agentId: string;
  task: string;
  label?: string;
  depth: number;
  budget: SubagentBudget;
  status: SubagentStatus;
  startedAt: number;
  finishedAt?: number;
  usage?: SubagentUsage;
  resultText?: string;
  error?: string;
}

/** Anuncio de vuelta a la sesión padre cuando un hijo termina. */
export interface SubagentAnnouncement {
  parentSessionKey: string;
  childSessionKey: string;
  childId: string;
  label?: string;
  status: Exclude<SubagentStatus, 'running'>;
  text: string;
  usage?: SubagentUsage;
}

export interface SubagentCoordinatorOptions {
  runner: SubagentRunner;
  /** Techo de anidamiento (padre = 0). Por defecto 2. */
  maxDepth?: number;
  /** Hijos vivos a la vez por sesión padre. Por defecto 8. */
  maxChildrenPerParent?: number;
  /** Presupuesto total reservable por sesión padre. Sin techo si se omite. */
  parentBudget?: SubagentBudget;
  onAnnounce?: (announcement: SubagentAnnouncement) => void;
  now?: () => number;
}

let counter = 0;

export class SubagentCoordinator {
  private readonly records = new Map<string, SubagentRecord>();
  private readonly announcements: SubagentAnnouncement[] = [];
  private readonly reserved = new Map<string, SubagentUsage>();
  private readonly options: Required<
    Pick<SubagentCoordinatorOptions, 'maxDepth' | 'maxChildrenPerParent'>
  > &
    SubagentCoordinatorOptions;

  constructor(options: SubagentCoordinatorOptions) {
    this.options = { maxDepth: 2, maxChildrenPerParent: 8, ...options };
  }

  /** Lanza un hijo y devuelve su registro al momento; `done` resuelve con el
   * registro final y el anuncio ya emitido. Lanza si el padre no es una
   * sesión válida, si se supera la profundidad o si no cabe en presupuesto. */
  spawn(input: {
    parentSessionKey: string;
    task: string;
    label?: string;
    budget: SubagentBudget;
    depth?: number;
  }): { record: SubagentRecord; done: Promise<SubagentRecord> } {
    const parent = parseSessionKey(input.parentSessionKey);
    if (!parent) throw new Error(`session key padre inválida: ${input.parentSessionKey}`);
    if (!input.task.trim()) throw new Error('tarea de subagente vacía');
    const depth = input.depth ?? (parent.kind === 'subagent' ? 1 : 0);
    if (depth >= this.options.maxDepth) {
      throw new Error(`profundidad máxima de subagentes alcanzada (${this.options.maxDepth})`);
    }
    const live = [...this.records.values()].filter(
      (r) => r.parentSessionKey === input.parentSessionKey && r.status === 'running',
    ).length;
    if (live >= this.options.maxChildrenPerParent) {
      throw new Error(
        `demasiados subagentes vivos para ${input.parentSessionKey} (${this.options.maxChildrenPerParent})`,
      );
    }
    this.reserve(input.parentSessionKey, input.budget);

    counter += 1;
    const id = `sub-${counter.toString(36)}-${Date.now().toString(36)}`;
    const now = this.options.now ?? Date.now;
    const record: SubagentRecord = {
      id,
      sessionKey: subagentSessionKey(parent.agentId, id),
      parentSessionKey: input.parentSessionKey,
      agentId: parent.agentId,
      task: input.task,
      label: input.label,
      depth: depth + 1,
      budget: input.budget,
      status: 'running',
      startedAt: now(),
    };
    this.records.set(id, record);
    const done = this.run(record).then(() => record);
    return { record, done };
  }

  private reserve(parentSessionKey: string, budget: SubagentBudget): void {
    if (budget.maxTokens <= 0 || budget.maxToolCalls <= 0) {
      throw new Error('presupuesto de subagente debe ser positivo');
    }
    const cap = this.options.parentBudget;
    const current = this.reserved.get(parentSessionKey) ?? { tokens: 0, toolCalls: 0 };
    const next = {
      tokens: current.tokens + budget.maxTokens,
      toolCalls: current.toolCalls + budget.maxToolCalls,
    };
    if (cap && (next.tokens > cap.maxTokens || next.toolCalls > cap.maxToolCalls)) {
      throw new Error(
        `presupuesto del padre agotado para ${parentSessionKey}: ` +
          `${next.tokens}/${cap.maxTokens} tokens, ${next.toolCalls}/${cap.maxToolCalls} herramientas`,
      );
    }
    this.reserved.set(parentSessionKey, next);
  }

  private settle(record: SubagentRecord): void {
    // Se libera lo reservado y se carga el consumo real: el padre puede
    // lanzar otro hijo con lo que el anterior no gastó.
    const current = this.reserved.get(record.parentSessionKey) ?? { tokens: 0, toolCalls: 0 };
    const usage = record.usage ?? { tokens: 0, toolCalls: 0 };
    this.reserved.set(record.parentSessionKey, {
      tokens: Math.max(0, current.tokens - record.budget.maxTokens + usage.tokens),
      toolCalls: Math.max(0, current.toolCalls - record.budget.maxToolCalls + usage.toolCalls),
    });
  }

  private async run(record: SubagentRecord): Promise<void> {
    const now = this.options.now ?? Date.now;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const running = this.options.runner({
        sessionKey: record.sessionKey,
        parentSessionKey: record.parentSessionKey,
        task: record.task,
        budget: record.budget,
        depth: record.depth,
        signal: controller.signal,
      });
      const result = record.budget.timeoutMs
        ? await Promise.race([
            running,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                controller.abort();
                reject(new Error('timeout'));
              }, record.budget.timeoutMs);
            }),
          ])
        : await running;
      record.usage = result.usage;
      record.resultText = result.text;
      record.status =
        result.usage.tokens > record.budget.maxTokens ||
        result.usage.toolCalls > record.budget.maxToolCalls
          ? 'budget-exceeded'
          : 'done';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      record.error = message;
      record.status = message === 'timeout' ? 'timeout' : 'failed';
    } finally {
      if (timer) clearTimeout(timer);
      record.finishedAt = now();
      this.settle(record);
      const announcement: SubagentAnnouncement = {
        parentSessionKey: record.parentSessionKey,
        childSessionKey: record.sessionKey,
        childId: record.id,
        label: record.label,
        status: record.status as Exclude<SubagentStatus, 'running'>,
        text:
          record.status === 'done' || record.status === 'budget-exceeded'
            ? (record.resultText ?? '')
            : (record.error ?? record.status),
        usage: record.usage,
      };
      this.announcements.push(announcement);
      this.options.onAnnounce?.(announcement);
    }
  }

  get(id: string): SubagentRecord | undefined {
    return this.records.get(id);
  }

  /** Hijos de una sesión padre, en orden de lanzamiento. */
  childrenOf(parentSessionKey: string): SubagentRecord[] {
    return [...this.records.values()].filter((r) => r.parentSessionKey === parentSessionKey);
  }

  /** Anuncios pendientes de leer para una sesión padre (y los consume). */
  drainAnnouncements(parentSessionKey: string): SubagentAnnouncement[] {
    const mine = this.announcements.filter((a) => a.parentSessionKey === parentSessionKey);
    for (const announcement of mine) {
      this.announcements.splice(this.announcements.indexOf(announcement), 1);
    }
    return mine;
  }

  /** Consumo cargado al padre (reservas vivas + gasto real liquidado). */
  parentUsage(parentSessionKey: string): SubagentUsage {
    return this.reserved.get(parentSessionKey) ?? { tokens: 0, toolCalls: 0 };
  }
}
