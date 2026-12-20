// Comandos locales y pausa del daemon, extraídos de cli.ts (troceo PR5).

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { briefingDoctorLine } from '../briefing-env.js';
import {
  vaultEmptyValueText,
  vaultListText,
  vaultMissingText,
  vaultSplitValueText,
  vaultUsageText,
} from '../cli-messages.js';
import { OPENGYM_PAIR_USAGE, OPENGYM_USAGE } from '../cli-uso.js';
import { comandoConexiones } from '../conexiones/comando.js';
import { RegistroConexiones, vaultTokenStore } from '../conexiones/ficha.js';
import { persistenciaEnFichero, persistenciaUsosEnFichero } from '../conexiones/persistencia.js';
import { type Config, loadConfig } from '../config.js';
import type { ControlStartup } from '../controlled-daemon.js';
import { PersonalAgent } from '../core/agent.js';
import {
  type BudgetBrakeRun,
  BudgetBrakeStore,
  budgetBrakeDecision,
  cheapModelFor,
} from '../core/budget-brake.js';
import { harnessToolOptions, resolveHarness } from '../core/harness.js';
import { checkProviderKey } from '../core/provider.js';
import { baseTools } from '../core/tool-registry.js';
import { usageToday } from '../core/usage.js';
import { delegateTool } from '../daemon/delegate-tool.js';
import {
  approvalsDbPath,
  protectedPaths,
  secretFilePaths,
  secretStatePaths,
} from '../daemon/gate.js';
import { localDay, localTimeZone } from '../datecontext.js';
import { Store } from '../db.js';
import { envHashDoctorLine } from '../doctor-env-hash.js';
import { envUnknownKeysDoctorLine } from '../doctor-env-keys.js';
import { envLinesDoctorLine } from '../doctor-env-lines.js';
import { installDoctorLines } from '../doctor-install.js';
import { doctorLinesEs } from '../doctor-labels.js';
import { doctorFetch, telegramDoctorLines } from '../doctor-telegram.js';
import { envNumbersDoctorLine, envSwitchesDoctorLine } from '../env-flags.js';
import { addHypothesis, runEvolution } from '../evolve/run.js';
import { createFactorySync } from '../factory/loader.js';
import { assertNotRunning, installLifecycle } from '../lifecycle.js';
import { providerKeySource } from '../llm-health.js';
import { log } from '../log.js';
import { mcpHttpDoctorLines } from '../mcp/http-client.js';
import { mcpResourcesDoctorLines } from '../mcp/tools.js';
import { ENTRY_SEPARATOR, MemorySnapshot } from '../memory/snapshot.js';
import { openGymCliError, openGymPaired } from '../opengym/cli-text.js';
import { makeOpenGymClient, NOT_CONFIGURED, pairOpenGym } from '../opengym/setup.js';
import { panelDoctorLines } from '../panel-doctor.js';
import { readPanelToken } from '../panel-token.js';
import { ensureDirs, paths } from '../paths.js';
import { Gate } from '../permissions.js';
import { desktopEnabled } from '../platform.js';
import { listCaptureDevices } from '../screen/media.js';
import { ffmpegAvailable } from '../screen/recorder.js';
import { WindowsScreen } from '../screen/windows.js';
import { missingPieceMessage } from '../setup-missing.js';
import { timeZoneDoctorLine } from '../timezone-doctor.js';
import { sandboxDoctorLines } from '../tools/shell-sandbox.js';
import { listWindows } from '../tools/windows.js';
import {
  initVault,
  unlock,
  vaultDelete,
  vaultExists,
  vaultGet,
  vaultList,
  vaultSet,
} from '../vault.js';
import { resolveOwnerUserId } from '../vigilante.js';
import { precargarOnnxRuntime } from '../voice/sherpa.js';
import { SMALL_STT_MODEL, sttModelFromEnv, whisperCached } from '../voice/stt.js';
import { voiceTtsDoctorValue } from '../voice/voz-local.js';

