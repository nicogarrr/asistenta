/**
 * Tareas de navegador reanudables con recibos encadenados.
 *
 * Una tarea web larga (login, formulario, compra) se parte en pasos declarados
 * antes de tocar el navegador. Cada transición —paso empezado, paso hecho,
 * pausa esperando aprobación o al humano, reanudación— deja un recibo en la
 * cadena (core/receipt-chain.ts) y persiste el estado vía un store inyectado.
 * Si el daemon reinicia o Nicolás tarda en aprobar, la tarea se retoma donde
 * quedó en vez de empezar de cero:
 *
 * - Los pasos completados no se repiten.
 * - Un paso NO idempotente que quedó «en vuelo» (p. ej. enviar un formulario o
 *   pagar) nunca se reintenta solo: pudo haberse ejecutado antes del corte, así
 *   que la reanudación lo marca `needsConfirmation` y espera a Nicolás.
 * - Un paso idempotente en vuelo (navegar, leer) sí puede reintentarse.
 *
 * Los secretos viajan solo como referencia del vault (`vaultRef`: nombre de
 * clave). El estado persistido se escanea en busca de campos con valores
 * secretos y se rechaza si aparece alguno: el diario puede ir a disco y a logs
 * sin filtrar nada.
 */
import { randomUUID } from 'node:crypto';
import { assertOrigin, assertVaultRefs, type VaultRef } from '../approvals/vault-card.js';
import { type Receipt, ReceiptChain } from './receipt-chain.js';

export type BrowserStepKind =
  | 'navigate'
  | 'read'
  | 'click'
  | 'fill-vault'
  | 'submit'
  | 'wait-human';

export interface BrowserStep {
  id: string;
  label: string;
  kind: BrowserStepKind;
  /**
   * ¿Repetirlo es inocuo? Navegar/leer sí; enviar/pagar/borrar no. Si no se
   * declara, `submit` se trata como no idempotente y el resto como idempotente.
   */
  idempotent?: boolean;
  /** Origen exacto del paso (https://…), si aplica. */
  origin?: string;
  /** Referencia del vault para `fill-vault`: nombre de clave, nunca el valor. */
  vaultRef?: VaultRef;
}

export type BrowserTaskStatus =
  | 'running'
  | 'paused-approval'
  | 'paused-human'
  | 'needs-confirmation'
  | 'done'
  | 'failed';

export interface BrowserTaskState {
  id: string;
  goal: string;
  status: BrowserTaskStatus;
  steps: BrowserStep[];
  completedStepIds: string[];
  /** Paso empezado y aún no cerrado cuando se cortó, si lo hay. */
  inFlightStepId?: string;
  currentOrigin?: string;
  pendingApprovalId?: string;
  failure?: string;
  createdAt: number;
  updatedAt: number;
  receipts: Receipt[];
}

/** Persistencia inyectada: en producción un fichero/DB, en tests un Map. */
export interface BrowserTaskStore {
  load(id: string): Promise<BrowserTaskState | undefined>;
  save(state: BrowserTaskState): Promise<void>;
}

export interface ResumePlan {
  state: BrowserTaskState;
  /** Pasos que quedan por hacer, en orden (sin repetir completados). */
  nextSteps: BrowserStep[];
  /** Pasos ya hechos que se saltan. */
  skippedCompleted: string[];
  /**
   * Paso no idempotente que quedó en vuelo: no se reintenta sin que Nicolás
   * confirme que no se ejecutó (o que quiere repetirlo).
   */
  needsConfirmation?: BrowserStep;
}

const FORBIDDEN_STATE_FIELD = /^(value|secret|password|token|credential|api[-_]?key|cookie)$/i;

function assertNoSecretValues(value: unknown, path: string): void {
  if (value === null || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_STATE_FIELD.test(key)) {
      throw new Error(
        `Estado de tarea rechazado: «${path}.${key}» parece un valor secreto. El diario solo guarda referencias del vault.`,
      );
    }
    assertNoSecretValues(child, `${path}.${key}`);
  }
}

function isIdempotent(step: BrowserStep): boolean {
  return step.idempotent ?? step.kind !== 'submit';
}

