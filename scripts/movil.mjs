import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const PUENTE_URL_DEFECTO = 'http://127.0.0.1:8790';
const CLAVES_ENV_LANZADOR = ['PA_MOVIL_PUENTE_TOKEN', 'STARDIVE_IPHONE', 'ANDROID_SERIAL', 'ADB'];
const CLAVES_ENV_DIAGNOSTICO = ['PA_MOVIL_PUENTE', 'PA_MOVIL_PUENTE_URL', ...CLAVES_ENV_LANZADOR];

function cargarEnv(claves, opts = {}) {
  const envPath = opts.envPath ?? '.env';
  const env = { ...(opts.baseEnv ?? process.env) };
  try {
    const local = parseEnv(readFileSync(envPath, 'utf8'));
    for (const key of claves) {
      if (!env[key] && local[key]) {
        env[key] = local[key];
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  return env;
}

function resolverUrlPuente(raw) {
  const limpio = (raw ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+(:\d+)?$/.test(limpio) ? limpio : PUENTE_URL_DEFECTO;
}

function ejecutarSonda(comando, args, timeoutMs = 2000) {
  const res = spawnSync(comando, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
  });
  const salida = [res.stdout, res.stderr]
    .filter((s) => typeof s === 'string' && s.trim().length > 0)
    .join(' ')
    .trim();
  return { res, salida };
}

function sondarPython() {
  const intentos =
    process.platform === 'win32'
      ? [
          ['python', ['--version']],
          ['py', ['-3', '--version']],
        ]
      : [
          ['python3', ['--version']],
          ['python', ['--version']],
        ];
  for (const [cmd, args] of intentos) {
    const { res, salida } = ejecutarSonda(cmd, args);
    if (!res.error && res.status === 0) {
      return `python: ${salida || cmd}`;
    }
  }
  return process.platform === 'win32'
    ? 'python: no disponible (probado python y py -3)'
    : 'python: no disponible';
}

function sondarAdb(env) {
  let adbCmd = env.ADB?.trim() || 'adb';
  if (process.platform === 'win32' && adbCmd === 'adb' && env.LOCALAPPDATA) {
    const localAdb = join(
      env.LOCALAPPDATA,
      'Asistenta',
      'platform-tools-mobile',
      'platform-tools',
      'adb.exe',
    );
    if (existsSync(localAdb)) adbCmd = localAdb;
  }
  const { res, salida } = ejecutarSonda(adbCmd, ['devices']);
  if (res.error?.code === 'ENOENT') return 'adb: no encontrado en PATH';
  if (res.error) return `adb: error (${res.error.message})`;
  if (res.status !== 0) return `adb: fallo (${salida || `exit ${res.status}`})`;
  const dispositivos = salida
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim())
    .filter(Boolean);
  return `adb: OK (${dispositivos.length} dispositivo(s))`;
}

function sondarIctrl() {
  const { res, salida } = ejecutarSonda('ictrl', ['--version']);
  if (res.error?.code === 'ENOENT') return 'ictrl: no encontrado en PATH';
  if (res.error) return `ictrl: error (${res.error.message})`;
  if (res.status !== 0) return `ictrl: fallo (${salida || `exit ${res.status}`})`;
  return `ictrl: ${salida || 'disponible'}`;
}

export async function diagnosticarStardive(opts = {}) {
  const log = opts.log ?? ((linea) => console.log(linea));
  const errorLog = opts.errorLog ?? ((linea) => console.error(linea));
  const env = cargarEnv(CLAVES_ENV_DIAGNOSTICO, {
    envPath: opts.envPath ?? '.env',
    baseEnv: opts.env ?? process.env,
  });
  const token = (env.PA_MOVIL_PUENTE_TOKEN ?? '').trim();
  const url = resolverUrlPuente(opts.url ?? env.PA_MOVIL_PUENTE_URL);

  log(`Diagnóstico Stardive (${url})`);
  log(
    `PA_MOVIL_PUENTE: ${
      env.PA_MOVIL_PUENTE === '1'
        ? '1 (activo)'
        : env.PA_MOVIL_PUENTE
          ? `${env.PA_MOVIL_PUENTE} (inactivo; requiere 1)`
          : 'FALTA (requiere 1)'
    }`,
  );
  log(`PA_MOVIL_PUENTE_TOKEN: ${token ? 'configurado' : 'FALTA'}`);
  log(`PA_MOVIL_PUENTE_URL: ${url}`);
  log(`STARDIVE_IPHONE: ${env.STARDIVE_IPHONE?.trim() || 'no configurado'}`);
  log(`ANDROID_SERIAL: ${env.ANDROID_SERIAL?.trim() || 'no configurado'}`);
  log(`ADB: ${env.ADB?.trim() || 'adb (PATH por defecto)'}`);

  if (opts.probeTools !== false) {
    log(sondarPython());
    log(sondarAdb(env));
    if (env.STARDIVE_IPHONE?.trim()) {
      log(sondarIctrl());
    }
  }

  const fetchFn = opts.fetch ?? globalThis.fetch;
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  let res;
  try {
    res = await fetchFn(`${url}/health`, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(2500),
    });
  } catch {
    const error = `Puente Stardive (/health): no responde en ${url}; arranca con: npm run movil`;
    errorLog(error);
    return { ok: false, exitCode: 1, url, tokenConfigurado: Boolean(token), error };
  }

  if (res.status === 401 || res.status === 403) {
    const error = `Puente Stardive (/health): HTTP ${res.status} — token distinto entre .env y puente.`;
    errorLog(error);
    return {
      ok: false,
      exitCode: 1,
      url,
      tokenConfigurado: Boolean(token),
      status: res.status,
      error,
    };
  }

  if (res.status !== 200) {
    const error = `Puente Stardive (/health): HTTP ${res.status}.`;
    errorLog(error);
    return {
      ok: false,
      exitCode: 1,
      url,
      tokenConfigurado: Boolean(token),
      status: res.status,
      error,
    };
  }

  let data;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!data || typeof data !== 'object' || data.ok !== true) {
    const error = 'Puente Stardive (/health): respuesta JSON inválida.';
    errorLog(error);
    return {
      ok: false,
      exitCode: 1,
      url,
      tokenConfigurado: Boolean(token),
      status: 200,
      error,
    };
  }

  const backends = Array.isArray(data.backends) ? data.backends : [];
  const ocupado = data.ocupado && typeof data.ocupado === 'object' ? data.ocupado : {};
  const ocupadoEntries = Object.entries(ocupado).map(([k, v]) => `${k}=${v ? 'ocupado' : 'libre'}`);
  log('Puente Stardive (/health): OK');
  log(`Backends: ${backends.length ? backends.join(', ') : 'ninguno'}`);
  log(`Ocupado: ${ocupadoEntries.length ? ocupadoEntries.join(', ') : 'ninguno'}`);

  return {
    ok: true,
    exitCode: 0,
    url,
    tokenConfigurado: Boolean(token),
    status: 200,
    salud: { ok: true, backends, ocupado },
  };
}

