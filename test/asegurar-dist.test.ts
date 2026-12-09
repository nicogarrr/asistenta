import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
import { asegurarDist, necesitaCompilar, ultimoCambioTs } from '../scripts/asegurar-dist.mjs';

let raiz = '';
beforeEach(() => {
  raiz = mkdtempSync(join(tmpdir(), 'pa-dist-'));
  mkdirSync(join(raiz, 'src', 'sub'), { recursive: true });
  mkdirSync(join(raiz, 'dist'), { recursive: true });
});
afterEach(() => {
  rmSync(raiz, { recursive: true, force: true });
});

const tocar = (ruta: string, segundos: number): void => {
  writeFileSync(ruta, '');
  utimesSync(ruta, segundos, segundos);
};

describe('compilar dist/ antes de los tests', () => {
  it('necesitaCompilar: falta, viejo o al día', () => {
    expect(necesitaCompilar(null, 0)).toBe(true);
    expect(necesitaCompilar(100, 200)).toBe(true);
    expect(necesitaCompilar(200, 200)).toBe(false);
    expect(necesitaCompilar(300, 200)).toBe(false);
  });

  it('ultimoCambioTs mira subcarpetas, solo .ts, y 0 si no hay', () => {
    expect(ultimoCambioTs(join(raiz, 'no-existe'))).toBe(0);
    tocar(join(raiz, 'src', 'a.ts'), 100);
    tocar(join(raiz, 'src', 'sub', 'b.ts'), 500);
    tocar(join(raiz, 'src', 'c.js'), 900);
    expect(ultimoCambioTs(join(raiz, 'src'))).toBe(500_000);
  });

  it('sin dist/cli.js compila (tsc y copia de scripts) y lo dice', () => {
    tocar(join(raiz, 'src', 'a.ts'), 100);
    const launch = vi.fn((..._args: unknown[]) => ({ status: 0 }));
    const log = vi.fn();
    expect(asegurarDist(raiz, launch, log)).toBe('compilado');
    expect(launch).toHaveBeenCalledTimes(2);
    expect(String((launch.mock.calls[0]?.[1] as string[] | undefined)?.[0])).toMatch(
      /typescript.bin.tsc$/,
    );
    expect(String((launch.mock.calls[1]?.[1] as string[] | undefined)?.[0])).toMatch(
      /copy-page-scripts\.mjs$/,
    );
    expect(log).toHaveBeenCalledOnce();
  });

  it('dist/cli.js más nuevo que src/: no compila', () => {
    tocar(join(raiz, 'src', 'a.ts'), 100);
    tocar(join(raiz, 'dist', 'cli.js'), 200);
    const launch = vi.fn(() => ({ status: 0 }));
    expect(asegurarDist(raiz, launch, vi.fn())).toBe('actual');
    expect(launch).not.toHaveBeenCalled();
  });

  it('un .ts de src/ más nuevo que dist/cli.js: compila', () => {
    tocar(join(raiz, 'dist', 'cli.js'), 200);
    tocar(join(raiz, 'src', 'sub', 'b.ts'), 300);
    const launch = vi.fn(() => ({ status: 0 }));
    expect(asegurarDist(raiz, launch, vi.fn())).toBe('compilado');
  });

  it('tsc con errores de tipos pero dist/cli.js emitido: copia los scripts, avisa y no es fallo', () => {
    tocar(join(raiz, 'src', 'a.ts'), 100);
    const launch = vi.fn(() => ({ status: 0 }));
    launch.mockImplementationOnce(() => {
      tocar(join(raiz, 'dist', 'cli.js'), 50);
      return { status: 2 };
    });
    const log = vi.fn();
    expect(asegurarDist(raiz, launch, log)).toBe('con-errores-de-tipos');
    expect(launch).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining('errores de tipos'));
  });

  it.each([
    [{ status: 2 }],
    [{ status: null, signal: 'SIGKILL' }],
    [{ status: null, error: new Error('spawn') }],
  ])('si tsc falla sin emitir dist/cli.js avisa y devuelve fallo sin copiar (%j)', (res) => {
    tocar(join(raiz, 'src', 'a.ts'), 100);
    const launch = vi.fn(() => res);
    const log = vi.fn();
    expect(asegurarDist(raiz, launch, log)).toBe('fallo');
    expect(launch).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining('fallarán'));
  });

  it('si falla la copia de scripts devuelve fallo', () => {
    tocar(join(raiz, 'src', 'a.ts'), 100);
    const launch = vi.fn().mockReturnValueOnce({ status: 0 }).mockReturnValueOnce({ status: 1 });
    expect(asegurarDist(raiz, launch, vi.fn())).toBe('fallo');
  });

  it('tsc se llama con los argumentos exactos: -p tsconfig.build.json (el otro tiene noEmit)', () => {
    tocar(join(raiz, 'src', 'a.ts'), 100);
    const launch = vi.fn((..._args: unknown[]) => ({ status: 0 }));
    asegurarDist(raiz, launch, vi.fn());
    const args = launch.mock.calls[0]?.[1] as string[];
    expect(args.slice(1)).toEqual(['-p', 'tsconfig.build.json']);
    expect(launch.mock.calls[0]?.[2]).toMatchObject({ cwd: raiz });
  });

  it('scripts/run-tests.mjs, ejecutado de verdad, compila dist/ antes de lanzar la suite', () => {
    // Copia mínima del runner en una carpeta temporal: sin dist/ ni vitest ahí, así
    // que la suite no arranca, pero el aviso de compilación sale antes.
    mkdirSync(join(raiz, 'scripts'), { recursive: true });
    const origen = join(import.meta.dirname, '..', 'scripts');
    for (const f of ['run-tests.mjs', 'asegurar-dist.mjs']) {
      copyFileSync(join(origen, f), join(raiz, 'scripts', f));
    }
    tocar(join(raiz, 'src', 'a.ts'), 100);
    const r = spawnSync(process.execPath, [join(raiz, 'scripts', 'run-tests.mjs')], {
      cwd: raiz,
      encoding: 'utf8',
      timeout: 30_000,
    });
    const salida = `${r.stdout}${r.stderr}`;
    expect(salida).toContain('compilando antes de los tests');
    expect(salida.indexOf('compilando antes de los tests')).toBeLessThan(
      salida.indexOf('Suite: general'),
    );
  });
});
