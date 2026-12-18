#!/usr/bin/env node
/**
 * Sincroniza la Control UI exacta de OpenClaw desde el SHA fijado en
 * pin.json. Descarga el tarball de GitHub, verifica su SHA-256, lo extrae
 * en upstream/ (gitignored) y aplica el rebrand mínimo: fuera marca y
 * logo de OpenClaw, dentro nombre e iconos de Asistenta. El resto del
 * fuente queda byte a byte como upstream; la atribución MIT vive en
 * LICENSE (junto a este script) y en THIRD_PARTY_NOTICES.md.
 *
 * Uso: node vendor/openclaw-ui/sync.mjs [--force]
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const VENDOR_DIR = dirname(fileURLToPath(import.meta.url));
export const PIN = JSON.parse(readFileSync(join(VENDOR_DIR, 'pin.json'), 'utf8'));
export const UPSTREAM_DIR = join(VENDOR_DIR, 'upstream');
export const DIST_DIR = join(VENDOR_DIR, 'dist');

const NEUTRAL_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="#0b0f14"/><text x="256" y="356" font-family="system-ui, sans-serif" font-size="320" font-weight="700" fill="#4f8cff" text-anchor="middle">A</text></svg>\n`;

function neutralWordmark(fill) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 567 142"><text x="8" y="104" font-family="system-ui, sans-serif" font-size="96" font-weight="700" fill="${fill}">Asistenta</text></svg>\n`;
}

function replaceOnce(text, pattern, replacement, label) {
  const next = text.replace(pattern, replacement);
  if (next === text) throw new Error(`rebrand: no se encontró el ancla «${label}» en upstream`);
  return next;
}

/**
 * Rebrand determinista sobre el árbol extraído. Falla si un ancla cambia
 * en upstream: al subir el pin hay que revisar el rebrand a mano, no
 * servir la marca ajena por accidente.
 */
