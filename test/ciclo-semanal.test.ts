import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  correrCiclo,
  correrPaso,
  entornoDelPaso,
  informeMarkdown,
  leerArgumentos,
  ordenDelPaso,
  PASOS,
  planDePasos,
  tendencia,
  veredicto,
  // @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
} from '../scripts/ciclo-semanal.mjs';

let out = '';
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), 'pa-ciclo-'));
});
afterEach(() => {
  rmSync(out, { recursive: true, force: true });
});

const base = { out: 'x', navegador: false, estricto: false, solo: null, repeats: 3 };
const lanzaOk = () => vi.fn(() => ({ status: 0 }));

describe('ciclo semanal: pasos', () => {
  it('los tres pasos y su orden', () => {
    expect(PASOS).toEqual(['propiedades', 'e2e', 'bench-tareas', 'inyeccion']);
  });

  it('la batería adversarial de inyección es un paso propio y exacto, que corre sin navegador', () => {
    expect(ordenDelPaso('inyeccion', { out: '/o', repeats: 5, raiz: '/r' })).toEqual([
      '/r/node_modules/vitest/vitest.mjs',
      'run',
      'test/inyeccion-adversarial.test.ts',
    ]);
    expect(planDePasos({ solo: undefined, navegador: false })).toContainEqual({
      nombre: 'inyeccion',
      omitir: null,
    });
  });

  it('órdenes exactas: propiedades, e2e (repeticiones, salida, etiqueta) y bench', () => {
    const o = { out: '/o', repeats: 5, raiz: '/r' };
    expect(ordenDelPaso('propiedades', o)).toEqual([
      '/r/node_modules/vitest/vitest.mjs',
      'run',
      'test/prop-aprobaciones.test.ts',
      'test/prop-egress-taint.test.ts',
      'test/prop-recordatorios.test.ts',
    ]);
    expect(ordenDelPaso('e2e', o)).toEqual([
      '/r/scripts/e2e/run.mjs',
      '--battery',
      '/r/scripts/e2e/bateria-qa.mjs',
      '--repeats=5',
      '--out=/o/e2e',
      '--label=ciclo-semanal',
      '--target=linux-qa',
    ]);
    expect(ordenDelPaso('bench-tareas', o)).toEqual([
      '/r/node_modules/vitest/vitest.mjs',
      'run',
      'test/bench-tareas.test.ts',
    ]);
    expect(() => ordenDelPaso('otro', o)).toThrow(/desconocido/);
  });

  it('solo el bench de navegador pide navegador real, estricto y su informe', () => {
    expect(entornoDelPaso('bench-tareas', '/o')).toEqual({
      PA_TEST_REAL_BROWSER: '1',
      PA_BENCH_STRICT: '1',
      PA_BENCH_OUT: '/o/bench-tareas.json',
    });
    expect(entornoDelPaso('e2e', '/o')).toEqual({});
    expect(entornoDelPaso('propiedades', '/o')).toEqual({});
  });

  it('plan: el bench se omite sin --navegador, salvo que se pida con --solo', () => {
    expect(planDePasos({ solo: null, navegador: false })).toEqual([
      { nombre: 'propiedades', omitir: null },
      { nombre: 'e2e', omitir: null },
      { nombre: 'bench-tareas', omitir: 'necesita navegador real: pasa --navegador' },
      { nombre: 'inyeccion', omitir: null },
    ]);
    expect(
      planDePasos({ solo: null, navegador: true }).map((p: { omitir: unknown }) => p.omitir),
    ).toEqual([null, null, null, null]);
    expect(planDePasos({ solo: ['bench-tareas'], navegador: false })).toEqual([
      { nombre: 'bench-tareas', omitir: null },
    ]);
    expect(
      planDePasos({ solo: ['e2e', 'propiedades'], navegador: false }).map(
        (p: { nombre: string }) => p.nombre,
      ),
    ).toEqual(['propiedades', 'e2e']);
  });

  it('correrPaso: ok, código distinto de 0, señal y error de arranque son distintos', () => {
    const o = { out, repeats: 1, raiz: '/r' };
    const t = vi.fn().mockReturnValueOnce(1000).mockReturnValueOnce(3500);
    expect(correrPaso('e2e', o, () => ({ status: 0 }), t)).toEqual({
      nombre: 'e2e',
      estado: 'ok',
      ms: 2500,
      detalle: '',
    });
    expect(correrPaso('e2e', o, () => ({ status: 1 }))).toMatchObject({
      estado: 'fallo',
      detalle: 'salió con código 1',
    });
    expect(correrPaso('e2e', o, () => ({ status: null, signal: 'SIGKILL' }))).toMatchObject({
      estado: 'fallo',
      detalle: 'cortado por SIGKILL',
    });
    expect(
      correrPaso('e2e', o, () => ({ error: new Error('ENOENT'), status: null })),
    ).toMatchObject({ estado: 'fallo', detalle: 'no arrancó: ENOENT' });
    // un reloj que va hacia atrás no da tiempos negativos
    const atras = vi.fn().mockReturnValueOnce(10).mockReturnValueOnce(5);
    expect(correrPaso('e2e', o, () => ({ status: 0 }), atras).ms).toBe(0);
  });

  it('correrPaso pasa cwd, entorno y stdio al lanzador', () => {
    const l = vi.fn(() => ({ status: 0 }));
    correrPaso('bench-tareas', { out: '/o', repeats: 1, raiz: '/r' }, l);
    const [exe, orden, opciones] = l.mock.calls[0] as unknown as [
      string,
      string[],
      { cwd: string; env: Record<string, string>; stdio: string },
    ];
    expect(exe).toBe(process.execPath);
    expect(orden[2]).toBe('test/bench-tareas.test.ts');
    expect(opciones.cwd).toBe('/r');
    expect(opciones.stdio).toBe('inherit');
    expect(opciones.env.PA_TEST_REAL_BROWSER).toBe('1');
  });
});

