import { outageRecovery } from '../core/friendly-error.js';
import { log } from '../log.js';
import { conDiarioRecuperacion, type RecoveryJournal } from '../recuperacion/journal.js';
import type { RoutineRunContext } from '../routines.js';
import { sliceSafe } from '../text.js';
import { type ThreadTickDeps, type TickThread, threadLabel } from './goal-tick.js';
import { RoutineOutageError, RoutinePartialError } from './routine-fire.js';
import { RoutineStoppedError, type RoutineStops } from './rutina-parar.js';

export interface RoutineTaskStopOpts<T extends TickThread> {
  /** Diario de recuperación (PA_RECUPERACION): apunta inicio/fin/fallo de la rutina. */
  journal?: RecoveryJournal | null;
  /** Registro de ejecuciones en curso para «/cron parar <rutina>». */
  stops: RoutineStops;
  /** Corta el turno en marcha de ese hilo (agent.abort + sus delegados). */
  abortThread: (thread: T) => void;
}

/**
 * Ejecuta la tarea de una rutina programada en el hilo que la creó
 * (sacado de serveCommand sin cambios).
 *
 * Antes, el tick solo publicaba la FICHA de la rutina ("⏰ Rutina X: <metadatos>"),
 * así que "/cron …" o "cada mañana a las 8 resumen del día" no hacían nada: el
 * usuario veía el horario en vez del trabajo. Ahora corre por el agente del hilo
 * (mismo contexto, mismo gate y mismo presupuesto) y devuelve su respuesta, que
 * es lo que se envía. Encadenado a thread.tail como un tick de objetivo: nunca
 * se solapa con una conversación viva.
 */
export function createRoutineTask<T extends TickThread>(
  deps: ThreadTickDeps<T>,
  stopOpts?: RoutineTaskStopOpts<T>,
): (prompt: string, ctx: RoutineRunContext) => Promise<string> {
  const { threadFor, sessions, contextNoteFor, safeRemember, learn } = deps;
  return async (prompt, ctx) => {
    const [chatPart, threadRaw] = ctx.scope.split('#');
    if (!chatPart) return '';
    const threadName = threadRaw || 'main';
    const thread = await threadFor(chatPart, threadName, threadLabel(threadName));
    const generation = thread.generation;
    // Desde que se encola: «/cron parar» la corta aunque aún espere turno en el hilo.
    const stop = stopOpts?.stops.begin(ctx.scope, ctx.routine.name);
    const task = async (): Promise<string> => {
      if (thread.generation !== generation) return '';
      if (stop?.stopped) throw new RoutineStoppedError(ctx.routine.name);
      stop?.started(() => stopOpts?.abortThread(thread));
      thread.active = true;
      let sessionId = '';
      let text = '';
      safeRemember(() => {
        sessionId = sessions.begin(
          thread.key,
          sliceSafe(`[rutina] ${ctx.routine.name}`, 80),
          'goal-tick',
        );
      });
      thread.gate.markAutonomous(thread.key);
      try {
        thread.agent.attachContext(contextNoteFor(thread, prompt));
        const result = await thread.agent.run(prompt);
        if (learn) safeRemember(() => learn(thread, result));
        text = result.text ?? '';
        // Parada a medias: lo escrito hasta ahí no se manda como si fuera el informe.
        if (stop?.stopped) throw new RoutineStoppedError(ctx.routine.name);
        if (result.error)
          log.warn('routine run error', { routine: ctx.routine.name, error: result.error });
        safeRemember(() => sessions.addTurn(sessionId, 'assistant', sliceSafe(text, 500)));
        // Sin red o con el modelo caído: el disparo la reintenta más tarde (routine-fire).
        const recovery = outageRecovery(result);
        if (recovery === 'verify') throw new RoutinePartialError();
        if (recovery === 'retry' && result.error) {
          throw new RoutineOutageError(result.error);
        }
      } finally {
        thread.active = false;
        thread.gate.clearSession(thread.key);
        safeRemember(() => sessions.end(sessionId, sliceSafe(text, 200)));
      }
      return text;
    };
    const next = thread.tail
      .then(() =>
        conDiarioRecuperacion(
          stopOpts?.journal,
          {
            id: `rutina-${ctx.routine.name}-${Date.now()}`,
            detail: `rutina ${ctx.routine.name}`,
            payload: { kind: 'rutina', nombre: ctx.routine.name, scope: ctx.scope },
          },
          task,
        ),
      )
      .finally(() => stop?.end());
    thread.tail = next.catch(() => {});
    return next;
  };
}
