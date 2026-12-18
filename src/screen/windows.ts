import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { childEnv } from '../child-env.js';
import { log } from '../log.js';
import { sliceSafe } from '../text.js';
import type { ScreenBackend } from '../tools/computer.js';
import { TypePartialCancel, UiaOutcomeUnknown, VerifiedTypeTargetLost } from '../tools/computer.js';
import { focoScript, parseFoco, type VentanaFoco } from './foco.js';
import {
  escapeForSendKeys,
  highFunctionKeyVirtualKeys,
  parseKeyChord,
  splitAsciiSegments,
  winChordVirtualKeys,
} from './keys.js';
import {
  type PsHost,
  PsHostLost,
  PsScriptError,
  recordPsLatency,
  sharedPsHost,
} from './ps-host.js';
import { psString } from './ps-string.js';
import {
  decideRefind,
  type ElementLookup,
  elementIdentityResolvePs,
  expectedElementOf,
  focusScript,
  type MarkBox,
  mapDpiFix,
  mapScript,
  marksScript,
  parseFocus,
  parseMap,
  parseRefind,
  parseUiaPatternResult,
  refindScript,
  resolveElementLookup,
  type UiaControlPatternAction,
  type UiaPatternResult,
  type UiMap,
  uiaControlPatternScript,
} from './ui-map.js';
import { jpegGeometry, parseCaptureGeometry, physicalScript } from './windows-geometry.js';

const execFileAsync = promisify(execFile);

type PsResult = { stdout: string; stderr: string };

/** Camino de siempre: un `powershell.exe` por llamada. */
async function spawnPowerShell(script: string): Promise<PsResult> {
  try {
    return await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        encoding: 'utf8',
        env: childEnv(),
        maxBuffer: 16 * 1024 * 1024,
        timeout: POWERSHELL_TIMEOUT_MS,
        windowsHide: true,
      },
    );
  } catch (err) {
    throw powerShellError(err);
  }
}

/**
 * Ejecutor por defecto: un PowerShell persistente (ps-host.ts) con vuelta automática al
 * camino de siempre. `PA_PS_HOST=0` lo apaga. Tras 3 fallos del host (no arranca, muere,
 * no contesta) se desactiva hasta reiniciar. La latencia de cada llamada, con el host y
 * sin él, se anota para compararlas en el log (`powershell latency`).
 */
export function defaultRunner(
  env: NodeJS.ProcessEnv = process.env,
  host: PsHost | null = env.PA_PS_HOST === '0' ? null : sharedPsHost(),
  spawnRun: (script: string) => Promise<PsResult> = spawnPowerShell,
): (script: string) => Promise<PsResult> {
  let failures = 0;
  const timed = async (mode: 'host' | 'spawn', run: () => Promise<PsResult>): Promise<PsResult> => {
    const t0 = performance.now();
    const result = await run();
    recordPsLatency(mode, performance.now() - t0);
    return result;
  };
  return async (script) => {
    if (host && failures < 3) {
      try {
        return await timed('host', () => host.run(script));
      } catch (err) {
        if (err instanceof PsScriptError) throw powerShellError({ stderr: err.errorText, code: 1 });
        failures += 1;
        log.warn('powershell host failed', { failures, err: String(err) });
        if (failures >= 3) host.close();
        if (err instanceof PsHostLost) {
          // El script pudo haber corrido a medias: no se repite a ciegas.
          throw powerShellError(err.cut ? { killed: true } : { stderr: err.message, code: 1 });
        }
        // PsHostUnavailable: el script no se envió, se usa el camino de siempre.
      }
    }
    return timed('spawn', () => spawnRun(script));
  };
}

/**
 * Windows screen backend.
 *
 * Deliberately PowerShell/.NET rather than robotjs or nut.js:
 * - nut.js's element-inspector (the UI Automation part we would want later) is a
 *   paid plugin, and its prebuilt binaries are not free.
 * - robotjs is CJS with native prebuilds and its capture path is not what we use.
 * - System.Drawing and SendInput are already on the machine, so this adds no native
 *   dependency and nothing to rebuild when Node is upgraded.
 *
 * The cost is a PowerShell round trip per action (~100-300ms). At one or two
 * screenshots per step that is acceptable; if latency shows up later, the fix is a
 * small native helper, not a rewrite.
 */
/** mouse_event flags for each button. Anything else is refused, never guessed. */
const MOUSE_FLAGS: Record<string, { down: string; up: string }> = {
  left: { down: '0x0002', up: '0x0004' },
  right: { down: '0x0008', up: '0x0010' },
  middle: { down: '0x0020', up: '0x0040' },
};

/** Down/up flags for a button name (case-insensitive). Throws on an unknown button. */
export function mouseButtonFlags(button: string): { down: string; up: string } {
  const flags = MOUSE_FLAGS[button.trim().toLowerCase()];
  if (!flags) {
    throw new Error(`botón de ratón desconocido: "${button}" (usa left, right o middle)`);
  }
  return flags;
}

/** Read a non-negative millisecond override from env, clamped to `max`. */
function envMs(env: NodeJS.ProcessEnv, name: string, fallback: number, max: number): number {
  const raw = Number(env[name]);
  if (!Number.isFinite(raw) || raw < 0) return fallback;
  return Math.min(max, Math.round(raw));
}

