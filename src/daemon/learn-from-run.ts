/**
 * Post-turno de aprendizaje compartido: chat, rutinas y objetivos aprenden
 * igual. Antes solo el turno de chat llamaba a recordLessons/refineFromLessons
 * (src/cli.ts runTurnInner); el trabajo autónomo repetido —justo donde
 * «X falla → Y funciona» más vale— no aprendía nada.
 *
 * Solo traza estructurada (tool/acción/ok), nunca texto de herramientas.
 * Un run que acabó en error no enseña: que una tool devolviera ok a mitad de
 * una tarea fallida no prueba que esa vía resolviera nada.
 * Nunca lanza: aprender es un extra; la tarea manda.
 */
import { paths } from '../paths.js';
import { aprendizajeTurnoPermitido } from '../personal/contexto.js';
import { type RunStep, recordLessons } from '../skills/lessons.js';
import { refineFromLessons } from '../skills/refine.js';
import type { SkillStore } from '../skills/store.js';

export interface LearnFromRunResult {
  learned: string[];
  refined: string[];
}

export function learnFromRun(
  skills: SkillStore,
  result: { steps?: readonly RunStep[]; error?: string | null },
  day: string,
  stateDir: string = paths.state,
): LearnFromRunResult {
  if (result.error) return { learned: [], refined: [] };
  // Puerta única (personal/contexto.ts): la pausa de /privacidad y la
  // revocación de «aprendizaje» apagan también las lecciones, igual que
  // reglas, instintos y nudges en el turno de chat.
  if (!aprendizajeTurnoPermitido(stateDir)) return { learned: [], refined: [] };
  try {
    const learned = recordLessons(skills, result.steps ?? [], day);
    const refined = learned.length ? refineFromLessons(skills, learned, day) : [];
    return { learned, refined };
  } catch {
    return { learned: [], refined: [] };
  }
}