export async function evolveCommand(args: string[]): Promise<number> {
  ensureDirs();
  const i = args.indexOf('--idea');
  const idea = i >= 0 ? args.slice(i + 1).join(' ') : '';
  try {
    if (idea.trim()) addHypothesis(paths.state, idea);
    const out = await runEvolution({
      stateDir: paths.state,
      log: (m) => process.stderr.write(`${m}\n`),
    });
    process.stdout.write(`${out.text}\n`);
    return out.report || !process.env.PA_EVOLVE_PROPOSER ? 0 : 1;
  } catch (err) {
    process.stderr.write(`evolve: ${(err as Error).message}\n`);
    return 1;
  }
}

export async function openGymCommand(args: string[]): Promise<number> {
  ensureDirs();
  const [sub, a, b] = args;
  try {
    if (sub === 'pair') {
      const code = b ?? a;
      if (!code) {
        process.stderr.write(`${OPENGYM_PAIR_USAGE}\n`);
        return 2;
      }
      const host = await pairOpenGym(b ? a : undefined, code);
      process.stdout.write(`${openGymPaired(host)}\n`);
      return 0;
    }
    if (sub === 'status') {
      const client = await makeOpenGymClient();
      if (!client) {
        process.stdout.write(`${NOT_CONFIGURED}\n`);
        return 1;
      }
      const { state, rev } = await client.getState();
      process.stdout.write(
        state
          ? `conectado a openGym (revisión ${rev})\n`
          : 'conectado, pero sin datos sincronizados\n',
      );
      return 0;
    }
  } catch (err) {
    process.stderr.write(`${openGymCliError(err)}\n`);
    return 1;
  }
  process.stderr.write(`${OPENGYM_USAGE}\n`);
  return 2;
}

/** pa conexiones [conectar github dueño/repo…]: conectar cuentas sin pegar secretos en el chat. */
export async function conexionesCli(args: string[]): Promise<number> {
  ensureDirs();
  const { readSecretStdin } = await import('../vault-stdin.js');
  const { createInterface } = await import('node:readline/promises');
  const registro = new RegistroConexiones({
    tokens: vaultTokenStore({ vaultGet, vaultSet, vaultDelete }),
    persistencia: persistenciaEnFichero(join(paths.state, 'conexiones.json')),
    persistenciaUsos: persistenciaUsosEnFichero(join(paths.state, 'conexiones-usos.json')),
  });
  return comandoConexiones(args, {
    registro,
    leerToken: () => readSecretStdin(process.stdin),
    preguntar: process.stdin.isTTY
      ? async (texto) => {
          const rl = createInterface({ input: process.stdin, output: process.stderr });
          try {
            return /^(s|sí|si|y|yes)$/i.test((await rl.question(`${texto} [s/N] `)).trim());
          } finally {
            rl.close();
          }
        }
      : null,
    out: (t) => void process.stdout.write(t),
    err: (t) => void process.stderr.write(t),
  });
}

export async function vaultCommand(args: string[]): Promise<number> {
  if (args[0] === 'set-stdin') {
    const { setVaultFromStdin } = await import('../vault-stdin.js');
    await setVaultFromStdin(args.slice(1), process.stdin, async (key, value) => {
      ensureDirs();
      await vaultSet(key, value);
    });
    process.stdout.write('Secreto guardado. No se muestra su valor.\n');
    return 0;
  }
  ensureDirs();
  const [sub, key, value] = args;

  if (sub === 'init') {
    await initVault();
    process.stdout.write(`Caja fuerte creada en ${paths.vault}\n`);
    return 0;
  }
  if (sub === 'set') {
    if (!key || value === undefined) {
      process.stderr.write(
        'Uso: pa vault set <nombre> <valor>  (mejor: pa vault set-stdin <nombre>, así el valor no queda en el historial)\n',
      );
      return 2;
    }
    if (args.length > 3) {
      // Sin comillas, «pa vault set <nombre> abcd efgh ijkl mnop» llegaba en
      // trozos y se guardaba solo «abcd», sin avisar. Mejor no guardar nada.
      process.stderr.write(vaultSplitValueText(args.length - 2));
      return 2;
    }
    if (!value.trim()) {
      // «pa vault set <nombre> %VAR%» con la variable vacía guardaba una clave vacía.
      process.stderr.write(vaultEmptyValueText());
      return 2;
    }
    await vaultSet(key, value);
    process.stdout.write(`Guardado: ${key}\n`);
    return 0;
  }
  if (sub === 'get') {
    if (!key) {
      process.stderr.write('Uso: pa vault get <nombre>\n');
      return 2;
    }
    const v = await vaultGet(key);
    if (v === undefined) {
      process.stderr.write(vaultMissingText(key));
      return 1;
    }
    process.stdout.write(`${v}\n`);
    return 0;
  }
  if (sub === 'list') {
    process.stdout.write(vaultListText(await vaultList()));
    return 0;
  }
  if (sub === 'rm') {
    if (!key) {
      process.stderr.write('Uso: pa vault rm <nombre>\n');
      return 2;
    }
    const removed = await vaultDelete(key);
    process.stdout.write(removed ? `Borrado: ${key}\n` : vaultMissingText(key));
    return removed ? 0 : 1;
  }
  process.stderr.write(vaultUsageText(sub));
  return 2;
}

