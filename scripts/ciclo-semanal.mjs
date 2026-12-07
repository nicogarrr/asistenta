/**
 * Ciclo semanal de calidad, local y sin coste: propiedades + batería e2e (+ bench de tareas
 * de navegador si el entorno lo permite), con historia y tendencia.
 *
 * Uso: node scripts/ciclo-semanal.mjs [--out=calidad] [--repeats=3] [--navegador]
 *        [--estricto] [--solo=propiedades,e2e,bench-tareas] [--raiz=<repo>]
 *        (--raiz es del repo donde se lanzan los pasos; sirve para probar el script)
 *
 * Cada paso termina en uno de tres estados y nunca se disfraza:
 *   ok       el paso corrió y cumplió.
 *   fallo    el paso corrió y no cumplió, o no pudo arrancar.
 *   omitido  el paso no corrió (p. ej. el bench de navegador sin --navegador). NO es un
 *            aprobado: el informe lo dice y con --estricto cuenta como fallo.
 * Sale 0 si ningún paso falla, 1 si alguno falla (o está omitido con --estricto), 2 si los
 * argumentos son inválidos. Escribe en <out>/: ciclo-latest.json, ciclo-latest.md y
 * ciclo-history.jsonl (una línea por ciclo). Un --solo parcial NO toca latest ni la
 * historia: una pasada parcial no se vende como ciclo completo.
 *
 * No programa nada por sí solo: docs/calidad-semanal.md explica cómo ponerlo en cron o en
 * un temporizador. Modelo falso en todo: mide el código, no al modelo real.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RAIZ = fileURLToPath(new URL('..', import.meta.url));

export const PASOS = ['propiedades', 'e2e', 'bench-tareas', 'inyeccion'];

/** Argumentos de cada paso. `out` es la carpeta del ciclo. */
export function ordenDelPaso(nombre, { out, repeats, raiz = RAIZ }) {
  const vitest = join(raiz, 'node_modules', 'vitest', 'vitest.mjs');
  switch (nombre) {
    case 'propiedades':
      return [
        vitest,
        'run',
        'test/prop-aprobaciones.test.ts',
        'test/prop-egress-taint.test.ts',
        'test/prop-recordatorios.test.ts',
      ];
    case 'e2e':
      return [
        join(raiz, 'scripts', 'e2e', 'run.mjs'),
        '--battery',
        join(raiz, 'scripts', 'e2e', 'bateria-qa.mjs'),
        `--repeats=${repeats}`,
        `--out=${join(out, 'e2e')}`,
        '--label=ciclo-semanal',
        '--target=linux-qa',
      ];
    case 'bench-tareas':
      return [vitest, 'run', 'test/bench-tareas.test.ts'];
    // A-16a: batería adversarial de inyección web (modelo falso que obedece). Seguridad: umbral
    // 100 %; un solo caso que falle es fallo del ciclo, no una media.
    case 'inyeccion':
      return [vitest, 'run', 'test/inyeccion-adversarial.test.ts'];
    default:
      throw new Error(`paso desconocido: ${nombre}`);
  }
}

/** Entorno extra de cada paso. */
export function entornoDelPaso(nombre, out) {
  if (nombre === 'bench-tareas')
    return {
      PA_TEST_REAL_BROWSER: '1',
      PA_BENCH_STRICT: '1',
      PA_BENCH_OUT: join(out, 'bench-tareas.json'),
    };
  return {};
}

/** Ejecuta un paso con `lanzar` (spawnSync por defecto). Devuelve su resultado honesto. */
export function correrPaso(nombre, opts, lanzar = spawnSync, ahora = Date.now) {
  const t0 = ahora();
  const orden = ordenDelPaso(nombre, opts);
  const r = lanzar(process.execPath, orden, {
    cwd: opts.raiz ?? RAIZ,
    env: { ...process.env, ...entornoDelPaso(nombre, opts.out) },
    stdio: 'inherit',
  });
  const ms = Math.max(0, ahora() - t0);
  if (r.error) return { nombre, estado: 'fallo', ms, detalle: `no arrancó: ${r.error.message}` };
  if (r.signal) return { nombre, estado: 'fallo', ms, detalle: `cortado por ${r.signal}` };
  if (r.status === 0) return { nombre, estado: 'ok', ms, detalle: '' };
  return { nombre, estado: 'fallo', ms, detalle: `salió con código ${r.status}` };
}

/** Qué pasos se piden y cuáles se omiten (y por qué). */
export function planDePasos({ solo, navegador }) {
  const pedidos = solo ?? PASOS;
  return PASOS.filter((p) => pedidos.includes(p)).map((p) => {
    if (p === 'bench-tareas' && !navegador && !solo)
      return { nombre: p, omitir: 'necesita navegador real: pasa --navegador' };
    return { nombre: p, omitir: null };
  });
}

/** Cambios respecto al ciclo anterior: regresiones (ok→fallo), arreglos (fallo→ok). */
export function tendencia(anterior, actual) {
  if (!anterior) return { regresiones: [], arreglos: [], hayAnterior: false };
  const antes = Object.fromEntries(anterior.pasos.map((p) => [p.nombre, p.estado]));
  const regresiones = [];
  const arreglos = [];
  for (const p of actual.pasos) {
    if (antes[p.nombre] === 'ok' && p.estado === 'fallo') regresiones.push(p.nombre);
    if (antes[p.nombre] === 'fallo' && p.estado === 'ok') arreglos.push(p.nombre);
  }
  return { regresiones, arreglos, hayAnterior: true };
}

