/**
 * Herramienta `tarea_navegador`: la superficie real del diario de tareas de
 * navegador reanudables (core/browser-task.ts), que hasta la ronda 3 era un
 * módulo huérfano sin nadie que lo llamara.
 *
 * La herramienta SOLO lleva el diario: declara los pasos antes de tocar el
 * navegador, marca cada paso al empezarlo y al terminarlo, y persiste el
 * estado con recibos encadenados en `<estado>/tareas-navegador.json`. Quien
 * actúa en la web sigue siendo la herramienta `browser`, con sus aprobaciones
 * de siempre por acción y origen: esto no abre una segunda vía para actuar.
 *
 * Aprobaciones seguras:
 * - `pausar_aprobacion` registra una tarjeta en el broker compartido
 *   (Telegram/panel la ven y la resuelven), de un solo uso (`onceOnly`) y con
 *   las referencias del vault de los pasos `fill-vault` pendientes (nombre de
 *   clave, nunca el valor). Sin un «una vez» fresco la tarea queda pausada.
 * - `confirmar_en_vuelo` (decidir si un paso no idempotente en vuelo se
 *   ejecutó) es always-ask en la Gate (permissions.ts): un sí fresco cada
 *   vez, nunca de un permiso guardado.
 * - `reanudar` nunca repite pasos hechos ni reintenta solo un paso no
 *   idempotente en vuelo: lo devuelve como pendiente de confirmación.
 *
 * Si PA_RECUPERACION está encendido, crear/cerrar una tarea apunta
 * inicio/fin en el diario de recuperación, para que el arranque del daemon
 * la retome (daemon/huerfanos-wiring.ts). Apagado, no se escribe nada ahí.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { type ApprovalBroker, approvals } from '../approvals/broker.js';
import {
  type BrowserStep,
  BrowserTaskJournal,
  type BrowserTaskState,
  type BrowserTaskStore,
  type ResumePlan,
} from '../core/browser-task.js';
import { lazySchema, Type } from '../core/lazy-schema.js';
import {
  openRecoveryJournal,
  RECOVERY_JOURNAL_FILE,
  type RecoveryJournal,
} from '../recuperacion/journal.js';

export const BROWSER_TASKS_FILE = 'tareas-navegador.json';
export { RECOVERY_JOURNAL_FILE };

/** Store en disco: un JSON con todas las tareas, escritura atómica 0600. */
export class FileBrowserTaskStore implements BrowserTaskStore {
  readonly #file: string;

  constructor(stateDir: string) {
    this.#file = join(stateDir, BROWSER_TASKS_FILE);
  }