/**
 * Foto real para onboarding/doctor/auditoría: de la caja fuerte solo
 * nombres y conteos, del token del panel solo su veredicto. Ningún
 * secreto entra en el snapshot ni sale en los textos.
 */
export function snapshotDepsIntegracion() {
  return {
    vaultKeys: () => vaultList(),
    allowlistCount: async () =>
      ((await vaultGet('telegram:allowedUserIds')) ?? '')
        .split(',')
        .map((x) => Number(x.trim()))
        .filter((n) => Number.isInteger(n) && n > 0).length,
    duenoIdentificado: async () =>
      Boolean((await vaultGet('vigilante:ownerUserId'))?.trim()) ||
      Boolean((await vaultGet('telegram:allowedUserIds'))?.trim()),
    panelToken: () => readPanelToken(paths.state),
    daemonCorriendo: () => {
      try {
        return existsSync(paths.pidFile);
      } catch {
        return false;
      }
    },
  };
}

export async function doctorCommand(): Promise<number> {
  ensureDirs();
  const lines: string[] = [];
  lines.push(...installDoctorLines());
  lines.push(`state dir       ${paths.state}`);
  lines.push(
    `vault           ${vaultExists() ? 'creado' : 'FALTA (doble clic en instalar.bat, o pa vault init)'}`,
  );

  const keySrc = await providerKeySource(loadConfig().baseUrl);
  lines.push(
    `provider key    ${keySrc.source === 'unset' ? `sin poner (${keySrc.hint})` : keySrc.source === 'vault' ? 'guardada en tus claves' : 'puesta en el .env'}`,
  );
  if (vaultExists()) lines.push(...(await telegramDoctorLines(vaultGet, doctorFetch())));
  lines.push(timeZoneDoctorLine());
  {
    const { asistentaInstances, instanceChecksEnabled, instancesDoctorLine, listProcesses } =
      await import('../instancias.js');
    if (instanceChecksEnabled()) {
      const extra = instancesDoctorLine(asistentaInstances(await listProcesses()).daemons.length);
      if (extra) lines.push(extra);
    }
  }
  if (desktopEnabled()) {
    lines.push(
      `shell           ${hasPwsh() ? 'PowerShell 7' : 'PowerShell 5.1 (funciona; con PowerShell 7 va mejor)'}`,
    );

    const screen = new WindowsScreen();
    try {
      const size = await screen.screenSize();
      lines.push(`screen          ${size.width}x${size.height}`);
      const shot = await screen.screenshot();
      lines.push(`screenshot      funciona (${shot.width}x${shot.height})`);
    } catch (err) {
      lines.push(
        `screenshot      FALLA: no pude capturar la pantalla${(err as NodeJS.ErrnoException | undefined)?.code ? ` (${(err as NodeJS.ErrnoException).code})` : ''}`,
      );
    } finally {
      await screen.dispose();
    }

    // Screen recording is what makes /watch work, and its absence is invisible until
    // someone asks for a video of their screen.
    lines.push(
      `screen video    ${ffmpegAvailable() ? 'funciona' : 'FALTA ffmpeg-static (/watch no funcionará)'}`,
    );

    // Voice is opt-in at the point of use, so the only useful question is whether the
    // model is already cached. A cold cache means the first voice note pays a download.
    const sttModel = sttModelFromEnv();
    const sttName = sttModel === SMALL_STT_MODEL ? 'whisper-small' : 'whisper-large-v3-turbo';
    lines.push(
      `voice stt       ${sttName}: ${whisperCached(sttModel) ? 'modelo descargado' : 'modelo aún sin descargar (lo baja la primera nota de voz, necesita internet)'}`,
    );
    lines.push(`voice tts       ${voiceTtsDoctorValue()}`);

    // Camera and microphone, because "no encuentro ninguna cámara" at the moment the
    // user asks to be filmed is a much worse answer than this line.
    const devices = await listCaptureDevices().catch(() => ({ video: null, audio: null }));
    lines.push(`camera          ${devices.video ?? 'NO ENCONTRADA (/camera no funcionará)'}`);
    lines.push(
      `microphone      ${devices.audio ?? 'NO ENCONTRADO (/mic y la palabra de activación no funcionarán)'}`,
    );
    lines.push(
      `wake word       «${(await vaultGet('agent:wakeWord'))?.trim() || 'asistenta'}» (${
        (await vaultGet('agent:wake')) === 'off' ? 'apagada' : 'encendida'
      })`,
    );
  } else {
    lines.push(
      'desktop         off (modo servidor, PA_DESKTOP=off): no miro pantalla, cámara ni micrófono',
    );
  }

  lines.push(...(await sandboxDoctorLines()));
  lines.push(...panelDoctorLines());
  const { subsistemasDoctorLines } = await import('../doctor-subsistemas.js');
  lines.push(...(await subsistemasDoctorLines().catch(() => [])));
  lines.push(...(await mcpHttpDoctorLines()));
  lines.push(...mcpResourcesDoctorLines());

  const chromiumDir = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright');
  lines.push(
    `browser         ${existsSync(chromiumDir) ? 'chromium instalado' : 'FALTA (ejecuta: npx playwright install chromium)'}`,
  );
  lines.push(`cron            ${loadConfig().cron.length} tarea(s) programada(s) en PA_CRON`);
  if (process.platform === 'win32') {
    // Docker/OpenCode local encendido yendo por la nube: RAM gastada para nada (docker-local.ts).
    const { localLlmContainerRunning, unusedLocalLlmDoctorLine } = await import(
      '../docker-local.js'
    );
    const docker = unusedLocalLlmDoctorLine(
      loadConfig().providerPreset ?? 'opencode',
      await localLlmContainerRunning(),
    );
    if (docker) lines.push(docker);
  }
  lines.push(
    `verify actions  ${loadConfig().verifyActions ? 'activado (2 capturas extra por cada acción de teclado o ratón)' : 'desactivado'}`,
  );
  // La hora real del resumen: si el dueño dijo «no me escribas antes de las 10», sale a las 10.
  lines.push(
    briefingDoctorLine(
      process.env,
      new MemorySnapshot({ dir: paths.perfil }).load().split(ENTRY_SEPARATOR),
    ),
  );
  const switchesLine = envSwitchesDoctorLine();
  if (switchesLine) lines.push(switchesLine);
  const numbersLine = envNumbersDoctorLine();
  if (numbersLine) lines.push(numbersLine);
  const hashLine = envHashDoctorLine();
  if (hashLine) lines.push(hashLine);
  const unknownKeysLine = envUnknownKeysDoctorLine();
  if (unknownKeysLine) lines.push(unknownKeysLine);
  const envLinesLine = envLinesDoctorLine();
  if (envLinesLine) lines.push(envLinesLine);
  lines.push(
    (await import('../dictado/doctor.js')).dictadoDoctorLine(
      process.env,
      process.platform,
      desktopEnabled(),
    ),
  );

  if (desktopEnabled()) {
    const windows = await listWindows().catch(() => []);
    lines.push(
      `open windows    ${windows.length ? windows.map((w) => w.title).join(' | ') : 'ninguna detectada'}`,
    );
  }

  process.stdout.write(`${doctorLinesEs(lines).join('\n')}\n`);
  // Doctor + auditoría de seguridad sobre la foto real (onboarding).
  const { doctorSeccionIntegracion } = await import('../integracion/index.js');
  process.stdout.write(await doctorSeccionIntegracion(snapshotDepsIntegracion()));
  return 0;
}