export function applyRebrand(root) {
  const patches = [];

  const indexPath = join(root, 'ui', 'index.html');
  let index = readFileSync(indexPath, 'utf8');
  index = replaceOnce(index, '<title>OpenClaw Control</title>', '<title>Asistenta</title>', 'title');
  index = replaceOnce(
    index,
    /<link id="openclaw-favicon-svg"[^>]*>/,
    '<link id="openclaw-favicon-svg" rel="icon" type="image/png" href="/icon-192.png" />',
    'favicon svg',
  );
  index = replaceOnce(index, 'href="/favicon-32.png"', 'href="/icon-192.png"', 'favicon png');
  index = replaceOnce(
    index,
    'href="/apple-touch-icon.png"',
    'href="/icon-180.png"',
    'apple touch icon',
  );
  index = replaceOnce(
    index,
    'href="/manifest.webmanifest"',
    'href="/app/manifest.webmanifest"',
    'manifest',
  );
  index = replaceOnce(index, 'aria-label="OpenClaw"', 'aria-label="Asistenta"', 'wordmark label');
  index = replaceOnce(
    index,
    /<g id="openclaw-wordmark-letters">[\s\S]*?<\/g>/,
    '<g id="openclaw-wordmark-letters"><text x="0" y="0" font-family="system-ui, sans-serif" font-size="96" font-weight="700">Asistenta</text></g>',
    'wordmark letters',
  );
  const mascotStart = index.indexOf('<span class="mount-fallback__mascot"');
  const fallbackTitle = index.indexOf('<h1 id="openclaw-mount-fallback-title">');
  if (mascotStart === -1 || fallbackTitle === -1 || fallbackTitle < mascotStart) {
    throw new Error('rebrand: no se encontró la mascota del fallback en upstream');
  }
  index =
    index.slice(0, mascotStart) +
    '<span class="mount-fallback__mascot" aria-hidden="true">' +
    '<svg viewBox="0 0 512 512" width="120" height="120" focusable="false">' +
    '<rect width="512" height="512" rx="96" fill="#0b0f14"/>' +
    '<text x="256" y="356" font-family="system-ui, sans-serif" font-size="320" ' +
    'font-weight="700" fill="#4f8cff" text-anchor="middle">A</text></svg></span>\n            ' +
    index.slice(fallbackTitle);
  index = replaceOnce(index, 'OpenClaw didn’t start', 'Asistenta didn’t start', 'fallback title');
  index = index
    .replaceAll('“OpenClaw didn’t start”', '“Asistenta didn’t start”')
    .replaceAll('"OpenClaw didn’t start"', '"Asistenta didn’t start"')
    .replaceAll('"OpenClaw is still loading"', '"Asistenta is still loading"')
    .replaceAll('Couldn’t reach OpenClaw to reload', 'Couldn’t reach Asistenta to reload');
  index = replaceOnce(
    index,
    'Open OpenClaw in an up-to-date browser',
    'Open Asistenta in an up-to-date browser',
    'nomodule',
  );
  writeFileSync(indexPath, index);
  patches.push('ui/index.html: título, iconos, manifest, wordmark y mascota de Asistenta');

  const manifest = {
    name: 'Asistenta',
    short_name: 'Asistenta',
    description: 'Tu asistente personal, en el PC y en el móvil',
    id: '/app/',
    start_url: '/app/',
    scope: '/app/',
    display: 'standalone',
    theme_color: '#0b0f14',
    background_color: '#0b0f14',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
  writeFileSync(
    join(root, 'ui', 'public', 'manifest.webmanifest'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  patches.push('ui/public/manifest.webmanifest: PWA de Asistenta con scope /app/');

  for (const name of ['favicon.svg', 'favicon-still.svg']) {
    const file = join(root, 'ui', 'public', name);
    if (existsSync(file)) writeFileSync(file, NEUTRAL_ICON_SVG);
  }
  for (const name of ['favicon.ico', 'favicon-32.png', 'apple-touch-icon.png']) {
    rmSync(join(root, 'ui', 'public', name), { force: true });
  }
  // Arte promocional con la marca: no se copia.
  for (const dir of ['app-art', 'community-art']) {
    rmSync(join(root, 'ui', 'public', dir), { recursive: true, force: true });
  }
  patches.push('ui/public: favicons neutros; fuera ico/png y arte con marca');

  const brandDir = join(root, 'ui', 'src', 'assets', 'brand');
  if (existsSync(brandDir)) {
    writeFileSync(join(brandDir, 'openclaw-horizontal-dark-text.svg'), neutralWordmark('#111318'));
    writeFileSync(join(brandDir, 'openclaw-horizontal-light-text.svg'), neutralWordmark('#f4f4f4'));
    patches.push('ui/src/assets/brand: wordmark de texto Asistenta (mismos nombres de fichero)');
  }

  return patches;
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

async function downloadTarball(force) {
  const cacheDir = join(VENDOR_DIR, '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const cached = join(cacheDir, `openclaw-${PIN.sha}.tar.gz`);
  if (!force && existsSync(cached) && sha256(cached) === PIN.tarballSha256) return cached;
  const url = `https://codeload.github.com/${PIN.repo}/tar.gz/${PIN.sha}`;
  console.log(`Descargando ${url}`);
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`descarga falló: HTTP ${response.status} en ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== PIN.tarballSha256) {
    throw new Error(
      `SHA-256 del tarball no coincide con pin.json: ${digest} != ${PIN.tarballSha256}`,
    );
  }
  const tmp = `${cached}.tmp-${process.pid}`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, cached);
  return cached;
}

function runTar(args) {
  const result = spawnSync('tar', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) {
    throw new Error(`no se pudo ejecutar tar (¿está instalado?): ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`tar ${args[0]} falló: ${result.stderr?.slice(0, 500) ?? result.status}`);
  }
  return result.stdout ?? '';
}

export async function syncUpstream({ force = false } = {}) {
  const tarball = await downloadTarball(force);
  const prefix = `openclaw-${PIN.sha}/`;
  const entries = runTar(['-tzf', tarball]).split('\n').filter(Boolean);
  for (const entry of entries) {
    if (
      !entry.startsWith(prefix) ||
      entry.split('/').includes('..') ||
      entry.startsWith('/')
    ) {
      throw new Error(`entrada insegura en el tarball: ${entry}`);
    }
  }
  const tmpDir = join(VENDOR_DIR, `.upstream-tmp-${process.pid}`);
  rmSync(tmpDir, { recursive: true, force: true });
  mkdirSync(tmpDir, { recursive: true });
  try {
    runTar(['-xzf', tarball, '-C', tmpDir, '--strip-components=1']);
    const license = readFileSync(join(tmpDir, 'LICENSE'), 'utf8');
    if (!license.includes('MIT License') || !license.includes('OpenClaw Foundation')) {
      throw new Error('la LICENSE de upstream ya no es la MIT esperada; revisar el pin');
    }
    const patches = applyRebrand(tmpDir);
    writeFileSync(
      join(tmpDir, '.asistenta-sync.json'),
      `${JSON.stringify(
        { repo: PIN.repo, sha: PIN.sha, tarballSha256: PIN.tarballSha256, patches },
        null,
        2,
      )}\n`,
    );
    copyFileSync(join(tmpDir, 'LICENSE'), join(VENDOR_DIR, 'LICENSE'));
    rmSync(UPSTREAM_DIR, { recursive: true, force: true });
    renameSync(tmpDir, UPSTREAM_DIR);
    console.log(`UI sincronizada: ${PIN.repo}@${PIN.sha} en vendor/openclaw-ui/upstream`);
    for (const patch of patches) console.log(`  rebrand: ${patch}`);
    return { upstreamDir: UPSTREAM_DIR, patches };
  } catch (error) {
    rmSync(tmpDir, { recursive: true, force: true });
    throw error;
  }
}

export function syncedSha() {
  try {
    const marker = JSON.parse(readFileSync(join(UPSTREAM_DIR, '.asistenta-sync.json'), 'utf8'));
    return typeof marker.sha === 'string' ? marker.sha : null;
  } catch {
    return null;
  }
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  syncUpstream({ force: process.argv.includes('--force') }).catch((error) => {
    console.error(`app:sync falló: ${error.message}`);
    process.exit(1);
  });
}