/**
 * Pausa tras colocar el cursor antes de un clic y entre clics repetidos (ms).
 * `PA_COMPUTER_CLICK_SETTLE_MS`, por defecto 0: `SetCursorPos` es síncrono y el
 * `Start-Sleep` fijo de 40 ms delante y detrás era tiempo muerto en cada clic.
 */
export function clickSettleMs(env = process.env): number {
  return envMs(env, 'PA_COMPUTER_CLICK_SETTLE_MS', 0, 1000);
}

/**
 * Pausa tras colocar el cursor antes de una muesca de rueda y entre muescas (ms).
 * `PA_COMPUTER_SCROLL_SETTLE_MS`, por defecto 0: los eventos de rueda se encolan.
 */
export function scrollSettleMs(env = process.env): number {
  return envMs(env, 'PA_COMPUTER_SCROLL_SETTLE_MS', 0, 1000);
}

/**
 * Pausa tras colocar el cursor antes de pulsar el botón en un arrastre (ms).
 * `PA_COMPUTER_DRAG_SETTLE_MS`, por defecto 0.
 */
export function dragSettleMs(env = process.env): number {
  return envMs(env, 'PA_COMPUTER_DRAG_SETTLE_MS', 0, 1000);
}

/**
 * Pausa entre los movimientos interpolados de un arrastre (ms).
 * `PA_COMPUTER_DRAG_STEP_MS`, por defecto 10 (antes 25): da tiempo a que el
 * destino vea el arrastre sin los ~300 ms fijos de antes.
 */
export function dragStepMs(env = process.env): number {
  return envMs(env, 'PA_COMPUTER_DRAG_STEP_MS', 10, 200);
}

export class WindowsScreen implements ScreenBackend {
  private readonly runPowerShell: (script: string) => Promise<{ stdout: string; stderr: string }>;
  constructor(runPowerShell?: (script: string) => Promise<{ stdout: string; stderr: string }>) {
    this.runPowerShell = runPowerShell ?? defaultRunner();
  }
  #tempDir: string | null = null;
  /**
   * Downscaling policy for the next capture. Native capture at 1080p costs ~2.9k
   * tokens per image and a long run carries dozens of them; at 1280 on the long
   * edge the same screen reads at ~1.5k. The computer tool sets this from config.
   */
  #maxEdge = 0;
  /**
   * Real desktop size reported by the last successful capture. `screenSize()`
   * used to spend an extra `PA_SIZE` round trip right before that same capture;
   * the native width/height the JPEG was taken from are already the answer.
   * Cache is replaced (invalidated) whenever a capture reports new geometry, so
   * `assertSameDesktop` still sees a resolution/monitor change.
   */
  #nativeSize: { width: number; height: number; originX?: number; originY?: number } | null = null;

  /** Applies screenshot scaling to every subsequent capture. 0 disables it. */
  setScaling(maxEdge: number): void {
    this.#maxEdge = maxEdge;
  }

