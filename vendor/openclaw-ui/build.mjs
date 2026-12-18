#!/usr/bin/env node
/**
 * Construye la Control UI vendorizada y deja el dist en
 * vendor/openclaw-ui/dist, que es lo que el servidor sirve en /app.
 *
 * Pasos: sync del SHA fijado (si falta) → pnpm install --frozen-lockfile
 * en el monorepo upstream → build oficial `node scripts/ui.js build` con
 * base /app/ → copia a dist, fuera sourcemaps y texto visible de marca.
 *
 * Uso: node vendor/openclaw-ui/build.mjs
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST_DIR, PIN, UPSTREAM_DIR, VENDOR_DIR, syncUpstream, syncedSha } from './sync.mjs';

function run(command, args, { cwd, env } = {}) {
  console.log(`$ ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) throw new Error(`no se pudo ejecutar ${command}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} salió con ${result.status}`);
  return result;
}

function works(command, args) {
  const result = spawnSync(command, args, {
    stdio: 'ignore',
    shell: process.platform === 'win32',
  });
  return !result.error && result.status === 0;
}

/** pnpm fijado: el del sistema si está, si no corepack, si no npx. */
function pnpmCommand() {
  if (works('pnpm', ['--version'])) return ['pnpm'];
  if (works('corepack', ['--version'])) return ['corepack', 'pnpm'];
  return ['npx', '--yes', `pnpm@${PIN.pnpm}`];
}

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(file));
    else if (entry.isFile()) files.push(file);
  }
  return files;
}

/**
 * Texto visible de marca en el bundle («OpenClaw» como palabra suelta en
 * strings de la UI) pasa a Asistenta. No se toca el fuente upstream para
 * no romper su catálogo i18n; los identificadores compuestos y los
 * nombres de paquete (@openclaw/...) quedan intactos.
 */
export function rebrandDistText(distDir) {
  let replaced = 0;
  for (const file of walk(distDir)) {
    if (file.endsWith('.map')) {
      rmSync(file, { force: true });
      continue;
    }
    if (!['.js', '.html', '.css', '.json', '.webmanifest'].includes(extname(file))) continue;
    const before = readFileSync(file, 'utf8');
    const after = before.replace(/\bOpenClaw\b/g, 'Asistenta');
    if (after !== before) {
      replaced += before.match(/\bOpenClaw\b/g)?.length ?? 0;
      writeFileSync(file, after);
    }
  }
  return replaced;
}

export async function buildAppUi() {
  if (syncedSha() !== PIN.sha) {
    await syncUpstream();
  }
  const [pnpm, ...pnpmPrefix] = pnpmCommand();
  run(pnpm, [...pnpmPrefix, 'install', '--frozen-lockfile'], { cwd: UPSTREAM_DIR });
  run(process.execPath, ['scripts/ui.js', 'build'], {
    cwd: UPSTREAM_DIR,
    env: {
      OPENCLAW_CONTROL_UI_BASE_PATH: '/app/',
      OPENCLAW_CONTROL_UI_RELEASE_BUILD: '1',
    },
  });
  const built = join(UPSTREAM_DIR, 'dist', 'control-ui');
  if (!existsSync(join(built, 'index.html'))) {
    throw new Error(`el build upstream no dejó index.html en ${built}`);
  }
  const tmpDist = join(VENDOR_DIR, `.dist-tmp-${process.pid}`);
  rmSync(tmpDist, { recursive: true, force: true });
  mkdirSync(tmpDist, { recursive: true });
  cpSync(built, tmpDist, { recursive: true });
  const replaced = rebrandDistText(tmpDist);
  const index = readFileSync(join(tmpDist, 'index.html'), 'utf8');
  if (!index.includes('<title>Asistenta</title>')) {
    throw new Error('el dist no lleva el título de Asistenta; revisar el rebrand');
  }
  const files = walk(tmpDist);
  const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
  writeFileSync(
    join(tmpDist, 'BUILD.json'),
    `${JSON.stringify(
      {
        repo: PIN.repo,
        sha: PIN.sha,
        version: PIN.version,
        basePath: '/app/',
        node: process.version,
        files: files.length,
        bytes,
        brandWordsReplaced: replaced,
      },
      null,
      2,
    )}\n`,
  );
  rmSync(DIST_DIR, { recursive: true, force: true });
  renameSync(tmpDist, DIST_DIR);
  console.log(
    `Dist listo en vendor/openclaw-ui/dist (${files.length} ficheros, ` +
      `${(bytes / 1024 / 1024).toFixed(1)} MiB, ${replaced} menciones de marca sustituidas). ` +
      'Se sirve en /app al arrancar Asistenta.',
  );
  return { distDir: DIST_DIR, files: files.length, bytes, replaced };
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  buildAppUi().catch((error) => {
    console.error(`app:build falló: ${error.message}`);
    process.exit(1);
  });
}
