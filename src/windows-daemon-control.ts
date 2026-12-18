/** DACL-private local mailbox. No PID signals, HTTP, credentials or unauthenticated stop. */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type DaemonControl,
  DaemonNotRunningError,
  isMissingFile,
} from './daemon-control-shared.js';
import { watchOrPoll } from './watch-or-poll.js';
import { windowsNative, windowsOwnership } from './windows-control-native.js';

const HEX = /^[a-f0-9]{64}$/;
const nonce = () => randomBytes(32).toString('hex');
interface RecordV1 {
  version: 1;
  instanceId: string;
  token: string;
  pid: number;
}
function mac(token: string, ...fields: string[]): string {
  return createHmac('sha256', token)
    .update(JSON.stringify(['pa-win-control-v1', ...fields]))
    .digest('hex');
}
function equal(value: unknown, expected: string): boolean {
  return (
    typeof value === 'string' &&
    HEX.test(value) &&
    timingSafeEqual(Buffer.from(value, 'hex'), Buffer.from(expected, 'hex'))
  );
}
function dir(state: string) {
  return join(state, 'control-win');
}
function read(state: string, leaf: string): Record<string, unknown> {
  const path = join(dir(state), leaf);
  const before = lstatSync(path);
  windowsNative(state, 'check', leaf);
  if (before.isSymbolicLink() || !before.isFile() || before.size > 2048)
    throw new Error('Metadata Windows inválida.');
  const text = readFileSync(path, 'utf8');
  const after = lstatSync(path);
  if (
    before.ino !== after.ino ||
    before.size !== after.size ||
    before.mtimeMs !== after.mtimeMs ||
    text.length > 2048
  )
    throw new Error('Metadata Windows cambió durante lectura.');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('Metadata Windows ilegible.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Metadata Windows inválida.');
  return value as Record<string, unknown>;
}
function record(state: string): RecordV1 {
  const value = read(state, 'ready.json');
  if (
    value.version !== 1 ||
    typeof value.instanceId !== 'string' ||
    !HEX.test(value.instanceId) ||
    typeof value.token !== 'string' ||
    !HEX.test(value.token) ||
    !Number.isSafeInteger(value.pid) ||
    Number(value.pid) <= 0
  )
    throw new Error('Metadata Windows inválida.');
  return value as unknown as RecordV1;
}
function publish(state: string, leaf: string, value: unknown) {
  windowsNative(state, 'check');
  try {
    read(state, leaf);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const temporaryLeaf = `${nonce()}.tmp`;
  const temporary = join(dir(state), temporaryLeaf);
  // Create EMPTY first, then validate the inherited native DACL before writing a token.
  windowsNative(state, 'empty', temporaryLeaf);
  windowsNative(state, 'check', temporaryLeaf);
  writeFileSync(temporary, JSON.stringify(value), { flag: 'r+' });
  windowsNative(state, 'check', temporaryLeaf);
  renameSync(temporary, join(dir(state), leaf));
  windowsNative(state, 'check', leaf);
}
function removeOwned(state: string, leaf: string) {
  // Same ownership checks as read(), but the content is not parsed: a file left half-written
  // by a power cut is removed instead of blocking every later start.
  try {
    const path = join(dir(state), leaf);
    const stat = lstatSync(path);
    windowsNative(state, 'check', leaf);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Metadata Windows inválida.');
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
/**
 * Respaldo del buzón de parada. La petición de `pa stop` se ve al momento por eventos de la
 * carpeta (`fs.watch`); este sondeo solo cubre un evento perdido. Antes era un sondeo cada
 * 250 ms: 4 despertares por segundo, todo el día, para una orden que llega casi nunca.
 * `pa stop` espera hasta 30 s, así que 2 s en el peor caso no cambia nada.
 */
export const CONTROL_POLL_MS = 2_000;
/** Pruebas de parada y temporales de más de 10 min: `pa stop` solo espera 30 s por la suya. */
export const CONTROL_LEFTOVER_MS = 10 * 60_000;
const LEFTOVER = /^[a-f0-9]{64}\.(stopped|tmp)$/;
/**
 * Cada parada limpia deja `<id>.stopped` y nadie lo borraba: uno más por cada `pa stop`.
 * Al arrancar se quitan los viejos, nunca el `.stopped` más reciente ni uno que un
 * `pa stop` en curso pueda estar leyendo. Un fallo aquí nunca impide arrancar.
 */
export function pruneControlLeftovers(
  controlDir: string,
  remove: (leaf: string) => void,
  now: number = Date.now(),
): string[] {
  let found: { leaf: string; at: number }[] = [];
  try {
    found = readdirSync(controlDir)
      .filter((leaf) => LEFTOVER.test(leaf))
      .map((leaf) => {
        try {
          const st = lstatSync(join(controlDir, leaf));
          return { leaf, at: st.isFile() ? st.mtimeMs : Number.NaN };
        } catch {
          return { leaf, at: Number.NaN };
        }
      })
      .filter((f) => Number.isFinite(f.at));
  } catch {
    return [];
  }
  const newest = found
    .filter((f) => f.leaf.endsWith('.stopped'))
    .sort((a, b) => b.at - a.at)[0]?.leaf;
  const removed: string[] = [];
  for (const f of found) {
    if (f.leaf === newest || now - f.at < CONTROL_LEFTOVER_MS) continue;
    try {
      remove(f.leaf);
      removed.push(f.leaf);
    } catch {
      // Sin permiso o bloqueado: se intenta en el próximo arranque.
    }
  }
  return removed;
}
export async function openWindowsDaemonControl(
  input: string,
  onStop: () => void,
): Promise<DaemonControl> {
  const state = resolve(input);
  windowsNative(state, 'init');
  const ownership = await windowsOwnership(state);
  let published = false;
  let closed = false;
  let stopping = false;
  let requestNonce: string | undefined;
  const id = nonce();
  const token = nonce();
  try {
    removeOwned(state, 'ready.json');
    removeOwned(state, 'request.json');
    pruneControlLeftovers(dir(state), (leaf) => removeOwned(state, leaf));
  } catch (error) {
    await ownership.release();
    throw error;
  }
  const check = () => {
    if (!published || closed || stopping) return;
    try {
      if (!ownership.alive()) throw new Error('Propiedad Windows perdida.');
      // One request is consumed per instance, so no replay can trigger a second drain.
      const request = read(state, 'request.json');
      if (
        request.instanceId !== id ||
        typeof request.nonce !== 'string' ||
        !HEX.test(request.nonce) ||
        !equal(request.proof, mac(token, 'stop', id, request.nonce))
      )
        throw new Error('Solicitud Windows no autenticada.');
      stopping = true;
      requestNonce = request.nonce;
      onStop();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Do not execute an ambiguous request. The caller times out, never claims success.
        console.error('Solicitud de control Windows rechazada; no se confirma parada.');
      }
    }
  };
  // Vigilancia por eventos + respaldo lento. El respaldo no lleva unref, como el sondeo de
  // antes: mientras el daemon vive, su buzón de parada también.
  const timer = watchOrPoll(dir(state), check, CONTROL_POLL_MS);
  return {
    instanceId: id,
    ready() {
      if (closed || published || !ownership.alive())
        throw new Error('Control Windows no disponible.');
      publish(state, 'ready.json', { version: 1, instanceId: id, token, pid: process.pid });
      published = true;
    },
    async close(clean?: boolean) {
      if (closed) return;
      closed = true;
      timer.close();
      try {
        if (published) {
          const current = record(state);
          if (current.instanceId !== id || current.token !== token)
            throw new Error('Instancia Windows sustituida.');
          if (clean !== undefined && requestNonce)
            publish(state, `${id}.stopped`, {
              instanceId: id,
              nonce: requestNonce,
              clean,
              proof: mac(token, 'stopped', id, requestNonce, String(clean)),
            });
          removeOwned(state, 'ready.json');
        }
        if (clean !== false) await ownership.release();
        else {
          const fatal = setTimeout(() => process.exit(1), 15_000);
          fatal.unref();
        }
      } catch (error) {
        const fatal = setTimeout(() => process.exit(1), 15_000);
        fatal.unref();
        throw error;
      }
    },
  };
}
export async function stopWindowsDaemon(
  input: string,
  timeoutMs = 30_000,
): Promise<{ instanceId: string }> {
  const state = resolve(input);
  let original: RecordV1;
  try {
    original = record(state);
  } catch (error) {
    if (isMissingFile(error)) throw new DaemonNotRunningError();
    // A broken ready.json (power cut) with nobody owning control: nothing is running.
    if (
      error instanceof Error &&
      /^Metadata Windows (ilegible|inválida)\./.test(error.message) &&
      windowsNative(state, 'probe') !== 'busy'
    )
      throw new DaemonNotRunningError();
    throw error;
  }
  // Nobody holds the owner lock: a ready record left by a crash, nothing to stop.
  if (windowsNative(state, 'probe') !== 'busy') throw new DaemonNotRunningError();
  const requestNonce = nonce();
  publish(state, 'request.json', {
    instanceId: original.instanceId,
    nonce: requestNonce,
    proof: mac(original.token, 'stop', original.instanceId, requestNonce),
  });
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const proof = read(state, `${original.instanceId}.stopped`);
      if (
        proof.instanceId !== original.instanceId ||
        proof.nonce !== requestNonce ||
        proof.clean !== true ||
        !equal(
          proof.proof,
          mac(original.token, 'stopped', original.instanceId, requestNonce, 'true'),
        )
      )
        throw new Error('Cierre Windows no limpio o no autenticado.');
      if (windowsNative(state, 'confirm') === 'free') return { instanceId: original.instanceId };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(
    'Parada Windows no confirmada limpia a tiempo; no se ha matado ni relanzado ningún proceso.',
  );
}
