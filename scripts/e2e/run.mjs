/**
 * Uso: node scripts/e2e/run.mjs --battery <modulo.mjs> [--repeats=3] [--out=e2e-report]
 *        [--label=texto] [--target=linux-qa|pc-nico] [--critical=dinero,seguridad]
 *        [--min-global=0.95] [--min-critical=1] [--max-flaky=0] [--only=flujo]
 *
 * El módulo de la batería exporta `cases` (o default) con { id, flow, run }. Se importa
 * y se ejecuta con CONFIANZA PLENA (cada repetición corre en un proceso hijo de este
 * mismo usuario, como un test): apunta --battery solo a módulos propios y revisados.
 * El nivel superior del módulo debe estar libre de efectos: el trabajo va dentro de run().
 *
 * Escribe en <out>/: latest.json, latest.md y history.jsonl (una línea por ejecución,
 * para la tendencia). Sale 0 si cumple los umbrales, 1 si no, 2 si la batería está mal
 * armada. No depende de CI: se corre en local o en la VM y el informe es la evidencia.
 *
 * --only=<flujo> es una EJECUCIÓN PARCIAL: escribe partial-<flujo>.json/.md, NO toca
 * latest.* ni history.jsonl, no calcula tendencia y lo dice en consola y en el informe
 * (incluida la cobertura no ejecutada). Una pasada parcial nunca se vende como global.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBattery, validateBattery } from './runner.mjs';
import { evaluate, markdown, summarize, summarizeTiming, trend } from './stats.mjs';

/**
 * Nombre de fichero seguro para un flujo dentro de --out: el texto visible se limita a
 * [a-z0-9._-] y lleva un hash corto del nombre real, así «a/b», «a_b» o «x/../../escape"
 * no colisionan ni escriben fuera del directorio del informe.
 */
export function partialFileSlug(flow) {
  const visible =
    flow
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '_')
      .slice(0, 40) || 'flujo';
  const hash = createHash('sha256').update(flow).digest('hex').slice(0, 10);
  return `${visible}-${hash}`;
}

export function parseArgs(argv) {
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

function num(v, fallback) {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`valor numérico inválido: ${v}`);
  return n;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.battery) {
    console.error('Falta --battery <modulo.mjs>');
    return 2;
  }
  const batteryPath = resolve(args.battery);
  const mod = await import(pathToFileURL(batteryPath).href);
  const cases = mod.cases ?? mod.default;
  const problems = validateBattery(cases);
  if (problems.length) {
    console.error(`Batería mal armada:\n- ${problems.join('\n- ')}`);
    return 2;
  }
  const only = typeof args.only === 'string' && args.only !== 'true' ? args.only : null;
  const out = resolve(args.out ?? 'e2e-report');
  mkdirSync(out, { recursive: true });
  const critical = (args.critical ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const results = await runBattery(batteryPath, cases, {
    repeats: num(args.repeats, 3),
    only: only ? (c) => c.flow === only : undefined,
    onResult: (r) =>
      console.log(
        `${r.ok ? 'ok  ' : 'FAIL'} ${r.flow}/${r.caseId} #${r.run} ${r.ms} ms${r.error ? ` :: ${r.error}` : ''}`,
      ),
  });
  const summary = summarize(results, { critical });
  const timingSummary = summarizeTiming(results);
  const thresholds = {
    minGlobal: num(args['min-global'], 0.95),
    minCritical: num(args['min-critical'], 1),
    maxFlaky: num(args['max-flaky'], 0),
  };
  const verdict = evaluate(summary, thresholds);
  let commit;
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    commit = undefined;
  }
  const meta = { label: args.label, target: args.target, when: new Date().toISOString(), commit };
  if (mod.measurement) meta.measurement = mod.measurement;
  if (only) {
    meta.partialOnly = only;
    meta.skippedFlows = [...new Set(cases.map((c) => c.flow))].filter((f) => f !== only).sort();
  }
  const report = { meta, thresholds, verdict, summary, results };
  if (only) {
    // Parcial: nunca sustituye al informe global ni entra en la historia. El nombre de
    // fichero se sanea: un --only con «../» no escribe fuera de --out.
    const slug = partialFileSlug(only);
    writeFileSync(join(out, `partial-${slug}.json`), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(
      join(out, `partial-${slug}.md`),
      markdown(summary, verdict, meta, null, timingSummary),
    );
    console.log(
      `\n${verdict.ok ? 'CUMPLE PARCIAL' : 'NO CUMPLE PARCIAL'} (solo: ${only}): ${summary.global.passes}/${summary.global.runs}; no sustituye al informe global. Informe en ${join(out, `partial-${slug}.md`)}`,
    );
    if (meta.skippedFlows.length)
      console.log(`Cobertura no ejecutada: ${meta.skippedFlows.join(', ')}`);
  } else {
    const latestJson = join(out, 'latest.json');
    const previous = existsSync(latestJson) ? JSON.parse(readFileSync(latestJson, 'utf8')) : null;
    // El modelo solicitado no demuestra que respondió el mismo proveedor o
    // que no hubo fallback. Sin identidad efectiva no hay tendencia de N2 real.
    const mode = meta.measurement?.mode;
    const comparable = mode !== 'real' && previous?.meta?.measurement?.mode === mode;
    const tr = previous && comparable ? trend(previous.summary, summary) : null;
    writeFileSync(latestJson, `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(out, 'latest.md'), markdown(summary, verdict, meta, tr, timingSummary));
    appendFileSync(
      join(out, 'history.jsonl'),
      `${JSON.stringify({ meta, verdict: verdict.ok, global: summary.global, flaky: summary.flaky })}\n`,
    );
    console.log(
      `\n${verdict.ok ? 'CUMPLE' : 'NO CUMPLE'}: ${summary.global.passes}/${summary.global.runs}; informe en ${out}`,
    );
  }
  for (const f of verdict.failures) console.log(`- ${f}`);
  return verdict.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(2);
    },
  );
}
