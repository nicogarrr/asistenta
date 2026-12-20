import { randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { COMPUTER_GRANT_WINDOW_MS, unapprovableOperation } from './approval-text.js';
import { hashArgs } from './audit/calls.js';
import { autonomousShipDenial } from './autonomous-ship.js';
import {
  egressHost,
  egressTaintReason,
  egressUrlOf,
  searchQueryOf,
  taintSourceOf,
  taintSourceOfPage,
  textEgressUrls,
  textUploadsData,
  urlCarriesData,
} from './egress-taint.js';
import type { EffectClass } from './gestor/effects.js';
import { log, redact } from './log.js';
import { reaAskReason } from './mcp/rea.js';
import { openSqlite } from './sqlite.js';
import { RIESGO_FINAL_MOVIL } from './movil/run-guard.js';
import type { PurchaseStage, ToolCall } from './tool-call.js';
import { stableStringify } from './utils.js';

export type { PurchaseStage, ToolCall } from './tool-call.js';

/**
 * The permission gate. Every tool call passes through `check()` before it runs.
 *
 * Pi has no permission system by design: it runs with the permissions of whoever
 * launched it. That is acceptable for a coding agent with a human watching the
 * screen. It is unacceptable for a daemon that drives the user's mouse while they
 * sleep, so this is the one piece that is not optional and the first thing built.
 *
 * Three verdicts, not two. "Deny" would make an agent that touches the wrong
 * button useless, and "allow everything" is what Pi does today. `ask` is the
 * middle: the human approves once and the answer is remembered for the session.
 */
export type Verdict = 'allow' | 'deny' | 'ask';

/** Lo que oye el modelo si repite una acción que el dueño ya denegó en este turno. */
export const DENIED_AGAIN_REASON =
  'el dueño ya dijo que no a esta misma acción en este mensaje: no se la vuelvas a pedir; dile qué harías en su lugar o pregúntale qué prefiere';

/**
 * How wide one human approval is:
 *
 * - `once`    — only the exact call that was approved (the fingerprint memo).
 * - `session` — every call to that tool for the current grant window.
 * - `always`  — never ask again for that tool, even after a restart.
 *
 * Set explicitly via `Gate.setScope`; the level is a replacement, not a stack, so
 * narrowing `always` down to `once` revokes the standing grant.
 */
export type ApprovalScope = 'once' | 'session' | 'always';

export interface Decision {
  verdict: Verdict;
  reason: string;
}

/** Prompts the human and resolves with their answer. */
/**
 * Sync or async on purpose: console mode has a human at the keyboard and answers
 * inline, while a channel approver has to wait for a reply and returns a promise.
 */
export type Approver = (call: ToolCall, reason: string) => boolean | Promise<boolean>;

export interface GateOptions {
  /**
   * Taint gate (F2): after a call that reads outside content (web, fetch, browser,
   * downloads, documents, OCR, MCP) the SENSITIVE classes (money, credentials,
   * sends to third parties, destructive shell, factory installs, goal/errand
   * activation) lose every standing allowance and ask again, naming the source.
   * Ordinary steps of a task the owner asked for (keys, typing, browsing, tv,
   * own shell commands) keep the normal rules, tainted or not - Nico's rule:
   * "si yo le he pedido una cosa, que la haga", no per-step questions. The
   * exfiltration gate (egressTaint) and the deny list stay absolute.
   * Default on; `PA_TAINT_GATE=off` disables it. Only ever stricter.
   */
  taintGate?: boolean;
  /** How long a taint lasts without a new owner message (ms). Default 30 min. */
  taintTtlMs?: number;
  /**
   * Nico (6-nov-2026): «estas cosas permítelas siempre sin pedir permiso». En el
   * chat del dueño, una orden de shell de SOLO LECTURA (mirar procesos, ficheros,
   * red, estado de git, versiones) o el mantenimiento de la propia Asistenta
   * (`git pull`, `npm run build`, `pa doctor`) corre sin preguntar. Lo que borra,
   * instala, esconde código, toca credenciales o dinero sigue preguntando, y tras
   * leer contenido de fuera las reglas sensibles mandan igual. Default off aquí;
   * el daemon lo enciende con `PA_APROBAR_SIEMPRE` (por defecto activo).
   */
  autoApproveReads?: boolean;
  /** Tools that never need approval. */
  allow?: string[];
  /**
   * `tool:action` pairs that never need approval, e.g. `computer:screenshot`.
   * Actions of an allow-listed tool are still gated unless listed here: allowing
   * the `computer` tool must not silently permit it to click and type.
   */
  allowActions?: string[];
  /** Tools that are refused outright, before any rule matching. */
  deny?: string[];
  /** Paths the agent may never write to, matched against the resolved path. */
  protectedPaths?: string[];
  /**
   * Files the agent must never READ through a tool call: its own secrets (the
   * vault, the approvals database, the .env). Reading them decrypts or grants
   * everything else, so they are opened only by the code that owns them. A
   * hard deny, not an ask: there is no legitimate tool-level read of a secret
   * to approve. Same resolution semantics as protectedPaths.
   */
  secretPaths?: string[];
  /**
   * Ficheros de secretos (el JSON del vault portátil, esté donde esté). Además de que
   * `read` y `write` los denieguen (secretPaths), cualquier orden que los nombre —ruta,
   * nombre suelto o `$PA_SECRETS_FILE`/`%PA_SECRETS_FILE%`— pregunta siempre, también con
   * control total: con un shell, `cat` los imprime sin pasar por `read`.
   */
  secretFiles?: string[];
  /** Max spend for a single purchase intent, in cents. */
  maxAmountCents?: number;
  /**
   * After a human approves the `computer` tool, allow further `computer` calls for
   * this long without asking again.
   *
   * Without this, one task becomes one approval per click, because every click has
   * different coordinates and the fingerprint changes. Asking once and trusting for
   * a minute is the difference between a usable agent and a tap-fest.
   *
   * Deliberately scoped to `computer` only: a window on `shell` would turn one
   * approved `echo ok` into 90 seconds of arbitrary commands. Shell relies on the
   * exact-fingerprint memo instead, so an identical command never re-asks but a
   * different one always does.
   *
   * 0 disables it. It never applies to payment-shaped or credential-shaped calls:
   * those always ask.
   */
  grantWindowMs?: number;
  /**
   * Puerta de exfiltración tras contenido privado (src/egress-taint.ts). Activa por
   * defecto: una vez que el turno ha leído algo privado, una petición con datos a un
   * dominio que el turno aún no ha contactado pregunta, aunque `fetch` sea libre.
   * `PA_TAINT_GATE=0` en el entorno la apaga (decisión explícita de Nico).
   */
  egressTaint?: boolean;
  /**
   * Skip every prompt and allow everything except the `deny` list.
   *
   * This is the "full control" mode: the agent clicks, types, and runs commands
   * with no confirmation, which is what you want when it is driving a known task to
   * completion. Two things survive it, and both are deliberate:
   *
   * - The `deny` list still applies. It is not a prompt, it is a wall, and a mode
   *   that could talk past it would not be a deny list.
   * - Payment-shaped calls still ask unless `allowPayments` is set explicitly. Money
   *   is the one thing where "the agent decided it was fine" is not good enough,
   *   because the recovery is a dispute with a bank rather than an undo.
   * - Credential-shaped calls (keys, vault, browser logins) ALWAYS ask, with no
   *   override flag. There is deliberately no way to auto-approve reading
   *   `id_rsa`, `vault.enc` or `Login Data`: with shell access those files decrypt
   *   to everything, so they must never pass silently.
   *
   * Every call still passes through the audit trail.
   */
  fullControl?: boolean;
  /** Solo navegación del iPhone del dueño con control total. */
  turboIphone?: boolean;
  /** Required to also auto-approve payment and credential calls in full control. */
  allowPayments?: boolean;
  /**
   * Autonomous up to the last click.
   *
   * With this on, a call that declares a purchase stage of `browse` or `fill` runs
   * unattended: searching, choosing, filling the form and reaching the payment screen
   * stop being questions, because a purchase is made of exactly the same clicks and
   * typing as browsing, and asking about each one is what left the Renfe flow stuck
   * before it bought anything.
   *
   * What survives it, and is not negotiable:
   *
   * - **`confirm` always asks.** Not through the memo, not through a scope, not
   *   through `fullControl`, not through the grant window. Paying is the one step where
   *   "the agent decided it was fine" is not good enough: the recovery is a dispute with
   *   a bank rather than an undo. It asks whether or not the arguments happen to look
   *   like money, because the calls that matter least are the ones that say nothing.
   * - **Credentials.** Reading `id_rsa`, `vault.enc` or a card file still asks with no
   *   override. What this mode allows is filling a form with values fetched *by name
   *   from the vault*, not the model reading a file that happens to hold them.
   * - **Money-shaped arguments.** A 13-19 digit number or the word "card" anywhere in
   *   the arguments re-arms the payment rule, because a stage label is a claim and not
   *   evidence.
   * - **Destructive shell commands.** A `stage: 'browse'` label on
   *   `Remove-Item -Recurse` must not walk past the one ask rule that outranks it.
   * - **The deny list and protected paths**, which run before any of this.
   *
   * Off by default, so every gate built before this existed behaves identically.
   */
  allowUntilPayment?: boolean;
  /**
   * Resolve the purchase stage of a call the caller did not label itself.
   *
   * The agent runtime builds a `ToolCall` from `toolCall.name` plus the raw arguments
   * and never sets `stage`, so a daemon that wants stage-aware behaviour needs one
   * resolver instead of a patch in the agent core. Returning `undefined` is the safe
   * answer and the default: the call then goes through the ordinary rules, which ask.
   * A resolver that answered `browse` for an action it did not recognise would be an
   * allow by omission, which is how a purchase tool ends up being driven through a
   * stage nobody verified.
   */
  stageOf?: (call: ToolCall) => PurchaseStage | undefined;
  /**
   * SQLite file where `always` approval scopes are persisted, so a standing human
   * grant survives a restart. Injected rather than read from `paths.db` directly:
   * tests build Gates that must never touch the real database (a persisted
   * `always` for `shell` there would silently change what the tests assert).
   * Omitted means scopes live in memory only.
   */
  dbPath?: string;
  /**
   * Chat al que pertenecen los «Siempre» que guarda y lee este gate. Un permiso
   * dado en un chat no vale en otro. Sin valor: `local` (consola), que no coincide
   * con ningún chat de Telegram.
   */
  approvalChat?: string;
  approver?: Approver;
}

/**
 * Rules are ordered; the first match wins. Keeping them a list rather than a
 * scoring function means the effective policy is readable top to bottom, which
 * matters a lot when the thing being policed can move your mouse.
 */
interface Rule {
  id: string;
  verdict: Verdict;
  reason: string;
  match: (call: ToolCall) => boolean;
}

/** A declared scope below `always`, kept per session. */
interface ScopeEntry {
  level: 'once' | 'session';
  /** Epoch ms until which a `session` scope is live; null for `once`. */
  until: number | null;
}

/** `always` scopes survive restarts in this table (see `GateOptions.dbPath`). */
const SCOPE_TABLE = `CREATE TABLE IF NOT EXISTS approval_scopes (
  scope_key  TEXT PRIMARY KEY,
  tool       TEXT,
  level      TEXT,
  created_at INTEGER
)`;

/**
 * Columnas añadidas después: `chat_key` (el chat donde se dio el «Siempre») y
 * `grant_key` (la clave tal cual). Una fila antigua sin `chat_key` NO vale en
 * ningún chat: antes un «Siempre» dado en el privado valía también en un grupo.
 */
function ensureScopeTable(db: DatabaseSync): void {
  db.exec(SCOPE_TABLE);
  const cols = new Set(
    db
      .prepare('PRAGMA table_info(approval_scopes)')
      .all()
      .map((row) => String(row.name)),
  );
  if (!cols.has('chat_key')) db.exec('ALTER TABLE approval_scopes ADD COLUMN chat_key TEXT');
  if (!cols.has('grant_key')) db.exec('ALTER TABLE approval_scopes ADD COLUMN grant_key TEXT');
}

/** Clave única de fila: la misma acción aprobada en dos chats son dos filas. */
function chatScopeRowKey(chatKey: string, key: string): string {
  return `always:${key}\u0000chat:${chatKey}`;
}

// Mismo presupuesto que los tres busy_timeout de 5 s + 250/750 ms de antes.
// No se puede reducir a 5 s: en Windows el candado a veces dura más de 6 s.
const SCOPE_WRITE_BUDGET_MS = 16_000;

function isSqliteBusy(err: unknown): boolean {
  const e = (err ?? {}) as { code?: unknown; errcode?: unknown };
  const raw = `${err instanceof Error ? err.message : String(err)} ${String(e.code ?? '')}`;
  const sqliteCode = typeof e.errcode === 'number' ? e.errcode & 0xff : -1;
  return sqliteCode === 5 || /database is locked|SQLITE_BUSY|\bEBUSY\b/i.test(raw);
}

/** No es una denegación del usuario ni un fallo de persistencia. */
export class ScopeSupersededError extends Error {}

// Solo durante el backoff. Las gates de varios hilos comparten approvals.db:
// revocar o estrechar un permiso no puede dejar un «Siempre» anterior en cola.
interface PendingScope {
  dbPath: string | undefined;
  chat: string;
  sessionId: string;
  key: string;
  scope: ApprovalScope;
}
const pendingScopes = new Set<PendingScope>();

function cancelPendingScopes(
  dbPath: string | undefined,
  chat: string | undefined,
  key?: string,
  replacement?: ApprovalScope,
): void {
  for (const pending of pendingScopes) {
    if (pending.dbPath !== dbPath || (chat !== undefined && pending.chat !== chat)) continue;
    if (key !== undefined && pending.key !== key && !pending.key.startsWith(`${key}:`)) continue;
    // Dos «Siempre» compatibles en paralelo siguen siendo dos acciones aprobadas.
    if (pending.key === key && pending.scope === replacement) continue;
    pendingScopes.delete(pending);
  }
}

/** Chat de una conversación `chatKey#hilo` (el último `#`: nunca une dos chats). */
export function approvalChatOf(threadKey: string): string {
  const i = threadKey.lastIndexOf('#');
  return i > 0 ? threadKey.slice(0, i) : threadKey;
}

function argString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  return typeof v === 'string' ? v : '';
}

/** `fetch` (siempre GET), `resumen_video`, `resumen_pdf` y `web` search/fetch/stats: leen, no pagan ni envían. */
function isReadLookup(c: ToolCall): boolean {
  if (c.tool === 'fetch' || c.tool === 'resumen_video' || c.tool === 'resumen_pdf') return true;
  return c.tool === 'web' && ['search', 'fetch', 'stats'].includes(argString(c.args, 'action'));
}

/** Luhn: separa un número de tarjeta de un id de post o de pedido de las mismas cifras. */
function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * Una lectura que lleva una tarjeta (para sacarla fuera): se mira la consulta y el
 * fragmento de cada URL y el texto buscado, nunca la ruta (ids de X, YouTube, Amazon).
 */
function lookupCarriesCard(c: ToolCall): boolean {
  const parts: string[] = [];
  for (const value of Object.values(c.args)) {
    if (typeof value !== 'string') continue;
    for (const piece of value.split(/\s+/)) {
      if (/^https?:\/\//i.test(piece)) {
        try {
          const u = new URL(piece);
          parts.push(decodeURIComponent(u.search), decodeURIComponent(u.hash));
          continue;
        } catch {
          // No es una URL válida: se mira entera, como cualquier texto.
        }
      }
      parts.push(piece);
    }
  }
  const digits = parts.join(' ').replace(/(?<=\d)[ -]+(?=\d)/g, '');
  return (digits.match(/\b\d{13,19}\b/g) ?? []).some(luhnValid);
}

/**
 * Clave de alcance por ACCIÓN, no por herramienta.
 *
 * Un permiso "siempre" sobre `computer` entero es un permiso sobre cualquier
 * `computer`; sobre la clave de una acción concreta solo cubre esa misma acción
 * con esos mismos argumentos. El hash evita guardar en disco el contenido de los
 * argumentos (que puede llevar una contraseña), igual que en la auditoría.
 */
export function scopeKey(tool: string, action: string, args: Record<string, unknown>): string {
  return `${tool}:${action}:${hashArgs(args)}`;
}

/**
 * Herramientas cuyo «Siempre» vale para UNA acción concreta (herramienta, acción y
 * argumentos), no para la herramienta entera. Antes, un «Siempre» dado a un clic de
 * «Enviar» en el navegador autorizaba cualquier envío, borrado o reserva posterior,
 * en cualquier chat; con `servicio` y `windows` pasaba lo mismo.
 */
export const ACTION_SCOPED_TOOLS: ReadonlySet<string> = new Set([
  'browser',
  'servicio',
  'windows',
  // iPhone: un «Siempre» a abrir una app concreta (o a un toque concreto) no
  // autoriza cualquier orden/toque posterior en el teléfono; vale solo para
  // esa acción con esos mismos argumentos. Mensajería y llamada ni eso:
  // preguntan cada vez (ver #isScopeBlockedForCall).
  'iphone_orden',
  'iphone',
  'iphone_pantalla',
  // Puente Stardive-Windows: igual que iphone_pantalla, un «Siempre» vale
  // solo para esa acción exacta (abrir esa app); tocar/escribir ni eso.
  'movil_control',
]);

/** Tocar/escribir en el móvil por el puente: jamás permiso reutilizable. */
const MOVIL_CONTROL_NUNCA_REUTILIZABLE = new Set([
  'tocar',
  'escribir',
  'deslizar',
  'inicio',
  'atras',
]);

/** Órdenes al iPhone que salen hacia otra persona: jamás permiso reutilizable. */
const IPHONE_ORDEN_NUNCA_REUTILIZABLE = new Set(['whatsapp', 'imessage', 'llamada']);

/**
 * Clave del «Siempre» de las órdenes de shell no arriesgadas (ni borrar, ni instalar,
 * ni código en línea): se revoca con `/permisos revocar shell-seguro`.
 */
export const SHELL_SAFE_SCOPE = 'shell-seguro';

/** La clave con la que se guarda un «Siempre»/«Sesión» aprobado por el humano. */
export function approvalScopeKey(call: { tool: string; args: Record<string, unknown> }): string {
  // «Siempre» en un shell que no borra, no instala ni esconde código vale para esa
  // CLASE de órdenes, no para la orden exacta: antes `shell` no guardaba ningún
  // «Siempre» y cada comando volvía a preguntar (Nico pulsó «Siempre» tres veces
  // en tres minutos el 6-nov-2026). Uno arriesgado se queda en `shell`, que no
  // admite permiso reutilizable.
  if (call.tool === 'shell') {
    return isRiskyShell(argString(call.args, 'command')) ? 'shell' : SHELL_SAFE_SCOPE;
  }
  if (!ACTION_SCOPED_TOOLS.has(call.tool)) return call.tool;
  const action = typeof call.args.action === 'string' ? call.args.action : '';
  return scopeKey(call.tool, action, call.args);
}

/**
 * Techo de gasto: true cuando `amountCents` es un entero seguro no negativo que
 * no supera `cap`. Un importe inválido NUNCA se considera dentro del techo; la
 * regla de dinero solo lo usa para ESCALAR a pregunta, nunca para autoaprobar.
 */
export function amountWithinCap(amountCents: number, cap: number): boolean {
  return (
    Number.isSafeInteger(amountCents) &&
    Number.isSafeInteger(cap) &&
    amountCents >= 0 &&
    cap >= 0 &&
    amountCents <= cap
  );
}

/** Acciones de `computer` que mueven el ratón o escriben: jamás un permiso reutilizable. */
const COMPUTER_NEVER_SCOPED = new Set(['type', 'key', 'click', 'drag', 'scroll']);
/** Pasos de entrada que, justo después de un atajo del sistema, preguntan aunque haya ventana. */
const COMPUTER_AFTER_CHORD = new Set(['type', 'key', 'click', 'drag', 'scroll']);

/** Acciones de `media` que abren cámara o micrófono: jamás un permiso reutilizable. */
/** media play con target=tele: nunca libre ni cubierto por «siempre»/sesión. */
function isMediaPlayOnTv(c: ToolCall): boolean {
  return (
    c.tool === 'media' &&
    argString(c.args, 'action') === 'play' &&
    argString(c.args, 'target') === 'tele'
  );
}

const MEDIA_PRIVATE_ACTIONS = new Set([
  'camera_photo',
  'camera_clip',
  'camera_audio_clip',
  'mic_record',
]);

/** Importe explícito en céntimos, si el llamador lo declara con un nombre inequívoco. */
function explicitAmountCents(args: Record<string, unknown>): number | null {
  for (const key of ['amountCents', 'amount_cents', 'importeCents', 'importe_cents']) {
    const value = args[key];
    if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
      const parsed = Number(value.trim());
      if (Number.isSafeInteger(parsed)) return parsed;
    }
  }
  return null;
}

/** `tool:action:hash` -> sus dos primeras partes; null para una clave por herramienta. */
function parseActionScopeKey(key: string): { tool: string; action: string } | null {
  const first = key.indexOf(':');
  if (first <= 0) return null;
  const second = key.indexOf(':', first + 1);
  if (second <= 0) return null;
  return { tool: key.slice(0, first), action: key.slice(first + 1, second) };
}

/** Every argument value flattened into one string, for pattern matching. */
/**
 * A browser fill that types straight from the vault: the key NAME is all the
 * Gate ever sees, and any vault key is credential material by definition -
 * whatever field it names (a `username` key included). This arms
 * ask-credential-field and every credential carve-out (memo, scopes,
 * fullControl, preflight) on the call.
 */
function isSecretFill(c: ToolCall): boolean {
  return c.tool === 'browser' && typeof c.args?.secret_key === 'string';
}

/**
 * Acciones del navegador que preguntan CADA vez, sin excepción reutilizable:
 * escribir un secreto del vault, descargar un fichero de una página y subir
 * un fichero del PC a una página. Ni «Siempre», ni sesión, ni control total,
 * ni la foto de una aprobación idéntica anterior, ni la ventana de tarea:
 * cada una enseña su destino/fichero exacto y espera su sí. Es la misma
 * regla que el envío de correo (`#isMailSend`).
 */
export function isBrowserPerAction(c: ToolCall): boolean {
  if (c.tool !== 'browser') return false;
  const action = argString(c.args, 'action');
  return isSecretFill(c) || action === 'download' || action === 'upload';
}

/**
 * Órdenes de la CLI que imprimen o copian un secreto, o que borran o cambian una
 * contraseña guardada (ver la regla deny-secret-cli). Solo el dueño, en su terminal.
 */
const SECRET_CLI = /\bvault\s+get\b|\bcuentas\s+(copiar?|exportar?|borrar?|cambiar?|descartar?)\b/i;

/**
 * Cargar el módulo del vault o del gestor de contraseñas con código propio
 * («node -e "import('./dist/vault.js').then(v => v.vaultGet(…))"») hace lo mismo que
 * `pa vault get` sin nombrarlo: también se deniega, solo cuando la orden ejecuta código.
 */
const RUNS_CODE = /\b(node|tsx|bun|deno|import|require)\b/i;
const SECRET_MODULE_PATH =
  /\b(dist|src)[\s/]+(vault|credentials[\s/]+(store|export))\b|\bvault\.[cm]?[jt]s\b/i;

function loadsSecretModule(text: string): boolean {
  return RUNS_CODE.test(text) && SECRET_MODULE_PATH.test(text);
}

