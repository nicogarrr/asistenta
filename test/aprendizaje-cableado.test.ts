/**
 * Cableado del aprendizaje: el aprendizaje automático existe y está
 * testeado, pero la revisión lo daba por muerto en producción.
 *
 * Este test exige el LLAMADOR en producción (src/cli.ts y daemon/), no solo
 * imports: si alguien borra una de estas llamadas, el test falla aunque el
 * módulo siga existiendo y sus tests unitarios pasen. No toca la semántica
 * de aprendizaje: las lecciones siguen saliendo solo de la traza
 * estructurada (herramienta A falló -> herramienta B funcionó), nunca del
 * texto.
 *
 * Nota (2026-12-12): este guardián quedó roto en main porque cli.ts cambió
 * la guardia de consolidación a consolidationDue(...) y el scope de
 * instintos a instinctScope sin actualizar estas cadenas, y CI llevaba
 * caído desde el 6-dic (issue #2478: jobs que fallan en segundos sin
 * ejecutar pasos), así que nadie vio el rojo. Si cambias una llamada de
 * aprendizaje en cli.ts, actualiza aquí la cadena en la misma PR.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  formatInstinctsNote,
  INSTINCTS_NOTE_MAX,
  InstinctStore,
  MATURE_THRESHOLD,
  RULE_THRESHOLD,
} from '../src/memory/instincts.js';

const CLI = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');
const subsistemasFondoSrc = readFileSync(
  new URL('../src/daemon/subsistemas-fondo.ts', import.meta.url),
  'utf8',
);
// Fase 3 del troceo: el turno (runTurnInner) vive en daemon/run-turn.ts.
const TURN = readFileSync(new URL('../src/daemon/run-turn.ts', import.meta.url), 'utf8');
const ENV_FLAGS = readFileSync(new URL('../src/env-flags.ts', import.meta.url), 'utf8');
const src = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

describe('aprendizaje cableado: cada pieza tiene llamador en producción', () => {
  it('el turno aprende de sus fallos y refina al momento', () => {
    // Al final de cada turno del daemon (runTurnInner), no en un test.
    // Post-turno compartido chat/rutinas/objetivos (daemon/learn-from-run.ts).
    expect(TURN).toContain('learnFromRun(skills, result, learnDay)');
    expect(TURN).toContain('learnFromTurn({');
    const turnAt = TURN.indexOf('const runTurnInner');
    expect(turnAt).toBeGreaterThan(0);
    expect(TURN.indexOf('learnFromRun(skills, result, learnDay)')).toBeGreaterThan(turnAt);
    expect(TURN.indexOf('learnFromTurn({')).toBeGreaterThan(turnAt);
    const shared = src('daemon/learn-from-run.ts');
    expect(shared).toContain('recordLessons(skills, result.steps');
    expect(shared).toContain('refineFromLessons(skills, learned, day)');
    // Rutinas y objetivos llaman al mismo aprendizaje, no solo el chat.
    expect(src('daemon/routine-task.ts')).toContain('learn(thread, result)');
    expect(src('daemon/goal-tick.ts')).toContain('learn(thread, result');
    expect(CLI).toContain('learn: (thread: Thread, result: AgentRunResult)');
  });

  it('los nudges alimentan el perfil y los instintos se observan', () => {
    expect(TURN).toContain('nudgeTracker.observe(nudge.suggestion, localDay())');
    expect(TURN).toContain('nudgeTracker.markSaved(nudge.suggestion, localDay())');
    expect(TURN).toContain('nudgeTracker.reject(nudge.suggestion)');
    expect(TURN).toContain('instincts.observe(pattern, category, instinctWriteScope)');
  });

  it('los instintos maduros llegan al agente en el contexto del turno', () => {
    // El hueco real: rules()/suggest() solo los leían los tests. La nota va
    // en el attachContext del turno, junto al resto del contexto.
    expect(TURN).toContain('instincts.rulesIn(instinctScopes)');
    expect(TURN).toContain('instincts.suggestIn(instinctScopes)');
    expect(TURN).toContain('formatInstinctsNote(');
    expect(TURN).toContain('instinctsNote');
    const attachAt = TURN.indexOf('thread.agent.attachContext(');
    expect(attachAt).toBeGreaterThan(0);
    expect(TURN.indexOf('formatInstinctsNote(')).toBeLessThan(attachAt);
  });

  it('la consolidación corre en el tick y viene encendida por defecto', () => {
    expect(subsistemasFondoSrc).toContain('runConsolidation({');
    expect(subsistemasFondoSrc).toContain(
      "consolidationDue(weeklyState.lastSent('consolida'), new Date())",
    );
    expect(subsistemasFondoSrc).toContain('void consolidateIfDue()');
    expect(ENV_FLAGS).toContain("PA_MEMORY_CONSOLIDATE', byDefault: true");
  });
});

describe('aprendizaje cableado: subagentes y recall tambien cierran el bucle', () => {
  it('la traza del hijo sube al padre y entra en su traza', () => {
    expect(src('core/subagent-wiring.ts')).toContain('steps: r.steps');
    expect(src('core/subagent.ts')).toContain('sanitizeSteps(result.steps)');
    expect(src('tools/delegate.ts')).toContain('details.steps = result.steps');
    expect(src('core/agent.ts')).toContain('details?.steps');
  });

  it('el volcado semanal de recall tiene lector con aviso', () => {
    expect(subsistemasFondoSrc).toContain('recallHealth(dump.summary)');
    expect(ENV_FLAGS).toContain("PA_LEARN_CORRECTIONS', byDefault: true");
  });
});

describe('formatInstinctsNote: lo que el agente ve de sus hábitos', () => {
  it('sin patrones maduros no añade nada al contexto', () => {
    expect(formatInstinctsNote([], [])).toBe('');
  });

  it('las reglas se dan por hechas y las sugerencias se tienen en cuenta', () => {
    const rule = {
      id: 'r1',
      pattern: 'respuestas cortas',
      category: 'pref' as const,
      scope: 'chat#x',
      confidence: RULE_THRESHOLD,
      lastSeen: 1,
    };
    const note = formatInstinctsNote([rule], [rule]);
    expect(note).toContain('confirmados');
    expect(note).toContain('[pref] respuestas cortas');
    expect(note).not.toContain('habituales');
    // Una regla no sale en los dos bloques.
    expect(note.split('respuestas cortas').length - 1).toBe(1);
  });

  it('una sugerencia que aún no es regla sale como hábito, no como orden', () => {
    const note = formatInstinctsNote(
      [],
      [
        {
          id: 's1',
          pattern: 'mirar el correo antes de salir',
          category: 'seq' as const,
          scope: 'chat#x',
          confidence: MATURE_THRESHOLD,
          lastSeen: 1,
        },
      ],
    );
    expect(note).toContain('habituales');
    expect(note).not.toContain('confirmados');
    expect(note).toContain('manda el mensaje');
  });

  it('acota a INSTINCTS_NOTE_MAX por bloque y recorta patrones largos', () => {
    const many = Array.from({ length: INSTINCTS_NOTE_MAX + 2 }, (_, i) => ({
      id: `r${i}`,
      pattern: `patrón ${i} `.repeat(30),
      category: 'pref' as const,
      scope: 'chat#x',
      confidence: RULE_THRESHOLD,
      lastSeen: 1,
    }));
    const note = formatInstinctsNote(many, []);
    expect(note.split('\n').filter((l) => l.startsWith('- [')).length).toBe(INSTINCTS_NOTE_MAX);
    expect(note).toContain('…');
  });
});

describe('InstinctStore: observar bastante convierte el patrón en contexto', () => {
  it('a las 5 observaciones sugiere, a las 10 es regla del turno', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new InstinctStore({ db });
      const scope = 'chat#test';
      for (let i = 0; i < MATURE_THRESHOLD; i++) store.observe('respuestas cortas', 'pref', scope);
      expect(store.rules(scope)).toEqual([]);
      expect(formatInstinctsNote(store.rules(scope), store.suggest(scope))).toContain('habituales');
      for (let i = 0; i < RULE_THRESHOLD - MATURE_THRESHOLD; i++)
        store.observe('respuestas cortas', 'pref', scope);
      expect(store.rules(scope)).toHaveLength(1);
      const note = formatInstinctsNote(store.rules(scope), store.suggest(scope));
      expect(note).toContain('confirmados');
      expect(note).toContain('[pref] respuestas cortas (10 veces)');
      // Otro chat no hereda los hábitos de este.
      expect(store.rules('chat#otro')).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('memoria única del dueño: superficies e instintos gobernables', () => {
  it('el contexto lee la unión de superficies y mide el recall automático', () => {
    const contextNote = readFileSync(
      new URL('../src/daemon/context-note.ts', import.meta.url),
      'utf8',
    );
    expect(contextNote).toContain('ownerReadScopes(thread.key, memory.scopes(), opts.ownerId)');
    expect(contextNote).toContain('opts.onMemoryContext({');
    expect(CLI).toContain("source: 'context'");
    expect(CLI).toContain('ownerId: vigilanteOwnerId');
  });

  it('reglas e instintos se gobiernan desde la unión de superficies', () => {
    expect(CLI).toContain('ownerReadScopes(thread.key, memory.scopes(), vigilanteOwnerId)');
    expect(CLI).toContain('ownerInstinctScopes(thread.key, instincts.scopes(), vigilanteOwnerId)');
    expect(CLI).toContain("names: ['instintos']");
    expect(CLI).toContain('instinctsCommand(');
    // La penalización al corregir vive en el turno (daemon/run-turn.ts, fase 3).
    expect(TURN).toContain(
      'instincts.penalizeMatchingIn(instinctScopes, inbound.text, { amount: 2 })',
    );
  });
});
