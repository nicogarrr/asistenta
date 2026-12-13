/** Linux-only local control. No PID signal, remote endpoint or Windows fallback. */
import { spawnSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

type State = 'READY' | 'STOPPING';
type Action = 'status' | 'stop';
interface RecordV1 {
  version: 1;
  instanceId: string;
  token: string;
  pid: number;
}
const HEX = /^[a-f0-9]{64}$/;
const NONCE = () => randomBytes(32).toString('hex');
const LIMIT = 2048;
// 10 s: el daemon puede estar drenando un turno o la máquina cargada; con
// 2 s `pa stop` declaraba «sin respuesta» contra un daemon sano (4 tests de
// daemon-stop-process bajo carga). Esperar es lo correcto en un stop pedido
// por el dueño; un daemon muerto de verdad se detecta por el socket/lock.
const TIMEOUT = 10_000;
// En el servidor, un cliente lento o a medias no puede retener la conexión
// los 10 s del cliente: su petición es local e inmediata (test acota 3,5 s).
const SERVER_RECEIVE_TIMEOUT = 2_500;

function supported(): void {
  if (process.platform !== 'linux')
    throw new Error('Control local solo disponible en Linux; Windows requiere DACL verificada.');
}
function ownedPrivate(path: string, directory: boolean): Stats {
  const stat = lstatSync(path);
  if (
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0 ||
    (directory ? !stat.isDirectory() : !stat.isFile())
  )
    throw new Error('Permisos o propietario de control no seguros.');
  return stat;
}
function controlDir(stateDir: string): string {
  supported();
  const state = resolve(stateDir);
  ownedPrivate(state, true);
  const dir = join(state, 'control');
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  ownedPrivate(dir, true);
  return dir;
}
function recordAt(file: string): RecordV1 {
  const before = ownedPrivate(file, false);
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const after = fstatSync(fd);
    if (
      after.ino !== before.ino ||
      after.dev !== before.dev ||
      after.size > LIMIT ||
      after.uid !== process.getuid?.() ||
      (after.mode & 0o077) !== 0
    )
      throw new Error('Metadata de control cambiada o demasiado grande.');
    let r: RecordV1;
    try {
      r = JSON.parse(readFileSync(fd, 'utf8')) as RecordV1;
    } catch {
      throw new Error('Metadata de control ilegible.');
    }
    if (
      r.version !== 1 ||
      !HEX.test(r.instanceId) ||
      !HEX.test(r.token) ||
      !Number.isSafeInteger(r.pid) ||
      r.pid <= 0
    )
      throw new Error('Metadata de control inválida.');
    return r;
  } finally {
    closeSync(fd);
  }
}
/**
 * Ruta del socket de control. Normalmente vive en `<estado>/control/`, pero
 * un socket Unix admite ~107 bytes de ruta: con un directorio de estado
 * profundo (worktrees anidados, TMPDIR largo de CI) el daemon no podía ni
 * arrancar («Ruta de control demasiado larga», 24 tests y cualquier
 * instalación con la ruta larga). En ese caso el socket va a un directorio
 * privado corto derivado por hash del de control —mismo dueño, 0700,
 * verificado con ownedPrivate; si otro usuario lo pre-creó, se falla en
 * cerrado— y la metadata (ready.json, lock, prueba) sigue en el estado.
 * Cliente y servidor derivan la misma ruta de la misma entrada.
 */
export function daemonControlEndpoint(stateDir: string, id: string): string {
  return endpoint(join(resolve(stateDir), 'control'), id);
}

