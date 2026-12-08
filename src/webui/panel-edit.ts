import type { Routine } from '../db.js';
import { isGoalRoutine } from '../goals/runner.js';
import { type Goal, type GoalStore, splitGoalScope } from '../goals/store.js';
import { isOwnerPrivateScope } from '../owner-scope.js';
import { localDay, type TaskBoard } from '../tasks/board.js';
import { isReminder } from '../tools/reminder.js';
import { panelScopeVisible } from './next-up.js';

/**
 * Edición del panel (F1, PA_PANEL_EDIT=1): metas, tareas y rutinas desde el
 * móvil, sin modelo y sin un segundo sistema. Las reglas no se duplican:
 *
 * - Metas: la MISMA herramienta `objetivo` que usa /metas (tope de 3 activas,
 *   programación, proyección), fijada al ámbito de la meta. El panel no toca
 *   SQLite directamente, así que un toque en el panel y un botón en Telegram
 *   sobre la misma meta pasan por la misma puerta.
 * - Tareas: el mismo TaskBoard que el chat.
 * - Rutinas: la misma fila de `routines` (saveRoutine + sync del runner).
 *
 * Ámbito: solo lo del dueño (su chat privado o lo local), nunca grupos ni
 * chats de otras personas. Un id ajeno o inexistente da el mismo 404, para no
 * decir si existe. Cancelar exige un segundo toque (`confirmado: true`).
 */

export type PanelEditEstado = 400 | 404 | 409 | 503;

export interface PanelEditResultado {
  ok: boolean;
  mensaje: string;
  estado?: PanelEditEstado;
}

const NO_EXISTE_META = 'Esa meta ya no está o no es de este chat.';
const NO_EXISTE_TAREA = 'Esa tarea ya no está o no es de este chat.';
const NO_EXISTE_RUTINA = 'Esa rutina ya no está o no es de este chat.';

function ok(mensaje: string): PanelEditResultado {
  return { ok: true, mensaje };
}

function fallo(estado: PanelEditEstado, mensaje: string): PanelEditResultado {
  return { ok: false, mensaje, estado };
}

/** El dueño del panel: su id de Telegram, solo dígitos. Sin él no se edita nada. */
function duenoValido(ownerId: string | number | null | undefined): ownerId is string | number {
  return ownerId !== null && ownerId !== undefined && /^\d+$/.test(String(ownerId));
}

function idMetaValido(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(id);
}

export type MetaPanelAccion = 'pausar' | 'reanudar' | 'cancelar' | 'avance';

export interface MetaPanelDeps {
  store: Pick<GoalStore, 'read'>;
  ownerId?: string | number | null;
  /**
   * La herramienta `objetivo` sobre esa meta (su ámbito, no el del panel).
   * Devuelve su texto y si fue un error (la herramienta ya explica el motivo).
   */
  run(
    goal: Goal,
    action: MetaPanelAccion,
    paso?: number,
  ): Promise<{ text: string; error: boolean }>;
}

/**
 * Pausar / reanudar / cancelar / marcar un paso de una meta del dueño.
 * No activa: activar sigue pidiendo el sí explícito en Telegram (/metas).
 */
export async function editarMetaPanel(
  deps: MetaPanelDeps,
  id: unknown,
  accion: MetaPanelAccion,
  opts?: { paso?: unknown; confirmado?: boolean },
): Promise<PanelEditResultado> {
  if (!duenoValido(deps.ownerId)) {
    return fallo(503, 'El panel no tiene dueño configurado.');
  }
  if (!idMetaValido(id)) return fallo(400, 'Falta el id de la meta.');
  const goal = deps.store.read(id);
  if (!goal) return fallo(404, NO_EXISTE_META);
  if (!isOwnerPrivateScope(splitGoalScope(goal.scope).chatKey, deps.ownerId)) {
    return fallo(404, NO_EXISTE_META);
  }
  if (accion === 'cancelar' && opts?.confirmado !== true) {
    return fallo(
      409,
      `¿Cancelar «${goal.title}»? Se borra su programación y ya no habrá más ticks. Toca otra vez para confirmar.`,
    );
  }
  if (accion === 'reanudar' && goal.status === 'blocked') {
    // Como /metas: el toque en el panel no es la respuesta que la meta espera
    // (la herramienta lo contaría como respuesta humana y decidiría por él).
    return fallo(
      409,
      `«${goal.title}» está bloqueada esperando tu decisión${goal.blockedReason ? `: ${goal.blockedReason}` : ''}. Respóndeme en el chat y la reanudo.`,
    );
  }
  let paso: number | undefined;
  if (accion === 'avance') {
    if (goal.status === 'done' || goal.status === 'cancelled') {
      return fallo(
        409,
        `«${goal.title}» ya está ${goal.status === 'done' ? 'cumplida' : 'cancelada'}: no se registra avance en ella.`,
      );
    }
    const n = opts?.paso;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > goal.plan.length) {
      return fallo(400, `El paso debe ser un número entre 1 y ${goal.plan.length}.`);
    }
    paso = n;
  }
  const r = await deps.run(goal, accion, paso);
  // La herramienta ya explica el rechazo (tope de 3 activas, estado que no
  // admite la acción…): un 409, y la meta queda como estaba. Pausar una meta
  // bloqueada, por ejemplo, no la reanuda ni la mueve: solo falla.
  if (r.error) return fallo(409, r.text);
  return ok(r.text);
}