describe('ciclo semanal: veredicto y tendencia', () => {
  const paso = (nombre: string, estado: string) => ({ nombre, estado, ms: 1, detalle: '' });

  it('un omitido no es un aprobado: con estricto es fallo', () => {
    const pasos = [paso('propiedades', 'ok'), paso('e2e', 'ok'), paso('bench-tareas', 'omitido')];
    expect(veredicto(pasos)).toEqual({ ok: true, fallos: [], omitidos: ['bench-tareas'] });
    expect(veredicto(pasos, { estricto: true })).toEqual({
      ok: false,
      fallos: [],
      omitidos: ['bench-tareas'],
    });
  });

  it('un fallo no cumple, estricto o no', () => {
    const pasos = [paso('propiedades', 'fallo'), paso('e2e', 'ok')];
    expect(veredicto(pasos)).toEqual({ ok: false, fallos: ['propiedades'], omitidos: [] });
    expect(veredicto([])).toEqual({ ok: true, fallos: [], omitidos: [] });
  });

  it('tendencia: regresión ok→fallo, arreglo fallo→ok, omitido no cuenta; sin anterior no hay', () => {
    const ant = {
      pasos: [paso('propiedades', 'ok'), paso('e2e', 'fallo'), paso('bench-tareas', 'ok')],
    };
    const act = {
      pasos: [paso('propiedades', 'fallo'), paso('e2e', 'ok'), paso('bench-tareas', 'omitido')],
    };
    expect(tendencia(ant, act)).toEqual({
      regresiones: ['propiedades'],
      arreglos: ['e2e'],
      hayAnterior: true,
    });
    // fallo→omitido no es un arreglo: lo que no corrió no se arregló.
    expect(
      tendencia(
        { pasos: [paso('bench-tareas', 'fallo')] },
        { pasos: [paso('bench-tareas', 'omitido')] },
      ),
    ).toEqual({ regresiones: [], arreglos: [], hayAnterior: true });
    // Un paso anterior omitido o ausente que ahora falla NO es regresión; que ahora pasa NO es arreglo.
    const antes = { pasos: [paso('propiedades', 'omitido')] };
    expect(
      tendencia(antes, { pasos: [paso('propiedades', 'fallo'), paso('e2e', 'fallo')] }),
    ).toEqual({
      regresiones: [],
      arreglos: [],
      hayAnterior: true,
    });
    expect(tendencia(antes, { pasos: [paso('propiedades', 'ok'), paso('e2e', 'ok')] })).toEqual({
      regresiones: [],
      arreglos: [],
      hayAnterior: true,
    });
    expect(tendencia(null, act)).toEqual({ regresiones: [], arreglos: [], hayAnterior: false });
  });

  it('el informe dice modelo falso, omitidos como «no son un aprobado», fallos y tendencia', () => {
    const ciclo = {
      cuando: '2026-12-07T10:00:00.000Z',
      commit: 'abc1234',
      parcial: false,
      pasos: [paso('propiedades', 'fallo'), paso('bench-tareas', 'omitido')],
    };
    const md = informeMarkdown(ciclo, veredicto(ciclo.pasos), {
      hayAnterior: true,
      regresiones: ['propiedades'],
      arreglos: ['e2e'],
    });
    expect(md).toContain('Modelo falso en todo');
    expect(md).toContain('NO CUMPLE');
    expect(md).toContain('abc1234');
    expect(md).toContain('Omitidos (no son un aprobado): bench-tareas.');
    expect(md).toContain('Fallan: propiedades.');
    expect(md).toContain('Regresiones desde el ciclo anterior: propiedades.');
    expect(md).toContain('Arreglados desde el ciclo anterior: e2e.');
    const parcial = informeMarkdown({ ...ciclo, parcial: true, commit: undefined }, veredicto([]), {
      hayAnterior: false,
      regresiones: [],
      arreglos: [],
    });
    expect(parcial).toContain('PARCIAL: no sustituye al ciclo completo');
    expect(parcial).toContain('desconocido');
    expect(parcial).toContain('Pasada parcial: sin tendencia ni historia.');
    expect(parcial).not.toContain('Primer ciclo registrado');
    expect(parcial).toContain('CUMPLE');
    expect(parcial).not.toContain('NO CUMPLE');
  });
});

