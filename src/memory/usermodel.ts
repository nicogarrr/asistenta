/**
 * Modelo de usuario que se enriquece solo, visible y borrable por el dueno.
 *
 * Los nudges (nudges.ts) detectan hechos duraderos en cada mensaje y hoy solo
 * PREGUNTAN: un diseno correcto para la primera vista, pero la misma
 * preferencia preguntada 10 veces es un mal modelo de usuario. Este tracker
 * cuenta en que dias distintos se ha visto cada sugerencia; al tercer dia el
 * hecho se guarda solo en el perfil, marcado [auto], y el usuario lo oye una
 * vez ("borralo cuando quieras"). La pregunta sigue saliendo antes del umbral.
 *
 * - Visible: entra por snapshot.appendEntry, asi que action=profile lo muestra
 *   como cualquier otra entrada.
 * - Borrable: snapshot.removeEntries (memory action=forget_profile) lo quita.
 * - Poco ruido: tras el autoguardado la sugerencia no vuelve a contarse; el
 *   archivo de estado se queda por si el usuario borra el perfil (si se
 *   recontara, el bucle lo regrabaria contra su voluntad).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setAsideCorrupt, uniqueTmpPath } from '../fs-tmp.js';
import { log } from '../log.js';

/** Dias distintos que debe repetirse un hecho para autoguardarse. */
export const AUTOSAVE_DAYS = 3;
/** Techo de sugerencias seguidas; las mas viejas se caen. */
export const TRACKER_MAX = 200;
/** Ventana de conteo: menciones mas viejas que esto no suman para autoguardar. */
export const TRACKER_WINDOW_DAYS = 90;

interface Tracked {
  days: string[];
  suggestion: string;
  /** Dia en que se autoguardo; null mientras no llegue al umbral. */
  savedDay: string | null;
  /** El dueno dijo que no lo guardara: no repreguntar ni autoguardar. */
  rejected?: boolean;
}

export type NudgeOutcome = 'ask' | 'due' | 'saved' | 'rejected';

/** Clave estable: misma frase detectada dias distintos debe contar junta. */
export function trackerKey(suggestion: string): string {
  return suggestion
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

export class NudgeTracker {
  readonly #path: string;
  #map: Map<string, Tracked> | null = null;
  /** El fichero existe pero no se pudo leer: apartarlo antes de la siguiente escritura. */
  #corrupt = false;

  constructor(dir: string) {
    this.#path = join(dir, 'nudge-tracker.json');
  }

  #load(): Map<string, Tracked> {
    if (this.#map) return this.#map;
    this.#map = new Map();
    try {
      if (existsSync(this.#path)) {
        const parsed: unknown = JSON.parse(readFileSync(this.#path, 'utf8').replace(/^\uFEFF/, ''));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('no es un objeto JSON');
        }
        const raw = parsed as Record<string, Tracked>;
        for (const [key, value] of Object.entries(raw)) {
          if (value && Array.isArray(value.days) && typeof value.suggestion === 'string') {
            this.#map.set(key, {
              days: value.days.filter((d) => typeof d === 'string'),
              suggestion: value.suggestion,
              savedDay: typeof value.savedDay === 'string' ? value.savedDay : null,
              ...(value.rejected === true ? { rejected: true } : {}),
            });
          }
        }
      }
    } catch (err) {
      // Estado corrupto: empezar vacio para seguir funcionando, pero sin pisar el
      // fichero: guarda que sugerencias ya se autoguardaron (si se perdiera, una
      // entrada que el usuario borro del perfil podria volver a grabarse sola).
      // La siguiente escritura lo aparta a `.corrupt-<fecha>`.
      log.warn('nudge tracker ilegible, se reinicia', { err: String(err) });
      this.#map = new Map();
      this.#corrupt = true;
    }
    return this.#map;
  }

  #save(): void {
    const map = this.#load();
    // Eviccion FIFO por encima del techo.
    while (map.size > TRACKER_MAX) {
      const oldest = map.keys().next();
      if (oldest.done) break;
      map.delete(oldest.value);
    }
    mkdirSync(join(this.#path, '..'), { recursive: true });
    if (this.#corrupt) {
      const backup = setAsideCorrupt(this.#path);
      log.warn('nudge tracker corrupto apartado antes de escribir', { backup });
      this.#corrupt = false;
    }
    const tmp = uniqueTmpPath(this.#path);
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(map)), 'utf8');
    renameSync(tmp, this.#path);
  }

  /**
   * Registra una deteccion en `day` (YYYY-MM-DD) SIN consumir el umbral:
   * 'due' significa «toca autoguardar», pero el autoguardado solo queda
   * marcado cuando el llamante confirma con markSaved() tras escribir de
   * verdad. Antes record() marcaba savedDay antes de comprobar dueno,
   * clausula, credencial y exito de escritura: si algo fallaba, el
   * autoguardado quedaba consumido para siempre y nunca se reintentaba.
   * Los dias fuera de la ventana de TRACKER_WINDOW_DAYS caducan.
   */
  observe(suggestion: string, day: string): NudgeOutcome {
    const map = this.#load();
    const key = trackerKey(suggestion);
    const cur = map.get(key) ?? { days: [], suggestion, savedDay: null };
    if (cur.rejected) return 'rejected';
    if (cur.savedDay !== null) return 'saved';
    const cutoff = Date.parse(`${day}T00:00:00Z`) - TRACKER_WINDOW_DAYS * 86_400_000;
    cur.days = cur.days.filter((d) => Date.parse(`${d}T00:00:00Z`) >= cutoff);
    if (!cur.days.includes(day)) cur.days.push(day);
    map.set(key, cur);
    this.#save();
    return cur.days.length >= AUTOSAVE_DAYS ? 'due' : 'ask';
  }

  /** Confirma el autoguardado SOLO tras escribir el perfil con exito. */
  markSaved(suggestion: string, day: string): void {
    const map = this.#load();
    const key = trackerKey(suggestion);
    const cur = map.get(key) ?? { days: [day], suggestion, savedDay: null };
    cur.savedDay = day;
    map.set(key, cur);
    this.#save();
  }

  /** El dueno dijo «no lo guardes»: ni repreguntar ni autoguardar esta sugerencia. */
  reject(suggestion: string): void {
    const map = this.#load();
    const key = trackerKey(suggestion);
    const cur = map.get(key) ?? { days: [], suggestion, savedDay: null };
    cur.rejected = true;
    map.set(key, cur);
    this.#save();
  }

  /**
   * Compat: registra y devuelve true una sola vez al llegar al umbral,
   * marcando el autoguardado en el acto. El llamante de produccion usa
   * observe()+markSaved() para no consumir el umbral en falso.
   */
  record(suggestion: string, day: string): boolean {
    if (this.observe(suggestion, day) !== 'due') return false;
    this.markSaved(suggestion, day);
    return true;
  }

  /** Visible for tests: dias contados para una sugerencia. */
  daysFor(suggestion: string): number {
    return this.#load().get(trackerKey(suggestion))?.days.length ?? 0;
  }
}
