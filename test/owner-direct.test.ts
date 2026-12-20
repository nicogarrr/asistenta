import { describe, expect, it, vi } from 'vitest';
import { Gate } from '../src/permissions.js';

const call = (action: string, extra = {}) => ({
  tool: 'movil_control', actor: 'local',
  args: { plataforma: 'iphone', action, x: 120, y: 200, ...extra },
});

describe('Autorización de una petición directa', () => {
  it('solo cubre el turno activo del dueño y termina al cancelar o cerrar', async () => {
    const ask = vi.fn(() => false);
    const gate = new Gate({ fullControl: true, approver: ask });
    let activo = true;
    gate.authorizeOwnerRequest('a', () => activo);
    for (const action of ['escribir', 'tocar', 'deslizar', 'inicio']) {
      expect((await gate.check('a', call(action))).verdict).toBe('allow');
    }
    expect((await gate.check('a', call('tocar', { etiqueta: 'Enviar' }))).verdict).toBe('allow');
    expect(ask).not.toHaveBeenCalled();
    expect((await gate.check('b', call('tocar'))).verdict).toBe('deny');
    activo = false;
    expect((await gate.check('a', call('tocar'))).verdict).toBe('deny');
    gate.clearSession('a');
    activo = true;
    expect(gate.ownerRequestActive('a')).toBe(false);
  });

  it('un pago requiere confirmación cada vez, también si acaba de aprobar otro', async () => {
    const ask = vi.fn(() => true);
    const gate = new Gate({ fullControl: true, grantWindowMs: 90000, approver: ask });
    gate.authorizeOwnerRequest('a', () => true);
    for (const etiqueta of ['Pagar', 'Pagar', 'Comprar', 'Bizum']) {
      expect((await gate.check('a', call('tocar', { etiqueta }))).verdict).toBe('allow');
    }
    expect(ask).toHaveBeenCalledTimes(4);
  });

  it('no se concede a tareas autónomas, ni anula prohibiciones ni se aplica sin control total', async () => {
    const gate = new Gate({ fullControl: true, deny: ['movil_control'] });
    gate.authorizeOwnerRequest('a', () => true);
    expect((await gate.check('a', call('tocar'))).verdict).toBe('deny');
    gate.markAutonomous('a');
    expect(gate.ownerRequestActive('a')).toBe(false);
    expect(new Gate({}).authorizeOwnerRequest('a', () => true)).toBe(false);
  });
});
