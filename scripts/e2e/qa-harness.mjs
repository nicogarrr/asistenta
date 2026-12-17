/**
 * Harness para la batería E2E del canal QA: arranca el daemon REAL (serve) con el
 * canal de ficheros (PA_QA_CHANNEL=1), un modelo falso local (fakellm) y estado
 * temporal aislado, como scripts/qa-daemon/run.sh pero desde JS y por caso.
 *
 * - Entrada: dist/cli.js si existe (PC de Nico: tras `npm run build`); si no, las
 *   fuentes con tsx (desarrollo). PA_E2E_ENTRY=dist|src lo fuerza.
 * - El estado vive en un directorio temporal por caso (umask seguro: el daemon
 *   rechaza un state dir con permisos abiertos) y se borra al parar si el caso pasó;
 *   si falló se conserva y el error lo nombra (artefactos para depurar).
 * - Los procesos quedan registrados y se matan en SIGTERM/SIGINT/exit del proceso
 *   que corre el caso (el runner los manda cuando un caso se pasa de tiempo).
 *
 * Nada sale a Telegram ni a un proveedor real: preload.mjs deja grammy sin red y
 * fakellm sirve la API de chat completions en 127.0.0.1.
 */

import { spawn } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { argsFuentesTs } from './node-ts.mjs';
import { collectQaTiming } from './timing-results.mjs';

export const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const FAKELLM = join(REPO, 'scripts', 'qa-daemon', 'fakellm.mjs');
const PRELOAD = join(REPO, 'scripts', 'qa-daemon', 'preload.mjs');
// `--import` exige una URL: con una ruta Windows (C:\...) Node falla con
// ERR_UNSUPPORTED_ESM_URL_SCHEME y la batería entera queda 0/20. El entry point
// (dist/cli.js o src/cli.ts) va como argumento posicional y ahí sí vale la ruta.
const PRELOAD_URL = pathToFileURL(PRELOAD).href;

/** Procesos vivos lanzados por el harness en ESTE proceso; se recogen al salir. */
const vivos = new Set();
let hooksPuestos = false;
function registraHooks() {
  if (hooksPuestos) return;
  hooksPuestos = true;
  const mata = () => {
    for (const p of vivos) {
      try {
        p.kill('SIGKILL');
      } catch {
        // ya muerto
      }
    }
  };
  process.on('exit', mata);
  process.on('SIGTERM', () => {
    mata();
    process.exit(143);
  });
  process.on('SIGINT', () => {
    mata();
    process.exit(130);
  });
}

function entryArgs() {
  const forced = process.env.PA_E2E_ENTRY?.trim();
  const useDist = forced ? forced === 'dist' : existsSync(join(REPO, 'dist', 'cli.js'));
  return useDist
    ? ['--import', PRELOAD_URL, join(REPO, 'dist', 'cli.js'), 'serve']
    : [...argsFuentesTs(REPO), '--import', PRELOAD_URL, join(REPO, 'src', 'cli.ts'), 'serve'];
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

function leeJsonl(file, desdeByte = 0) {
  if (!existsSync(file)) return [];
  // desdeByte es un offset en BYTES (statSync.size): cortar el buffer y decodificar
  // después; cortar el string UTF-8 descuadra en cuanto hay un acento.
  return readFileSync(file)
    .subarray(desdeByte)
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return { kind: 'mal-formada', raw: l };
      }
    });
}

// N2 en modo guion no hereda llaves, rutas de proveedor, proxies, precargas de
// Node ni ajustes de modelos del proceso que invoca la batería. Conserva solo
// lo necesario para localizar ejecutables, temporales y el entorno de Windows.
const OFFLINE_HOST_KEYS = new Set([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'SYSTEMDRIVE',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'DISPLAY',
  'WAYLAND_DISPLAY',
]);
const OFFLINE_FIXTURE_KEYS = new Set([
  'PA_SECRET_SITE_127_0_0_1_USERNAME',
  'PA_SECRET_SITE_127_0_0_1_PASSWORD',
]);

