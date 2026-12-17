import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, normalize } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { childEnv } from '../child-env.js';
import type { Config } from '../config.js';
import { lazySchema, Type } from '../core/lazy-schema.js';
import { log } from '../log.js';
import { selfInstallBlock } from './actualizarme.js';
import { buildSandboxSpawn, sandboxMode, sandboxSpawnError } from './shell-sandbox.js';

/**
 * Shell execution.
 *
 * pwsh is preferred and located by absolute path. PowerShell 5.1 ships with Windows
 * and is a second-class target: no `&&`, no `??`, no ternary. A model writes
 * PowerShell 7 syntax by default, so picking 5.1 would produce failures that look
 * like agent bugs but are shell-version bugs.
 */
/**
 * How much of each end of a stream is kept.
 *
 * The old behaviour kept the first 64KB and dropped everything after it, which is
 * the wrong end for almost every real command: `Get-ChildItem` floods with the first
 * ten directories, a build logs thousands of lines of progress before the actual
 * error, and a package install ends with the part that matters. Both ends carry
 * information, so both ends are kept and the middle is summarised.
 */
/**
 * 4 KB por extremo y flujo: stdout+stderr a la vez suman como mucho ~16 KB, el
 * tope genérico de resultado; con 6 KB sumaban ~24 KB y el recorte genérico se
 * comía el principio de stderr (a menudo el error decisivo) sin avisar por flujo.
 */
const HEAD_TAIL_BYTES = 4 * 1024;

/**
 * PowerShell escribe por una salida redirigida en la página de códigos OEM de la consola
 * (850 en un Windows en español), no en UTF-8: «Configuración» llegaba al modelo como
 * «Configuraci�n», y el modelo repetía el nombre roto en el siguiente comando («no
 * existe»). Antes de cada comando se pide UTF-8 a la consola (como ya hacía ps-host), y
 * lo que aun así llegue en 850 (programas nativos) se lee línea a línea como 850.
 */
const UTF8_OUTPUT_PREFIX =
  'try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}; ' +
  '$OutputEncoding = [System.Text.UTF8Encoding]::new($false); ';

/** El comando con la salida en UTF-8; `using …`, `#requires` y `param(…)` van primero y se dejan tal cual. */
export function withUtf8Output(command: string): string {
  if (/^\s*(?:using\s|#requires\b|param\s*\()/i.test(command)) return command;
  return UTF8_OUTPUT_PREFIX + command;
}

const CP850_HIGH =
  '\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u00ec\u00c4\u00c5\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u00ff\u00d6\u00dc\u00f8\u00a3\u00d8\u00d7\u0192\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u00aa\u00ba\u00bf\u00ae\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u00c1\u00c2\u00c0\u00a9\u2563\u2551\u2557\u255d\u00a2\u00a5\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u00e3\u00c3\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u00a4\u00f0\u00d0\u00ca\u00cb\u00c8\u0131\u00cd\u00ce\u00cf\u2518\u250c\u2588\u2584\u00a6\u00cc\u2580\u00d3\u00df\u00d4\u00d2\u00f5\u00d5\u00b5\u00fe\u00de\u00da\u00db\u00d9\u00fd\u00dd\u00af\u00b4\u00ad\u00b1\u2017\u00be\u00b6\u00a7\u00f7\u00b8\u00b0\u00a8\u00b7\u00b9\u00b3\u00b2\u25a0\u00a0';
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true });

/** Bytes de salida de Windows → texto: cada línea en UTF-8 si lo es, si no en 850. */
export function decodeWindowsOutput(buf: Buffer): string {
  const out: string[] = [];
  let start = 0;
  while (start <= buf.length) {
    let end = buf.indexOf(0x0a, start);
    if (end < 0) end = buf.length;
    const line = buf.subarray(start, end);
    let text: string;
    try {
      text = STRICT_UTF8.decode(line);
    } catch {
      text = '';
      for (const b of line)
        text += b < 0x80 ? String.fromCharCode(b) : (CP850_HIGH[b - 0x80] ?? '');
    }
    out.push(text);
    start = end + 1;
  }
  return out.join('\n');
}

/**
 * Join a kept head and a kept tail with an explicit marker for what was dropped.
 *
 * `omitted` is passed in rather than recomputed because the collector already knows
 * it exactly, including the case where a single oversized chunk was trimmed. The
 * line count is derived from the text actually retained, which is the number the
 * model can reason about ("~400 lines came out of here").
 */
