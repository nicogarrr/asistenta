import { describe, expect, it, vi } from 'vitest';
// El runner es Node ESM puro y no forma parte del build de producción.
// @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
import { entornoTest, FASES, runPuerta, seleccionarFases } from '../scripts/puerta-local.mjs';

describe('puerta local tests/CI', () => {
  it('la puerta completa espeja CI en orden', () => {
    expect(FASES.map((f: { id: string }) => f.id)).toEqual([
      'typecheck',
      'lint',
      'build',
      'test',
      'evals',
    ]);
    expect(seleccionarFases([])).toHaveLength(5);
    expect(seleccionarFases(['--rapida']).map((f: { id: string }) => f.id)).toEqual([
      'typecheck',
      'lint',
      'evals',
    ]);
    expect(seleccionarFases(['--solo', 'test']).map((f: { id: string }) => f.id)).toEqual(['test']);
    expect(() => seleccionarFases(['--solo', 'nope'])).toThrow('Fase desconocida');
  });

  it('falla al primer rojo y no ejecuta fases posteriores', () => {
    const launch = vi.fn().mockReturnValueOnce({ status: 0 }).mockReturnValueOnce({ status: 1 });
    expect(runPuerta([], launch)).toBe(1);
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('verde solo si todas las fases pasan; excepción cuenta como rojo', () => {
    const ok = vi.fn(() => ({ status: 0 }));
    expect(runPuerta(['--rapida'], ok)).toBe(0);
    expect(ok).toHaveBeenCalledTimes(3);
    const explota = vi.fn(() => {
      throw new Error('spawn');
    });
    expect(runPuerta(['--solo', 'lint'], explota)).toBe(1);
  });

  it('fase desconocida sale 2 sin lanzar nada', () => {
    const launch = vi.fn(() => ({ status: 0 }));
    expect(runPuerta(['--solo', 'nope'], launch)).toBe(2);
    expect(launch).not.toHaveBeenCalled();
  });

  it('entorno de test como CI; navegador real solo con Chromium', () => {
    const sin = entornoTest({ PA_TEST_REAL_BROWSER: '1' }, false);
    expect(sin.CI).toBe('1');
    expect(sin.TZ).toBe('Europe/Madrid');
    expect(sin.PA_TEST_REAL_BROWSER).toBeUndefined();
    expect(entornoTest({}, true).PA_TEST_REAL_BROWSER).toBe('1');
  });
});