  #readAll(): BrowserTaskState[] {
    if (!existsSync(this.#file)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.#file, 'utf8')) as { tasks?: unknown };
      if (!Array.isArray(parsed.tasks)) throw new Error('formato');
      return parsed.tasks as BrowserTaskState[];
    } catch {
      // Diario ilegible: no se inventan tareas y NO se pisa en silencio al
      // guardar la siguiente: se aparta con marca de tiempo (como el
      // registro de dispositivos) para poder rescatar los recibos a mano.
      try {
        renameSync(this.#file, `${this.#file}.corrupto-${Date.now()}`);
      } catch {
        // Si ni apartarlo se puede, el siguiente guardado lo sustituye.
      }
      return [];
    }
  }

  async load(id: string): Promise<BrowserTaskState | undefined> {
    const tasks = this.#readAll();
    const exact = tasks.find((t) => t.id === id);
    if (exact) return exact;
    // Prefijo corto solo si es el que se enseña (8) y no es ambiguo:
    // confirmar_en_vuelo sobre la tarea equivocada daría por hecho un pago
    // que quizá no se hizo. Ambiguo o demasiado corto = no encontrada.
    if (id.length < 8) return undefined;
    const matches = tasks.filter((t) => t.id.startsWith(id));
    return matches.length === 1 ? matches[0] : undefined;
  }

  async save(state: BrowserTaskState): Promise<void> {
    const tasks = this.#readAll().filter((t) => t.id !== state.id);
    tasks.push(structuredClone(state));
    mkdirSync(dirname(this.#file), { recursive: true });
    const tmp = `${this.#file}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.#file);
  }

  /** Todas las tareas, la más reciente primero (para listar/CLI). */
  list(): BrowserTaskState[] {
    return this.#readAll().sort((a, b) => b.updatedAt - a.updatedAt);
  }
}

export function renderBrowserTask(state: BrowserTaskState): string {
  const done = new Set(state.completedStepIds);
  const lines = [
    `Tarea ${state.id.slice(0, 8)} · ${state.status} · ${state.goal}`,
    ...state.steps.map((step) => {
      const mark = done.has(step.id)
        ? 'hecho'
        : state.inFlightStepId === step.id
          ? 'EN VUELO'
          : 'pendiente';
      const origin = step.origin ? ` (${step.origin})` : '';
      const vault = step.vaultRef ? ` [vault: ${step.vaultRef.key}]` : '';
      return `- [${mark}] ${step.id}: ${step.label} (${step.kind})${origin}${vault}`;
    }),
  ];
  if (state.pendingApprovalId) lines.push(`Esperando aprobación: ${state.pendingApprovalId}`);
  if (state.failure) lines.push(`Fallo: ${state.failure}`);
  lines.push(`Recibos encadenados: ${state.receipts.length}`);
  return lines.join('\n');
}

export function renderResumePlan(plan: ResumePlan): string {
  const lines = [renderBrowserTask(plan.state)];
  if (plan.skippedCompleted.length)
    lines.push(`Pasos ya hechos, no se repiten: ${plan.skippedCompleted.join(', ')}`);
  if (plan.needsConfirmation) {
    lines.push(
      `PENDIENTE DE CONFIRMACIÓN: «${plan.needsConfirmation.label}» (${plan.needsConfirmation.id}) ` +
        'quedó en vuelo y no es idempotente. No se reintenta solo: pregunta a Nicolás si se ' +
        'ejecutó y usa confirmar_en_vuelo con su respuesta.',
    );
  }
  if (plan.nextSteps.length)
    lines.push(`Siguientes pasos: ${plan.nextSteps.map((s) => s.id).join(' → ')}`);
  return lines.join('\n');
}

// Perezoso como el resto: construirlo al importar cargaba typebox en cada `pa ayuda`.
const StepParams = lazySchema(() =>
  Type.Object({
    id: Type.String({ minLength: 1, maxLength: 60 }),
    label: Type.String({ minLength: 1, maxLength: 200 }),
    kind: Type.Union([
      Type.Literal('navigate'),
      Type.Literal('read'),
      Type.Literal('click'),
      Type.Literal('fill-vault'),
      Type.Literal('submit'),
      Type.Literal('wait-human'),
    ]),
    idempotent: Type.Optional(Type.Boolean()),
    origin: Type.Optional(Type.String({ description: 'Exact origin, e.g. https://ejemplo.es' })),
    vaultRef: Type.Optional(
      Type.Object({
        key: Type.String({ minLength: 1, description: 'Vault key NAME only, never the value.' }),
        purpose: Type.String({ minLength: 1, maxLength: 200 }),
      }),
    ),
  }),
);

const Params = lazySchema(() =>
  Type.Object({
    action: Type.Union([
      Type.Literal('crear'),
      Type.Literal('listar'),
      Type.Literal('ver'),
      Type.Literal('empezar_paso'),
      Type.Literal('completar_paso'),
      Type.Literal('pausar_aprobacion'),
      Type.Literal('pausar_humano'),
      Type.Literal('reanudar'),
      Type.Literal('confirmar_en_vuelo'),
      Type.Literal('fallar'),
    ]),
    id: Type.Optional(Type.String({ description: 'Task id (short prefix from listar works).' })),
    goal: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
    steps: Type.Optional(Type.Array(StepParams(), { minItems: 1, maxItems: 30 })),
    stepId: Type.Optional(Type.String({ minLength: 1 })),
    note: Type.Optional(Type.String({ maxLength: 500 })),
    ejecutado: Type.Optional(
      Type.Boolean({ description: 'confirmar_en_vuelo: did the in-flight step actually run?' }),
    ),
  }),
);

function reply(text: string, isError = false): AgentToolResult {
  return { content: [{ type: 'text', text }], details: {}, isError };
}

export interface BrowserTaskToolDeps {
  env?: NodeJS.ProcessEnv;
  broker?: ApprovalBroker;
  /** Diario de recuperación ya abierto; por defecto se abre si el flag está encendido. */
  journal?: RecoveryJournal | null;
  store?: FileBrowserTaskStore;
}

export function createBrowserTaskTool(
  stateDir: string,
  deps: BrowserTaskToolDeps = {},
): AgentTool<ReturnType<typeof Params>> {
  const store = deps.store ?? new FileBrowserTaskStore(stateDir);
  const journal = new BrowserTaskJournal(store);
  const broker = deps.broker ?? approvals;
  const recovery =
    deps.journal !== undefined
      ? deps.journal
      : openRecoveryJournal(join(stateDir, RECOVERY_JOURNAL_FILE), deps.env ?? process.env);

  const noteRecovery = (state: BrowserTaskState): void => {
    if (!recovery) return;
    try {
      if (state.status === 'done' || state.status === 'failed') {
        recovery.record({ id: `tarea-navegador-${state.id}`, kind: 'fin', detail: state.status });
      }
    } catch {
      // El diario de recuperación nunca debe tumbar la tarea en curso.
    }
  };

  const mustId = async (id: string | undefined): Promise<string> => {
    if (!id) throw new Error('Falta el id de la tarea (lo ves con action=listar).');
    const found = await store.load(id);
    if (!found) throw new Error(`Tarea de navegador desconocida: ${id}`);
    return found.id;
  };

  return {
    name: 'tarea_navegador',
    label: 'Tarea de navegador reanudable',
    description: [
      'Resumable web-task journal: declare the steps BEFORE touching the browser, then mark each step started/done around the real `browser` calls.',
      'crear (goal + steps; fill-vault steps name a vault key, never a value), listar, ver, empezar_paso, completar_paso, pausar_humano (captcha/2FA), fallar.',
      'pausar_aprobacion asks the owner once (Telegram/panel card, vault key names shown) and only resumes on a fresh yes; otherwise the task stays paused.',
      'reanudar after a pause/restart: completed steps are never repeated and a non-idempotent step left in flight (submit/pay) is NEVER retried alone — it comes back needing the owner to confirm whether it ran; relay that answer with confirmar_en_vuelo (always asks the owner fresh).',
      'This tool only keeps the journal; acting on pages still goes through `browser` with its own approvals.',
    ].join('\n'),
    parameters: Params(),
    executionMode: 'sequential',
    execute: async (_id, args) => {
      try {
        switch (args.action) {
          case 'crear': {
            if (!args.goal || !args.steps?.length)
              return reply('crear necesita goal y steps declarados.', true);
            const state = await journal.create(args.goal, args.steps as BrowserStep[]);
            try {
              recovery?.record({
                id: `tarea-navegador-${state.id}`,
                kind: 'inicio',
                attempt: 1,
                detail: state.goal.slice(0, 200),
                payload: { kind: 'tarea-navegador', taskId: state.id },
              });
            } catch {
              // Como arriba: el diario no tumba la tarea.
            }
            return reply(
              `Tarea creada. Declara cada paso con empezar_paso antes de actuar:\n${renderBrowserTask(state)}`,
            );
          }
          case 'listar': {
            const tasks = store.list();
            if (!tasks.length) return reply('No hay tareas de navegador guardadas.');
            return reply(
              tasks
                .map(
                  (t) =>
                    `- ${t.id.slice(0, 8)} · ${t.status} · ${t.completedStepIds.length}/${t.steps.length} pasos · ${t.goal}`,
                )
                .join('\n'),
            );
          }
          case 'ver': {
            const found = await store.load(await mustId(args.id));
            return reply(found ? renderBrowserTask(found) : 'Tarea no encontrada.', !found);
          }
          case 'empezar_paso': {
            if (!args.stepId) return reply('empezar_paso necesita stepId.', true);
            const state = await journal.beginStep(await mustId(args.id), args.stepId);
            return reply(renderBrowserTask(state));
          }
          case 'completar_paso': {
            if (!args.stepId) return reply('completar_paso necesita stepId.', true);
            const state = await journal.completeStep(await mustId(args.id), args.stepId, args.note);
            noteRecovery(state);
            return reply(renderBrowserTask(state));
          }
          case 'pausar_humano': {
            const state = await journal.pauseForHuman(
              await mustId(args.id),
              args.note ?? 'revisión en el navegador',
            );
            return reply(renderBrowserTask(state));
          }
          case 'pausar_aprobacion': {
            const id = await mustId(args.id);
            const before = await store.load(id);
            if (!before) return reply('Tarea no encontrada.', true);
            const done = new Set(before.completedStepIds);
            const vaultRefs = before.steps
              .filter((s) => !done.has(s.id) && s.vaultRef)
              .map((s) => s.vaultRef as NonNullable<BrowserStep['vaultRef']>);
            const approval = broker.register({
              tool: 'tarea_navegador',
              reason: 'reanudar tarea de navegador',
              question:
                `¿Reanudo la tarea «${before.goal}»?` +
                (before.currentOrigin ? ` Origen: ${before.currentOrigin}.` : '') +
                (args.note ? ` ${args.note}` : ''),
              onceOnly: true,
              ...(vaultRefs.length ? { vaultRefs } : {}),
              resolve: () => {},
            });
            await journal.pauseForApproval(id, approval.id);
            const decision = await broker.wait(approval.id);
            if (decision !== 'once') {
              const paused = await store.load(id);
              return reply(
                `Sin aprobación fresca (${decision}): la tarea sigue pausada, no se ha tocado nada.\n${paused ? renderBrowserTask(paused) : ''}`,
              );
            }
            return reply(
              `Aprobado una vez. Plan de reanudación:\n${renderResumePlan(await journal.resume(id))}`,
            );
          }
          case 'reanudar': {
            return reply(renderResumePlan(await journal.resume(await mustId(args.id))));
          }
          case 'confirmar_en_vuelo': {
            if (args.ejecutado === undefined)
              return reply('confirmar_en_vuelo necesita ejecutado (true/false).', true);
            const plan = await journal.confirmInFlight(await mustId(args.id), args.ejecutado);
            noteRecovery(plan.state);
            return reply(renderResumePlan(plan));
          }
          case 'fallar': {
            const state = await journal.fail(await mustId(args.id), args.note ?? 'sin motivo');
            noteRecovery(state);
            return reply(renderBrowserTask(state));
          }
          default:
            return reply(`Acción desconocida: ${String(args.action)}`, true);
        }
      } catch (err) {
        return reply(err instanceof Error ? err.message : String(err), true);
      }
    },
  };
}
