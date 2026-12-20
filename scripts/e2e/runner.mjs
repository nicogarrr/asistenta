/**
 * Ejecuta una batería: cada caso `repeats` veces, cada ejecución en un proceso
 * hijo propio, sin que un caso roto pare a los demás. Un caso es
 * { id, flow, timeoutMs?, run: async (ctx) => void }: pasa si `run` no lanza y no
 * deja procesos vivos. Lo que haga `run` (daemon con canal QA, sondas del PC...)
 * es cosa de la batería.
 *
 * Aislamiento real (auditoría): el timeout no abandona un Promise.race en el mismo
 * proceso. Cada repetición corre en un hijo (child.mjs, grupo de procesos propio en
 * POSIX) y, si se pasa de tiempo:
 *   1. SIGTERM al GRUPO (margen para que el caso recoja: el harness de QA mata ahí
 *      sus daemons; en Windows se avisa por IPC antes de taskkill /T /F),
 *   2. SIGKILL al grupo si algo sigue vivo tras el margen,
 *   3. la repetición solo se declara cuando el GRUPO está muerto de verdad: un
 *      nieto que ignore SIGTERM no sobrevive ni escribe después del resultado.
 * Lo mismo al acabar bien: si el hijo cerró pero quedan procesos del grupo, es una
 * fuga y el caso NO pasa (se matan y se declara). Los resultados viajan por un
 * fichero por ejecución, nunca parseando stdout del caso.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSamples } from './timing-results.mjs';

const CHILD = fileURLToPath(new URL('./child.mjs', import.meta.url));
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_KILL_GRACE_MS = 3_000;
/** Tras un cierre normal, cuánto se espera a que mueran los procesos que quedaran. */
const DEFAULT_LEAK_GRACE_MS = 2_000;
/** Si ni SIGKILL/taskkill lo mata, no colgar la batería: se declara y se sigue. */
const UNKILLABLE_MS = 5_000;
const POLL_MS = 50;
/** Arranque del hijo (Node + importar la batería) antes de que corra el timeout del caso. */
const STARTUP_GRACE_MS = 30_000;

export function validateBattery(cases) {
  const problems = [];
  const seen = new Set();
  if (!Array.isArray(cases) || cases.length === 0) problems.push('la batería está vacía');
  for (const c of Array.isArray(cases) ? cases : []) {
    if (!c || typeof c.id !== 'string' || !c.id) problems.push('caso sin id');
    else {
      const key = `${c.flow}::${c.id}`;
      if (seen.has(key)) problems.push(`caso duplicado ${key}`);
      seen.add(key);
    }
    if (typeof c?.flow !== 'string' || !c.flow) problems.push(`caso ${c?.id ?? '?'} sin flujo`);
    if (typeof c?.run !== 'function') problems.push(`caso ${c?.id ?? '?'} sin run()`);
    if (c?.timeoutMs !== undefined && (!Number.isFinite(c.timeoutMs) || c.timeoutMs <= 0)) {
      problems.push(`caso ${c?.id ?? '?'} con timeoutMs inválido`);
    }
  }
  return problems;
}

/** Mata el proceso y todo su árbol: grupo en POSIX, taskkill /T en Windows. */
function killTree(child, signal) {
  if (process.platform === 'win32') {
    // taskkill /T no encuentra a los huérfanos si su padre ya salió.
    const roots = child.exitCode === null && child.signalCode === null
      ? [child.pid] : windowsChildren(child.pid) ?? [];
    for (const pid of roots) {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore', windowsHide: true, timeout: 3000,
      });
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // ya estaba muerto
    }
  }
}

/** ¿Queda algo vivo del árbol del hijo? POSIX: el grupo. Windows: hijos por WMI. */
function treeAlive(pid) {
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, 0);
      return true;
    } catch (e) {
      return e?.code === 'EPERM';
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code !== 'ESRCH') return true;
  }
  const children = windowsChildren(pid);
  return children === null || children.length > 0;
}