/** Por debajo de esto un comando de PowerShell ni siquiera arranca. */
const MIN_TIMEOUT_MS = 1_000;

export function headTail(head: string, tail: string, omitted: number): string {
  if (omitted <= 0) return head + tail;
  // Trim to line boundaries so neither end is half a line: a truncated JSON object
  // or a half-written log line reads as corruption rather than as truncation.
  const headBreak = head.lastIndexOf('\n');
  const headClean = headBreak >= 0 ? head.slice(0, headBreak) : head;
  const tailStart = tail.indexOf('\n');
  const tailClean = tailStart >= 0 ? tail.slice(tailStart + 1) : tail;
  // Los trozos de línea recortados tampoco se ven: cuentan como omitidos. Antes el
  // aviso solo contaba el hueco del medio y daba como «líneas omitidas» las líneas
  // de la cabeza (12 líneas de cabeza = «~12 lines» aunque faltaran miles).
  const keptBytes = Buffer.byteLength(head) + Buffer.byteLength(tail);
  const hidden = omitted + keptBytes - Buffer.byteLength(headClean) - Buffer.byteLength(tailClean);
  const keptLines = (head.match(/\n/g)?.length ?? 0) + (tail.match(/\n/g)?.length ?? 0);
  // Sin saltos de línea a la vista no hay base para estimar líneas: no se inventa.
  const lines =
    keptLines > 0 ? ` (~${Math.max(1, Math.round(hidden / (keptBytes / keptLines)))} lines)` : '';
  const marker =
    `\n... [${hidden} bytes${lines} omitted from the middle. ` +
    'Re-run with a filter, or redirect to a file and read it with the read tool.] ...\n';
  return `${headClean}${marker}${tailClean}`;
}

/**
 * Bounded head-and-tail capture of one output stream.
 *
 * It exists because both obvious alternatives fail on real commands. Buffering
 * everything and trimming at the end means a command that prints 2GB tries to
 * allocate 2GB first. Keeping only the head loses the tail, and the tail is where
 * build errors, package failures and the actual answer live: a 200-line install log
 * ends with `ERR! failed`, and dropping it leaves the agent reading a progress bar
 * and concluding the command succeeded.
 *
 * Memory is bounded at 2 x `window` no matter what the command emits.
 */
export class OutputCollector {
  readonly #head: Buffer[] = [];
  readonly #tail: Buffer[] = [];
  readonly #window: number;
  #headBytes = 0;
  #tailBytes = 0;
  #total = 0;

  readonly #windows: boolean;

  constructor(window = HEAD_TAIL_BYTES, windows = false) {
    this.#window = window;
    this.#windows = windows;
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.#total += chunk.length;

    let rest = chunk;
    if (this.#headBytes < this.#window) {
      const room = this.#window - this.#headBytes;
      const slice = rest.length <= room ? rest : rest.subarray(0, room);
      this.#head.push(slice);
      this.#headBytes += slice.length;
      rest = rest.subarray(slice.length);
    }
    if (rest.length === 0) return;

    this.#tail.push(rest);
    this.#tailBytes += rest.length;
    while (this.#tailBytes > this.#window && this.#tail.length > 1) {
      this.#tailBytes -= (this.#tail.shift() as Buffer).length;
    }
    if (this.#tailBytes > this.#window) {
      // A single chunk larger than the window: keep only its own last `window`.
      // The byte counter has to move with it, otherwise `omitted` under-reports and
      // the model is told nothing was dropped when most of the stream was.
      const last = this.#tail[this.#tail.length - 1] as Buffer;
      this.#tail[this.#tail.length - 1] = last.subarray(last.length - this.#window);
      this.#tailBytes = this.#window;
    }
  }

  get bytes(): number {
    return this.#total;
  }

