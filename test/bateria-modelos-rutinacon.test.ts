/**
 * rutinaCon (batería N2): la comprobación de rutinas en agent.db es insensible a
 * mayúsculas. Bug real hallado midiendo N=5 con DeepSeek: el modelo guarda
 * «Regar las plantas» y el caso busca 'regar las plantas'; el includes sensible
 * a mayúsculas daba 5/5 rojos de recordatorios con modelo real.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error módulo .mjs sin tipos
import { rutinaCon } from '../scripts/e2e/bateria-modelos.mjs';

const qaCon = (rutinas: Array<{ name: string; schedule: string }>) => ({
  dbRoutines: () => rutinas,
});

describe('rutinaCon (batería de modelos)', () => {
  it('encuentra la rutina aunque el modelo la guarde con mayúscula', () => {
    const qa = qaCon([{ name: 'Regar las plantas', schedule: '0 8 * * *' }]);
    expect(rutinaCon(qa, 'regar las plantas')).toBe(true);
  });

  it('encuentra la rutina aunque la búsqueda lleve mayúsculas y el guardado no', () => {
    const qa = qaCon([{ name: 'apagar el horno', schedule: '0 21 * * *' }]);
    expect(rutinaCon(qa, 'Apagar el Horno')).toBe(true);
  });

  it('respeta las tildes del texto en ambas direcciones', () => {
    const qa = qaCon([{ name: 'Tomar la Medicación', schedule: '0 9 * * *' }]);
    expect(rutinaCon(qa, 'medicación')).toBe(true);
  });

  it('no inventa rutinas que no están', () => {
    const qa = qaCon([{ name: 'Regar las plantas', schedule: '0 8 * * *' }]);
    expect(rutinaCon(qa, 'sacar al perro')).toBe(false);
    expect(rutinaCon(qaCon([]), 'regar las plantas')).toBe(false);
  });
});
