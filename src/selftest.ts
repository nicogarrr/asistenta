/**
 * `pa selftest`: la batería e2e de fiabilidad corriendo en el PC real, fuera de CI
 * (decisión de Nico: la fiabilidad se mide en local/VM y se reporta con evidencia;
 * umbrales aprobados: 95% global, 100% en flujos de dinero/seguridad, sin flakes).
 *
 * Lo que hace: lanza scripts/e2e/run.mjs (batería completa, sandbox de QA con servicios
 * falsos loopback: no gasta dinero ni toca servicios reales) con la salida en
 * <estado>/selftest/. El runner escribe latest.json / latest.md / history.jsonl y sale
 * 0 (cumple), 1 (no cumple) o 2 (batería mal armada); selftest devuelve ese mismo
 * código para que el agente local lo recoja. Si NO cumple, avisa a Nico por Telegram
 * (como mucho uno por hora, sello escrito ANTES de enviar para que un fallo a mitad no
 * repita el aviso en la siguiente ejecución, igual que boot-notice.ts). El aviso es
 * extra: la evidencia es el informe en disco; si falta el token o el owner, la batería
 * corre igual y solo se calla el aviso (se dice en consola).
 *
 * `--only <flujo>` corre una pasada parcial (el runner escribe partial-<flujo>.* sin
 * tocar latest/history) y el aviso lo dice: una parcial nunca se vende como global.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { telegramBotSend } from './boot-notice.js';
import { writeFileReplacing } from './fs-tmp.js';
import { correrSondasRed, type SondaResultado, textoSondas } from './selftest-red.js';
import { resolveOwnerUserId } from './vigilante.js';

export const SELFTEST_DIR = 'selftest';
export const SELFTEST_NOTICE_FILE = 'selftest-aviso.json';
/** Un aviso como mucho cada hora: el informe en disco siempre está, el aviso no spamea. */
export const SELFTEST_NOTICE_MIN_INTERVAL_MS = 60 * 60_000;
/** Un sello fechado más allá de esto en el futuro se ignora (reloj corregido). */
const FUTURE_IGNORED_MS = 60 * 60_000;

const USAGE = `uso: pa selftest [--repeats N] [--only flujo] [--no-aviso] [--sin-red]
  Corre la batería e2e de fiabilidad en este PC (sandbox de QA, sin servicios reales)
  y deja el informe en <estado>/selftest/. Sale 0 si cumple los umbrales (95% global,
  100% críticos, sin flakes), 1 si no, y avisa a Nico por Telegram (máx. 1/hora).
  --only corre solo un flujo (pasada parcial: no sustituye al informe global).
  Al final corre 3 sondas de red real (web pública y YouTube por el proxy guardian, y que
  lo local sigue cerrado). Sin internet se marcan SIN RED; con internet, un fallo cuenta.
  --sin-red las salta.`;

export interface SelftestDeps {
  readonly stateDir: string;
  /** Raíz del repo (donde cuelga scripts/e2e). Por defecto, la de este módulo. */
  readonly repoRoot?: string;
  /** Ejecutor del runner; inyectable en pruebas. Devuelve el código de salida. */
  readonly run?: (argv: readonly string[]) => number;
  readonly vaultGet?: (key: string) => Promise<string | undefined>;
  readonly send?: (chatId: string, text: string) => Promise<void>;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
  /** Sondas de red real; inyectable en pruebas. */
  readonly sondas?: () => Promise<SondaResultado[]>;
}

interface LatestSummary {
  readonly global?: { readonly passes?: number; readonly runs?: number };
}

/** Lee pases/tiradas del informe del runner para el texto del aviso, si está. */
function readGlobal(outDir: string): { passes: number; runs: number } | null {
  try {
    const parsed = JSON.parse(readFileSync(join(outDir, 'latest.json'), 'utf8')) as {
      summary?: LatestSummary;
    };
    const g = parsed.summary?.global;
    return typeof g?.passes === 'number' && typeof g?.runs === 'number'
      ? { passes: g.passes, runs: g.runs }
      : null;
  } catch {
    return null;
  }
}

function noticePath(stateDir: string): string {
  return join(stateDir, SELFTEST_DIR, SELFTEST_NOTICE_FILE);
}

function lastNoticeAt(stateDir: string): number {
  try {
    const parsed = JSON.parse(readFileSync(noticePath(stateDir), 'utf8')) as { last?: unknown };
    return typeof parsed.last === 'number' ? parsed.last : 0;
  } catch {
    return 0;
  }
}

/** vaultGet por defecto: desbloqueo perezoso del vault real (DPAPI, sin prompt). */
async function defaultVaultGet(): Promise<
  ((key: string) => Promise<string | undefined>) | undefined
> {
  try {
    const vault = await import('./vault.js');
    await vault.unlock();
    return vault.vaultGet;
  } catch {
    return undefined;
  }
}