export function offlineHarnessEnv(host, fixtures) {
  const env = Object.fromEntries(
    Object.entries(host).filter(([key]) => OFFLINE_HOST_KEYS.has(key.toUpperCase())),
  );
  for (const [key, value] of Object.entries(fixtures ?? {})) {
    if (!OFFLINE_FIXTURE_KEYS.has(key)) {
      throw new Error('La validación N2 guionizada solo admite las claves del fixture local.');
    }
    env[key] = value;
  }
  return env;
}

export function assertOfflineCheckout(root) {
  // El CLI lee .env desde cwd y el directorio de instalación. Ambos apuntan
  // aquí en los modos src y dist del harness. No se lee ni copia el archivo.
  if (existsSync(join(root, '.env'))) {
    throw new Error('La validación N2 guionizada requiere un checkout sin .env.');
  }
}

/** Entorno final que se entrega al proceso del daemon, sin iniciar ningún hijo. */
export function buildQaDaemonEnv(host, { real, isolated, fixtures, stateDir, home, port }) {
  return {
    ...(isolated ? offlineHarnessEnv(host, fixtures) : host),
    PA_STATE_DIR: stateDir,
    PA_QA_CHANNEL: '1',
    PA_QA_OWNER_DM: '1',
    PA_VAULT_BACKEND: 'portable',
    PA_DESKTOP: '0',
    PA_WEB_PORT: '0',
    TZ: 'Europe/Madrid',
    PA_SECRET_TELEGRAM_BOTTOKEN: '123456:fake-token-never-used',
    PA_SECRET_TELEGRAM_ALLOWEDUSERIDS: '4242',
    PA_SECRET_TELEGRAM_OWNERID: '4242',
    PA_SECRET_PROVIDER_APIKEY: 'fake',
    PA_API_KEY: 'fake',
    PA_PROVIDER_PRESET: 'openrouter',
    // Con modelo real el endpoint y el modelo llegan por opts.env; sin él, fakellm.
    ...(real ? {} : { PA_BASE_URL: `http://127.0.0.1:${port}/v1`, PA_MODEL: 'test/model' }),
    HOME: home,
    // La cache de modelos (whisper del STT) se comparte entre casos de la máquina:
    // una descarga la primera vez y la batería no depende de la red después.
    HF_HOME: isolated
      ? join(home, 'hf-cache')
      : (host.HF_HOME ?? join(tmpdir(), 'pa-e2e-hf-cache')),
    ...(isolated
      ? {
          PA_SEMANTIC_RECALL: '0',
          PA_MEMORY_CONSOLIDATE: '0',
          PA_VOZ_PRECALENTAR: '0', // Whisper y TTS diferidos en el arranque.
          PA_TTS_LOCAL: 'off', // También la precarga inmediata, incluso en Windows.
        }
      : (fixtures ?? {})),
  };
}

/**
 * Arranca daemon + fakellm. Devuelve el manejador del caso:
 * { workDir, stateDir, say, waitOutbox, outbox, dbRoutines, stop }.
 *
 * Con `opts.modeloReal` NO hay fakellm ni guion: el daemon habla con un modelo de
 * verdad (PA_BASE_URL/PA_MODEL llegan por opts.env; la clave por el entorno, p. ej.
 * OPENCODE_GO_API_KEY). Es la vía de la batería agente-independiente (N2): el caso
 * guioniza el entorno y afirma resultados, nunca la conversación. En ese modo el
 * daemon tarda lo que tarde el modelo: sube los timeouts de arranque y de outbox.
 */
