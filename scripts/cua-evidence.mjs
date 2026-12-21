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

function validRows(rows) {
  return (
    Array.isArray(rows) &&
    rows.length === CASES.length &&
    CASES.every((id) => rows.filter((row) => row?.id === id).length === 1)
  );
}

async function worker(temp, name) {
  if (Number(process.versions.node.split('.')[0]) < 24)
    return { rows: skippedRows('node_24_required') };
  if (!existsSync(join(root, 'node_modules/tsx/package.json')))
    return { rows: skippedRows('tsx_dependency_missing') };
  if (name === 'controlled' && !existsSync(join(root, 'node_modules/playwright/package.json')))
    return { rows: skippedRows('playwright_dependency_missing') };
  const run = await lanzarProceso(
    process.execPath,
    ['--import', 'tsx', `qa/cua-evidence/${name}.ts`],
    {
      cwd: root,
      env: entornoAislado(process.env, temp),
      timeout: 20_000,
    },
  );
  if (run.status !== 0 || run.error)
    return {
      rows: failedRows(
        /timeout|tiempo agotado/i.test(run.error ?? '') ? 'timeout' : 'fail',
        `${name}_worker_did_not_complete`,
      ),
    };
  const records = (run.stdout ?? '').split('\n').filter((line) => line.startsWith(PREFIX));
  if (records.length !== 1) return { rows: failedRows('fail', `${name}_worker_output_invalid`) };
  try {
    const data = JSON.parse(records[0].slice(PREFIX.length));
    if (name === 'simulation' && validRows(data)) return { rows: data };
    if (
      name === 'controlled' &&
      validRows(data?.rows) &&
      /^\d+(?:\.\d+){3}$/.test(data.browser_version) &&
      Number.isInteger(data.resolution?.width) &&
      data.resolution.width > 0 &&
      Number.isInteger(data.resolution?.height) &&
      data.resolution.height > 0 &&
      Number.isFinite(data.device_scale_factor) &&
      data.device_scale_factor > 0
    )
      return data;
  } catch {
    /* Fall through with a bounded diagnostic. */
  }
  return { rows: failedRows('fail', `${name}_worker_output_invalid`) };
}

export async function runReport({ controlled = false } = {}) {
  const sha = git('rev-parse', 'HEAD');
  if (git('status', '--porcelain', '--untracked-files=all'))
    throw new Error('Se requiere un checkout limpio; no se atribuyen medidas al SHA incorrecto.');
  const temp = mkdtempSync(join(tmpdir(), 'pa-cua-evidence-'));
  try {
    const { rows } = await worker(mkdtempSync(join(temp, 'mock-')), 'simulation');
    const browser = controlled
      ? await worker(mkdtempSync(join(temp, 'fixture-')), 'controlled')
      : { rows: skippedRows('controlled_fixture_not_requested') };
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
        variant: 'chrome_local_ui',
        cache: 'cold',
        model_mode: controlled ? 'scripted:fixed_http_response' : 'not_run',
        input_driver: controlled ? 'playwright_chromium' : 'not_run',
        oracle: controlled ? 'browser_visible_dom_and_trusted_effect' : 'not_run',
        dpi: null,
        resolution: browser.resolution ?? null,
        browser_version: browser.browser_version ?? null,
        device_scale_factor: browser.device_scale_factor ?? null,
        rows: browser.rows,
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
    const [flag, ...rest] = process.argv.slice(2);
    if (rest.length || (flag !== undefined && flag !== '--controlled-fixture'))
      throw new Error('Uso: node scripts/cua-evidence.mjs [--controlled-fixture] > informe.json');
    const report = await runReport({ controlled: flag === '--controlled-fixture' });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.gate === 'fail' ? 1 : report.gate === 'partial' ? 3 : 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'No se pudo crear el informe.');
    process.exitCode = 2;
  }
}
