/**
 * Reanudación tras caída: del diario de recuperación (journal.ts) sale qué
 * trabajo quedó abierto y qué hacer con él al arrancar.
 *
 * Tres destinos, y ninguno es «reintentar para siempre»:
 * - **Reanudar**: empezó, no terminó, es reciente y le quedan intentos.
 * - **Caducado**: empezó hace demasiado (por defecto 24 h). Reanudar un turno
 *   de ayer sin contexto es peor que no hacerlo: se apunta y se suelta.
 * - **Agotado**: ya falló al reanudarse el máximo de veces (por defecto 3
 *   intentos en total). Es el equivalente al presupuesto de reinicios del
 *   watchdog: un trabajo que mata al daemon no debe matarlo en bucle.
 *
 * `planResume()` es puro (diario + reloj → plan) para poder probarlo sin
 * disco ni procesos. `resumeOnBoot()` ejecuta el plan en serie con el
 * ejecutor que le pase el arranque y va apuntando cada desenlace en el
 * diario, así un segundo corte durante la reanudación también deja rastro.
 */

import type { WatchdogJournalEvent } from '../watchdog.js';
import type { JournalEntry, RecoveryJournal } from './journal.js';

export const RESUME_MAX_AGE_MS = 24 * 60 * 60_000;
export const RESUME_MAX_ATTEMPTS = 3;

export interface ResumeItem {
  id: string;
  /** Intento que toca ejecutar ahora (2 = primera reanudación). */
  attempt: number;
  startedAt: number;
  payload?: Record<string, unknown>;
}

export interface ResumePlan {
  resume: ResumeItem[];
  expired: ResumeItem[];
  exhausted: ResumeItem[];
}

export interface PlanResumeOptions {
  now?: number;
  maxAgeMs?: number;
  maxAttempts?: number;
}

interface WorkState {
  startedAt: number;
  attempt: number;
  payload?: Record<string, unknown>;
  closed: boolean;
  failedAttempts: number;
}

export function planResume(
  entries: readonly JournalEntry[],
  options: PlanResumeOptions = {},
): ResumePlan {
  const now = options.now ?? Date.now();
  const maxAgeMs = options.maxAgeMs ?? RESUME_MAX_AGE_MS;
  const maxAttempts = options.maxAttempts ?? RESUME_MAX_ATTEMPTS;

  const work = new Map<string, WorkState>();
  for (const entry of entries) {
    if (entry.kind === 'inicio' || entry.kind === 'reanudacion') {
      const prev = work.get(entry.id);
      work.set(entry.id, {
        startedAt: prev?.startedAt ?? entry.at,
        attempt: entry.attempt ?? (prev ? prev.attempt + 1 : 1),
        payload: entry.payload ?? prev?.payload,
        closed: false,
        failedAttempts: prev?.failedAttempts ?? 0,
      });
    } else if (entry.kind === 'fin') {
      const prev = work.get(entry.id);
      if (prev) prev.closed = true;
    } else if (entry.kind === 'fallo') {
      const prev = work.get(entry.id);
      if (prev) {
        prev.closed = false; // un fallo no cierra: decide el presupuesto
        prev.failedAttempts += 1;
        prev.attempt = entry.attempt ?? prev.attempt;
      }
    }
    // reinicio/informe-watchdog y nota no son trabajo reanudable.
  }

  const plan: ResumePlan = { resume: [], expired: [], exhausted: [] };
  for (const [id, state] of work) {
    if (state.closed) continue;
    const item: ResumeItem = {
      id,
      attempt: state.attempt + 1,
      startedAt: state.startedAt,
      ...(state.payload ? { payload: state.payload } : {}),
    };
    if (state.attempt >= maxAttempts || state.failedAttempts >= maxAttempts) {
      plan.exhausted.push(item);
    } else if (now - state.startedAt > maxAgeMs) {
      plan.expired.push(item);
    } else {
      plan.resume.push(item);
    }
  }
  // Lo más viejo primero: es lo que más tiempo lleva esperando.
  for (const list of [plan.resume, plan.expired, plan.exhausted]) {
    list.sort((a, b) => a.startedAt - b.startedAt);
  }
  return plan;
}

export interface ResumeSummary extends ResumePlan {
  resumedOk: string[];
  resumedFailed: string[];
}

/**
 * Ejecuta el plan al arrancar, en serie. Cada reanudación se apunta antes de
 * correr y su desenlace después; lo caducado/agotado se apunta como nota y
 * se cierra con un 'fin' para no volver a salir en cada arranque.
 */
export async function resumeOnBoot(deps: {
  journal: RecoveryJournal;
  run: (item: ResumeItem) => Promise<void>;
  now?: number;
  maxAgeMs?: number;
  maxAttempts?: number;
}): Promise<ResumeSummary> {
  const plan = planResume(deps.journal.entries(), {
    now: deps.now,
    maxAgeMs: deps.maxAgeMs,
    maxAttempts: deps.maxAttempts,
  });
  const summary: ResumeSummary = { ...plan, resumedOk: [], resumedFailed: [] };

  for (const item of plan.expired) {
    deps.journal.record({
      id: item.id,
      kind: 'nota',
      detail: 'trabajo caducado sin terminar; no se reanuda',
    });
    deps.journal.record({ id: item.id, kind: 'fin', detail: 'cerrado por caducidad' });
  }
  for (const item of plan.exhausted) {
    deps.journal.record({
      id: item.id,
      kind: 'nota',
      detail: `trabajo agotado tras ${item.attempt - 1} intentos; no se reanuda más`,
    });
    deps.journal.record({ id: item.id, kind: 'fin', detail: 'cerrado por agotamiento' });
  }
  for (const item of plan.resume) {
    deps.journal.record({
      id: item.id,
      kind: 'reanudacion',
      attempt: item.attempt,
      ...(item.payload ? { payload: item.payload } : {}),
    });
    try {
      await deps.run(item);
      deps.journal.record({ id: item.id, kind: 'fin', attempt: item.attempt });
      summary.resumedOk.push(item.id);
    } catch (err) {
      deps.journal.record({
        id: item.id,
        kind: 'fallo',
        attempt: item.attempt,
        detail: err instanceof Error ? err.message : String(err),
      });
      summary.resumedFailed.push(item.id);
    }
  }
  return summary;
}

/**
 * Adaptador para el watchdog: sus reinicios e informes quedan en el mismo
 * diario que el trabajo, así al arrancar se ve la historia completa
 * («murió a las 3:12, el watchdog lo reinició, este turno quedó abierto»).
 */
export function watchdogJournal(journal: RecoveryJournal): (event: WatchdogJournalEvent) => void {
  return (event) => {
    journal.record({
      id: `watchdog-${event.at}`,
      kind: event.kind === 'reinicio' ? 'reinicio-watchdog' : 'informe-watchdog',
      at: event.at,
      detail: `${event.kind}: ${event.reason} (sin latido ${Math.round(event.staleMs / 1000)} s, reinicios en ventana: ${event.restarts})`,
    });
  };
}