  async screenshot(opts: { marks?: readonly MarkBox[] } = {}): Promise<{
    image: Buffer;
    mimeType: string;
    /** Size of the returned image. Coordinates the model uses are in this space. */
    width: number;
    height: number;
    /** Real desktop size, needed to convert image coordinates into real ones. */
    nativeWidth: number;
    nativeHeight: number;
    /** Virtual desktop origin (can be negative on multi-monitor setups). */
    originX?: number;
    originY?: number;
  }> {
    const dir = this.#temp();
    const out = join(dir, `shot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`);
    try {
      const { stdout } = await this.#physicalPs(
        captureScript(out, this.#maxEdge, opts.marks ?? []),
      );
      if (!existsSync(out)) {
        throw new Error(
          'screen capture produced no file (is there an interactive desktop session?)',
        );
      }
      const jpeg = readFileSync(out);
      const geometry = parseCaptureGeometry(stdout);
      const actual = jpegGeometry(jpeg);
      if (actual.width !== geometry.width || actual.height !== geometry.height) {
        throw new Error('JPEG y geometría no coinciden; no se puede mapear el cursor.');
      }
      this.#nativeSize = {
        width: geometry.nativeWidth,
        height: geometry.nativeHeight,
        ...(geometry.originX !== undefined ? { originX: geometry.originX } : {}),
        ...(geometry.originY !== undefined ? { originY: geometry.originY } : {}),
      };
      return { image: jpeg, mimeType: 'image/jpeg', ...geometry };
    } finally {
      try {
        rmSync(out, { force: true });
      } catch {
        // mejor esfuerzo: dispose() limpia el directorio temporal completo al cerrar
      }
    }
  }

  async screenSize(): Promise<{
    width: number;
    height: number;
    originX?: number;
    originY?: number;
  }> {
    // The capture we just made already knows the native desktop size: reuse it
    // instead of a `PA_SIZE` round trip. A capture with different geometry
    // replaces this, which is what keeps resolution-change detection honest.
    const cached = this.#nativeSize;
    if (cached) {
      return {
        width: cached.width,
        height: cached.height,
        ...(cached.originX !== undefined ? { originX: cached.originX } : {}),
        ...(cached.originY !== undefined ? { originY: cached.originY } : {}),
      };
    }
    const { stdout } = await this.#physicalPs(
      `$b=[PaDesktop]::VirtualBounds(); Write-Output "PA_SIZE $($b[2])x$($b[3])@$($b[0]),$($b[1])"`,
    );
    const match = /^PA_SIZE ([1-9]\d*)x([1-9]\d*)(?:@(-?\d+),(-?\d+))?\s*$/m.exec(stdout);
    if (!match) throw new Error('No se pudo verificar el tamaño físico de pantalla.');
    const width = Number(match[1]);
    const height = Number(match[2]);
    const originX = match[3] !== undefined ? Number(match[3]) : undefined;
    const originY = match[4] !== undefined ? Number(match[4]) : undefined;
    this.#nativeSize = {
      width,
      height,
      ...(originX !== undefined ? { originX } : {}),
      ...(originY !== undefined ? { originY } : {}),
    };
    return {
      width,
      height,
      ...(originX !== undefined ? { originX } : {}),
      ...(originY !== undefined ? { originY } : {}),
    };
  }

  async click(
    x: number,
    y: number,
    opts: { button?: string; clicks?: number } = {},
  ): Promise<void> {
    // Down and up flags come from ONE table: an unknown button used to send a
    // left-down followed by a middle-up, which left the left button held and turned
    // every later move into a drag.
    const flags = mouseButtonFlags(opts.button ?? 'left');
    const requested = Number(opts.clicks ?? 1);
    const clicks = Math.max(1, Math.min(5, Math.trunc(Number.isFinite(requested) ? requested : 1)));
    // SetCursorPos + mouse_event rather than SendInput: it does not require this
    // process to be the foreground window.
    const settle = clickSettleMs();
    const tap = `[M]::mouse_event(${flags.down},0,0,0,[IntPtr]::Zero); [M]::mouse_event(${flags.up},0,0,0,[IntPtr]::Zero)`;
    const sequence = Array.from({ length: clicks }, () =>
      settle > 0 ? `${tap}; Start-Sleep -Milliseconds ${settle}` : tap,
    ).join('\n');

    await this.#physicalPs(`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
${ADD_TYPE_MOUSE}
if (-not [PaDesktop]::SetCursorPos(${x}, ${y})) { throw 'No se pudo mover el cursor físico.' }
${settle > 0 ? `Start-Sleep -Milliseconds ${settle}` : ''}
${sequence}
`);
  }

  /**
   * Rueda del ratón sobre un punto: `notches` positivos bajan, negativos suben (una
   * muesca = 120, lo que manda una rueda de verdad). Se coloca el cursor primero porque
   * Windows entrega la rueda a la ventana que está debajo del puntero.
   */
  async scroll(x: number, y: number, notches: number): Promise<void> {
    const n = Math.max(-WHEEL_MAX_NOTCHES, Math.min(WHEEL_MAX_NOTCHES, Math.trunc(notches)));
    if (n === 0) return;
    const delta = -120 * Math.sign(n);
    const settle = scrollSettleMs();
    const notch = `[M]::mouse_event(0x0800,0,0,[uint32]${delta >>> 0},[IntPtr]::Zero)`;
    const steps = Array.from({ length: Math.abs(n) }, () =>
      settle > 0 ? `${notch}; Start-Sleep -Milliseconds ${settle}` : notch,
    ).join('\n');
    await this.#physicalPs(`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
${ADD_TYPE_MOUSE}
if (-not [PaDesktop]::SetCursorPos(${x}, ${y})) { throw 'No se pudo mover el cursor físico.' }
${settle > 0 ? `Start-Sleep -Milliseconds ${settle}` : ''}
${steps}
`);
  }

  async move(x: number, y: number): Promise<void> {
    await this.#physicalPs(`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
if (-not [PaDesktop]::SetCursorPos(${x}, ${y})) { throw 'No se pudo mover el cursor físico.' }
`);
  }

  /**
   * Dónde está el cursor físico ahora, en el mismo contexto DPI físico que las
   * capturas y los clics: la toma de control del lote compara peras con peras.
   * Null (no error) si la lectura no se puede interpretar.
   */
  async cursorPos(): Promise<{ x: number; y: number } | null> {
    const { stdout } = await this.#physicalPs(
      `$p=[PaDesktop]::CursorPos(); Write-Output "PA_CURSOR $($p[0]),$($p[1])"`,
    );
    const match = /^PA_CURSOR (-?\d+),(-?\d+)\s*$/m.exec(stdout);
    if (!match) return null;
    return { x: Number(match[1]), y: Number(match[2]) };
  }

  async drag(x: number, y: number, toX: number, toY: number): Promise<void> {
    const settle = dragSettleMs();
    const stepMs = dragStepMs();
    const script = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
${ADD_TYPE_MOUSE}
if (-not [PaDesktop]::SetCursorPos(${x}, ${y})) { throw 'No se pudo mover el cursor físico.' }
${settle > 0 ? `Start-Sleep -Milliseconds ${settle}` : ''}
[M]::mouse_event(0x0002,0,0,0,[IntPtr]::Zero)
try {
  $steps = 12
  for ($i=1; $i -le $steps; $i++) {
    $t = $i / $steps
    $nx = [int](${x} + (${toX} - ${x}) * $t)
    $ny = [int](${y} + (${toY} - ${y}) * $t)
    if (-not [PaDesktop]::SetCursorPos($nx, $ny)) { throw 'No se pudo arrastrar el cursor físico.' }
    ${stepMs > 0 ? `Start-Sleep -Milliseconds ${stepMs}` : ''}
  }
} finally {
  [M]::mouse_event(0x0004,0,0,0,[IntPtr]::Zero)
}
`;
    // The left button goes down before the loop: a SetCursorPos failure mid-drag
    // threw past the left-up and left the button HELD on Nico's PC, turning every
    // later move into a drag. The `finally` above covers a throw inside PowerShell;
    // a PowerShell that never got there (killed on timeout, crashed) is covered by
    // a separate release that only sends left-up if Windows still reports it down.
    try {
      await this.#physicalPs(script);
    } catch (err) {
      try {
        await this.#ps(releaseLeftButtonScript());
      } catch {}
      throw err;
    }
  }

  /**
   * Real keystrokes via SendKeys for ASCII, via clipboard paste for the rest.
   *
   * SendKeys cannot emit emoji or most non-ASCII: it either drops them or types
   * garbage. So text is split into ASCII runs (typed as keystrokes) and non-ASCII
   * runs (pasted with Ctrl+V). The clipboard is saved and restored around each
   * paste: every format on it (text, an image, copied files, HTML…) is copied
   * first and put back afterwards, and only once the target app has gone idle
   * after Ctrl+V — never over something the app or Nico put there meanwhile.
   */
  async type(
    text: string,
    opts: { signal?: AbortSignal; target?: { mapId: string; n: number } } = {},
  ): Promise<void> {
    const total = Array.from(text).length;
    let done = 0;
    for (const segment of splitAsciiSegments(text)) {
      // Long ASCII runs go in chunks: one SendWait of a whole email body can outlast
      // the 30 s PowerShell timeout in a slow app, which killed the call halfway and
      // the model, told only "failed", typed the WHOLE text again (duplicated).
      const pieces =
        segment.kind === 'ascii' ? chunkText(segment.text, SENDKEYS_CHUNK) : [segment.text];
      for (const piece of pieces) {
        // /stop a mitad de un texto largo: se corta ENTRE trozos, nunca a mitad de
        // un SendKeys (no deja teclas a medias), y el recuento parcial dice al
        // modelo por dónde seguir en vez de reescribir el texto entero.
        if (opts.signal?.aborted) {
          throw new TypePartialCancel(
            `cancelada: la ejecución se paró mientras se escribía (parada solicitada)\n` +
              `Parcial: se habían escrito ${done} de ${total} caracteres antes de la parada; ` +
              'no vuelvas a escribir el texto entero: haz una captura y sigue desde donde se paró.',
            done,
            total,
          );
        }
        try {
          if (opts.target) {
            await this.#typeVerifiedPiece(piece, segment.kind === 'ascii', opts.target, done);
          } else if (segment.kind === 'ascii') {
            const escaped = escapeForSendKeys(piece);
            await this.#ps(`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait(${psString(escaped)})
`);
          } else {
            await this.#pasteText(piece);
          }
        } catch (err) {
          if (err instanceof VerifiedTypeTargetLost) throw err;
          if (opts.target && err instanceof UiaOutcomeUnknown) throw err;
          // A SendKeys killed mid-way (capitals and symbols go with Shift) or a paste
          // killed after its Ctrl+V can leave Shift/Ctrl held, and every later key on
          // Nico's PC turns into a shortcut — same as key() (#546). Best effort; the
          // original failure is what gets reported.
          try {
            await this.#ps(releaseModifiersScript());
          } catch {}
          // The piece that failed may be partly typed (a SendKeys cut by the timeout
          // has already sent some keys) or wholly typed (a paste cut after its
          // Ctrl+V). Counting it as 0 told the model fewer characters were in than
          // really were, and a first piece cut half-way said nothing at all, so the
          // model typed the WHOLE text again on top of what was already there.
          const upTo = done + Array.from(piece).length;
          if (done === 0 && !powerShellWasCut(err)) throw err;
          const reason = err instanceof Error ? err.message : String(err);
          if (done === 0) {
            throw new Error(
              `${reason}\nParcial: puede que se hayan escrito hasta ${upTo} de ${total} caracteres antes del corte; ` +
                'no vuelvas a escribir el texto entero sin mirar: haz una captura y sigue desde donde se paró.',
            );
          }
          throw new Error(
            `${reason}\nParcial: ya se habían escrito al menos ${done} de ${total} caracteres antes del fallo ` +
              `(y quizá hasta ${upTo}: el trozo que se estaba escribiendo pudo quedarse a medias); ` +
              'no vuelvas a escribir el texto entero: haz una captura y sigue desde donde se paró.',
          );
        }
        done += Array.from(piece).length;
      }
    }
  }

  async #typeVerifiedPiece(
    piece: string,
    ascii: boolean,
    target: { mapId: string; n: number },
    done: number,
  ): Promise<void> {
    if (!expectedElementOf(target.mapId, target.n)) throw new VerifiedTypeTargetLost(done);
    const resolve = elementIdentityResolvePs(target.mapId, target.n - 1, 'UITYP');
    const send = ascii
      ? `Add-Type -AssemblyName System.Windows.Forms
if (-not (Test-PaKeyboardTarget -RequirePreparedFocus)) { Write-Output 'UITYP LOST'; return }
[System.Windows.Forms.SendKeys]::SendWait(${psString(escapeForSendKeys(piece))})
Write-Output 'UITYP OK'`
      : pasteScript(
          Buffer.from(piece, 'utf8').toString('base64'),
          pasteSettleMs(),
          pasteNoHistory(),
          true,
        );
    const uncertain = (cause?: unknown) =>
      new UiaOutcomeUnknown(
        `No se pudo confirmar la escritura del fragmento; ya se enviaron ${done} caracteres anteriores. Comprueba el campo antes de repetir; no reescribas el texto entero.`,
        { cause },
      );
    let stdout: string;
    try {
      ({ stdout } = await this.#physicalPs(`${resolve}
${send}`));
    } catch (err) {
      try {
        await this.#ps(releaseModifiersScript());
      } catch {}
      throw uncertain(err);
    }
    const lines = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('UITYP '));
    if (lines.length === 1 && lines[0] === 'UITYP OK') return;
    if (
      lines.length === 1 &&
      /^UITYP (LOST|NOMAP|NOSIG|GONE|AMBIGUOUS|DISABLED)$/.test(lines[0] ?? '')
    ) {
      throw new VerifiedTypeTargetLost(done);
    }
    throw uncertain();
  }

  async #pasteText(text: string): Promise<void> {
    // Base64 the payload across the process boundary: emoji and quotes survive
    // intact, and nothing needs escaping in the generated script.
    const payload = Buffer.from(text, 'utf8').toString('base64');
    await this.#ps(pasteScript(payload, pasteSettleMs(), pasteNoHistory()));
  }

  async key(key: string): Promise<void> {
    const vks = winChordVirtualKeys(key) ?? highFunctionKeyVirtualKeys(key);
    const script = vks
      ? winChordScript(vks)
      : `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait(${psString(parseKeyChord(key))})
`;
    try {
      await this.#ps(script);
    } catch (err) {
      // A PowerShell killed by the timeout never reaches the chord's `finally`
      // (nor SendKeys' own key-up), so Win/Ctrl/Shift/Alt can stay held and every
      // later keystroke on Nico's PC turns into a shortcut. Release whatever is
      // still down, best effort, and report the original failure.
      try {
        await this.#ps(releaseModifiersScript());
      } catch {}
      throw err;
    }
  }

  /**
   * Ventana en primer plano ahora (guarda de foco/UAC del loop multimodal).
   * Null si no se puede probar: el veredicto de `foco.ts` falla cerrado.
   * Sin probar en Windows real en esta ronda.
   */
  async focoActual(): Promise<VentanaFoco | null> {
    try {
      const { stdout } = await this.#ps(focoScript());
      return parseFoco(stdout);
    } catch {
      return null;
    }
  }

  async dispose(): Promise<void> {
    if (!this.#tempDir) return;
    try {
      rmSync(this.#tempDir, { recursive: true, force: true });
    } catch {}
    this.#tempDir = null;
  }

  #temp(): string {
    this.#tempDir ??= mkdtempSync(join(tmpdir(), 'pa-shot-'));
    return this.#tempDir;
  }

  /**
   * Mapa numerado de la ventana activa (UI Automation), por el mismo PowerShell y en el
   * mismo contexto DPI físico que capturas y ratón: sus coordenadas son las del clic.
   */
  async uiMap(mapId: string, limit: number): Promise<UiMap> {
    const { stdout } = await this.#physicalPs(mapScript(mapId, limit));
    return parseMap(stdout, mapId);
  }

  /**
   * Dónde está AHORA el elemento `n` del mapa (y, con `focus`, le da el foco). La
   * política de identidad vive en `resolveElementLookup` (TS): lectura de hechos,
   * veredicto a precisión completa y, solo si procede, foco protegido o reencuentro
   * acotado al contenedor original; cualquier duda falla cerrado (sin clic a ciegas).
   */
  async elementLookup(mapId: string, n: number, op: 'point' | 'focus'): Promise<ElementLookup> {
    return resolveElementLookup(
      (script) => this.#physicalPs(script),
      mapId,
      n,
      op,
      expectedElementOf(mapId, n),
      mapDpiFix(mapId),
    );
  }

  /** Fresh signed-target lookup for UIPAT fallback, with no cached coordinates. */
  async strictElementLookup(
    mapId: string,
    n: number,
    op: 'point' | 'focus',
  ): Promise<ElementLookup> {
    if (!expectedElementOf(mapId, n)) return { state: 'gone', reason: 'unsigned' };
    if (op === 'focus') {
      const { stdout } = await this.#physicalPs(focusScript(mapId, n));
      return parseFocus(stdout, mapDpiFix(mapId));
    }
    const { stdout } = await this.#physicalPs(refindScript(mapId, n, 'point'));
    return decideRefind(parseRefind(stdout, mapDpiFix(mapId)));
  }

  /** Ejecuta un Control Pattern nativo de UIA sobre el elemento `n` sin mover el ratón físico. */
  async controlPattern(
    mapId: string,
    n: number,
    action: UiaControlPatternAction,
  ): Promise<UiaPatternResult> {
    if (!expectedElementOf(mapId, n)) return { state: 'gone', reason: 'unsigned' };
    const { stdout } = await this.#physicalPs(uiaControlPatternScript(mapId, n, action));
    return parseUiaPatternResult(stdout, action.pattern);
  }

  async #physicalPs(script: string): Promise<{ stdout: string; stderr: string }> {
    return this.runPowerShell(physicalScript(script));
  }

  async #ps(script: string): Promise<{ stdout: string; stderr: string }> {
    return this.runPowerShell(script);
  }
}

/** Tope de muescas por acción de rueda: más es casi siempre un error del modelo. */
export const WHEEL_MAX_NOTCHES = 25;

const ADD_TYPE_MOUSE = `Add-Type @'
using System;using System.Runtime.InteropServices;
public class M {
  [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint dx,uint dy,uint d,IntPtr e);
}
'@`;

/**
 * Left-up only if Windows still reports the left button down (VK_LBUTTON), so a
 * stray button-up is never sent over an app that did not see a button-down.
 */
export function releaseLeftButtonScript(): string {
  return `
$ErrorActionPreference='Stop'
Add-Type @'
using System;using System.Runtime.InteropServices;
public class L {
  [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint dx,uint dy,uint d,IntPtr e);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
}
'@
if (([L]::GetAsyncKeyState(0x01) -band 0x8000) -ne 0) { [L]::mouse_event(0x0004,0,0,0,[IntPtr]::Zero); Write-Output 'released:left' }
`;
}

/** Modifier virtual keys `releaseModifiersScript` checks: Win L/R, Shift, Ctrl, Alt (generic + L/R). */
export const MODIFIER_VKS: readonly number[] = [
  0x5b, 0x5c, 0x10, 0xa0, 0xa1, 0x11, 0xa2, 0xa3, 0x12, 0xa4, 0xa5,
];

/**
 * Key-up for every modifier Windows still reports as down, and only those: a
 * key-up for a key that is not held is never sent. When a Win key is released a
 * harmless unassigned key (0xE8) is tapped first so the lone Win key-up does not
 * open the Start menu.
 */
export function releaseModifiersScript(): string {
  const list = MODIFIER_VKS.map((vk) => `0x${vk.toString(16).padStart(2, '0')}`).join(',');
  return `
$ErrorActionPreference='Stop'
Add-Type @'
using System;using System.Runtime.InteropServices;
public class R {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk,byte scan,uint flags,UIntPtr extra);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
}
'@
$held = @(${list}) | Where-Object { ([R]::GetAsyncKeyState($_) -band 0x8000) -ne 0 }
if ($held | Where-Object { $_ -eq 0x5b -or $_ -eq 0x5c }) {
  [R]::keybd_event(0xe8,0,0,[UIntPtr]::Zero); [R]::keybd_event(0xe8,0,2,[UIntPtr]::Zero)
}
foreach ($vk in $held) { [R]::keybd_event([byte]$vk,0,2,[UIntPtr]::Zero) }
Write-Output ("released:" + ($held -join ','))
`;
}

/**
 * Key-down for each code in order, then key-up in reverse order, released in a
 * `finally` so a failure halfway never leaves the Windows key (or a modifier) held.
 */
export function winChordScript(vks: readonly number[]): string {
  const hex = (n: number) => `0x${n.toString(16).padStart(2, '0')}`;
  const down = vks.map((vk) => `  [K]::keybd_event(${hex(vk)},0,0,[UIntPtr]::Zero)`).join('\n');
  const up = [...vks]
    .reverse()
    .map((vk) => `  [K]::keybd_event(${hex(vk)},0,2,[UIntPtr]::Zero)`)
    .join('\n');
  return `
$ErrorActionPreference='Stop'
Add-Type @'
using System;using System.Runtime.InteropServices;
public class K {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk,byte scan,uint flags,UIntPtr extra);
}
'@
try {
${down}
  Start-Sleep -Milliseconds 30
} finally {
${up}
}
`;
}

/**
 * Capture, optionally downscale, save as JPEG, and echo the size actually written.
 *
 * The downscale happens here rather than in Node because System.Drawing is already
 * on the machine: no native image dependency, no extra process, and one PowerShell
 * round trip either way. HighQualityBicubic matters — nearest-neighbour at 0.66x
 * turns 9pt UI text into unreadable speckle, which costs more steps than the tokens
 * it saves.
 *
 * JPEG quality is deliberately left at the encoder's own default. Setting it
 * explicitly needs `ImageCodecInfo.GetImageEncoders()` plus `EncoderParameters`, and
 * Windows Defender refuses to run that script: it rejects the whole thing as
 * `ScriptContainedMaliciousContent` ("this script contains malicious elements and has
 * been blocked by antivirus software"), with no way to pass anything to make it run.
 * The default is 75, which is within a few kilobytes of the 80 that was configured,
 * so the setting is dropped rather than kept as a knob that does nothing. The
 * alternative would be a native image encoder, which costs more than the bytes it
 * saves.
 */
export function captureScript(
  out: string,
  maxEdge: number,
  marks: readonly MarkBox[] = [],
): string {
  const path = psString(out);
  return `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$b = [PaDesktop]::Bounds()
$w = $b[2]
$h = $b[3]
$maxEdge = ${Math.max(0, Math.trunc(maxEdge))}
$long = [Math]::Max($w, $h)
$scale = 1.0
if ($maxEdge -gt 0 -and $long -gt $maxEdge) { $scale = $maxEdge / [double]$long }
$tw = [int][Math]::Round($w * $scale)
$th = [int][Math]::Round($h * $scale)
$bmp = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b[0], $b[1], 0, 0, $bmp.Size)
$g.Dispose()
${marksScript(marks)}if ($scale -lt 1.0) {
  $small = New-Object System.Drawing.Bitmap $tw, $th
  $g2 = [System.Drawing.Graphics]::FromImage($small)
  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g2.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g2.DrawImage($bmp, 0, 0, $tw, $th)
  $g2.Dispose()
  $bmp.Dispose()
  $bmp = $small
}
$bmp.Save(${path}, [System.Drawing.Imaging.ImageFormat]::Jpeg)
$bmp.Dispose()
$geo = @{width=$tw;height=$th;nativeWidth=$w;nativeHeight=$h}
if ($b[0] -ne 0 -or $b[1] -ne 0) { $geo.originX=$b[0]; $geo.originY=$b[1] }
Write-Output ('PA_CAPTURE ' + ($geo | ConvertTo-Json -Compress))
`;
}

/**
 * Whether a real interactive desktop is available. Screen capture needs an
 * interactive session: under a service or over SSH session 0, this returns a black
 * image or fails outright, and computer use is simply not possible. Checked at
 * startup so the agent can say so rather than failing on the first screenshot.
 */
export async function hasInteractiveDesktop(): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id $PID).SessionId'],
      { encoding: 'utf8', env: childEnv(), timeout: 10_000 },
    );
    return Number(stdout.trim()) !== 0;
  } catch {
    return false;
  }
}

/** Default pause after Ctrl+V before the clipboard is restored (ms). */
export const DEFAULT_PASTE_SETTLE_MS = 400;

/**
 * Pause after Ctrl+V before restoring the clipboard: `PA_COMPUTER_PASTE_SETTLE_MS`
 * (100–5000), default 400. Slow apps (Electron, remote desktops) read the
 * clipboard asynchronously; restoring too early pastes the OLD content.
 */
export function pasteSettleMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.PA_COMPUTER_PASTE_SETTLE_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_PASTE_SETTLE_MS;
  return Math.min(5000, Math.max(100, Math.round(raw)));
}