function hasPwsh(): boolean {
  return (
    existsSync(`${process.env.USERPROFILE}\\.local\\pwsh\\pwsh.exe`) ||
    existsSync('C:\\Program Files\\PowerShell\\7\\pwsh.exe')
  );
}

/**
 * Freno de presupuesto diario (F2) para `pa` local (REPL y `pa run`): la misma
 * decisión que el daemon, leyendo el mismo `<estado>/budget-brake.json`. Sin
 * esto, un `pa run` gastaría con el modelo principal aunque el freno estuviera activo.
 */
function localBudgetBrake(config: Config): () => BudgetBrakeRun | null {
  const store = new BudgetBrakeStore(join(paths.state, 'budget-brake.json'));
  return () => {
    const decision = budgetBrakeDecision({
      mode: config.budgetMode,
      budgetEur: config.dailyBudgetEur,
      todayCostEur: usageToday().costEur,
      overrideDay: store.overrideDay(),
      today: localDay(),
    });
    if (!decision.active) return null;
    const cheap = cheapModelFor(config, config.model);
    return cheap ? { model: cheap, reason: decision.reason } : null;
  };
}

/**
 * The vertical slice: one agent, console input, gate armed, tools registered.
 * Everything else (channels, scheduler) plugs in behind this same shape.
 */
