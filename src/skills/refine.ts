/**
 * Mejora de skills DURANTE el uso (bucle de aprendizaje estilo Hermes), no
 * solo en el evolve semanal.
 *
 * El flujo de lecciones (lessons.ts) ya guarda "si X falla, Y funciono" en la
 * categoria lecciones, pero esa leccion solo se aplica si el modelo la busca.
 * Una leccion vista una vez puede ser ruido; vista en dos o mas dias
 * distintos (las notas «vista de nuevo el <dia>» de la leccion, NO su
 * version: version sube con cualquier edicion manual del dueno) es un
 * patron, y el sitio donde rinde es la ficha del skill afectado: este modulo
 * la anota ahi, en cuanto se aprende.
 *
 * Reglas deliberadas:
 *
 * - Nunca reescribe pasos. Anade una nota con fecha y recuento via save(),
 *   que preserva pasos, description y el rastro de Notes. Un bucle que
 *   reescribe recetas solo es un bucle que nadie puede auditar.
 * - Idempotente por recuento: si el skill ya tiene una nota con ese par
 *   fallo->arreglo y un recuento >= al actual no se apila otra; si la
 *   leccion reincide mas dias, la nota se actualiza con el nuevo recuento.
 *   Si el dueno borra la nota, solo vuelve con una reincidencia nueva.
 * - Nunca lanza: aprender es un extra; la tarea del usuario manda.
 */
import { foldAccents } from '../text.js';
import { LESSON_CATEGORY } from './lessons.js';
import type { SkillStore } from './store.js';
import type { Skill } from './types.js';

/** Una leccion mejora un skill a partir de su segunda aparicion. */
export const REFINE_MIN_OCCURRENCES = 2;

const LESSON_NAME = /^Si ([a-z0-9:_-]+) falla, probar ([a-z0-9:_-]+)$/i;
const DAY_MS = 86_400_000;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentionsTerm(text: string, term: string): boolean {
  const folded = foldAccents(text);
  const re = new RegExp(`(?:^|[^a-z0-9_-])${escapeRegex(term)}(?:$|[^a-z0-9_-])`);
  return re.test(folded);
}

/** Dias distintos en que se vio la leccion (notas de reincidencia). */
export function lessonOccurrences(lesson: Pick<Skill, 'notes' | 'version'>): number {
  const days = new Set(
    lesson.notes
      .map((n) => /vista de nuevo el (\d{4}-\d{2}-\d{2})/.exec(n)?.[1])
      .filter((d): d is string => Boolean(d)),
  );
  // Lecciones viejas sin notas de reincidencia: version es lo unico que hay.
  return days.size > 0 ? days.size : lesson.version;
}

function skillMatchesLesson(skill: Skill, tool: string, failed: string): boolean {
  if (skill.disabled || skill.category === LESSON_CATEGORY) return false;
  const t = foldAccents(tool);
  const f = foldAccents(failed);
  if (skill.id === t || skill.id.includes(t) || foldAccents(skill.name).includes(t)) return true;
  if (skill.tool && (foldAccents(skill.tool) === t || foldAccents(skill.tool).includes(t))) {
    return true;
  }
  if (skill.needs?.some((need) => foldAccents(need) === t || foldAccents(need).includes(t))) {
    return true;
  }
  return skill.steps.some((step) => mentionsTerm(step, f) || mentionsTerm(step, t));
}

/**
 * Anota en todos los skills activos afectados las lecciones reincidentes recien
 * guardadas (casando id, nombre, `tool`, `needs` y `steps`).
 * Devuelve los ids de skills anotados. Nunca lanza.
 */