/**
 * PowerShell for one clipboard paste. Exported for tests (no Windows here).
 *
 * 1. Snapshot EVERY format on the clipboard into a private DataObject — an image
 *    or copied files survive, not only plain text (before, a non-text clipboard
 *    was overwritten with '' and Nico's copied image was lost).
 * 2. Put the text, Ctrl+V.
 * 3. Wait for the foreground app to go input-idle (up to 2 s), then the settle.
 * 4. Restore only if the clipboard still holds OUR text: if the app or Nico put
 *    something new there meanwhile, it is left alone.
 * An empty clipboard is emptied again; one that could not be read is left as is.
 */
/** How the paste puts our text on the clipboard (unchanged default). */
const PLAIN_SET = 'Pa-Retry { [System.Windows.Forms.Clipboard]::SetText($text) } | Out-Null';

/**
 * Same text, plus the formats Windows reads to keep an item out of Win+V history,
 * out of cloud clipboard sync and away from clipboard monitors (DWORD 0 / any).
 */
const NO_HISTORY_SET = `$zero = { New-Object System.IO.MemoryStream(,[byte[]](0,0,0,0)) }
$do = New-Object System.Windows.Forms.DataObject
$do.SetText($text)
$do.SetData('CanIncludeInClipboardHistory', (& $zero))
$do.SetData('CanUploadToCloudClipboard', (& $zero))
$do.SetData('ExcludeClipboardContentFromMonitorProcessing', (& $zero))
Pa-Retry { [System.Windows.Forms.Clipboard]::SetDataObject($do, $true) } | Out-Null`;