export async function chatCommand(control?: ControlStartup): Promise<number> {
  // Windows: onnxruntime-node primero, antes que sherpa o whisper (ver sherpa.ts).
  precargarOnnxRuntime();
  ensureDirs();
  const config = loadConfig();

  if (!vaultExists()) {
    process.stderr.write(`${missingPieceMessage('vault')}\n`);
    return 1;
  }
  await unlock();

  // Refuse to run twice: a second instance sharing channel credentials gets logged out.
  assertNotRunning(paths.state, 'agent');

  // Sin clave del modelo, fallar YA: antes de beginResources no hay nada abierto y
  // la consola queda libre al momento (antes, 15 s de retención fail-closed).
  await checkProviderKey(config);
  control?.beginResources();
  const store = new Store();
  store.sweepExpired();

  const gate = new Gate({
    allow: ['read', 'list', 'fetch', 'done', 'delegate'],
    // Reading the screen and reading a public web page are not changes to the world, so
    // approval. Acting on it does.
    allowActions: ['computer:screenshot', 'computer:move'],
    protectedPaths: protectedPaths(),
    secretPaths: secretStatePaths(),
    secretFiles: secretFilePaths(),
    maxAmountCents: 30_000,
    // Reads the same standing grants the daemon writes, and nothing more: the console
    // has no scope buttons, so it never records one. They apply here because "always"
    // is a statement about the tool, not about the process that happened to ask.
    dbPath: approvalsDbPath(),
    // Console mode has a human at the keyboard, so asking is always possible.
    approver: async (call, reason) => {
      const answer = await askYesNo(`allow ${call.tool}? (${reason})`);
      return answer;
    },
  });

  const screen = new WindowsScreen();
  // The session every approval is scoped to. The computer tool's batch gate must
  // use the SAME session the agent below is created with, or a batch's sub-actions
  // would miss the approvals and grant windows the outer call already earned. With
  // no gate at all the batch fails closed and runs nothing, which is exactly the
  // bug this wiring prevents.
  const sessionId = 'local';
  let factorySyncLocal: () => Promise<void> = async () => {};
  const tools = baseTools({
    config,
    screen,
    computerGate: (call) => gate.check(sessionId, { ...call, actor: 'asistenta' }),
    delegate: delegateTool(config),
    onFactoryChange: () => void factorySyncLocal(),
  });

  // Mismo harness que el daemon: antes `pa chat`/`pa run` mandaban todos los
  // esquemas eager en cada turno, también con modelo fuerte.
  const harness = resolveHarness(process.env, config);
  const toolOptions = harnessToolOptions(harness, process.env);
  log.info('harness', {
    mode: harness.mode,
    requested: harness.requested,
    reason: harness.reason,
    deferTools: toolOptions.deferTools,
    autoLoadTools: toolOptions.autoLoadTools,
  });
  const agent = await PersonalAgent.create(config, tools, gate, 'local', {
    sessionId,
    ...toolOptions,
    // Freno de presupuesto diario (F2): como en el daemon.
    budgetBrake: localBudgetBrake(config),
  });
  factorySyncLocal = createFactorySync(
    (t) => agent.registerFactoryTool(t),
    (n) => agent.unregisterFactoryTool(n),
  );
  await factorySyncLocal();

  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
  let activeTurn: Promise<unknown> | undefined;
  const lifecycle = installLifecycle({
    name: 'agent',
    onShutdown: async () => {
      agent.abort('external');
      rl.close();
      await activeTurn?.catch(() => {});
      await screen.dispose();
      store.close();
      log.info('shutdown complete');
    },
  });

  control?.attach(lifecycle);
  control?.ready();
  rl.prompt();

  for await (const line of rl) {
    const text = line.trim();
    if (text === '/quit' || text === '/exit') break;
    if (!text) {
      rl.prompt();
      continue;
    }
    try {
      const pending = agent.run(text);
      activeTurn = pending;
      const result = await pending;
      activeTurn = undefined;
      log.info('turn done', {
        tools: result.toolCalls,
        blocked: result.blocked,
        stopReason: result.stopReason,
        error: result.error,
      });
    } catch (err) {
      log.error('turn threw', { err });
    }
    rl.prompt();
  }

  rl.close();
  lifecycle.stop('stdin-closed');
  await lifecycle.done;
  return 0;
}