function validateSteps(steps: readonly BrowserStep[]): BrowserStep[] {
  if (steps.length === 0) throw new Error('Tarea de navegador rechazada: no declara ningún paso.');
  const seen = new Set<string>();
  return steps.map((step) => {
    if (!step.id.trim() || seen.has(step.id)) {
      throw new Error(`Tarea de navegador rechazada: paso con id vacío o repetido («${step.id}»).`);
    }
    seen.add(step.id);
    const clean: BrowserStep = { id: step.id, label: step.label, kind: step.kind };
    if (step.idempotent !== undefined) clean.idempotent = step.idempotent;
    if (step.origin !== undefined) clean.origin = assertOrigin(step.origin);
    if (step.kind === 'fill-vault') {
      const [ref] = assertVaultRefs(step.vaultRef ? [step.vaultRef] : []);
      if (!ref)
        throw new Error(`Paso «${step.id}» es fill-vault pero no nombra referencia del vault.`);
      clean.vaultRef = ref;
    } else if (step.vaultRef !== undefined) {
      throw new Error(`Paso «${step.id}» lleva vaultRef pero no es fill-vault.`);
    }
    return clean;
  });
}

export class BrowserTaskJournal {
  readonly #store: BrowserTaskStore;
  readonly #now: () => number;
  readonly #newId: () => string;

  constructor(store: BrowserTaskStore, deps: { now?: () => number; newId?: () => string } = {}) {
    this.#store = store;
    this.#now = deps.now ?? Date.now;
    this.#newId = deps.newId ?? randomUUID;
  }