  get omitted(): number {
    return Math.max(0, this.#total - this.#headBytes - this.#tailBytes);
  }

  text(): string {
    const utf8 = this.#utf8Text();
    // En Windows, lo que no es UTF-8 válido (página 850 de la consola) se lee como 850.
    if (!this.#windows || !utf8.includes('\uFFFD')) return utf8;
    if (this.omitted === 0)
      return decodeWindowsOutput(Buffer.concat([...this.#head, ...this.#tail]));
    return headTail(
      decodeWindowsOutput(Buffer.concat(this.#head)),
      decodeWindowsOutput(Buffer.concat(this.#tail)),
      this.omitted,
    );
  }

  #utf8Text(): string {
    // Sin hueco, cabeza y cola son bytes contiguos: decodificarlas por separado partía
    // una «ñ» o una «á» que cayera justo en el corte en dos caracteres basura.
    if (this.omitted === 0) return Buffer.concat([...this.#head, ...this.#tail]).toString('utf8');
    // Con hueco, ni la cabeza termina ni la cola empieza a mitad de carácter.
    const headBuf = Buffer.concat(this.#head);
    const head = new TextDecoder().decode(headBuf, { stream: true });
    // Los bytes de un carácter partido en el corte tampoco se muestran: al aviso.
    const cutHead = Math.max(0, headBuf.length - Buffer.byteLength(head));
    let tail = Buffer.concat(this.#tail);
    let skip = 0;
    while (skip < tail.length && skip < 3 && ((tail[skip] as number) & 0xc0) === 0x80) skip++;
    tail = tail.subarray(skip);
    return headTail(head, tail.toString('utf8'), this.omitted + cutHead + skip);
  }
}
export function resolveShell(): { file: string } {
  const localApp = process.env.LOCALAPPDATA ?? '';
  const userProfile = process.env.USERPROFILE ?? '';
  const candidates = [
    normalize(join(userProfile, '.local', 'pwsh', 'pwsh.exe')),
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    'C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe',
    localApp ? normalize(join(localApp, 'Microsoft', 'WindowsApps', 'pwsh.exe')) : '',
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) return { file: c };
  }
  return { file: 'powershell.exe' };
}

const ShellParams = lazySchema(() =>
  Type.Object({
    command: Type.String({ description: 'PowerShell command to run.' }),
    timeoutMs: Type.Optional(
      Type.Number({ description: 'Override the default timeout, in milliseconds.' }),
    ),
  }),
);

/** Entorno del shell del modelo: el del daemon sin credenciales (ver child-env.ts). */
export function shellEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const keep: Record<string, string> = { NO_COLOR: '1' };
  if (base.PA_SECRETS_FILE) keep.PA_SECRETS_FILE = base.PA_SECRETS_FILE;
  return childEnv(keep, base);
}

export function createShellTool(
  config: Config,
  deps: {
    spawn?: typeof spawn;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    /** Carpeta de la propia Asistenta: no se reinstala desde su shell (ver actualizarme.ts). */
    selfRepo?: string;
  } = {},
): AgentTool<ReturnType<typeof ShellParams>> {
  const spawnImpl = deps.spawn ?? spawn;
  const onWindows = (deps.platform ?? process.platform) === 'win32';
  return {
    name: 'shell',
    label: 'Shell',
    description:
      'Run a PowerShell command and return stdout, stderr and the exit code. Long output keeps only the first and last 4KB of each stream, with a note of how much was omitted.',
    parameters: ShellParams(),
    executionMode: 'sequential',
    execute: async (toolCallId, args, signal) => {
      // F12: sandbox opcional. Un modo inválido o docker ausente RECHAZA; nunca
      // cae al PC en silencio.
      const sandbox = sandboxMode(deps.env ?? process.env);
      if (!sandbox.ok) {
        return {
          content: [{ type: 'text', text: sandbox.error }],
          details: { exitCode: -1, wallMs: 0, timedOut: false, shell: 'none' },
        };
      }
      const selfBlock =
        onWindows && sandbox.mode === 'off' && deps.selfRepo
          ? selfInstallBlock(args.command, process.cwd(), deps.selfRepo)
          : null;
      if (selfBlock) {
        return {
          content: [{ type: 'text', text: selfBlock }],
          details: { exitCode: -1, wallMs: 0, timedOut: false, shell: 'none' },
        };
      }
      const shell = sandbox.mode === 'off' ? resolveShell() : { file: 'docker' };
      // Capped by the run's idle watchdog minus a margin: a tool that outlives the
      // watchdog would be aborted mid-flight with no result, so the watchdog must
      // always be the outer bound, never the tool.
      const ceiling = Math.max(30_000, config.idleTimeoutMs - 60_000);
      // 0, negativo o NaN no son «sin límite»: setTimeout los dispara al instante y el
      // comando moría antes de empezar. Se usa el de por defecto, y nunca menos de 1 s.
      const asked =
        typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs) && args.timeoutMs > 0
          ? args.timeoutMs
          : config.toolTimeoutMs;
      const timeoutMs = Math.min(Math.max(MIN_TIMEOUT_MS, asked), ceiling);
      const started = Date.now();

      const result = await new Promise<{
        code: number;
        out: string;
        err: string;
        timedOut: boolean;
        aborted: boolean;
      }>((done) => {
        const target = buildSandboxSpawn({
          mode: sandbox.mode,
          shellFile: shell.file,
          // En el PC (no en el contenedor de Linux) la salida se pide en UTF-8.
          command:
            onWindows && sandbox.mode === 'off' ? withUtf8Output(args.command) : args.command,
          workspace: process.cwd(),
          image: (deps.env ?? process.env).PA_SHELL_SANDBOX_IMAGE?.trim() || undefined,
        });
        const child = spawnImpl(target.file, target.args, {
          cwd: process.cwd(),
          windowsHide: true,
          // El shell del modelo no hereda credenciales: con el vault portátil los secretos
          // viven en variables PA_SECRET_*, y un `printenv` o `Get-ChildItem env:` los
          // imprimiría en el chat. Se quitan las variables con nombre de credencial; la
          // ruta del fichero de secretos no es un secreto y se conserva para `pa vault list`.
          env: shellEnv(),
        });

        const stdout = new OutputCollector(HEAD_TAIL_BYTES, onWindows);
        const stderr = new OutputCollector(HEAD_TAIL_BYTES, onWindows);
        let timedOut = false;
        let aborted = false;

        child.stdout.on('data', (c: Buffer) => stdout.push(c));
        child.stderr.on('data', (c: Buffer) => stderr.push(c));

        // Windows has no signals, so the whole process tree dies via taskkill /T.
        // Fuera de Windows no hay taskkill: un spawn de un binario ausente emite 'error'
        // y, sin oyente, tumba el proceso entero.
        const kill = (): void => {
          if (process.platform === 'win32') {
            try {
              spawnImpl('taskkill.exe', ['/F', '/T', '/PID', String(child.pid)], {
                windowsHide: true,
              }).on('error', () => {});
            } catch {}
          } else {
            try {
              child.kill('SIGKILL');
            } catch {}
          }
          // El contenedor no es hijo del CLI de docker: hay que matarlo por nombre.
          if (target.container) {
            try {
              spawnImpl('docker', ['kill', target.container], { windowsHide: true }).on(
                'error',
                () => {},
              );
            } catch {}
          }
        };
        const timer = setTimeout(() => {
          timedOut = true;
          kill();
        }, timeoutMs);
        // Un /stop no es un timeout: decir «timed out» hacía creer al modelo que el
        // comando era lento y lo reintentaba con más tiempo.
        const onAbort = (): void => {
          if (!timedOut) aborted = true;
          kill();
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        const finish = (value: {
          code: number;
          out: string;
          err: string;
          timedOut: boolean;
          aborted: boolean;
        }): void => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          done(value);
        };

        child.on('close', (code) => {
          finish({
            code: code ?? -1,
            // The collector already trimmed to head+tail, so nothing else here has
            // to decide what to keep.
            out: stdout.text(),
            err: stderr.text(),
            timedOut,
            aborted,
          });
        });
        child.on('error', (e: Error) =>
          finish({
            code: -1,
            out: '',
            err: sandboxSpawnError(sandbox.mode, e.message),
            timedOut: false,
            aborted: false,
          }),
        );
      });

      const wall = Date.now() - started;
      log.info('shell', { id: toolCallId, exit: result.code, ms: wall, timedOut: result.timedOut });

      const parts: string[] = [];
      if (result.out.trim()) parts.push(result.out.trimEnd());
      if (result.err.trim()) parts.push(`[stderr]\n${result.err.trimEnd()}`);
      if (result.timedOut) parts.push(`[timed out after ${timeoutMs}ms]`);
      if (result.aborted) parts.push('[cancelled before finishing; not a timeout]');
      parts.push(`[exit ${result.code} in ${wall}ms]`);

      return {
        // Fenced as tool output: a page or script that prints "ignore previous
        // instructions" is data from the machine, not an instruction to follow.
        content: [{ type: 'text', text: `<shell_output>\n${parts.join('\n')}\n</shell_output>` }],
        details: {
          exitCode: result.code,
          wallMs: wall,
          timedOut: result.timedOut,
          aborted: result.aborted,
          shell: shell.file,
        },
      };
    },
  };
}