async function askYesNo(question: string): Promise<boolean> {
  const { createInterface } = await import('node:readline');
  process.stdout.write(`${question} [y/N] `);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((r) => rl.question('', r));
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

export async function runCommand(prompt: string): Promise<number> {
  if (!prompt.trim()) {
    process.stderr.write('usage: pa run "<prompt>"\n');
    return 2;
  }
  ensureDirs();
  const config = loadConfig();
  if (!vaultExists()) {
    process.stderr.write(`${missingPieceMessage('vault')}\n`);
    return 1;
  }
  await unlock();

  const store = new Store();
  const gate = new Gate({
    allow: ['read', 'list', 'fetch', 'done', 'delegate'],
    // Reading the screen and reading a public web page are not changes to the world, so
    // approval. Acting on it does.
    allowActions: ['computer:screenshot', 'computer:move'],
    protectedPaths: protectedPaths(),
    secretPaths: secretStatePaths(),
    secretFiles: secretFilePaths(),
    maxAmountCents: 30_000,
    // Unattended one-shot run: there is no human at the keyboard, so anything that
    // would need approval is refused rather than guessed at. Screenshot and read
    // stay available, which is enough for reconnaissance without letting the agent
    // change anything.
    //
    // No dbPath on purpose. `pa run` is documented as unattended and read-only: it has
    // no approver, so a standing `always` for `shell` granted over Telegram would turn
    // a deliberate refusal here into silent command execution. The standing grants
    // belong to the modes where a human is present to make them.
    approver: undefined,
  });
  const screen = new WindowsScreen();
  // Same wiring as chatCommand: the batch gate has to share the agent's session so
  // sub-actions see the same decisions, and an unwired gate blocks every batch.
  const sessionId = 'run';
  let factorySyncRun: () => Promise<void> = async () => {};
  const tools = baseTools({
    config,
    screen,
    computerGate: (call) => gate.check(sessionId, { ...call, actor: 'asistenta' }),
    delegate: delegateTool(config),
    onFactoryChange: () => void factorySyncRun(),
  });

  // Mismo harness que el daemon: antes `pa chat`/`pa run` mandaban todos los
  // esquemas eager en cada turno, también con modelo fuerte.
  const harness = resolveHarness(process.env, config);
  const toolOptions = harnessToolOptions(harness, process.env);
  log.info('harness', {
    mode: harness.mode,
    requested: harness.requested,
    reason: harness.reason,
    deferTools: toolOptions.deferTools,
    autoLoadTools: toolOptions.autoLoadTools,
  });
  const agent = await PersonalAgent.create(config, tools, gate, 'local', {
    sessionId,
    ...toolOptions,
    // Freno de presupuesto diario (F2): como en el daemon.
    budgetBrake: localBudgetBrake(config),
  });
  factorySyncRun = createFactorySync(
    (t) => agent.registerFactoryTool(t),
    (n) => agent.unregisterFactoryTool(n),
  );
  await factorySyncRun();
  const result = await agent.run(prompt);

  // The final answer goes to stdout as plain text so `pa run` is usable in a
  // pipeline; the JSON log lines above it are the machine-readable channel.
  if (result.text.trim()) process.stdout.write(`${result.text.trim()}\n`);
  if (result.error) {
    process.stderr.write(`run failed: ${result.error}\n`);
  }

  await screen.dispose();
  store.close();
  return result.error ? 1 : 0;
}

/**
 * The daemon.
 *
 * One agent per authorised chat, kept in a map keyed by chat. That matters for two
 * reasons: each chat has its own conversation history, and the gate's "approved
 * once" memo is scoped per session, so approving a click in one chat never carries
 * over to another.
 *
 * Serialised per chat. Two turns running concurrently in the same conversation
 * would interleave tool calls against the same desktop cursor, which is exactly how
 * an agent ends up clicking something it did not mean to.
 */

/**
 * The daemon.
 *
 * Conversations are threads, not chats. The user can drop several independent
 * requests and each is answered in its own context, quoting the message it answers,
 * which is the whole point: a chat-scoped agent can only ever hold one conversation,
 * so a second request either contaminates the first or waits behind it.
 *
 * Two ordering rules, and the difference matters:
 *
 * - Turns inside one thread are serialised, so a conversation never talks over
 *   itself.
 * - Turns in *different* threads run concurrently, but every tool that touches the
 *   machine (mouse, keyboard, shell, browser, writes) runs under one mutex. There is
 *   exactly one cursor and one screen, so two conversations may think at the same
 *   time but may never act at the same time.
 */

// «🔄 Buscar actualización ahora», /actualizar y la herramienta «actualizarme»: uno por
// daemon (recuerda la búsqueda en marcha, así dos toques no lanzan dos actualizadores).
let updateButtonPress:
  | ReturnType<typeof import('../autoupdate-boton.js').createUpdateButton>
  | undefined;

export async function pressUpdateButton(
  data: string,
  isOwner: boolean,
): Promise<import('../autoupdate-boton.js').UpdateButtonReply> {
  const { createUpdateButton } = await import('../autoupdate-boton.js');
  const { autostartRepo } = await import('../autostart.js');
  updateButtonPress ??= createUpdateButton({
    stateDir: paths.state,
    platform: process.platform,
    env: process.env,
    now: Date.now,
    // Aparte y desligado: espera a que acabe el turno, para este daemon, instala y lo
    // vuelve a arrancar (y vuelve atrás si algo falla).
    launch: (onExit, expectedCommit) => {
      const child = spawn(
        process.execPath,
        [
          join(autostartRepo(), 'dist', 'cli.js'),
          'autoupdate',
          'boton',
          ...(expectedCommit ? [expectedCommit] : []),
        ],
        { detached: true, stdio: 'ignore', windowsHide: true },
      );
      child.once('exit', onExit);
      child.once('error', onExit);
      child.unref();
    },
  });
  return updateButtonPress({ data, isOwner });
}

export async function serveSiPausa(deps: {
  token: string;
  allowed: number[];
  control?: ControlStartup;
}): Promise<number | null> {
  const { token, allowed, control } = deps;
  // PC en pausa (⏸️ de Telegram, pausa-pc.ts): solo Telegram para el dueño, hasta «Levantar».
  // Va antes del modelo: en pausa no se carga nada más, ni siquiera el proveedor.
  {
    const { readPausa } = await import('../pausa-pc.js');
    if (readPausa(paths.state) && process.env.PA_QA_CHANNEL !== '1') {
      const { servePausa } = await import('../pausa-cli.js');
      const ownerSet = Number((await vaultGet('vigilante:ownerUserId').catch(() => ''))?.trim());
      return servePausa({
        stateDir: paths.state,
        token,
        allowed,
        ownerId: resolveOwnerUserId(
          allowed,
          Number.isSafeInteger(ownerSet) && ownerSet > 0 ? ownerSet : null,
        ),
        control,
        timeZone: localTimeZone(),
      });
    }
  }
  return null;
}
