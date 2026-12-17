/** Puerta local de tests: comprobaciones de .github/workflows/ci.yml sin Actions.
 *
 * Uso:
 *   npm run puerta              puerta completa, en orden, falla al primer rojo
 *   npm run puerta -- --rapida  typecheck + lint + evals --dry
 *   npm run puerta -- --solo test
 *   npm run puerta -- --solo stardive  contrato sin teléfono, con Python 3
 *
 * La fase de tests corre con CI=1 y TZ=Europe/Madrid, como en CI. Los tests de
 * navegador real (PA_TEST_REAL_BROWSER=1) solo se activan si hay Chromium de
 * Playwright instalado; si no, se declara omitido, nunca verde encubierto.
 * Salida ≠0 si falla una fase solicitada o no arranca. Una pasada selectiva o
 * sin Chromium es parcial; ninguna sustituye a Actions, Windows o al instalador.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('../', import.meta.url));

export const FASES = [
  { id: 'stardive', comando: ['-B', 'deploy/stardive/windows/test_puente.py'] },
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

export function comandoFase(fase, platform = process.platform) {
  if (fase.id === 'stardive') return [platform === 'win32' ? 'python' : 'python3', fase.comando];
  if (fase.id === 'evals') {
    return [
      process.execPath,
      [fileURLToPath(new URL('./run-evals.mjs', import.meta.url)), '--dry'],
    ];
  }
  const npm = platform === 'win32' ? 'npm.cmd' : 'npm';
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
  const incluyeTests = fases.some((f) => f.id === 'test');
  const omitidas = FASES.filter((f) => !fases.includes(f)).map((f) => f.id);
  if (incluyeTests && !chromium) omitidas.push('navegador real');
  console.log(`Puerta local: ${fases.map((f) => f.id).join(' → ')}`);
  console.log(`node ${process.version}`);
  if (incluyeTests) {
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
        ...(fase.id === 'stardive' ? { cwd: RAIZ } : {}),
        env: fase.id === 'test' ? entornoTest(process.env, chromium) : process.env,
      });
    } catch {
      resultado = { status: null, error: new Error('no arrancó') };
    }
    const segundos = ((ahora() - inicio) / 1000).toFixed(1);
    if (resultado.error || resultado.signal || resultado.status !== 0) {
      const fallo = resultado.signal ?? resultado.error?.code ?? resultado.status ?? 'no arrancó';
      console.error(`Puerta local ROJA en ${fase.id} (${segundos} s): ${fallo}`);
      if (fase.id === 'stardive' && resultado.error?.code === 'ENOENT')
        console.error(`No está disponible ${ejecutable} (Python 3 en PATH).`);
      return 1;
    }
    console.log(`== ${fase.id} verde (${segundos} s) ==`);
  }
  console.log(
    omitidas.length
      ? `\nPuerta local PARCIAL: las fases ejecutadas pasaron; omitidas: ${omitidas.join(', ')}.`
      : '\nPuerta local VERDE: todas las fases locales pasaron.',
  );
  console.log('Esta evidencia no certifica GitHub Actions, Windows ni un instalador.');
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = runPuerta(process.argv.slice(2));
}