export type TareaPanelAccion = 'completar' | 'posponer' | 'agente';

export interface TareaPanelDeps {
  board: Pick<TaskBoard, 'all' | 'setStatus' | 'move' | 'today' | 'toAgent'>;
  ownerId?: string | number | null;
  /** Hoy (AAAA-MM-DD); por defecto, el día del tablero. Solo para tests. */
  hoy?: () => string;
}

/** Día siguiente a `day` (AAAA-MM-DD), sin sustos de horario de verano. */
function diaSiguiente(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12);
  at.setDate(at.getDate() + 1);
  return localDay(at);
}

/**
 * Completar una tarea del dueño (si se repite, se apunta la siguiente, como en
 * el chat), posponerla a mañana o pasársela al agente (queda en cola; la ejecuta el
 * ejecutor con el gate de siempre).
 */
export function editarTareaPanel(
  deps: TareaPanelDeps,
  id: unknown,
  accion: TareaPanelAccion,
): PanelEditResultado {
  if (!duenoValido(deps.ownerId)) {
    return fallo(503, 'El panel no tiene dueño configurado.');
  }
  const n =
    typeof id === 'number' ? id : typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : NaN;
  if (!Number.isInteger(n) || n < 1) return fallo(400, 'Falta el id de la tarea.');
  const tarea = deps.board.all().find((t) => t.id === n);
  if (!tarea || !panelScopeVisible(tarea.scope, deps.ownerId)) {
    return fallo(404, NO_EXISTE_TAREA);
  }
  if (accion === 'agente') {
    if (tarea.status === 'hecho') {
      return fallo(409, `«${tarea.title}» ya está hecha; no se la paso al agente.`);
    }
    if (tarea.agent?.phase === 'queued' || tarea.agent?.phase === 'working') {
      return fallo(409, `«${tarea.title}» ya la tiene el agente.`);
    }
    if (!deps.board.toAgent(n)) return fallo(404, NO_EXISTE_TAREA);
    return ok(`«${tarea.title}» pasada al agente.`);
  }
  if (accion === 'completar') {
    if (tarea.status === 'hecho') return fallo(409, `«${tarea.title}» ya está hecha.`);
    const hecha = deps.board.setStatus(n, 'hecho');
    if (!hecha) return fallo(404, NO_EXISTE_TAREA);
    return ok(
      `Hecha: «${tarea.title}».${hecha.next ? ` La siguiente quedó para el ${hecha.next.day}.` : ''}`,
    );
  }
  if (tarea.status === 'hecho') {
    return fallo(409, `«${tarea.title}» ya está hecha; no se puede posponer.`);
  }
  const manana = diaSiguiente(deps.hoy ? deps.hoy() : deps.board.today());
  const movida = deps.board.move(n, manana);
  if (!movida) return fallo(404, NO_EXISTE_TAREA);
  return ok(`«${tarea.title}» pospuesta a mañana (${manana}).`);
}

export type RutinaPanelAccion = 'pausar' | 'reanudar';

export interface RutinaPanelDeps {
  /** Todas las rutinas guardadas (se filtran aquí por nombre y ámbito). */
  list(): readonly Routine[];
  /** Guarda la rutina tal cual, con `enabled` cambiado. */
  save(r: Routine): void;
  /** El runner vuelve a leer la tabla: el cambio entra sin reiniciar. */
  sync(): void;
  ownerId?: string | number | null;
}

/**
 * Pausar / reanudar una rutina programada del dueño (las que enseña la
 * tarjeta Rutinas: de horario, ni de objetivos ni recordatorios). Se busca por
 * nombre entre las visibles; si dos rutinas visibles comparten nombre, no se
 * elige ninguna: se hace desde Telegram, donde se ve el ámbito.
 */
export function editarRutinaPanel(
  deps: RutinaPanelDeps,
  nombre: unknown,
  accion: RutinaPanelAccion,
): PanelEditResultado {
  if (!duenoValido(deps.ownerId)) {
    return fallo(503, 'El panel no tiene dueño configurado.');
  }
  if (typeof nombre !== 'string' || !nombre.trim() || nombre.length > 200) {
    return fallo(400, 'Falta el nombre de la rutina.');
  }
  const candidatas = deps
    .list()
    .filter(
      (r) =>
        r.name === nombre &&
        r.kind === 'schedule' &&
        Boolean(r.schedule) &&
        panelScopeVisible(r.scope, deps.ownerId) &&
        !isGoalRoutine(r) &&
        !isReminder(r),
    );
  if (candidatas.length === 0) return fallo(404, NO_EXISTE_RUTINA);
  if (candidatas.length > 1) {
    return fallo(
      409,
      `Hay varias rutinas llamadas «${nombre}». Páusala o reanúdala desde Telegram, donde se ve de cuál se trata.`,
    );
  }
  const rutina = candidatas[0] as Routine;
  if (accion === 'pausar' && !rutina.enabled) {
    return fallo(409, `«${rutina.name}» ya está en pausa.`);
  }
  if (accion === 'reanudar' && rutina.enabled) {
    return fallo(409, `«${rutina.name}» ya está activa.`);
  }
  deps.save({ ...rutina, enabled: accion === 'reanudar' });
  deps.sync();
  return ok(
    accion === 'pausar'
      ? `Rutina «${rutina.name}» en pausa.`
      : `Rutina «${rutina.name}» reanudada.`,
  );
}