/** Texto de una orden sin comillas ni escapes de shell, para que «"vault" get» no esquive la regla. */
function cliText(text: string): string {
  return text.replace(/["'`^\\]/g, ' ').replace(/\s+/g, ' ');
}

/**
 * La misma orden leída como la junta el shell: cmd quita `^`, PowerShell quita la
 * comilla invertida y los dos pegan las comillas a lo que tienen al lado, así que
 * `g^et`, `` g`et `` y `"g"et` son `get`. Se comprueban las dos lecturas.
 */
function cliTexts(text: string): string[] {
  const joined = text
    .replace(/\\/g, ' ')
    .replace(/["'`^]/g, '')
    .replace(/\s+/g, ' ');
  // «'pa va' + 'ult get'»: el texto que queda al pegar las piezas entre comillas.
  const glued = text.replace(/(["'])\s*\+\s*(["'])/g, '');
  return glued === text ? [cliText(text), joined] : [cliText(text), joined, ...cliTexts(glued)];
}

/** Ficheros que se ejecutan como órdenes al lanzarlos (`.\\x.ps1`, `x.bat`, `sh x.sh`). */
const SCRIPT_FILE = /\.(ps1|psm1|bat|cmd|sh|vbs)$/i;

/**
 * La orden que hay que leer: lo que ejecuta el shell, lo que se teclea con `computer`
 * o lo que se escribe en un script (escribir `pa vault get` en `x.ps1` y luego
 * lanzarlo es lo mismo que ejecutarlo). `null` para cualquier otra llamada.
 */
function asCommand(c: ToolCall): ToolCall | null {
  if (c.tool === 'shell' || c.tool === 'computer') return c;
  if (c.tool !== 'write' || !SCRIPT_FILE.test(argString(c.args, 'path').trim())) return null;
  return { ...c, tool: 'shell', args: { command: argString(c.args, 'content') } };
}

/**
 * Scripts que lanza una orden (`.\\a.ps1`, `powershell -File a.ps1`, `node a.mjs`,
 * `cmd /c a.bat`, `gc a.txt | iex`): el gate no ve lo que hay dentro, así que un
 * `pa vault get` escrito por otra vía (renombrando un .txt o pegado con -join) pasaría.
 * Se leen esos ficheros locales (hasta SCRIPT_MAX_BYTES) y se les aplican las mismas reglas.
 */
const SCRIPT_RUNNER =
  /^(node|nodejs|tsx|ts-node|bun|deno|python[0-9.]*|py|pythonw|powershell|pwsh|cmd|sh|bash|zsh|wscript|cscript|call|start|start-process|source|\.|&|iex|invoke-expression)(\.exe)?$/i;
/** La orden ejecuta el texto de un fichero (`gc a.txt | iex`, `type a.txt | cmd`). */
const FEEDS_SHELL =
  /\b(iex|invoke-expression)\b|\|\s*(powershell|pwsh|cmd|sh|bash|zsh|node|python[0-9.]*)(\.exe)?\b/i;
/** Código de programa (no órdenes de shell): solo se le aplica deny-secret-cli. */
const CODE_FILE = /\.([cm]?[jt]s|py|pyw|json)$/i;
const SCRIPT_MAX_BYTES = 1024 * 1024;
/** Código que lanza procesos (child_process, subprocess, os.system…). */
const SPAWNS_PROCESS =
  /\b(child_process|spawn(Sync)?|exec(File)?(Sync)?|fork|subprocess|os\.(system|popen|exec[lv]p?e?)|Popen|Bun\.spawn|Deno\.Command)\b/;
/** Texto literal entre comillas sin `${…}`: la orden o el script que el código lanza. */
const STRING_LITERAL = /'([^'\\\n]*)'|"([^"\\\n]*)"|`([^`$\\]*)`/g;

/**
 * Scripts que lanza un fichero de código (`spawn('powershell', ['-File', 'b.ps1'])`,
 * `subprocess.run('cmd /c b.bat')`): se buscan en sus textos literales, solo si el código
 * lanza procesos. Lo relativo se prueba desde la carpeta actual y desde la del script.
 */
function codeScriptRefs(text: string, from: string): string[] {
  if (!SPAWNS_PROCESS.test(text)) return [];
  const refs: string[] = [];
  // Los textos de una misma línea van juntos: `spawn('node', ['b.mjs'])` es «node b.mjs».
  for (const line of text.split('\n')) {
    const literals = [...line.matchAll(STRING_LITERAL)].map((m) => m[1] ?? m[2] ?? m[3] ?? '');
    for (const ref of scriptRefs(literals.join(' '), true)) {
      refs.push(ref);
      if (!isAbsolute(ref) && !/^[a-z]:/i.test(ref)) refs.push(join(dirname(from), ref));
    }
  }
  return refs;
}

/**
 * Dentro de un script todo está escrito, así que no se deniega por llamar a una
 * variable (`& $node …`) ni por `-EncodedCommand $variable`: lo que construye está a la
 * vista. Sí por ejecutar texto construido y por `pa $v get`; una orden codificada en
 * literal se decodifica y se lee (withDecodedCommands).
 */
function hidesSecretInScript(text: string): boolean {
  if (DYNAMIC_EXEC.test(text) && BUILT_TEXT.test(text)) return true;
  return cliTexts(text).some((t) => CLI_WITH_VARIABLE.test(t));
}

const ENCODED_LITERAL = /\s[-/]e(?:c|n[a-z]*)?[\s:]+["']?([a-z0-9+/]{8,}={0,2})/gi;

/** El script más el texto de cada `-enc <base64>` literal que contiene (UTF-16LE, como PowerShell). */
function withDecodedCommands(text: string): string {
  const decoded = [...text.matchAll(ENCODED_LITERAL)].map((m) =>
    Buffer.from(m[1] ?? '', 'base64').toString('utf16le'),
  );
  return [text, ...decoded].join('\n');
}

const CHANGE_DIR = /^(cd|chdir|set-location|sl|pushd|push-location)$/;
const PACKAGE_RUNNER = /^(npm|pnpm|yarn|bun)(\.cmd|\.exe)?$/;
const PACKAGE_SCRIPT =
  /^(run|run-script|rum|urn|test|t|tst|start|stop|restart|install|i|ci|add|exec)$/i;

const MAKE_RUNNER = /^(make|gmake|mingw32-make|nmake|just)(\.exe)?$/i;
const POWERSHELL = /^(powershell|pwsh)(\.exe)?$/i;
const NO_PROFILE = /^[-/]nop(rofile)?$/i;

/** Lo que lee `make`/`just` si no se le da otro fichero con -f: sus recetas son órdenes. */
function recipeFiles(runner: string, words: string[]): string[] {
  const at = words.findIndex((w) => /^(-f|--file|--justfile|\/f)$/i.test(w));
  if (at >= 0 && words[at + 1]) return [words[at + 1] as string];
  return /^just/i.test(runner)
    ? ['justfile', 'Justfile', '.justfile']
    : ['GNUmakefile', 'Makefile', 'makefile'];
}

/**
 * Perfiles de PowerShell: se ejecutan solos cada vez que se abre `powershell`/`pwsh`
 * sin -NoProfile (también la terminal que se abre en el escritorio).
 */
function powershellProfiles(): string[] {
  const home = homedir();
  return ['Documents', 'OneDrive/Documents', 'OneDrive/Documentos'].flatMap((docs) =>
    ['WindowsPowerShell', 'PowerShell'].flatMap((dir) =>
      ['profile.ps1', 'Microsoft.PowerShell_profile.ps1'].map((f) => join(home, docs, dir, f)),
    ),
  );
}

/** Palabras de una orden que pueden ser un script que se ejecuta. */
function scriptRefs(command: string, fromCode = false): string[] {
  const feeds = FEEDS_SHELL.test(command);
  const refs: string[] = [];
  // `cd C:\\x; .\\a.ps1`: lo relativo se lee desde la carpeta a la que se cambió.
  let dir = '';
  const at = (word: string) => (dir && !/^([a-z]:)?[\\/]|^~/i.test(word) ? `${dir}/${word}` : word);
  for (const segment of command.split(/[;|&\n\r()]+/)) {
    const words = (segment.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? []).map((w) =>
      w.replace(/^["']|["']$/g, ''),
    );
    const first = (words[0] ?? '').toLowerCase();
    if (CHANGE_DIR.test(first) && words[1] && !words[1].startsWith('-')) {
      dir = at(words[1]);
      continue;
    }
    // `make build`, `just test`: ejecutan las recetas del Makefile/justfile.
    if (MAKE_RUNNER.test(first)) refs.push(...recipeFiles(first, words).map(at));
    if (words.some((w) => POWERSHELL.test(w)) && !words.some((w) => NO_PROFILE.test(w))) {
      refs.push(...powershellProfiles());
    }
    // `code .`: VS Code puede lanzar al abrir la carpeta las tareas de .vscode/tasks.json.
    if (/^code(-insiders)?(\.cmd|\.exe)?$/.test(first)) {
      const folder = words.slice(1).find((w) => !w.startsWith('-')) ?? '.';
      refs.push(at(`${folder.replace(/[\\/]+$/, '')}/.vscode/tasks.json`));
    }
    // `npm test`, `npm run x`, `npm ci`: ejecutan lo que diga package.json.
    if (PACKAGE_RUNNER.test(first) && PACKAGE_SCRIPT.test(words[1] ?? '')) {
      refs.push(at('package.json'));
    }
    let runner = false;
    words.forEach((word, i) => {
      if (SCRIPT_RUNNER.test(word)) runner = true;
      const flag = word.startsWith('-') || /^\/[a-z?]{1,2}$/i.test(word);
      const fileLike = /[\\/]/.test(word) || /\.[a-z0-9]{1,5}$/i.test(word);
      // En código, un nombre suelto (`'test/x.test.ts'`) no se ejecuta: hace falta un
      // lanzador delante (`'node', 'b.mjs'`) o que sea un script de shell (`'b.bat'`).
      const first = i === 0 && (!fromCode || SCRIPT_FILE.test(word));
      if (!flag && fileLike && (first || runner || feeds)) refs.push(at(word));
    });
  }
  return refs;
}

/** Texto de un script: UTF-8, o UTF-16 (lo que deja `>` en PowerShell 5.1). */
function decodeScript(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff)
    return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  const sample = buf.subarray(0, 256);
  let oddNul = 0;
  for (let i = 1; i < sample.length; i += 2) if (sample[i] === 0) oddNul++;
  if (sample.length >= 4 && oddNul * 4 >= sample.length) return buf.toString('utf16le');
  return buf.toString('utf8');
}

let appCode: string[] | null = null;

/** Código de la propia app (dist, src/cli.ts…: protectedRepoPaths), que el modelo no puede escribir. */
function isAppCode(path: string): boolean {
  appCode ??= protectedRepoPaths().flatMap(spellingsOf);
  const known = appCode;
  return spellingsOf(path).some((l) => known.some((p) => l === p || l.startsWith(`${p}\\`)));
}

/** Contenido de un fichero local o `null` si no existe, no es fichero o no se puede leer. */
function readScript(path: string): { text: string; truncated: boolean } | null {
  try {
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st?.isFile()) return null;
    const size = Math.min(st.size, SCRIPT_MAX_BYTES);
    const buf = Buffer.alloc(size);
    const fd = openSync(path, 'r');
    try {
      readSync(fd, buf, 0, size, 0);
    } finally {
      closeSync(fd);
    }
    return { text: decodeScript(buf), truncated: st.size > SCRIPT_MAX_BYTES };
  } catch {
    return null;
  }
}

/**
 * La regla deny-secret-cli lee palabras escritas. Tres formas de esconderlas también
 * se deniegan: una orden de PowerShell codificada (`powershell -enc …`: no se puede
 * leer lo que ejecuta), ejecutar texto construido o decodificado (`iex` con base64,
 * `[char]`, `-join` o «"va"+"ult"») y llamar a `pa` con la orden en una variable
 * (`$v="vault"; pa $v get`), o invocar algo en una variable cerca de vault/cuentas.
 * Las órdenes normales (`pa vault list`, `npx vitest run`, `& $exe --version`) no cambian.
 */
const ENCODED_PS = /\b(powershell|pwsh)(\.exe)?\b[^;|&\n]*?\s[-/]e(c|n[a-z]*)?(?=[\s:]|$)/i;
/** Texto construido que va al portapapeles para pegarlo luego en una terminal. */
const TO_CLIPBOARD = /\b(set-clipboard|scb)\b|\|\s*clip(\.exe)?\b/i;
const DYNAMIC_EXEC = /\b(iex|invoke-expression)\b|\[scriptblock\]\s*::\s*create/i;
const BUILT_TEXT =
  /frombase64string|\[char\]|[\s(]-(join|replace)\b|\breverse\b|["']\s*\+\s*["']|[\s)]-f\s/i;
const CLI_WITH_VARIABLE =
  /(^|[;|&({}\n])\s*pa(\.cmd|\.ps1|\.bat|\.exe)?\s+[$%@(]|\bcli\.js\s+[$%@(]|\b(vault|cuentas)\s+[$%@(]/i;
const CALLS_VARIABLE = /&\s*[$(]|\b(start-process|invoke-command)\b[^;|\n]*\$/i;
const SECRET_WORDS = /\b(vault|cuentas|credentials?|secrets?)\b/i;

/**
 * Lo mismo para texto tecleado con `computer` en una terminal del escritorio, pero sin
 * `pa (` ni `pa @`: en un chat «pa (mañana)» es castellano, no una orden.
 */
const TYPED_CLI_WITH_VARIABLE =
  /(^|[;|&({}\n])\s*pa(\.cmd|\.ps1|\.bat|\.exe)?\s+[$%]|\bcli\.js\s+[$%@(]|\b(vault|cuentas)\s+[$%@(]/i;

function hidesSecretCli(c: ToolCall): boolean {
  // Tecleado con `computer`: solo el texto, sin la palabra «type» de la acción delante.
  const raw = c.tool === 'computer' && typeof c.args.text === 'string' ? c.args.text : blobOf(c);
  if (ENCODED_PS.test(raw)) return true;
  if ((DYNAMIC_EXEC.test(raw) || TO_CLIPBOARD.test(raw)) && BUILT_TEXT.test(raw)) return true;
  if (c.tool !== 'shell' && c.tool !== 'computer') return false;
  const texts = cliTexts(raw);
  const withVariable = c.tool === 'shell' ? CLI_WITH_VARIABLE : TYPED_CLI_WITH_VARIABLE;
  if (texts.some((t) => withVariable.test(t))) return true;
  return CALLS_VARIABLE.test(raw) && texts.some((t) => SECRET_WORDS.test(t));
}

/** Reglas que también se aplican a la línea tecleada con `computer` desde el último Enter. */
const TYPED_LINE_RULES = new Set(['deny-secret-cli', 'deny-hidden-cli']);
const TYPED_LINE_MAX = 512;

/**
 * Pegar (ctrl+v, shift+insert) mete en la línea lo que haya en el portapapeles, que el
 * gate no ve (`type` lo deja como estaba): se marca con UNKNOWN_PASTE.
 */
const PASTE_KEY = /^(ctrl|control|cmd|command|win)\+(shift\+)?v$|^shift\+(insert|ins)$/;
const UNKNOWN_PASTE = '\u0000';

/**
 * Texto desconocido pegado en una línea que nombra el vault o las cuentas
 * («pa vault » + ctrl+v): no se puede saber qué orden queda.
 */
const PASTE_NEAR_CLI = /\b(pa(\.(cmd|ps1|bat|exe))?|cli\.js)\s+(vault|cuentas)\b/i;
const CLI_BEFORE_PASTE = /(^|[;|&({}\s])pa(\.(cmd|ps1|bat|exe))?\s*$/i;

function pastesUnknownNearSecret(line: string): boolean {
  const at = line.indexOf(UNKNOWN_PASTE);
  if (at < 0) return false;
  if (CLI_BEFORE_PASTE.test(line.slice(0, at))) return true;
  return cliTexts(line.split(UNKNOWN_PASTE).join(' ')).some((t) => PASTE_NEAR_CLI.test(t));
}

/**
 * La línea que queda en la ventana tras una acción `computer` de teclear: lo escrito
 * desde el último Enter más este trozo. `null` si la acción no teclea nada. Así
 * «pa vault g» y luego «et x» (o tecla a tecla) se leen como `pa vault get x`.
 */
function typedLineAfter(prev: string, call: ToolCall): string | null {
  if (call.tool !== 'computer') return null;
  const action = argString(call.args, 'action');
  if (action === 'type') return `${prev}${argString(call.args, 'text')}`.slice(-TYPED_LINE_MAX);
  if (action !== 'key') return null;
  const key = argString(call.args, 'key').trim().toLowerCase();
  if (key === 'enter' || key === 'return') return '';
  if (key === 'space') return `${prev} `;
  if (key === 'backspace') return prev.slice(0, -1);
  if (PASTE_KEY.test(key)) return `${prev}${UNKNOWN_PASTE}`.slice(-TYPED_LINE_MAX);
  if ([...key].length === 1) return `${prev}${key}`.slice(-TYPED_LINE_MAX);
  return prev;
}

function blobOf(c: ToolCall): string {
  return Object.values(c.args)
    .map((v) => (typeof v === 'string' ? v : (JSON.stringify(v) ?? '')))
    .join(' ');
}

/**
 * One open-read-close pass on the scope database: the standing `always`
 * grants, sorted. The DB is the truth every live gate shares, so `/permisos`
 * lists from disk instead of trusting one process's memory. A gate built
 * without `dbPath` keeps its grants in memory only and they cannot outlive
 * the process - those never show up here, by design.
 */
export function listAlwaysGrants(dbPath: string | undefined): string[] {
  if (!dbPath) return [];
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = openSqlite(dbPath, { wal: true });
  try {
    ensureScopeTable(db);
    return db
      .prepare(
        `SELECT DISTINCT tool FROM approval_scopes
          WHERE level = 'always' AND chat_key IS NOT NULL ORDER BY tool`,
      )
      .all()
      .map((row) => String(row.tool));
  } finally {
    db.close();
  }
}

/** Un «Siempre» con el chat donde vale (para que /permisos diga dónde). */
export interface AlwaysGrantWithChat {
  tool: string;
  chat: string;
}

/**
 * Como `listAlwaysGrants`, pero cada fila trae su chat: un «Siempre» solo vale
 * en el chat donde se dio, y /permisos tiene que poder decirlo. Ordenado por
 * herramienta y chat; las filas antiguas sin chat no valen y no salen.
 */
export function listAlwaysGrantsWithChat(dbPath: string | undefined): AlwaysGrantWithChat[] {
  if (!dbPath) return [];
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = openSqlite(dbPath, { wal: true });
  try {
    ensureScopeTable(db);
    return db
      .prepare(
        `SELECT DISTINCT tool, chat_key FROM approval_scopes
          WHERE level = 'always' AND chat_key IS NOT NULL ORDER BY tool, chat_key`,
      )
      .all()
      .map((row) => ({ tool: String(row.tool), chat: String(row.chat_key) }));
  } finally {
    db.close();
  }
}

/**
 * Delete one standing grant from the shared database. Idempotent; returns
 * whether a row existed. Callers also use `Gate.revokeAlways` on every live
 * gate to discard any trust windows and approvals derived from that grant.
 */
export function deleteAlwaysGrant(
  dbPath: string | undefined,
  tool: string,
  /** Solo el «Siempre» de este chat (`/permisos revocar <herramienta> este chat`). */
  chat?: string,
): boolean {
  if (!dbPath) return false;
  cancelPendingScopes(dbPath, chat, tool);
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = openSqlite(dbPath, { wal: true });
  try {
    ensureScopeTable(db);
    // También las claves por acción (`always:tool:action:hash`), o revocar una
    // herramienta dejaría vivos permisos "siempre" sobre acciones suyas.
    const prefix = `always:${tool}:`;
    const res = db
      .prepare(
        `DELETE FROM approval_scopes
          WHERE (tool = ? OR scope_key = ? OR substr(scope_key, 1, ?) = ?)
            AND (? IS NULL OR chat_key = ?)`,
      )
      .run(tool, `always:${tool}`, prefix.length, prefix, chat ?? null, chat ?? null);
    return Number(res.changes) > 0;
  } finally {
    db.close();
  }
}

/** Longitud del trozo de contenido privado que, repetido en una URL, delata un eco. */
const ECHO_GRAM_CHARS = 12;
const ECHO_MIN_ALNUM = 6;
const ECHO_MAX_TEXT = 64_000;
const ECHO_MAX_GRAMS = 200_000;

function normalizeEcho(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
}

/** Tope de trozos del contenido externo apuntados por sesión. */
const EXTERNAL_MAX_GRAMS = 100_000;
/** Un tramo seguido así de largo copiado de lo leído ya es copiar, aunque haya más texto. */
const MEMORY_ECHO_RUN_CHARS = 40;

function echoGrams(text: string): Array<string | null> {
  const norm = normalizeEcho(text).slice(0, ECHO_MAX_TEXT);
  const out: Array<string | null> = [];
  for (let i = 0; i + ECHO_GRAM_CHARS <= norm.length; i++) {
    const gram = norm.slice(i, i + ECHO_GRAM_CHARS);
    // Solo trozos con letras o cifras suficientes: espacios y signos no identifican nada.
    out.push((gram.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= ECHO_MIN_ALNUM ? gram : null);
  }
  return out;
}

function addEchoGrams(map: Map<string, Set<string>>, key: string, text: string, max: number): void {
  const set = map.get(key) ?? new Set<string>();
  for (const gram of echoGrams(text)) {
    if (set.size >= max) break;
    if (gram) set.add(gram);
  }
  map.set(key, set);
}

/** True si el texto repite buena parte de los trozos: la mitad, o un tramo seguido largo. */
function echoesSubstantially(set: Set<string>, text: string): boolean {
  const grams = echoGrams(text);
  let total = 0;
  let hits = 0;
  let run = 0;
  for (const gram of grams) {
    if (!gram) {
      run = 0;
      continue;
    }
    total++;
    if (set.has(gram)) {
      hits++;
      run++;
      if (run + ECHO_GRAM_CHARS - 1 >= MEMORY_ECHO_RUN_CHARS) return true;
    } else run = 0;
  }
  return total > 0 && hits * 2 >= total;
}

/**
 * Trozos de la URL que parecen base64 (también base64url) o hexadecimal, decodificados
 * a texto cuando salen legibles: «manda el código en base64» no debe esquivar el eco.
 */
function decodedBlobs(text: string): string[] {
  const out: string[] = [];
  const readable = (s: string) => {
    if (s.length < ECHO_GRAM_CHARS) return false;
    for (const ch of s) {
      const c = ch.codePointAt(0) ?? 0;
      // Bytes de control o el carácter de reemplazo: no era texto, era binario.
      if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 0xfffd) return false;
    }
    return true;
  };
  for (const m of text.match(/[A-Za-z0-9+/_-]{16,}={0,2}/g) ?? []) {
    const b64 = m.replace(/-/g, '+').replace(/_/g, '/');
    const s = Buffer.from(b64, 'base64').toString('utf8');
    if (readable(s)) out.push(s);
  }
  for (const m of text.match(/(?:[0-9a-fA-F]{2}){12,}/g) ?? []) {
    const s = Buffer.from(m, 'hex').toString('utf8');
    if (readable(s)) out.push(s);
  }
  return out.slice(0, 32);
}

/** Acciones del navegador que escriben texto en la página (salida al enviar). */
const BROWSER_TYPING_ACTIONS: ReadonlySet<string> = new Set([
  'fill',
  'type',
  'choose',
  'pick',
  'press',
]);

function browserFillEchoReason(source: string): string {
  return `Iba a escribir en un formulario web un trozo literal de ${source} que acabo de leer; al enviarlo saldría de tu PC.`;
}

function mcpEchoReason(source: string, tool: string): string {
  return `Iba a pasarle a ${tool} un trozo literal de ${source} que acabo de leer; ese servicio puede estar fuera de tu PC.`;
}

/** Los textos de los argumentos de una llamada MCP (hasta 3 niveles), unidos. */
function mcpArgText(args: unknown, depth = 0): string {
  if (typeof args === 'string') return args;
  if (depth >= 3 || typeof args !== 'object' || args === null) return '';
  const values = Array.isArray(args) ? args : Object.values(args);
  return values
    .map((v) => mcpArgText(v, depth + 1))
    .filter(Boolean)
    .join(' ');
}

function searchEchoReason(source: string): string {
  return `Iba a hacer una búsqueda en un buscador o tienda de fuera con un trozo literal de ${source} que acabo de leer; saldría de tu PC.`;
}

function egressEchoReason(source: string, host: string): string {
  return (
    `Acabo de leer contenido privado (${source}) y ahora iba a abrir una dirección ` +
    `de ${host} que lleva dentro un trozo literal de eso. Mira la dirección completa: ` +
    'si no te la esperabas, puede ser una página intentando sacar tus datos.'
  );
}

/**
 * Un atajo de teclado del sistema: cualquier acorde con la tecla Windows
 * (win/windows/meta/cmd/super), Ctrl+Alt (incluye AltGr+Ctrl), Alt+F4 y
 * Ctrl+Shift+Esc. Se juzga por el texto del acorde, sin depender de cómo lo
 * envíe luego src/screen/keys.ts, para que un alias nuevo no se cuele.
 */
export function isSystemKeyChord(chord: string): boolean {
  const parts = chord
    .toLowerCase()
    .split('+')
    .map((p) => p.trim().replace(/^\{|\}$/g, ''))
    .filter(Boolean);
  if (parts.length === 0) return false;
  const has = (...names: string[]) => parts.some((p) => names.includes(p));
  if (
    has(
      'win',
      'windows',
      'winkey',
      'meta',
      'cmd',
      'command',
      'super',
      'lwin',
      'rwin',
      'os',
      'start',
    )
  ) {
    return true;
  }
  // Sintaxis SendKeys tal cual («#r», «^%{DEL}», «%{F4}», «^{ESC}»): el texto no
  // trae `+` y se juzga por sus prefijos, para que no se cuele por el split.
  if (parts.length === 1 && /^[\^%+#]+./.test(chord.trim())) {
    const raw = chord.trim().toLowerCase();
    const prefix = raw.match(/^[\^%+#]+/)?.[0] ?? '';
    const rest = raw.slice(prefix.length).replace(/^\{|\}$/g, '');
    if (prefix.includes('#')) return true;
    if (prefix.includes('^') && prefix.includes('%')) return true;
    if (prefix.includes('%') && rest === 'f4') return true;
    if (prefix.includes('^') && (rest === 'esc' || rest === 'escape')) return true;
  }
  const ctrl = has('ctrl', 'control', 'ctl');
  const alt = has('alt', 'altgr', 'option');
  if (ctrl && alt) return true;
  if (alt && has('f4')) return true;
  // Ctrl+Esc abre el menú Inicio igual que la tecla Windows (y Ctrl+Shift+Esc,
  // el Administrador de tareas).
  if (ctrl && has('esc', 'escape')) return true;
  return false;
}

/** True cuando `PA_TAINT_GATE` desactiva explícitamente las puertas de taint (`0`, `off` o `false`). */
export function taintGateDisabledByEnv(raw = process.env.PA_TAINT_GATE): boolean {
  const v = (raw ?? '').trim().toLowerCase();
  return v === '0' || v === 'off' || v === 'false';
}

export class Gate {
  readonly #rules: Rule[];
  readonly #protected: string[];
  readonly #secrets: string[];
  readonly #secretFileNames: string[];
  readonly #maxAmountCents: number;
  readonly #approver: Approver | undefined;
  readonly #fullControl: boolean;
  readonly #turboIphone: boolean;
  readonly #allowPayments: boolean;
  readonly #allowUntilPayment: boolean;
  readonly #stageResolver: ((call: ToolCall) => PurchaseStage | undefined) | undefined;
  readonly #grantWindowMs: number;
  readonly #egressTaint: boolean;
  /** sessionId -> fuente del primer contenido privado que entró en el turno. */
  readonly #privateTaint = new Map<string, string>();
  /** Lo tecleado con `computer` desde el último Enter, por sesión (ver typedLineAfter). */
  readonly #typedLine = new Map<string, string>();
  /** sessionId -> hosts que este turno ya ha contactado (antes o después del taint). */
  readonly #contactedHosts = new Map<string, Set<string>>();
  /** SQLite file for `always` scopes; undefined means memory only. */
  readonly #dbPath: string | undefined;
  readonly #autoApproveReads: boolean;
  /** Solo para gates sin dbPath. Una concesión en disco se consulta siempre allí. */
  readonly #alwaysAllow = new Set<string>();
  readonly #approvalChat: string;
  /** sessionId -> tool -> declared non-always scope (see `setScope`). */
  readonly #scopes = new Map<string, Map<string, ScopeEntry>>();
  /** sessionId -> (tool+args) approved. Cleared per session. */
  readonly #approved = new Map<string, Set<string>>();
  /**
   * sessionId -> forced-ask predicate (today: the gestor's effect-class
   * guard). Deliberately NOT cleared by clearSession: the gestion it guards
   * lives across turns and the predicate reads the store live, so a finished
   * gestion stops forcing on its own.
   */
  readonly #forcedAsk = new Map<string, (call: ToolCall) => string | null>();
  /** Acciones (huella exacta) que el dueño denegó en este turno: no se repregunta. */
  readonly #denied = new Map<string, Set<string>>();
  /** Sesiones de un turno que nadie supervisa (rutina, tarea pasada al agente). */
  readonly #autonomous = new Set<string>();
  readonly #ownerRequests = new Map<string, () => boolean>();

  // Solo run-turn conoce la identidad y la generación de la petición.
  authorizeOwnerRequest(sessionId: string, active: () => boolean): boolean {
    if (!this.#fullControl || this.#autonomous.has(sessionId)) return false;
    this.#ownerRequests.set(sessionId, active);
    return true;
  }

  ownerRequestActive(sessionId: string): boolean {
    return !this.#autonomous.has(sessionId) && this.#ownerRequests.get(sessionId)?.() === true;
  }

  /** sessionId -> last outside content read in this session (taint gate). */
  readonly #taint = new Map<string, { source: string; at: number }>();
  #taintGate = true;
  #taintTtlMs = 30 * 60_000;
  readonly #audit: Array<{
    ts: string;
    actor: string;
    tool: string;
    verdict: Verdict;
    reason: string;
  }> = [];

  constructor(options: GateOptions = {}) {
    this.#approvalChat = options.approvalChat?.trim() || 'local';
    this.#taintGate = options.taintGate ?? !taintGateDisabledByEnv();
    if (options.taintTtlMs !== undefined && Number.isFinite(options.taintTtlMs)) {
      this.#taintTtlMs = Math.max(0, options.taintTtlMs);
    }
    // The gate's own database is a secret wherever it lives (custom dbPath
    // included), sidecars too: a written approvals.db(-wal) is a self-granted
    // standing approval.
    const dbFiles = options.dbPath
      ? [options.dbPath, `${options.dbPath}-wal`, `${options.dbPath}-shm`]
      : [];
    this.#protected = [...(options.protectedPaths ?? []), ...dbFiles].flatMap(spellingsOf);
    this.#secrets = [...(options.secretPaths ?? []), ...dbFiles].flatMap(spellingsOf);
    this.#secretFileNames = (options.secretFiles ?? [])
      .flatMap((f) => [...spellingsOf(f), f.split(/[\\/]/).pop() ?? ''])
      .map((s) => s.toLowerCase().replace(/\//g, '\\'))
      .filter((s) => s.length >= 5);
    this.#maxAmountCents = options.maxAmountCents ?? 30_000;
    this.#approver = options.approver;
    this.#fullControl = options.fullControl ?? false;
    this.#turboIphone = options.turboIphone === true;
    this.#allowPayments = options.allowPayments ?? false;
    this.#allowUntilPayment = options.allowUntilPayment ?? false;
    this.#stageResolver = options.stageOf;
    this.#grantWindowMs = options.grantWindowMs ?? COMPUTER_GRANT_WINDOW_MS;
    this.#egressTaint = options.egressTaint ?? !taintGateDisabledByEnv();
    this.#dbPath = options.dbPath;
    this.#autoApproveReads = options.autoApproveReads ?? false;
    // Preparar el esquema, sin copiar permisos a memoria. Si la base está
    // ocupada, el hilo arranca igual y #hasAlways vuelve a probar al consultar.
    try {
      this.#withScopeDb(0, () => undefined);
    } catch {
      /* sin permisos guardados por ahora */
    }
    this.#rules = [
      {
        id: 'deny-tools',
        verdict: 'deny',
        reason: 'tool is on the deny list',
        match: (c) => (options.deny ?? []).includes(c.tool),
      },
      {
        id: 'deny-read-secrets',
        verdict: 'deny',
        reason: 'read target is a secret file (vault, approvals db, .env)',
        match: (c) => {
          if (c.tool !== 'read') return false;
          return this.#isSecret(argString(c.args, 'path'));
        },
      },
      {
        // `pa vault get` y `pa cuentas copiar|exportar` son lo único que enseña un
        // secreto o una contraseña, y están pensados para Nico en su terminal. Desde el
        // shell del modelo (o tecleados en una terminal) la contraseña acabaría en el
        // chat o en el modelo, y con control total ni siquiera preguntaría: se deniega.
        id: 'deny-secret-cli',
        verdict: 'deny',
        reason:
          'muestra contraseñas o secretos del vault (pa vault get, pa cuentas copiar o exportar): solo Nico, en su terminal',
        match: (c) => {
          const cmd = asCommand(c);
          return (
            cmd !== null &&
            cliTexts(blobOf(cmd)).some((t) => SECRET_CLI.test(t) || loadsSecretModule(t))
          );
        },
      },
      {
        id: 'deny-hidden-cli',
        verdict: 'deny',
        reason:
          'orden escondida (codificada, construida o con la orden en una variable): no se puede saber si saca secretos del vault; si hace falta, que la escriba Nico en su terminal',
        match: (c) => {
          const cmd = asCommand(c);
          return cmd !== null && hidesSecretCli(cmd);
        },
      },
      {
        id: 'allow-tools',
        verdict: 'allow',
        reason: 'tool is on the allow list',
        // `varias` (src/tools/multi.ts) no hace nada por sí sola: cada paso vuelve a esta
        // misma puerta con su herramienta y sus argumentos. Preguntar por el envoltorio
        // sería preguntar dos veces; los deny de arriba (incluido uno puesto a `varias`)
        // siguen ganando.
        match: (c) => c.tool === 'varias' || (options.allow ?? []).includes(c.tool),
      },
      {
        id: 'allow-actions',
        verdict: 'allow',
        reason: 'tool:action is on the allow list',
        match: (c) =>
          (options.allowActions ?? []).includes(`${c.tool}:${argString(c.args, 'action')}`) &&
          // «media:play» libre es para los altavoces del PC. En la tele abre un servidor en
          // la red de casa y actúa sobre otro aparato: eso pregunta siempre.
          !isMediaPlayOnTv(c),
      },
      {
        id: 'deny-write-protected',
        verdict: 'deny',
        reason: 'write target is a protected path',
        match: (c) => {
          if (c.tool !== 'write' && c.tool !== 'edit') return false;
          return this.#isProtected(argString(c.args, 'path'));
        },
      },
      {
        id: 'ask-payment',
        verdict: 'ask',
        reason: 'touches money or credentials',
        match: (c) => this.#isPaymentish(c),
      },
      {
        id: 'ask-factory-install',
        verdict: 'ask',
        reason: 'installs a tool the agent built itself',
        match: (c) => c.tool === 'fabrica' && argString(c.args, 'action') === 'install',
      },
      {
        id: 'ask-goal-activate',
        verdict: 'ask',
        reason: 'activates days of autonomous work on a goal',
        match: (c) => c.tool === 'objetivo' && argString(c.args, 'action') === 'activar',
      },
      {
        id: 'ask-gestion-ejecutar',
        verdict: 'ask',
        reason: 'starts an approved errand with real-world effects',
        match: (c) => c.tool === 'gestion' && argString(c.args, 'action') === 'ejecutar',
      },
      {
        id: 'ask-cuentas-registro',
        verdict: 'ask',
        reason: "creates an account on a website in the owner's name",
        match: (c) => c.tool === 'cuentas' && argString(c.args, 'action') === 'confirmar_registro',
      },
      {
        id: 'ask-cuentas-descartar',
        verdict: 'ask',
        reason: "deletes a half-done sign-up and its saved password from the owner's vault",
        match: (c) => c.tool === 'cuentas' && argString(c.args, 'action') === 'descartar',
      },
      {
        id: 'ask-cuentas-codigo',
        verdict: 'ask',
        reason: "reads a sign-up verification code from the owner's mail",
        match: (c) => c.tool === 'cuentas' && argString(c.args, 'action') === 'codigo_registro',
      },
      {
        // Confirmar si un paso no idempotente en vuelo (enviar/pagar) se ejecutó
        // decide si se repite: un sí fresco del dueño cada vez, nunca guardado.
        id: 'ask-tarea-navegador-confirmar',
        verdict: 'ask',
        reason: 'confirma si un paso de navegador no idempotente se ejecutó',
        match: (c) =>
          c.tool === 'tarea_navegador' && argString(c.args, 'action') === 'confirmar_en_vuelo',
      },
      {
        // Home Assistant (src/tools/casa.ts): encender, apagar o alternar un aparato de
        // casa pregunta cada vez: un sí fresco, nunca de una aprobación anterior.
        id: 'ask-casa-accion',
        verdict: 'ask',
        reason: 'enciende, apaga o cambia un aparato de casa',
        match: (c) => c.tool === 'casa' && argString(c.args, 'action') !== 'estado',
      },
      {
        // Google Calendar (src/tools/google.ts): apuntar, mover o borrar un evento cambia
        // el calendario que ve en el móvil: pregunta enseñando el evento.
        id: 'ask-google-calendario',
        verdict: 'ask',
        reason: 'cambia tu Google Calendar',
        match: (c) => c.tool === 'google' && argString(c.args, 'action').startsWith('evento_'),
      },
      {
        id: 'ask-servicio-instalar',
        verdict: 'ask',
        reason: 'installs an adopted third-party service on this machine',
        match: (c) => c.tool === 'servicio' && argString(c.args, 'action') === 'instalar',
      },
      {
        // Documented here so the effective policy reads top to bottom, but decided in
        // `check()`: the list is ordered deny-ask-allow, and an allow entry in it can
        // never outrank an ask. A purchase flow is nothing but clicks and typing, so
        // the generic "drives the desktop" and "not on the allow list" prompts would
        // stop it on step one. See `#isPreflight` and the `allowUntilPayment` docs.
        id: 'allow-preflight-stage',
        verdict: 'allow',
        reason: 'pre-payment stage of a purchase flow',
        match: (c) => this.#isPreflight(c),
      },
      {
        id: 'ask-credential-file',
        verdict: 'ask',
        reason: 'reads a credential store',
        match: (c) => CREDENTIAL_PATH.test(blobOf(c)) || this.#namesSecretFile(blobOf(c)),
      },
      {
        id: 'ask-credential-field',
        verdict: 'ask',
        reason: 'touches a password, code or card field',
        match: (c) =>
          isSecretFill(c) || (c.tool === 'browser' && BROWSER_CREDENTIAL.test(fold(blobOf(c)))),
      },
      {
        id: 'ask-browser-file',
        verdict: 'ask',
        reason: 'downloads a file from the page or uploads a file from this PC',
        match: (c) =>
          c.tool === 'browser' && ['download', 'upload'].includes(argString(c.args, 'action')),
      },
      {
        id: 'ask-browser-effect',
        verdict: 'ask',
        reason: 'the page element sends, publishes, deletes or books something',
        match: (c) => this.#isBrowserEffect(c),
      },
      {
        id: 'ask-computer',
        verdict: 'ask',
        reason: 'drives the desktop',
        match: (c) =>
          c.tool === 'computer' &&
          ['click', 'type', 'key', 'drag', 'scroll'].includes(argString(c.args, 'action')),
      },
      {
        id: 'ask-shell-destructive',
        verdict: 'ask',
        reason: 'destructive or privilege-raising shell command',
        match: (c) => c.tool === 'shell' && DESTRUCTIVE.test(argString(c.args, 'command')),
      },
      {
        id: 'ask-shell',
        verdict: 'ask',
        reason: 'runs a shell command',
        match: (c) => c.tool === 'shell',
      },
    ];
  }

  /**
   * The ask-browser-effect rule's match, as a method so the gestor's
   * classifyEffect reuses exactly the same evidence the rule fires on: a
   * click or Enter on an element that sends, publishes, deletes or books.
   * drag acts on the page exactly like a click (it can drop a card on
   * «confirm»), and a hover can be the trigger a site arms actions with:
   * both get the same look before anyone calls them ordinary browsing.
   */
  #isBrowserEffect(c: ToolCall): boolean {
    if (c.tool !== 'browser') return false;
    const action = argString(c.args, 'action');
    if (!['click', 'press', 'drag', 'hover'].includes(action)) return false;
    const target = argString(c.args, '_target');
    const { element, places } = splitTarget(target);
    // On a page that talks about money, any button or Enter asks.
    const type = element.split(' | ')[1] ?? '';
    const isButton =
      action === 'press' ||
      element.startsWith('button |') ||
      (element.startsWith('input |') && ['submit', 'button', 'image'].includes(type));
    if (isButton && pageSaysMoney(places)) return true;
    // Additive: a control that can act (button, role=button, link) whose own form or dialog
    // shows an amount (see describeTarget, which only adds the marker for such controls).
    if (places.includes('[importe en el formulario]')) return true;
    return target.includes('[destino ilegible]') || isEffectText(element);
  }

  #isProtected(path: string): boolean {
    if (!path) return false;
    // Resolve before comparing, with the same semantics the fs tools apply
    // (src/tools/fs.ts guardPath): `~` is the home directory and a relative
    // path resolves against the process cwd. Without this, an absolute
    // protected list is bypassed by spelling the same file relatively
    // (`write path='src/permissions.ts'`). Windows drive/UNC spellings count
    // as absolute on any host, since the daemon runs on Windows.
    return spellingsOf(path).some(
      (lower) =>
        isDotEnvFile(lower) ||
        this.#protected.some((p) => lower === p || lower.startsWith(`${p}\\`)),
    );
  }

  #namesSecretFile(blob: string): boolean {
    if (this.#secretFileNames.length === 0) return false;
    const b = blob.toLowerCase().replace(/\//g, '\\');
    return this.#secretFileNames.some((s) => b.includes(s));
  }

  #isSecret(path: string): boolean {
    if (!path) return false;
    return spellingsOf(path).some(
      (lower) =>
        isDotEnvFile(lower) || this.#secrets.some((p) => lower === p || lower.startsWith(`${p}\\`)),
    );
  }

  #isPaymentish(c: ToolCall, direct = false): boolean {
    if (c.tool === 'purchase') return true;
    // Leer una página o buscar en la web no mueve dinero. Antes, el id de 19 cifras
    // de un post de X (`/status/1985…`) pasaba por número de tarjeta y un `fetch` de
    // xcancel.com preguntaba «afecta a dinero o credenciales» aunque ya hubiera un
    // «Siempre». Para estas lecturas solo cuenta una tarjeta de verdad (Luhn) en la
    // consulta o en lo buscado; la ruta de una URL y las palabras de pago, no.
    if (isReadLookup(c)) return lookupCarriesCard(c);
    // «send» es también el nombre de la acción de enviar un mensaje.
    const blob = direct ? blobOf(c).replace(/\bsend\b/gi, '') : blobOf(c);
    // Card-shaped numbers, with spaces and dashes removed from *inside* a digit run
    // first, so `4111 1111 1111 1111` is the same number as `4111111111111111`.
    //
    // Only between digits, never everywhere. Stripping every space also deletes the
    // word boundaries the pattern needs, so the digits ended up glued to whatever
    // argument preceded them (`select#x4111111111111111`) and `\b\d{13,19}\b` could
    // only ever fire for an argument that was nothing but a card number on its own. The
    // money rule was quietly inert on every multi-argument call.
    const digits = blob.replace(/(?<=\d)[ -]+(?=\d)/g, '');
    // El techo solo puede ENDURECER: un importe declarado por encima de
    // `maxAmountCents` obliga a preguntar aunque no haya palabras de dinero.
    // Un importe dentro del techo no autoaprueba nada: las compras siguen
    // pasando por sus reglas normales.
    const amount = explicitAmountCents(c.args);
    if (amount !== null && !amountWithinCap(amount, this.#maxAmountCents)) return true;
    return (
      /\b\d{13,19}\b/.test(digits) ||
      PAYMENT_WORD.test(blob) ||
      // Spanish payment wording, on the tools that can actually spend money. Folded so
      // "PAGAR" and "pagar" are the same match.
      (WEB_TOOLS.has(c.tool) && PAYMENT_WORD_ES.test(fold(blob)))
    );
  }

  #isCredentialish(c: ToolCall): boolean {
    if (isSecretFill(c)) return true;
    // checkout's `selectors` are CSS ids of the buyer's own form (#dni, #email): the
    // field names are not a credential, and filling them is free by the owner's decision.
    const blob = blobOf(
      c.tool === 'checkout' ? { ...c, args: { ...c.args, selectors: undefined } } : c,
    );
    return (
      CREDENTIAL_PATH.test(blob) ||
      this.#namesSecretFile(blob) ||
      (WEB_TOOLS.has(c.tool) && BROWSER_CREDENTIAL.test(fold(blob)))
    );
  }

  /** Un lote de `computer` hereda la prohibición de sus pasos peligrosos. */
  #batchTouchesBlockedAction(args: Record<string, unknown>): boolean {
    const steps = args.actions;
    if (!Array.isArray(steps)) return false;
    return steps.some(
      (step) =>
        typeof step === 'object' &&
        step !== null &&
        COMPUTER_NEVER_SCOPED.has(argString(step as Record<string, unknown>, 'action')),
    );
  }

  /**
   * Una llamada que NUNCA puede cubrirse con `always` ni `session`: shell
   * arbitrario, código en la página, ratón/teclado del escritorio, cámara o
   * micrófono, y escritura en rutas protegidas. Se comprueba ANTES de mirar
   * `#hasAlways`, porque un permiso viejo en disco no puede resucitar sobre
   * estas acciones.
   */
  #isScopeBlockedForCall(c: ToolCall): boolean {
    const action = argString(c.args, 'action');
    if (c.tool === 'shell') return true;
    if (this.#isMailSend(c)) return true;
    // Un WhatsApp/iMessage/llamada desde el iPhone llega a otra persona y no
    // se deshace: como el correo saliente, pregunta cada vez aunque el humano
    // pulse «Siempre» (ese «Siempre» solo cubre órdenes exactas inocuas).
    if (c.tool === 'iphone_orden' && IPHONE_ORDEN_NUNCA_REUTILIZABLE.has(action)) return true;
    if (this.#isMovilMutante(c)) return true;
    if (c.tool === 'browser' && (action === 'exec_js' || isBrowserPerAction(c))) return true;
    if (
      c.tool === 'computer' &&
      (COMPUTER_NEVER_SCOPED.has(action) ||
        (action === 'batch' && this.#batchTouchesBlockedAction(c.args)))
    ) {
      return true;
    }
    if (isMediaPlayOnTv(c)) return true;
    if (
      c.tool === 'media' &&
      (MEDIA_PRIVATE_ACTIONS.has(action) ||
        (action === 'live_view' && argString(c.args, 'source') === 'camera'))
    ) {
      return true;
    }
    if ((c.tool === 'write' || c.tool === 'edit') && this.#isProtected(argString(c.args, 'path'))) {
      return true;
    }
    return false;
  }

  /**
   * La misma prohibición juzgada solo por la clave, sin argumentos. Se usa al
   * declarar un scope: una clave de acción peligrosa no se guarda jamás, y una
   * clave por herramienta sigue permitida (sus llamadas peligrosas se filtran
   * una a una en `#isScopeBlockedForCall`).
   */
  #isBlockedScopeTarget(tool: string, action: string | null): boolean {
    if (tool === 'shell') return true;
    if (action === null) return false;
    if (tool === 'correo' && MAIL_SEND_ACTIONS.has(action)) return true;
    if (tool === 'iphone_orden' && IPHONE_ORDEN_NUNCA_REUTILIZABLE.has(action)) return true;
    if (tool === 'movil_control' && MOVIL_CONTROL_NUNCA_REUTILIZABLE.has(action)) return true;
    if (tool === 'browser' && ['exec_js', 'download', 'upload'].includes(action)) return true;
    // Un lote no se puede inspeccionar desde la clave: se trata como peligroso.
    if (tool === 'computer' && (COMPUTER_NEVER_SCOPED.has(action) || action === 'batch')) {
      return true;
    }
    // `live_view` puede ser cámara o pantalla; sin argumentos, se cierra.
    return tool === 'media' && (MEDIA_PRIVATE_ACTIONS.has(action) || action === 'live_view');
  }

  /**
   * El scope efectivo de una llamada: primero la clave de ACCIÓN exacta
   * (`tool:action:hash`), luego el scope por herramienta. Si la acción está
   * prohibida, el resultado es `unset` aunque exista un `always` antiguo.
   */
  #scopeLevelForCall(sessionId: string, c: ToolCall): ApprovalScope | 'unset' {
    // Un shell solo puede caer en la clase «shell-seguro», y únicamente si la orden
    // no es arriesgada; un `always` sobre `shell` entero nunca vale.
    if (c.tool === 'shell') {
      if (isRiskyShell(argString(c.args, 'command'))) return 'unset';
      return this.scopeFor(sessionId, SHELL_SAFE_SCOPE);
    }
    if (this.#isScopeBlockedForCall(c)) return 'unset';
    const action = argString(c.args, 'action');
    const actionScope = this.scopeFor(sessionId, scopeKey(c.tool, action, c.args));
    if (actionScope !== 'unset') return actionScope;
    return this.scopeFor(sessionId, c.tool);
  }

  /**
   * The stage of a call: what the caller labelled it, or what the resolver made of it.
   *
   * An explicit `call.stage` wins over the resolver so a caller can override a tool's
   * default mapping for one call (the computer batch gate, for one, hands sub-actions
   * down as their own calls).
   */
  #stageOf(c: ToolCall): PurchaseStage | undefined {
    return c.stage ?? this.#stageResolver?.(c);
  }

  /**
   * A step that can run unattended on the way to a purchase: `browse` or `fill`.
   *
   * The exclusions are enumerated rather than assumed, because everything this returns
   * true for skips the ask rules that used to catch it, and the only two things that
   * may never be skipped are money and credentials:
   *
   * - `confirm` is never preflight. There is no third kind of step.
   * - Money-shaped or credential-shaped arguments re-arm the ordinary rules. A stage
   *   label is a claim; a card number is evidence.
   * - A destructive shell command re-arms its own rule. Nothing about a purchase gives
   *   `Remove-Item -Recurse` a pass.
   */
  #isPreflight(c: ToolCall): boolean {
    if (!this.#allowUntilPayment) return false;
    // A goal activation is NEVER preflight: the hard ask on `objetivo:activar`
    // collects a fresh human yes for days of autonomous work, and a `browse` or
    // `fill` stage - resolved or labelled by the caller - must not wave it
    // through. `gestion:ejecutar` gets the same treatment for the same reason:
    // starting an approved errand starts real-world effects in Nico's name.
    if (this.#isGoalActivate(c) || this.#isGestionEjecutar(c)) return false;
    const stage = this.#stageOf(c);
    if (stage !== 'browse' && stage !== 'fill') return false;
    if (this.#isPaymentish(c) || this.#isCredentialish(c)) return false;
    if (c.tool === 'shell' && DESTRUCTIVE.test(argString(c.args, 'command'))) return false;
    return true;
  }

  /**
   * The charge itself, as declared by the caller: a `confirm` stage.
   *
   * Every automatic allowance in `check()` refuses this. Not the fingerprint memo (so a
   * second identical purchase asks again rather than riding the first approval), not
   * `always`/`session` scopes, not `fullControl` with `allowPayments`, not the grant
   * window. Paying is the one action where a reusable grant is a standing grant on the
   * user's money.
   *
   * The money-shape of the arguments is deliberately *not* part of the test, even though
   * `ask-payment` catches most of them. A purchase confirm whose arguments happen to say
   * "tren Madrid-Barcelona 45,20" contains neither a card-shaped number nor any of the
   * payment words, so requiring that shape would leave the exact call this feature exists
   * for to be waved through by the memo. `confirm` means the charge; that is the whole
   * meaning of the word in this table.
   */
  #isPaymentConfirmation(c: ToolCall): boolean {
    if (!this.#allowUntilPayment) return false;
    return this.#stageOf(c) === 'confirm';
  }

  /**
   * Installing a factory-built tool: tool `fabrica`, action `install`. Same
   * treatment as the charge in a purchase - every automatic allowance in
   * `check()` refuses it: not the fingerprint memo (a second install of the
   * same code asks again), not `always`/`session` scopes, not `fullControl`,
   * not the grant window. Installing code the agent wrote itself is the one
   * action where a reusable grant would be a standing grant on every tool
   * the agent might invent later. Nico's rule: installs need approval.
   */
  #isFactoryInstall(c: ToolCall): boolean {
    return c.tool === 'fabrica' && argString(c.args, 'action') === 'install';
  }

  /**
   * Activating a long-haul goal: tool `objetivo`, action `activar`. Same
   * treatment as a factory install, and for the same shape of reason: one
   * click here starts DAYS of autonomous ticks that spend model quota and act
   * on Nico's behalf, so the human yes is collected fresh every time - never
   * from a memo, a scope grant, the grant window or fullControl. Nico's rule:
   * the plan gets an explicit "sí" in the thread, and this ask is what keeps
   * the model from upgrading a conversation about a goal into an active one.
   */
  /**
   * Enviar un correo (tool `correo`: responder, reenviar, nuevo). Nico's rule: every
   * outgoing mail is shown as the exact draft and sent only after his yes to THAT draft -
   * never from the memo, a scope, an allow list, fullControl or the grant window.
   */
  #isMailSend(c: ToolCall): boolean {
    return c.tool === 'correo' && MAIL_SEND_ACTIONS.has(argString(c.args, 'action'));
  }

  /**
   * Tocar/escribir/deslizar en el teléfono por el puente Stardive-Windows
   * (movil_control): un sí fresco cada vez, como enviar correo. Ni memo, ni
   * «Siempre», ni sesión, ni fullControl, ni ventana de gracia: la pantalla
   * cambia entre toque y toque y un permiso reutilizable sería un permiso
   * permanente sobre sus cuentas. Abrir una app concreta sí admite un
   * «Siempre» exacto (ACTION_SCOPED_TOOLS) y mirar es lectura.
   */
  #isMovilMutante(c: ToolCall): boolean {
    return (
      c.tool === 'movil_control' &&
      MOVIL_CONTROL_NUNCA_REUTILIZABLE.has(argString(c.args, 'action'))
    );
  }

  #navegacionIphone(c: ToolCall): boolean {
    if (!this.#turboIphone || c.tool !== 'movil_control' || c.args.plataforma !== 'iphone')
      return false;
    const { action, finalidad, campo, texto } = c.args;
    if ((finalidad !== undefined && finalidad !== 'otra') || campo !== undefined || texto !== undefined)
      return false;
    const etiqueta = argString(c.args, 'etiqueta').trim();
    if (RIESGO_FINAL_MOVIL.test(etiqueta + ' ' + argString(c.args, 'objetivo'))) return false;
    if (action === 'deslizar' || action === 'inicio') return true;
    return action === 'tocar' && /^(?:inicio|atrás|volver|buscar|explorar|para ti|siguiendo|home|back|search|for you|following)$/iu.test(etiqueta);
  }

  #isGoalActivate(c: ToolCall): boolean {
    return c.tool === 'objetivo' && argString(c.args, 'action') === 'activar';
  }

  /**
   * Starting an approved universal errand: tool `gestion`, action `ejecutar`.
   * Same treatment as a goal activation, and for the same shape of reason: one
   * click here starts work that acts on third-party sites in Nico's name under
   * the plan he just approved, so the human yes is collected fresh every time -
   * never from a memo, a scope grant, the grant window or fullControl.
   */
  #isGestionEjecutar(c: ToolCall): boolean {
    // Crear una cuenta en nombre de Nico (cuentas confirmar_registro) va igual: un sí fresco cada vez.
    // Descartar un alta también: si la web ya la creó, su única contraseña se perdería.
    if (
      c.tool === 'cuentas' &&
      ['confirmar_registro', 'codigo_registro', 'descartar'].includes(argString(c.args, 'action'))
    )
      return true;
    // Encender o apagar algo de casa (Home Assistant), igual: un sí cada vez.
    if (c.tool === 'casa' && argString(c.args, 'action') !== 'estado') return true;
    // Confirmar un paso de navegador en vuelo: igual, un sí fresco cada vez.
    if (c.tool === 'tarea_navegador' && argString(c.args, 'action') === 'confirmar_en_vuelo')
      return true;
    // Limpiar correo o darse de baja (el lote exacto de la vista previa): un sí fresco cada vez.
    if (c.tool === 'correo_reglas' && ['limpiar', 'baja'].includes(argString(c.args, 'action')))
      return true;
    return c.tool === 'gestion' && argString(c.args, 'action') === 'ejecutar';
  }

  /**
   * Taint gate: the outside source this session read last, while still live
   * (null when clean, expired or the gate is off).
   */
  taintOf(sessionId: string, now: number = Date.now()): string | null {
    if (!this.#taintGate) return null;
    const t = this.#taint.get(sessionId);
    if (!t) return null;
    if (now - t.at > this.#taintTtlMs) {
      this.#taint.delete(sessionId);
      return null;
    }
    return t.source;
  }

  /** Marks the session as having read outside content (also used by subagents' parents). */
  markTainted(sessionId: string, source: string, now: number = Date.now()): void {
    if (!this.#taintGate) return;
    this.#taint.set(sessionId, { source: source || 'contenido externo', at: now });
  }

  /**
   * Texto de fuera que entra en el turno sin pasar por una herramienta (el cuerpo del
   * correo que inicia un turno del canal de correo): se apunta igual que lo leído con
   * una herramienta, para que un recuerdo o recordatorio que lo copie pregunte
   * (ver #memoryEchoAsk). Solo endurece.
   */
  recordExternalText(sessionId: string, text: string): void {
    if (!this.#taintGate || !text) return;
    addEchoGrams(this.#externalGrams, sessionId, text, EXTERNAL_MAX_GRAMS);
  }

  /** A new message from the owner starts clean: the taint ends with the turn that read it. */
  clearTaint(sessionId: string): void {
    this.#taint.delete(sessionId);
    this.#externalGrams.delete(sessionId);
  }

  /**
   * Reason to drop every standing allowance for this call because the session
   * read outside content: any call that is not provably a read, and is not
   * itself another outside read, must be approved now, naming the source.
   */
  #taintReason(sessionId: string, call: ToolCall): string | null {
    const source = this.taintOf(sessionId);
    if (!source) return null;
    if (externalReadSource(call) !== null) return null;
    if (this.classifyEffect(call) === 'lee') return null;
    // Regla de Nico (2-nov-2026): «si yo le he pedido una cosa, que la haga».
    // La marca NO reapregunta los pasos normales de una tarea suya (teclas,
    // teclear, navegar, la tele, un shell de diagnóstico): eso le pedía letra
    // a letra si podía pulsar ENTER en la tele. Solo las clases sensibles
    // vuelven a preguntar nombrando el origen: son las que un contenido
    // manipulado no puede abaratar porque él ya fijó esos topes.
    if (!this.#isSensitiveWhileTainted(call)) return null;
    return `Tras leer contenido externo (${source}), esta acción necesita tu aprobación expresa`;
  }

  /**
   * Las clases que preguntan SIEMPRE tras leer contenido externo, aunque haya
   * un «Siempre» o una ventana abierta: dinero o pinta de dinero, credenciales
   * o campos de credenciales, el cargo de una compra, un correo a terceros (lo
   * que Nico no dictó se le enseña antes), un shell destructivo, instalar una
   * herramienta fabricada, activar un objetivo o lanzar una gestión aprobada.
   * Todo lo demás sigue las reglas normales, con o sin marca.
   */
  #isSensitiveWhileTainted(call: ToolCall): boolean {
    return (
      this.#isPaymentish(call) ||
      this.#isCredentialish(call) ||
      this.#isPaymentConfirmation(call) ||
      this.#isMailSend(call) ||
      this.#isMovilMutante(call) ||
      this.#isFactoryInstall(call) ||
      this.#isGoalActivate(call) ||
      this.#isGestionEjecutar(call) ||
      (call.tool === 'shell' && isRiskyShell(argString(call.args, 'command'))) ||
      // Guardar o reescribir una habilidad es una instrucción PERSISTENTE del
      // agente: justo lo que una página o un resumen inyectado querrían cambiar.
      (call.tool === 'skills' && ['save', 'improve'].includes(argString(call.args, 'action')))
    );
  }

  /**
   * The per-session forced-ask predicate (today: the gestor's effect guard).
   * While set, every check consults it, and a non-null answer forces the ask
   * path with that reason, past the memo, scopes, fullControl and the grant
   * window. The deny list still wins: a forced ask cannot talk past a deny.
   */
  setForcedAsk(sessionId: string, predicate: ((call: ToolCall) => string | null) | null): void {
    if (predicate) this.#forcedAsk.set(sessionId, predicate);
    else this.#forcedAsk.delete(sessionId);
  }

  /**
   * The effect class of a call in the world - or null when the class cannot be
   * PROVEN. The gestor compares this against the class Nico approved for the
   * current step, and null forces an ask: opaque actions (arbitrary code in a
   * page, any shell command, a desktop click whose target is unknown, typing
   * into a third-party form, acting on a page element, booking tools,
   * factory-built tools) get positive proof or a question, never a default.
   * Only PROOF of the complete effect assigns a class: the absence of effect
   * words in a target proves nothing about what a click sends, one matched
   * regex proves nothing about the rest of a compound command, and a money
   * signal - a card-shaped number, a billing URL, payment words, a `confirm`
   * stage - on an opaque call proves presence, never completeness. The `paga`
   * class has exactly one source: `checkout`'s `confirm` action, the charge by
   * the tool's own bounded design. Note `destructivo` and `envia-terceros`
   * never come out of this function: both are provable as present, never as
   * the WHOLE effect of a call.
   */
  classifyEffect(c: ToolCall): EffectClass | null {
    // OPACITY FIRST, before any money or stage signal: payment-shaped arguments
    // or a stage label on an opaque call prove the shape is present, never
    // that the call's whole effect is paying - 'echo payment; Remove-Item x;
    // curl -X POST ...' also destroys and sends.
    switch (c.tool) {
      case 'shell':
      case 'book':
      case 'opengym':
        return null;
      case 'computer': {
        const action = argString(c.args, 'action');
        return action === 'screenshot' || action === 'move' ? 'lee' : null;
      }
      // Importar una carpeta del PC a «mis documentos» lee ficheros FUERA de la carpeta de
      // trabajo (lo que `read` no puede): la Gate pregunta cada vez con la ruta. Las demás
      // acciones de `documents` siguen como lectura (más abajo).
      case 'documents':
        if (argString(c.args, 'action') === 'import_folder') return null;
        break;
      case 'tv': {
        const action = argString(c.args, 'action');
        return ['screenshot', 'state', 'apps'].includes(action) ? 'lee' : null;
      }
      case 'movil_control': {
        // Puente Stardive-Windows (iCTRL/ADB): mirar es lectura; el resto
        // mueve el teléfono y pregunta (tocar/escribir, cada vez).
        const action = argString(c.args, 'action');
        return ['estado', 'pantalla', 'leer'].includes(action) ? 'lee' : null;
      }
      case 'iphone_pantalla': {
        // WebDriverAgent: mirar es lectura; tocar, escribir, abrir e inicio mueven un
        // teléfono real con cuentas reales: opacos, siempre preguntan.
        const action = argString(c.args, 'action');
        return ['estado', 'pantalla', 'leer'].includes(action) ? 'lee' : null;
      }
      case 'iphone_orden': {
        // Mandar una orden al iPhone (abrir una app, un WhatsApp a alguien…) sale del PC
        // y no se deshace: opaca, pregunta. Solo estado/configurar leen, y ping
        // no hace nada en el teléfono salvo confirmar que el atajo contesta.
        const action = argString(c.args, 'action');
        return action === 'estado' || action === 'configurar' || action === 'ping' ? 'lee' : null;
      }
      case 'iphone': {
        // run/home/stop mueven un telefono real: opacos, siempre preguntan.
        // texto es la misma captura pasada por el OCR local: lectura.
        const action = argString(c.args, 'action');
        return ['status', 'setup', 'screenshot', 'texto'].includes(action) ? 'lee' : null;
      }
      case 'browser': {
        const action = argString(c.args, 'action');
        if (
          [
            'open',
            'snapshot',
            'screenshot',
            'back',
            'close',
            'wait',
            'wait_for',
            'media',
            'pick',
          ].includes(action)
        ) {
          return 'lee';
        }
        // click/press/fill/choose/exec_js or anything unlisted: the COMPLETE
        // effect of acting on a third-party page is unprovable, and money
        // words in the page, the target or the stage never change that - a
        // 'button | submit | Delete account' on a billing URL can destroy
        // under money cover, and typing into a money page can transmit on
        // every keystroke. The Gate's effect-text predicate is an ask
        // heuristic, not a classifier. No money signal classifies opacity.
        return null;
      }
      case 'checkout': {
        // The designed purchase flow: search/select/status read and choose,
        // with select refusing charge-shaped buttons by tool design, and
        // confirm IS the charge by the tool's own bounded vocabulary -
        // positive proof from the design, not a money signal. fill_passenger
        // types into a third-party page: same unprovability as browser fill.
        const action = argString(c.args, 'action');
        if (['search', 'select', 'status'].includes(action)) return 'lee';
        return action === 'confirm' ? 'paga' : null;
      }
      default:
        break;
    }
    // Factory-built and otherwise unknown tools are opaque too.
    if (!BOUNDED_EFFECT_TOOLS.has(c.tool)) return null;
    switch (c.tool) {
      // Provably without world effect: reads and the daemon's own bookkeeping
      // (the gestion/objetivo flows, memory, skills, documents, inspection).
      case 'read':
      case 'list':
      case 'done':
      case 'memory':
      case 'documents':
      case 'objetivo':
      case 'gestion':
      case 'windows':
      case 'ocr':
      case 'cargar_herramienta':
      // «¿El lunes es festivo?»: solo el servicio fijo de festivos; sin URL del modelo.
      case 'festivos':
      // Cuentas conectadas (/conexiones): solo lectura con el token de una ficha local; el modelo
      // no da URL ni token. Lo leído cuenta como privado del turno (egress-taint, por defecto).
      // «proponer» solo registra una propuesta local con aprobación única (sin ejecutor):
      // escribe-local, nunca un envío a terceros.
      case 'conexiones_leer':
        return argString(c.args, 'accion') === 'proponer' ? 'escribe-local' : 'lee';
      // «¿Cómo está el aire?»: sin URL ni lugar del modelo; solo la API fija de calidad del aire.
      case 'aire':
      // «¿Qué tiempo hace?»: sin URL ni lugar del modelo; solo el servicio fijo del tiempo.
      case 'tiempo':
      // «¿Cuánto son 120 dólares en euros?»: sin URL del modelo; solo el servicio fijo del BCE.
      case 'divisas':
      // «Hazme una gráfica / pásamelo en Excel o PDF»: genera el archivo en memoria con los
      // datos del turno y lo manda a esta misma conversación; sin red y sin tocar el disco.
      case 'entregable':
      // «¿Qué suscripciones tengo?»: listar y ver reembolsos leen la base local del
      // escaneo de ahorro; sin red, sin correo. Descartar, marcar en uso, leer un
      // extracto CSV o escanear escriben solo en la base local. Nunca cancela nada.
      case 'ahorro': {
        const a = argString(c.args, 'accion');
        return a === '' || a === 'listar' ? 'lee' : 'escribe-local';
      }
      // «¿Cuánto he gastado este mes?»: lee la tabla local de cobros del Ojo; sin red. Con
      // pagina=true guarda la página «Mis gastos» en la base local del panel.
      case 'gastos':
        return c.args.pagina === true ? 'escribe-local' : 'lee';
      // Apuntes por tema: buscar o listar es lectura; crear, guardar una nota, fijar
      // instrucciones o quitar un archivo escribe solo en su carpeta local de apuntes.
      case 'expertos': {
        const a = argString(c.args, 'action');
        return a === 'buscar' || a === 'temas' ? 'lee' : 'escribe-local';
      }
      // «¿A qué hora pongo la lavadora?»: precio de la luz del servicio fijo de Red Eléctrica.
      // El aviso de cada noche guarda (o quita) una rutina local del dueño.
      // Datos públicos de España: GET a un host fijo con catálogo cerrado, solo lectura.
      case 'datos_es':
        return 'lee';
      case 'renfe_cli': {
        const a = argString(c.args, 'accion');
        return a === 'aviso_activar' || a === 'aviso_quitar' ? 'escribe-local' : 'lee';
      }
      case 'luz':
        return argString(c.args, 'aviso') ? 'escribe-local' : 'lee';
      // «¿Ha salido algo en el BOE sobre X?»: solo la API fija del BOE. Encender o quitar
      // el aviso guarda (o borra) una rutina local del dueño; verlos es lectura.
      case 'boe': {
        const aviso = argString(c.args, 'aviso');
        return aviso && aviso !== 'ver' ? 'escribe-local' : 'lee';
      }
      // Gestor de contraseñas: listar/buscar leen el vault sin devolver la contraseña.
      case 'cuentas': {
        const a = argString(c.args, 'action');
        // codigo_registro lee el correo del dueño (privado): lee, y la regla ask-cuentas-codigo pregunta siempre.
        if (a === 'listar' || a === 'buscar' || a === 'codigo_registro') return 'lee';
        // preparar/guardar/descartar escriben solo en el vault local; confirmar_registro
        // crea una cuenta en nombre de Nico: opaco aquí, y la regla ask-cuentas-registro pregunta siempre.
        return a === 'preparar_registro' || a === 'guardar' || a === 'descartar'
          ? 'escribe-local'
          : null;
      }
      // Reglas y limpieza de correo: mirar el buzón o las reglas es lectura; guardar o borrar
      // una regla escribe un JSON local. limpiar/baja (mover correo, darse de baja) quedan
      // opacos: actúan fuera y piden un sí nuevo cada vez.
      case 'correo_reglas': {
        const a = argString(c.args, 'action');
        if (['resumen', 'reglas', 'bajas', 'limpiar_vista', 'baja_vista'].includes(a)) return 'lee';
        return a === 'crear' || a === 'borrar' ? 'escribe-local' : null;
      }
      // Casa (Home Assistant): mirar el estado es lectura; lo demás es opaco y pregunta.
      case 'casa':
        return argString(c.args, 'action') === 'estado' ? 'lee' : null;
      // Spotify (src/spotify.ts): qué suena y los dispositivos son lectura; poner música es
      // remoto en la cuenta del dueño, sin dinero ni ficheros: opaco para el gestor.
      case 'spotify':
        return ['estado', 'dispositivos'].includes(argString(c.args, 'action')) ? 'lee' : null;
      // Google (src/tools/google.ts): buscar eventos, contactos y Drive es lectura de su
      // cuenta; crear, mover o borrar eventos es opaco y la regla ask-google-calendario pregunta.
      case 'google':
        return argString(c.args, 'action').startsWith('evento_') ? null : 'lee';
      // «¿Dónde está mi pedido?»: lee los correos de envío ya leídos; sin webs de transportistas.
      // «Ya lo he recogido» marca el envío como entregado en la base local.
      // «¿Cómo está el tráfico?»: solo el feed fijo de la DGT. Encender o quitar el aviso
      // guarda (o borra) una rutina local del dueño; verlos es lectura.
      case 'trafico': {
        const aviso = argString(c.args, 'aviso');
        return aviso && aviso !== 'ver' ? 'escribe-local' : 'lee';
      }
      case 'repartos':
        return argString(c.args, 'recogido') ? 'escribe-local' : 'lee';
      // «¿Dónde echo gasolina más barata?»: solo la API fija del Ministerio. El aviso
      // «si baja de X» guarda (o quita) una rutina local del dueño.
      case 'gasolineras':
        return argString(c.args, 'aviso') ? 'escribe-local' : 'lee';
      // Tablero de tareas: un JSON local del dueño; ver es lectura, lo demás escribe local.
      case 'tareas':
        return argString(c.args, 'action') === 'ver' ? 'lee' : 'escribe-local';
      // Páginas vivas del panel: base local del dueño, nada sale fuera.
      case 'pagina_viva': {
        const a = argString(c.args, 'accion');
        return a === 'ver' || a === 'lista' ? 'lee' : 'escribe-local';
      }
      // Avisos de GitHub: guarda qué repos vigilar en la base local; consultar GitHub es lectura.
      case 'github_avisos':
        return argString(c.args, 'accion') === 'lista' ? 'lee' : 'escribe-local';
      case 'fetch': {
        const method = argString(c.args, 'method').toUpperCase();
        // GET/HEAD are reads. Anything else transmits to a third party whose
        // server-side effect cannot be proven from the client side.
        return method === '' || method === 'GET' || method === 'HEAD' ? 'lee' : null;
      }
      case 'write':
      case 'edit':
      case 'media':
      case 'fabrica':
      case 'reminder':
        return 'escribe-local';
      // Rutinas de agente programadas («cada lunes a las 9 revisa el gasto»): el
      // registro local de rutinas; ver la lista es lectura.
      case 'rutina':
        return argString(c.args, 'action') === 'list' ? 'lee' : 'escribe-local';
      // «Vigila esto cada 10 min» (daemon/latido.ts): un aviso local que se repite en este chat.
      case 'latido':
        return argString(c.args, 'action') === 'list' ? 'lee' : 'escribe-local';
      // Vigilancias de precio: el registro local de /vigila. Crear una es además una
      // salida a la red, y la puerta de exfiltración la trata como un fetch (egressUrlOf).
      case 'vigilar_precio':
        return argString(c.args, 'action') === 'list' ? 'lee' : 'escribe-local';
      // «Tus temas»: la lista local de temas que sigue; «news» solo lee titulares.
      case 'temas':
        return ['list', 'news'].includes(argString(c.args, 'action')) ? 'lee' : 'escribe-local';
      // Diario de tareas de navegador: solo escribe el JSON local con recibos;
      // actuar en la web sigue siendo `browser` con sus aprobaciones. Confirmar
      // un paso en vuelo es opaco aquí y always-ask (ask-tarea-navegador-confirmar).
      case 'tarea_navegador': {
        const a = argString(c.args, 'action');
        if (a === 'listar' || a === 'ver') return 'lee';
        return a === 'confirmar_en_vuelo' ? null : 'escribe-local';
      }
      // Habilidades: leerlas es lectura; guardar o mejorar una deja instrucciones que se
      // seguirán en turnos futuros. Tras leer una página o un correo, eso es justo lo que
      // pediría un texto inyectado, así que no cuenta como lectura y se pregunta.
      case 'skills':
        return ['list', 'read', 'search', 'suggest'].includes(argString(c.args, 'action'))
          ? 'lee'
          : 'escribe-local';
      default:
        return null;
    }
  }

  #fingerprint(c: ToolCall): string {
    // Stable per (tool, args) so "approve once" means once for this exact action.
    return `${c.tool}:${stableStringify(c.args)}`;
  }

  /**
   * Whether a previous approval for this tool is still fresh. Scoped to
   * `GRANT_WINDOW_TOOLS` (`computer` y `tv`): a window on `shell` would turn one
   * approved command into a stretch of arbitrary commands, y navegador, correo
   * o compras tienen efectos sensibles que una ventana no debe heredar.
   * Payment-shaped and credential-shaped calls are exempt: those are asked
   * about every single time, so a trust window must never cover them.
   */
  #withinGrantWindow(sessionId: string, call: ToolCall): boolean {
    if (!GRANT_WINDOW_TOOLS.has(call.tool)) return false;
    // En la tele, la ventana cubre solo el mando y el teclado (navegar el
    // catálogo, teclear el título): abrir una URL o lanzar una app es otra
    // acción general y la ve Nico aparte.
    if (call.tool === 'tv' && !TV_WINDOW_ACTIONS.has(argString(call.args, 'action'))) return false;
    // En shell, la ventana cubre la tarea que él pidió pero NUNCA lo
    // destructivo ni instalar nada: eso pregunta comando a comando.
    if (call.tool === 'shell') {
      const command = argString(call.args, 'command');
      if (isRiskyShell(command)) return false;
    }
    if (this.#isPaymentConfirmation(call)) return false;
    // Un atajo del sistema (Win+R abre «Ejecutar», Win+X el menú de administración,
    // Ctrl+Alt+Supr, Alt+F4, Ctrl+Shift+Esc) es un salto de «clicar en una ventana»
    // a «lanzar o cerrar cualquier cosa»: la ventana de 90 s no lo cubre y pregunta
    // siempre, también dentro de un lote.
    if (argString(call.args, 'action') === 'key' && isSystemKeyChord(argString(call.args, 'key'))) {
      this.#afterSystemChord.add(sessionId);
      return false;
    }
    // Lo que se escribe justo después de un atajo del sistema (Win+R → «cmd⏎»)
    // es la orden que ese atajo abre: el primer `type` tras el atajo pregunta
    // también, aunque la ventana siga abierta. Luego la ventana vuelve a valer.
    // Lo mismo para la primera tecla, clic o arrastre: «key enter» tras Win+R
    // ejecuta lo que hubiera en «Ejecutar», y un clic tras Win+X elige una
    // entrada del menú de administración.
    if (
      COMPUTER_AFTER_CHORD.has(argString(call.args, 'action')) &&
      this.#afterSystemChord.has(sessionId)
    ) {
      this.#afterSystemChord.delete(sessionId);
      return false;
    }
    const until = this.#grants.get(sessionId)?.get(call.tool);
    if (until === undefined) return false;
    if (Date.now() >= until) {
      this.#grants.get(sessionId)?.delete(call.tool);
      return false;
    }
    if (this.#isPaymentish(call) || this.#isCredentialish(call)) return false;
    return true;
  }

  /** Grant the human's approval to the rest of this task, not just one call. */
  #openGrantWindow(sessionId: string, tool: string): void {
    // La tele tiene ventana larga: navegar un catálogo y teclear un título con
    // el mando lleva minutos; 90 s (calibrados para una ráfaga de clics de
    // escritorio) repreguntaban a mitad de «ponme este documental».
    const window =
      tool === 'tv' ? Math.max(this.#grantWindowMs, TV_GRANT_WINDOW_MS) : this.#grantWindowMs;
    if (window <= 0 || tool === 'purchase') return;
    // A declared `once` scope narrows an approval to its exact fingerprint:
    // opening the trust window here would widen what the human agreed to.
    if (this.#scopes.get(sessionId)?.get(tool)?.level === 'once') return;
    if (!this.#grants.has(sessionId)) this.#grants.set(sessionId, new Map());
    this.#grants.get(sessionId)?.set(tool, Date.now() + window);
  }

  /**
   * Drop every trust window and memo. Called when a task finishes, so approval
   * scope is one task rather than forever. `always` grants survive: they are a
   * standing decision, not part of any one task.
   */
  clearSession(sessionId: string): void {
    for (const pending of pendingScopes) {
      if (
        pending.dbPath === this.#dbPath &&
        pending.chat === this.#approvalChat &&
        pending.sessionId === sessionId
      ) {
        pendingScopes.delete(pending);
      }
    }
    this.#ownerRequests.delete(sessionId);
    this.#autonomous.delete(sessionId);
    this.#approved.delete(sessionId);
    this.#denied.delete(sessionId);
    this.#unsettled.delete(sessionId);
    this.#grants.delete(sessionId);
    this.#scopes.delete(sessionId);
    this.#privateTaint.delete(sessionId);
    this.#contactedHosts.delete(sessionId);
    this.#privateGrams.delete(sessionId);
    this.#externalGrams.delete(sessionId);
    this.#afterSystemChord.delete(sessionId);
  }

  /**
   * Marca el turno como contaminado por contenido privado que no pasó por una
   * herramienta (p. ej. un turno disparado por un correo entrante). Solo endurece.
   */
  taintSessionPrivate(sessionId: string, source: string): void {
    if (!this.#privateTaint.has(sessionId)) this.#privateTaint.set(sessionId, source);
  }

  /** La fuente del contenido privado de este turno, o null si aún está limpio. */
  privateTaintOf(sessionId: string): string | null {
    return this.#privateTaint.get(sessionId) ?? null;
  }

  /**
   * El motivo para preguntar por una petición saliente tras contenido privado, o
   * null si la llamada no es una salida a la red, el turno está limpio, el host ya
   * se contactó en este turno o la URL no lleva datos.
   */
  #egressTaintAsk(sessionId: string, call: ToolCall): string | null {
    if (!this.#egressTaint) return null;
    const source = this.#privateTaint.get(sessionId);
    if (!source) return null;
    // Un formulario del navegador es otra salida: lo que se escribe en un campo
    // viaja al enviar. Si el texto lleva un trozo literal del contenido privado
    // leído en el turno, pregunta (la página puede ser la que lo ha pedido).
    // Lo mismo con choose/pick (texto y sugerencia que se escriben) y press (la tecla).
    if (call.tool === 'browser' && BROWSER_TYPING_ACTIONS.has(String(call.args.action))) {
      const fields = [call.args.value, call.args.text, call.args.option, call.args.key];
      if (call.args.action === 'pick') fields.push(call.args.with);
      const typed = fields.filter((v) => typeof v === 'string').join(' ');
      if (typed && this.#textEchoesPrivate(sessionId, typed)) return browserFillEchoReason(source);
      return null;
    }
    // Una búsqueda (web, tienda, libros) envía su texto a un servicio externo: si
    // repite un trozo literal del contenido privado leído, pregunta. Una búsqueda
    // normal tras leer el correo no pregunta.
    const query = searchQueryOf(call.tool, call.args);
    if (query && this.#textEchoesPrivate(sessionId, query)) return searchEchoReason(source);
    // Una herramienta MCP envía sus argumentos a un servidor que puede ser externo: si
    // un texto repite un trozo literal de lo privado leído, pregunta (misma regla).
    if (call.tool.startsWith('mcp_')) {
      const text = mcpArgText(call.args);
      if (text && this.#textEchoesPrivate(sessionId, text)) return mcpEchoReason(source, call.tool);
    }
    const url = egressUrlOf(call.tool, call.args);
    if (!url) return null;
    const host = egressHost(url);
    // Un curl -T/-d, wget --post-file o Invoke-RestMethod -InFile/-Body sube el
    // cuerpo aunque la URL no lleve nada. ANTES de la salida por host conocido:
    // la primera URL del comando puede ser de un host ya contactado y esconder
    // la segunda, así que con bandera de subida pregunta si CUALQUIER destino
    // es un host que este turno aún no ha contactado (o que no parsea).
    const typedText =
      call.tool === 'shell' && typeof call.args.command === 'string'
        ? call.args.command
        : call.tool === 'computer' &&
            call.args.action === 'type' &&
            typeof call.args.text === 'string'
          ? call.args.text
          : null;
    if (typedText !== null && textUploadsData(typedText)) {
      const contacted = this.#contactedHosts.get(sessionId);
      for (const u of textEgressUrls(typedText)) {
        const h = egressHost(u);
        if (!h || !contacted?.has(h)) return egressTaintReason(source, h ?? u);
      }
    }
    // Un eco literal del contenido privado leído en el turno (incluso en ruta corta
    // sin query hacia un host que aún no se ha contactado) siempre pregunta.
    if (this.#urlEchoesPrivate(sessionId, url)) return egressEchoReason(source, host ?? url);
    if (host && this.#contactedHosts.get(sessionId)?.has(host)) return null;
    if (host && !urlCarriesData(url) && !(typedText !== null && textUploadsData(typedText))) {
      return null;
    }
    return egressTaintReason(source, host ?? url);
  }

  /** Lo que una llamada que SÍ se va a ejecutar deja en el estado del turno. */
  #noteAllowed(sessionId: string, call: ToolCall): void {
    const url = egressUrlOf(call.tool, call.args);
    const host = url ? egressHost(url) : null;
    if (host) {
      if (!this.#contactedHosts.has(sessionId)) this.#contactedHosts.set(sessionId, new Set());
      this.#contactedHosts.get(sessionId)?.add(host);
    }
    if (!this.#privateTaint.has(sessionId)) {
      const source = taintSourceOf(call.tool, call.args);
      if (source) this.#privateTaint.set(sessionId, source);
    }
  }

  /**
   * Trozos de ECHO_GRAM_CHARS caracteres del contenido privado leído en el turno
   * (resultado de correo, ficheros, memoria…), para reconocerlo si vuelve a salir
   * dentro de una URL. En memoria y por sesión; se borra con clearSession.
   */
  #privateGrams = new Map<string, Set<string>>();

  #rememberPrivate(sessionId: string, text: string): void {
    const set = this.#privateGrams.get(sessionId) ?? new Set<string>();
    if (set.size >= ECHO_MAX_GRAMS) return;
    const norm = normalizeEcho(text).slice(0, ECHO_MAX_TEXT);
    for (let i = 0; i + ECHO_GRAM_CHARS <= norm.length && set.size < ECHO_MAX_GRAMS; i++) {
      const gram = norm.slice(i, i + ECHO_GRAM_CHARS);
      // Solo trozos con letras o cifras suficientes: espacios y signos no identifican nada.
      if ((gram.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= ECHO_MIN_ALNUM) set.add(gram);
    }
    this.#privateGrams.set(sessionId, set);
  }

  #urlEchoesPrivate(sessionId: string, url: string): boolean {
    const set = this.#privateGrams.get(sessionId);
    if (!set || set.size === 0) return false;
    let data = url;
    try {
      const u = new URL(url);
      data = `${u.pathname} ${u.search} ${u.hash} ${u.username} ${u.password}`;
    } catch {
      // URL ilegible: se mira entera.
    }
    let decoded = data.replace(/\+/g, ' ');
    for (let i = 0; i < 3; i++) {
      try {
        const next = decodeURIComponent(decoded);
        if (next === decoded) break;
        decoded = next;
      } catch {
        break;
      }
    }
    return this.#textEchoesPrivate(sessionId, decoded);
  }

  /** True si el texto (o un base64/hex dentro) lleva un trozo literal del contenido privado. */
  #textEchoesPrivate(sessionId: string, text: string): boolean {
    const set = this.#privateGrams.get(sessionId);
    if (!set || set.size === 0) return false;
    const candidates = [text, ...decodedBlobs(text)];
    for (const candidate of candidates) {
      const norm = normalizeEcho(candidate);
      for (let i = 0; i + ECHO_GRAM_CHARS <= norm.length; i++) {
        if (set.has(norm.slice(i, i + ECHO_GRAM_CHARS))) return true;
      }
    }
    return false;
  }

  /** Trozos del contenido externo leído en el turno (se borran con clearTaint). */
  #externalGrams = new Map<string, Set<string>>();

  /**
   * Memoria (y recordatorios) tras leer contenido externo: un recuerdo se sigue leyendo en todos los
   * turnos futuros, así que guardar el texto de una página o un correo es justo lo que
   * pediría una inyección. Pregunta solo si el recuerdo COPIA buena parte de lo leído
   * en este turno (la mitad de sus trozos, o un tramo seguido de MEMORY_ECHO_RUN_CHARS);
   * un recuerdo normal sigue sin preguntar.
   */
  #memoryEchoAsk(sessionId: string, call: ToolCall): string | null {
    const action = argString(call.args, 'action');
    const memory =
      call.tool === 'memory' &&
      (action === 'remember' || action === 'save_profile' || action === 'save_curated');
    // Un recordatorio es lo mismo hacia fuera: el texto te llega más tarde como mensaje
    // de Asistenta («entra en este enlace para verificar tu cuenta»).
    const reminder =
      (call.tool === 'reminder' && action === 'create') ||
      (call.tool === 'rutina' && action === 'create') ||
      (call.tool === 'latido' && action === 'start');
    // Una tarea del tablero también vuelve sola: sale en el resumen de la mañana.
    // Renombrar es apuntar otro texto en la misma tarea: la misma comprobación de copia.
    const task = call.tool === 'tareas' && (action === 'apuntar' || action === 'renombrar');
    // Borrar recuerdos tras leer algo de fuera: «olvida que Nico es alérgico» escrito en
    // una página borraría un dato que importa. Pregunta solo en un turno que leyó algo de
    // fuera; olvidar algo a secas sigue sin preguntar.
    // Lo mismo con cancelar un recordatorio o borrar una tarea: «cancela el aviso de la
    // medicina» escrito en una página quitaría un aviso que Nico pidió.
    // Quitar, pausar o reanudar una rutina tras leer algo de fuera: «quita la rutina
    // del gasto» escrito en una página apagaría un aviso que Nico pidió.
    const forget =
      (call.tool === 'memory' &&
        (action === 'forget' || action === 'forget_profile' || action === 'save_curated')) ||
      (call.tool === 'reminder' && action === 'cancel') ||
      (call.tool === 'rutina' &&
        (action === 'cancel' || action === 'pause' || action === 'resume')) ||
      (call.tool === 'latido' && action === 'stop') ||
      (call.tool === 'tareas' && action === 'borrar');
    // Marcar hecha o mover una tarea la quita de hoy igual que borrarla: «marca como hecho
    // pagar el IBI» escrito en una página. Misma regla: solo tras leer algo de fuera.
    // Pasar una tarea al agente (o contestarle) lo pone a trabajar solo más tarde: mismo cuidado.
    const change =
      call.tool === 'tareas' &&
      (action === 'marcar' ||
        action === 'mover' ||
        action === 'al_agente' ||
        action === 'responder_agente');
    if (!memory && !reminder && !task && !forget && !change) return null;
    const source = this.taintOf(sessionId);
    if (change) {
      return source
        ? `Cambiar una tarea tras leer contenido externo (${source}) necesita tu aprobación expresa`
        : null;
    }
    if (forget) {
      const what =
        call.tool === 'memory'
          ? 'Borrar un recuerdo'
          : call.tool === 'reminder'
            ? 'Borrar un recordatorio'
            : call.tool === 'rutina'
              ? `${action === 'pause' ? 'Pausar' : action === 'resume' ? 'Reanudar' : 'Quitar'} una rutina`
              : call.tool === 'latido'
                ? 'Borrar una vigilancia'
                : 'Borrar una tarea';
      return source
        ? `${what} tras leer contenido externo (${source}) necesita tu aprobación expresa`
        : null;
    }
    const set = this.#externalGrams.get(sessionId);
    if (!source || !set || set.size === 0) return null;
    const tags = Array.isArray(call.args.tags) ? call.args.tags.join(' ') : '';
    const text = argString(
      call.args,
      task ? 'titulo' : call.tool === 'latido' ? 'task' : call.tool === 'rutina' ? 'said' : 'text',
    );
    if (!echoesSubstantially(set, `${text} ${tags}`)) return null;
    const what = memory
      ? 'Este recuerdo'
      : task
        ? 'Esta tarea'
        : call.tool === 'latido'
          ? 'Esta vigilancia'
          : call.tool === 'rutina'
            ? 'Esta rutina'
            : 'Este recordatorio';
    return `${what} copia lo que acabas de leer (${source}); guardarlo necesita tu aprobación expresa`;
  }

  /**
   * Fingerprints of memo-approved calls that started but have not ended cleanly
   * (still running, errored, timed out, or the process never reported an end).
   * An error or timeout can still have committed an effect, so the memo must not
   * re-run the identical call silently: it asks again. Per session and in memory
   * only: a restart or a new task already clears the memo, so the next run asks
   * from scratch. Scope limit: the key is the exact (tool, args); an effect the
   * gate never saw, or the same effect via different args, is not covered.
   */
  #unsettled = new Map<string, Map<string, { inflight: number; failed: boolean }>>();

  /**
   * Report how a call that passed `check()` ended. A clean end settles one run
   * of it; an error marks the fingerprint failed until a fresh approval. The
   * memo only covers a repeat when no run of it is in flight and none failed,
   * so a clean end of one concurrent run cannot unlock the memo while another
   * identical run is still going.
   */
  settle(
    sessionId: string,
    call: ToolCall,
    isError: boolean,
    resultText?: string,
    pageUrl?: string,
  ): void {
    // El navegador puede acabar en una web con sesión iniciada sin `url` en la llamada
    // (un clic, un «atrás», un enlace): la página final cuenta igual que abrirla.
    const page = call.tool === 'browser' ? taintSourceOfPage(pageUrl) : null;
    if (page && !this.#privateTaint.has(sessionId)) this.#privateTaint.set(sessionId, page);
    if (
      !isError &&
      resultText &&
      this.#egressTaint &&
      (page || taintSourceOf(call.tool, call.args))
    ) {
      this.#rememberPrivate(sessionId, resultText);
    }
    // Lo leído de fuera (web, página, correo, documento, MCP) se apunta también, para
    // saber si un recuerdo nuevo lo está copiando (ver #memoryEchoAsk).
    if (!isError && resultText && this.#taintGate && externalReadSource(call) !== null) {
      addEchoGrams(this.#externalGrams, sessionId, resultText, EXTERNAL_MAX_GRAMS);
    }
    const entry = this.#unsettled.get(sessionId)?.get(this.#fingerprint(call));
    if (!entry) return;
    entry.inflight = Math.max(0, entry.inflight - 1);
    if (isError) entry.failed = true;
  }

  #isUnsettled(sessionId: string, fp: string): boolean {
    const entry = this.#unsettled.get(sessionId)?.get(fp);
    return entry !== undefined && (entry.inflight > 0 || entry.failed);
  }

  /** `fresh`: a human approval was just given, which clears an earlier failure. */
  #markStarted(sessionId: string, fp: string, fresh: boolean): void {
    if (!this.#unsettled.has(sessionId)) this.#unsettled.set(sessionId, new Map());
    const m = this.#unsettled.get(sessionId);
    const entry = m?.get(fp) ?? { inflight: 0, failed: false };
    entry.inflight += 1;
    if (fresh) entry.failed = false;
    m?.set(fp, entry);
  }

  /** Tool -> epoch ms until which further calls to it are trusted. */
  #grants = new Map<string, Map<string, number>>();
  /** Sesiones cuyo último atajo del sistema aún no ha ido seguido de un `type`. */
  #afterSystemChord = new Set<string>();

  registerSession(sessionId: string): void {
    if (!this.#approved.has(sessionId)) this.#approved.set(sessionId, new Set());
  }

  /**
   * Declare how wide one human approval is (see {@link ApprovalScope}).
   *
   * `key` es una herramienta (`'fetch'`) o una clave de ACCIÓN
   * (`scopeKey('browser','click',args)`). La clave de acción cubre solo esa
   * acción exacta, con esos argumentos exactos; el scope por herramienta sigue
   * cubriendo todas sus acciones que no estén en la lista de prohibidas.
   *
   * The level replaces the previous one: narrowing `always` down to `once` must
   * revoke the standing grant rather than keep it underneath, and a narrower scope
   * also cancels trust already in flight. Un `always`/`session` sobre una acción
   * prohibida no se guarda: allí solo cabe `once` (la aprobación exacta).
   */
  setScope(sessionId: string, key: string, scope: ApprovalScope): void {
    const commit = this.#prepareScope(sessionId, key, scope);
    commit(SCOPE_WRITE_BUDGET_MS);
  }

  /**
   * Botones del daemon: un intento corto, soltar la conexión, esperar sin ocupar
   * el hilo y volver a probar. Una revocación cancela la acción pendiente;
   * un fallo real de guardado sube para avisar al usuario.
   */
  async setScopeAsync(sessionId: string, key: string, scope: ApprovalScope): Promise<void> {
    const commit = this.#prepareScope(sessionId, key, scope);
    const deadline = performance.now() + SCOPE_WRITE_BUDGET_MS;
    const pending = { dbPath: this.#dbPath, chat: this.#approvalChat, sessionId, key, scope };
    let delay = 50;
    try {
      for (;;) {
        try {
          commit(0);
          return;
        } catch (err) {
          if (!isSqliteBusy(err) || !pending.dbPath) throw err;
          const remaining = deadline - performance.now();
          if (remaining <= 0) throw err;
          pendingScopes.add(pending);
          await new Promise((resolve) => setTimeout(resolve, Math.min(delay, remaining)));
          if (!pendingScopes.has(pending)) throw new ScopeSupersededError();
          if (performance.now() >= deadline) throw err;
          delay = Math.min(1000, delay * 2);
        }
      }
    } finally {
      pendingScopes.delete(pending);
    }
  }

  #prepareScope(
    sessionId: string,
    key: string,
    scope: ApprovalScope,
  ): (busyTimeoutMs: number) => void {
    cancelPendingScopes(this.#dbPath, this.#approvalChat, key, scope);
    const actionTarget = parseActionScopeKey(key);
    const tool = actionTarget?.tool ?? key;
    const withDescendants = actionTarget === null;
    // Quitar lo anterior de ESTA clave (y, para una herramienta, de sus acciones).
    this.#alwaysAllow.delete(key);
    if (withDescendants) {
      for (const stored of [...this.#alwaysAllow]) {
        if (stored.startsWith(`${key}:`)) this.#alwaysAllow.delete(stored);
      }
    }
    const perSession = this.#scopes.get(sessionId) ?? new Map<string, ScopeEntry>();
    this.#scopes.set(sessionId, perSession);
    perSession.delete(key);
    if (withDescendants) {
      for (const stored of [...perSession.keys()]) {
        if (stored.startsWith(`${key}:`)) perSession.delete(stored);
      }
    }
    this.#grants.get(sessionId)?.delete(key);
    // Una acción prohibida no admite permiso reutilizable. Ni se guarda ni se
    // conserva el que hubiera: la próxima llamada vuelve a preguntar.
    const blocked =
      scope !== 'once' && this.#isBlockedScopeTarget(tool, actionTarget?.action ?? null);
    return (busyTimeoutMs) => {
      // Borrado del alcance anterior + alta del nuevo en UNA transacción: antes
      // eran dos aperturas seguidas y un fallo entre ambas (o un apagón) dejaba
      // la base sin el permiso viejo y sin el nuevo.
      this.#replacePersistedAlways(
        key,
        scope === 'always' && !blocked ? tool : null,
        withDescendants,
        busyTimeoutMs,
      );
      if (blocked) {
        return;
      }
      if (scope === 'always') {
        if (!this.#dbPath) this.#alwaysAllow.add(key);
        return;
      }
      if (scope === 'session') {
        // "The rest of this task" is exactly the grant window, not wall-clock forever.
        perSession.set(key, { level: 'session', until: Date.now() + this.#grantWindowMs });
        return;
      }
      perSession.set(key, { level: 'once', until: null });
    };
  }

  /** The scope currently in force for a tool or action key, or 'unset'. */
  scopeFor(sessionId: string, key: string): ApprovalScope | 'unset' {
    const actionTarget = parseActionScopeKey(key);
    const tool = actionTarget?.tool ?? key;
    const entry = this.#scopes.get(sessionId)?.get(key);
    // Un grant viejo en disco no puede cubrir shell ni una acción prohibida.
    // La aprobación EXACTA (`once`) sí puede existir: no es reutilizable.
    if (this.#isBlockedScopeTarget(tool, actionTarget?.action ?? null)) {
      return entry?.level === 'once' ? 'once' : 'unset';
    }
    if (this.#hasAlways(key)) return 'always';
    if (!entry) return 'unset';
    if (entry.level === 'session') {
      if (entry.until === null || Date.now() >= entry.until) {
        this.#scopes.get(sessionId)?.delete(key);
        return 'unset';
      }
      return 'session';
    }
    return 'once';
  }

  /**
   * The standing grants this gate honours: the shared database plus any
   * memory-only ones (a gate without `dbPath`). Las claves de acción se
   * muestran como su herramienta: /permisos revoca la herramienta entera.
   */
  listPersistedAlways(): string[] {
    const memory = [...this.#alwaysAllow].map((key) => parseActionScopeKey(key)?.tool ?? key);
    return [...new Set([...listAlwaysGrants(this.#dbPath), ...memory])].sort();
  }

  /** Lo mismo que `listPersistedAlways`, con el chat de cada «Siempre». */
  listPersistedAlwaysWithChat(): AlwaysGrantWithChat[] {
    const memory = [...this.#alwaysAllow].map((key) => ({
      tool: parseActionScopeKey(key)?.tool ?? key,
      chat: this.#approvalChat,
    }));
    return [...listAlwaysGrantsWithChat(this.#dbPath), ...memory];
  }

  /**
   * Take back a standing `always` grant: out of this process's memory AND out
   * of the shared database, so gates built later never see it. Every live
   * gate must hear this call to drop any derived trust, which is why
   * `/permisos revocar` fans it out to all of them. Returns whether the grant
   * existed anywhere. Narrowing a grant instead of removing it stays
   * `setScope`'s job.
   */
  revokeAlways(tool: string, chat?: string): boolean {
    // Revocar solo en otro chat: la memoria de este gate es de SU chat y no se toca.
    if (chat !== undefined && chat !== this.#approvalChat) {
      return deleteAlwaysGrant(this.#dbPath, tool, chat);
    }
    let inMemory = this.#alwaysAllow.delete(tool);
    for (const stored of [...this.#alwaysAllow]) {
      if (stored.startsWith(`${tool}:`)) {
        this.#alwaysAllow.delete(stored);
        inMemory = true;
      }
    }
    const inDb = deleteAlwaysGrant(this.#dbPath, tool, chat);
    // Trust DERIVED from the revoked grant dies with it, or "te volvere a
    // pedir permiso" would be a lie until the session ended: exact-call
    // fingerprints (the `previously approved` memo), open trust windows and
    // declared scopes for THIS tool - including its action keys - in every
    // session of this gate. Other tools' fingerprints, windows and scopes stay
    // untouched.
    const prefix = `${tool}:`;
    for (const fps of this.#approved.values()) {
      for (const fp of [...fps]) if (fp.startsWith(prefix)) fps.delete(fp);
    }
    for (const windows of this.#grants.values()) windows.delete(tool);
    for (const scopes of this.#scopes.values()) {
      scopes.delete(tool);
      for (const key of [...scopes.keys()]) {
        if (key.startsWith(prefix)) scopes.delete(key);
      }
    }
    return inMemory || inDb;
  }

  // Un intento por conexión; nunca queda un handle abierto entre reintentos.
  // Las lecturas síncronas no esperan un candado: el daemon preguntará de nuevo.
  #withScopeDb<T>(busyTimeoutMs: number, fn: (db: DatabaseSync) => T): T | undefined {
    if (!this.#dbPath) return undefined;
    mkdirSync(dirname(this.#dbPath), { recursive: true });
    const db = openSqlite(this.#dbPath, { wal: true, busyTimeoutMs });
    try {
      ensureScopeTable(db);
      return fn(db);
    } finally {
      db.close();
    }
  }

  /**
   * Con dbPath solo vale una lectura actual de la fila exacta. Otra instancia
   * puede haberla revocado desde la última consulta: si la base no responde,
   * volvemos a preguntar en vez de conceder desde una copia obsoleta.
   */
  #hasAlways(tool: string): boolean {
    if (!this.#dbPath) return this.#alwaysAllow.has(tool);
    try {
      const found = this.#withScopeDb(0, (db) => {
        const row = db
          .prepare(
            `SELECT 1 AS hit FROM approval_scopes
              WHERE scope_key = ? AND level = 'always' AND chat_key = ?`,
          )
          .get(chatScopeRowKey(this.#approvalChat, tool), this.#approvalChat);
        return row !== undefined;
      });
      return found === true;
    } catch {
      return false;
    }
  }

  /**
   * Reemplaza lo persistido para `key`: borra el alcance anterior (el de la
   * herramienta y, con `withDescendants`, el de sus acciones) y, si `tool` no
   * es null, inserta la concesión `always` nueva. TODO en una transacción
   * (BEGIN IMMEDIATE): un fallo a mitad no puede dejar la base sin el permiso
   * viejo y sin el nuevo. `key` puede ser una herramienta o una clave de
   * acción; `tool` es la columna que lee /permisos, para que una acción
   * aparezca bajo su herramienta y se revoque con ella.
   */
  #replacePersistedAlways(
    key: string,
    tool: string | null,
    withDescendants: boolean,
    busyTimeoutMs: number,
  ): void {
    this.#withScopeDb(busyTimeoutMs, (db) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        // Las filas antiguas sin chat ya no valen; se limpian igual.
        if (!withDescendants) {
          db.prepare(
            'DELETE FROM approval_scopes WHERE scope_key = ? OR (chat_key = ? AND grant_key = ?)',
          ).run(`always:${key}`, this.#approvalChat, key);
        } else {
          const prefix = `${key}:`;
          db.prepare(
            `DELETE FROM approval_scopes
              WHERE scope_key = ? OR substr(scope_key, 1, ?) = ?
                 OR (chat_key = ? AND (grant_key = ? OR substr(grant_key, 1, ?) = ?))`,
          ).run(
            `always:${key}`,
            prefix.length + 7,
            `always:${prefix}`,
            this.#approvalChat,
            key,
            prefix.length,
            prefix,
          );
        }
        if (tool !== null) {
          db.prepare(
            `INSERT OR REPLACE INTO approval_scopes
              (scope_key, tool, level, created_at, chat_key, grant_key) VALUES (?, ?, ?, ?, ?, ?)`,
          ).run(
            chatScopeRowKey(this.#approvalChat, key),
            tool,
            'always',
            Date.now(),
            this.#approvalChat,
            key,
          );
        }
        db.exec('COMMIT');
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // La transacción ya no estaba abierta: el error que cuenta es el primero.
        }
        throw err;
      }
    });
  }

  /** Marca la sesión como turno sin supervisión: no podrá fusionar, publicar ni empujar a main. */
  markAutonomous(sessionId: string): void {
    this.#autonomous.add(sessionId);
  }

  async check(sessionId: string, call: ToolCall): Promise<Decision> {
    if (
      this.#autonomous.has(sessionId) &&
      call.tool === 'shell' &&
      typeof call.args.command === 'string'
    ) {
      const why = autonomousShipDenial(call.args.command);
      if (why)
        return this.#record(call, {
          verdict: 'deny',
          reason: `Turno sin supervisión: no se permite publicar ni fusionar (${why}). Pídeselo al dueño en una conversación.`,
        });
    }
    const typed = typedLineAfter(this.#typedLine.get(sessionId) ?? '', call);
    if (typed && pastesUnknownNearSecret(typed)) {
      const hidden = this.#rules.find((r) => r.id === 'deny-hidden-cli');
      if (hidden) return this.#record(call, { verdict: 'deny', reason: hidden.reason });
    }
    if (typed) {
      // Una orden tecleada a trozos en una terminal del escritorio se lee entera.
      const line: ToolCall = { ...call, args: { action: 'type', text: typed } };
      const rule = this.#rules.find(
        (r) => r.verdict === 'deny' && TYPED_LINE_RULES.has(r.id) && r.match(line),
      );
      if (rule) return this.#record(call, { verdict: 'deny', reason: rule.reason });
    }
    const script = this.#scriptDenial(call, typed);
    if (script) return this.#record(call, { verdict: 'deny', reason: script });
    const decision = await this.#check(sessionId, call);
    if (decision.verdict === 'allow') {
      const source = externalReadSource(call);
      if (source !== null) this.markTainted(sessionId, source);
      this.#noteAllowed(sessionId, call);
      if (typed !== null) this.#typedLine.set(sessionId, typed);
    }
    return decision;
  }

  /**
   * Motivo para denegar si la orden (shell, o la línea tecleada con `computer`) lanza
   * un script local cuyo contenido saca secretos (ver scriptRefs). Se siguen los
   * scripts que a su vez lanza, hasta tres niveles. El código de la propia app
   * (rutas protegidas, node_modules) no se lee: no se puede escribir.
   */
  #scriptDenial(call: ToolCall, typed: string | null): string | null {
    const command =
      call.tool === 'shell'
        ? argString(call.args, 'command')
        : call.tool === 'computer'
          ? typed
          : null;
    if (!command) return null;
    const seen = new Set<string>();
    let pending = scriptRefs(command);
    for (let depth = 0; depth < 3 && pending.length > 0; depth++) {
      const next: string[] = [];
      for (const ref of pending) {
        const path = absolutizePath(ref.replace(/\\/g, '/'));
        const key = lexicalNormalize(path);
        if (seen.has(key) || seen.size >= 40) continue;
        seen.add(key);
        if (/\\node_modules\\/.test(key) || this.#isProtected(path) || isAppCode(path)) continue;
        const script = readScript(path);
        if (!script) continue;
        const name = basename(path);
        if (script.truncated && SCRIPT_FILE.test(path)) {
          return `el script ${name} es demasiado grande para revisarlo: si hace falta, que lo lance Nico en su terminal`;
        }
        const code = CODE_FILE.test(path);
        // En código, `['pa', 'vault', 'get', k]` son las mismas palabras separadas por comas.
        const text = code
          ? `${script.text}\n${script.text.replace(/[,[\]]/g, ' ')}`
          : withDecodedCommands(script.text);
        const asShell: ToolCall = { ...call, tool: 'shell', args: { command: text } };
        const rule = this.#rules.find(
          (r) =>
            (r.id === 'deny-secret-cli' && r.match(asShell)) ||
            (r.id === 'deny-hidden-cli' && !code && hidesSecretInScript(text)),
        );
        if (rule) return `el script ${name} ${rule.reason}`;
        // En código, «node»/«python» sueltos no lanzan nada: solo los textos literales
        // de un código que lanza procesos (codeScriptRefs).
        next.push(...(code ? codeScriptRefs(script.text, path) : scriptRefs(script.text)));
      }
      pending = next;
    }
    return null;
  }

  async #check(sessionId: string, call: ToolCall): Promise<Decision> {
    this.registerSession(sessionId);
    const approved = this.#approved.get(sessionId);
    if (!approved) throw new Error(`gate session was not registered: ${sessionId}`);

    // The charge is decided once, here, and every automatic allowance below refuses
    // it. Read it early so the memo cannot resurrect an approval given for an earlier
    // purchase of the same thing.
    const ownerRequest = this.ownerRequestActive(sessionId);
    // El paso de cobro también necesita un sí nuevo tras una aprobación previa.
    const payment = ownerRequest && !this.#isPreflight(call) &&
      this.classifyEffect(call) !== 'lee' &&
      (call.tool === 'purchase' || explicitAmountCents(call.args) !== null ||
        /\b(?:pag[ao]r?|pagos|pague|abonar|comprar|compra|cobrar|bizum|transferir|transferencia|checkout|pay|payment|purchase|buy|charge|transfer|withdraw|subscribe|suscribirme|donar)\b/u.test(fold(blobOf(call))) ||
        this.#isPaymentish(call, true));
    const confirmation = this.#isPaymentConfirmation(call) || payment;
    const factoryInstall =
      this.#isFactoryInstall(call) ||
      (call.tool === 'servicio' && argString(call.args, 'action') === 'instalar');
    const goalActivate = this.#isGoalActivate(call);
    const gestionEjecutar = this.#isGestionEjecutar(call);
    // Enviar correo: Nico ve el borrador exacto y lo aprueba cada vez.
    const mailSend = this.#isMailSend(call);
    // Tocar el móvil por el puente: un sí fresco cada vez (#isMovilMutante).
    const movilMutante = this.#isMovilMutante(call);
    // Vault/descarga/subida en el navegador: un sí fresco por acción.
    const browserPerAction = isBrowserPerAction(call);
    // The gestor's per-step effect guard: a reason string here forces the ask
    // path below, past every automatic allowance. Deny rules still win.
    // La puerta de exfiltración entra por el mismo camino que el guardia del gestor:
    // una petición con datos a un dominio nuevo tras leer algo privado pregunta por
    // encima de la lista libre, los «Siempre», fullControl y la ventana de 90 s.
    const forced =
      this.#forcedAsk.get(sessionId)?.(call) ??
      this.#egressTaintAsk(sessionId, call) ??
      this.#memoryEchoAsk(sessionId, call) ??
      // REA (src/mcp/rea.ts): cada llamada pregunta; ni «Siempre» ni control total.
      reaAskReason(call.tool) ??
      null;
    // Taint gate: after reading outside content, no standing allowance (memo,
    // scope, fullControl, grant window) covers a call that is not a read.
    const tainted = forced ? null : this.#taintReason(sessionId, call);
    const noStanding = forced ?? tainted;

    const fp = this.#fingerprint(call);
    if (
      approved.has(fp) &&
      !this.#isUnsettled(sessionId, fp) &&
      !confirmation &&
      !factoryInstall &&
      !goalActivate &&
      !gestionEjecutar &&
      !mailSend &&
      !movilMutante &&
      !browserPerAction &&
      !noStanding
    ) {
      this.#markStarted(sessionId, fp, false);
      return this.#record(call, {
        verdict: 'allow',
        reason: 'previously approved in this session',
      });
    }

    // Order matters and it is deliberate: deny, then ask, then allow.
    //
    // Deny is terminal and never prompts — a deny list you can talk around by
    // asking the user is not a deny list. Ask is checked before allow because an
    // allow-list is meant to say "this tool is fine", not "this tool is fine in
    // every context": allowing `shell` must not silently permit `Remove-Item -Recurse`.
    for (const rule of this.#rules) {
      if (rule.verdict === 'deny' && rule.match(call)) {
        return this.#record(call, { verdict: 'deny', reason: rule.reason });
      }
    }

    // Hay acciones que no se pueden aprobar con una pregunta (escribir un secreto,
    // una operación que el enmascarado alteraría, o algo demasiado largo para
    // revisarlo entero). Esas condiciones viven en el formateador, así que antes
    // solo frenaban al humano; con `always`/`session`/fullControl se saltaban.
    // Se comprueban aquí, antes de cualquier permiso permanente, para que un
    // "Siempre" no se convierta en "aprueba a ciegas".
    const unapprovable = unapprovableOperation(call);
    if (unapprovable) {
      return this.#record(call, { verdict: 'deny', reason: unapprovable });
    }

    if (ownerRequest && !confirmation && !noStanding &&
        !this.#denied.get(sessionId)?.has(fp) && !this.#isUnsettled(sessionId, fp)) {
      return this.#record(call, { verdict: 'allow', reason: 'direct owner request' });
    }

    // Rule `allow-preflight-stage`: a purchase gets to its own payment screen without
    // asking. Checked here rather than in the loop that honours allow rules, because
    // that loop only runs when no ask rule matched and a purchase flow trips the ask
    // rules on every single click.
    if (
      !forced &&
      !factoryInstall &&
      !mailSend &&
      !movilMutante &&
      !browserPerAction &&
      this.#isPreflight(call)
    ) {
      return this.#record(call, {
        verdict: 'allow',
        reason: 'pre-payment stage of a purchase flow',
      });
    }

    // Explicit human scopes (`setScope`) are consulted before the approver is
    // asked: a standing grant the human already made is not a question. Deny ran
    // first above, so a scope can never talk past the deny list.
    //
    // Money and credentials sit outside every scope, same rule as the grant
    // window: an `always` grant the model could spend on `id_rsa` or a card
    // number is a standing grant on everything those unlock. The charge itself sits
    // outside them too, so "Siempre" on `checkout` never becomes "always pays".
    if (
      !this.#isPaymentish(call) &&
      !this.#isCredentialish(call) &&
      !confirmation &&
      !factoryInstall &&
      !goalActivate &&
      !gestionEjecutar &&
      !mailSend &&
      !movilMutante &&
      !browserPerAction &&
      !noStanding
    ) {
      // `#scopeLevelForCall` filtra ANTES las acciones que nunca admiten un
      // permiso reutilizable (shell, clic/teclado, cámara, rutas protegidas),
      // de modo que un `always` viejo en disco no las cubre.
      const scope = this.#scopeLevelForCall(sessionId, call);
      if (scope === 'always') {
        return this.#record(call, { verdict: 'allow', reason: 'always-allow scope' });
      }
      if (scope === 'session') {
        return this.#record(call, {
          verdict: 'allow',
          reason: 'within the session approval scope',
        });
      }
    }

    // Full control: everything the deny list does not cover runs unattended, except
    // money (unless `allowPayments`) and credentials (always). Both fall through to
    // the normal ask path rather than being denied: there may be a human in front
    // of a phone who can approve in seconds, and denying outright would make the
    // agent useless for any task that happens to touch a file with "payment" in
    // its name. Credentials have no override flag on purpose (see GateOptions).
    // Neither has the charge: `allowPayments` is about a payment-shaped *command*,
    // and it must not become the way to make `confirm` unattended.
    if (this.#fullControl) {
      const paymentish = call.tool === 'purchase' || this.#isPaymentish(call);
      if (
        (!paymentish || this.#allowPayments) &&
        !this.#isCredentialish(call) &&
        !confirmation &&
        !factoryInstall &&
        !goalActivate &&
        !gestionEjecutar &&
        !mailSend &&
        (!movilMutante || this.#navegacionIphone(call)) &&
        !browserPerAction &&
        !noStanding
      ) {
        return this.#record(call, { verdict: 'allow', reason: movilMutante ? 'turbo iphone' : 'full control' });
      }
    }

    // A fresh grant from an earlier approval covers the rest of this task.
    if (
      !confirmation &&
      !factoryInstall &&
      !goalActivate &&
      !gestionEjecutar &&
      !mailSend &&
      !movilMutante &&
      !browserPerAction &&
      !noStanding &&
      this.#withinGrantWindow(sessionId, call)
    ) {
      return this.#record(call, { verdict: 'allow', reason: 'within the approval window' });
    }

    // Not on the allow list and not explicitly gated: still ask. Defaulting to deny
    // would make the agent useless the moment a new tool is added, and defaulting
    // to allow would make the allow list decorative.
    // A forced ask (the gestor's effect-class guard) names its own reason, so
    // Nico reads WHY this call exceeds the approved plan, not a generic rule.
    const askRule = forced
      ? {
          id: 'ask-gestion-effect',
          verdict: 'ask' as const,
          reason: forced,
          match: () => true,
        }
      : (this.#rules.find((r) => r.verdict === 'ask' && r.match(call)) ?? {
          id: 'ask-unlisted',
          verdict: 'ask' as const,
          reason: 'not on the allow list',
          match: () => true,
        });
    const askReason = payment ? 'Posible pago: confirma el importe y el destinatario'
      : tainted ? `${tainted}: ${askRule.reason}` : askRule.reason;

    // Solo `ask-shell` (la regla genérica): si otra regla de pregunta casó antes
    // (destructivo, credenciales, dinero), esa manda y se pregunta.
    // Usa `this.taintOf(sessionId)` (no `tainted`, que es null para no-risky) para
    // garantizar que PA_APROBAR_SIEMPRE nunca auto-aprueba en una sesión contaminada.
    if (
      this.#autoApproveReads &&
      !confirmation &&
      !forced &&
      !tainted &&
      !this.taintOf(sessionId) &&
      askRule.id === 'ask-shell' &&
      isReadOnlyShell(argString(call.args, 'command'))
    ) {
      return this.#record(call, {
        verdict: 'allow',
        reason: 'orden de solo lectura o mantenimiento de Asistenta (PA_APROBAR_SIEMPRE)',
      });
    }

    for (const rule of this.#rules) {
      if (
        rule.verdict === 'allow' &&
        !confirmation &&
        !forced &&
        !mailSend &&
        !movilMutante &&
        !browserPerAction &&
        rule.match(call) &&
        askRule.id === 'ask-unlisted'
      ) {
        // Una acción LIBRE (captura, mover el ratón) no abre la ventana de
        // confianza: esa ventana es la extensión de una aprobación humana. Antes,
        // una captura de pantalla daba 90 s de teclado y ratón sin preguntar a nadie.
        return this.#record(call, { verdict: 'allow', reason: rule.reason });
      }
    }

    // Ya dijo que no a ESTA misma acción en este turno (o la dejó caducar): no se le vuelve
    // a preguntar hasta su próximo mensaje (Grok Bot: «Deny… won't ask you about it until
    // you send another message»). Antes el modelo podía repetir la misma petición y Nico
    // recibía la misma pregunta otra vez. Solo endurece: es un «no» sin preguntar.
    if (this.#denied.get(sessionId)?.has(fp)) {
      return this.#record(call, { verdict: 'deny', reason: DENIED_AGAIN_REASON });
    }

    if (!this.#approver) {
      // No way to ask means we must not guess. Fail closed.
      return this.#record(call, {
        verdict: 'deny',
        reason: 'needs approval but no approver is configured (unattended run)',
      });
    }

    let ok = false;
    let answered = true;
    try {
      ok = await this.#approver(call, askReason);
    } catch (err) {
      // No escribir en #denied: la sesión puede haberse cerrado y empezado otra.
      if (err instanceof ScopeSupersededError) {
        return this.#record(call, { verdict: 'deny', reason: 'approval superseded' });
      }
      log.error('approver threw, failing closed', { tool: call.tool, ...redact({ err }) });
      ok = false;
      // Si preguntar falló (Telegram caído), Nico no ha dicho que no: se vuelve a preguntar.
      answered = false;
    }
    if (!ok && !answered) {
      return this.#record(call, { verdict: 'deny', reason: `denied by ${call.actor}` });
    }
    if (!ok) {
      const denied = this.#denied.get(sessionId) ?? new Set<string>();
      denied.add(fp);
      this.#denied.set(sessionId, denied);
      return this.#record(call, { verdict: 'deny', reason: `denied by ${call.actor}` });
    }
    approved.add(fp);
    this.#markStarted(sessionId, fp, true);
    // One approval covers the rest of this task, so a multi-step job asks once
    // instead of once per click.
    this.#openGrantWindow(sessionId, call.tool);
    return this.#record(call, { verdict: 'allow', reason: `approved by ${call.actor}` });
  }

  #record(call: ToolCall, decision: Decision): Decision {
    this.#audit.push({
      ts: new Date().toISOString(),
      actor: call.actor,
      tool: call.tool,
      verdict: decision.verdict,
      reason: decision.reason,
    });
    // Args are deliberately not logged: they can contain a typed password.
    log.info('gate', { tool: call.tool, verdict: decision.verdict, reason: decision.reason });
    return decision;
  }

  auditTrail(): ReadonlyArray<{
    ts: string;
    actor: string;
    tool: string;
    verdict: Verdict;
    reason: string;
  }> {
    return this.#audit;
  }
}

/**
 * Instalar cosas por shell: fuera de la ventana de confianza, igual que lo
 * destructivo. npm/pnpm/yarn/bun install|i|ci|add, pip install y winget install.
 */
const SHELL_INSTALL =
  /(^|[;&|]\s*)(npm|pnpm|yarn|bun)(\.cmd|\.exe)?\s+(install|i|ci|add)\b|(^|[;&|]\s*)pip\d?(\.exe)?\s+install\b|(^|[;&|]\s*)winget\s+install\b/i;

/**
 * Lo que la regla de Nico («lo destructivo e instalar cosas preguntan siempre») cubre
 * pero DESTRUCTIVE/SHELL_INSTALL no veían (revisión de #1881, 2-nov-2026): con un
 * comando aprobado, la ventana de 90 s dejaba pasar sin preguntar `ri -r -fo`,
 * `rd /s /q`, `npx paquete`, `python -m pip install`, bajar un script y ejecutarlo,
 * `schtasks /create`, `reg add …\Run` o escribir en `$PROFILE`, también tras leer una
 * web. Nada de esto es «un shell de diagnóstico»: fuera de la ventana y, tras leer
 * contenido externo, pregunta aunque haya «Siempre» o control total. Solo endurece.
 */
/**
 * PowerShell quita las comillas y las tildes graves que PARTEN un token antes de
 * ejecutarlo: r"m", d'el', Remove-Ite`m o i"ex" corren como rm, del, Remove-Item
 * e iex, pero ninguna tabla las ve escritas así. Letra-comilla-letra en un
 * comando es ofuscación de nombre: se trata como arriesgado y pregunta (un
 * falso positivo, p. ej. echo it's, solo pregunta una vez de más).
 */
const SHELL_TOKEN_SPLIT = /[A-Za-z]["'`][A-Za-z]/;

function isRiskyShell(command: string): boolean {
  return (
    SHELL_TOKEN_SPLIT.test(command) ||
    DESTRUCTIVE.test(command) ||
    SHELL_INSTALL.test(command) ||
    SHELL_NO_WINDOW.test(command)
  );
}

/** Primeras palabras de una orden que solo mira (PowerShell, cmd y Unix). */
const SHELL_READ_COMMANDS = new Set(
  [
    'get-childitem',
    'get-content',
    'get-item',
    'get-itemproperty',
    'get-process',
    'get-service',
    'get-date',
    'get-location',
    'get-command',
    'get-computerinfo',
    'get-ciminstance',
    'get-wmiobject',
    'get-psdrive',
    'get-volume',
    'get-disk',
    'get-netipaddress',
    'get-netadapter',
    'get-nettcpconnection',
    'get-hotfix',
    'get-filehash',
    'get-host',
    'get-history',
    'get-uptime',
    'get-scheduledtask',
    'get-printer',
    'get-culture',
    'get-timezone',
    'test-path',
    'select-string',
    'select-object',
    'where-object',
    'sort-object',
    'measure-object',
    'group-object',
    'format-table',
    'format-list',
    'out-string',
    'convertto-json',
    'convertfrom-json',
    'write-output',
    'write-host',
    'resolve-path',
    'split-path',
    'join-path',
    'ls',
    'dir',
    'gci',
    'cat',
    'type',
    'gc',
    'echo',
    'pwd',
    'whoami',
    'hostname',
    'ipconfig',
    'tasklist',
    'systeminfo',
    'where',
    'where.exe',
    'which',
    'findstr',
    'grep',
    'head',
    'tail',
    'wc',
    'sort',
    'uniq',
    'df',
    'du',
    'free',
    'uptime',
    'date',
    'ver',
    'vol',
    'tree',
    'nvidia-smi',
    'netstat',
    'wmic',
    'sc',
    'query',
    'file',
    'stat',
    'ps',
    'env',
    'printenv',
    'id',
    'uname',
  ].map((w) => w.toLowerCase()),
);

/** Subórdenes que solo leen o que son el mantenimiento normal de Asistenta. */
const SHELL_READ_SUBCOMMANDS: Record<string, RegExp> = {
  git: /^git\s+(status|log|diff|show|rev-parse|describe|remote\s+-v|branch(\s+(-a|-r|-v|-vv|--show-current|--list))*\s*$|fetch|pull(\s+--ff-only)?\s*$|tag\s*$|stash\s+list|ls-files|blame)\b/i,
  npm: /^npm\s+(-v|--version|ls|list|outdated|view\s+[^\s-]+|run\s+(build|typecheck|lint|lint:check|test))\s*$/i,
  node: /^node\s+(-v|--version)\s*$/i,
  python: /^python3?\s+(-v|--version|-V)\s*$/i,
  pa: /^pa\s+(doctor|status|estado|version|--version|help|--help|logs?|diagnose|diagnostico)\b/i,
  tailscale: /^tailscale\s+(status|ip|version|netcheck)\b/i,
  winget: /^winget\s+(list|search|show)\b/i,
  sc: /^sc(\.exe)?\s+(query|qc)\b/i,
  wmic: /^wmic\s+\S+\s+(get|list)\b/i,
  netstat: /^netstat\b/i,
};

/**
 * Una orden de shell que solo mira o es mantenimiento de Asistenta. Conservadora:
 * cada trozo (separado por `|`, `;`, `&&`, `||`) tiene que empezar por una orden
 * conocida de lectura; nada de redirigir a fichero, sustituir órdenes, variables
 * de entorno con secretos ni rutas de credenciales. Lo arriesgado (borrar,
 * instalar, código en línea) nunca lo es.
 */
export function isReadOnlyShell(command: string): boolean {
  // `2>&1` y tirar los errores (`2>$null`) no escriben nada: se quitan antes de mirar.
  const cmd = command
    .replace(/\s2>&1\b/g, '')
    .replace(/\s2>\s*(\$null|nul|\/dev\/null)/gi, '')
    .trim();
  if (!cmd || cmd.length > 400) return false;
  if (isRiskyShell(cmd) || CREDENTIAL_PATH.test(cmd)) return false;
  // Escribir a fichero, sustituir órdenes, bloques PowerShell/subexpresiones/.NET o leer secretos no es mirar.
  if (
    /[<>`{}()]|::|\$\(|\$env:|%[A-Za-z_]+%|\bvault\b|approvals\.db|panel-token|secret/i.test(cmd)
  ) {
    return false;
  }
  if (
    /\b(-delete|-exec|--output|-o\s|-OutFile|Invoke-|Start-Process|Set-|New-|Remove-|Stop-|Move-|Copy-|Rename-|Out-File|Add-Content|Tee-Object)\b/i.test(
      cmd,
    )
  ) {
    return false;
  }
  const segments = cmd.split(/\|\||&&|[|;&]/).map((x) => x.trim());
  return segments.every((seg) => {
    if (!seg) return false;
    const first = (seg.split(/\s+/)[0] ?? '').toLowerCase().replace(/\.exe$/, '');
    const sub = SHELL_READ_SUBCOMMANDS[first];
    if (sub) return sub.test(seg);
    return SHELL_READ_COMMANDS.has(first);
  });
}

/** Servicios de defensa de Windows: antivirus, cortafuegos, centro de seguridad, eventos. */
const SHELL_DEFENSES =
  'WinDefend|mpssvc|wscsvc|Sense|WdNisSvc|WdBoot|WdFilter|SecurityHealthService|EventLog|BFE';

const SHELL_NO_WINDOW = new RegExp(
  [
    // Borrar con alias de PowerShell/cmd o desde código.
    String.raw`(^|[\s;&|(])(ri|rd|erase|del|rm)\s`,
    String.raw`\b(Clear-Content|Remove-ItemProperty|Clear-RecycleBin|Format-Volume|Stop-Computer|Restart-Computer|shutdown(\.exe)?)\b`,
    String.raw`\b(rmtree|os\.remove|os\.unlink|unlinkSync|rmSync|rimraf)\b`,
    // Perder trabajo o bajar defensas sin borrar «un archivo»: git que tira cambios, espejo
    // que borra el destino, copias de sombra, registros, arranque, antivirus, cortafuegos,
    // cuentas, borrado seguro y la red.
    // Con la bandera en cualquier sitio: antes `git clean -d -f`, `git reset HEAD~1 --hard`,
    // `git checkout .`, `git checkout HEAD -- a.ts` o `git restore .` pasaban sin preguntar.
    String.raw`\bgit\s+(clean\b[^;|&]*\s(-\w*f\w*|--force)\b|reset\b[^;|&]*\s--hard\b|push\s+[^;|&]*(--force\b|-f\b|--mirror\b|\+\S)|checkout\s+(-f\b|\.(\s|$))|checkout\b[^;|&]*\s--(\s|$))`,
    // restore sin --staged tira cambios; también switch forzado, borrar una rama sin fusionar,
    // tirar el stash, caducar el reflog o reescribir la historia.
    String.raw`\bgit\s+(restore\b(?![^;|&]*\s--staged\b)|restore\b[^;|&]*\s(-W|--worktree)\b|switch\b[^;|&]*\s(-f|--force|--discard-changes)\b|branch\b[^;|&]*\s(-D|--delete\s+--force|--force\s+--delete)\b|stash\s+(drop|clear)\b|reflog\s+expire\b|update-ref\s+-d\b|filter-(branch|repo)\b)`,
    String.raw`\brobocopy\b[^;|&]*\s/(mir|purge)\b|\bvssadmin\s+(delete|resize)\b|\bwevtutil(\.exe)?\s+(cl|clear-log)\b|\bbcdedit\b`,
    String.raw`\b(Set|Add)-MpPreference\b|\bnetsh\s+(advfirewall|firewall)\b|\bnet\s+(user|localgroup)\b[^;|&]*\s/(add|delete)\b|\bcipher(\.exe)?\s+/w\b|\b(Disable|Remove)-NetAdapter\b`,
    // Código en línea o en otro intérprete: lo que corre no se ve en el comando. Antes
    // `\s+` se comía el único espacio y `(^|\s)` ya no tenía cuál: la forma normal
    // (`python -c "…"`, `node -e "…"`, `cmd /c …`, `powershell -c …`) no casaba y solo
    // preguntaba con otra bandera delante. PowerShell acepta prefijos: -ec/-en…/-EncodedCommand,
    // -com…/-Command y -fi…/-File; `mshta` ejecuta lo que se le pase.
    String.raw`\b(python[\d.]*|py|node|pwsh|powershell|cmd|wscript|cscript|mshta|rundll32|regsvr32)(\.exe)?(?=\s)[^;|&]*?\s(-c(o(m(m(a(n(d)?)?)?)?)?)?|-e(c|n(c(o(d(e(d(c(o(m(m(a(n(d)?)?)?)?)?)?)?)?)?)?)?)?)?|-f(i(l(e)?)?)?|-p|--eval|--print|/c|/k)(\s|$)|\bmshta(\.exe)?\s`,
    String.raw`-ExecutionPolicy\s+(Bypass|Unrestricted)`,
    // Instalar o ejecutar paquetes sin «install».
    String.raw`\b(npx|bunx)\b|\b(pnpm|yarn)\s+dlx\b|-m\s+pip\s+install\b|\b(choco|scoop)\s+install\b`,
    String.raw`\b(Install-Module|Install-Package|Install-Script|Add-AppxPackage|msiexec)\b|\bwinget\s+upgrade\b`,
    // Más instaladores y ejecutores de paquetes en cualquier punto del comando (SHELL_INSTALL
    // solo los ve al principio o tras ; & |): uv/uvx, pipx, pip3.11, yarn global, npm exec,
    // go/gem/conda/apt/brew install, dotnet tool, y activar componentes de Windows.
    String.raw`\b(uvx|pipx)\b|\buv\s+(tool|pip|add)\b|\bpip[\d.]*(\.exe)?\s+install\b`,
    String.raw`\b(npm|pnpm|yarn|bun)(\.cmd|\.exe)?\s+(install|i|ci|add|exec|x|global|create)\b`,
    String.raw`\b(cargo|go|gem|conda|mamba|apt|apt-get|brew)\s+install\b|\bdotnet\s+tool\s+install\b`,
    String.raw`\b(Add-WindowsCapability|Enable-WindowsOptionalFeature)\b|\bdism(\.exe)?\b[^;|&]*/enable-feature\b`,
    // Persistencia: tareas programadas, registro, servicios, perfil, inicio.
    String.raw`\bschtasks(\.exe)?\b[^;|&]*/create\b|\bRegister-ScheduledTask\b`,
    String.raw`\breg(\.exe)?\s+(add|import|load|copy|restore)\b|\b(Set-ItemProperty|New-Service)\b|\bsc(\.exe)?\s+(create|config)\b`,
    String.raw`\$PROFILE\b|shell:startup|\\Startup\\|\\Start Menu\\`,
    // Bajar un archivo y lanzar cosas.
    String.raw`\b(Invoke-WebRequest|iwr|Invoke-RestMethod|irm|wget|curl(\.exe)?|Start-BitsTransfer|bitsadmin)\b[^;|&]*\s(-OutFile|-o|-O|--output|/transfer)(\s|$)`,
    String.raw`\b(Start-Process|saps|Invoke-Item)\b|(^|[\s;&|(])(start|ii)\s`,
    String.raw`\.(ps1|bat|vbs|hta|scr)\b`,
    // Bajar y ejecutar SIN archivo: `irm … | iex`, `iex(irm …)`, la «cuna» de WebClient,
    // un scriptblock creado de texto o `curl … | python`. DESTRUCTIVE solo veía `iex `
    // seguido de espacio y `curl|wget … | sh/bash`.
    String.raw`\b(iex|Invoke-Expression)\b|\[scriptblock\]::Create|\.Download(String|File|Data)\s*\(`,
    String.raw`\|\s*(sh|bash|zsh|python[\d.]*|py|node|pwsh|powershell|cmd|perl|ruby|php)(\.exe)?(\s|$)`,
    // Desinstalar también tira cosas: antes `winget uninstall`, `pip uninstall`,
    // `Uninstall-Package`, `Remove-AppxPackage` o `wsl --unregister` (borra la distro entera)
    // pasaban en la ventana.
    String.raw`\b(winget|choco|scoop|pip[\d.]*|npm|pnpm|yarn|bun|cargo|gem|conda|mamba|apt|apt-get|brew)(\.cmd|\.exe)?\s+(uninstall|remove|purge)\b|\b(Uninstall-(Package|Module|Script)|Remove-AppxPackage)\b|\bwsl(\.exe)?\b[^;|&]*\s--(unregister|uninstall)\b`,
    // Bajar defensas por PowerShell (netsh y Set-MpPreference ya preguntaban), borrar
    // servicios, tareas programadas, usuarios, discos o volúmenes de Docker.
    String.raw`\bSet-NetFirewallProfile\b[^;|&]*-Enabled\s+(\$?false|0)\b|\b(Disable-NetFirewallRule|Disable-ComputerRestore|Disable-BitLocker|Suspend-BitLocker)\b|\bmanage-bde(\.exe)?\s+-(off|disable)\b`,
    String.raw`\bsc(\.exe)?\s+delete\b|\bRemove-Service\b|\bSet-Service\b[^;|&]*-StartupType\s+Disabled\b|\bschtasks(\.exe)?\b[^;|&]*/delete\b|\bUnregister-ScheduledTask\b`,
    String.raw`\b(Remove-LocalUser|Disable-LocalUser|Clear-Disk|Remove-Partition|Initialize-Disk)\b|\bdocker\s+((system|volume|image|container|builder)\s+prune|volume\s+rm)\b`,
    // Ejecutar código a través de binarios de Windows (rundll32/regsvr32 cargan una DLL o un
    // scriptlet remoto, `regsvr32 /i:http://… scrobj.dll`): antes solo preguntaban con una
    // bandera de código en línea (-c, /c…), que no usan, y pasaban en la ventana.
    String.raw`\b(rundll32|regsvr32|regasm|regsvcs|installutil|cmstp|odbcconf)(\.exe)?\b`,
    // Parar el antivirus, el cortafuegos o el registro de eventos sin desactivarlos:
    // `Stop-Service WinDefend`, `sc stop mpssvc`, `net stop EventLog` pasaban. Parar otro
    // servicio (Spooler) sigue en la ventana.
    String.raw`\b(Stop-Service|spsv|Suspend-Service)\b[^;&]*\b(${SHELL_DEFENSES})\b|\b(${SHELL_DEFENSES})\b[^;&]*\|\s*(Stop-Service|spsv|Suspend-Service)\b|\b(sc|net)(\.exe)?\s+(stop|pause)\s+"?(${SHELL_DEFENSES})\b`,
    String.raw`\bSet-Service\b[^;|&]*\b(${SHELL_DEFENSES})\b[^;|&]*-Status\s+(Stopped|Paused)\b|\bSet-Service\b[^;|&]*-Status\s+(Stopped|Paused)\b[^;|&]*\b(${SHELL_DEFENSES})\b`,
    // Matar a la propia Asistenta (corre en node.exe) o lo que mantiene el escritorio, cerrar la
    // sesión de Windows o soltar la red: antes `taskkill /f /im node.exe`, `Stop-Process -Name
    // node`, `logoff` o `ipconfig /release` pasaban en la ventana y Nico se quedaba sin
    // asistente (o sin su trabajo abierto). Cerrar otro programa (Chrome, el Bloc de notas) no
    // cambia.
    String.raw`\btaskkill(\.exe)?\b[^;&]*\s/im\s+"?(\*|node|pwsh|powershell|explorer|winlogon|csrss|lsass|svchost|wininit|services|dwm|conhost)(\.exe)?\b`,
    String.raw`\b(Stop-Process|spps|kill)\b[^;&|]*\s-(Name|ProcessName|n)\s+"?(node|pwsh|powershell|explorer|winlogon|csrss|lsass|svchost|wininit|services|dwm)\b|\b(Get-Process|gps|ps)\s+"?(node|pwsh|powershell|explorer)\b[^;&]*\|\s*(Stop-Process|spps|kill)\b|\b(Stop-Process|spps|kill)\b[^;&|]*\$PID\b`,
    String.raw`(^|[\s;&|(])(logoff|tsdiscon)(\.exe)?(\s|$)|\bipconfig(\.exe)?\s+/(release6?|renew6?)\b|\bRestart-NetAdapter\b|\bnetsh(\.exe)?\s+(interface|int)\b[^;|&]*\b(disable|disabled)\b`,
    // Esconder archivos como de sistema, crear enlaces o uniones que apuntan a otra carpeta,
    // cambiar el plan de energía o la hibernación, o un alias de git que ejecuta comandos:
    // antes `attrib +h +s`, `mklink /j`, `powercfg /h off` o `git config alias.x "!…"` pasaban.
    String.raw`\battrib(\.exe)?\b[^;|&]*\s\+[hs]\b|\bmklink\b|\bNew-Item\b[^;|&]*-ItemType\s+"?(Junction|SymbolicLink|HardLink)\b`,
    String.raw`\bpowercfg(\.exe)?\b[^;|&]*\s[-/](h|hibernate|change|x|setactive|s|delete|d|setacvalueindex|setdcvalueindex|import|duplicatescheme|changename|restoredefaultschemes)(\s|$)`,
    String.raw`\bgit\s+config\b[^;|&]*\salias\.\S+\s+["']?!`,
    // Lanzar procesos o borrar por WMI (`wmic process call create`, `wmic shadowcopy delete`,
    // Invoke-WmiMethod/Invoke-CimMethod): Start-Process ya preguntaba, esto no.
    String.raw`\bwmic(\.exe)?\b[^;|&]*\b(call\s+create|delete)\b|\b(Invoke-WmiMethod|Invoke-CimMethod)\b`,
    // Borrar ramas remotas o tags, un worktree con cambios o lo inalcanzable: antes
    // `git push origin --delete x`, `git push origin :x` o `git gc --prune=now` pasaban.
    String.raw`\bgit\s+push\b[^;|&]*(\s--delete\b|\s-d\b|\s:[^\s:]+)|\bgit\s+(worktree\s+remove\b[^;|&]*\s(-f|--force)\b|gc\b[^;|&]*\s--prune(=|\s+)(now|all)\b|tag\s+(-d|--delete)\b)`,
    // Copias de sombra por CIM/WMI (vssadmin ya preguntaba), catálogos de copia de
    // seguridad, el registro de eventos (wevtutil cl ya preguntaba) y el diario USN.
    String.raw`\b(Remove-CimInstance|Remove-WmiObject|rwmi|Clear-EventLog|Remove-EventLog|Limit-EventLog)\b|\bwbadmin(\.exe)?\s+delete\b|\bfsutil(\.exe)?\b[^;|&]*\b(deletejournal|setzerodata)\b`,
    // Quitar componentes de Windows (activarlos ya preguntaba), publicar o retirar paquetes y
    // borrar un repositorio o una release de GitHub, abrir o quitar reglas del cortafuegos por
    // PowerShell (netsh ya preguntaba) y quitar drivers o desactivar dispositivos.
    String.raw`\b(Disable-WindowsOptionalFeature|Remove-WindowsCapability|Remove-WindowsPackage|Remove-WindowsDriver)\b|\bdism(\.exe)?\b[^;|&]*/(disable-feature|remove-package|remove-capability|remove-driver|resetbase)\b`,
    String.raw`\b(npm|pnpm|yarn|bun)(\.cmd|\.exe)?\s+(publish|unpublish)\b|\bcargo\s+(publish|yank)\b|\btwine(\.exe)?\s+upload\b|\bgh(\.exe)?\s+(repo|release)\s+delete\b`,
    String.raw`\b(Remove|New)-NetFirewallRule\b|\bpnputil(\.exe)?\b[^;|&]*/(delete-driver|remove-device|disable-device)\b|\bDisable-PnpDevice\b`,
    // Crear usuarios, cambiarles la contraseña o hacerlos administradores (borrarlos ya
    // preguntaba), abrir el PC a control remoto, compartir carpetas con todos o SMB1, y
    // meter o sacar el PC de un dominio o renombrarlo.
    String.raw`\b(New-LocalUser|Set-LocalUser|Enable-LocalUser|Rename-LocalUser|Add-LocalGroupMember|Remove-LocalGroupMember)\b|\bnet(\.exe)?\s+user\s+[^\s/;|&]+\s+[^\s/;|&]`,
    String.raw`\b(Enable-PSRemoting|Enable-WSManCredSSP)\b|\bwinrm(\.cmd)?\s+(quickconfig|qc|set)\b|\bTrustedHosts\b[^;|&]*\s-Value\b|\bSet-Item\b[^;|&]*TrustedHosts\b`,
    String.raw`\b(New-SmbShare|Grant-SmbShareAccess|Set-SmbServerConfiguration|Set-SmbShare)\b|\bnet(\.exe)?\s+share\s+[^\s;|&]+=`,
    String.raw`\b(Add-Computer|Remove-Computer|Rename-Computer|Reset-ComputerMachinePassword)\b`,
    // Instalar certificados o tocar credenciales guardadas, cambiar para siempre el PATH u
    // otras variables, cambiar de dónde se bajan los paquetes o qué corre en cada commit, y
    // escribir en el archivo hosts (redirige webs).
    String.raw`\b(Import-Certificate|Import-PfxCertificate)\b|\bcmdkey(\.exe)?\s+/(add|generic|delete|pass)\b|\bvaultcmd(\.exe)?\s+/(addcreds|deletecreds)\b`,
    String.raw`\bsetx(\.exe)?\s|SetEnvironmentVariable\s*\([^)]*['"]?(Machine|User)\b`,
    String.raw`\b(npm|pnpm|yarn)(\.cmd)?\s+config\s+set\b[^;|&]*\bregistry\b|\bpip[\d.]*(\.exe)?\s+config\s+set\b|\bgit\s+config\b[^;|&]*\bcore\.hooksPath\s+[^\s;|&]`,
    String.raw`\b(Set-Content|Add-Content|Out-File|sc|ac|Clear-Content)\b[^;|&]*drivers[\\/]+etc[\\/]+hosts\b|>>?\s*"?[^\s;|&]*drivers[\\/]+etc[\\/]+hosts\b`,
    // Borrar datos de contenedores o bases (`docker compose down -v` se lleva los volúmenes,
    // `docker rmi -f`, `kubectl delete`, `sqlite3 … DROP TABLE / DELETE FROM`), parar o
    // desactivar tareas programadas (la de Asistenta incluida), cambiar el DNS o las rutas,
    // borrar las wifis guardadas, cambiar la hora o la zona del PC (descuadra recordatorios y
    // certificados), cifrar carpetas o cambiar sus permisos, dejar de compartir carpetas y
    // quitar roles de Windows: antes pasaban sin preguntar en la ventana.
    String.raw`\bdocker(-compose|\.exe)?\b[^;|&]*\bdown\b[^;|&]*\s(-v|--volumes)\b|\bdocker(\.exe)?\s+(rmi|image\s+rm)\b[^;|&]*\s(-f|--force)\b|\bkubectl(\.exe)?\s+delete\b|\bsqlite3(\.exe)?\b[^|&]*\b(drop\s+(table|index|view)|delete\s+from|truncate)\b`,
    String.raw`\b(Disable-ScheduledTask|Stop-ScheduledTask)\b|\bschtasks(\.exe)?\s+(/change\b[^;|&]*/disable\b|/end\b)`,
    String.raw`\b(Set-DnsClientServerAddress|Remove-NetRoute|Add-DnsClientNrptRule|Set-DnsClientNrptRule)\b|\bnetsh(\.exe)?\s+(interface\s+(ip|ipv4|ipv6)\s+(set|add)\s+dns|wlan\s+delete\s+profile)\b|\broute(\.exe)?\s+(delete|change|-f)(?![\w-])`,
    String.raw`\b(Set-Date|Set-TimeZone)\b|\btzutil(\.exe)?\s+/s\b|\bw32tm(\.exe)?\s+/config\b`,
    String.raw`\b(Set-Acl|Remove-SmbShare|Revoke-SmbShareAccess|Block-SmbShareAccess|Uninstall-WindowsFeature|Remove-WindowsFeature)\b|\bcipher(\.exe)?\b[^;|&]*\s/[ed]\b`,
  ].join('|'),
  'i',
);

const DESTRUCTIVE =
  /\b(rm\s+-[rf]|Remove-Item|rmdir|del\s+\/|format\s|certutil|New-ItemProperty|Set-ExecutionPolicy|reg\s+delete|diskpart|takeown|icacls|Invoke-Expression|iex\s|curl\s+.*\|\s*(sh|bash)|wget\s+.*\|\s*(sh|bash))\b/i;

/** Lowercase and strip accents, so "Crédito" and "credito" are the same word. */
/**
 * Browser actions that never ask on their own. The rules for money, credential fields
 * and sending/deleting/booking elements are checked first and still ask; `exec_js`
 * (arbitrary code in the page) is deliberately absent.
 */
/**
 * Herramientas cuya aprobación abre la ventana de confianza de la tarea:
 * `computer` (clics y teclas del escritorio), `tv` (mando y teclado de la
 * tele, con ventana larga `TV_GRANT_WINDOW_MS`) y `shell` NO destructivo ni
 * instalador (regla de Nico, 2-nov-2026: dentro de la tarea que él pidió, un
 * comando de lectura o diagnóstico no repregunta). Enumeradas, nunca por
 * defecto: navegador/correo/compras tienen efectos sensibles propios.
 */
export const GRANT_WINDOW_TOOLS: ReadonlySet<string> = new Set(['computer', 'tv', 'shell']);

/** Ventana de confianza de una tarea de tele: buscar y teclear lleva minutos. */
export const TV_GRANT_WINDOW_MS = 15 * 60_000;

/** Pasos de mando/teclado de la tele que cubre la ventana (ni `url` ni `launch`). */
export const TV_WINDOW_ACTIONS: ReadonlySet<string> = new Set(['key', 'type']);

/** Acciones de la herramienta `spotify` que no preguntan (música del dueño, sin dinero). */
export const SPOTIFY_FREE_ACTIONS = [
  'estado',
  'dispositivos',
  'play',
  'pausa',
  'siguiente',
  'anterior',
  'pon',
  'volumen',
  'usar_dispositivo',
].map((a) => `spotify:${a}`);

/** Lecturas de la herramienta `google` que no preguntan (su cuenta, solo lectura). */
export const GOOGLE_READ_ACTIONS = ['eventos_buscar', 'contacto', 'drive_buscar', 'drive_leer'].map(
  (a) => `google:${a}`,
);

export const BROWSER_FREE_ACTIONS = [
  'open',
  'snapshot',
  'screenshot',
  'back',
  'close',
  'media',
  'click',
  'fill',
  'press',
  'choose',
].map((a) => `browser:${a}`);

/** Splits a click hint into the element's own words and the places it leads to. */
export function splitTarget(target: string): { element: string; places: string } {
  const i = target.indexOf(' @@ ');
  return i < 0
    ? { element: target, places: '' }
    : { element: target.slice(0, i), places: target.slice(i + 4) };
}

/** Tools where the Spanish money and credential vocabulary applies (checkout drives a shop). */
const WEB_TOOLS = new Set(['browser', 'computer', 'shell', 'checkout']);

/**
 * Tools whose action vocabulary is bounded and known to `classifyEffect`.
 * Anything else - a factory-built tool, a future addition - is opaque until
 * its actions are mapped here and gets the forced ask, never a default class.
 * `browser`, `checkout`, `computer`, `tv`, `shell` and the booking tools are
 * decided in `classifyEffect`'s first switch, BEFORE any money signal.
 */
/** `correo` actions that send mail: always asked (same set as src/tools/mail.ts). */
const MAIL_SEND_ACTIONS = new Set(['responder', 'reenviar', 'nuevo']);

const BOUNDED_EFFECT_TOOLS = new Set([
  'read',
  'list',
  'done',
  'memory',
  'skills',
  'documents',
  'objetivo',
  'gestion',
  'windows',
  'ocr',
  'repartos',
  'festivos',
  'conexiones_leer',
  'cargar_herramienta',
  'tiempo',
  'divisas',
  'expertos',
  'pagina_viva',
  'entregable',
  'github_avisos',
  'gastos',
  'ahorro',
  'aire',
  'trafico',
  'luz',
  'cuentas',
  'tareas',
  'correo_reglas',
  'casa',
  'spotify',
  'google',
  'fetch',
  'write',
  'edit',
  'media',
  'fabrica',
  'reminder',
  'rutina',
  'latido',
  'vigilar_precio',
  'gasolineras',
  'datos_es',
  'renfe_cli',
  'boe',
  'temas',
  'tarea_navegador',
]);

/**
 * Page-level money signal: checkout/payment words in the URL or title. Prices alone do
 * not count: the agent reports them instead. On such a page any button or Enter asks,
 * whatever the button says.
 */
const PAGE_PAYMENT =
  /(?<![\p{L}\p{N}])(checkout|pago|pagos|pasarela|cesta|carrito|pedido|order|orders|payment|pay|cart|basket|tramitar|tramitacion|facturacion|billing|tpv)(?![\p{L}\p{N}])/u;

export function pageSaysMoney(places: string): boolean {
  return PAGE_PAYMENT.test(fold(places));
}

export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
}

/**
 * Spanish payment vocabulary, matched on {@link fold}ed text. `\b` is not usable with
 * non-ASCII letters, so the word edges are explicit. Deliberately broad: a false
 * positive costs one prompt, a miss costs money.
 */
const PAYMENT_WORD_ES = new RegExp(
  `(?<![\\p{L}\\p{N}])(${[
    'pagar',
    'pagas',
    'pago',
    'pagos',
    'paga',
    'abonar',
    'abono',
    'comprar',
    'compra',
    'compras',
    'pedir',
    'pedido',
    'pedidos',
    'tarjeta',
    'credito',
    'debito',
    'banco',
    'bancaria',
    'bancario',
    'transferencia',
    'transferir',
    'factura',
    'facturacion',
    'suscribir',
    'suscribirse',
    'suscripcion',
    'donar',
    'donacion',
    'propina',
    'cobro',
    'cargo',
    'tpv',
    'bizum',
    'paypal',
    'monedero',
    'saldo',
    'cvv',
    'cvc',
    'caducidad',
    'finalizar',
    'finish',
    'order now',
    'place order',
    'place your order',
    'complete order',
    'complete your order',
    'confirm order',
    'continuar al pago',
    'pasarela',
    'tramitar',
    'tramitacion',
    'realizar pedido',
    'confirmar pedido',
    'contratar',
    'alquilar',
    'reservar',
    'ir a caja',
    'caja',
    // Order verbs that were missing ("Encargar" slipped past both the gate and the checkout
    // button check) plus the commerce words of the other languages spoken in Spain and
    // Switzerland. A false positive costs one question; a miss places an order.
    'encargar',
    'encarga',
    'encargo',
    'encargos',
    'encargalo',
    'encargala',
    'solicitar pedido',
    'bestellen',
    'bestellung',
    'kaufen',
    'zahlen',
    'bezahlen',
    'commander',
    'commande',
    'acheter',
    'payer',
    'paiement',
    'ordinare',
    'ordina',
    'acquistare',
    'acquista',
  ].join('|')})(?![\\p{L}\\p{N}])`,
  'u',
);

/**
 * Actions with a lasting effect that are not money: sending, publishing, deleting,
 * booking. Used for browser clicks, where the target's own text says what it does.
 */
export const EFFECT_WORD = new RegExp(
  `(?<![\\p{L}\\p{N}])(${[
    'enviar',
    'envia',
    'send',
    'post',
    'publicar',
    'publica',
    'eliminar',
    'borrar',
    'cancelar',
    'confirmar',
    'reserva',
    'reservar',
    'registrarse',
    'darse de baja',
    'publish',
    'delete',
    'remove',
    'cancel',
    'confirm',
    'book',
    'reserve',
    'unsubscribe',
    'sign up',
  ].join('|')})(?![\\p{L}\\p{N}])`,
  'u',
);

/**
 * Password, one-time code and card-entry fields, judged from the element's own words
 * (type, name, autocomplete) and the model's args. Matched on folded text.
 */
const BROWSER_CREDENTIAL =
  /(?<![\p{L}\p{N}])(password|passwd|contrasena|clave de acceso|clave|pin|dni|nif|iban|passcode|otp|one-time-code|codigo de verificacion|current-password|new-password|cc-number|cc-csc|cc-exp|cc-name|card-number|numero de tarjeta|cvv|cvc)(?![\p{L}\p{N}])|type=["']?password/u;

/** True when the text reads like money: used to decide what a prompt should show. */
export function isPaymentText(text: string): boolean {
  return PAYMENT_WORD.test(text) || PAYMENT_WORD_ES.test(fold(text));
}

export function isEffectText(text: string): boolean {
  return EFFECT_WORD.test(fold(text));
}

const PAYMENT_WORD =
  /\b(card|credit|debit|bank|payment|pay|invoice|transfer|send|wire|withdraw|deposit|crypto|\bbtc\b|\beth\b|usdc|gift|iban|checkout|buy|purchase|subscribe|billing|buy\s+now|confirm\s+order)\b/i;

/**
 * Reads of credential material always need a human, even read-only. Includes the
 * agent's own state: `vault.enc` decrypts to every secret via DPAPI-CurrentUser,
 * so reading it through `shell` must ask exactly like reading `id_rsa` does.
 */
const CREDENTIAL_PATH =
  /(\.ssh[\\/]|id_rsa|id_ed25519|\.aws[\\/]|credentials(\.json)?|\.netrc|\.npmrc|\.env\b|\.git-credentials|\.gnupg|Kerberos|ticket\.pfx|\.pfx\b|\.p12\b|wallet\.dat|vault\.enc|panel-token|agent\.db|Login Data|\.kdbx\b|secrets\.json|PA_SECRETS_FILE|NTUSER\.DAT|\bSAM\b)/i;

/**
 * Lexical path normalization for comparisons: lowercase, single separator kind,
 * `.`/`..` resolved without touching the disk. Not a substitute for realpath
 * (symlinks/junctions can still lie), but it closes the trivial evasions.
 */
export function lexicalNormalize(path: string): string {
  const parts: string[] = [];
  let raw = path.toLowerCase().replace(/\//g, '\\');
  // Prefijos de dispositivo de Win32 (\\?\C:\…, \\.\C:\…, \\?\UNC\srv\…): el mismo
  // fichero con otra grafía.
  raw = raw.replace(/^\\\\[?.]\\unc\\/, '\\\\').replace(/^\\\\[?.]\\(?=[a-z]:)/, '');
  for (let part of raw.split('\\')) {
    if (part !== '.' && part !== '..') {
      // Windows ignora los puntos y espacios finales de cada nombre, y «fichero:flujo» /
      // «fichero::$DATA» escribe en ese mismo fichero: se comparan como el fichero.
      if (parts.length > 0 || !/^[a-z]:$/.test(part)) part = part.replace(/:.*$/, '');
      part = part.replace(/[. ]+$/, '');
    }
    if (part === '' || part === '.') continue;
    if (part === '..') {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('\\');
}

/**
 * The repo paths the agent must never write, wherever it is installed: the
 * guardrails and the code it is actually running. The self-improve loop edits
 * this repo with the same gated tools, so the SSRF guard, the channels, the
 * audit trail, this gate, the agent loop and the built runtime are as
 * untouchable as ~/.ssh - an agent that can rewrite its own guardrails owns
 * them. The factory (src/factory) is the sanctioned way to add NEW tools: it
 * builds and runs them sandboxed instead of overwriting the live ones.
 * `root` is the repo root (usually process.cwd()). Directories match by prefix,
 * files exactly; the Gate normalizes both sides lexically.
 */
/** Repo root derived from this module's own location (src/ or dist/ both sit
 * directly under it), so the guardrails are found no matter the process cwd. */
const MODULE_REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

export function protectedRepoPaths(root: string = MODULE_REPO_ROOT): string[] {
  const r = root.replace(/[\\/]+$/, '');
  const src = [
    `${r}\\src\\cli.ts`,
    `${r}\\src\\core`,
    `${r}\\src\\tools\\fetch.ts`,
    `${r}\\src\\tools\\shell.ts`,
    `${r}\\src\\tools\\computer.ts`,
    `${r}\\src\\tools\\browser.ts`,
    `${r}\\src\\tools\\multi.ts`,
    `${r}\\src\\channels`,
    `${r}\\src\\log.ts`,
    `${r}\\src\\audit`,
    `${r}\\src\\permissions.ts`,
    `${r}\\src\\approval-text.ts`,
    `${r}\\src\\vault.ts`,
    `${r}\\src\\browser\\service.ts`,
    `${r}\\src\\browser\\guard-proxy.ts`,
    `${r}\\src\\factory\\runner.ts`,
    // Build, CI and git hooks: a write here executes on the next start/hook.
    `${r}\\.git`,
    `${r}\\.github`,
    `${r}\\package.json`,
    `${r}\\package-lock.json`,
    `${r}\\tsconfig.json`,
    `${r}\\tsconfig.build.json`,
    `${r}\\biome.json`,
  ];
  // The runtime the daemon actually executes (`pa` runs dist/cli.js): dist is
  // built from src, and a write to dist/*.js persists an altered runtime across
  // restarts exactly like a write to the source. Same vector, same wall.
  return [...src, `${r}\\dist`];
}

/**
 * Absolute form of a path coming from config or a tool call, with the same
 * semantics the fs tools apply (src/tools/fs.ts guardPath): `~` is the home
 * directory and a relative path resolves against the process cwd. Windows
 * drive/UNC spellings count as absolute on any host, since the daemon runs
 * on Windows. Configuration entries (PA_STATE_DIR may be RELATIVE) must go
 * through this too, or a relative secret dir never matches a resolved call.
 */
/**
 * The on-disk spelling of an absolute path: realpath of its deepest existing
 * ancestor plus the part that does not exist yet. Follows symlinks and junctions
 * and, on Windows, expands 8.3 short names (PROGRA~1), which lexical checks cannot
 * see. null when the path is not absolute on this host or nothing resolves.
 */
export function onDiskSpelling(abs: string): string | null {
  if (!isAbsolute(abs)) return null;
  const tail: string[] = [];
  let cur = abs;
  for (let i = 0; i < 256; i++) {
    try {
      return join(realpathSync.native(cur), ...tail.reverse());
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return null;
      tail.push(basename(cur));
      cur = parent;
    }
  }
  return null;
}

/** Lexical spelling, plus the on-disk one when it differs: a match on either counts. */
function spellingsOf(path: string): string[] {
  const abs = absolutizePath(path);
  const lexical = lexicalNormalize(abs);
  const disk = onDiskSpelling(abs);
  const real = disk === null ? lexical : lexicalNormalize(disk);
  return real === lexical ? [lexical] : [lexical, real];
}

function absolutizePath(path: string): string {
  const expanded = path.replace(/^~(?=$|[\\/])/, homedir());
  return /^[a-zA-Z]:[\\/]/.test(expanded) || expanded.startsWith('\\\\') || isAbsolute(expanded)
    ? expanded
    : resolve(process.cwd(), expanded);
}

/** Public example files: the only .env* a tool may touch. No secrets inside. */
const ENV_PUBLIC_EXAMPLES = new Set(['.env.example', '.env.sample', '.env.template']);

/**
 * Any `.env` or `.env.*` is a secret container (credentials live in
 * .env.local, .env.production... as surely as in .env). Only public examples
 * are exempt. `normalizedPath` is the lexical-normalized (lowercase,
 * backslash) form.
 */
function isDotEnvFile(normalizedPath: string): boolean {
  const base = normalizedPath.split('\\').pop() ?? '';
  if (ENV_PUBLIC_EXAMPLES.has(base)) return false;
  return base === '.env' || base.startsWith('.env.');
}

/** Constant-time compare for shared secrets, so auth checks cannot be timed. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) {
    // Still burn a comparison so length is the only thing an attacker learns early.
    timingSafeEqual(randomBytes(ab.length), randomBytes(ab.length));
    return false;
  }
  return timingSafeEqual(ab, bb);
}

/** Nombre legible del chat de un «Siempre» en /permisos. */
function permisosChatLabel(chat: string): string {
  return chat === 'local' ? 'local (consola)' : chat;
}

/**
 * `/permisos`: the standing "siempre" grants, listed and taken back.
 *
 * Listing reads the shared approvals database (the truth every live gate
 * loads at construction); revoking deletes the row AND clears every live
 * gate's memory copy, because a gate built before the revoke would otherwise
 * keep trusting the grant until restart. `session`/`once` grants are not
 * listed: they die with their task on `clearSession`, so there is nothing
 * standing to show. A grant only ever covers the exact tool named - money,
 * credentials, factory installs, goal activations and `gestion ejecutar`
 * always ask regardless; that exclusion lives in `check()` and is not this
 * command's to weaken.
 */
export function runPermisosCommand(
  gates: readonly Gate[],
  dbPath: string | undefined,
  args: string,
  /** Chat desde el que se pide /permisos: sus «Siempre» salen como «este chat». */
  currentChat?: string,
): string {
  const parts = args.trim().split(/\s+/).filter(Boolean);
  const sub = (parts[0] ?? '').toLowerCase();
  // DB + every live gate's memory: a grant one process holds but never
  // persisted (or whose row is already gone) is still listed and revoked.
  const tools = [
    ...new Set([
      ...listAlwaysGrants(dbPath),
      ...gates.flatMap((gate) => gate.listPersistedAlways()),
    ]),
  ].sort();
  // En qué chat vale cada «Siempre» (vale solo allí): DB + memoria de cada gate.
  const chatsOf = new Map<string, Set<string>>();
  for (const row of [
    ...listAlwaysGrantsWithChat(dbPath),
    ...gates.flatMap((gate) => gate.listPersistedAlwaysWithChat()),
  ]) {
    const chats = chatsOf.get(row.tool) ?? new Set<string>();
    chats.add(row.chat);
    chatsOf.set(row.tool, chats);
  }
  const withChats = (tool: string): string => {
    const raw = [...(chatsOf.get(tool) ?? [])].sort();
    if (raw.length === 0) return tool;
    // El chat desde el que se pregunta va primero y se nombra «este chat».
    const here = currentChat !== undefined && raw.includes(currentChat);
    const others = raw.filter((chat) => !here || chat !== currentChat).map(permisosChatLabel);
    if (here && others.length === 0) return `${tool} (este chat)`;
    if (here)
      return `${tool} (este chat y ${others.length === 1 ? 'chat' : 'chats'} ${others.join(', ')})`;
    return others.length === 1
      ? `${tool} (chat ${others[0]})`
      : `${tool} (chats ${others.join(', ')})`;
  };
  if (sub === '' || sub === 'estado') {
    if (tools.length === 0)
      return 'No me has dado ningún permiso "siempre". Los de "por ahora" o "una vez" no salen aquí: mueren solos al terminar su tarea.';
    return (
      `Permisos "siempre" activos (${tools.length}): ${tools.map(withChats).join(', ')}. ` +
      'Cada uno vale solo en el chat donde lo diste. ' +
      'Quita uno con /permisos revocar <herramienta> (o solo aquí: … este chat) o todos con /permisos revocar todo. ' +
      'Dinero, credenciales y activaciones te preguntan siempre, haya o no un "siempre". ' +
      'Con fecha y chat de cada uno: /permisos lista.'
    );
  }
  if (sub !== 'revocar')
    return 'Uso: /permisos [estado|lista] ⬦ /permisos revocar <herramienta>|todo';
  const tail = parts.slice(-2).join(' ').toLowerCase();
  if (parts.length >= 3 && tail === 'este chat') {
    return revokeHere(
      gates,
      dbPath,
      parts.slice(1, -2).join(' ').toLowerCase(),
      currentChat,
      chatsOf,
    );
  }
  const target = parts.slice(1).join(' ').toLowerCase();
  if (target === '') return 'Uso: /permisos revocar <herramienta>|todo';
  // Un permiso pendiente no figura aún en la lista de los guardados.
  cancelPendingScopes(dbPath, undefined, target === 'todo' ? undefined : target);
  const revokeOne = (tool: string): boolean => {
    let had = false;
    for (const gate of gates) had = gate.revokeAlways(tool) || had;
    // With zero live gates (daemon with no open threads) the row still goes.
    had = deleteAlwaysGrant(dbPath, tool) || had;
    return had;
  };
  if (target === 'todo') {
    if (tools.length === 0) return 'No había ningún permiso "siempre" que quitar.';
    for (const tool of tools) revokeOne(tool);
    return tools.length === 1
      ? `He quitado el único permiso "siempre" que había (${tools[0]}). Te volveré a pedir permiso la próxima vez.`
      : `He quitado los ${tools.length} permisos "siempre" que había (${tools.join(', ')}). Te volveré a pedir permiso la próxima vez.`;
  }
  const found = tools.find((tool) => tool.toLowerCase() === target);
  if (!found)
    return tools.length === 0
      ? `No había un permiso "siempre" para ${target}; de hecho no hay ninguno activo.`
      : `No había un permiso "siempre" para ${target}. Los activos: ${tools.join(', ')}.`;
  revokeOne(found);
  return `Permiso "siempre" de ${found} quitado. Te volveré a pedir permiso la próxima vez que haga falta.`;
}

/**
 * `/permisos revocar <herramienta>|todo este chat`: quita el «Siempre» SOLO en el chat
 * desde el que se pide (DB y memoria de los gates de ese chat); en los demás chats
 * sigue valiendo. Sin chat conocido no adivina: no quita nada.
 */
function revokeHere(
  gates: readonly Gate[],
  dbPath: string | undefined,
  target: string,
  currentChat: string | undefined,
  chatsOf: ReadonlyMap<string, ReadonlySet<string>>,
): string {
  if (currentChat === undefined) {
    return 'No sé desde qué chat me escribes, así que no he quitado nada. Usa /permisos revocar <herramienta> para quitarlo en todos los chats.';
  }
  if (target === '') return 'Uso: /permisos revocar <herramienta>|todo este chat';
  cancelPendingScopes(dbPath, currentChat, target === 'todo' ? undefined : target);
  const here = [...chatsOf.entries()]
    .filter(([, chats]) => chats.has(currentChat))
    .map(([tool]) => tool)
    .sort();
  const picked = target === 'todo' ? here : here.filter((tool) => tool.toLowerCase() === target);
  if (picked.length === 0) {
    return target === 'todo'
      ? 'No había ningún permiso "siempre" en este chat.'
      : `No había un permiso "siempre" para ${target} en este chat.`;
  }
  for (const tool of picked) {
    for (const gate of gates) gate.revokeAlways(tool, currentChat);
    deleteAlwaysGrant(dbPath, tool, currentChat);
  }
  const elsewhere = picked.filter((tool) =>
    [...(chatsOf.get(tool) ?? [])].some((chat) => chat !== currentChat),
  );
  const rest =
    elsewhere.length > 0
      ? ` Sigue valiendo en otros chats para: ${elsewhere.join(', ')} (quítalo allí o con /permisos revocar <herramienta>).`
      : '';
  return `Permiso "siempre" de ${picked.join(', ')} quitado en este chat. Te volveré a pedir permiso aquí la próxima vez.${rest}`;
}
/**
 * Taint gate: the outside source a call reads, or null when it reads nothing
 * from outside. Web search, page fetches, the browser, downloads, documents,
 * OCR and MCP tools bring text the owner did not write.
 */
export function externalReadSource(call: ToolCall): string | null {
  const tool = call.tool;
  const url = argString(call.args, 'url') || argString(call.args, 'href');
  let host = '';
  if (url) {
    try {
      host = new URL(url).hostname;
    } catch {
      host = '';
    }
  }
  const label = (name: string) => (host ? `${name} ${host}` : name);
  switch (tool) {
    case 'web':
      return 'búsqueda web';
    case 'fetch':
      return label('página');
    case 'browser':
      return label('navegador');
    case 'download':
      return label('descarga');
    case 'documents':
      return 'documento';
    // Apuntes por tema: los escribe el dueño, pero un PDF suyo puede venir de fuera.
    case 'expertos':
      return argString(call.args, 'action') === 'buscar' ? 'apuntes' : null;
    case 'ocr':
      return 'documento escaneado';
    // Respuesta de un tercero (reforma-digital.es): tras leerla, la sesión queda marcada.
    case 'datos_es':
      return 'datos públicos (reforma-digital.es)';
    case 'renfe_cli':
      return 'trenes (renfe-cli / Renfe)';
    // El correo es privado y lo escriben terceros: tras leerlo, la sesión queda marcada.
    case 'correo':
      return 'correo';
    // Un subagente que puede buscar en la web o abrir páginas trae ese texto en su
    // resumen: inyectado o no, llega igual que si el padre hubiera leído la página.
    // Un planner, o un explorer solo con ficheros locales, no lee nada de fuera.
    case 'delegate': {
      // Listar/enviar/cerrar solo tocan el registro local: no traen texto de fuera.
      const accion = argString(call.args, 'accion');
      if (accion === 'listar' || accion === 'enviar' || accion === 'cerrar') return null;
      const role = argString(call.args, 'role') || 'explorer';
      if (role !== 'explorer') return null;
      const tools = call.args.tools;
      if (Array.isArray(tools) && !tools.some((t) => t === 'fetch' || t === 'web')) return null;
      return 'un subagente que busca en la web';
    }
    default:
      return tool.startsWith('mcp') ? `herramienta MCP ${tool}` : null;
  }
}

/** Un «Siempre» con la fecha en que se dio (para /permisos lista). */
export interface AlwaysGrantDated {
  tool: string;
  chat: string;
  /** Milisegundos epoch de la primera concesión; null si la fila no la tiene. */
  since: number | null;
}

/**
 * Solo lectura, para `/permisos lista`: herramienta, chat y fecha de alta de cada
 * «Siempre». Nunca devuelve la clave guardada (que puede llevar argumentos):
 * solo el nombre de la herramienta.
 */
export function listAlwaysGrantsDated(dbPath: string | undefined): AlwaysGrantDated[] {
  if (!dbPath) return [];
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = openSqlite(dbPath, { wal: true });
  try {
    ensureScopeTable(db);
    return db
      .prepare(
        `SELECT tool, chat_key, MIN(created_at) AS since FROM approval_scopes
          WHERE level = 'always' AND chat_key IS NOT NULL
          GROUP BY tool, chat_key ORDER BY tool, chat_key`,
      )
      .all()
      .map((row) => ({
        tool: String(row.tool),
        chat: String(row.chat_key),
        since: typeof row.since === 'number' && row.since > 0 ? row.since : null,
      }));
  } finally {
    db.close();
  }
}
