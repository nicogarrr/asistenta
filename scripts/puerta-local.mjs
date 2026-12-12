/** Puerta local de tests/CI: espejo de .github/workflows/ci.yml sin Actions.
 *
 * Uso:
 *   npm run puerta              puerta completa, en orden, falla al primer rojo
 *   npm run puerta -- --rapida  typecheck + lint + evals --dry
 *   npm run puerta -- --solo test
 *
 * La fase de tests corre con CI=1 y TZ=Europe/Madrid, como en CI. Los tests de
 * navegador real (PA_TEST_REAL_BROWSER=1) solo se activan si hay Chromium de
 * Playwright instalado; si no, se declara omitido, nunca verde encubierto.
 * Salida ≠0 si cualquier fase ejecutada falla. Evidencia pegable: SHA, node,
 * npm y duración por fase.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FASES = [
  { id: 'typecheck', comando: ['run', 'typecheck'] },
  { id: 'lint', comando: ['run', 'lint:check'] },
  { id: 'build', comando: ['run', 'build'] },
  { id: 'test', comando: ['test'] },
  { id: 'evals', comando: null }, // node scripts/run-evals.mjs --dry
];
export const FASES_RAPIDA = ['typecheck', 'lint', 'evals'];

export function seleccionarFases(args = []) {
  const solo = args.indexOf('--solo');
  if (solo !== -1) {
    const id = args[solo + 1];
    const fase = FASES.find((f) => f.id === id);
    if (!fase)
      throw new Error(
        `Fase desconocida: ${id ?? '(sin valor)'}. Fases: ${FASES.map((f) => f.id).join(', ')}`,
      );
    return [fase];
  }
  if (args.includes('--rapida')) return FASES.filter((f) => FASES_RAPIDA.includes(f.id));
  return FASES;
}

export function hayChromium(dir = join(homedir(), '.cache', 'ms-playwright')) {
  try {
    return existsSync(dir) && readdirSync(dir).some((n) => n.startsWith('chromium'));
  } catch {
    return false;
  }
}

export function entornoTest(base = process.env, chromium = hayChromium()) {
  const env = { ...base, CI: '1', TZ: 'Europe/Madrid' };
  if (chromium) env.PA_TEST_REAL_BROWSER = '1';
  else delete env.PA_TEST_REAL_BROWSER;
  return env;
}

function comandoFase(fase) {
  if (fase.id === 'evals') {
    return [
      process.execPath,
      [fileURLToPath(new URL('./run-evals.mjs', import.meta.url)), '--dry'],
    ];
  }
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  return [npm, fase.comando];
}

export function runPuerta(args = [], launch = spawnSync, ahora = () => Date.now()) {
  let fases;
  try {
    fases = seleccionarFases(args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const chromium = hayChromium();
  console.log(`Puerta local: ${fases.map((f) => f.id).join(' → ')}`);
  console.log(`node ${process.version}`);
  if (fases.some((f) => f.id === 'test')) {
    console.log(
      chromium
        ? 'Navegador real: Chromium presente, PA_TEST_REAL_BROWSER=1'
        : 'Navegador real: OMITIDO (sin Chromium de Playwright); no cuenta como verde',
    );
  }
  for (const fase of fases) {
    const [ejecutable, comando] = comandoFase(fase);
    const inicio = ahora();
    console.log(`\n== ${fase.id} ==`);
    let resultado;
    try {
      resultado = launch(ejecutable, comando, {
        stdio: 'inherit',
        env: fase.id === 'test' ? entornoTest(process.env, chromium) : process.env,
      });
    } catch {
      resultado = { status: null, error: new Error('no arrancó') };
    }
    const segundos = ((ahora() - inicio) / 1000).toFixed(1);
    if (resultado.error || resultado.signal || resultado.status !== 0) {
      console.error(
        `Puerta ROJA en ${fase.id} (${segundos} s): ${resultado.signal ?? resultado.status ?? 'no arrancó'}`,
      );
      return 1;
    }
    console.log(`== ${fase.id} verde (${segundos} s) ==`);
  }
  console.log('\nPuerta VERDE: todas las fases ejecutadas pasaron.');
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = runPuerta(process.argv.slice(2));
}