describe('ciclo semanal: argumentos', () => {
  it('valores por defecto', () => {
    expect(leerArgumentos([])).toMatchObject({
      out: 'calidad',
      repeats: 3,
      navegador: false,
      estricto: false,
      solo: null,
    });
  });
  it('lee todas las opciones', () => {
    expect(
      leerArgumentos([
        '--out=/tmp/q',
        '--repeats=5',
        '--navegador',
        '--estricto',
        '--solo=e2e,propiedades',
        '--raiz=/tmp/r',
      ]),
    ).toEqual({
      raiz: '/tmp/r',
      out: '/tmp/q',
      repeats: 5,
      navegador: true,
      estricto: true,
      solo: ['e2e', 'propiedades'],
    });
  });
  it('rechaza lo inválido', () => {
    for (const mal of [
      ['--repeats=0'],
      ['--repeats=21'],
      ['--repeats=2.5'],
      ['--repeats=x'],
      ['--solo=nada'],
      ['--solo='],
      ['--cosa'],
      ['suelto'],
    ])
      expect(() => leerArgumentos(mal), mal.join(' ')).toThrow();
    expect(leerArgumentos(['--repeats=20']).repeats).toBe(20);
    expect(leerArgumentos(['--repeats=1']).repeats).toBe(1);
  });
});

