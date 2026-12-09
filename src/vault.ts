import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { childEnv } from './child-env.js';
import { uniqueTmpPath } from './fs-tmp.js';
import { paths } from './paths.js';
import { withPortableVaultLock } from './vault-file-lock.js';

/**
 * Secret store: AES-256-GCM over a random 32-byte DEK, and the DEK itself is
 * wrapped with Windows DPAPI (CryptProtectData).
 *
 * Why DPAPI and not a passphrase: the agent runs unattended at 3am, so nobody is
 * there to type a master password. DPAPI scopes the DEK to this Windows user
 * account on this machine, which is exactly the threat model for "a daemon that
 * controls my PC". The trade-off is stated plainly: copy `agent.db` and
 * `vault.enc` to another machine and the secrets will not follow. That is a
 * feature for a personal agent.
 *
 * There is no recovery path by design. If the DPAPI blob is gone, rotate the
 * secrets; do not build a backdoor.
 */
const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface VaultFile {
  version: 1;
  /** base64 wrapped DEK, DPAPI CurrentUser scope. */
  wrappedDek: string;
  /** base64 AES-GCM ciphertext of the JSON secret map. */
  ciphertext: string;
}

const cache = new Map<string, string>();

interface DpapiCacheEntry {
  path: string;
  statKey: string;
  map: Record<string, string>;
}

let dpapiCache: DpapiCacheEntry | null = null;
let inFlightDpapiLoad: {
  path: string;
  statKey: string;
  promise: Promise<Record<string, string>>;
} | null = null;
let cacheGen = 0;

function statKeyOf(filePath: string): string | null {
  try {
    const st = statSync(filePath);
    return `${st.mtimeMs}:${st.size}:${st.ctimeMs}`;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
}

export type DpapiRunner = (data: Buffer, protect: boolean) => Promise<Buffer>;
let dpapiRunnerOverride: DpapiRunner | null = null;

/** @internal Sólo para tests unitarios de caché, reintentos y clasificación DPAPI. */
export function _setDpapiRunnerForTests(runner: DpapiRunner | null): void {
  dpapiRunnerOverride = runner;
}

/**
 * Backends. Windows keeps DPAPI (default there). Anywhere else, or when
 * PA_VAULT_BACKEND=portable, secrets come from environment variables
 * (PA_SECRET_<KEY>, key upper-cased with every non-alphanumeric run turned into
 * "_": telegram:botToken -> PA_SECRET_TELEGRAM_BOTTOKEN) and, optionally, from a
 * JSON file at PA_SECRETS_FILE or <state>/secrets.json. The file must not be
 * readable by group/other (chmod 600): a loose file is refused rather than used.
 * Environment values win over the file. DPAPI cannot exist off Windows, and the
 * portable backend trades its machine binding for filesystem permissions.
 */
export type VaultBackend = 'dpapi' | 'portable';

export function vaultBackend(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): VaultBackend {
  const forced = env.PA_VAULT_BACKEND?.trim().toLowerCase();
  if (forced === 'dpapi' || forced === 'portable') return forced;
  return platform === 'win32' ? 'dpapi' : 'portable';
}

export function envSecretName(key: string): string {
  return `PA_SECRET_${key.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
}

export function portableSecretsFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.PA_SECRETS_FILE?.trim() || join(dirname(paths.vault), 'secrets.json');
}

function readPortableFile(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  if (process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0) {
    throw new Error(`${file} es legible por otros usuarios; ejecuta: chmod 600 ${file}`);
  }
  // Bloc de notas de Windows guarda a veces con BOM: se quita antes de leer.
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // El error de JSON.parse cita un trozo del archivo: con claves dentro, nunca se repite.
    throw new Error(
      `${file} no es un JSON válido; revisa comillas y comas. Debe ser {"clave": "valor"}`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${file} debe ser un objeto JSON {"clave": "valor"}`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) if (typeof v === 'string') out[k] = v;
  return out;
}

export function loadPortableMap(
  env: NodeJS.ProcessEnv = process.env,
  file: string = portableSecretsFile(env),
): Record<string, string> {
  const map = readPortableFile(file);
  // Env wins: map each known key (file keys plus the keys the app asks for) to its variable.
  const known = new Set([...Object.keys(map), ...PORTABLE_KEYS]);
  for (const key of known) {
    const v = env[envSecretName(key)];
    if (v !== undefined && v !== '') map[key] = v;
  }
  return map;
}

