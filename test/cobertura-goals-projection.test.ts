import { describe, expect, it, vi } from 'vitest';
import { projectGoal } from '../src/goals/projection.js';
import type { Goal } from '../src/goals/store.js';

const goal = (over: Partial<Goal>): Goal =>
  ({
    id: 'g1',
    workstreamId: 'ws1',
    status: 'active',
    blockedReason: null,
    plan: [
      { text: 'paso hecho', done: true },
      { text: 'siguiente paso', done: false },
    ],
    ...over,
  }) as unknown as Goal;

const ws = () => ({ update: vi.fn() });

describe('projectGoal', () => {
  it('sin workstream o en proposed/cancelled no proyecta nada', () => {
    for (const g of [
      goal({ workstreamId: null }),
      goal({ status: 'proposed' }),
      goal({ status: 'cancelled' }),
    ]) {
      const w = ws();
      projectGoal(g, w);
      expect(w.update).not.toHaveBeenCalled();
    }
  });
  it('activa proyecta el siguiente paso pendiente; plan agotado dice completado', () => {
    const w = ws();
    projectGoal(goal({}), w);
    expect(w.update).toHaveBeenCalledWith('ws1', {
      status: 'active',
      nextSteps: 'siguiente paso',
    });
    const w2 = ws();
    projectGoal(goal({ plan: [{ text: 'todo hecho', done: true }] }), w2);
    expect(w2.update).toHaveBeenCalledWith('ws1', {
      status: 'active',
      nextSteps: 'plan completado',
    });
  });
  it('bloqueada y pausada se ven pausadas, con el motivo o la reanudación', () => {
    const w = ws();
    projectGoal(goal({ status: 'blocked', blockedReason: 'falta su sí' }), w);
    expect(w.update).toHaveBeenCalledWith('ws1', {
      status: 'paused',
      nextSteps: 'Esperando respuesta del usuario: falta su sí',
    });
    const w2 = ws();
    projectGoal(goal({ status: 'paused' }), w2);
    expect(w2.update).toHaveBeenCalledWith('ws1', {
      status: 'paused',
      nextSteps: 'Pausado; no ejecutar. Al reanudar: siguiente paso',
    });
    const w3 = ws();
    projectGoal(goal({ status: 'blocked', blockedReason: null }), w3);
    expect(w3.update).toHaveBeenCalledWith('ws1', {
      status: 'paused',
      nextSteps: 'Esperando respuesta del usuario: decisión pendiente',
    });
  });
  it('hecha se proyecta done, y un fallo del workstream no tumba el tick', () => {
    const w = ws();
    projectGoal(goal({ status: 'done' }), w);
    // Solo el estado es contrato: el texto del siguiente paso en un objetivo
    // completado es detalle interno que puede mejorarse (p. ej. dejar de
    // anunciar trabajo pendiente) sin romper esta regresión.
    expect(w.update).toHaveBeenCalledWith('ws1', expect.objectContaining({ status: 'done' }));
    const roto = {
      update: vi.fn(() => {
        throw new Error('workstream caído');
      }),
    };
    expect(() => projectGoal(goal({}), roto)).not.toThrow();
  });
});
