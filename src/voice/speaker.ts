/**
 * Local playback for spoken answers (capability 6).
 *
 * Deliberately NOT `playAudioFile` from tools/system.ts: that one forces the system
 * volume to 100 % (it is the "play this for me" tool and restores afterwards). A
 * conversation must not touch the machine volume. This plays through the Windows
 * Media Control Interface in a persistent background PowerShell host that compiles
 * its C# `Add-Type` P/Invoke wrapper ONCE and accepts `PLAY <path>` / `STOP` / `QUIT`
 * commands over stdin — eliminating the ~500–1500 ms per-phrase cold-start penalty
 * while keeping instant barge-in `stop()` support.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { childEnv } from '../child-env.js';

export interface Playback {
  /** Resolves when the file finished playing or was stopped; rejects on a playback error. */
  done: Promise<void>;
  /** Stops the sound immediately. Idempotent. */
  stop(): void;
}

export interface Speaker {
  play(file: string): Playback;
  /** Optional cleanup hook for persistent speaker hosts. */
  dispose?(): void;
}

/** Upper bound for one playback; a stuck player must not hold the conversation forever. */
const MAX_PLAY_MS = 120_000;
/** Default idle timeout before releasing the background PowerShell audio host. */
const DEFAULT_IDLE_MS = 120_000;
/** Timeout for a PING / warm-up handshake. */
const PING_TIMEOUT_MS = 20_000;

/**
 * Persistent PowerShell audio host script: compiles the MCI wrapper ONCE via Add-Type
 * and loops over stdin commands (`PLAY <path>`, `STOP`, `PING`, `QUIT`).
 * All MCI calls stay on the main thread (required by winmm.dll) while a lightweight
 * background thread reads stdin so `STOP` interrupts active playback within ~25 ms.
 */
