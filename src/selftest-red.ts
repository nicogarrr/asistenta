/**
 * Sondas de red real de `pa selftest`: comprueban en el PC de Nico que la web pública y
 * YouTube SIGUEN funcionando con el proxy guardian puesto (navegador y yt-dlp), y que el
 * proxy sigue cerrando lo local. Necesitan internet: sin red se marcan «sin red» y no
 * cuentan como fallo; un fallo con red SI cuenta. Solo lectura: no inician sesión, no
 * descargan vídeos (solo el título), no gastan nada.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserService } from './browser/service.js';
import { ytdlpProxyArgs } from './media/ytdlp-guard.js';
import { createServer } from './node-http.js';

export type SondaEstado = 'ok' | 'fallo' | 'sin-red';
export interface SondaResultado {
  readonly nombre: string;
  readonly estado: SondaEstado;
  readonly detalle: string;
}

export interface SondaDeps {
  readonly stateDir: string;
  readonly ytdlp?: string;
  readonly execImpl?: typeof execFile;
  readonly webUrl?: string;
  readonly youtubeUrl?: string;
  readonly alcanzable?: (host: string) => Promise<boolean>;
}

const YOUTUBE_PRUEBA = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const WEB_PRUEBA = 'https://example.com/';

async function hayRed(host: string): Promise<boolean> {
  try {
    const { lookup } = await import('node:dns/promises');
    await lookup(host);
    return true;
  } catch {
    return false;
  }
}

async function sondaWeb(deps: SondaDeps): Promise<SondaResultado> {
  const nombre = 'web pública por el proxy (Chromium)';
  const url = deps.webUrl ?? WEB_PRUEBA;
  if (!(await (deps.alcanzable ?? hayRed)(new URL(url).hostname)))
    return { nombre, estado: 'sin-red', detalle: 'no resuelve el nombre: sin internet' };
  const root = mkdtempSync(join(tmpdir(), 'pa-selftest-web-'));
  const service = new BrowserService({
    profilesDir: root,
    policy: { approve: async () => true },
  });
  try {
    const r = await service.open('selftest', url);
    const ok = r.status === 200 && /example domain/i.test(r.title);
    return {
      nombre,
      estado: ok ? 'ok' : 'fallo',
      detalle: `estado ${r.status ?? '?'}, título «${r.title.slice(0, 60)}»`,
    };
  } catch (error) {
    return {
      nombre,
      estado: 'fallo',
      detalle: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await service.closeAll().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
}

async function sondaYoutube(deps: SondaDeps): Promise<SondaResultado> {
  const nombre = 'YouTube por el proxy (yt-dlp, solo título)';
  const url = deps.youtubeUrl ?? YOUTUBE_PRUEBA;
  if (!(await (deps.alcanzable ?? hayRed)(new URL(url).hostname)))
    return { nombre, estado: 'sin-red', detalle: 'no resuelve el nombre: sin internet' };
  const ytdlp = deps.ytdlp ?? (process.env.ASISTENTA_YTDLP || 'yt-dlp');
  const proxy = await ytdlpProxyArgs();
  return new Promise<SondaResultado>((resolve) => {
    execFile(
      ytdlp,
      [
        ...proxy,
        '--skip-download',
        '--no-playlist',
        '--no-warnings',
        '--socket-timeout',
        '30',
        '--print',
        'title',
        '--',
        url,
      ],
      { timeout: 90_000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const title = stdout.trim().split('\n')[0] ?? '';
        if (!err && title)
          return resolve({ nombre, estado: 'ok', detalle: `título «${title.slice(0, 60)}»` });
        const code = (err as NodeJS.ErrnoException | null)?.code;
        resolve({
          nombre,
          estado: 'fallo',
          detalle:
            code === 'ENOENT'
              ? 'no está yt-dlp instalado'
              : (stderr || String(err)).trim().slice(0, 200),
        });
      },
    );
  });
}

/** El proxy sigue cerrando lo local: yt-dlp hacia un servidor de 127.0.0.1 no llega. */
async function sondaLocalCerrado(deps: SondaDeps): Promise<SondaResultado> {
  const nombre = 'el proxy sigue cerrando lo local (yt-dlp hacia 127.0.0.1)';
  let hits = 0;
  const server = createServer((_q, r) => {
    hits++;
    r.end('x');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const ytdlp = deps.ytdlp ?? (process.env.ASISTENTA_YTDLP || 'yt-dlp');
  try {
    const proxy = await ytdlpProxyArgs();
    if (proxy.length === 0)
      return { nombre, estado: 'fallo', detalle: 'el proxy está apagado (PA_YTDLP_GUARD_PROXY=0)' };
    const runExec = deps.execImpl ?? execFile;
    const antes = await new Promise<string>((resolve) =>
      runExec(
        ytdlp,
        [
          ...proxy,
          '--no-warnings',
          '--socket-timeout',
          '8',
          '--skip-download',
          '--',
          `http://127.0.0.1:${port}/x.mp4`,
        ],
        { timeout: 40_000 },
        (e) => resolve(e ? 'error' : 'ok'),
      ),
    );
    return hits === 0
      ? {
          nombre,
          estado: 'ok',
          detalle: `0 peticiones llegaron al servicio local (yt-dlp: ${antes})`,
        }
      : { nombre, estado: 'fallo', detalle: `${hits} peticiones llegaron al servicio local` };
  } finally {
    server.close();
  }
}

export async function correrSondasRed(deps: SondaDeps): Promise<SondaResultado[]> {
  const out: SondaResultado[] = [];
  for (const s of [sondaWeb, sondaYoutube, sondaLocalCerrado]) {
    try {
      out.push(await s(deps));
    } catch (error) {
      out.push({
        nombre: s.name,
        estado: 'fallo',
        detalle: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return out;
}

export function textoSondas(rs: readonly SondaResultado[]): string {
  const marca = { ok: 'OK', fallo: 'FALLO', 'sin-red': 'SIN RED' } as const;
  return rs.map((r) => `  [${marca[r.estado]}] ${r.nombre}: ${r.detalle}`).join('\n');
}
