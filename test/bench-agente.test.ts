import { expect, it } from 'vitest';
import { evaluarTurno } from '../qa/bench-agente.js';

for (const [area, resultado] of Object.entries(evaluarTurno())) {
  it(`benchmark de turno · ${area}`, () => {
    expect(resultado.total).toBeGreaterThan(0);
    expect(resultado.fallos).toEqual([]);
  });
}
