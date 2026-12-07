/** Antes de `npm test`: varios tests arrancan dist/ (el CLI compilado). Sin compilar fallan
 * con un error que no dice nada («fixture exited before ready», «expected 1 to be 0»).
 * Aquí se compila solo si falta dist/cli.js o algún .ts de src/ es más nuevo que él.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('..', import.meta.url));

/** Fecha de modificación más reciente de los .ts bajo `dir` (0 si no hay ninguno). */
export function ultimoCambioTs(dir) {
  let max = 0;
  let entradas = [];
  try {
    entradas = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entradas) {
    const ruta = join(dir, e.name);
    if (e.isDirectory()) max = Math.max(max, ultimoCambioTs(ruta));
    else if (e.name.endsWith('.ts')) max = Math.max(max, statSync(ruta).mtimeMs);
  }
  return max;
}

/** ¿Hay que compilar? `distMs` es null si dist/cli.js no existe. */
export function necesitaCompilar(distMs, srcMs) {
  if (distMs === null) return true;
  return srcMs > distMs;
}

/** Compila si hace falta. Devuelve 'actual', 'compilado', 'con-errores-de-tipos' o 'fallo'. */
export function asegurarDist(raiz = RAIZ, launch = spawnSync, log = console.log) {
  const cli = join(raiz, 'dist', 'cli.js');
  const distMs = existsSync(cli) ? statSync(cli).mtimeMs : null;
  if (!necesitaCompilar(distMs, ultimoCambioTs(join(raiz, 'src')))) return 'actual';
  log('dist/ falta o está viejo: compilando antes de los tests…');
  const tsc = join(raiz, 'node_modules', 'typescript', 'bin', 'tsc');
  // tsc emite aunque haya errores de tipos: se avisa y se sigue si dist/cli.js existe.
  const rTsc = launch(process.execPath, [tsc, '-p', 'tsconfig.build.json'], {
    cwd: raiz,
    stdio: 'inherit',
  });
  const tscBien = !rTsc.error && !rTsc.signal && rTsc.status === 0;
  if (!tscBien && !existsSync(cli)) {
    log('No se pudo compilar dist/: los tests que usan el CLI compilado fallarán.');
    return 'fallo';
  }
  const rCopia = launch(process.execPath, [join(raiz, 'scripts', 'copy-page-scripts.mjs')], {
    cwd: raiz,
    stdio: 'inherit',
  });
  if (rCopia.error || rCopia.signal || rCopia.status !== 0) {
    log('No se pudieron copiar los scripts de página a dist/.');
    return 'fallo';
  }
  if (!tscBien) {
    log('tsc dio errores de tipos (dist/ se generó igual): arréglalos, npm run build fallará.');
    return 'con-errores-de-tipos';
  }
  return 'compilado';
}
