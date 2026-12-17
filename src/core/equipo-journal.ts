/**
 * Diario de builds del equipo (EXPLORER -> PLANNER -> IMPLEMENTER).
 *
 * Un build grande tarda minutos (cada fase es un subagente con su timeout) y
 * corre dentro de un turno: un reinicio del daemon (autoactualización,
 * apagón) lo perdía entero y el usuario solo veía que «no llegó nada». Este
 * diario guarda cada fase completada; la próxima llamada a `equipo` con el
 * MISMO objetivo, pistas y chat retoma el build por la primera fase sin
 * hacer, en vez de repetirlo todo. Las fases son de solo lectura, así que
 * rehacer una fase es seguro: lo que nunca se repite es una fase ya
 * terminada.
 *
 * Un build terminado (bien o con error) sale del diario: retomaría un
 * resultado viejo. La entrada vive como mucho 24 h (mismo criterio que el
 * diario de subtareas en segundo plano: el contexto que la pidió queda viejo).
 *
 * Escritura atómica (tmp + rename), fichero ilegible = vacío, y NUNCA lanza:
 * el diario no puede tumbar ni el build ni el daemon.
 */
import { readFileSync } from 'node:fs';
import { writeFileReplacing } from '../fs-tmp.js';
import { log } from '../log.js';
import type { EquipoBuildState, EquipoJournalLike } from './equipo-build.js';

export type { EquipoBuildState } from './equipo-build.js';

/** Una fase por entrada basta para retomar: nunca hay dos a la vez con la misma clave. */
export const EQUIPO_JOURNAL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Builds distintos guardados a la vez; el diario no crece sin límite. */
export const EQUIPO_JOURNAL_KEEP = 5;

function isState(value: unknown): value is EquipoBuildState {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.clave === 'string' &&
    s.clave.length > 0 &&
    typeof s.startedAt === 'number' &&
    (s.exploracion === undefined || typeof s.exploracion === 'string') &&
    (s.plan === undefined ||
      (Array.isArray(s.plan) && s.plan.every((p) => typeof p === 'string'))) &&
    (s.propuestas === undefined || Array.isArray(s.propuestas)) &&
    (s.fallos === undefined || Array.isArray(s.fallos)) &&
    (s.metricas === undefined || Array.isArray(s.metricas))
  );
}

export class EquipoJournal implements EquipoJournalLike {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  #readAll(): EquipoBuildState[] {
    try {
      const raw = readFileSync(this.#path, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const frescos = parsed
        .filter(isState)
        .filter((s) => Date.now() - s.startedAt < EQUIPO_JOURNAL_MAX_AGE_MS);
      return frescos.slice(-EQUIPO_JOURNAL_KEEP);
    } catch {
      return [];
    }
  }

  #writeAll(states: EquipoBuildState[]): void {
    try {
      writeFileReplacing(this.#path, JSON.stringify(states.slice(-EQUIPO_JOURNAL_KEEP)), {
        mode: 0o600,
      });
    } catch (error) {
      // El diario es una ayuda, no un requisito: sin disco el build sigue.
      log.warn('equipo-journal: no se pudo escribir el diario', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** El build en marcha con esa clave, o undefined si no hay (o quedó viejo). */
  get(clave: string): EquipoBuildState | undefined {
    return this.#readAll().find((s) => s.clave === clave);
  }

  /** Guarda el progreso de un build (una entrada por clave; se pisa entera). */
  save(state: EquipoBuildState): void {
    const rest = this.#readAll().filter((s) => s.clave !== state.clave);
    this.#writeAll([...rest, state]);
  }

  /** Un build terminado sale del diario: retomaría un resultado ya entregado. */
  remove(clave: string): void {
    this.#writeAll(this.#readAll().filter((s) => s.clave !== clave));
  }
}