/**
 * Private set with a safe fallback: if Windows refuses the extra formats (or the
 * DataObject path throws for any reason), the text goes on the clipboard exactly as
 * the plain paste does today, so pasting never breaks.
 */
const NO_HISTORY_WITH_FALLBACK = `$privateSet = $false
try {
${NO_HISTORY_SET}
$privateSet = $true
} catch {}
if (-not $privateSet) { ${PLAIN_SET} }`;

/**
 * Text Computer Use pastes (emoji, braces, accented runs) stays out of Nico's Win+V
 * clipboard history and cloud sync. ON by default (Nico, 16:47: the most private
 * option); if Windows does not accept that, the paste falls back to the plain one.
 * `PA_COMPUTER_PASTE_NO_HISTORY=0` forces the plain paste.
 */
export function pasteNoHistory(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_COMPUTER_PASTE_NO_HISTORY?.trim() !== '0';
}

export function pasteScript(
  payloadB64: string,
  settleMs: number,
  noHistory = false,
  verifyTarget = false,
): string {
  return `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class PaFg { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid); }
"@
function Pa-Retry([scriptblock]$b) { for ($i=0; $i -lt 5; $i++) { try { return (& $b) } catch { Start-Sleep -Milliseconds 60 } }; return (& $b) }
$saved = $null; $hadFormats = $false
try {
  $current = [System.Windows.Forms.Clipboard]::GetDataObject()
  if ($null -ne $current) {
    $formats = @($current.GetFormats($false))
    if ($formats.Count -gt 0) {
      $hadFormats = $true
      $copy = New-Object System.Windows.Forms.DataObject
      $kept = 0
      foreach ($f in $formats) { try { $v = $current.GetData($f, $false); if ($null -ne $v) { $copy.SetData($f, $false, $v); $kept++ } } catch {} }
      if ($kept -gt 0) { $saved = $copy }
    }
  }
} catch {}
$text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payloadB64}'))
${noHistory ? NO_HISTORY_WITH_FALLBACK : PLAIN_SET}
Start-Sleep -Milliseconds 120
${verifyTarget ? "$paTargetOk = Test-PaKeyboardTarget -RequirePreparedFocus\nif ($paTargetOk) { [System.Windows.Forms.SendKeys]::SendWait('^v') }" : "[System.Windows.Forms.SendKeys]::SendWait('^v')"}
try {
  $fgPid = [uint32]0
  [void][PaFg]::GetWindowThreadProcessId([PaFg]::GetForegroundWindow(), [ref]$fgPid)
  if ($fgPid -gt 0) { [void](Get-Process -Id $fgPid).WaitForInputIdle(2000) }
} catch {}
Start-Sleep -Milliseconds ${Math.round(settleMs)}
$stillOurs = $false
try { $stillOurs = ([System.Windows.Forms.Clipboard]::ContainsText() -and [System.Windows.Forms.Clipboard]::GetText() -ceq $text) } catch {}
if ($stillOurs) {
  if ($null -ne $saved) {
    try { Pa-Retry { [System.Windows.Forms.Clipboard]::SetDataObject($saved, $true) } | Out-Null } catch {}
  } elseif (-not $hadFormats) {
    try { [System.Windows.Forms.Clipboard]::Clear() } catch {}
  }
}
${verifyTarget ? "if ($paTargetOk) { Write-Output 'UITYP OK' } else { Write-Output 'UITYP LOST' }" : ''}
`;
}