/** Keys the app reads, so env-only setups need no file. */
const PORTABLE_KEYS = [
  'provider:apiKey',
  'telegram:botToken',
  'telegram:allowedUserIds',
  'calendar:icsUrl',
  'agent:fullControl',
  'agent:voice',
  'agent:wake',
  'agent:wakeWord',
];

function writePortableFile(file: string, map: Record<string, string>): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw error;
  }
}

/**
 * DPAPI via PowerShell. .NET's ProtectedData is the only dependency-free path to
 * user-scoped key protection from Node without a native addon, and it is what
 * protects the credential stores of every Windows-native app.
 *
 * The base64 payload travels on stdin (`[Console]::In.ReadToEnd()`), NEVER in
 * `-Command` CLI arguments (which are visible in process listings / ETW / WMI).
 */
const DPAPI_TIMEOUT_MS = 30_000;

class DpapiExecError extends Error {
  readonly killed: boolean;
  readonly signal: NodeJS.Signals | null;
  readonly code: string | number | null;
  readonly stderr: string;

  constructor(
    message: string,
    details: {
      killed?: boolean;
      signal?: NodeJS.Signals | null;
      code?: string | number | null;
      stderr?: string;
    },
  ) {
    super(message);
    this.name = 'DpapiExecError';
    this.killed = Boolean(details.killed);
    this.signal = details.signal ?? null;
    this.code = details.code ?? null;
    this.stderr = details.stderr ?? '';
  }
}

function sanitizeDpapiStderr(raw: string): string {
  return raw
    .replace(/[A-Za-z0-9+/=]{32,}/g, '[redacted]')
    .trim()
    .slice(0, 400);
}

/** Resuelve la ruta absoluta de Windows PowerShell 5.1 para evitar búsquedas por PATH. */
export function resolvePowerShellExe(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot?.trim() || 'C:\\Windows';
  const abs = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return existsSync(abs) ? abs : 'powershell.exe';
}

/** True cuando el error de PowerShell indica timeout o contención transitoria del sistema. */
export function isTransientDpapiError(err: unknown, stderr = ''): boolean {
  if (!err || typeof err !== 'object') return /timed?\s*out/i.test(stderr);
  const e = err as {
    killed?: boolean;
    signal?: string | null;
    code?: string | number | null;
    stderr?: string;
    message?: string;
  };
  if (e.killed === true) return true;
  if (e.signal === 'SIGTERM' || e.signal === 'SIGKILL') return true;
  if (e.code === 'ETIMEDOUT' || e.code === 'EAGAIN' || e.code === 'EBUSY') return true;
  const combinedStderr = stderr || e.stderr || e.message || '';
  return /\btimed?\s*out\b/i.test(combinedStderr);
}