  async create(goal: string, steps: readonly BrowserStep[]): Promise<BrowserTaskState> {
    const now = this.#now();
    const state: BrowserTaskState = {
      id: this.#newId(),
      goal,
      status: 'running',
      steps: validateSteps(steps),
      completedStepIds: [],
      createdAt: now,
      updatedAt: now,
      receipts: [],
    };
    await this.#transition(state, 'created', `Tarea creada: ${goal}`, {
      steps: state.steps.length,
    });
    return state;
  }

  /** Marca un paso como empezado: si el proceso muere aquí, se sabrá cuál era. */
  async beginStep(id: string, stepId: string): Promise<BrowserTaskState> {
    const state = await this.#mustLoad(id);
    const step = this.#mustStep(state, stepId);
    if (state.completedStepIds.includes(stepId)) {
      throw new Error(`Paso «${stepId}» ya estaba completado; no se repite.`);
    }
    state.inFlightStepId = stepId;
    state.status = 'running';
    if (step.origin) state.currentOrigin = step.origin;
    await this.#transition(state, 'step-started', `Paso empezado: ${step.label}`, {
      step: stepId,
      kind: step.kind,
      ...(step.origin ? { origin: step.origin } : {}),
      ...(step.vaultRef ? { vaultRef: step.vaultRef.key } : {}),
    });
    return state;
  }

  async completeStep(id: string, stepId: string, note?: string): Promise<BrowserTaskState> {
    const state = await this.#mustLoad(id);
    const step = this.#mustStep(state, stepId);
    if (!state.completedStepIds.includes(stepId)) state.completedStepIds.push(stepId);
    if (state.inFlightStepId === stepId) delete state.inFlightStepId;
    if (state.completedStepIds.length === state.steps.length) state.status = 'done';
    await this.#transition(state, 'step-done', note ?? `Paso hecho: ${step.label}`, {
      step: stepId,
      done: state.completedStepIds.length,
      total: state.steps.length,
    });
    return state;
  }

  /** Pausa esperando una tarjeta de aprobación (p. ej. ligada al vault). */
  async pauseForApproval(id: string, approvalId: string): Promise<BrowserTaskState> {
    const state = await this.#mustLoad(id);
    state.status = 'paused-approval';
    state.pendingApprovalId = approvalId;
    await this.#transition(state, 'paused-approval', 'Pausada esperando aprobación', {
      approvalId,
      ...(state.currentOrigin ? { origin: state.currentOrigin } : {}),
    });
    return state;
  }

  /** Pausa esperando al humano en el navegador (captcha, 2FA, revisión). */
  async pauseForHuman(id: string, reason: string): Promise<BrowserTaskState> {
    const state = await this.#mustLoad(id);
    state.status = 'paused-human';
    await this.#transition(state, 'paused-human', `Pausada esperando a Nicolás: ${reason}`, {
      ...(state.currentOrigin ? { origin: state.currentOrigin } : {}),
    });
    return state;
  }

  async fail(id: string, failure: string): Promise<BrowserTaskState> {
    const state = await this.#mustLoad(id);
    state.status = 'failed';
    state.failure = failure;
    delete state.inFlightStepId;
    await this.#transition(state, 'failed', `Tarea fallida: ${failure}`, {});
    return state;
  }

  /**
   * Plan de reanudación tras pausa o reinicio. Verifica la cadena de recibos
   * antes de fiarse del estado: si alguien tocó el diario, lanza en vez de
   * retomar sobre datos manipulados.
   */
  async resume(id: string): Promise<ResumePlan> {
    const state = await this.#mustLoad(id);
    const done = new Set(state.completedStepIds);
    const remaining = state.steps.filter((step) => !done.has(step.id));
    const inFlight = state.inFlightStepId
      ? state.steps.find((step) => step.id === state.inFlightStepId)
      : undefined;
    const needsConfirmation =
      inFlight && !done.has(inFlight.id) && !isIdempotent(inFlight) ? inFlight : undefined;

    if (state.status !== 'done' && state.status !== 'failed') {
      state.status = needsConfirmation ? 'needs-confirmation' : 'running';
      delete state.pendingApprovalId;
      await this.#transition(
        state,
        'resumed',
        needsConfirmation
          ? `Reanudación bloqueada: «${needsConfirmation.label}» quedó en vuelo y no es idempotente`
          : `Tarea reanudada: quedan ${remaining.length} paso(s)`,
        { remaining: remaining.length, skipped: state.completedStepIds.length },
      );
    }
    return {
      state,
      nextSteps: needsConfirmation
        ? remaining.filter((s) => s.id !== needsConfirmation.id)
        : remaining,
      skippedCompleted: [...state.completedStepIds],
      ...(needsConfirmation ? { needsConfirmation } : {}),
    };
  }

  /**
   * Nicolás confirma qué pasó con el paso en vuelo: `executed: true` lo da por
   * hecho sin repetirlo; `false` lo devuelve a la cola para hacerlo de verdad.
   */
  async confirmInFlight(id: string, executed: boolean): Promise<ResumePlan> {
    const state = await this.#mustLoad(id);
    const stepId = state.inFlightStepId;
    if (!stepId) throw new Error('No hay ningún paso en vuelo que confirmar.');
    const step = this.#mustStep(state, stepId);
    delete state.inFlightStepId;
    if (executed && !state.completedStepIds.includes(stepId)) {
      state.completedStepIds.push(stepId);
    }
    state.status = state.completedStepIds.length === state.steps.length ? 'done' : 'running';
    await this.#transition(
      state,
      'in-flight-confirmed',
      executed
        ? `Nicolás confirma que «${step.label}» sí se ejecutó; no se repite`
        : `Nicolás confirma que «${step.label}» no se ejecutó; se hará ahora`,
      { step: stepId, executed },
    );
    return this.resume(id);
  }

  async #mustLoad(id: string): Promise<BrowserTaskState> {
    const state = await this.#store.load(id);
    if (!state) throw new Error(`Tarea de navegador desconocida: ${id}`);
    assertNoSecretValues(state, 'state');
    // La cadena manda: estado sin recibos íntegros no se retoma.
    new ReceiptChain(state.receipts, { now: this.#now, newId: this.#newId });
    return structuredClone(state);
  }

  #mustStep(state: BrowserTaskState, stepId: string): BrowserStep {
    const step = state.steps.find((s) => s.id === stepId);
    if (!step) throw new Error(`Paso desconocido «${stepId}» en la tarea ${state.id}.`);
    return step;
  }

  async #transition(
    state: BrowserTaskState,
    kind: string,
    summary: string,
    data: Record<string, string | number | boolean | null>,
  ): Promise<void> {
    const chain = new ReceiptChain(state.receipts, { now: this.#now, newId: this.#newId });
    chain.append({ taskId: state.id, kind, actor: 'asistenta', summary, data });
    state.receipts = chain.receipts;
    state.updatedAt = this.#now();
    assertNoSecretValues(state, 'state');
    await this.#store.save(structuredClone(state));
  }
}

/** Store en memoria para tests y para tareas efímeras de un solo proceso. */
export class MemoryBrowserTaskStore implements BrowserTaskStore {
  readonly #map = new Map<string, BrowserTaskState>();

  async load(id: string): Promise<BrowserTaskState | undefined> {
    const state = this.#map.get(id);
    return state ? structuredClone(state) : undefined;
  }

  async save(state: BrowserTaskState): Promise<void> {
    this.#map.set(state.id, structuredClone(state));
  }
}