/** execFile timeout for one desktop PowerShell call (ms). */
export const POWERSHELL_TIMEOUT_MS = 30_000;

/**
 * A short, script-free error for a failed PowerShell call.
 *
 * Node's execFile error message is `Command failed: powershell.exe … -Command
 * <the whole script>` and PowerShell's own stderr quotes the failing line
 * (`+ [System.Windows.Forms.SendKeys]::SendWait('…')`). Both put the text being
 * typed — and kilobytes of Add-Type C# — into the tool result the model reads
 * and that can reach the chat. Keep only PowerShell's error sentence; say
 * plainly when it was the timeout.
 */
export function powerShellError(err: unknown, timeoutMs = POWERSHELL_TIMEOUT_MS): Error {
  const e = (err ?? {}) as {
    killed?: boolean;
    signal?: string | null;
    code?: unknown;
    stderr?: unknown;
  };
  if (e.killed || e.signal === 'SIGTERM') {
    return new Error(
      `PowerShell no respondió en ${Math.round(timeoutMs / 1000)} s y se cortó (el PC va lento o la ventana no responde).`,
    );
  }
  if (e.code === 'ENOENT') return new Error('No encuentro powershell.exe en este equipo.');
  const stderr = typeof e.stderr === 'string' ? e.stderr : '';
  const lines: string[] = [];
  for (const raw of stderr.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^At line:\d+|^En línea: ?\d+|^Line \||^\+|^\d+ \||^#< CLIXML|^<Objs/i.test(line)) break;
    if (line) lines.push(line);
  }
  const reason = lines.join(' ').replace(/\s+/g, ' ').trim();
  const short = reason.length > 300 ? `${sliceSafe(reason, 297)}…` : reason;
  const code = typeof e.code === 'number' ? ` (código ${e.code})` : '';
  return new Error(
    short ? `PowerShell falló${code}: ${short}` : `PowerShell falló${code} sin mensaje de error.`,
  );
}