async function dpapiOnce(data: Buffer, protect: boolean): Promise<Buffer> {
  const mode = protect ? 'Protect' : 'Unprotect';
  // Base64 in via stdin, base64 out via stdout: keeps binary safe and off the command line.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$raw = [Console]::In.ReadToEnd().Trim()',
    '$b = [Convert]::FromBase64String($raw)',
    `$out = [System.Security.Cryptography.ProtectedData]::${mode}($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Convert]::ToBase64String($out)',
  ].join('\n');
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      resolvePowerShellExe(),
      ['-NoProfile', '-NonInteractive', '-InputFormat', 'Text', '-Command', script],
      {
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
        // Under heavy CPU load (Chrome/Whisper/Defender) cold PowerShell + CLR can exceed 15s.
        timeout: DPAPI_TIMEOUT_MS,
        windowsHide: true,
        env: childEnv(),
      },
      (err, out, errOut) => {
        if (err) {
          const e = err as NodeJS.ErrnoException & {
            killed?: boolean;
            signal?: NodeJS.Signals | null;
            code?: string | number | null;
          };
          reject(
            new DpapiExecError(e.message, {
              killed: e.killed,
              signal: e.signal ?? null,
              code: e.code ?? null,
              stderr: sanitizeDpapiStderr(errOut || ''),
            }),
          );
        } else {
          resolve(out);
        }
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(data.toString('base64'), 'utf8');
  });
  return Buffer.from(stdout.trim(), 'base64');
}

async function dpapi(data: Buffer, protect: boolean): Promise<Buffer> {
  const run = dpapiRunnerOverride ?? dpapiOnce;
  try {
    return await run(data, protect);
  } catch (err) {
    if (!isTransientDpapiError(err)) throw err;
    await new Promise((r) => setTimeout(r, dpapiRunnerOverride ? 10 : 250));
    return await run(data, protect);
  }
}

function isWindowsLockRetryError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null | undefined)?.code;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

async function renameWithWindowsRetry(src: string, dest: string): Promise<void> {
  const maxAttempts = process.platform === 'win32' ? 6 : 1;
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(src, dest);
      return;
    } catch (err) {
      if (attempt >= maxAttempts || !isWindowsLockRetryError(err)) throw err;
      await new Promise((r) => setTimeout(r, attempt * 40));
    }
  }
}

/**
 * Atomic vault write: tmp file + rename, so a crash mid-write leaves the previous
 * vault intact instead of a truncated file. (Also note: `mode: 0o600` is honored
 * on POSIX only; on Windows the file inherits the user ACL, which for a file under
 * the user's own profile is equivalent in practice.)
 */
async function writeVaultFile(payload: VaultFile): Promise<void> {
  mkdirSync(dirname(paths.vault), { recursive: true });
  const tmp = uniqueTmpPath(paths.vault);
  try {
    writeFileSync(tmp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await renameWithWindowsRetry(tmp, paths.vault);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

export function vaultExists(): boolean {
  if (vaultBackend() === 'portable') return true;
  return existsSync(paths.vault);
}

async function saveDpapiMap(map: Record<string, string>): Promise<void> {
  const dek = randomBytes(32);
  try {
    let wrapped: Buffer;
    try {
      wrapped = await dpapi(dek, true);
    } catch (err) {
      throw classifyDpapiError(err);
    }
    // A fresh DEK per write keeps it forward-secure: overwriting a secret does not
    // leave the old one recoverable from the wrapped blob.
    const payload: VaultFile = {
      version: 1,
      wrappedDek: wrapped.toString('base64'),
      ciphertext: encrypt(JSON.stringify(map), dek),
    };
    await writeVaultFile(payload);
    cacheGen++;
    inFlightDpapiLoad = null;
    const newStat = statKeyOf(paths.vault);
    dpapiCache = newStat ? { path: paths.vault, statKey: newStat, map: { ...map } } : null;
  } finally {
    dek.fill(0);
  }
}

/** Create the vault with an empty secret map. Idempotent: refuses to clobber. */
async function initVaultUnlocked(): Promise<void> {
  if (vaultBackend() === 'portable') {
    const file = portableSecretsFile();
    if (!existsSync(file)) writePortableFile(file, {});
    return;
  }
  if (vaultExists()) throw new Error(`vault already exists at ${paths.vault}`);
  await saveDpapiMap({});
  cache.clear();
}

function encrypt(plaintext: string, dek: Buffer): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, dek, iv);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  // iv || tag || ciphertext: GCM is unauthenticated without an explicit tag field.
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

function decrypt(encoded: string, dek: Buffer): string {
  const raw = Buffer.from(encoded, 'base64');
  if (raw.length <= IV_BYTES + TAG_BYTES) throw new Error('vault payload is truncated');
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const body = raw.subarray(IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv(ALGO, dek, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

const VAULT_DAMAGED =
  'La caja fuerte de claves (vault.json) está dañada y no se puede leer. No he tocado nada: si tienes una copia, ponla en su sitio; si no, renómbrala (por ejemplo vault.json.dañado) y abre instalar.bat para guardar tus claves otra vez.';
export const VAULT_OTHER_USER =
  'No puedo abrir la caja fuerte de claves con este usuario de Windows (¿vault.json viene de otro PC o de otro usuario?). Ábrela con el usuario que la creó, o renómbrala y abre instalar.bat para guardar tus claves otra vez.';
export const VAULT_DPAPI_TIMEOUT =
  'Windows tardó demasiado en responder al abrir la caja fuerte de claves (vault.enc). Tus claves NO están dañadas ni vienen de otro PC: suele pasar cuando el equipo está muy cargado; vuelve a intentarlo en unos segundos.';
export const VAULT_DPAPI_UNAVAILABLE =
  'No pude arrancar PowerShell para abrir la caja fuerte de claves (vault.enc). Tus claves NO están dañadas; revisa que Windows PowerShell esté disponible y vuelve a intentarlo.';

/** Clasifica un fallo de PowerShell DPAPI sin enmascarar timeouts ni fallos de arranque. */
export function classifyDpapiError(err: unknown, stderr = ''): Error {
  if (isTransientDpapiError(err, stderr)) {
    return new Error(VAULT_DPAPI_TIMEOUT);
  }
  const code = (err as { code?: string | number | null } | null | undefined)?.code;
  if (code === 'ENOENT' || code === 'EACCES') {
    return new Error(VAULT_DPAPI_UNAVAILABLE);
  }
  return new Error(VAULT_OTHER_USER);
}

/**
 * vault.json for the DPAPI backend. A damaged or foreign file says so in
 * plain Spanish; the JSON parser's own English words (which quote file bytes)
 * never reach the chat.
 */
export function parseDpapiVaultFile(text: string): VaultFile {
  let file: Partial<VaultFile> | null;
  try {
    file = JSON.parse(text.replace(/^\uFEFF/, '')) as Partial<VaultFile> | null;
  } catch {
    throw new Error(VAULT_DAMAGED);
  }
  if (!file || typeof file !== 'object') throw new Error(VAULT_DAMAGED);
  if (file.version !== 1) {
    if (typeof file.version === 'number' && file.version > 1)
      throw new Error(
        'La caja fuerte de claves es de una Asistenta más nueva que esta. Actualiza Asistenta y vuelve a probar.',
      );
    throw new Error(VAULT_DAMAGED);
  }
  if (typeof file.wrappedDek !== 'string' || typeof file.ciphertext !== 'string')
    throw new Error(VAULT_DAMAGED);
  return file as VaultFile;
}

async function loadDpapiMapUncached(filePath: string): Promise<Record<string, string>> {
  const file = parseDpapiVaultFile(readFileSync(filePath, 'utf8'));
  let dek: Buffer;
  try {
    dek = await dpapi(Buffer.from(file.wrappedDek, 'base64'), false);
  } catch (err) {
    throw classifyDpapiError(err);
  }
  try {
    const parsed = JSON.parse(decrypt(file.ciphertext, dek)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(VAULT_DAMAGED);
    }
    return parsed as Record<string, string>;
  } catch {
    // The parser's own words could quote decrypted secrets: never pass them on.
    throw new Error(VAULT_DAMAGED);
  } finally {
    dek.fill(0);
  }
}

async function loadMap(): Promise<Record<string, string>> {
  if (vaultBackend() === 'portable') {
    const map = loadPortableMap();
    for (const [k, v] of Object.entries(map)) cache.set(k, v);
    return map;
  }
  const filePath = paths.vault;
  const statKey = statKeyOf(filePath);
  if (statKey === null) {
    dpapiCache = null;
    inFlightDpapiLoad = null;
    throw new Error(
      `No hay caja fuerte de claves en ${filePath}. Haz doble clic en instalar.bat (o usa pa vault init).`,
    );
  }
  if (dpapiCache && dpapiCache.path === filePath && dpapiCache.statKey === statKey) {
    return { ...dpapiCache.map };
  }
  if (
    inFlightDpapiLoad &&
    inFlightDpapiLoad.path === filePath &&
    inFlightDpapiLoad.statKey === statKey
  ) {
    return { ...(await inFlightDpapiLoad.promise) };
  }
  const gen = cacheGen;
  const promise = loadDpapiMapUncached(filePath).then((loaded) => {
    const currentStat = statKeyOf(filePath);
    if (cacheGen === gen && currentStat === statKey) {
      dpapiCache = { path: filePath, statKey, map: { ...loaded } };
      cache.clear();
      for (const [k, v] of Object.entries(loaded)) cache.set(k, v);
    }
    return loaded;
  });
  inFlightDpapiLoad = { path: filePath, statKey, promise };
  try {
    return { ...(await promise) };
  } finally {
    if (inFlightDpapiLoad?.promise === promise) {
      inFlightDpapiLoad = null;
    }
  }
}

/**
 * Persist the secret map. `deletions` names keys that must NOT survive the
 * write: the portable backend merges over the on-disk file (so env-managed
 * keys keep their file copy), and without an explicit deletion set a removed
 * key would silently resurrect from that file on the next read.
 */
async function saveMap(
  map: Record<string, string>,
  deletions?: ReadonlySet<string>,
): Promise<void> {
  if (vaultBackend() === 'portable') {
    // Only the file is writable; values that come from the environment stay there.
    const fileMap = readPortableFile(portableSecretsFile());
    for (const key of Object.keys(map)) {
      if (process.env[envSecretName(key)]) delete map[key];
    }
    const merged = { ...fileMap, ...map };
    if (deletions) {
      for (const key of deletions) delete merged[key];
    }
    writePortableFile(portableSecretsFile(), merged);
    return;
  }
  await saveDpapiMap(map);
}

export async function unlock(): Promise<void> {
  await loadMap();
}

// Cola de escritura por proceso: loadMap + mutacion + saveMap es UNA
// operacion. Sin ella, dos escrituras concurrentes del mismo proceso cargan
// el mismo mapa viejo y la segunda pierde las claves de la primera (con el
// backend DPAPI, async, basta un await en medio).
let writeChain: Promise<void> = Promise.resolve();

export async function initVault(): Promise<void> {
  return runWriteExclusive(initVaultUnlocked);
}

function runWriteExclusive<T>(op: () => Promise<T>): Promise<T> {
  const run = writeChain.then(() =>
    vaultBackend() === 'portable' ? withPortableVaultLock(portableSecretsFile(), op) : op(),
  );
  writeChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** True when an environment variable overrides this key (env wins). */
function hasEnvOverride(key: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env[envSecretName(key)];
  return v !== undefined && v !== '';
}

/**
 * Cache must mirror what survives a restart. When an env override owns the
 * key, saveMap never writes it to the file, so the written value must NOT
 * stay in cache either: drop it and let the next read re-resolve the env.
 */
function syncCacheAfterWrite(key: string, value: string): void {
  if (hasEnvOverride(key)) {
    cache.delete(key);
  } else {
    cache.set(key, value);
  }
}

export async function vaultSet(key: string, value: string): Promise<void> {
  return runWriteExclusive(async () => {
    const map = await loadMap();
    map[key] = value;
    await saveMap(map);
    // Cache SOLO tras escritura durable: si saveMap falla, vaultGet no debe
    // devolver un valor que nunca llego al disco.
    syncCacheAfterWrite(key, value);
  });
}

/**
 * Set several keys in ONE load+save: the batch either lands together or not
 * at all (single file write). Use it for values that are only meaningful as a
 * group (e.g. mail:address + mail:password), so a failure mid-write never
 * leaves half a pair confirmed. Serialized against writes in this process. Linux portable writers also
 * hold an OS file lock keyed by the effective secrets file, including init/set/rm.
 * Other platforms retain their existing behavior; no Windows mutex is claimed.
 */
export async function vaultSetMany(entries: Record<string, string>): Promise<void> {
  return runWriteExclusive(async () => {
    const map = await loadMap();
    for (const [key, value] of Object.entries(entries)) {
      map[key] = value;
    }
    await saveMap(map);
    // Cache SOLO tras escritura durable (misma regla que vaultSet).
    for (const [key, value] of Object.entries(entries)) {
      syncCacheAfterWrite(key, value);
    }
  });
}

export async function vaultGet(key: string): Promise<string | undefined> {
  // Env gana SIEMPRE y para CUALQUIER clave: se resuelve directamente antes
  // de cache/fichero, sin lista fija de claves. Asi una variable creada (o
  // cambiada) despues de cachear sigue ganando, y las claves env-only son
  // legibles aunque nunca hayan tocado el fichero.
  const env = process.env[envSecretName(key)];
  if (env !== undefined && env !== '') return env;
  if (vaultBackend() === 'dpapi') {
    const map = await loadMap();
    return map[key];
  }
  if (cache.has(key)) return cache.get(key);
  const map = await loadMap();
  return map[key];
}

/**
 * Delete one key. NOTE: deleting does NOT revoke a secret that lives in the
 * environment (PA_SECRET_<KEY> always wins over cache and file); to retire
 * such a secret the variable itself must be removed.
 */
export async function vaultDelete(key: string): Promise<boolean> {
  return runWriteExclusive(async () => {
    const map = await loadMap();
    if (!(key in map)) return false;
    delete map[key];
    // Explicit deletion set: without it the portable merge would resurrect
    // the key from the on-disk file (saveMap merges over fileMap).
    await saveMap(map, new Set([key]));
    cache.delete(key);
    return true;
  });
}

/** Keys only, never values, so listing cannot leak a secret into a transcript. */
export async function vaultList(): Promise<string[]> {
  return Object.keys(await loadMap()).sort();
}

/**
 * EVERY value the vault interface would return right now, as ONE snapshot:
 * the decrypted map (file/DPAPI) plus every PA_SECRET_* environment variable,
 * because vaultGet resolves env for ANY key - an env-only secret is invisible
 * to vaultList but readable by vaultGet, so a check that wants "no current
 * vault value" must see them all. For internal guards only: values in, values
 * compared, nothing logged, returned to a tool result, or sent to a model.
 * Two reads a millisecond apart can legitimately differ (rotation); callers
 * get one consistent snapshot per operation and say so.
 */
export async function vaultSnapshotValues(): Promise<string[]> {
  const values = new Set<string>();
  for (const v of Object.values(await loadMap())) {
    if (v.length > 0) values.add(v);
  }
  for (const [name, v] of Object.entries(process.env)) {
    if (name.startsWith('PA_SECRET_') && v !== undefined && v !== '') values.add(v);
  }
  return [...values];
}

export function clearVaultCache(): void {
  cache.clear();
  dpapiCache = null;
  inFlightDpapiLoad = null;
  cacheGen++;
}

export interface VaultFieldSource {
  key: string;
  source: 'environment' | 'file' | 'missing';
}
function portableVersion(file: string): string {
  let fd: number | undefined;
  try {
    const stat = lstatSync(file);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0
    )
      throw new Error('Almacén ambiguo.');
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const actual = fstatSync(fd);
    if (actual.ino !== stat.ino || actual.dev !== stat.dev) throw new Error('Almacén modificado.');
    const bytes = readFileSync(fd);
    try {
      return createHash('sha256')
        .update(bytes)
        .update(JSON.stringify([stat.dev, stat.ino, stat.mode, stat.mtimeMs, stat.ctimeMs]))
        .digest('hex');
    } finally {
      bytes.fill(0);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw new Error('No se puede verificar el almacén actual.');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function environmentVersion(): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        Object.entries(process.env)
          .filter(
            ([key]) =>
              key.startsWith('PA_SECRET_') ||
              key === 'PA_SECRETS_FILE' ||
              key === 'PA_VAULT_BACKEND',
          )
          .sort(([a], [b]) => a.localeCompare(b)),
      ),
    )
    .digest('hex');
}
/** Internal wizard API: daemon ownership must already be held. Never expose values to prompts. */
export async function configurePortableVault(
  keys: readonly string[],
  review: (fields: readonly VaultFieldSource[]) => Promise<Record<string, string> | undefined>,
): Promise<boolean> {
  if (process.platform !== 'linux' || vaultBackend() !== 'portable')
    throw new Error(
      'Configuración con cambios solo disponible para portable en Linux; Windows es solo guía.',
    );
  if (!keys.length || keys.some((key) => !/^[a-zA-Z][a-zA-Z0-9:_.-]{0,127}$/.test(key)))
    throw new Error('Campos de configuración inválidos.');
  return runWriteExclusive(async () => {
    const file = portableSecretsFile();
    const version = portableVersion(file);
    const envVersion = environmentVersion();
    let original: Record<string, string>;
    try {
      original = readPortableFile(file);
    } catch {
      throw new Error(
        'No se pudo abrir el almacén; no se inicializa ni reemplaza automáticamente.',
      );
    }
    const fields = keys.map(
      (key) =>
        ({
          key,
          source: hasEnvOverride(key) ? 'environment' : original[key] ? 'file' : 'missing',
        }) as VaultFieldSource,
    );
    const changes = await review(fields);
    if (changes === undefined) return false;
    if (
      environmentVersion() !== envVersion ||
      portableSecretsFile() !== file ||
      portableVersion(file) !== version
    )
      throw new Error('La configuración cambió durante la revisión; no se guarda.');
    if (
      Object.keys(changes).some(
        (key) =>
          !keys.includes(key) ||
          hasEnvOverride(key) ||
          typeof changes[key] !== 'string' ||
          !changes[key] ||
          /[\r\n\0]/.test(changes[key] as string),
      )
    )
      throw new Error('Cambios inválidos o gestionados desde entorno; no se guarda.');
    if (!Object.keys(changes).length) return false;
    writePortableFile(file, { ...original, ...changes });
    for (const [key, value] of Object.entries(changes)) syncCacheAfterWrite(key, value);
    return true;
  });
}
