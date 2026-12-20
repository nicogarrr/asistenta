/**
 * Proceso hijo que ejecuta UNA repetición de UN caso de la batería. El runner
 * (runner.mjs) lo lanza por cada ejecución: si el caso se pasa de tiempo, el padre
 * mata el árbol de procesos entero y espera a que muera de verdad antes de seguir.
 *
 * El resultado NO viaja por stdout (cualquier caso puede imprimir lo que quiera):
 * se escribe como JSON en el fichero --result que el padre pasa, justo antes de
 * salir. Sin fichero, el padre declara el fallo con el exit y el rabo de stderr.
 *
 * args: --module <bateria.mjs> --case <flujo::id> --run <n> --repeats <n> --result <fichero>
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { takeQaTiming } from './timing-results.mjs';

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) o[a.slice(2, eq)] = a.slice(eq + 1);
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) o[a.slice(2)] = argv[++i];
    else o[a.slice(2)] = 'true';
  }
  return o;
}

const args = parseArgs(process.argv.slice(2));
const mod = await import(pathToFileURL(args.module).href);
const cases = mod.cases ?? mod.default;
const c = (Array.isArray(cases) ? cases : []).find((x) => `${x.flow}::${x.id}` === args.case);
if (!c) {
  console.error(`caso no encontrado en la batería: ${args.case}`);
  process.exit(2);
}
if (process.platform === 'win32' && process.send) {
  process.on('message', (message) => {
    if (message === 'terminate') process.emit('SIGTERM', 'SIGTERM');
  });
  process.channel?.unref();
}
const started = performance.now();
// Handshake con el padre: el timeout del caso cuenta desde que run() va a
// empezar, no desde el spawn (arrancar Node e importar la batería puede
// pasar de 50 ms en una máquina cargada y el caso moría sin haber empezado).
try {
  writeFileSync(`${args.result}.ready`, '');
} catch {}
let ok = true;
let error;
try {
  await c.run({ run: Number(args.run), repeats: Number(args.repeats) });
} catch (err) {
  ok = false;
  error = err instanceof Error ? err.message : String(err);
}
try {
  const timing = takeQaTiming();
  writeFileSync(
    args.result,
    `${JSON.stringify({
      ok,
      ms: Math.max(0, Math.round(performance.now() - started)),
      ...(error ? { error } : {}),
      ...(timing.length ? { timing } : {}),
    })}\n`,
  );
} catch (err) {
  console.error(
    `no pude escribir el resultado: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(3);
}
// exit(0) a propósito: corta handles que el caso olvidara cerrar. Los procesos que
// dejara vivos los detecta el padre (fuga) y los mata: un éxito con fugas no cuenta.
process.exit(0);
