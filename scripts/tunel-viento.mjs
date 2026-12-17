/**
 * Orquesta el corpus sintético existente: sin npm install, proveedores,
 * micrófono ni dispositivos. Stardive solo abre 127.0.0.1 con el puente mock.
 * node scripts/tunel-viento.mjs --help
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const PREFIJO = 'PA_TUNEL_RESULTADO ';
const LIMITE_SALIDA = 256 * 1024;
export const BANCOS = Object.freeze([
  {
    id: 'turno',
    archivo: 'qa/bench-agente.ts',
    filas: [['sensibles', 'simples', 'compuestas', 'escalado', 'verificacion']],
  },
  {
    id: 'proactividad',
    archivo: 'qa/bench-personal.mjs',
    filas: [['samples', 'marcas', 'bloqueo', 'ventana']],
  },
  {
    id: 'memoria',
    archivo: 'qa/bench-memoria-vigente.ts',
    filas: Array.from({ length: 4 }, () => ['porTema', 'expected', 'n', 'p50_ms', 'p95_ms']),
  },
  {
    id: 'voz',
    archivo: 'qa/bench-voz-interrupcion.ts',
    filas: [
      ['n', 'completas', 'denegadasSinGesto', 'pcmFinVozASttMs', 'paredLocalDesdeSttSimuladoMs'],
    ],
  },
  {
    id: 'stardive',
    archivo: 'qa/bench-stardive.ts',
    python: true,
    filas: [['rpc_ms', 'ciclo_5_rpc_ms'], ['gestos_extra']],
  },
]);

const USO = [
  'node scripts/tunel-viento.mjs [--solo=turno,proactividad,memoria,voz,stardive] [--sha=<commit>]',
  'Salida JSON. Códigos: 0 = pasaron los pedidos; 1 = fallo; 2 = error de uso; 3 = faltó ejecutar algún banco.',
  'Documentación: docs/tunel-viento.md',
].join('\n');

export function leerArgumentos(args) {
  let solo = null;
  let sha = null;
  for (const arg of args) {
    if (arg === '--help' || arg === '-h') return { ayuda: true };
    if (arg.startsWith('--solo=') && !solo) {
      solo = arg.slice('--solo='.length).split(',');
      if (
        new Set(solo).size !== solo.length ||
        solo.some((id) => !BANCOS.some((b) => b.id === id))
      ) {
        throw new Error('--solo requiere bancos válidos sin repetir');
      }
    } else if (arg.startsWith('--sha=') && !sha) {
      sha = arg.slice('--sha='.length).toLowerCase();
      if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('--sha requiere el SHA completo');
    } else {
      throw new Error('Argumento desconocido o repetido');
    }
  }
  return { solo, sha };
}

export function entornoAislado(base, carpeta) {
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'PATHEXT']) {
    const found = Object.keys(base).find((k) => k.toLowerCase() === key.toLowerCase());
    if (found && typeof base[found] === 'string') env[key] = base[found];
  }
  return {
    ...env,
    HOME: carpeta,
    USERPROFILE: carpeta,
    APPDATA: carpeta,
    LOCALAPPDATA: carpeta,
    XDG_CONFIG_HOME: carpeta,
    XDG_CACHE_HOME: carpeta,
    XDG_DATA_HOME: carpeta,
    XDG_STATE_HOME: carpeta,
    TMPDIR: carpeta,
    TMP: carpeta,
    TEMP: carpeta,
    PA_STATE_DIR: join(carpeta, 'estado'),
    PA_OBSIDIAN_VAULT: '',
    PA_LOG_LEVEL: 'error',
    PA_LOG_CONSOLE: 'off',
    TZ: 'UTC',
    NO_COLOR: '1',
  };
}

/** No shell. En un timeout solo se corta el árbol del subproceso que acabamos de lanzar. */
export function lanzarProceso(archivo, args, { cwd, env, timeout }) {
  return new Promise((terminado) => {
    const windows = process.platform === 'win32';
    const child = spawn(archivo, args, {
      cwd,
      env,
      detached: !windows,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let error = null;
    let recibidos = 0;
    const cortar = (motivo) => {
      if (error) return;
      error = motivo;
      if (!child.pid) return;
      if (windows) {
        const taskkill = join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
        spawnSync(taskkill, ['/pid', String(child.pid), '/t', '/f'], {
          env,
          timeout: 3000,
          windowsHide: true,
          stdio: 'ignore',
        });
        child.kill();
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    };
    const reloj = setTimeout(() => cortar('tiempo agotado'), timeout);
    const guardar = (chunk, err) => {
      if (error) return;
      recibidos += chunk.length;
      if (recibidos > LIMITE_SALIDA) {
        cortar('salida demasiado grande');
        return;
      }
      if (err) stderr += chunk;
      else stdout += chunk;
    };
    child.stdout.setEncoding('utf8').on('data', (chunk) => guardar(chunk, false));
    child.stderr.setEncoding('utf8').on('data', (chunk) => guardar(chunk, true));
    child.once('error', (e) => {
      error ??= e.code ?? 'no pudo arrancar';
    });
    child.once('close', (status, signal) => {
      clearTimeout(reloj);
      terminado({ status, signal, error, stdout, stderr });
    });
  });
}

function parsearFilas(stdout, banco) {
  const lines = stdout.split(/\r?\n/).filter((r) => r.startsWith(PREFIJO));
  if (lines.length !== banco.filas.length) return null;
  const filas = [];
  for (let i = 0; i < lines.length; i++) {
    let row;
    try {
      row = JSON.parse(lines[i].slice(PREFIJO.length));
    } catch {
      return null;
    }
    const claves = banco.filas[i];
    if (!row || typeof row !== 'object' || claves.some((key) => !Object.hasOwn(row, key))) {
      return null;
    }
    filas.push(row);
  }
  return medidasValidas(banco.id, filas) ? filas : null;
}

function ordenValidado(fila, baja = 'p50', alta = 'p95') {
  const a = fila?.[baja];
  const b = fila?.[alta];
  const numeroMedido = (n) =>
    typeof n === 'number' || (typeof n === 'string' && /^\d+(?:\.\d+)?$/.test(n));
  return (
    numeroMedido(a) &&
    numeroMedido(b) &&
    Number.isFinite(Number(a)) &&
    Number.isFinite(Number(b)) &&
    Number(a) >= 0 &&
    Number(a) <= Number(b)
  );
}

function esPositivo(n) {
  return Number.isInteger(n) && n > 0;
}

function medidasValidas(id, filas) {
  const [r] = filas;
  switch (id) {
    case 'turno':
      return ['sensibles', 'simples', 'compuestas', 'escalado', 'verificacion'].every(
        (k) =>
          esPositivo(r[k]?.total) &&
          Number.isInteger(r[k].aciertos) &&
          r[k].aciertos >= 0 &&
          r[k].aciertos <= r[k].total &&
          Array.isArray(r[k].fallos),
      );
    case 'proactividad':
      return (
        esPositivo(r.samples) &&
        esPositivo(r.marcas) &&
        ordenValidado(r.ventana, 'medianaMs', 'p90Ms') &&
        ordenValidado(r.bloqueo, 'medianaMs', 'p90Ms')
      );
    case 'memoria':
      return filas.every(
        (f) =>
          typeof f.porTema === 'boolean' &&
          esPositivo(f.expected) &&
          esPositivo(f.n) &&
          ordenValidado(f, 'p50_ms', 'p95_ms'),
      );
    case 'voz':
      return (
        esPositivo(r.n) &&
        esPositivo(r.completas) &&
        r.completas <= r.n &&
        esPositivo(r.pcmFinVozASttMs?.n) &&
        ordenValidado(r.pcmFinVozASttMs) &&
        ['decision', 'primeraTool', 'verifica', 'primerAudioSimulado'].every((k) =>
          ordenValidado(r.paredLocalDesdeSttSimuladoMs?.[k]),
        )
      );
    case 'stardive':
      return (
        esPositivo(r.rpc_ms?.n) &&
        ordenValidado(r.rpc_ms) &&
        esPositivo(r.ciclo_5_rpc_ms?.n) &&
        ordenValidado(r.ciclo_5_rpc_ms)
      );
    default:
      return false;
  }
}

export async function correrTunel(
  { solo = null, sha = null } = {},
  {
    raiz = RAIZ,
    lanzar = lanzarProceso,
    existe = existsSync,
    envBase = process.env,
    node = process.versions.node,
    plataforma = process.platform,
    ahora = () => performance.now(),
  } = {},
) {
  const temporal = mkdtempSync(join(tmpdir(), 'pa-tunel-'));
  const ejecutados = [];
  try {
    const env = entornoAislado(envBase, temporal);
    const call = (cmd, args, timeout = 5000, e = env) =>
      lanzar(cmd, args, { cwd: raiz, env: e, timeout });
    const git = await call('git', ['rev-parse', '--verify', 'HEAD']);
    const gitSha =
      git.status === 0 && /^[a-f0-9]{40}$/.test(git.stdout?.trim()) ? git.stdout.trim() : null;
    if (gitSha && sha && gitSha !== sha) throw new Error('--sha no coincide con el HEAD local');
    const status = gitSha
      ? await call('git', [
          '-c',
          'core.fsmonitor=false',
          '--no-optional-locks',
          'status',
          '--porcelain',
          '--untracked-files=no',
        ])
      : null;
    const node24 = Number(node.split('.')[0]) >= 24;
    const tsx = existe(join(raiz, 'node_modules', 'tsx', 'package.json'));
    for (const banco of BANCOS) {
      const pedido = !solo || solo.includes(banco.id);
      const datos = { id: banco.id, archivo: banco.archivo, pedido };
      let omitir = !pedido
        ? 'fuera de --solo'
        : !node24
          ? 'se necesita Node 24 o posterior'
          : !tsx
            ? 'tsx local no instalado; no se instala nada'
            : !existe(join(raiz, banco.archivo))
              ? 'el banco no existe en este checkout'
              : null;
      if (!omitir && banco.python) {
        const cmd = plataforma === 'win32' ? 'python' : 'python3';
        const python = await call(cmd, ['-I', '-B', '--version']);
        const version = /Python (\d+)\.(\d+)\.\d+/.exec(
          `${python.stdout ?? ''}\n${python.stderr ?? ''}`,
        );
        if (
          python.status !== 0 ||
          !version ||
          Number(version[1]) !== 3 ||
          Number(version[2]) < 10
        ) {
          omitir = 'falta Python 3.10+ para el puente mock';
        }
      }
      if (omitir) {
        ejecutados.push({ ...datos, estado: 'no-ejecutado', motivo: omitir });
        continue;
      }
      const carpeta = mkdtempSync(join(temporal, `${banco.id}-`));
      const inicio = ahora();
      let r;
      try {
        r = await call(
          process.execPath,
          ['--import', './scripts/tunel-viento-stdout.mjs', '--import', 'tsx', banco.archivo],
          60_000,
          entornoAislado(envBase, carpeta),
        );
      } catch {
        r = { error: 'no pudo arrancar el subproceso' };
      }
      const duracion_ms = Number(Math.max(0, ahora() - inicio).toFixed(3));
      const metricas = parsearFilas(r.stdout ?? '', banco);
      const motivo = r.error
        ? `subproceso: ${r.error}`
        : r.signal
          ? `interrumpido por ${r.signal}`
          : r.status !== 0
            ? `salió con código ${r.status}`
            : !metricas
              ? 'salida de métricas incompleta o inválida'
              : null;
      ejecutados.push({
        ...datos,
        estado: motivo ? 'fallo' : 'ok',
        duracion_ms,
        ...(motivo ? { motivo } : {}),
        ...(metricas ? { metricas } : {}),
      });
    }
    return {
      version: 1,
      sha: gitSha ?? sha,
      sha_origen: gitSha ? 'git' : sha ? 'declarado' : 'desconocido',
      cambios_rastreados: status?.status === 0 ? Boolean(status.stdout?.trim()) : null,
      node,
      plataforma,
      arquitectura: process.arch,
      semilla: null,
      corpus: 'casos sintéticos fijos; sin semilla configurable',
      estado: ejecutados.some((b) => b.estado === 'fallo')
        ? 'fallo'
        : ejecutados.every((b) => b.estado === 'ok')
          ? 'ok'
          : 'parcial',
      bancos: ejecutados,
    };
  } finally {
    rmSync(temporal, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

export function codigoSalida(informe) {
  if (informe.estado === 'fallo') return 1;
  return informe.bancos.some((b) => b.pedido && b.estado === 'no-ejecutado') ? 3 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const opciones = leerArgumentos(process.argv.slice(2));
    if (opciones.ayuda) console.log(USO);
    else {
      const informe = await correrTunel(opciones);
      console.log(JSON.stringify(informe, null, 2));
      process.exitCode = codigoSalida(informe);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'No se pudo preparar el túnel');
    process.exitCode = 2;
  }
}
