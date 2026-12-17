/**
 * `pa autoupdate` en la copia instalada con el .exe (sin git): baja el instalador que GitHub
 * adjunta a cada versión (.github/workflows/instalador-windows.yml), comprueba su SHA-256 y lo
 * abre sin ventanas; conserva .env y datos. Solo con `pa autoupdate now`, nunca de forma periódica.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const RELEASES_API = 'https://api.github.com/repos/nicogarrr/asistenta/releases/latest';
export const RELEASES_PAGE = 'https://github.com/nicogarrr/asistenta/releases';
export const SHA_ASSET = 'Asistenta-Instalador.sha256';
const MAX_EXE_BYTES = 400 * 1024 * 1024;
const MAX_SHA_BYTES = 4096;
/** Solo GitHub: la API, la página de descarga y donde GitHub guarda los ficheros. */
const HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

const MANUAL = `descarga el instalador de ${RELEASES_PAGE} y ábrelo; tu .env y tus datos se quedan.`;

/** Instalada con el .exe: sin .git, y con el desinstalador y el Node propio al lado. */
export function isInstalledLayout(repo: string, exists = existsSync): boolean {
  return (
    !exists(join(repo, '.git')) &&
    exists(join(repo, '..', 'Uninstall.exe')) &&
    exists(join(repo, '..', 'node', 'node.exe'))
  );
}

function parseVersion(v: string): number[] | null {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** true solo si `latest` es una versión x.y.z mayor que `current`. */
export function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

function allowed(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

/** La huella del .exe (o null si faltan datos o se contradicen). */
export function shaFor(text: string, name: string): string | null {
  let hash: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64}) [ *]?(\S+)$/i.exec(line.trim());
    if (!m?.[1] || m[2] !== name) continue;
    const candidate = m[1].toLowerCase();
    if (hash !== null && candidate !== hash) return null;
    hash = candidate;
  }
  return hash;
}

export interface InstaladoDeps {
  fetch: typeof fetch;
  current: string;
  platform: NodeJS.Platform;
  tmpDir: string;
  launch: (exe: string, args: string[]) => void;
  out: (text: string) => void;
  /** Respuesta al botón de Telegram (`pa autoupdate boton`): al chat del dueño. */
  notify?: (text: string) => Promise<void>;
}

async function get(deps: InstaladoDeps, url: string, max: number, json = false): Promise<Buffer> {
  if (!allowed(url)) throw new Error('fuera de GitHub');
  const res = await deps.fetch(url, {
    headers: {
      'User-Agent': 'asistenta',
      ...(json ? { Accept: 'application/vnd.github+json' } : {}),
    },
    signal: AbortSignal.timeout(json ? 15_000 : 600_000),
  });
  if (res.url && !allowed(res.url)) throw new Error('redirigido fuera de GitHub');
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  if (Number(res.headers.get('content-length') ?? 0) > max) throw new Error('demasiado grande');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > max) throw new Error('demasiado grande');
  return buf;
}

type Asset = { name?: unknown; browser_download_url?: unknown } | null;

