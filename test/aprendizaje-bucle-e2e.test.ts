/**
 * Bucle de aprendizaje extremo a extremo: fallo→recuperación en chat/rutina/
 * objetivo/subagente → lección → refine visible en el índice → siguiente run
 * lo lee. Más el bug de NudgeTracker (umbral consumido en falso) y el lector
 * de salud de recall.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SubagentPool } from '../src/core/subagent.js';
import { createGoalTickExecute, type TickThread } from '../src/daemon/goal-tick.js';
import { learnFromRun } from '../src/daemon/learn-from-run.js';
import { createRoutineTask } from '../src/daemon/routine-task.js';
import type { Goal } from '../src/goals/store.js';
import { recallHealth } from '../src/memory/recall-telemetry.js';
import { NudgeTracker } from '../src/memory/usermodel.js';
import { findRecoveries, skillsIndex } from '../src/skills/lessons.js';
import { lessonOccurrences } from '../src/skills/refine.js';
import { SkillStore } from '../src/skills/store.js';

vi.mock('../src/log.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

let dir: string;
let skills: SkillStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bucle-'));
  skills = new SkillStore({ dir: join(dir, 'skills') });
  skills.save({
    name: 'renfe trayectos',
    description: 'Buscar trenes en Renfe.',
    category: 'viajes',
    whenToUse: 'Cuando el usuario pida un tren.',
    steps: ['Usa renfe para buscar el trayecto.'],
  });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const RECOVERY = [
  { tool: 'renfe', action: 'buscar', ok: false },
  { tool: 'renfe_cli', action: 'buscar', ok: true },
];

function fakeThread(result: unknown): TickThread {
  const t: TickThread = {
    key: 'chat#main',
    name: 'main',
    tail: Promise.resolve(),
    generation: 0,
    active: false,
    agent: {
      attachContext: () => {},
      run: (async () => result) as TickThread['agent']['run'],
    },
    gate: { clearSession: () => {}, markAutonomous: () => {} },
  };
  return t;
}

function tickDeps(thread: TickThread, day: string) {
  return {
    threadFor: async () => thread,
    sessions: { begin: () => 's1', addTurn: () => {}, end: () => {} },
    contextNoteFor: () => 'ctx',
    safeRemember: (fn: () => void) => fn(),
    learn: (_t: TickThread, result: { steps?: typeof RECOVERY; error?: string | null }) => {
      learnFromRun(skills, result, day);
    },
  };
}

describe('bucle completo: rutina y objetivo aprenden como el chat', () => {
  it('rutina día 1 crea lección; objetivo día 2 la refina y se ve en el índice', async () => {
    const ok = { text: 'hecho', error: null, toolCalls: 2, steps: RECOVERY };
    const routine = createRoutineTask(tickDeps(fakeThread(ok), '2026-12-10'));
    await routine('busca tren', {
      scope: 'chat#main',
      routine: { name: 'trenes' },
    } as never);
    const lesson = skills.list().find((s) => s.category === 'lecciones');
    expect(lesson?.name).toContain('renfe:buscar');
    expect(lesson && lessonOccurrences(lesson)).toBe(1);
    expect(skills.read('renfe-trayectos')?.notes).toHaveLength(0);

    const goalTick = createGoalTickExecute({
      ...tickDeps(fakeThread(ok), '2026-12-11'),
      actions: { record: () => {} },
    });
    await goalTick({ scope: 'chat#main', title: 'viaje' } as Goal, 'sigue');
    const refined = skills.read('renfe-trayectos');
    expect(refined?.notes.some((n) => n.includes('prueba renfe_cli:buscar'))).toBe(true);
    // Lo aprendido se lee donde decide el modelo: el índice de contexto.
    expect(skillsIndex(skills.list())).toContain('si renfe:buscar falla, prueba renfe_cli:buscar');
  });

  it('un run en error no enseña nada', () => {
    const out = learnFromRun(skills, { steps: RECOVERY, error: 'boom' }, '2026-12-10');
    expect(out).toEqual({ learned: [], refined: [] });
    expect(skills.list().some((s) => s.category === 'lecciones')).toBe(false);
  });

  it('familias reales: google→agenda y renfe→renfe_cli son recuperaciones', () => {
    expect(
      findRecoveries([
        { tool: 'google', action: 'calendario', ok: false },
        { tool: 'agenda', action: 'listar', ok: true },
      ]),
    ).toHaveLength(1);
    expect(findRecoveries(RECOVERY)).toHaveLength(1);
  });

  it('la traza del subagente llega saneada y alimenta recordLessons vía learnFromRun', async () => {
    const pool = new SubagentPool({
      run: async () => ({
        text: 'ok',
        toolCalls: 2,
        steps: [
          ...RECOVERY,
          { tool: 'evil tool with spaces', action: 'x', ok: true },
          { tool: 'browser', action: 'ir; rm -rf', ok: true },
        ],
      }),
    });
    const result = await pool.run({ task: 'busca' });
    expect(result.steps).toEqual([...RECOVERY, { tool: 'browser', action: '', ok: true }]);
    const { learned } = learnFromRun(skills, { steps: result.steps, error: null }, '2026-12-10');
    expect(learned).toHaveLength(1);
  });
});

describe('NudgeTracker: el umbral no se consume en falso', () => {
  const S = 'Eso suena duradero: "prefiero resumenes cortos". ¿Lo guardo?';
  it('due sin markSaved se reintenta; markSaved cierra; reject silencia', () => {
    const t = new NudgeTracker(dir);
    expect(t.observe(S, '2026-12-01')).toBe('ask');
    expect(t.observe(S, '2026-12-02')).toBe('ask');
    expect(t.observe(S, '2026-12-03')).toBe('due');
    // La escritura falló (o no era el dueño): mañana sigue due, no consumido.
    expect(t.observe(S, '2026-12-04')).toBe('due');
    t.markSaved(S, '2026-12-04');
    expect(t.observe(S, '2026-12-05')).toBe('saved');

    const other = 'Eso suena duradero: "odio el lunes". ¿Lo guardo?';
    t.reject(other);
    expect(t.observe(other, '2026-12-05')).toBe('rejected');
    expect(t.observe(other, '2026-12-06')).toBe('rejected');
  });

  it('los días caducan: 3 menciones en 3 años no autoguardan', () => {
    const t = new NudgeTracker(dir);
    expect(t.observe(S, '2023-01-01')).toBe('ask');
    expect(t.observe(S, '2024-01-01')).toBe('ask');
    expect(t.observe(S, '2026-12-01')).toBe('ask');
    expect(t.daysFor(S)).toBe(1);
  });
});

describe('recallHealth: lector del volcado semanal', () => {
  it('avisa con fallback alto y muestra suficiente; no con ruido', () => {
    const bad = recallHealth({
      from: '',
      to: '',
      total: 20,
      bySource: {
        memory: {
          n: 20,
          meanMs: 10,
          meanReturned: 1,
          shareWithAny: 0.9,
          fallbackShare: 0.8,
          meanCrossScope: 0,
          meanHiddenByCap: 0,
        },
      },
    });
    expect(bad.warn).toBe(true);
    expect(bad.line).toContain('80% fallback');
    const noisy = recallHealth({
      from: '',
      to: '',
      total: 2,
      bySource: {
        memory: {
          n: 2,
          meanMs: 10,
          meanReturned: 0,
          shareWithAny: 0,
          fallbackShare: 1,
          meanCrossScope: 0,
          meanHiddenByCap: 0,
        },
      },
    });
    expect(noisy.warn).toBe(false);
  });
});