// WMI conserva el padre incluso cuando ya se ha cerrado. No recorremos
// cadenas de PID reciclados ni arrancamos PowerShell en cada sondeo.
function windowsChildren(pid) {
  const script = fileURLToPath(new URL('./windows-children.js', import.meta.url));
  const result = spawnSync('cscript.exe', ['//E:JScript', '//nologo', script, String(pid)], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
  if (result.error || result.status !== 0) return null;
  const ids = result.stdout.trim().split(/\s+/).filter(Boolean).map(Number);
  return ids.every((id) => Number.isSafeInteger(id) && id > 0) ? ids : null;
}

/** Llama cb(true) cuando el árbol muere o cb(false) si se llega al deadline antes. */
function pollUntilDead(pid, deadlineMs, cb) {
  const check = () => {
    if (!treeAlive(pid)) return cb(true);
    if (Date.now() >= deadlineMs) return cb(false);
    setTimeout(check, POLL_MS);
  };
  check();
}

/**
 * Una repetición en su hijo. Resuelve siempre (nunca rechaza) y solo cuando el árbol
 * está muerto: mientras algo del grupo viva, la batería no avanza y no hay solape.
 */
function runOneChild(modulePath, c, run, repeats, opts) {
  const timeoutMs = c.timeoutMs ?? opts.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const graceMs = opts.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const leakGraceMs = opts.leakGraceMs ?? DEFAULT_LEAK_GRACE_MS;
  const started = performance.now();
  const elapsed = () => Math.max(0, Math.round(performance.now() - started));
  const resultPath = join(
    tmpdir(),
    `pa-e2e-${process.pid}-${c.flow}-${c.id}-${run}-${Math.random().toString(36).slice(2)}.json`.replace(
      /[^\w.-]+/g,
      '_',
    ),
  );
  return new Promise((resolvePromise) => {
    let child;
    try {
      child = spawn(
        process.execPath,
        [
          CHILD,
          '--module',
          modulePath,
          '--case',
          `${c.flow}::${c.id}`,
          '--run',
          String(run),
          '--repeats',
          String(repeats),
          '--result',
          resultPath,
        ],
        {
          detached: process.platform !== 'win32',
          stdio: process.platform === 'win32' ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
          env: process.env,
        },
      );
    } catch (err) {
      resolvePromise({
        flow: c.flow,
        caseId: c.id,
        run,
        ok: false,
        ms: elapsed(),
        error: `no pude lanzar el caso: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
    let out = '';
    let err = '';
    let settled = false;
    let timedOut = false;
    const timers = new Set();
    const later = (fn, ms) => {
      const t = setTimeout(() => {
        timers.delete(t);
        fn();
      }, ms);
      timers.add(t);
    };
    const finish = (r) => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      rmSync(resultPath, { force: true });
      rmSync(`${resultPath}.ready`, { force: true });
      resolvePromise(r);
    };
    const timeoutResult = () => ({
      flow: c.flow,
      caseId: c.id,
      run,
      ok: false,
      ms: elapsed(),
      error: `el caso superó ${timeoutMs} ms`,
    });
    const onTimeout = async () => {
      timedOut = true;
      if (process.platform === 'win32' && child.connected) {
        child.send('terminate', () => {});
        await new Promise((resolve) => setTimeout(resolve, Math.min(150, graceMs)));
      }
      killTree(child, 'SIGTERM');
      // El close del hijo directo NO basta: el resultado solo se declara con el
      // grupo muerto; si algo sigue vivo tras el margen, cae el SIGKILL de rescate.
      pollUntilDead(child.pid, Date.now() + graceMs, (dead) => {
        if (dead) return finish(timeoutResult());
        killTree(child, 'SIGKILL');
        pollUntilDead(child.pid, Date.now() + UNKILLABLE_MS, (dead2) => {
          finish(
            dead2
              ? timeoutResult()
              : {
                  ...timeoutResult(),
                  error: `el caso superó ${timeoutMs} ms y su árbol no murió ni con SIGKILL (pid ${child.pid})`,
                },
          );
        });
      });
    };
    // El reloj del caso arranca cuando el hijo dice «listo» (child.mjs escribe
    // <result>.ready justo antes de run()); si ni arranca en el margen, se
    // mata igual y el error lo dice.
    const readyPath = `${resultPath}.ready`;
    const startupDeadline = Date.now() + Math.max(timeoutMs, STARTUP_GRACE_MS);
    const waitReady = () => {
      if (settled || timedOut) return;
      if (existsSync(readyPath)) {
        rmSync(readyPath, { force: true });
        later(onTimeout, timeoutMs);
        return;
      }
      if (Date.now() >= startupDeadline) {
        timedOut = true;
        killTree(child, 'SIGKILL');
        pollUntilDead(child.pid, Date.now() + UNKILLABLE_MS, () =>
          finish({
            flow: c.flow,
            caseId: c.id,
            run,
            ok: false,
            ms: elapsed(),
            error: `el proceso del caso no arrancó en ${STARTUP_GRACE_MS} ms`,
          }),
        );
        return;
      }
      later(waitReady, 10);
    };
    waitReady();
    // stdout/stderr no se parsean (el resultado va por fichero): se drenan para que
    // un caso hablador no se ahogue en el pipe y se guarda el rabo como diagnóstico.
    child.stdout.on('data', (d) => {
      out = (out + d).slice(-2048);
    });
    child.stderr.on('data', (d) => {
      err = (err + d).slice(-2048);
    });
    child.on('error', (e) => {
      finish({
        flow: c.flow,
        caseId: c.id,
        run,
        ok: false,
        ms: elapsed(),
        error: `no pude lanzar el caso: ${e.message}`,
      });
    });
    child.on('close', (code) => {
      if (timedOut) return; // el resultado lo declara la espera del grupo muerto
      const base = { flow: c.flow, caseId: c.id, run };
      let r;
      if (existsSync(resultPath)) {
        try {
          const parsed = JSON.parse(readFileSync(resultPath, 'utf8'));
          const timing = timingSamples(parsed.timing);
          r = {
            ...base,
            ok: Boolean(parsed.ok),
            ms: Number.isFinite(Number(parsed.ms)) ? Math.max(0, Number(parsed.ms)) : elapsed(),
            ...(parsed.error ? { error: String(parsed.error) } : {}),
            ...(timing.length ? { timing } : {}),
          };
        } catch {
          r = {
            ...base,
            ok: false,
            ms: elapsed(),
            error: 'el fichero de resultado no se pudo leer',
          };
        }
      } else {
        const tail = (err.trim().split('\n').pop() || out.trim().split('\n').pop()) ?? '';
        r = {
          ...base,
          ok: false,
          ms: elapsed(),
          error: `el proceso del caso terminó sin resultado (exit ${code ?? '?'})${tail ? `: ${tail.slice(0, 300)}` : ''}`,
        };
      }
      // Fuga: el hijo cerró pero su grupo sigue vivo (daemons olvidados...). No es un
      // éxito: se les da un margen corto, se matan y el caso se declara fallado.
      pollUntilDead(child.pid, Date.now() + leakGraceMs, (dead) => {
        if (dead) return finish(r);
        killTree(child, 'SIGKILL');
        finish({
          ...r,
          ok: false,
          error: `dejó procesos vivos al terminar (grupo de pid ${child.pid})${r.error ? `; además: ${r.error}` : ''}`,
        });
      });
    });
  });
}

/**
 * @param {string} modulePath ruta absoluta del módulo de la batería (se re-importa en cada hijo)
 * @param {Array} cases casos ya importados y validados por el padre (metadatos: id, flow, timeoutMs)
 * @param {{repeats?: number, defaultTimeoutMs?: number, killGraceMs?: number, leakGraceMs?: number,
 *          only?: (c: object) => boolean, onResult?: (r: object) => void}} [opts]
 */
export async function runBattery(modulePath, cases, opts = {}) {
  const repeats = Math.max(1, Math.floor(opts.repeats ?? 3));
  const results = [];
  for (const c of cases) {
    if (opts.only && !opts.only(c)) continue;
    for (let run = 1; run <= repeats; run++) {
      const r = await runOneChild(modulePath, c, run, repeats, opts);
      results.push(r);
      opts.onResult?.(r);
    }
  }
  return results;
}
