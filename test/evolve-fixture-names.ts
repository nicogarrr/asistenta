import type { Measurement } from '../src/evolve/score.js';

/**
 * Completa las mediciones de prueba para que sean identificables, como las reales: tantos
 * nombres de tests que pasan como `passed` (y nombres de fallos hasta `failed`). Conserva
 * los nombres dados y rellena con `f::N`, que son los mismos en base y candidato, así que
 * un candidato con más tests pasando contiene a los de la base.
 */
export function named(m: Measurement): Measurement {
  const fill = (given: string[] | undefined, want: number, prefix: string) => {
    const out = [...(given ?? [])];
    for (let i = 0; out.length < want; i++) out.push(`${prefix}${i}`);
    return out;
  };
  return {
    ...m,
    passingTests: fill(m.passingTests, m.passed, 'f::p'),
    failingTests: fill(m.failingTests, m.failed, 'f::x'),
  };
}