/** No se elige arbitrariamente entre dos adjuntos con el mismo nombre. */
function uniqueAsset(assets: readonly Asset[], name: string): Asset | undefined {
  const matches = assets.filter((a) => a?.name === name);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Busca la versión publicada más reciente y, si es nueva, instala su .exe encima. */
export async function instalarUltima(deps: InstaladoDeps): Promise<number> {
  if (deps.platform !== 'win32') {
    deps.out('La actualización con el instalador solo funciona en Windows.');
    return 2;
  }
  let rel: { tag_name?: unknown; assets?: Asset[] };
  try {
    rel = JSON.parse((await get(deps, RELEASES_API, 1024 * 1024, true)).toString('utf8'));
  } catch (err) {
    deps.out(
      (err as { status?: number }).status === 404
        ? `Todavía no hay ninguna versión publicada con instalador. Cuando la haya, ${MANUAL}`
        : `No he podido mirar si hay versión nueva (¿sin internet?). Prueba más tarde, o ${MANUAL}`,
    );
    return 1;
  }
  const tag = typeof rel?.tag_name === 'string' ? rel.tag_name.trim() : '';
  if (!isNewer(tag, deps.current)) {
    deps.out(`Ya tienes la última versión (${deps.current}).`);
    return 0;
  }
  const assets = Array.isArray(rel?.assets) ? rel.assets : [];
  const url = (a?: Asset) =>
    typeof a?.browser_download_url === 'string' ? a.browser_download_url : '';
  const version = tag.replace(/^v/, '');
  const name = `Asistenta-Instalador-${version}.exe`;
  // El SHA solo valida bytes, no que sirvan para la release que queremos instalar.
  const exeUrl = url(uniqueAsset(assets, name));
  const shaUrl = url(uniqueAsset(assets, SHA_ASSET));
  if (!exeUrl || !shaUrl) {
    deps.out(
      `Hay una versión nueva (${version}), pero sin instalador adjunto inequívoco para esa versión. Para actualizar, ${MANUAL}`,
    );
    return 1;
  }
  let file: string;
  try {
    const expected = shaFor((await get(deps, shaUrl, MAX_SHA_BYTES)).toString('utf8'), name);
    if (!expected) {
      deps.out('No hay una huella SHA-256 inequívoca para esa versión. No descargo el instalador.');
      return 1;
    }
    const buf = await get(deps, exeUrl, MAX_EXE_BYTES);
    if (createHash('sha256').update(buf).digest('hex') !== expected) {
      deps.out(
        'El instalador descargado no coincide con su huella SHA-256: no lo uso. No he tocado nada.',
      );
      return 1;
    }
    mkdirSync(deps.tmpDir, { recursive: true });
    file = join(deps.tmpDir, name);
    writeFileSync(file, buf);
  } catch {
    deps.out(
      `No he podido descargar el instalador nuevo. No he tocado nada. Prueba más tarde, o ${MANUAL}`,
    );
    return 1;
  }
  deps.launch(file, ['/S']);
  deps.out(
    `Instalando la versión ${version} (tenías ${deps.current}). Asistenta se cierra un momento y vuelve sola; tu .env y tus datos se quedan.`,
  );
  return 0;
}

const STATUS = (v: string) =>
  `Asistenta instalada con el .exe (versión ${v}): no se actualiza sola. Para buscar una versión nueva e instalarla encima: pa autoupdate now (tu .env y tus datos se quedan).`;

/**
 * `pa autoupdate` en la copia instalada. Devuelve null con argumentos que no conoce,
 * para que autoupdate-cli.ts dé su ayuda de siempre.
 */
export async function instaladoAutoupdateCommand(
  args: string[],
  repo: string,
  deps: Partial<InstaladoDeps> = {},
): Promise<number | null> {
  const action = args[0] ?? 'status';
  if (args.length > 1 || !['status', 'now', 'off', 'on', 'aplicar', 'boton'].includes(action))
    return null;
  let current = deps.current;
  if (!current) {
    try {
      current = String(JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version ?? '?');
    } catch {
      current = '?';
    }
  }
  const full: InstaladoDeps = {
    fetch: deps.fetch ?? globalThis.fetch,
    current,
    platform: deps.platform ?? process.platform,
    tmpDir: deps.tmpDir ?? join(tmpdir(), 'asistenta-actualizar'),
    launch:
      deps.launch ??
      ((exe, flags) =>
        spawn(exe, flags, { detached: true, stdio: 'ignore', windowsHide: true }).unref()),
    out: deps.out ?? ((t) => process.stdout.write(`${t}\n`)),
  };
  if (action === 'now') return instalarUltima(full);
  if (action === 'boton') {
    // El botón de Telegram: lo mismo que `now`, y lo que diga va también al chat.
    const said: string[] = [];
    const code = await instalarUltima({
      ...full,
      out: (t) => {
        said.push(t);
        full.out(t);
      },
    });
    const notify =
      deps.notify ??
      (async (t: string) => {
        const { sendOwnerTelegram } = await import('./autoupdate-cli.js');
        const { updateButtons } = await import('./autoupdate-boton.js');
        await sendOwnerTelegram(t, undefined, updateButtons());
      });
    if (said.length) await notify(said.join('\n')).catch(() => {});
    return code;
  }
  // `aplicar` lo lanza la autoactualización periódica: aquí nunca instala sin que lo pidas.
  full.out(STATUS(current));
  return 0;
}