function lanzar(comando, args, permitirReintentoPy, env, puenteArgs) {
  const child = spawn(comando, args, { stdio: 'inherit', env });
  child.on('error', (error) => {
    if (permitirReintentoPy && error?.code === 'ENOENT') {
      lanzar('py', ['-3', ...puenteArgs], false, env, puenteArgs);
      return;
    }
    console.error(
      process.platform === 'win32'
        ? 'No se pudo iniciar Python 3.10+ (probado python y py -3). Revisa la instalación de Python.'
        : 'No se pudo iniciar Python 3.10+. Revisa el PATH.',
    );
    process.exitCode = 1;
  });
  child.on('exit', (code) => {
    process.exitCode = code ?? 1;
  });
}

function leerFlagValor(args, nombre) {
  const prefijo = `${nombre}=`;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg.startsWith(prefijo)) return arg.slice(prefijo.length);
    if (arg === nombre && i + 1 < args.length) return args[i + 1];
  }
  return undefined;
}

const esEntradaDirecta =
  Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (esEntradaDirecta) {
  const args = process.argv.slice(2);
  if (args.includes('--salud') || args.includes('--doctor')) {
    const resultado = await diagnosticarStardive({
      url: leerFlagValor(args, '--url'),
      envPath: leerFlagValor(args, '--env'),
      probeTools: !args.includes('--no-tools'),
    });
    process.exitCode = resultado.exitCode;
  } else {
    const env = cargarEnv(CLAVES_ENV_LANZADOR);
    const puenteArgs = ['-X', 'utf8', 'deploy/stardive/windows/puente.py', ...args];
    lanzar(
      process.platform === 'win32' ? 'python' : 'python3',
      puenteArgs,
      process.platform === 'win32',
      env,
      puenteArgs,
    );
  }
}