export const SPEAKER_HOST_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PaMciHost {
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
  public static extern int mciSendString(string c, StringBuilder r, int l, IntPtr h);

  private static void Emit(string line) {
    Console.Out.WriteLine(line);
    Console.Out.Flush();
  }

  public static void Run() {
    var queue = new BlockingCollection<string>();
    var reader = new Thread(() => {
      try {
        string line;
        while ((line = Console.In.ReadLine()) != null) {
          queue.Add(line);
        }
      } catch {
      } finally {
        queue.CompleteAdding();
      }
    });
    reader.IsBackground = true;
    reader.Start();

    Emit("READY");

    string pending = null;
    while (true) {
      string cmd;
      if (pending != null) {
        cmd = pending;
        pending = null;
      } else {
        if (!queue.TryTake(out cmd, -1)) break;
      }
      if (cmd == null) break;
      var trimmed = cmd.Trim();
      if (trimmed.Length == 0) continue;
      if (trimmed == "QUIT") break;
      if (trimmed == "PING") {
        Emit("PONG");
        continue;
      }
      if (trimmed == "STOP") {
        Emit("STOPPED");
        continue;
      }
      if (!trimmed.StartsWith("PLAY ")) {
        Emit("ERR comando desconocido");
        continue;
      }
      var path = trimmed.Substring(5).Trim();
      if (path.Length == 0 || path.IndexOf('"') >= 0 || path.IndexOf('\r') >= 0 || path.IndexOf('\n') >= 0) {
        Emit("ERR ruta de audio no válida");
        continue;
      }
      var alias = "spk" + Guid.NewGuid().ToString("N").Substring(0, 8);
      if (mciSendString("open \"" + path + "\" alias " + alias, null, 0, IntPtr.Zero) != 0) {
        Emit("ERR no se pudo abrir el audio");
        continue;
      }
      if (mciSendString("play " + alias, null, 0, IntPtr.Zero) != 0) {
        mciSendString("close " + alias, null, 0, IntPtr.Zero);
        Emit("ERR fallo al reproducir");
        continue;
      }

      var statusBuf = new StringBuilder(64);
      var quit = false;
      while (true) {
        string nextCmd;
        if (queue.TryTake(out nextCmd, 25)) {
          if (nextCmd == null) {
            mciSendString("stop " + alias, null, 0, IntPtr.Zero);
            mciSendString("close " + alias, null, 0, IntPtr.Zero);
            quit = true;
            break;
          }
          var nextTrimmed = nextCmd.Trim();
          if (nextTrimmed == "PING") {
            Emit("PONG");
            continue;
          }
          if (nextTrimmed == "STOP") {
            mciSendString("stop " + alias, null, 0, IntPtr.Zero);
            mciSendString("close " + alias, null, 0, IntPtr.Zero);
            Emit("STOPPED");
            break;
          }
          if (nextTrimmed == "QUIT") {
            mciSendString("stop " + alias, null, 0, IntPtr.Zero);
            mciSendString("close " + alias, null, 0, IntPtr.Zero);
            quit = true;
            break;
          }
          if (nextTrimmed.StartsWith("PLAY ")) {
            mciSendString("stop " + alias, null, 0, IntPtr.Zero);
            mciSendString("close " + alias, null, 0, IntPtr.Zero);
            Emit("STOPPED");
            pending = nextTrimmed;
            break;
          }
        }
        if (queue.IsCompleted) {
          mciSendString("stop " + alias, null, 0, IntPtr.Zero);
          mciSendString("close " + alias, null, 0, IntPtr.Zero);
          quit = true;
          break;
        }
        statusBuf.Clear();
        var rc = mciSendString("status " + alias + " mode", statusBuf, statusBuf.Capacity, IntPtr.Zero);
        var mode = statusBuf.ToString().Trim().ToLowerInvariant();
        if (rc != 0 || mode != "playing") {
          mciSendString("close " + alias, null, 0, IntPtr.Zero);
          Emit("OK");
          break;
        }
      }
      if (quit) break;
    }
  }
}
'@
[PaMciHost]::Run()
`;

export type SpeakerHostLauncher = (initialFile?: string) => ChildProcess;

export interface PersistentSpeakerOptions {
  /** Idle ms before automatically disposing the background host. Default 120 s. */
  idleTimeoutMs?: number;
  /** Max duration for one playback before timing out. Default 120 s. */
  maxPlayMs?: number;
  /** Timeout for a PING / warm-up handshake. Default 20 s. */
  pingTimeoutMs?: number;
  /** Custom child launcher for tests/benchmarks. */
  launchHost?: SpeakerHostLauncher;
}

interface ActivePlay {
  id: number;
  stopped: boolean;
  settled: boolean;
  timer: ReturnType<typeof setTimeout>;
  resolve: () => void;
  reject: (err: Error) => void;
}

interface PendingPing {
  timer: ReturnType<typeof setTimeout>;
  resolve: () => void;
  reject: (err: Error) => void;
}

const NOOP_ERROR = (): void => {};

function isWritableStdin(stdin: ChildProcess['stdin'] | null | undefined): boolean {
  if (!stdin) return false;
  const stream = stdin as { destroyed?: boolean; writableEnded?: boolean };
  return !stream.destroyed && !stream.writableEnded;
}

function defaultLaunchHost(initialFile?: string): ChildProcess {
  const encoded = Buffer.from(SPEAKER_HOST_SCRIPT, 'utf16le').toString('base64');
  return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: childEnv(initialFile ? { PA_SPK_FILE: initialFile } : {}),
  });
}

/**
 * Persistent PowerShell audio host: compiles `Add-Type` once on startup and reuses
 * the same process across phrases via `PLAY <path>` / `STOP` / `QUIT` over stdin.
 */
export class PersistentSpeakerHost implements Speaker {
  readonly #idleTimeoutMs: number;
  readonly #maxPlayMs: number;
  readonly #pingTimeoutMs: number;
  readonly #launchHost: SpeakerHostLauncher;
  #child: ChildProcess | null = null;
  #cleanupChild: (() => void) | null = null;
  #stdoutBuf = '';
  #stderr = '';
  #active: ActivePlay | null = null;
  #pings: PendingPing[] = [];
  #idleTimer: ReturnType<typeof setTimeout> | null = null;
  #playSeq = 0;
  #disposing = false;
  #warmed = false;
  #warmUpPromise: Promise<void> | null = null;

  constructor(opts: PersistentSpeakerOptions = {}) {
    this.#idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_MS;
    this.#maxPlayMs = opts.maxPlayMs ?? MAX_PLAY_MS;
    this.#pingTimeoutMs = opts.pingTimeoutMs ?? PING_TIMEOUT_MS;
    this.#launchHost = opts.launchHost ?? defaultLaunchHost;
  }

  get alive(): boolean {
    return this.#child !== null;
  }

  /** Pre-starts the PowerShell host and compiles Add-Type ahead of the first phrase. Idempotent. */
  warmUp(): Promise<void> {
    if (this.#child && this.#warmed) {
      this.#scheduleIdleDispose();
      return Promise.resolve();
    }
    if (this.#warmUpPromise) {
      return this.#warmUpPromise;
    }
    const pending = this.ping()
      .then(() => {
        if (this.#warmUpPromise === pending) {
          this.#warmed = true;
          this.#warmUpPromise = null;
        }
      })
      .catch((err) => {
        if (this.#warmUpPromise === pending) {
          this.#warmed = false;
          this.#warmUpPromise = null;
        }
        throw err;
      });
    this.#warmUpPromise = pending;
    return pending;
  }

  /** Sends a PING round-trip to verify the host is warm and responsive. */
  ping(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = this.#ensureHost();
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      this.#clearIdleTimer();
      if (!isWritableStdin(child.stdin)) {
        this.#resetChild();
        reject(new Error('el host de audio no tiene entrada disponible'));
        return;
      }
      const timer = setTimeout(() => {
        const idx = this.#pings.indexOf(entry);
        if (idx >= 0) this.#pings.splice(idx, 1);
        this.#resetChild();
        reject(new Error('el host de audio no respondió a tiempo'));
      }, this.#pingTimeoutMs);
      timer.unref?.();
      const entry: PendingPing = {
        timer,
        resolve: () => {
          clearTimeout(timer);
          this.#scheduleIdleDispose();
          resolve();
        },
        reject: (err: Error) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this.#pings.push(entry);
      try {
        child.stdin?.write('PING\n');
      } catch (err) {
        const idx = this.#pings.indexOf(entry);
        if (idx >= 0) this.#pings.splice(idx, 1);
        clearTimeout(timer);
        this.#resetChild();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  play(file: string): Playback {
    const cleanFile = file.replace(/[\r\n]/g, '');
    if (!cleanFile) {
      return {
        done: Promise.reject(new Error('ruta de audio vacía')),
        stop: () => {},
      };
    }

    this.#clearIdleTimer();
    if (this.#active && !this.#active.settled) {
      this.#active.stopped = true;
      this.#settleActive('resolve');
    }

    let child: ChildProcess;
    try {
      child = this.#ensureHost(cleanFile);
    } catch (err) {
      return {
        done: Promise.reject(err instanceof Error ? err : new Error(String(err))),
        stop: () => {},
      };
    }

    const id = ++this.#playSeq;
    let resolveDone!: () => void;
    let rejectDone!: (err: Error) => void;
    const done = new Promise<void>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });

    const timer = setTimeout(() => {
      if (this.#active?.id !== id || this.#active.settled) return;
      this.#writeCommand(child, 'STOP\n');
      this.#settleActive('reject', new Error('la reproducción tardó demasiado y la he cortado'));
    }, this.#maxPlayMs);
    timer.unref?.();

    const active: ActivePlay = {
      id,
      stopped: false,
      settled: false,
      timer,
      resolve: resolveDone,
      reject: rejectDone,
    };
    this.#active = active;

    if (!this.#writeCommand(child, `PLAY ${cleanFile}\n`)) {
      this.#settleActive('reject', new Error('no se pudo enviar el audio al reproductor'));
      this.#resetChild();
    }

    return {
      done,
      stop: () => {
        if (active.stopped || active.settled) return;
        active.stopped = true;
        if (this.#child === child) {
          this.#writeCommand(child, 'STOP\n');
        }
        if (this.#active?.id === id) {
          this.#settleActive('resolve');
        }
      },
    };
  }

  /** Stops the background host cleanly and releases resources. Idempotent. */
  dispose(): void {
    this.#clearIdleTimer();
    this.#disposing = true;
    this.#warmed = false;
    this.#warmUpPromise = null;
    const child = this.#child;
    this.#child = null;
    if (child) {
      this.#detachChild();
    }
    if (this.#active && !this.#active.settled) {
      this.#active.stopped = true;
      this.#settleActive('resolve');
    }
    this.#failAllPings(new Error('el host de audio se ha cerrado'));
    if (child) {
      try {
        if (isWritableStdin(child.stdin)) {
          child.stdin?.write('QUIT\n');
          child.stdin?.end();
        }
      } catch {
        // already closed
      }
      try {
        child.kill();
      } catch {
        // already dead
      }
    }
    this.#clearIdleTimer();
    this.#disposing = false;
  }

  #ensureHost(initialFile?: string): ChildProcess {
    if (this.#child) return this.#child;
    const child = this.#launchHost(initialFile);
    this.#child = child;
    this.#warmed = false;
    this.#stdoutBuf = '';
    this.#stderr = '';

    for (const handle of [child, child.stdin, child.stdout, child.stderr] as Array<{
      unref?: () => void;
    } | null>) {
      handle?.unref?.();
    }

    const onStdout = (chunk: Buffer | string): void => {
      if (this.#child !== child) return;
      this.#onStdout(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    };
    const onStderr = (chunk: Buffer | string): void => {
      if (this.#child !== child) return;
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      this.#stderr = (this.#stderr + text).slice(-500);
    };
    const onError = (err: Error): void => {
      if (this.#child !== child) return;
      this.#detachChild();
      this.#child = null;
      this.#warmed = false;
      this.#warmUpPromise = null;
      this.#clearIdleTimer();
      this.#failAllPings(err);
      if (this.#active && !this.#active.settled) {
        if (this.#active.stopped) this.#settleActive('resolve');
        else this.#settleActive('reject', err);
      }
    };
    const onClose = (code: number | null): void => {
      if (this.#child !== child) return;
      this.#detachChild();
      this.#child = null;
      this.#warmed = false;
      this.#warmUpPromise = null;
      this.#clearIdleTimer();
      const msg = this.#stderr.trim() || `el reproductor salió con ${code}`;
      this.#failAllPings(new Error(msg));
      if (this.#active && !this.#active.settled) {
        if (this.#active.stopped || this.#disposing || code === 0) {
          this.#settleActive('resolve');
        } else {
          this.#settleActive('reject', new Error(msg));
        }
      }
    };

    child.stdin?.on?.('error', NOOP_ERROR);
    child.stdout?.on?.('data', onStdout);
    child.stderr?.on?.('data', onStderr);
    child.on?.('error', onError);
    child.on?.('close', onClose);

    this.#cleanupChild = () => {
      child.stdout?.off?.('data', onStdout);
      child.stderr?.off?.('data', onStderr);
      child.off?.('close', onClose);
      child.off?.('error', onError);
      if (child.listenerCount?.('error') === 0) {
        child.on?.('error', NOOP_ERROR);
      }
    };

    return child;
  }

  #detachChild(): void {
    const cleanup = this.#cleanupChild;
    this.#cleanupChild = null;
    cleanup?.();
  }

  #onStdout(chunk: string): void {
    this.#stdoutBuf += chunk;
    for (;;) {
      const nl = this.#stdoutBuf.indexOf('\n');
      if (nl < 0) return;
      const line = this.#stdoutBuf.slice(0, nl).replace(/\r$/, '').trim();
      this.#stdoutBuf = this.#stdoutBuf.slice(nl + 1);
      if (!line || line === 'READY') continue;
      if (line === 'PONG') {
        const next = this.#pings.shift();
        next?.resolve();
        continue;
      }
      if (line === 'OK') {
        if (this.#active && !this.#active.settled) {
          this.#settleActive('resolve');
        }
        continue;
      }
      if (line === 'STOPPED') {
        if (this.#active && !this.#active.settled && this.#active.stopped) {
          this.#settleActive('resolve');
        }
        continue;
      }
      if (line.startsWith('ERR')) {
        const detail = line.slice(3).trim() || 'fallo al reproducir';
        if (this.#active && !this.#active.settled) {
          if (this.#active.stopped) this.#settleActive('resolve');
          else this.#settleActive('reject', new Error(detail));
        }
      }
    }
  }

  #writeCommand(child: ChildProcess, command: string): boolean {
    if (!isWritableStdin(child.stdin)) return false;
    try {
      child.stdin?.write(command);
      return true;
    } catch {
      return false;
    }
  }

  #settleActive(kind: 'resolve' | 'reject', err?: Error): void {
    const active = this.#active;
    if (!active || active.settled) return;
    active.settled = true;
    clearTimeout(active.timer);
    this.#active = null;
    if (kind === 'resolve') active.resolve();
    else active.reject(err ?? new Error('fallo al reproducir'));
    this.#scheduleIdleDispose();
  }

  #failAllPings(err: Error): void {
    const pending = this.#pings.splice(0);
    for (const p of pending) p.reject(err);
  }

  #clearIdleTimer(): void {
    if (this.#idleTimer) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = null;
    }
  }

  #scheduleIdleDispose(): void {
    this.#clearIdleTimer();
    if (
      this.#disposing ||
      !this.#child ||
      this.#active ||
      this.#pings.length > 0 ||
      this.#idleTimeoutMs <= 0
    ) {
      return;
    }
    this.#idleTimer = setTimeout(() => {
      if (!this.#active && this.#pings.length === 0) {
        this.dispose();
      }
    }, this.#idleTimeoutMs);
    this.#idleTimer.unref?.();
  }

  #resetChild(): void {
    this.#clearIdleTimer();
    this.#warmed = false;
    this.#warmUpPromise = null;
    const child = this.#child;
    if (!child) return;
    this.#child = null;
    this.#detachChild();
    this.#failAllPings(new Error('el host de audio se ha cerrado'));
    if (this.#active && !this.#active.settled) {
      if (this.#active.stopped) this.#settleActive('resolve');
      else this.#settleActive('reject', new Error('el host de audio se ha cerrado'));
    }
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
}

export function createPersistentMciSpeaker(
  opts: PersistentSpeakerOptions = {},
): PersistentSpeakerHost {
  return new PersistentSpeakerHost(opts);
}

export function createMciSpeaker(opts: PersistentSpeakerOptions = {}): Speaker {
  const host = new PersistentSpeakerHost(opts);
  return {
    play: (file: string): Playback => host.play(file),
    dispose: (): void => host.dispose(),
  };
}