describe('ciclo semanal: ciclo completo con historia', () => {
  const t0 = Date.parse('2026-12-07T10:00:00.000Z');

  it('completo: escribe latest, informe y una línea de historia; el segundo ciclo ve la regresión', () => {
    const args = { ...base, out };
    const a = correrCiclo(args, { lanzar: lanzaOk(), ahora: () => t0, commit: 'c1' });
    expect(a.veredicto.ok).toBe(true);
    expect(a.ciclo.pasos.map((p: { estado: string }) => p.estado)).toEqual([
      'ok',
      'ok',
      'omitido',
      'ok',
    ]);
    expect(existsSync(join(out, 'ciclo-latest.json'))).toBe(true);
    expect(readFileSync(join(out, 'ciclo-latest.md'), 'utf8')).toContain('Primer ciclo registrado');
    const falla = vi.fn((_e: string, orden: string[]) => ({
      status: orden.some((x) => x.includes('prop-aprobaciones')) ? 1 : 0,
    }));
    const b = correrCiclo(args, { lanzar: falla, ahora: () => t0 + 1000, commit: 'c2' });
    expect(b.veredicto).toEqual({ ok: false, fallos: ['propiedades'], omitidos: ['bench-tareas'] });
    expect(b.tendencia.regresiones).toEqual(['propiedades']);
    const lineas = readFileSync(join(out, 'ciclo-history.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lineas).toHaveLength(2);
    expect(lineas.map((l: { ok: boolean; commit: string }) => [l.ok, l.commit])).toEqual([
      [true, 'c1'],
      [false, 'c2'],
    ]);
    expect(readFileSync(join(out, 'ciclo-latest.md'), 'utf8')).toContain(
      'Regresiones desde el ciclo anterior: propiedades.',
    );
  });

  it('parcial (--solo): informe aparte, NO toca latest ni la historia', () => {
    correrCiclo({ ...base, out }, { lanzar: lanzaOk(), ahora: () => t0 });
    const antes = readFileSync(join(out, 'ciclo-latest.json'), 'utf8');
    const h = readFileSync(join(out, 'ciclo-history.jsonl'), 'utf8');
    const r = correrCiclo(
      { ...base, out, solo: ['e2e'] },
      { lanzar: lanzaOk(), ahora: () => t0 + 5 },
    );
    expect(r.ciclo.parcial).toBe(true);
    expect(r.ciclo.pasos.map((p: { nombre: string }) => p.nombre)).toEqual(['e2e']);
    expect(readFileSync(join(out, 'ciclo-latest.json'), 'utf8')).toBe(antes);
    expect(readFileSync(join(out, 'ciclo-history.jsonl'), 'utf8')).toBe(h);
    expect(readFileSync(join(out, 'ciclo-parcial.md'), 'utf8')).toContain('PARCIAL');
    expect(JSON.parse(readFileSync(join(out, 'ciclo-parcial.json'), 'utf8')).ciclo.parcial).toBe(
      true,
    );
  });

  it('estricto: el bench omitido hace que no cumpla', () => {
    const r = correrCiclo({ ...base, out, estricto: true }, { lanzar: lanzaOk(), ahora: () => t0 });
    expect(r.veredicto.ok).toBe(false);
  });
});

describe('ciclo semanal: el script de verdad', () => {
  const script = join(import.meta.dirname, '..', 'scripts', 'ciclo-semanal.mjs');
  const correr = (...a: string[]) =>
    spawnSync(process.execPath, [script, ...a], { encoding: 'utf8', timeout: 30_000 });

  it('argumentos inválidos: sale 2 con mensaje y no crea nada', () => {
    const r = correr('--repeats=0', `--out=${join(out, 'no')}`);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('--repeats entre 1 y 20');
    expect(existsSync(join(out, 'no'))).toBe(false);
    expect(correr('--solo=nada').status).toBe(2);
  });

  it('es el bloque principal el que corre: con una raíz de mentira, sale 0/1, escribe el informe y la historia', () => {
    const raiz = join(out, 'falsa');
    mkdirSync(join(raiz, 'node_modules', 'vitest'), { recursive: true });
    mkdirSync(join(raiz, 'scripts', 'e2e'), { recursive: true });
    // vitest de mentira: sale con el código que diga el fichero «codigo» de la raíz.
    writeFileSync(
      join(raiz, 'node_modules', 'vitest', 'vitest.mjs'),
      "import{readFileSync as r}from'node:fs';process.exit(Number(r(process.cwd()+'/codigo','utf8')));",
    );
    writeFileSync(join(raiz, 'scripts', 'e2e', 'run.mjs'), 'process.exit(0);');
    writeFileSync(join(raiz, 'codigo'), '0');
    const q = join(out, 'q');
    const ok = correr('--solo=propiedades,e2e', `--raiz=${raiz}`, `--out=${q}`);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('CUMPLE');
    expect(ok.stdout).toMatch(/ok\s+propiedades/);
    expect(existsSync(join(q, 'ciclo-parcial.md'))).toBe(true);
    expect(existsSync(join(q, 'ciclo-latest.json'))).toBe(false);
    const full = correr(`--raiz=${raiz}`, `--out=${q}`);
    expect(full.status).toBe(0);
    expect(full.stdout).toMatch(/omitido\s+bench-tareas/);
    expect(readFileSync(join(q, 'ciclo-history.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
    writeFileSync(join(raiz, 'codigo'), '3');
    const mal = correr(`--raiz=${raiz}`, `--out=${q}`);
    expect(mal.status).toBe(1);
    expect(mal.stdout).toContain('NO CUMPLE');
    expect(mal.stdout).toContain('salió con código 3');
    expect(readFileSync(join(q, 'ciclo-latest.md'), 'utf8')).toContain(
      'Regresiones desde el ciclo anterior: propiedades, inyeccion.',
    );
    expect(correr('--estricto', `--raiz=${raiz}`, `--out=${join(out, 'z')}`).status).toBe(1);
  });
});
