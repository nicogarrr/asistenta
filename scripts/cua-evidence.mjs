/** Companion to tunel-viento: never dispatches desktop input or starts a model. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { release, tmpdir, version } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASES, emptyTimes, makeReport, skipped } from '../qa/cua-evidence/report.mjs';
import { entornoAislado, lanzarProceso } from './tunel-viento.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const PREFIX = 'PA_CUA_EVIDENCE ';
const git = (...args) => {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 5000 });
  if (result.status !== 0) throw new Error('No se pudo verificar el checkout de Git.');
  return result.stdout.trim();
};
function skippedRows(reason) {
  return CASES.map((id) => skipped(id, reason));
}
function failedRows(status, reason) {
  return CASES.map((id) => ({ id, status, reason, ...emptyTimes() }));
}

async function simulation(temp) {
  if (Number(process.versions.node.split('.')[0]) < 24) return skippedRows('node_24_required');
  if (!existsSync(join(root, 'node_modules/tsx/package.json')))
    return skippedRows('tsx_dependency_missing');
  const run = await lanzarProceso(
    process.execPath,
    ['--import', 'tsx', 'qa/cua-evidence/simulation.ts'],
    {
      cwd: root,
      env: entornoAislado(process.env, temp),
      timeout: 20_000,
    },
  );
  if (run.status !== 0 || run.error)
    return failedRows(
      /timeout|tiempo agotado/i.test(run.error ?? '') ? 'timeout' : 'fail',
      'simulation_worker_did_not_complete',
    );
  const records = (run.stdout ?? '').split('\n').filter((line) => line.startsWith(PREFIX));
  if (records.length !== 1) return failedRows('fail', 'simulation_worker_output_invalid');
  try {
    const rows = JSON.parse(records[0].slice(PREFIX.length));
    if (
      !Array.isArray(rows) ||
      rows.length !== CASES.length ||
      CASES.some((id) => rows.filter((row) => row?.id === id).length !== 1)
    )
      return failedRows('fail', 'simulation_worker_output_invalid');
    return rows;
  } catch {
    return failedRows('fail', 'simulation_worker_output_invalid');
  }
}

export async function runReport() {
  const sha = git('rev-parse', 'HEAD');
  if (git('status', '--porcelain', '--untracked-files=all'))
    throw new Error('Se requiere un checkout limpio; no se atribuyen medidas al SHA incorrecto.');
  const temp = mkdtempSync(join(tmpdir(), 'pa-cua-evidence-'));
  try {
    const rows = await simulation(temp);
    if (git('rev-parse', 'HEAD') !== sha || git('status', '--porcelain', '--untracked-files=all'))
      throw new Error('El checkout cambió durante la medición.');
    const environment = {
      sha,
      os: process.platform,
      os_build: `${release()} ${version()}`,
      arch: process.arch,
      node: process.version,
    };
    return makeReport(environment, [
      {
        kind: 'simulation',
        variant: 'computer_batch_mock',
        cache: 'cold',
        model_mode: 'scripted:no_model',
        input_driver: 'mock',
        oracle: 'instrumented_mock_backend',
        dpi: null,
        resolution: null,
        rows,
      },
      {
        kind: 'controlled_fixture',
        variant: 'local_app',
        cache: 'cold',
        model_mode: 'not_run',
        input_driver: 'not_run',
        oracle: 'not_run',
        dpi: null,
        resolution: null,
        rows: skippedRows('no_controlled_fixture_adapter'),
      },
      ...[100, 150].map((scale) => ({
        kind: 'windows_real',
        variant: `scale_${scale}`,
        cache: 'cold',
        model_mode: 'not_run',
        input_driver: 'not_run',
        oracle: 'not_run',
        dpi: null,
        resolution: null,
        rows: skippedRows('no_windows_interactive_host'),
      })),
    ]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    if (process.argv.length > 2)
      throw new Error('Uso: node scripts/cua-evidence.mjs > informe.json');
    const report = await runReport();
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.gate === 'fail' ? 1 : report.gate === 'partial' ? 3 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'No se pudo crear el informe.');
    process.exitCode = 2;
  }
}