/**
 * Whether a failed PowerShell call was cut by the timeout (or killed) rather than
 * failing on its own: only a cut call can have typed part of its text. Matches the
 * raw execFile error and the message `powerShellError` turns it into.
 */
export function powerShellWasCut(err: unknown): boolean {
  const e = (err ?? {}) as { killed?: boolean; signal?: string | null; message?: unknown };
  if (e.killed || e.signal === 'SIGTERM' || e.signal === 'SIGKILL') return true;
  return typeof e.message === 'string' && /no respondió en \d+ s y se cortó/.test(e.message);
}

/** Max characters per SendKeys call (each call is one PowerShell process, 30 s timeout). */
export const SENDKEYS_CHUNK = 200;

/**
 * Splits text into pieces of at most `size` code points (never inside an emoji,
 * never between the `\r` and `\n` of a Windows line break: each half became its
 * own {ENTER}, so a CRLF on the cut pressed Enter twice).
 */
export function chunkText(text: string, size: number): string[] {
  const chars = Array.from(text);
  if (chars.length <= size) return [text];
  const out: string[] = [];
  let i = 0;
  while (i < chars.length) {
    let end = Math.min(i + size, chars.length);
    if (end < chars.length && chars[end - 1] === '\r' && chars[end] === '\n') {
      // Cut before the \r (keeps the size bound); a 1-char piece would be empty.
      end = end - 1 > i ? end - 1 : end + 1;
    }
    out.push(chars.slice(i, end).join(''));
    i = end;
  }
  return out;
}