/** Avisa al dueño si toca (fallo + fuera de la ventana de una hora). Best-effort. */
async function avisar(texto: string, deps: SelftestDeps): Promise<string> {
  const log = deps.log ?? ((l: string) => process.stderr.write(`${l}\n`));
  const now = (deps.now ?? Date.now)();
  const last = lastNoticeAt(deps.stateDir);
  if (last - now <= FUTURE_IGNORED_MS && now - last < SELFTEST_NOTICE_MIN_INTERVAL_MS) {
    return 'ya avisado en la última hora; el informe está en disco';
  }
  const vaultGet = deps.vaultGet ?? (await defaultVaultGet());
  if (!vaultGet) return 'sin acceso al vault en esta corrida: sin aviso';
  const token = (await vaultGet('telegram:botToken').catch(() => ''))?.trim();
  if (!token) return 'sin token de Telegram en el vault: sin aviso';
  const allowed = (await vaultGet('telegram:allowedUserIds').catch(() => ''))
    ?.split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  const ownerSet = Number((await vaultGet('vigilante:ownerUserId').catch(() => ''))?.trim());
  const owner = resolveOwnerUserId(
    allowed ?? [],
    Number.isSafeInteger(ownerSet) && ownerSet > 0 ? ownerSet : null,
  );
  if (owner == null) return 'no sé quién es el dueño: sin aviso';
  // Sello ANTES de enviar: si el envío se cuelga o el proceso muere, no se repite.
  try {
    mkdirSync(join(deps.stateDir, SELFTEST_DIR), { recursive: true });
    writeFileReplacing(noticePath(deps.stateDir), `${JSON.stringify({ last: now })}\n`);
  } catch {
    return 'no pude sellar el aviso (disco): no aviso para no arriesgar un bucle';
  }
  try {
    await (deps.send ?? telegramBotSend(token))(String(owner), texto);
  } catch (error) {
    return `aviso sellado pero Telegram falló: ${error instanceof Error ? error.message : error}`;
  }
  log('aviso enviado a Nico por Telegram');
  return 'aviso enviado';
}

export async function selftestCommand(
  args: readonly string[],
  deps: SelftestDeps,
): Promise<number> {
  const log = deps.log ?? ((l: string) => process.stderr.write(`${l}\n`));
  let repeats = '3';
  let only: string | null = null;
  let aviso = true;
  let conSondas = true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    if (a === '--help' || a === '-h') {
      log(USAGE);
      return 0;
    }
    if (a === '--sin-red') {
      conSondas = false;
      continue;
    }
    if (a === '--no-aviso') {
      aviso = false;
      continue;
    }
    if (a === '--repeats' && args[i + 1]) {
      repeats = args[++i] ?? '3';
      continue;
    }
    if (a === '--only' && args[i + 1]) {
      only = args[++i] ?? null;
      continue;
    }
    log(USAGE);
    return 2;
  }
  if (!/^\d+$/.test(repeats) || Number(repeats) < 1) {
    log(`--repeats debe ser un entero >= 1 (recibido: ${repeats})`);
    return 2;
  }

  const repo = deps.repoRoot ?? fileURLToPath(new URL('..', import.meta.url));
  const runner = join(repo, 'scripts', 'e2e', 'run.mjs');
  const bateria = join(repo, 'scripts', 'e2e', 'bateria-qa.mjs');
  if (!existsSync(runner) || !existsSync(bateria)) {
    log(
      `no encuentro la batería e2e en ${join(repo, 'scripts', 'e2e')}: actualiza Asistenta (pa autoupdate) y repite`,
    );
    return 2;
  }

  const out = join(deps.stateDir, SELFTEST_DIR);
  const argv = [
    runner,
    '--battery',
    bateria,
    '--repeats',
    repeats,
    '--out',
    out,
    '--label',
    'selftest-pc',
    '--min-global',
    '0.95',
    '--min-critical',
    '1',
    '--max-flaky',
    '0',
    ...(only ? ['--only', only] : []),
  ];
  const run =
    deps.run ??
    ((a: readonly string[]): number => {
      const r = spawnSync(process.execPath, a as string[], { stdio: 'inherit' });
      return r.status ?? 2;
    });
  const codeBateria = run(argv);
  let sondasFallan = false;
  let resumenSondas = '';
  if (conSondas && codeBateria !== 2) {
    const rs = await (deps.sondas ?? (() => correrSondasRed({ stateDir: deps.stateDir })))();
    resumenSondas = textoSondas(rs);
    log(`Sondas de red real:\n${resumenSondas}`);
    sondasFallan = rs.some((r) => r.estado === 'fallo');
  }
  const code = codeBateria === 0 && sondasFallan ? 1 : codeBateria;

  if (code === 1 && aviso) {
    const g = only ? null : readGlobal(out);
    const numeros = g ? ` ${g.passes}/${g.runs} tiradas` : '';
    const parcial = only
      ? ` (pasada PARCIAL del flujo ${only}: no sustituye al informe global)`
      : '';
    const sondasTxt = sondasFallan
      ? ' Fallan sondas de red real (web o YouTube por el proxy).'
      : '';
    const nota = await avisar(
      `Selftest de Asistenta: NO CUMPLE${numeros} (umbral 95% global, 100% críticos, sin flakes)${parcial}.${sondasTxt} Informe: ${out}`,
      deps,
    );
    if (nota !== 'aviso enviado') log(nota);
  }
  return code;
}