export function refineFromLessons(
  store: SkillStore,
  lessonIds: readonly string[],
  day: string,
): string[] {
  const refined: string[] = [];
  for (const id of lessonIds) {
    try {
      const lesson = store.read(id);
      if (!lesson || lesson.category !== LESSON_CATEGORY || lesson.disabled) continue;
      const occurrences = lessonOccurrences(lesson);
      if (occurrences < REFINE_MIN_OCCURRENCES) continue;
      const m = LESSON_NAME.exec(lesson.name);
      if (!m) continue;
      const [, failed, worked] = m;
      if (!failed || !worked) continue;
      const tool = failed.split(':')[0] ?? failed;
      const targets = store.list().filter((s) => skillMatchesLesson(s, tool, failed));
      for (const target of targets) {
        const existingNote = target.notes.find((n) => n.includes(failed) && n.includes(worked));
        const notedCount = existingNote
          ? Number(/vista (\d+) veces/.exec(existingNote)?.[1] ?? 0)
          : 0;
        if (existingNote && notedCount >= occurrences) continue;
        store.save({
          name: target.name,
          description: target.description,
          category: target.category,
          whenToUse: target.whenToUse,
          steps: target.steps,
          notes: [
            `Leccion aplicada en uso (${day}): si ${failed} falla, prueba ${worked} (vista ${occurrences} veces).`,
          ],
        });
        refined.push(target.id);
      }
    } catch {
      // Una anotacion que no se puede escribir no vale romper la tarea del usuario.
    }
  }
  return refined;
}

export type SkillLifecycleState = 'active' | 'stale' | 'archived';

export interface CurateSkillsOptions {
  now?: number;
  /** Days without activity before an active skill is classified as stale (default 45). */
  staleDays?: number;
  /** Days without activity before a stale skill is archived/disabled (default 90). */
  archiveDays?: number;
  /** Optional map/record of skillId -> last used timestamp (ms); falls back to skill.updatedAt. */
  lastUsed?: ReadonlyMap<string, number> | Record<string, number>;
  /** Report transitions without mutating the store. */
  dryRun?: boolean;
}

export interface CuratedSkillTransition {
  id: string;
  name: string;
  from: SkillLifecycleState;
  to: SkillLifecycleState;
  daysInactive: number;
  reason: string;
}

export interface CurateSkillsReport {
  checked: number;
  active: string[];
  stale: CuratedSkillTransition[];
  archived: CuratedSkillTransition[];
  pinnedSkipped: string[];
  officialSkipped: string[];
}

function lookupLastUsed(lastUsed: CurateSkillsOptions['lastUsed'], id: string): number | undefined {
  if (!lastUsed) return undefined;
  if (lastUsed instanceof Map) return lastUsed.get(id);
  return (lastUsed as Record<string, number>)[id];
}

/**
 * Curador del ciclo de vida de skills (`active -> stale -> archived`).
 * Respeta siempre `official` y `pinned`; archivar usa `setDisabled(id, true)`
 * para que la acción sea 100% reversible y el SKILL.md siga en disco.
 */
export function curateSkills(
  store: SkillStore,
  opts: CurateSkillsOptions = {},
): CurateSkillsReport {
  const now = opts.now ?? Date.now();
  const staleDays = Math.max(1, opts.staleDays ?? 45);
  const archiveDays = Math.max(staleDays + 1, opts.archiveDays ?? 90);
  const dryRun = opts.dryRun === true;
  const report: CurateSkillsReport = {
    checked: 0,
    active: [],
    stale: [],
    archived: [],
    pinnedSkipped: [],
    officialSkipped: [],
  };

  for (const skill of store.list()) {
    if (skill.disabled) continue;
    report.checked++;
    if (skill.trust === 'official') {
      report.officialSkipped.push(skill.id);
      continue;
    }
    if (skill.pinned) {
      report.pinnedSkipped.push(skill.id);
      continue;
    }
    const lastActivity = Math.max(lookupLastUsed(opts.lastUsed, skill.id) ?? 0, skill.updatedAt);
    const daysInactive = Math.max(0, Math.floor((now - lastActivity) / DAY_MS));
    if (daysInactive >= archiveDays) {
      if (!dryRun) store.setDisabled(skill.id, true);
      report.archived.push({
        id: skill.id,
        name: skill.name,
        from: 'stale',
        to: 'archived',
        daysInactive,
        reason: `sin actividad durante ${daysInactive} días (>= ${archiveDays})`,
      });
    } else if (daysInactive >= staleDays) {
      report.stale.push({
        id: skill.id,
        name: skill.name,
        from: 'active',
        to: 'stale',
        daysInactive,
        reason: `sin actividad durante ${daysInactive} días (>= ${staleDays})`,
      });
    } else {
      report.active.push(skill.id);
    }
  }
  return report;
}