export async function startQaDaemon(opts = {}) {
  const real = opts.modeloReal === true;
  const isolated = opts.offlineValidation === true;
  if (isolated && real)
    throw new Error('N2 no puede ejecutar un modelo real en validación offline.');
  if (isolated) assertOfflineCheckout(REPO);
  const fakeHostEnv = isolated ? offlineHarnessEnv(process.env) : process.env;
  registraHooks();
  const workDir = opts.workDir ?? mkdtempSync(join(tmpdir(), 'pa-e2e-qa-'));
  mkdirSync(workDir, { recursive: true });
  chmodSync(workDir, 0o700);
  const stateDir = join(workDir, 'state');
  mkdirSync(join(stateDir, 'qa'), { recursive: true });
  chmodSync(stateDir, 0o700);
  writeFileSync(join(stateDir, 'qa', 'SANDBOX'), '');
  const home = join(workDir, 'home');
  mkdirSync(home, { recursive: true });
  const scriptFile = join(workDir, 'script.json');
  writeFileSync(scriptFile, JSON.stringify(opts.script ?? []));
  // Índice del fakellm a cero: es un FICHERO (<script>.idx) para que setScript
  // pueda reiniciarlo, y un workDir reutilizado entre corridas traería el índice
  // viejo (el e2e largo se valida en piezas sobre el mismo workDir).
  writeFileSync(`${scriptFile}.idx`, '0');
  const requestsLog = join(workDir, 'requests.jsonl');
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const daemonEnv = buildQaDaemonEnv(process.env, {
    real,
    isolated,
    fixtures: opts.env,
    stateDir,
    home,
    port,
  });

  daemonEnv.PA_QA_TIMING = opts.timing === true ? '1' : '0';

  let fakellm = null;
  if (!real) {
    const fakellmLog = openSync(join(workDir, 'fakellm.log'), 'a');
    fakellm = spawn(process.execPath, [FAKELLM, String(port), scriptFile, requestsLog], {
      stdio: ['ignore', 'ignore', fakellmLog],
      env: fakeHostEnv,
    });
    closeSync(fakellmLog);
    vivos.add(fakellm);
    fakellm.on('close', () => vivos.delete(fakellm));
  }

  const daemonLog = openSync(join(workDir, 'daemon.log'), 'a');
  const daemon = spawn(process.execPath, entryArgs(), {
    cwd: REPO,
    stdio: ['ignore', daemonLog, daemonLog],
    // Grupo de procesos propio (POSIX): el daemon lanza hijos que sobreviven a su
    // SIGTERM (p. ej. el MCP stdio de vendor/tech-pay-spain) y el stop tiene que
    // llevarse el grupo entero; si no, el runner declara fuga aunque el caso pasara.
    detached: process.platform !== 'win32',
    env: daemonEnv,
  });
  closeSync(daemonLog);
  vivos.add(daemon);
  daemon.on('close', () => vivos.delete(daemon));

  const inbox = join(stateDir, 'qa', 'inbox.jsonl');
  const outbox = join(stateDir, 'qa', 'outbox.jsonl');
  const daemonLogPath = join(workDir, 'daemon.log');
  // Con workDir reutilizado (p. ej. recuerdo-tras-reinicio) el log y los buzones ya
  // traen contenido del arranque anterior. La espera de arranque y el outbox solo
  // miran lo escrito DESPUÉS de este spawn; si no, el harness resuelve al instante
  // con el "daemon ready" viejo y el say() llega antes de que el canal QA fije su
  // offset del inbox: el mensaje se salta y el caso muere por timeout.
  const logBase = existsSync(daemonLogPath) ? statSync(daemonLogPath).size : 0;
  const outboxBase = existsSync(outbox) ? statSync(outbox).size : 0;

  const logTail = () => {
    try {
      return readFileSync(daemonLogPath, 'utf8').trim().split('\n').slice(-8).join('\n');
    } catch {
      return '(sin daemon.log)';
    }
  };

  const bootListo = () => {
    try {
      return readFileSync(daemonLogPath)
        .subarray(logBase)
        .toString('utf8')
        .includes('daemon ready');
    } catch {
      return false;
    }
  };
  const t0 = Date.now();
  while (!bootListo()) {
    if (daemon.exitCode !== null) {
      throw new Error(`el daemon murió al arrancar (exit ${daemon.exitCode}):\n${logTail()}`);
    }
    if (Date.now() - t0 > (opts.bootTimeoutMs ?? 60_000)) {
      throw new Error(
        `el daemon no llegó a daemon ready en ${opts.bootTimeoutMs ?? 60_000} ms:\n${logTail()}`,
      );
    }
    await dormir(250);
  }
  await dormir(500);

  let parado = false;
  const api = {
    workDir,
    stateDir,
    /**
     * Reescribe el guion del fakellm DESPUÉS del daemon-ready: fakellm lo relee en
     * cada petición, así un guion con horas ("a las 12:03") se fija cuando el daemon
     * ya corre y no antes del arranque (un arranque lento dejaba la hora por debajo
     * del mínimo de reminder.create y la rutina no se creaba).
     */
    setScript(script) {
      writeFileSync(scriptFile, JSON.stringify(script ?? []));
      // Reinicia el índice del fakellm: el guion nuevo se consume desde su primera
      // entrada, no desde donde quedara el anterior. Llamar sin llamadas LLM en
      // vuelo (uso actual: justo tras daemon-ready, antes de say()).
      writeFileSync(`${scriptFile}.idx`, '0');
    },
    /** Mete una línea en el buzón del canal QA. */
    say(caseName, text, extra = {}) {
      appendFileSync(inbox, `${JSON.stringify({ case: caseName, text, ...extra })}\n`);
    },
    /** Registros del outbox hasta ahora (parseados). */
    outbox() {
      return leeJsonl(outbox, outboxBase);
    },
    /** Espera un registro del outbox que cumpla el predicado o lanza con contexto. */
    async waitOutbox(pred, timeoutMs = 60_000, que = 'un registro del outbox') {
      const t1 = Date.now();
      for (;;) {
        const hit = api.outbox().find(pred);
        if (hit) return hit;
        if (daemon.exitCode !== null) {
          throw new Error(
            `el daemon murió esperando ${que} (exit ${daemon.exitCode}):\n${logTail()}`,
          );
        }
        if (Date.now() - t1 > timeoutMs) {
          const vistos = api
            .outbox()
            .map((r) => `${r.kind}:${String(r.text ?? r.question ?? '').slice(0, 80)}`)
            .join(' | ');
          throw new Error(
            `no llegó ${que} en ${timeoutMs} ms. Outbox: ${vistos || '(vacío)'}\n${logTail()}`,
          );
        }
        await dormir(250);
      }
    },
    /** Filas de la tabla de rutinas de agent.db (como objetos). */
    dbRoutines() {
      const dbPath = join(stateDir, 'agent.db');
      if (!existsSync(dbPath)) return [];
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const tables = db
          .prepare("select name from sqlite_master where type='table'")
          .all()
          .map((x) => x.name);
        const t = tables.find((n) => /routine/i.test(n));
        return t ? db.prepare(`select * from ${t}`).all() : [];
      } finally {
        db.close();
      }
    },
    /** Para daemon y fakellm. remove=false conserva el estado (caso de reinicio). */
    async stop({ remove = true } = {}) {
      if (parado) return;
      parado = true;
      // Al daemon se le manda la señal al GRUPO (lleva detached propio): mueren él y
      // sus hijos (MCP stdio y demás). En Windows taskkill /T /F es la forma directa.
      const mataDaemon = (signal) => {
        if (daemon.exitCode !== null) return;
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(daemon.pid), '/T', '/F'], { stdio: 'ignore' });
          return;
        }
        try {
          process.kill(-daemon.pid, signal);
        } catch {
          try {
            daemon.kill(signal);
          } catch {
            // ya estaba muerto
          }
        }
      };
      mataDaemon('SIGTERM');
      if (fakellm && fakellm.exitCode === null) fakellm.kill('SIGTERM');
      const t2 = Date.now();
      while (Date.now() - t2 < 5_000) {
        const todosMuertos = [daemon, fakellm].filter(Boolean).every((p) => p.exitCode !== null);
        if (todosMuertos) break;
        await dormir(100);
      }
      mataDaemon('SIGKILL');
      if (fakellm && fakellm.exitCode === null) fakellm.kill('SIGKILL');
      if (opts.timing === true) collectQaTiming(leeJsonl(daemonLogPath, logBase));
      if (remove) rmSync(workDir, { recursive: true, force: true });
    },
  };
  return api;
}

/** Formatea un Date como YYYY-MM-DDTHH:MM en Europe/Madrid (lo que pide reminder.create). */
export function horaMadrid(date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('es-ES', {
      timeZone: 'Europe/Madrid',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}