function endpoint(dir: string, id: string): string {
  const name = join(dir, `${id.slice(0, 24)}.sock`);
  if (Buffer.byteLength(name) <= 100) return name;
  const hash = createHash('sha256').update(dir).digest('hex').slice(0, 16);
  // XDG_RUNTIME_DIR es el sitio canónico (0700, por usuario); si no está o
  // también es largo, tmpdir y por último /tmp.
  const bases = [process.env.XDG_RUNTIME_DIR, tmpdir(), '/tmp'].filter((b): b is string =>
    Boolean(b?.trim()),
  );
  for (const base of bases) {
    const short = join(base, `pa-ctl-${hash}`);
    const candidate = join(short, `${id.slice(0, 24)}.sock`);
    if (Buffer.byteLength(candidate) > 100) continue;
    try {
      mkdirSync(short, { mode: 0o700 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') continue;
    }
    ownedPrivate(short, true);
    return candidate;
  }
  throw new Error('Ruta de control demasiado larga para un socket Unix.');
}
function mac(token: string, ...fields: string[]): string {
  return createHmac('sha256', token)
    .update(JSON.stringify(['pa-control-v1', ...fields]))
    .digest('hex');
}
function equal(a: unknown, b: string): boolean {
  return (
    typeof a === 'string' &&
    HEX.test(a) &&
    timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
  );
}
function send(socket: Socket, value: unknown): void {
  socket.write(`${JSON.stringify(value)}\n`);
}
function receive(socket: Socket, timeoutMs = TIMEOUT): Promise<Record<string, unknown>> {
  return new Promise((yes, no) => {
    let bytes = 0;
    let text = '';
    const timer = setTimeout(() => {
      cleanup();
      socket.destroy();
      no(new Error('Control local sin respuesta a tiempo.'));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', data);
      socket.off('error', error);
      socket.off('end', end);
    };
    const error = () => {
      cleanup();
      no(new Error('Conexión de control interrumpida.'));
    };
    const end = () => {
      cleanup();
      no(new Error('Respuesta de control incompleta.'));
    };
    const data = (chunk: Buffer) => {
      bytes += chunk.length;
      text += chunk.toString('utf8');
      if (bytes > LIMIT) {
        cleanup();
        socket.destroy();
        no(new Error('Mensaje de control demasiado grande.'));
        return;
      }
      if (!text.includes('\n')) return;
      cleanup();
      try {
        if (text.indexOf('\n') !== text.length - 1) throw new Error();
        const value: unknown = JSON.parse(text.trim());
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        yes(value as Record<string, unknown>);
      } catch {
        socket.destroy();
        no(new Error('Protocolo de control inválido.'));
      }
    };
    socket.on('data', data);
    socket.once('error', error);
    socket.once('end', end);
  });
}
/**
 * `pa stop` needs to tell «there is no Asistenta to stop» apart from «stopping failed».
 * Both control paths (Unix socket and Windows) throw this only when it is certain that no
 * daemon owns the state dir: no signed ready record, no control socket, or (Windows) no
 * owner holding the lock. Anything ambiguous keeps throwing its own error.
 */
export class DaemonNotRunningError extends Error {
  constructor() {
    super('Asistenta no está en marcha.');
    this.name = 'DaemonNotRunningError';
  }
}

export function isMissingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

export interface DaemonControl {
  instanceId: string;
  /** Publish READY only after the daemon has finished startup. */
  ready(): void;
  /** Await shutdown completion before releasing OS ownership. */
  close(clean?: boolean): Promise<void>;
}

export async function openDaemonControl(
  stateDir: string,
  onStop: () => void,
): Promise<DaemonControl> {
  if (process.platform === 'win32') {
    const { openWindowsDaemonControl } = await import('./windows-daemon-control.js');
    return openWindowsDaemonControl(stateDir, onStop);
  }
  const dir = controlDir(stateDir);
  const lock = join(dir, 'owner.lock');
  let locked = false;
  const id = NONCE();
  const token = NONCE();
  const address = endpoint(dir, id);
  const fd = openSync(lock, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  const file = join(dir, 'ready.json');
  const temporary = join(dir, `${id}.tmp`);
  const clients = new Set<Socket>();
  let state: State = 'READY';
  let published = false;
  let closed = false;
  const lockStat = fstatSync(fd);
  const assertLock = () => {
    const live = ownedPrivate(lock, false);
    if (!locked || live.ino !== lockStat.ino || live.dev !== lockStat.dev)
      throw new Error('Se perdió la propiedad de control.');
  };
  const server = createServer((socket) => {
    // One request per connection; no multiplexing or unknown commands.
    if (!published || closed || clients.size >= 8) {
      socket.destroy();
      return;
    }
    clients.add(socket);
    socket.setTimeout(TIMEOUT, () => socket.destroy());
    socket.on('error', () => {});
    socket.once('close', () => clients.delete(socket));
    void (async () => {
      try {
        assertLock();
        const nonce = NONCE();
        const requestPromise = receive(socket, SERVER_RECEIVE_TIMEOUT);
        send(socket, {
          version: 1,
          instanceId: id,
          nonce,
          proof: mac(token, 'challenge', id, nonce),
        });
        const req = await requestPromise;
        if (
          req.version !== 1 ||
          req.instanceId !== id ||
          !HEX.test(String(req.nonce)) ||
          !['status', 'stop'].includes(String(req.action)) ||
          !equal(req.proof, mac(token, 'request', id, nonce, String(req.nonce), String(req.action)))
        )
          throw new Error('Control no autenticado.');
        assertLock();
        const current = recordAt(file);
        if (current.instanceId !== id || current.token !== token)
          throw new Error('Instancia de control sustituida.');
        const stop = req.action === 'stop' && state !== 'STOPPING';
        if (req.action === 'stop') state = 'STOPPING';
        socket.end(
          `${JSON.stringify({ version: 1, instanceId: id, state, proof: mac(token, 'ack', id, nonce, String(req.nonce), String(req.action), state) })}\n`,
        );
        // ACK means accepted, not stopped. Lifecycle remains responsible for draining.
        if (stop) onStop();
      } catch {
        socket.destroy();
      }
    })();
  });
  try {
    ownedPrivate(lock, false);
    const result = spawnSync('flock', ['--exclusive', '--nonblock', '4'], {
      stdio: ['ignore', 'ignore', 'ignore', 'ignore', fd],
      timeout: 3000,
    });
    if (result.error || result.status !== 0)
      throw new Error('Control ocupado o flock no disponible; no se ha detenido ningún proceso.');
    locked = true;
    assertLock();
    // Under the OS lock only. A crash may leave metadata, not ownership.
    try {
      const previous = recordAt(file);
      const stale = endpoint(dir, previous.instanceId);
      try {
        const stat = lstatSync(stale);
        if (!stat.isSocket() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
          throw new Error('Socket anterior ambiguo.');
        unlinkSync(stale);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      unlinkSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        // nothing left behind
      } else if (
        error instanceof Error &&
        /^Metadata de control (ilegible|inválida)\./.test(error.message)
      ) {
        // Half-written by a power cut. recordAt already checked owner and permissions
        // before parsing; we hold the lock, so it is ours to remove.
        unlinkSync(file);
      } else throw error;
    }
    await new Promise<void>((yes, no) => {
      server.once('error', no);
      server.listen(address, () => {
        server.removeListener('error', no);
        yes();
      });
    });
    // chmod via an owned endpoint, never metadata-supplied paths.
    const { chmodSync } = await import('node:fs');
    chmodSync(address, 0o600);
  } catch (error) {
    server.close();
    closeSync(fd);
    throw error;
  }

  return {
    instanceId: id,
    ready() {
      if (closed || published) throw new Error('Control ya publicado o cerrado.');
      assertLock();
      writeFileSync(
        temporary,
        JSON.stringify({ version: 1, instanceId: id, token, pid: process.pid }),
        { flag: 'wx', mode: 0o600 },
      );
      renameSync(temporary, file);
      published = true;
    },
    async close(clean?: boolean) {
      if (closed) return;
      closed = true;
      for (const client of clients) client.destroy();
      await new Promise<void>((yes) => server.close(() => yes()));
      try {
        assertLock();
        if (published && recordAt(file).instanceId === id) {
          if (clean !== undefined) {
            const proofFile = join(dir, `${id}.stopped`);
            const proofTemporary = `${proofFile}.tmp`;
            writeFileSync(
              proofTemporary,
              JSON.stringify({
                instanceId: id,
                clean,
                proof: mac(token, 'stopped', id, String(clean)),
              }),
              { flag: 'wx', mode: 0o600 },
            );
            renameSync(proofTemporary, proofFile);
          }
          unlinkSync(file);
        }
      } finally {
        if (clean !== false) {
          locked = false;
          closeSync(fd);
        } else {
          // Failed drain must not admit a replacement beside still-open resources.
          // Keep the OS lock until process death; close the endpoint but never kill a PID.
          const fatal = setTimeout(() => process.exit(1), 15_000);
          fatal.unref();
        }
      }
    },
  };
}

export async function requestDaemonControl(
  stateDir: string,
  action: Action,
): Promise<{ instanceId: string; state: State }> {
  if (action !== 'status' && action !== 'stop') throw new Error('Acción de control no permitida.');
  const dir = controlDir(stateDir);
  const r = recordAt(join(dir, 'ready.json'));
  const address = endpoint(dir, r.instanceId);
  const stat = lstatSync(address);
  if (!stat.isSocket() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
    throw new Error('Socket de control no seguro.');
  const socket = createConnection(address);
  socket.on('error', () => {});
  try {
    const challenge = await receive(socket);
    if (
      challenge.version !== 1 ||
      challenge.instanceId !== r.instanceId ||
      !HEX.test(String(challenge.nonce)) ||
      !equal(challenge.proof, mac(r.token, 'challenge', r.instanceId, String(challenge.nonce)))
    )
      throw new Error('Daemon no autenticado.');
    const nonce = NONCE();
    const response = receive(socket);
    send(socket, {
      version: 1,
      instanceId: r.instanceId,
      nonce,
      action,
      proof: mac(r.token, 'request', r.instanceId, String(challenge.nonce), nonce, action),
    });
    const ack = await response;
    if (
      ack.version !== 1 ||
      ack.instanceId !== r.instanceId ||
      !['READY', 'STOPPING'].includes(String(ack.state)) ||
      !equal(
        ack.proof,
        mac(
          r.token,
          'ack',
          r.instanceId,
          String(challenge.nonce),
          nonce,
          action,
          String(ack.state),
        ),
      )
    )
      throw new Error('Confirmación de control no autenticada.');
    const current = action === 'stop' ? r : recordAt(join(dir, 'ready.json'));
    if (current.instanceId !== r.instanceId || current.token !== r.token)
      throw new Error('La instancia cambió durante la petición.');
    return { instanceId: r.instanceId, state: ack.state as State };
  } finally {
    socket.destroy();
  }
}

/** True when no process holds `owner.lock` (or it was never created). Probe only; holds nothing. */
function ownerLockFree(dir: string): boolean {
  const lock = join(dir, 'owner.lock');
  let fd: number;
  try {
    ownedPrivate(lock, false);
    fd = openSync(lock, constants.O_RDWR | constants.O_NOFOLLOW);
  } catch (error) {
    return isMissingFile(error);
  }
  try {
    const probe = spawnSync('flock', ['--exclusive', '--nonblock', '4'], {
      stdio: ['ignore', 'ignore', 'ignore', 'ignore', fd],
      timeout: 3000,
    });
    return !probe.error && probe.status === 0;
  } finally {
    closeSync(fd);
  }
}

/** Stop and prove both graceful completion and release of OS ownership. */
export async function stopDaemon(
  stateDir: string,
  timeoutMs = 18_000,
): Promise<{ instanceId: string }> {
  if (process.platform === 'win32') {
    const { stopWindowsDaemon } = await import('./windows-daemon-control.js');
    return stopWindowsDaemon(stateDir, Math.max(timeoutMs, 30_000));
  }
  const dir = controlDir(stateDir);
  let original: RecordV1;
  let ack: { instanceId: string; state: State };
  try {
    original = recordAt(join(dir, 'ready.json'));
    // Reintento ante timeout de handshake: con la máquina cargada el daemon
    // sano tardaba >10 s en contestar el challenge y `pa stop` lo declaraba
    // caído. Pedir stop otra vez es idempotente (ack STOPPING vale igual).
    for (let attempt = 0; ; attempt++) {
      try {
        ack = await requestDaemonControl(stateDir, 'stop');
        break;
      } catch (error) {
        const timeout =
          error instanceof Error && error.message === 'Control local sin respuesta a tiempo.';
        if (!timeout || attempt >= 2) throw error;
      }
    }
  } catch (error) {
    // No ready record, or a record left behind with no control socket: nothing is running.
    if (isMissingFile(error)) throw new DaemonNotRunningError();
    // A ready.json half-written by a power cut: if nobody holds the owner lock, nothing runs.
    if (
      error instanceof Error &&
      /^Metadata de control (ilegible|inválida)\./.test(error.message) &&
      ownerLockFree(dir)
    )
      throw new DaemonNotRunningError();
    throw error;
  }
  if (ack.instanceId !== original.instanceId)
    throw new Error('Instancia cambiada; no se confirma la parada.');
  const deadline = Date.now() + timeoutMs;
  const proofFile = join(dir, `${original.instanceId}.stopped`);
  while (Date.now() < deadline) {
    try {
      const stat = ownedPrivate(proofFile, false);
      if (stat.size > LIMIT) throw new Error('Prueba de cierre inválida.');
      const fd = openSync(proofFile, constants.O_RDONLY | constants.O_NOFOLLOW);
      let proof: { instanceId: string; clean: boolean; proof: string };
      try {
        const actual = fstatSync(fd);
        if (
          actual.ino !== stat.ino ||
          actual.dev !== stat.dev ||
          actual.size > LIMIT ||
          actual.uid !== process.getuid?.() ||
          (actual.mode & 0o077) !== 0
        )
          throw new Error('Prueba de cierre modificada.');
        try {
          proof = JSON.parse(readFileSync(fd, 'utf8')) as typeof proof;
        } catch {
          throw new Error('Prueba de cierre ilegible.');
        }
      } finally {
        closeSync(fd);
      }
      if (
        proof.instanceId !== original.instanceId ||
        proof.clean !== true ||
        !equal(proof.proof, mac(original.token, 'stopped', original.instanceId, 'true'))
      )
        throw new Error('El cierre no fue limpio o no se pudo autenticar.');
      const lock = join(dir, 'owner.lock');
      ownedPrivate(lock, false);
      const lockFd = openSync(lock, constants.O_RDWR | constants.O_NOFOLLOW);
      try {
        const acquired = spawnSync('flock', ['--exclusive', '--nonblock', '4'], {
          stdio: ['ignore', 'ignore', 'ignore', 'ignore', lockFd],
          timeout: 3000,
        });
        if (!acquired.error && acquired.status === 0) {
          // Holding ownership here excludes a new startup while confirming no new READY.
          try {
            recordAt(join(dir, 'ready.json'));
            throw new Error('Otra instancia está publicada; parada no confirmada.');
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
          }
          return { instanceId: original.instanceId };
        }
      } finally {
        closeSync(lockFd);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    'Parada aceptada pero no confirmada limpia a tiempo; no se ha matado ni relanzado ningún proceso.',
  );
}
