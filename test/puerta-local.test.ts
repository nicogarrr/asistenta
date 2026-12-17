import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
// El runner es Node ESM puro y no forma parte del build de producción.
// @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
import * as puerta from '../scripts/puerta-local.mjs';

const { comandoFase, entornoTest, FASES, runPuerta, seleccionarFases } = puerta;

describe('puerta local tests/CI', () => {
  afterEach(() => vi.restoreAllMocks());

  const scriptPuente = 'deploy/stardive/windows/test_puente.py';
  const lanzamientoPython = (comando: string) => comando === 'python3' || comando === 'python';
  it('la puerta completa ejecuta los contratos locales en orden', () => {
    expect(FASES.map((f: { id: string }) => f.id)).toEqual([
      'stardive',
      'typecheck',
      'lint',
      'build',
      'test',
      'evals',
    ]);
    expect(seleccionarFases([])).toHaveLength(6);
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

  it('usa la suite exacta de CI sin escribir pyc y el Python documentado en Windows', () => {
    const [stardive] = seleccionarFases(['--solo', 'stardive']);
    const linux = comandoFase(stardive, 'linux');
    expect(linux).toEqual(['python3', ['-B', scriptPuente]]);
    const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
    expect(ci).toContain(['- run:', linux[0], ...linux[1]].join(' '));
    expect(comandoFase(stardive, 'win32')).toEqual(['python', ['-B', scriptPuente]]);
    const launch = vi.fn(() => ({ status: 0 }));
    expect(runPuerta(['--solo', 'stardive'], launch)).toBe(0);
    expect(launch).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledWith(
      expect.stringMatching(/^python3?$/),
      ['-B', scriptPuente],
      expect.objectContaining({ cwd: expect.stringMatching(/[/\\]$/) }),
    );
  });

  it.each([
    [
      'Python no está instalado',
      { status: null, error: Object.assign(new Error(), { code: 'ENOENT' }) },
    ],
    ['un contrato de Stardive falla', { status: 1 }],
    ['Python fue abortado', { status: null, signal: 'SIGTERM' }],
  ])('no declara verde la puerta completa cuando %s', (_motivo, fallo) => {
    const salida = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errores = vi.spyOn(console, 'error').mockImplementation(() => {});
    const launch = vi.fn((comando: string) => (lanzamientoPython(comando) ? fallo : { status: 0 }));
    expect(runPuerta([], launch)).toBe(1);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(errores).toHaveBeenCalledWith(expect.stringContaining('ROJA en stardive'));
    expect(salida.mock.calls.flat().join(' ')).not.toContain('VERDE');
  });

  it('el modo rápido es local y parcial aunque sus tres fases pasen', () => {
    const salida = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(
      runPuerta(
        ['--rapida'],
        vi.fn(() => ({ status: 0 })),
      ),
    ).toBe(0);
    const informe = salida.mock.calls.flat().join(' ');
    expect(informe).toContain('PARCIAL');
    expect(informe).toMatch(/no certifica GitHub Actions, Windows ni un instalador/);
    expect(informe).not.toContain('VERDE');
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
