import { isCommandRoutine } from '../command-routine.js';
import { horarioEnLista } from '../cron/cadencia.js';
import { isGoalRoutine } from '../goals/runner.js';
import type { RoutineRun } from '../routine-history.js';
import { dentroDeEs, fechaCortaEs, isReminder, reminderText } from '../tools/reminder.js';

/** Lo mínimo que el panel necesita de cada rutina programada (RoutineRunner.status()). */
export interface NextUpScheduled {
  scope: string;
  name: string;
  next: string | null;
}

export interface NextUpRoutine {
  name: string;
  prompt: string | null;
}

export interface PanelNextUp {
  proximoRecordatorio: string | null;
  proximaRutina: string | null;
}

/**
 * Ámbitos que el panel (solo del dueño) puede enseñar: su chat privado de Telegram
 * (cualquier hilo; con la forma antigua `telegram:dm:<id>` o la clave real
 * `telegram:<cuenta>:<id>`) y lo local. Nunca grupos ni el privado de otra persona.
 */
export function panelScopeVisible(scope: string, ownerId?: string | number | null): boolean {
  if (scope === 'local' || scope === '') return true;
  if (ownerId === undefined || ownerId === null || String(ownerId) === '') return false;
  const base = `telegram:dm:${String(ownerId)}`;
  if (scope === base || scope.startsWith(`${base}#`)) return true;
  // El chatKey real: `telegram:<cuenta>:<chat>[:<hilo>][#<nombre>]`. Es suyo solo si el chat ES
  // el del dueño (un grupo tiene id negativo; un prefijo como 420 frente a 42 no casa; la forma
  // antigua `telegram:group:<id>` nunca es un privado).
  const real = /^telegram:(?!group:)[^:#]+:(\d+)(?::\d+)?(?:#.*)?$/.exec(scope);
  return real?.[1] === String(ownerId);
}

function cuando(next: Date, now: Date): string {
  return `${fechaCortaEs(next)} (${dentroDeEs(next.getTime() - now.getTime(), now.getTime())})`;
}

/**
 * Próximo recordatorio y próxima rutina del dueño para la tarjeta Estado del panel.
 * Las rutinas de objetivos no cuentan; las de comando (PA_CRON_COMANDOS) llevan «· comando».
 */
export function panelNextUp(
  scheduled: readonly NextUpScheduled[],
  routine: (scope: string, name: string) => NextUpRoutine | null | undefined,
  ownerId?: string | number,
  now: Date = new Date(),
): PanelNextUp {
  let recordatorio: { at: Date; texto: string } | null = null;
  let rutina: { at: Date; texto: string } | null = null;
  for (const item of scheduled) {
    if (!item.next || !panelScopeVisible(item.scope, ownerId)) continue;
    const at = new Date(item.next);
    if (Number.isNaN(at.getTime()) || at.getTime() < now.getTime()) continue;
    const r = routine(item.scope, item.name);
    if (!r || isGoalRoutine(r)) continue;
    if (isReminder(r)) {
      if (!recordatorio || at < recordatorio.at) {
        recordatorio = { at, texto: `${reminderText(r)} — ${cuando(at, now)}` };
      }
    } else if (!rutina || at < rutina.at) {
      const marca = isCommandRoutine(r) ? ' · comando' : '';
      rutina = { at, texto: `${r.name}${marca} — ${cuando(at, now)}` };
    }
  }
  return {
    proximoRecordatorio: recordatorio?.texto ?? null,
    proximaRutina: rutina?.texto ?? null,
  };
}

/** Lo que el panel lee de cada rutina guardada (store.listRoutines()). */
export interface PanelRoutineSource {
  scope: string;
  name: string;
  kind: string;
  schedule: string | null;
  enabled: boolean;
  prompt: string | null;
  /** Última ejecución tal como la guarda el store (ISO), o null si nunca se ha ejecutado. */
  lastRunAt?: string | null;
}

/** Una fila de la tarjeta Rutinas (solo lectura). */
export interface PanelRoutine {
  nombre: string;
  horario: string;
  activa: boolean;
  /** «30 oct, 18:00 (en 2 h)», «Sin próxima ejecución» o «Pausada». */
  proxima: string;
  /** Texto de commandRoutineTag sin el icono, o null si habla con el modelo. */
  comando: string | null;
  /** «vie 30/10 18:00», o null si nunca se ha ejecutado (o la fecha guardada no se entiende). */
  ultima: string | null;
  /** Últimas ejecuciones (la más reciente primero): cuándo, si fue bien y qué salió. */
  ejecuciones?: PanelRoutineRun[];
}

/** Una ejecución en la tarjeta Rutinas. */
export interface PanelRoutineRun {
  cuando: string;
  ok: boolean;
  /** «enviada», «guardada en fichero», «sin conexión con el modelo, se reintenta»… */
  entrega: string;
  salida: string;
}

/** Ejecuciones por rutina que enseña el panel. */
export const PANEL_RUNS = 5;

const ENTREGA_PANEL: Record<string, string> = {
  chat: 'enviada',
  pendiente: 'pendiente de reenvío',
  reenviada: 'enviada con retraso',
  fichero: 'guardada en fichero',
  'sin-cambios': 'sin cambios, no enviada',
  ninguno: 'no enviada',
  reintento: 'sin conexión, se reintenta',
  parada: 'parada por ti',
};

const MAX_RUTINAS = 50;

function ultimaEjecucion(guardada: string | null | undefined): string | null {
  if (!guardada) return null;
  const d = /^\d+$/.test(guardada) ? new Date(Number(guardada)) : new Date(guardada);
  return Number.isNaN(d.getTime()) ? null : fechaCortaEs(d);
}

/**
 * Rutinas programadas del dueño para la tarjeta Rutinas: mismo ámbito que Estado
 * (privado del dueño y local), sin recordatorios (ya salen en Estado) ni rutinas
 * de objetivos. Ordenadas por la próxima ejecución; las pausadas al final.
 */
export function panelRoutines(
  routines: readonly PanelRoutineSource[],
  scheduled: readonly NextUpScheduled[],
  tag: (r: PanelRoutineSource) => string,
  ownerId?: string | number,
  now: Date = new Date(),
  historial?: (scope: string, name: string) => readonly RoutineRun[],
): PanelRoutine[] {
  const vivas = new Map(scheduled.map((s) => [`${s.scope}\u0000${s.name}`, s.next]));
  const filas: { orden: number; fila: PanelRoutine }[] = [];
  for (const r of routines) {
    if (r.kind !== 'schedule' || !r.schedule || !panelScopeVisible(r.scope, ownerId)) continue;
    if (isGoalRoutine(r) || isReminder(r)) continue;
    const next = vivas.get(`${r.scope}\u0000${r.name}`);
    const at = next ? new Date(next) : null;
    const valida = !!at && !Number.isNaN(at.getTime()) && at.getTime() >= now.getTime();
    const marca = isCommandRoutine(r)
      ? tag(r)
          .replace(/^\s*⚙️\s*/u, '')
          .trim()
      : '';
    filas.push({
      orden: !r.enabled
        ? Number.MAX_SAFE_INTEGER
        : valida && at
          ? at.getTime()
          : Number.MAX_SAFE_INTEGER - 1,
      fila: {
        nombre: r.name,
        horario: horarioEnLista(r),
        activa: r.enabled,
        proxima: !r.enabled ? 'Pausada' : valida && at ? cuando(at, now) : 'Sin próxima ejecución',
        comando: isCommandRoutine(r) ? marca || 'comando' : null,
        ultima: ultimaEjecucion(r.lastRunAt),
        ...(historial
          ? {
              ejecuciones: historial(r.scope, r.name)
                .slice(0, PANEL_RUNS)
                .map((e) => ({
                  cuando: fechaCortaEs(new Date(e.at)),
                  ok: e.ok,
                  entrega: ENTREGA_PANEL[e.entrega] ?? e.entrega,
                  salida: e.salida,
                })),
            }
          : {}),
      },
    });
  }
  filas.sort((a, b) => a.orden - b.orden || a.fila.nombre.localeCompare(b.fila.nombre, 'es'));
  return filas.slice(0, MAX_RUTINAS).map((f) => f.fila);
}
