/**
 * Diagnóstico 360° para `pa doctor`: estado rápido y offline-safe de los
 * subsistemas opcionales (Stardive, Orbit, Voz Live, Panel editable, Visión
 * local del móvil, `/app` y Chrome CDP). Ninguna comprobación imprime tokens ni
 * secretos de entorno.
 */
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { PuenteMovil, puenteActivo } from './movil/puente.js';
import { orbitConectoresActivos } from './orbit/conectores.js';
import { REPO_DIR } from './paths.js';
import { appUiBuilt } from './webui/openclaw-gateway.js';

export interface SubsistemasDoctorDeps {
  env?: Record<string, string | undefined>;
  probeStardive?: (env: Record<string, string | undefined>) => Promise<{
    ok: boolean;
    backends?: string[];
    ocupado?: Record<string, boolean>;
    error?: string;
  }>;
  probeTcp?: (port: number) => Promise<boolean>;
  probeCdp?: (url: string) => Promise<{ ok: boolean; browser?: string; error?: string }>;
  mediapipeReady?: () => boolean | Promise<boolean>;
  appUiReady?: () => boolean | Promise<boolean>;
}

async function defaultProbeTcp(port: number): Promise<boolean> {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return false;
  return new Promise((resolve) => {
    let settled = false;
    const socket = createConnection({ host: '127.0.0.1', port });
    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(500);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.once('close', () => done(false));
  });
}

function defaultMediapipeReady(): boolean {
  return existsSync(join(REPO_DIR, 'node_modules', '@mediapipe', 'tasks-vision'));
}

function defaultAppUiReady(env: Record<string, string | undefined>): boolean {
  const appUiDist = env.PA_APP_UI_DIST?.trim() || join(REPO_DIR, 'vendor', 'openclaw-ui', 'dist');
  return appUiBuilt(appUiDist);
}

function parseLoopbackCdpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username !== '' || parsed.password !== '') return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