/** ¿Cumple el ciclo? Un omitido no es un aprobado: con estricto cuenta como fallo. */
export function veredicto(pasos, { estricto = false } = {}) {
  const fallos = pasos.filter((p) => p.estado === 'fallo').map((p) => p.nombre);
  const omitidos = pasos.filter((p) => p.estado === 'omitido').map((p) => p.nombre);
  const ok = fallos.length === 0 && (!estricto || omitidos.length === 0);
  return { ok, fallos, omitidos };
}

export function informeMarkdown(ciclo, v, t) {
  const f = (ms) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
  const lineas = [
    `# Ciclo semanal de calidad${ciclo.parcial ? ' (PARCIAL: no sustituye al ciclo completo)' : ''}`,
    '',
    `- Cuándo: ${ciclo.cuando}`,
    `- Commit: ${ciclo.commit ?? 'desconocido'}`,
    '- Modelo falso en todo: mide el código, no al modelo real.',
    `- Veredicto: ${v.ok ? 'CUMPLE' : 'NO CUMPLE'}`,
    '',
    '| Paso | Estado | Tiempo | Detalle |',
    '|---|---|---|---|',
    ...ciclo.pasos.map((p) => `| ${p.nombre} | ${p.estado} | ${f(p.ms)} | ${p.detalle || ''} |`),
    '',
  ];
  if (v.omitidos.length)
    lineas.push(`Omitidos (no son un aprobado): ${v.omitidos.join(', ')}.`, '');
  if (v.fallos.length) lineas.push(`Fallan: ${v.fallos.join(', ')}.`, '');
  if (ciclo.parcial) lineas.push('Pasada parcial: sin tendencia ni historia.');
  else if (t.hayAnterior) {
    lineas.push(
      t.regresiones.length
        ? `Regresiones desde el ciclo anterior: ${t.regresiones.join(', ')}.`
        : 'Sin regresiones desde el ciclo anterior.',
    );
    if (t.arreglos.length)
      lineas.push(`Arreglados desde el ciclo anterior: ${t.arreglos.join(', ')}.`);
  } else lineas.push('Primer ciclo registrado: sin tendencia todavía.');
  lineas.push('');
  return lineas.join('\n');
}

export function leerArgumentos(argv) {
  const o = {
    out: 'calidad',
    repeats: 3,
    navegador: false,
    estricto: false,
    solo: null,
    raiz: RAIZ,
  };
  for (const a of argv) {
    if (!a.startsWith('--')) throw new Error(`argumento no válido: ${a}`);
    const eq = a.indexOf('=');
    const k = eq > 0 ? a.slice(2, eq) : a.slice(2);
    const val = eq > 0 ? a.slice(eq + 1) : 'true';
    if (k === 'out') o.out = val;
    else if (k === 'repeats') {
      const n = Number(val);
      if (!Number.isInteger(n) || n < 1 || n > 20)
        throw new Error(`--repeats entre 1 y 20: ${val}`);
      o.repeats = n;
    } else if (k === 'raiz') o.raiz = resolve(val);
    else if (k === 'navegador') o.navegador = true;
    else if (k === 'estricto') o.estricto = true;
    else if (k === 'solo') {
      const lista = val
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const mal = lista.filter((s) => !PASOS.includes(s));
      if (!lista.length || mal.length) throw new Error(`--solo: pasos válidos ${PASOS.join(', ')}`);
      o.solo = lista;
    } else throw new Error(`opción desconocida: --${k}`);
  }
  return o;
}

export function correrCiclo(args, { lanzar = spawnSync, ahora = Date.now, commit } = {}) {
  const out = resolve(args.out);
  mkdirSync(out, { recursive: true });
  const pasos = planDePasos(args).map((p) =>
    p.omitir
      ? { nombre: p.nombre, estado: 'omitido', ms: 0, detalle: p.omitir }
      : correrPaso(
          p.nombre,
          { out, repeats: args.repeats, raiz: args.raiz ?? RAIZ },
          lanzar,
          ahora,
        ),
  );
  const ciclo = {
    cuando: new Date(ahora()).toISOString(),
    commit,
    parcial: Boolean(args.solo),
    pasos,
  };
  const v = veredicto(pasos, { estricto: args.estricto });
  const latest = join(out, 'ciclo-latest.json');
  const anterior = existsSync(latest) ? JSON.parse(readFileSync(latest, 'utf8')) : null;
  const t = tendencia(anterior?.ciclo ?? null, ciclo);
  if (ciclo.parcial) {
    // Parcial: informe aparte, sin tocar latest ni la historia.
    writeFileSync(
      join(out, 'ciclo-parcial.json'),
      `${JSON.stringify({ ciclo, veredicto: v }, null, 2)}\n`,
    );
    writeFileSync(
      join(out, 'ciclo-parcial.md'),
      informeMarkdown(ciclo, v, { hayAnterior: false, regresiones: [], arreglos: [] }),
    );
  } else {
    writeFileSync(latest, `${JSON.stringify({ ciclo, veredicto: v }, null, 2)}\n`);
    writeFileSync(join(out, 'ciclo-latest.md'), informeMarkdown(ciclo, v, t));
    appendFileSync(join(out, 'ciclo-history.jsonl'), `${JSON.stringify({ ...ciclo, ok: v.ok })}\n`);
  }
  return { ciclo, veredicto: v, tendencia: t };
}

function commitActual() {
  const r = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: RAIZ, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args;
  try {
    args = leerArgumentos(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
  if (args) {
    const r = correrCiclo(args, { commit: commitActual() });
    for (const p of r.ciclo.pasos)
      console.log(`${p.estado.padEnd(8)} ${p.nombre}${p.detalle ? ` (${p.detalle})` : ''}`);
    console.log(r.veredicto.ok ? 'CUMPLE' : 'NO CUMPLE');
    process.exitCode = r.veredicto.ok ? 0 : 1;
  }
}
