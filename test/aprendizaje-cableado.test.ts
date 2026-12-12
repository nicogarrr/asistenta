/**
 * Cableado del aprendizaje (W-A1): el aprendizaje automático existe y está
 * testeado, pero la revisión lo daba por muerto en producción. Verificación
 * con grep en main 127fd8b, ANTES de esta PR (todas fuera de test/):
 *
 * - recordLessons: def src/skills/lessons.ts:91; llamada src/cli.ts:10779
 * - refineFromLessons: def src/skills/refine.ts:34; llamada src/cli.ts:10783
 * - runConsolidation: def src/memory/consolidate.ts:423; isConsolidationDue
 *   def :59; llamada src/cli.ts:6811 (guardia :6809, tick :6969, encendida
 *   por defecto vía PA_MEMORY_CONSOLIDATE en src/env-flags.ts:29)
 * - NudgeTracker.record: clase src/memory/usermodel.ts:46; new src/cli.ts:2201;
 *   record src/cli.ts:10980
 * - learnFromTurn: def src/memory/learned-rules.ts:417; llamada src/cli.ts:10750
 * - InstinctStore: clase src/memory/instincts.ts:91; new src/cli.ts:2101;
 *   decay :2133; observe src/cli.ts:10964; PERO rules()/suggest() SOLO los
 *   leían los tests (test/memory-instincts-decay.test.ts) — el store se
 *   escribía y nunca se leía. Esta PR lo cierra: formatInstinctsNote +
 *   instincts.rules/suggest en el attachContext del turno (src/cli.ts).
 *
 * Este test exige el LLAMADOR en producción (src/cli.ts), no solo imports:
 * si alguien borra una de estas llamadas, el test falla aunque el módulo
 * siga existiendo y sus tests unitarios pasen. No toca la semántica de
 * aprendizaje: las lecciones siguen saliendo solo de la traza estructurada
 * (herramienta A falló -> herramienta B funcionó), nunca del texto.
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
const ENV_FLAGS = readFileSync(new URL('../src/env-flags.ts', import.meta.url), 'utf8');
const src = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

describe('aprendizaje cableado: cada pieza tiene llamador en producción', () => {
  it('el turno aprende de sus fallos y refina al momento', () => {
    // Al final de cada turno del daemon (runTurnInner), no en un test.
    // Post-turno compartido chat/rutinas/objetivos (daemon/learn-from-run.ts).
    expect(CLI).toContain('learnFromRun(skills, result, learnDay)');
    expect(CLI).toContain('learnFromTurn({');
    const turnAt = CLI.indexOf('const runTurnInner');
    expect(turnAt).toBeGreaterThan(0);
    expect(CLI.indexOf('learnFromRun(skills, result, learnDay)')).toBeGreaterThan(turnAt);
    expect(CLI.indexOf('learnFromTurn({')).toBeGreaterThan(turnAt);
    const shared = src('daemon/learn-from-run.ts');
    expect(shared).toContain('recordLessons(skills, result.steps');
    expect(shared).toContain('refineFromLessons(skills, learned, day)');
    // Rutinas y objetivos llaman al mismo aprendizaje, no solo el chat.
    expect(src('daemon/routine-task.ts')).toContain('learn(thread, result)');
    expect(src('daemon/goal-tick.ts')).toContain('learn(thread, result');
    expect(CLI).toContain('learn: (thread: Thread, result: AgentRunResult)');
  });

  it('los nudges alimentan el perfil y los instintos se observan', () => {
    expect(CLI).toContain('nudgeTracker.observe(nudge.suggestion, localDay())');
    expect(CLI).toContain('nudgeTracker.markSaved(nudge.suggestion, localDay())');
    expect(CLI).toContain('nudgeTracker.reject(nudge.suggestion)');
    expect(CLI).toContain('instincts.observe(pattern, category, instinctWriteScope)');
  });

  it('los instintos maduros llegan al agente en el contexto del turno', () => {
    // El hueco real: rules()/suggest() solo los leían los tests. La nota va
    // en el attachContext del turno, junto al resto del contexto.
    expect(CLI).toContain('instincts.rulesIn(instinctScopes)');
    expect(CLI).toContain('instincts.suggestIn(instinctScopes)');
    expect(CLI).toContain('formatInstinctsNote(');
    expect(CLI).toContain('instinctsNote');
    const attachAt = CLI.indexOf('thread.agent.attachContext(');
    expect(attachAt).toBeGreaterThan(0);
    expect(CLI.indexOf('formatInstinctsNote(')).toBeLessThan(attachAt);
  });

  it('la consolidación corre en el tick y viene encendida por defecto', () => {
    expect(CLI).toContain('runConsolidation({');
    expect(CLI).toContain("consolidationDue(weeklyState.lastSent('consolida'), new Date())");
    expect(CLI).toContain('void consolidateIfDue()');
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
    expect(CLI).toContain('recallHealth(dump.summary)');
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
    expect(CLI).toContain(
      'instincts.penalizeMatchingIn(instinctScopes, inbound.text, { amount: 2 })',
    );
  });
});