async function defaultProbeCdp(
  url: string,
): Promise<{ ok: boolean; browser?: string; error?: string }> {
  try {
    const res = await fetch(`${url}/json/version`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(800),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = (await res.json()) as Record<string, unknown> | null;
    const rawBrowser =
      typeof data?.Browser === 'string' && data.Browser.trim()
        ? data.Browser.trim()
        : typeof data?.browser === 'string' && data.browser.trim()
          ? data.browser.trim()
          : undefined;
    return rawBrowser ? { ok: true, browser: rawBrowser } : { ok: true };
  } catch {
    return { ok: false, error: 'sin respuesta' };
  }
}

async function stardiveLine(
  env: Record<string, string | undefined>,
  probeStardive?: SubsistemasDoctorDeps['probeStardive'],
): Promise<string> {
  if (!puenteActivo(env)) {
    return 'stardive        apagado (activa PA_MOVIL_PUENTE=1 y PA_MOVIL_PUENTE_TOKEN en .env)';
  }
  try {
    const res = probeStardive
      ? await probeStardive(env)
      : await PuenteMovil.desdeEnv(env).salud(AbortSignal.timeout(1500));
    if (!res.ok) {
      return 'stardive        no responde (arranca: npm run movil)';
    }
    const backends =
      res.backends && res.backends.length > 0 ? res.backends.join(', ') : 'ninguno todavía';
    const ocupados = Object.entries(res.ocupado ?? {})
      .filter(([, busy]) => busy === true)
      .map(([k]) => k);
    const ocupadoSuffix = ocupados.length > 0 ? ` · ocupado: ${ocupados.join(', ')}` : '';
    return `stardive        conectado (backends: ${backends}${ocupadoSuffix})`;
  } catch {
    return 'stardive        no responde (arranca: npm run movil)';
  }
}

async function orbitLine(
  env: Record<string, string | undefined>,
  deps: SubsistemasDoctorDeps,
): Promise<string> {
  const orbitPort = Number(env.PA_ORBIT_PORT) || 8791;
  const panelPort = Number(env.PA_WEB_PORT) || 8787;
  if (orbitPort === panelPort) {
    return `orbit           conflicto de puerto con panel (${orbitPort})`;
  }
  const conectores = orbitConectoresActivos(env) ? 'activados' : 'apagados';
  let tcpOk = false;
  try {
    tcpOk = await (deps.probeTcp ?? defaultProbeTcp)(orbitPort);
  } catch {
    tcpOk = false;
  }
  let mpOk = false;
  try {
    mpOk = Boolean(await (deps.mediapipeReady ?? defaultMediapipeReady)());
  } catch {
    mpOk = false;
  }
  const mediapipe = mpOk ? 'MediaPipe listo' : 'sin MediaPipe';
  if (tcpOk) {
    return `orbit           activo en 127.0.0.1:${orbitPort} (conectores: ${conectores}; ${mediapipe})`;
  }
  return `orbit           en espera (abre con: pa orbit --abrir; conectores: ${conectores}; ${mediapipe})`;
}

async function chromeCdpLine(
  env: Record<string, string | undefined>,
  probeCdp?: SubsistemasDoctorDeps['probeCdp'],
): Promise<string> {
  const rawUrl = (env.PA_BROWSER_CDP_URL ?? '').trim();
  const rawPort = (env.PA_BROWSER_CDP_PORT ?? '').trim();
  const cdpUrl = rawUrl || (rawPort ? `http://127.0.0.1:${rawPort}` : '');
  if (!cdpUrl) {
    return 'chrome cdp      no configurado (usa perfil propio; opcional PA_BROWSER_CDP_URL=http://127.0.0.1:9222)';
  }
  const safeUrl = parseLoopbackCdpUrl(cdpUrl);
  if (!safeUrl) {
    return 'chrome cdp      ignorado (solo loopback 127.0.0.1 o localhost)';
  }
  try {
    const res = await (probeCdp ?? defaultProbeCdp)(safeUrl);
    if (res.ok) {
      const browser = (res.browser ?? '').replace(/[\r\n]+/g, ' ').trim() || 'navegador';
      return `chrome cdp      conectado (${browser})`;
    }
  } catch {
    // Silencioso: devuelve la línea estándar sin detalles internos.
  }
  return `chrome cdp      sin respuesta en ${safeUrl} (abre Chrome con --remote-debugging-port=9222)`;
}

/** Genera las líneas de diagnóstico de subsistemas para `pa doctor`. */
export async function subsistemasDoctorLines(
  deps: SubsistemasDoctorDeps = {},
): Promise<string[]> {
  const env = deps.env ?? process.env;
  const [stardive, orbit, appOk, cdp] = await Promise.all([
    stardiveLine(env, deps.probeStardive),
    orbitLine(env, deps),
    Promise.resolve()
      .then(() => (deps.appUiReady ? deps.appUiReady() : defaultAppUiReady(env)))
      .then(Boolean)
      .catch(() => false),
    chromeCdpLine(env, deps.probeCdp),
  ]);

  const vozLive = `voz live        ${
    env.PA_VOZ_LIVE === '1'
      ? 'encendida (/api/voz/live)'
      : 'apagada (PA_VOZ_LIVE=1 para activar)'
  }`;
  const panelEdit = `panel editable  ${
    env.PA_PANEL_EDIT === '1'
      ? 'encendido (PA_PANEL_EDIT=1)'
      : 'solo lectura (PA_PANEL_EDIT=1 para editar)'
  }`;
  const movilVision = `movil vision    ${
    env.PA_MOVIL_VISION_LOCAL === '1'
      ? 'encendida'
      : 'apagada (PA_MOVIL_VISION_LOCAL=1 opcional)'
  }`;
  const appUi = `app /app        ${
    appOk ? 'compilada y lista' : 'sin compilar (ejecuta: npm run app:build)'
  }`;

  return [stardive, orbit, vozLive, panelEdit, movilVision, appUi, cdp];
}
