import { Bot, type Context, GrammyError, HttpError, InlineKeyboard, InputFile } from 'grammy';
import { UPDATE_CALLBACK_PREFIX } from '../autoupdate-boton.js';
import { BoundedMap } from '../bounded-map.js';
import { COMPRA_CALLBACK_PREFIX } from '../compra.js';
import { CONEXIONES_CALLBACK_PREFIX } from '../conexiones/panel.js';
import { FUNCIONES_CALLBACK_PREFIX } from '../funciones.js';
import { log, redact } from '../log.js';
import { sliceSafe } from '../text.js';
import {
  isTooOldButtonError,
  STALE_TV_BUTTON_NOTICE,
  tvButtonMaybeStale,
} from '../tv/stale-order.js';
import { TelegramClock } from '../tv/telegram-clock.js';
import { TV_CALLBACK_PREFIX } from '../tv/tv-chat-command.js';
import { Mutex, withTimeout } from '../utils.js';
import {
  cleanForTelegram,
  FENCE_LINE,
  stripMarks,
  stripVoicePrefix,
  telegramHtml,
} from './formatters.js';
import { TELEGRAM_COMMANDS } from './telegram-commands.js';
import { sharedKindText } from './telegram-compartido.js';
import { SentTexts } from './telegram-enviados.js';
import {
  addedEmojis,
  isThumbsUp,
  REACTION_LOG_MSG,
  REACTION_NEGATIVE_LOG_MSG,
  reactionMood,
  reactionText,
} from './telegram-reacciones.js';
import {
  choiceText,
  QUICK_REPLY_DONE,
  QUICK_REPLY_PREFIX,
  quickReplyText,
} from './telegram-respuestas.js';
import { SendLanes, type SendPriority, TelegramQueueDeadlineError } from './telegram-send-lanes.js';
import {
  bindMoreButtons,
  COMMAND_CALLBACK_PREFIX,
  commandFromCallback,
  MORE_CALLBACK_PREFIX,
  MORE_GONE,
  STALE_BUTTON,
  takeFullReply,
  takeMoreToken,
  telegramLinkArgs,
} from './telegram-shared.js';
import { videoToHear, withVideoMark } from './telegram-video.js';
import type { ChannelAdapter, ChannelAudio, ChannelHandlers, Inbound, Outbound } from './types.js';

// Lo que no necesita grammY vive en telegram-shared.ts (cli.ts lo usa sin cargar grammY).
export {
  COMMAND_CALLBACK_PREFIX,
  cacheFullReply,
  commandButton,
  commandFromCallback,
  isMoreRequest,
  MORE_BUTTON_LABEL,
  MORE_CALLBACK_PREFIX,
  moreButton,
  STALE_BUTTON,
  TELEGRAM_BOT_DOWNLOAD_LIMIT_BYTES,
  takeFullReply,
  tooBigForBotDownload,
} from './telegram-shared.js';

/**
 * Telegram adapter.
 *
 * Telegram is the primary channel on purpose. It is the only major messenger with
 * a first-class bot platform: no business verification, free, and its UI primitives
 * (inline buttons, ephemeral group messages, editable drafts) map directly onto the
 * approval flow this agent needs. WhatsApp's Business Platform terms have prohibited
 * general-purpose AI assistants since January 2026, and unofficial clients get
 * accounts banned, so it is not worth the risk here.
 *
 * Long polling only: no public URL and no webhook, so the daemon is not reachable
 * from the network at all.
 *
 * Privacy is the allowlist, full stop. Telegram has no "private bot" switch — any
 * account that finds the username can message it — so the adapter refuses everyone
 * whose numeric id is not listed. Those ids are attested by Telegram's servers on
 * every update and cannot be forged through the Bot API, which is what makes an
 * allowlist sufficient here without a second ceremony.
 */
export interface TelegramOptions {
  token: string;
  /** Telegram numeric user ids allowed to talk to the agent. */
  allowedUserIds: number[];
  /** Telegram numeric user id of the owner, the only one allowed to resolve approvals. */
  ownerUserId?: number;
  account?: string;
  /** How long an approval stays answerable. */
  approvalTtlMs?: number;
  /**
   * A los cuántos ms sin respuesta se recuerda una aprobación (respondiendo al mensaje de
   * los botones, que vuelve a sonar en el móvil). Por defecto 3 min si la aprobación dura
   * 4 min o más; 0 = nunca.
   */
  approvalNudgeMs?: number;
  /**
   * Fichero donde se guardan las respuestas recientes del bot, para que una reacción
   * (👎, 🤔) a una de ellas funcione también tras reiniciar. Sin él, solo en memoria.
   */
  sentTextsFile?: string;
}

/**
 * How wide one human approval is. Mirrors `ApprovalScope` in permissions.ts — the
 * channel only reports what the human picked with the buttons, the gate is the
 * one that applies it — so the two unions must stay identical.
 */
export type ApprovalScope = 'once' | 'session' | 'always';

/** The human's answer to one approval prompt, with the scope they chose. */
export interface ApprovalChoice {
  approved: boolean;
  scope: ApprovalScope;
}

/** Estado de un borrador ya publicado: el mensaje que se edita y lo último aplicado. */
interface DraftState {
  chatId: number;
  messageId: string;
  text: string;
  /** null hasta la primera edición, para no frenar la primera versión del borrador. */
  lastEditAt: number | null;
  /** Topic del borrador, para mandar ahí el resto de una respuesta final larga. */
  threadId?: number;
}

/**
 * Minimum spacing between outbound call STARTS to the same chat.
 *
 * The documented guidance is "in a single chat, avoid sending more than one message
 * per second", with short bursts tolerated. 1100ms keeps a steady stream just inside
 * the safe side of that. It used to be one global gate held for the whole call, so a
 * 120s video upload froze approvals in every chat; now SendLanes spaces starts per
 * chat (plus a small global spacing) and lets a slow upload run beside an answer.
 */
const MIN_GAP_MS = 1_100;
/** Un envío no puede reintentarse para siempre: un endpoint muerto congelaría todos los chats. */
const SEND_MAX_ATTEMPTS = 4;
const SEND_MAX_TOTAL_MS = 90_000;
/** Upper bound for stop(): grammY's final getUpdates has no timeout of its own. */
const STOP_MAX_MS = 10_000;

/**
 * Cadencia por defecto del borrador. Editar más a menudo que esto multiplica las
 * llamadas a la Bot API sin que el ojo humano llegue a leer las versiones intermedias.
 */
const DRAFT_MIN_INTERVAL_MS = 1_200;

/**
 * Lo que queda escrito cuando una aprobación caduca sin respuesta. Antes era solo
 * «Caducada»: no decía qué pasó con la petición ni qué hacer. Mismo tono que los demás
 * avisos de botones («Este botón ya no sirve. …»).
 */
export const APPROVAL_EXPIRED_TEXT =
  '⌛ Solicitud caducada: no se ha hecho nada. Si aún lo quieres, pídemelo otra vez.';

/** Cuándo se recuerda una aprobación sin respuesta (si dura 4 min o más). */
export const APPROVAL_NUDGE_DEFAULT_MS = 180_000;

/** El recordatorio de una aprobación que sigue esperando (va como respuesta a la pregunta). */
export function approvalNudgeText(minutesLeft: number): string {
  return `⏳ Sigo esperando tu respuesta a esto: pulsa ✅ o ❌ arriba. Si no, en ${minutesLeft} min caduca y no hago nada.`;
}

/** Lo que queda del recordatorio si Telegram no deja borrarlo tras cerrarse la pregunta. */
export const APPROVAL_NUDGE_CLOSED_TEXT = '⏳ Ya no hace falta: esa pregunta está cerrada.';

/** Clave de espaciado para llamadas sin chat conocido: se espacian entre sí, sin frenar a los demás. */
const GLOBAL_KEY = 'global';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });
}

function describeError(err: unknown): string {
  if (err instanceof GrammyError) return `${err.error_code} ${err.description}`;
  if (err instanceof HttpError) return `http transport error: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}

/**
 * How long to wait before retrying a failed send, or null when retrying cannot help.
 *
 * A 4xx from Telegram is permanent (bad chat id, thread not found, message too old)
 * and retrying it just burns the rate budget and delays the error. A 429 carries an
 * explicit `retry_after` that must be obeyed exactly, without adding slack of our
 * own. Everything else is transient.
 */
export function backoffFor(err: unknown, attempt: number): number | null {
  // Un envío que quizá ya llegó no se repite: Telegram no tiene forma de evitar el
  // duplicado, y un mismo mensaje dos veces confunde más que un aviso en el log.
  if (err instanceof TelegramQueueDeadlineError || sendMayHaveArrived(err)) return null;
  if (err instanceof GrammyError) {
    if (err.error_code === 429) {
      const retryAfter = (err as { parameters?: { retry_after?: number } }).parameters?.retry_after;
      return Math.max(1_000, (retryAfter ?? 1) * 1_000);
    }
    if (err.error_code >= 400 && err.error_code < 500) return null;
    return Math.min(30_000, 2 ** attempt * 1_000);
  }
  if (err instanceof HttpError) return Math.min(30_000, 2 ** attempt * 1_000);
  // Timeouts and socket resets are the documented failure mode of long polling over
  // laptop wifi, so they get a couple of cheap retries before giving up.
  return attempt < 3 ? Math.min(5_000, 2 ** attempt * 500) : null;
}

/**
 * Errores de red de ANTES de que la petición salga del PC (sin conexión, sin DNS,
 * conexión rechazada): a Telegram no llegó nada y reintentar es seguro.
 */
const NOT_SENT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/**
 * Llamadas que crean un mensaje nuevo en el chat. Repetirlas tras un fallo dudoso
 * puede dejarlo DOS veces; editar, borrar o «escribiendo…» se pueden repetir sin daño.
 */
const SEND_METHOD = /\b(?:send(?!ChatAction\b)[A-Z][A-Za-z]*|copyMessages?|forwardMessages?)\b/;

/**
 * ¿Pudo llegar a Telegram un envío que falló? Idea tomada de POKI (reescrita): un
 * envío sin respuesta no es un envío fallido, es un envío de resultado desconocido.
 *
 * - Telegram contestó (GrammyError): el resultado se sabe, así que `false`.
 * - No es un envío (edición, borrado, «escribiendo…»): `false`, repetirlo no duplica.
 * - Fallo de conexión antes de enviar (lista de arriba, o la llamada `connect`/DNS):
 *   `false`, no salió nada.
 * - Lo demás (se agotó la espera, se cortó la conexión a medias): `true`. La
 *   petición pudo leerse y perderse solo la respuesta.
 *
 * El método se lee del propio error: `withTimeout` lo nombra («sendMessage timed
 * out») y grammY también («Network request for 'sendMessage' failed!»).
 */
export function sendMayHaveArrived(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return SEND_METHOD.test(message) && !sendDefinitelyFailed(err);
}

/** Solo un rechazo explícito o un fallo anterior al envío descartan la entrega. */
export function sendDefinitelyFailed(err: unknown): boolean {
  if (err instanceof GrammyError || err instanceof TelegramQueueDeadlineError) return true;
  if (!err || typeof err !== 'object') return false;
  const holder = err as { error?: unknown; cause?: unknown };
  const cause = (holder.error ?? holder.cause ?? err) as
    | { code?: unknown; erroredSysCall?: unknown; syscall?: unknown }
    | undefined;
  if (cause && typeof cause === 'object') {
    if (typeof cause.code === 'string' && NOT_SENT_CODES.has(cause.code)) return true;
    const call = cause.erroredSysCall ?? cause.syscall;
    if (call === 'connect' || call === 'getaddrinfo') return true;
  }
  return false;
}

/** Cuánto más se espera la respuesta de un envío que superó su tiempo, antes de darlo por dudoso. */
const SEND_LATE_GRACE_MS = 30_000;

/** Espera `promise` como mucho `ms`; nunca lanza. */
async function settleWithin<T>(
  promise: Promise<T>,
  ms: number,
): Promise<{ state: 'ok'; value: T } | { state: 'error'; error: unknown } | { state: 'pending' }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<{ state: 'pending' }>((resolve) => {
    timer = setTimeout(() => resolve({ state: 'pending' }), Math.max(0, ms));
    timer.unref?.();
  });
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ state: 'ok' as const, value }),
        (error: unknown) => ({ state: 'error' as const, error }),
      ),
      pending,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Los dos 400 que una edición de borrador debe tolerar.
 *
 * "message is not modified" solo significa que el texto ya era ese; "message can't
 * be edited" aparece cuando el mensaje es demasiado antiguo o ya no admite edición.
 * Ninguno justifica perder el turno ni reintentar: el borrador es una mejora visual.
 */
function isDraftEditRefusal(err: unknown): boolean {
  if (!(err instanceof GrammyError) || err.error_code !== 400) return false;
  return /message is not modified|message can(?:not|'t| not) be edited/i.test(err.description);
}

export class TelegramChannel implements ChannelAdapter {
  readonly name = 'telegram';
  readonly account: string;

  readonly #bot: Bot;
  readonly #options: Required<
    Omit<TelegramOptions, 'account' | 'sentTextsFile' | 'ownerUserId'>
  > & {
    ownerUserId?: number;
  };
  /** Approval id -> resolver, so an inline button can answer it. */
  readonly #approvals = new Map<
    string,
    {
      resolve: (choice: ApprovalChoice) => void;
      expires: number;
      chatId: string;
      askScope: boolean;
    }
  >();
  /**
   * `chatId:messageId` -> approval id, SOLO de las preguntas que admiten 👍 (thumbOk).
   * Una compra o un correo que firma el dueño nunca entran aquí: ahí el 👍 no
   * aprueba y hace falta el botón, como siempre.
   */
  readonly #approvalByMessage = new Map<string, string>();
  /**
   * 👍 del dueño que llegó ANTES de registrarse la pregunta: el mensaje ya se ve
   * en su móvil mientras el envío aún no ha vuelto a este proceso, y reaccionar
   * en ese instante perdía la aprobación (la pregunta caducaba sin contestar).
   * `chatId:messageId` -> instante; al registrarse una pregunta thumbOk sobre
   * ese mensaje dentro de la ventana, el 👍 cuenta. Ids de Telegram no se
   * reutilizan en un chat, así que no puede aprobar otra pregunta.
   */
  readonly #earlyThumbs = new Map<string, number>();
  #handlers: ChannelHandlers | null = null;
  #ready = false;
  /** Reconnect state: a terminal polling failure retries with backoff. */
  #stopped = false;
  #pollingDown = false;
  #retryMs = 5_000;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Health evidence: a getUpdates completed since the last (re)start. */
  #pollingConfirmed = false;
  /** Inicio de la última conexión (arranque o reconexión): ver #onTvPress. */
  #pollStartedAt: number | undefined;
  /** Hora de Telegram medida con el sondeo: las órdenes a la tele no dependen del reloj del PC. */
  readonly #clock = new TelegramClock();
  #healthProbeInstalled = false;
  /**
   * Carriles de envío (telegram-send-lanes.ts): prioridad alta/normal/media,
   * espaciado de arranques por chat y cooldown global ante un 429 con su
   * `retry_after` exacto. La puerta se suelta al arrancar la llamada, no al
   * terminar: una subida lenta ya no congela aprobaciones ni respuestas.
   */
  readonly #sendLanes = new SendLanes({
    perChatGapMs: MIN_GAP_MS,
    retryAfterMs: (err) =>
      err instanceof GrammyError && err.error_code === 429 ? backoffFor(err, 0) : null,
  });
  /** Borradores vivos por chat y tema: `chatId:threadId`. */
  readonly #drafts = new Map<string, DraftState>();
  /** Serializa las comprobaciones y transiciones del borrador (no las llamadas API). */
  readonly #draftGate = new Mutex();

  constructor(options: TelegramOptions) {
    this.account = options.account ?? 'main';
    this.#options = {
      token: options.token,
      allowedUserIds: options.allowedUserIds,
      ownerUserId: options.ownerUserId,
      approvalTtlMs: options.approvalTtlMs ?? 300_000,
      approvalNudgeMs:
        options.approvalNudgeMs ??
        ((options.approvalTtlMs ?? 300_000) >= 240_000 ? APPROVAL_NUDGE_DEFAULT_MS : 0),
    };
    this.#bot = new Bot(this.#options.token);
    this.#sentTexts = new SentTexts(300, options.sentTextsFile);
  }

  /** Nombre devuelto por Telegram tras inicializar el bot; nunca abre otra consulta. */
  get publicUsername(): string | null {
    return !this.#stopped && this.#bot.isInited() ? (this.#bot.botInfo.username ?? null) : null;
  }

  /** Texto de las respuestas recientes, para citar la que recibe una reacción (en disco). */
  readonly #sentTexts: SentTexts;
  /** Respuestas que ya abrieron un turno por una reacción: una vez por mensaje. */
  readonly #reactedTurns = new BoundedMap<string, true>(300);

  /** Mensaje con el texto completo de «📖 Ver todo» → mensaje recortado del que salió. */
  readonly #replyAliases = new Map<string, string>();

  #aliasReply(chatId: string, messageId: string, target: string): void {
    this.#replyAliases.set(`${chatId}:${messageId}`, target);
    while (this.#replyAliases.size > 200) {
      const oldest = this.#replyAliases.keys().next();
      if (oldest.done) break;
      this.#replyAliases.delete(oldest.value);
    }
  }

  #resolveReply(chatId: string, messageId: string): string {
    return this.#replyAliases.get(`${chatId}:${messageId}`) ?? messageId;
  }

  /** Quita el teclado inline de un mensaje propio; un fallo (ya editado, borrado) no importa. */
  #clearKeyboard(chatId: number, messageId: number): void {
    void this.#throttled(() =>
      withTimeout(
        this.#bot.api.editMessageReplyMarkup(chatId, messageId, {
          reply_markup: { inline_keyboard: [] },
        }),
        20_000,
        'editMessageReplyMarkup timed out',
      ),
    ).catch(() => {});
  }

  #reportPosition(chatId: string, userId: number, loc: unknown, live: boolean): void {
    const handlers = this.#handlers;
    const l = loc as { latitude?: unknown; longitude?: unknown } | undefined;
    const latitude = Number(l?.latitude);
    const longitude = Number(l?.longitude);
    if (!handlers?.onLocationUpdate || !Number.isFinite(latitude) || !Number.isFinite(longitude))
      return;
    void Promise.resolve(
      handlers.onLocationUpdate({
        channel: this.name,
        chatId,
        userId: String(userId),
        latitude,
        longitude,
        live,
      }),
    ).catch((err: unknown) => {
      handlers.log('warn', 'location update failed', { error: String(err) });
    });
  }

  #dropOpenQuickReply(chatId: string, onlyMessageId?: number): void {
    const open = this.#openQuickReplies.get(chatId);
    if (open === undefined) return;
    if (onlyMessageId !== undefined && onlyMessageId !== open) return;
    this.#openQuickReplies.delete(chatId);
    // Pulsado: el propio botón ya deja «✓ …»; no se borra aquí.
    if (onlyMessageId === undefined) this.#clearKeyboard(Number(chatId), open);
  }

  isReady(): boolean {
    return this.#ready;
  }

  async start(handlers: ChannelHandlers): Promise<void> {
    this.#handlers = handlers;
    const bot = this.#bot;

    bot.catch((err) => {
      handlers.log('error', 'grammy error', { message: err.message });
    });

    bot.on('message', (ctx) => this.#onMessage(ctx));
    bot.on('edited_message', (ctx) => this.#onEdited(ctx));
    bot.on('callback_query:data', (ctx) => this.#onCallback(ctx));
    bot.on('message_reaction', (ctx) => this.#onReaction(ctx));

    // Command menu in the Telegram UI, so the useful commands are discoverable
    // without remembering them. Telegram caps this at 100 and orders as given.
    void configureCommandMenu(this.#bot.api);

    // A terminal polling failure used to be the end: one log line and the
    // channel stayed dead until a daemon restart, with no word to the user
    // (audit, line 120). Now it reconnects on its own with backoff and says
    // so once per outage, like the wake listener does.
    this.#stopped = false;
    // grammY's onStart fires after init/deleteWebhook and BEFORE the first
    // getUpdates (bot.js: onStart, then the loop), so it proves setup, NOT
    // polling: a terminal 409 happens after it. The health signal is a
    // completed getUpdates — an empty batch counts — observed through an API
    // transformer. Only that marks the channel ready, resets the backoff and
    // reports a recovery; a 409 loop escalates 5s -> 5min with a single
    // outage notice and zero false recoveries (auditor, #153 ronda 1).
    if (!this.#healthProbeInstalled) {
      this.#healthProbeInstalled = true;
      bot.api.config.use(async (prev, method, payload, signal) => {
        // The transformer sees the RAW response: grammY throws the GrammyError
        // AFTER the transformers, in ApiClient.callApi (client.js:92-97). A
        // completed 409 arrives here as { ok: false, ... }, so health demands
        // ok === true AND a real batch — never just "no throw" (auditor #153
        // ronda 2).
        const result = await prev(method, payload, signal);
        if (method === 'getUpdates' && result.ok === true && Array.isArray(result.result)) {
          this.#clock.observe(result.result, (payload as { limit?: number } | undefined)?.limit);
        }
        if (
          method === 'getUpdates' &&
          result.ok === true &&
          Array.isArray(result.result) &&
          !this.#stopped &&
          !this.#pollingConfirmed
        ) {
          this.#pollingConfirmed = true;
          this.#ready = true;
          this.#retryMs = 5_000;
          const wasDown = this.#pollingDown;
          this.#pollingDown = false;
          this.#handlers?.log('info', 'telegram polling healthy', {});
          if (wasDown) void this.#handlers?.onPollingRecovered?.('telegram');
        }
        return result;
      });
    }
    const poll = async (): Promise<void> => {
      this.#pollingConfirmed = false;
      this.#pollStartedAt = Date.now();
      this.#clock.reset();
      try {
        await bot.start({
          // Sin lista explícita Telegram no manda las reacciones (message_reaction está
          // fuera de las actualizaciones por defecto). Son las que este canal escucha.
          allowed_updates: TELEGRAM_ALLOWED_UPDATES,
          onStart: (me) => {
            // A late onStart after stop() must not resurrect the channel.
            if (this.#stopped) return;
            handlers.log('info', 'telegram connected', { username: me.username, id: me.id });
          },
        });
        // A resolve means polling ended. If it was our own stop() there is
        // nothing to do; otherwise the channel just died quietly, which is
        // exactly what the retry loop exists for.
        if (this.#stopped) return;
        this.#ready = false;
        const message = 'polling ended without a stop call';
        handlers.log('error', 'telegram polling stopped', { message });
        this.#scheduleRetry(handlers, poll, message);
      } catch (err: unknown) {
        if (this.#stopped) return;
        this.#ready = false;
        const message = err instanceof Error ? err.message : String(err);
        handlers.log('error', 'telegram polling stopped', { message });
        this.#scheduleRetry(handlers, poll, message);
      }
    };
    void poll();
  }

  /**
   * One reconnect notice per outage (the failure repeats until fixed, so the
   * message would too), then backoff 5s -> 5min cap. stop() cancels a pending
   * retry through #stopped + #retryTimer.
   */
  #scheduleRetry(handlers: ChannelHandlers, poll: () => Promise<void>, message: string): void {
    if (this.#stopped) return;
    if (!this.#pollingDown) {
      this.#pollingDown = true;
      void handlers.onPollingLost?.('telegram', message);
    }
    const wait = this.#retryMs;
    this.#retryMs = Math.min(this.#retryMs * 2, 300_000);
    handlers.log('info', 'telegram reconnect scheduled', { inMs: wait });
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      void poll();
    }, wait);
  }

  /**
   * grammY's polling loop awaits each middleware. Waiting here for an application
   * handler (e.g. /reintentar) can deadlock: its turn waits for offerApproval,
   * while polling cannot read the callback until that very turn completes.
   * Deliver synchronously up to the handler's first await, but let the daemon's
   * per-thread turn queues own its completion. Only application work is detached:
   * inbound parsing, callback authorisation and UI acknowledgements stay awaited.
   */
  #deliverInbound(handlers: ChannelHandlers, inbound: Inbound): void {
    void (async () => {
      await handlers.onMessage(inbound);
    })().catch((error: unknown) => {
      handlers.log('error', 'telegram update failed', {
        kind: 'message',
        error: describeError(error),
      });
    });
  }

  async #onMessage(ctx: Context): Promise<void> {
    const handlers = this.#handlers;
    if (!handlers) return;
    const msg = ctx.message;
    const user = ctx.from;
    if (!msg || !user) return;

    const text = (msg.text ?? msg.caption ?? '').trim();

    const isGroup = ctx.chat?.type !== 'private';

    if (!this.#options.allowedUserIds.includes(user.id)) {
      handlers.log('warn', 'unauthorised sender', { userId: user.id, username: user.username });
      // En un grupo, contestar a cada mensaje de cada miembro no permitido llenaba
      // el chat de «Este asistente es privado.» y gastaba el cupo de envíos. Allí
      // se calla; el aviso solo va por privado.
      if (!isGroup) await ctx.reply('Este asistente es privado.').catch(() => {});
      return;
    }

    // «👍» a secas citando una pregunta de aprobación pendiente: lo mismo que
    // reaccionar con 👍 («sí, hazlo», una sola vez). Sin abrir turno.
    const repliedTo = (msg as { reply_to_message?: { message_id?: number } }).reply_to_message
      ?.message_id;
    if (
      !isGroup &&
      this.#canApprove(user.id) &&
      repliedTo !== undefined &&
      isThumbsUp(text) &&
      this.#tryThumbApprove(String(ctx.chat?.id ?? ''), String(repliedTo))
    ) {
      return;
    }

    // En un grupo, el texto de un álbum (con la mención) puede ir en cualquier foto, no
    // solo en la primera: antes las anteriores a la mención se descartaban y el turno
    // veía una foto de tres. Ahora el álbum se retiene entero y solo sale si alguna de
    // sus piezas va dirigida al bot (ver #flushAlbum).
    const addressed =
      !isGroup ||
      isAddressedToBot(text, msg, ctx.me.username ?? '', ctx.me.id) ||
      this.#continuesHeldSplit(ctx, msg, user.id);
    const groupAlbum = (msg as { media_group_id?: string }).media_group_id;
    if (
      !addressed &&
      !(
        groupAlbum &&
        (this.#albumHeld.has(`${String(ctx.chat?.id ?? '')}:${groupAlbum}`) || isAlbumMedia(msg))
      )
    ) {
      // Groups are read-only by default: the bot only acts when mentioned or
      // replied to. Otherwise every group message would burn a computer-use run,
      // and the reply would leak to members who are not allowlisted.
      handlers.log('debug', 'group message without mention ignored', { chatId: ctx.chat?.id });
      return;
    }

    // Una ubicación en directo es una posición para los avisos al llegar/salir. Un punto
    // compartido (sin directo, o un sitio del mapa) puede no ser donde está Nico: no mueve
    // los avisos, solo sirve para «guarda esto como el gimnasio» (src/llegada.ts).
    if (('location' in msg || 'venue' in msg) && !isGroup) {
      const m = msg as {
        venue?: { location?: unknown };
        location?: { live_period?: unknown };
      };
      const live = !m.venue && typeof m.location?.live_period === 'number';
      this.#reportPosition(
        String(ctx.chat?.id ?? ''),
        user.id,
        m.venue?.location ?? m.location,
        live,
      );
    }
    // Contesta escribiendo: los botones «Sí/No» / «¿A o B?» que quedaban ya no valen.
    this.#dropOpenQuickReply(String(ctx.chat?.id ?? ''));

    // Voice notes are carried through as audio, not transcribed here. Transcription
    // is CPU-bound and slow on first use (the model has to load from disk), and
    // doing it in the message handler would block every other chat behind a
    // multi-second model load. The turn downloads and transcribes it instead.
    const voice = 'voice' in msg ? msg.voice : undefined;
    const audio = 'audio' in msg ? msg.audio : undefined;
    const note = 'video_note' in msg ? msg.video_note : undefined;
    // Audio sent "as a file" arrives as a document: same bytes, so it takes the same
    // road (saved, transcribed, playable on the PC) instead of the document one.
    const asFile = msg.document && isAudioDocument(msg.document) ? msg.document : undefined;
    // Un vídeo normal también se oye (telegram-video.ts): antes solo avisaba «no veo vídeos».
    const heardVideo = (voice ?? audio ?? note ?? asFile) ? null : videoToHear(msg);
    const incomingAudio = voice ?? audio ?? note ?? asFile ?? heardVideo ?? undefined;

    const inbound: Inbound = {
      channel: this.name,
      account: this.account,
      chatId: String(ctx.chat?.id ?? ''),
      threadId: msg.message_thread_id ? String(msg.message_thread_id) : undefined,
      userId: String(user.id),
      displayName: user.username ? `@${user.username}` : user.first_name,
      text,
      authorised: true,
      isGroup,
      ...(isGroup ? withChatTitle(ctx.chat) : {}),
      messageId: String(msg.message_id),
      receivedAt: new Date().toISOString(),
      sentAt: msg.date
        ? new Date(this.#clock.sentAtMs(msg.date, ctx.update?.update_id)).toISOString()
        : undefined,
      replyToMessageId: msg.reply_to_message
        ? this.#resolveReply(String(msg.chat?.id), String(msg.reply_to_message.message_id))
        : undefined,
    };
    // Un reenvío lo escribió otra persona: sin marca, «¿quedamos el jueves?» de un amigo
    // parecía una petición del dueño y un «/…» reenviado se tomaba por comando suyo.
    const forwarded = forwardedLabel(msg);
    // Un código reenviado o en un pie no es una orden directa. No convertirlo en
    // texto corriente para el modelo, un álbum o el historial de audio.
    if ((forwarded || msg.caption !== undefined) && telegramLinkArgs(text) !== null) {
      if (!isGroup) {
        await ctx
          .reply('Para vincular, abre el enlace directamente desde GerarAI > Ajustes > Telegram.')
          .catch(() => {});
      }
      return;
    }
    if (forwarded && inbound.text) inbound.text = `${forwarded}\n${inbound.text}`;
    if (forwarded) inbound.forwardedFrom = forwarded;
    const hidden = hiddenLinks(msg);
    if (hidden.length) inbound.linkUrls = hidden;
    // Un contacto, una encuesta o un sticker con emoji llegan como texto que el asistente
    // entiende (telegram-compartido.ts), en vez del «Aún no sé leer…» de antes.
    const shared = inbound.text ? null : sharedKindText(msg);
    if (shared) inbound.text = forwarded ? `${forwarded}\n${shared}` : shared;
    // Una ubicación o un sitio compartido llega como texto con su enlace de mapa, para
    // poder preguntar «¿qué hay cerca?» o «¿cuánto tardo en llegar?» sin escribir la
    // dirección. El texto de un reenvío ya va marcado arriba; aquí no hay texto propio.
    const located = sharedLocationText(msg);
    if (located && !inbound.text) inbound.text = forwarded ? `${forwarded}\n${located}` : located;
    // No llevar al modelo ni la cita entera de un enlace ni el código seleccionado.
    const original = msg.reply_to_message;
    if (telegramLinkArgs(original?.text ?? original?.caption ?? '') === null) {
      const replyQuote = original ? replyQuoteNote(original, ctx.me?.id) : externalReplyNote(msg);
      if (replyQuote) inbound.replyQuote = replyQuote;
      const quotePart = quotedPartNote(msg);
      if (quotePart) inbound.replyQuotePart = quotePart;
    }

    if (incomingAudio) {
      inbound.audioFileId = incomingAudio.file_id;
      // Telegram reports the real codec on voice and audio, and the transcriber
      // needs it: the bytes of an mp3 attachment decoded as opus give a fluent,
      // wrong transcript, which is worse than saying "I cannot read that format".
      // A video note has no mime type at all and is always ogg/opus.
      const reported = (incomingAudio as { mime_type?: string }).mime_type;
      inbound.audioMimeType = reported ?? 'audio/ogg';
      inbound.audioDurationSeconds =
        'duration' in incomingAudio ? (incomingAudio.duration ?? undefined) : undefined;
      inbound.audioSizeBytes = (incomingAudio as { file_size?: number }).file_size ?? undefined;
      if (!inbound.text) inbound.text = '';
      if (heardVideo) {
        inbound.audioIsVideo = true;
        // En un álbum la marca la pone #flushAlbum, una sola vez (o una por línea oída).
        if (!(msg as { media_group_id?: string }).media_group_id)
          inbound.text = withVideoMark(inbound.text, forwarded ?? undefined);
      }
    }

    if (msg.photo?.length) {
      const best = msg.photo[msg.photo.length - 1];
      // Downloaded lazily inside the turn (see downloadPhoto): doing it here would
      // reorder messages behind a slow download and stall before queueing.
      if (best) inbound.photoFileId = best.file_id;
    }

    if (msg.document && !asFile) {
      // Kept to ids and metadata: the bytes are fetched inside the turn, which
      // is also where the document memory learns whether it can read them.
      inbound.documentFileId = msg.document.file_id;
      inbound.documentMimeType = msg.document.mime_type ?? undefined;
      inbound.documentName = msg.document.file_name ?? undefined;
      inbound.documentSizeBytes = msg.document.file_size ?? undefined;
      if (!inbound.text) inbound.text = '';
    }

    // A command with no text must still reach the handler: `/screen` and `/watch`
    // are handled before the agent exists, and a caption-less photo needs its file
    // id even though there is nothing to say about it.
    // Un sticker, vídeo, ubicación, contacto o encuesta sin texto se perdía en
    // silencio y el usuario esperaba una respuesta que nunca llegaba. Ahora se dice.
    // Un vídeo dentro de un álbum de fotos: antes recibía su propio aviso suelto y
    // las fotos su turno aparte. Ahora se une al álbum, con un solo aviso.
    const albumId = (msg as { media_group_id?: string }).media_group_id;
    if (
      albumId &&
      ('video' in msg || 'animation' in msg) &&
      !inbound.photoFileId &&
      !inbound.audioFileId &&
      !inbound.documentFileId
    ) {
      this.#holdAlbum(`${inbound.chatId}:${albumId}`, inbound, handlers, addressed, (note) =>
        ctx
          .reply(note, {
            message_thread_id: msg.message_thread_id,
            reply_to_message_id: msg.message_id,
          } as never)
          .catch(() => {}),
      );
      return;
    }
    const unsupported = unsupportedKindNote(msg);
    if (
      unsupported &&
      !inbound.text &&
      !inbound.photoFileId &&
      !inbound.audioFileId &&
      !inbound.documentFileId
    ) {
      await ctx
        .reply(unsupported, {
          message_thread_id: msg.message_thread_id,
          reply_to_message_id: msg.message_id,
        } as never)
        .catch(() => {});
      return;
    }
    if (!inbound.text && !inbound.photoFileId && !inbound.audioFileId && !inbound.documentFileId)
      return;
    // Un vídeo o GIF con texto: el texto llega al asistente, pero el vídeo no se
    // ve. Antes se ignoraba sin decirlo y la respuesta parecía hablar del vídeo.
    const unseen = heardVideo ? null : unseenVideoNote(msg);
    if (unseen && inbound.text) {
      await ctx
        .reply(unseen, {
          message_thread_id: msg.message_thread_id,
          reply_to_message_id: msg.message_id,
        } as never)
        .catch(() => {});
    }

    // Un texto que pasa de 4096 caracteres lo parte el propio Telegram en varios
    // mensajes seguidos; antes cada trozo era un turno y el primero contestaba a
    // medio texto. Un texto casi al límite espera un momento a su continuación.
    const key = `${inbound.chatId}:${inbound.threadId ?? ''}:${inbound.userId}`;
    const held = this.#splitHeld.get(key);
    const plain =
      !inbound.photoFileId &&
      !inbound.audioFileId &&
      !inbound.documentFileId &&
      !unseen &&
      !inbound.text.startsWith('/');
    if (held) {
      clearTimeout(held.timer);
      this.#splitHeld.delete(key);
      // Un reenvío largo y tu comentario justo detrás van en un turno, pero el comentario
      // ya no queda bajo la marca «[Mensaje reenviado…]»: antes parecía texto del otro.
      const from = held.inbound.forwardedFrom;
      // Tras tu comentario (ownTail), lo que sigue sin marca es la continuación de tu
      // comentario; un reenvío nuevo ya no se une.
      const same = from === inbound.forwardedFrom && !held.ownTail;
      const ownComment = Boolean(from) && !inbound.forwardedFrom;
      if (plain && (same || ownComment)) {
        const more =
          same && from && inbound.text.startsWith(`${from}\n`)
            ? inbound.text.slice(from.length + 1)
            : inbound.text;
        held.inbound.text =
          ownComment && !held.ownTail
            ? `${held.inbound.text}\n${FORWARDED_END}\n${more}`
            : `${held.inbound.text}\n${more}`;
        // Tu comentario largo también lo parte Telegram: antes salía en el acto y su
        // resto llegaba como otro turno, contestado a medias. Ahora espera igual.
        if (inbound.text.length >= SPLIT_TEXT_MIN_CHARS) {
          this.#holdSplit(key, held.inbound, handlers, ownComment);
          return;
        }
        this.#deliverInbound(handlers, held.inbound);
        return;
      }
      this.#deliverInbound(handlers, held.inbound);
    }
    if (plain && inbound.text.length >= SPLIT_TEXT_MIN_CHARS) {
      this.#holdSplit(key, inbound, handlers);
      return;
    }
    // Un álbum llega como un mensaje por foto con el mismo media_group_id: antes cada
    // foto era un turno y «¿cuál te gusta más?» recibía una respuesta suelta por foto.
    // Igual con varios documentos enviados de una vez: un turno «indexado» por fichero.
    const album = (msg as { media_group_id?: string }).media_group_id;
    // Y con varios audios: antes cada uno era un turno y «¿de qué hablan?» oía solo uno.
    if (album && (inbound.photoFileId || inbound.documentFileId || inbound.audioFileId)) {
      this.#holdAlbum(`${inbound.chatId}:${album}`, inbound, handlers, addressed);
      return;
    }

    this.#deliverInbound(handlers, inbound);
  }

  /** Textos largos a la espera de su continuación (chat:tema:usuario). */
  readonly #splitHeld = new Map<
    string,
    {
      inbound: Inbound;
      timer: ReturnType<typeof setTimeout>;
      /** Ya lleva tu comentario tras un reenvío: lo que sigue es su continuación. */
      ownTail?: boolean;
    }
  >();

  /**
   * En un grupo, Telegram parte un texto largo y solo el primer trozo lleva la
   * mención: la continuación llegaba sin ella y se descartaba. Cuenta como dirigida al
   * bot solo si es texto (sin comando) del MISMO usuario con un texto suyo retenido
   * en este chat y tema; cualquier otro mensaje sin mención se sigue ignorando.
   */
  #continuesHeldSplit(
    ctx: Context,
    msg: { text?: string; message_thread_id?: number },
    userId: number,
  ): boolean {
    if (typeof msg.text !== 'string' || msg.text.trim().startsWith('/')) return false;
    const thread = msg.message_thread_id ? String(msg.message_thread_id) : '';
    return this.#splitHeld.has(`${String(ctx.chat?.id ?? '')}:${thread}:${userId}`);
  }

  #holdSplit(key: string, inbound: Inbound, handlers: ChannelHandlers, ownTail = false): void {
    const timer = setTimeout(() => this.#flushSplit(key, handlers), SPLIT_TEXT_WAIT_MS);
    this.#splitHeld.set(key, { inbound, timer, ownTail });
  }

  #flushSplit(key: string, handlers: ChannelHandlers): void {
    const held = this.#splitHeld.get(key);
    if (!held) return;
    clearTimeout(held.timer);
    this.#splitHeld.delete(key);
    void Promise.resolve(handlers.onMessage(held.inbound)).catch((err: unknown) => {
      handlers.log('error', 'held message failed', { error: String(err) });
    });
  }

  /** Álbumes de fotos a la espera de su última foto (chat:media_group_id). */
  /**
   * Por chat, el último mensaje con botones «Sí/No» o «¿A o B?» aún sin contestar. Si
   * Nico contesta escribiendo (o con una nota de voz), esos botones ya no valen y se
   * quitan: antes seguían ahí y un toque tardío mandaba una respuesta vieja.
   */
  readonly #openQuickReplies = new Map<string, number>();

  readonly #albumHeld = new Map<
    string,
    {
      inbound: Inbound;
      timer: ReturnType<typeof setTimeout>;
      /** Vídeos del álbum (no se ven) y su aviso, que sale una sola vez. */
      videos?: number;
      videoNotice?: (text: string) => Promise<unknown>;
      /** En un grupo: alguna pieza del álbum menciona al bot o le responde. */
      addressed: boolean;
    }
  >();

  /**
   * Junta las fotos (o documentos) de un álbum en el primer mensaje: el resto de
   * ficheros, y el texto si venía en otro. Sale como un solo turno cuando deja de
   * llegar ninguno.
   */
  #holdAlbum(
    key: string,
    inbound: Inbound,
    handlers: ChannelHandlers,
    addressed: boolean,
    videoNotice?: (text: string) => Promise<unknown>,
  ): void {
    const held = this.#albumHeld.get(key);
    const timer = setTimeout(() => this.#flushAlbum(key, handlers), ALBUM_WAIT_MS);
    if (!held) {
      this.#albumHeld.set(key, {
        inbound,
        timer,
        videos: videoNotice ? 1 : 0,
        videoNotice,
        addressed,
      });
      return;
    }
    clearTimeout(held.timer);
    held.timer = timer;
    if (addressed) held.addressed = true;
    if (videoNotice) {
      held.videos = (held.videos ?? 0) + 1;
      held.videoNotice ??= videoNotice;
    }
    const first = held.inbound;
    // Cada pieza con su message_id: responder a la 2.ª foto o al 2.º audio la encuentra.
    first.albumMessageIds = [...(first.albumMessageIds ?? []), inbound.messageId];
    const more = first.albumPhotoFileIds ?? [];
    if (inbound.photoFileId && !first.photoFileId) {
      // El álbum empezó por un vídeo: la primera foto pasa a ser la principal.
      first.photoFileId = inbound.photoFileId;
    } else if (inbound.photoFileId && more.length < ALBUM_MAX_PHOTOS - 1) {
      first.albumPhotoFileIds = [...more, inbound.photoFileId];
    }
    const docs = first.albumDocuments ?? [];
    if (inbound.documentFileId && docs.length < ALBUM_MAX_PHOTOS - 1) {
      first.albumDocuments = [
        ...docs,
        {
          fileId: inbound.documentFileId,
          mimeType: inbound.documentMimeType,
          name: inbound.documentName,
          sizeBytes: inbound.documentSizeBytes,
        },
      ];
    }
    if (inbound.audioFileId && !first.audioFileId) {
      first.audioFileId = inbound.audioFileId;
      first.audioMimeType = inbound.audioMimeType;
      first.audioDurationSeconds = inbound.audioDurationSeconds;
      first.audioSizeBytes = inbound.audioSizeBytes;
      first.audioIsVideo = inbound.audioIsVideo;
    } else if (inbound.audioFileId && (first.albumAudios?.length ?? 0) < ALBUM_MAX_PHOTOS - 1) {
      first.albumAudios = [
        ...(first.albumAudios ?? []),
        {
          fileId: inbound.audioFileId,
          messageId: inbound.messageId,
          mimeType: inbound.audioMimeType,
          durationSeconds: inbound.audioDurationSeconds,
          sizeBytes: inbound.audioSizeBytes,
          ...(inbound.audioIsVideo ? { video: true } : {}),
        },
      ];
    }
    if (inbound.text) first.text = first.text ? `${first.text}\n${inbound.text}` : inbound.text;
  }

  #flushAlbum(key: string, handlers: ChannelHandlers): void {
    const held = this.#albumHeld.get(key);
    if (!held) return;
    clearTimeout(held.timer);
    this.#albumHeld.delete(key);
    if (!held.addressed) {
      // Álbum de grupo sin mención en ninguna de sus piezas: como cualquier otro
      // mensaje de grupo sin mención, ni turno ni aviso.
      handlers.log('debug', 'group album without mention ignored', { key });
      return;
    }
    const first = held.inbound;
    // Un solo sonido en el álbum y es de un vídeo: la marca va en el texto, como en un
    // vídeo suelto. Con varios, cada línea oída dice si es de un vídeo (albumHeard).
    if (first.audioIsVideo && !first.albumAudios?.length)
      first.text = withVideoMark(first.text, first.forwardedFrom);
    if (held.videos) {
      // Un solo aviso por álbum. Si solo traía vídeos sin texto, no hay turno.
      // Si otro vídeo del álbum sí se oyó, «no puedo ver vídeos» era falso: se matiza.
      const someHeard = first.audioIsVideo || first.albumAudios?.some((a) => a.video);
      void held.videoNotice?.(someHeard ? ALBUM_VIDEO_PARTIAL_NOTE : ALBUM_VIDEO_NOTE);
      if (!first.text && !first.photoFileId && !first.audioFileId && !first.documentFileId) return;
      first.albumVideos = held.videos;
    }
    void Promise.resolve(handlers.onMessage(first)).catch((err: unknown) => {
      handlers.log('error', 'held album failed', { error: String(err) });
    });
  }

  /**
   * Una reacción del dueño a una respuesta reciente del bot. Si es de duda o rechazo
   * (👎, 🤔…), llega al asistente como un mensaje que cita lo que dijo, en el mismo
   * hilo, para que lo corrija; una vez por mensaje. Un 👍 o un ❤️ solo queda en el
   * registro. Las reacciones a mensajes que no son suyos, o a respuestas tan viejas
   * que ya no recuerda, no hacen nada.
   */
  async #onReaction(ctx: Context): Promise<void> {
    const handlers = this.#handlers;
    const r = ctx.messageReaction;
    const user = r?.user;
    if (!handlers || !r || !user || !this.#options.allowedUserIds.includes(user.id)) return;
    const chatId = String(r.chat.id);
    const messageId = String(r.message_id);
    const added = addedEmojis(r.old_reaction, r.new_reaction);
    if (added.length === 0) return;
    // Un 👍 a una pregunta de aprobación pendiente es «sí, hazlo» (una vez), no una
    // reacción más: se resuelve la aprobación y no se abre turno. Un ❤️ u otro
    // positivo NO aprueba (isThumbsUp), y una compra nunca entra aquí (thumbOk).
    if (
      r.chat.type === 'private' &&
      this.#canApprove(user.id) &&
      added.some(isThumbsUp) &&
      this.#tryThumbApprove(chatId, messageId, true)
    ) {
      handlers.log('info', REACTION_LOG_MSG, { emoji: '👍', messageId });
      return;
    }
    const key = `${chatId}:${messageId}`;
    const said = this.#sentTexts.get(key);
    if (!said) return;
    const emoji = added.find((e) => reactionMood(e) === 'negativa');
    if (!emoji) {
      handlers.log('info', REACTION_LOG_MSG, { emoji: added.join(' '), messageId });
      return;
    }
    if (this.#reactedTurns.has(key)) return;
    this.#reactedTurns.set(key, true);
    // Cuenta para «Tus reacciones de hoy» de /estado (solo el mensaje, sin el texto citado).
    handlers.log('info', REACTION_NEGATIVE_LOG_MSG, { emoji, messageId });
    const inbound: Inbound = {
      channel: this.name,
      account: this.account,
      chatId,
      threadId: said.threadId,
      userId: String(user.id),
      displayName: user.username ? `@${user.username}` : user.first_name,
      text: reactionText(emoji, said.text),
      authorised: true,
      isGroup: r.chat.type !== 'private',
      // La respuesta del asistente cita su propio mensaje, y el turno va al hilo de esa
      // respuesta (replyToMessageId), no a la conversación principal.
      messageId,
      receivedAt: new Date().toISOString(),
      sentAt: r.date ? new Date(r.date * 1000).toISOString() : undefined,
      replyToMessageId: this.#resolveReply(chatId, messageId),
    };
    this.#deliverInbound(handlers, inbound);
  }
  /** Mensajes ya avisados como editados (chat:id), para avisar una sola vez. */
  readonly #editNoted = new Set<string>();
  /** Última versión de cada texto editado (chat:id), para el botón «Mandar corregido». */
  readonly #editedTexts = new BoundedMap<
    string,
    { text: string; threadId?: string; displayName: string }
  >(100);

  /**
   * Un mensaje editado no lanza otro turno por su cuenta (podría repetir una acción),
   * pero antes la edición se perdía en silencio y el usuario creía que se había leído.
   * Ahora se avisa una vez por mensaje, solo al dueño y en privado. Si es solo texto,
   * el aviso trae un botón que manda la versión corregida como mensaje nuevo: antes
   * había que volver a escribirlo entero. Editar otra vez actualiza lo que manda el
   * botón. Una ubicación en directo llega como ediciones continuas y no avisa.
   */
  async #onEdited(ctx: Context): Promise<void> {
    const msg = ctx.editedMessage;
    const user = ctx.from;
    if (!this.#handlers || !msg || !user) return;
    if (ctx.chat?.type !== 'private') return;
    if (!this.#options.allowedUserIds.includes(user.id)) return;
    // Ubicación en directo: cada movimiento llega como edición. Va a los avisos al
    // llegar (src/llegada.ts); nunca es un «mensaje editado».
    if ('location' in msg && !('venue' in msg)) {
      this.#reportPosition(String(ctx.chat.id), user.id, msg.location, true);
      return;
    }
    if ('location' in msg || 'venue' in msg) return;
    const key = `${ctx.chat.id}:${msg.message_id}`;
    const text = (msg.text ?? '').trim();
    // «Mandar corregido» convierte la edición en un turno del modelo: no cachear códigos.
    if (telegramLinkArgs(msg.text ?? msg.caption ?? '') !== null) {
      this.#editedTexts.delete(key);
      return;
    }
    const resendable = text !== '' && msg.caption === undefined;
    if (resendable) {
      this.#editedTexts.set(key, {
        text,
        threadId: msg.message_thread_id ? String(msg.message_thread_id) : undefined,
        displayName: user.username ? `@${user.username}` : user.first_name,
      });
    }
    if (this.#editNoted.has(key)) return;
    this.#editNoted.add(key);
    if (this.#editNoted.size > 500) {
      const oldest = this.#editNoted.values().next().value;
      if (oldest !== undefined) this.#editNoted.delete(oldest);
    }
    const extra = resendable
      ? {
          reply_to_message_id: msg.message_id,
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: EDIT_RESEND_LABEL,
                  callback_data: `${EDIT_RESEND_PREFIX}${msg.message_id}`,
                },
              ],
            ],
          },
        }
      : { reply_to_message_id: msg.message_id };
    await ctx
      .reply(resendable ? EDITED_RESEND_NOTE : EDITED_MESSAGE_NOTE, extra as never)
      .catch(() => {});
  }

  /**
   * Botón «Mandar corregido» del aviso de edición: la última versión del texto entra
   * como un mensaje nuevo del dueño, marcada como corrección, en el hilo del original.
   * Un solo uso: un segundo toque (o tras reiniciar) no la manda dos veces.
   */
  async #onEditResend(ctx: Context, rawId: string): Promise<void> {
    const handlers = this.#handlers;
    const message = ctx.callbackQuery?.message;
    const userId = ctx.from?.id;
    if (!handlers || !message || !userId) return;
    const chatId = String(message.chat.id);
    const key = `${chatId}:${rawId}`;
    const edited = this.#editedTexts.get(key);
    if (!edited || message.chat.type !== 'private') {
      await ctx.answerCallbackQuery({ text: EDIT_RESEND_GONE }).catch(() => {});
      this.#clearKeyboard(message.chat.id, message.message_id);
      return;
    }
    this.#editedTexts.delete(key);
    await ctx.answerCallbackQuery({ text: EDIT_RESEND_SENT }).catch(() => {});
    this.#clearKeyboard(message.chat.id, message.message_id);
    const inbound: Inbound = {
      channel: this.name,
      account: this.account,
      chatId,
      threadId: edited.threadId,
      userId: String(userId),
      displayName: edited.displayName,
      text: `${EDIT_RESEND_MARK}\n${edited.text}`,
      authorised: true,
      isGroup: false,
      // El id del aviso (mensaje propio y nuevo): con el del original, el filtro de
      // duplicados lo tiraría por ya visto.
      messageId: String(message.message_id),
      receivedAt: new Date().toISOString(),
      replyToMessageId: this.#resolveReply(chatId, rawId),
    };
    this.#deliverInbound(handlers, inbound);
  }

  /**
   * Botón «Sí» / «No» bajo una respuesta que acababa en pregunta cerrada: entra como si
   * el dueño lo hubiera escrito, en el hilo de esa respuesta. Los botones se cambian
   * por uno solo con lo elegido («✓ Sí»), así se ve qué se contestó y no se contesta
   * dos veces.
   */
  async #onQuickReply(ctx: Context, code: string): Promise<void> {
    const handlers = this.#handlers;
    const message = ctx.callbackQuery?.message;
    const user = ctx.from;
    // «Sí»/«No», o una opción de «¿A o B?» (su texto es la etiqueta del propio botón).
    const text =
      quickReplyText(code) ??
      choiceText(code, (message as { reply_markup?: unknown } | undefined)?.reply_markup);
    if (!handlers || !message || !user || !text) {
      await ctx.answerCallbackQuery({ text: QUICK_REPLY_USED }).catch(() => {});
      return;
    }
    await ctx.answerCallbackQuery({ text }).catch(() => {});
    this.#dropOpenQuickReply(String(message.chat.id), message.message_id);
    void this.#throttled(() =>
      withTimeout(
        this.#bot.api.editMessageReplyMarkup(message.chat.id, message.message_id, {
          reply_markup: {
            inline_keyboard: [[{ text: `✓ ${text}`, callback_data: QUICK_REPLY_DONE }]],
          },
        }),
        20_000,
        'editMessageReplyMarkup timed out',
      ),
    ).catch(() => {});
    const chatId = String(message.chat.id);
    const messageId = String(message.message_id);
    const thread = (message as { message_thread_id?: number }).message_thread_id;
    this.#deliverInbound(handlers, {
      channel: this.name,
      account: this.account,
      chatId,
      threadId: thread ? String(thread) : undefined,
      userId: String(user.id),
      displayName: user.username ? `@${user.username}` : user.first_name,
      text,
      authorised: true,
      isGroup: message.chat.type !== 'private',
      ...withChatTitle(message.chat),
      // El id de la respuesta que llevaba los botones: un segundo toque es el mismo
      // mensaje y el filtro de duplicados lo para.
      messageId,
      receivedAt: new Date().toISOString(),
      replyToMessageId: this.#resolveReply(chatId, messageId),
    });
  }

  /** Returns a refusal message when the sender may not act, else null. */
  /** Solo el dueño puede decidir una aprobación (compatibilidad: único usuario o lista sin ownerUserId). */
  #canApprove(userId: number): boolean {
    if (this.#options.ownerUserId !== undefined) {
      return userId === this.#options.ownerUserId;
    }
    if (this.#options.allowedUserIds.length === 1) {
      return userId === this.#options.allowedUserIds[0];
    }
    return this.#options.allowedUserIds.includes(userId);
  }

  #authorise(userId: number, label: string, handlers: ChannelHandlers): string | null {
    if (!this.#options.allowedUserIds.includes(userId)) {
      handlers.log('warn', 'unauthorised sender', { userId, label });
      return 'Este asistente es privado.';
    }
    return null;
  }

  async #onCallback(ctx: Context): Promise<void> {
    const handlers = this.#handlers;
    if (!handlers) return;
    const data = ctx.callbackQuery?.data;
    if (!data) return;
    const userId = ctx.from?.id;
    if (!userId) return;

    const refusal = this.#authorise(userId, ctx.from?.username ?? String(userId), handlers);
    if (refusal) {
      await ctx.answerCallbackQuery({ text: refusal, show_alert: false }).catch(() => {});
      return;
    }

    // «📖 Ver todo» va ANTES que las aprobaciones y por su propio camino: nunca
    // resuelve, consume ni toca una aprobación pendiente.
    if (data.startsWith(MORE_CALLBACK_PREFIX)) {
      await this.#onMorePress(ctx, data.slice(MORE_CALLBACK_PREFIX.length));
      return;
    }

    // «Sí» / «No» de una respuesta que acababa en pregunta: equivale a escribirlo.
    if (data.startsWith(QUICK_REPLY_PREFIX)) {
      await this.#onQuickReply(ctx, data.slice(QUICK_REPLY_PREFIX.length));
      return;
    }

    // «Mandar corregido» de un mensaje editado: su propio camino, nunca toca aprobaciones.
    if (data.startsWith(EDIT_RESEND_PREFIX)) {
      await this.#onEditResend(ctx, data.slice(EDIT_RESEND_PREFIX.length));
      return;
    }

    // Mando de la tele (/tv sin orden): también por su propio camino, nunca
    // toca aprobaciones. Dueño + chat privado lo comprueba quien ejecuta.
    if (data.startsWith(TV_CALLBACK_PREFIX)) {
      await this.#onTvPress(ctx, handlers, data, userId);
      return;
    }

    // «🔄 Buscar actualización ahora»: su propio camino, nunca toca aprobaciones.
    // Dueño + chat privado lo comprueba el daemon.
    if (data.startsWith(UPDATE_CALLBACK_PREFIX)) {
      await this.#onUpdatePress(ctx, handlers, data, userId);
      return;
    }

    // Áreas de /funciones: solo cambian el texto del mensaje, nunca tocan
    // aprobaciones. Quién ve qué lo decide el daemon (dueño en privado o no).
    if (data.startsWith(FUNCIONES_CALLBACK_PREFIX)) {
      await this.#onFuncionesPress(ctx, handlers, data, userId, handlers.onFuncionesButton);
      return;
    }

    // Panel /conexiones: revocar una cuenta o todas, editando el mismo mensaje; nunca toca
    // aprobaciones. Que sea el dueño en privado lo decide el daemon (atenderConexiones).
    if (data.startsWith(CONEXIONES_CALLBACK_PREFIX)) {
      await this.#onFuncionesPress(ctx, handlers, data, userId, handlers.onConexionesButton);
      return;
    }

    // Lista de la compra: tachar/destachar edita el mismo mensaje; nunca toca
    // aprobaciones. De quién es la lista lo decide el daemon.
    if (data.startsWith(COMPRA_CALLBACK_PREFIX)) {
      await this.#onFuncionesPress(ctx, handlers, data, userId, handlers.onCompraButton);
      return;
    }

    // Botón que equivale a teclear una orden (p. ej. «Dejar de vigilar» en
    // /vigilando): entra como si quien pulsa la hubiera escrito en ese chat, por el
    // mismo camino y con los mismos permisos. Solo órdenes de una lista cerrada;
    // nunca resuelve ni toca aprobaciones.
    if (data.startsWith(COMMAND_CALLBACK_PREFIX)) {
      await this.#onCommandPress(ctx, handlers, data, userId);
      return;
    }

    const parsed = parseApprovalCallback(data);
    const entry = parsed ? this.#approvals.get(parsed.id) : undefined;
    if (!parsed || !entry || entry.expires <= Date.now()) {
      await ctx.answerCallbackQuery({ text: NOT_PENDING }).catch(() => {});
      return;
    }

    if (!this.#canApprove(userId)) {
      handlers.log('warn', 'approval pressed by non-owner', { id: parsed.id, userId });
      await ctx.answerCallbackQuery({ text: 'Solo el dueño puede aprobar esto.' }).catch(() => {});
      return;
    }

    // La aprobación pertenece a UN chat: un botón pulsado desde otro chat (aunque
    // sea de un usuario permitido) no la resuelve ni la consume.
    // Sin mensaje original (Telegram lo da como inaccesible, p. ej. muy antiguo o
    // borrado) no se puede saber desde qué chat se pulsó: se rechaza en vez de
    // saltarse la comprobación.
    const pressedIn = ctx.callbackQuery?.message?.chat?.id;
    if (pressedIn === undefined || entry.chatId !== String(pressedIn)) {
      handlers.log('warn', 'approval pressed from another chat', { id: parsed.id });
      await ctx.answerCallbackQuery({ text: NOT_PENDING }).catch(() => {});
      return;
    }

    // Un botón antiguo o incoherente no puede cambiar la modalidad de la pregunta
    // ni consumirla antes de que llegue la respuesta ofrecida al dueño.
    if (!entry.askScope && parsed.scope !== 'once') {
      await ctx
        .answerCallbackQuery({ text: 'Solo puedes permitirlo esta vez o denegarlo.' })
        .catch(() => {});
      return;
    }
    this.#approvals.delete(parsed.id);
    // `deny:<id>` carries no scope of its own; parseApprovalCallback reports it as
    // 'once', which is exactly the shape a refusal must have for the gate.
    const choice: ApprovalChoice = {
      approved: data.startsWith('approve:'),
      scope: parsed.scope,
    };
    entry.resolve(choice);
    // Only identifiers here: the question embeds the gate's `reason`, and a log
    // line is not the place for whatever that quoted. `redact` covers the fields
    // that must carry text (see offerApproval).
    handlers.log('info', 'approval decided', {
      id: parsed.id,
      approved: choice.approved,
      scope: choice.scope,
    });
    await this.#announceDecision(ctx, choice);
  }

  async #onTvPress(
    ctx: Context,
    handlers: ChannelHandlers,
    data: string,
    userId: number,
  ): Promise<void> {
    const chatId = ctx.callbackQuery?.message?.chat?.id;
    // Sin chat de origen no se puede comprobar «en privado»: no se ejecuta.
    if (chatId === undefined || !handlers.onTvButton) {
      await ctx.answerCallbackQuery({ text: TV_BUTTON_STALE }).catch(() => {});
      return;
    }
    // Pulsado con Asistenta apagada: Telegram lo entrega al arrancar. Se contesta
    // primero; si Telegram dice que la pulsación es vieja, la tele no se toca.
    const keyboard = ctx.callbackQuery?.message;
    const keyboardAt = keyboard?.date
      ? this.#clock.sentAtMs(
          Math.max(keyboard.date, ('edit_date' in keyboard && keyboard.edit_date) || 0),
        )
      : undefined;
    let answered = false;
    if (tvButtonMaybeStale(keyboardAt, this.#pollStartedAt)) {
      try {
        await ctx.answerCallbackQuery({ text: TV_BUTTON_SENDING });
        answered = true;
      } catch (err) {
        if (isTooOldButtonError(err)) {
          handlers.log('info', 'tv button pressed while off, skipped', { data: data.slice(0, 64) });
          await this.#throttled(() =>
            withTimeout(
              this.#bot.api.sendMessage(chatId, STALE_TV_BUTTON_NOTICE),
              20_000,
              'sendMessage timed out',
            ),
          ).catch(() => {});
          return;
        }
      }
    }
    const run = handlers
      .onTvButton({
        channel: 'telegram',
        chatId: String(chatId),
        userId: String(userId),
        data: data.slice(0, 64),
      })
      .catch(() => {
        handlers.log('warn', 'tv button failed', { data: data.slice(0, 64) });
        return 'No he podido mandar la orden a la tele.';
      });
    // Telegram solo acepta el aviso del botón durante unos segundos («query is too
    // old»), y una orden lenta (encender por WoL, PA_TV_CMD_TIMEOUT_MS hasta 60 s)
    // lo perdería. Si la orden no acaba enseguida, se avisa ya y el resultado va
    // como mensaje al mismo chat.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const quick = await Promise.race([
      run,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), TV_BUTTON_ACK_MS);
      }),
    ]);
    clearTimeout(timer);
    // Respuesta rápida y corta: en el aviso del botón. Una larga (p. ej. «Estado»)
    // no cabe en el aviso (200 caracteres), así que va entera como mensaje.
    if (!answered && quick !== null && quick.length <= TV_BUTTON_NOTICE_MAX) {
      await ctx.answerCallbackQuery({ text: quick, show_alert: quick.length > 60 }).catch(() => {});
      return;
    }
    if (!answered) {
      await ctx
        .answerCallbackQuery(quick === null ? { text: TV_BUTTON_SENDING } : {})
        .catch(() => {});
    }
    const text = quick ?? (await run);
    await this.#throttled(() =>
      withTimeout(
        this.#bot.api.sendMessage(chatId, clipTelegramText(text)),
        20_000,
        'sendMessage timed out',
      ),
    ).catch(() => {
      handlers.log('warn', 'tv button result not sent', { data: data.slice(0, 64) });
    });
  }

  /**
   * «🔄 Buscar actualización ahora»: el daemon decide en el acto (lanza la búsqueda
   * aparte o explica por qué no) y el aviso del botón sale enseguida; la respuesta de
   * la búsqueda llega luego como mensaje del proceso que la hace.
   */
  async #onUpdatePress(
    ctx: Context,
    handlers: ChannelHandlers,
    data: string,
    userId: number,
  ): Promise<void> {
    const chatId = ctx.callbackQuery?.message?.chat?.id;
    if (chatId === undefined || !handlers.onUpdateButton) {
      await ctx.answerCallbackQuery({ text: UPDATE_BUTTON_STALE }).catch(() => {});
      return;
    }
    const result = await handlers
      .onUpdateButton({
        channel: 'telegram',
        chatId: String(chatId),
        userId: String(userId),
        data: data.slice(0, 64),
      })
      .catch(() => {
        handlers.log('warn', 'update button failed', {});
        return { notice: UPDATE_BUTTON_FAILED, reply: undefined };
      });
    await ctx
      .answerCallbackQuery({ text: clipTelegramText(result.notice, TV_BUTTON_NOTICE_MAX) })
      .catch(() => {});
    if (!result.reply) return;
    const reply = result.reply;
    await this.#throttled(() =>
      withTimeout(
        this.#bot.api.sendMessage(chatId, clipTelegramText(reply)),
        20_000,
        'sendMessage timed out',
      ),
    ).catch(() => {
      handlers.log('warn', 'update button reply not sent', {});
    });
  }

  /**
   * Pulsación de un área de /funciones: edita el mensaje con el texto del área y
   * sus botones. Si no se puede editar (mensaje viejo o borrado), lo manda nuevo.
   */
  async #onCommandPress(
    ctx: Context,
    handlers: ChannelHandlers,
    data: string,
    userId: number,
  ): Promise<void> {
    const text = commandFromCallback(data);
    const message = ctx.callbackQuery?.message;
    if (!text || !message) {
      await ctx.answerCallbackQuery({ text: STALE_BUTTON }).catch(() => {});
      return;
    }
    await ctx.answerCallbackQuery().catch(() => {});
    const threadId =
      'message_thread_id' in message && message.message_thread_id
        ? String(message.message_thread_id)
        : undefined;
    const from = ctx.from;
    this.#deliverInbound(handlers, {
      channel: this.name,
      account: this.account,
      chatId: String(message.chat.id),
      threadId,
      userId: String(userId),
      displayName: from?.username ? `@${from.username}` : (from?.first_name ?? String(userId)),
      text,
      authorised: true,
      isGroup: message.chat.type !== 'private',
      ...withChatTitle(message.chat),
      messageId: String(message.message_id),
      receivedAt: new Date().toISOString(),
    });
  }

  async #onFuncionesPress(
    ctx: Context,
    handlers: ChannelHandlers,
    data: string,
    userId: number,
    onPress: ChannelHandlers['onFuncionesButton'],
  ): Promise<void> {
    await ctx.answerCallbackQuery().catch(() => {});
    const chatId = ctx.callbackQuery?.message?.chat?.id;
    const messageId = ctx.callbackQuery?.message?.message_id;
    if (chatId === undefined || !onPress) return;
    // Un callback de /conexiones puede contener el id de la ficha o el
    // código de un solo uso. Ni uno ni otro deben aparecer en los logs.
    const paraRegistro = data.startsWith(CONEXIONES_CALLBACK_PREFIX)
      ? CONEXIONES_CALLBACK_PREFIX
      : data.slice(0, 64);
    const view = await onPress
      .call(handlers, {
        channel: 'telegram',
        chatId: String(chatId),
        userId: String(userId),
        data: data.slice(0, 64),
      })
      .catch(() => null);
    if (!view) {
      handlers.log('warn', 'funciones button failed', { data: paraRegistro });
      return;
    }
    const text = clipTelegramText(view.text);
    const reply_markup = usableButtons(view.buttons).length
      ? buildKeyboard(view.buttons)
      : undefined;
    if (messageId !== undefined) {
      const edited = await this.#throttled(() =>
        withTimeout(
          this.#bot.api.editMessageText(chatId, messageId, text, { reply_markup }),
          20_000,
          'editMessageText timed out',
        ),
      ).then(
        () => true,
        () => false,
      );
      if (edited) return;
    }
    await this.#throttled(() =>
      withTimeout(
        this.#bot.api.sendMessage(chatId, text, { reply_markup }),
        20_000,
        'sendMessage timed out',
      ),
    ).catch(() => {
      handlers.log('warn', 'funciones button result not sent', { data: paraRegistro });
    });
  }

  /**
   * Pulsación de «📖 Ver todo» bajo una respuesta recortada: quita el botón (sirve
   * una vez, como «más») y manda la respuesta completa al mismo chat. Si ya no está
   * (caducó, o se pidió antes con «más»), lo dice en el aviso del botón y no envía
   * nada. Un botón pulsado desde otro chat no entrega el texto.
   */
  async #onMorePress(ctx: Context, token: string): Promise<void> {
    const message = ctx.callbackQuery?.message;
    const entry = takeMoreToken(token);
    if (message) {
      await this.#throttled(() =>
        withTimeout(
          this.#bot.api.editMessageReplyMarkup(message.chat.id, message.message_id, {
            reply_markup: { inline_keyboard: [] },
          }),
          20_000,
          'editMessageReplyMarkup timed out',
        ),
      ).catch(() => {});
    }
    const pressedIn = message?.chat?.id;
    const full =
      entry && pressedIn !== undefined && entry.chatId === String(pressedIn)
        ? takeFullReply(entry.threadKey)
        : null;
    if (!entry || !full) {
      await ctx.answerCallbackQuery({ text: MORE_GONE }).catch(() => {});
      return;
    }
    await ctx.answerCallbackQuery().catch(() => {});
    // Responder al texto completo debe seguir el hilo del recorte: cada trozo enviado
    // se registra como alias del mensaje recortado, que el CLI sí conoce.
    const trimmedId = message ? String(message.message_id) : undefined;
    await this.send(
      {
        channel: this.name,
        account: this.account,
        chatId: entry.chatId,
        threadId: entry.threadId,
        replyToMessageId: trimmedId,
        text: cleanForTelegram(stripVoicePrefix(full), { keepMarks: true }),
        format: 'marks',
      },
      (id) => {
        if (trimmedId) this.#aliasReply(entry.chatId, id, trimmedId);
      },
    );
  }

  /**
   * Answer the press with the verdict as a toast, then take the question out of
   * the chat.
   *
   * Nico (6-nov-2026): «Quita lo de aprobado siempre que ensucia conversación».
   * The verdict used to stay in the chat as a stamp («✅ Aprobado siempre») after
   * every tap; now it only shows as the callback toast and the prompt is deleted.
   * Telegram refuses to delete messages older than 48 h: then the fallback edits
   * the question down to a short verdict and clears the keyboard, so the buttons
   * never outlive the decision (a second press would only find an expired request).
   */
  async #announceDecision(ctx: Context, choice: ApprovalChoice): Promise<void> {
    const label = decisionLabel(choice);
    await ctx.answerCallbackQuery({ text: label }).catch(() => {});
    const message = ctx.callbackQuery?.message;
    if (!message) return;
    await this.#settleApprovalPrompt(message.chat.id, message.message_id, label);
  }

  /**
   * La pregunta decidida se retira: se borra y, si Telegram no deja (muy vieja),
   * queda marcada con la decisión y sin botones. Un fallo aquí es estético: la
   * resolución ya ocurrió y nunca debe romper el turno que la esperaba.
   */
  async #settleApprovalPrompt(chatId: number, messageId: number, label: string): Promise<void> {
    const deleted = await this.#throttled(() =>
      withTimeout(
        this.#bot.api.deleteMessage(chatId, messageId),
        20_000,
        'deleteMessage timed out',
      ),
    ).then(
      () => true,
      (err: unknown) => {
        log.warn('approval prompt not deleted', { error: describeError(err) });
        return false;
      },
    );
    if (deleted) return;
    await this.#throttled(() =>
      withTimeout(
        this.#bot.api.editMessageText(chatId, messageId, label, {
          reply_markup: { inline_keyboard: [] },
        }),
        20_000,
        'editMessageText timed out',
      ),
    ).catch((err: unknown) => {
      // The decision is already resolved and answered, so a failed cleanup is a
      // cosmetic miss and must never fail the turn that was waiting on it.
      log.warn('approval stamp failed', { error: describeError(err), ...redact({ err }) });
    });
  }

  /**
   * Un 👍 del dueño sobre una pregunta de aprobación que lo admite (`thumbOk`) es
   * «sí, hazlo»: se resuelve como «✅ Una vez» —jamás «Por ahora» ni «Siempre»,
   * un pulgar no deja permisos puestos— y la pregunta se retira como con el botón.
   * Devuelve false si ese mensaje no es una aprobación pendiente con 👍 activo;
   * el 👍 sigue entonces su camino normal (una reacción positiva, sin turno).
   */
  #tryThumbApprove(chatId: string, messageId: string, fromReaction = false): boolean {
    const id = this.#approvalByMessage.get(`${chatId}:${messageId}`);
    if (!id) {
      // Puede que la pregunta aún se esté registrando (ver #earlyThumbs): se
      // recuerda un momento y, si se registra enseguida, aprueba entonces. Si
      // no era una pregunta, el recuerdo caduca sin efecto.
      const now = Date.now();
      for (const [key, at] of this.#earlyThumbs) {
        if (now - at > 30_000) this.#earlyThumbs.delete(key);
      }
      this.#earlyThumbs.set(`${chatId}:${messageId}`, now);
      // Una reacción 👍 positiva nunca abre turno, así que se da por tratada;
      // un «👍» escrito citando un mensaje normal sí debe llegar al asistente
      // si al final no era una pregunta (el recuerdo caduca sin efecto).
      return fromReaction;
    }
    const entry = this.#approvals.get(id);
    // Resuelta, caducada o de otro chat: el índice se limpia al resolver, así que
    // llegar aquí es solo el borde de una carrera; no se aprueba nada.
    if (!entry || entry.chatId !== chatId || entry.expires <= Date.now()) return false;
    const choice: ApprovalChoice = { approved: true, scope: 'once' };
    // Solo identificadores: la pregunta puede citar un secreto (ver offerApproval).
    this.#handlers?.log('info', 'approval decided', {
      id,
      approved: true,
      scope: 'once',
      via: '👍',
    });
    entry.resolve(choice);
    void this.#settleApprovalPrompt(Number(chatId), Number(messageId), decisionLabel(choice));
    return true;
  }

  /**
   * Publish an approval with inline buttons; resolves with the scope the human
   * picked, or as refused when it expires, is cancelled, or the send fails.
   *
   * `askScope` swaps the plain yes/no pair for the four-button prompt: the human
   * answers not just "may I?" but "for how long?", which is what feeds
   * `Gate.setScope` on the caller side. Without it the legacy two buttons stay,
   * and any of their answers is reported as `scope: 'once'`.
   *
   * `thumbOk` (Grok Bot): un 👍 del dueño sobre el mensaje de la pregunta —reacción
   * o respuesta citada que es solo «👍»— vale como «✅ Una vez»: aprueba SOLO esa
   * acción, una vez, nunca «Por ahora» ni «Siempre». Sin `thumbOk` el 👍 no
   * aprueba: las compras y lo que sale en su nombre piden siempre el botón.
   */
  offerApproval(
    id: string,
    chatId: string,
    question: string,
    opts?: { askScope?: boolean; threadId?: string; signal?: AbortSignal; thumbOk?: boolean },
  ): Promise<ApprovalChoice> {
    return new Promise<ApprovalChoice>((resolve) => {
      const signal = opts?.signal;
      // Quien preguntaba ya no espera (p. ej. un especialista que terminó): ni se envía.
      if (signal?.aborted) {
        resolve({ approved: false, scope: 'once' });
        return;
      }
      let settled = false;
      let expired = false;
      let messageId: string | null = null;
      const onAbort = (): void => {
        if (settled) return;
        // Igual que al caducar: denegada ya y, en cuanto exista el mensaje, sin botones.
        expired = true;
        settle({ approved: false, scope: 'once' });
        if (messageId) void this.#markApprovalExpired(chatId, messageId);
      };
      // El recordatorio «⏳ Sigo esperando…» solo vale mientras la pregunta está abierta:
      // al contestarla, caducar o cancelarla se borra (antes se quedaba en el chat pidiendo
      // «pulsa ✅ o ❌» de algo ya cerrado).
      let nudgeTimer: ReturnType<typeof setTimeout> | null = null;
      let nudgeId: string | null = null;
      const settle = (choice: ApprovalChoice): void => {
        if (settled) return;
        settled = true;
        this.#approvals.delete(id);
        if (messageId) this.#approvalByMessage.delete(`${chatId}:${messageId}`);
        signal?.removeEventListener('abort', onAbort);
        if (nudgeTimer) clearTimeout(nudgeTimer);
        if (nudgeId) void this.#retireApprovalNudge(chatId, nudgeId);
        resolve(choice);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const askScope = opts?.askScope === true;
      this.#approvals.set(id, {
        resolve: settle,
        expires: Date.now() + this.#options.approvalTtlMs,
        chatId,
        askScope,
      });
      setTimeout(() => {
        if (settled) return;
        // La aprobación se resuelve ya para no retener el turno; el aviso visual
        // se pinta en segundo plano y puede llegar un instante después.
        expired = true;
        this.#approvals.delete(id);
        settle({ approved: false, scope: 'once' });
        if (messageId) void this.#markApprovalExpired(chatId, messageId);
      }, this.#options.approvalTtlMs).unref();
      // Grok Bot avisa otra vez al móvil si el Bot sigue esperándote: si a los 3 min no ha
      // contestado, una respuesta al mensaje de los botones lo recuerda (antes caducaba en
      // silencio y el trabajo se quedaba sin hacer). Sin botones: los de arriba siguen valiendo.
      const nudgeMs = this.#options.approvalNudgeMs;
      if (nudgeMs > 0 && nudgeMs < this.#options.approvalTtlMs) {
        nudgeTimer = setTimeout(() => {
          nudgeTimer = null;
          if (settled || !messageId) return;
          const left = Math.max(1, Math.round((this.#options.approvalTtlMs - nudgeMs) / 60_000));
          void this.send({
            channel: this.name,
            account: this.account,
            chatId,
            threadId: opts?.threadId,
            text: approvalNudgeText(left),
            replyToMessageId: messageId,
          })
            .then((sentId) => {
              if (!sentId) return;
              // Si se contestó mientras el recordatorio salía, se retira en cuanto existe.
              if (settled) void this.#retireApprovalNudge(chatId, sentId);
              else nudgeId = sentId;
            })
            .catch(() => {});
        }, nudgeMs);
        nudgeTimer.unref();
      }

      // The question embeds the gate's `reason`, which may quote a credential the
      // tool was about to touch. Redaction is the codebase's scrub for exactly
      // that, and it is why the question itself is never logged any other way.
      log.debug('approval offered', { id, chatId, ...redact({ question }) });

      void this.send({
        channel: this.name,
        account: this.account,
        chatId,
        threadId: opts?.threadId,
        text: question,
        buttons: askScope
          ? [
              { label: '✅ Una vez', action: `approve:once:${id}` },
              { label: '🕒 Por ahora', action: `approve:session:${id}` },
              { label: '♾️ Siempre', action: `approve:always:${id}` },
              { label: '❌ Denegar', action: `deny:${id}` },
            ]
          : [
              { label: '✅ Permitir', action: `approve:${id}` },
              { label: '❌ Denegar', action: `deny:${id}` },
            ],
      })
        .then((sentId) => {
          messageId = sentId;
          // Solo si sigue abierta: un 👍 a una pregunta ya resuelta no la resucita.
          if (opts?.thumbOk === true && sentId && !settled) {
            this.#approvalByMessage.set(`${chatId}:${sentId}`, id);
            const earlyAt = this.#earlyThumbs.get(`${chatId}:${sentId}`);
            if (earlyAt !== undefined) {
              this.#earlyThumbs.delete(`${chatId}:${sentId}`);
              if (Date.now() - earlyAt <= 30_000) this.#tryThumbApprove(chatId, sentId);
            }
          }
          // Si el envío terminó justo después de caducar, el mensaje no debe
          // quedarse con botones muertos: se pinta el aviso en cuanto existe.
          if (expired && sentId) void this.#markApprovalExpired(chatId, sentId);
        })
        .catch(() => settle({ approved: false, scope: 'once' }));
    });
  }

  /** Resolve every pending approval in one chat as denied. Used by /stop. */
  cancelForChat(chatId: string): void {
    for (const [id, entry] of this.#approvals) {
      if (entry.chatId === chatId) {
        this.#approvals.delete(id);
        entry.resolve({ approved: false, scope: 'once' });
      }
    }
  }

  /** Resolve every pending approval as denied. Used on shutdown. */
  cancelApprovals(): void {
    for (const [id, entry] of this.#approvals) {
      this.#approvals.delete(id);
      entry.resolve({ approved: false, scope: 'once' });
    }
  }

  /**
   * Send, returning the id of the first message sent.
   *
   * The id matters twice over: it is what makes an answer quote the exact message it
   * answers instead of floating free in the chat, and it is the key that routes a
   * later reply back to the same conversation.
   */
  async send(outbound: Outbound, onSent?: (messageId: string) => void): Promise<string | null> {
    const chatId = Number(outbound.chatId);
    if (!Number.isFinite(chatId)) {
      throw new Error(`invalid telegram chat id: ${outbound.chatId}`);
    }

    let firstId: string | null = null;

    // Buttons ride on ONE chunk only (repeating them would produce duplicate
    // approvals for the same request): the LAST one, right under the end of the
    // text, so a long message doesn't make the owner scroll up to approve.
    const chunks = outbound.text.trim()
      ? chunkText(outbound.text, 4000, { marks: outbound.format === 'marks', utf16: true })
      : [];
    for (const [index, chunk] of chunks.entries()) {
      const withButtons = index === chunks.length - 1;
      const options = (withThread: boolean, withReply: boolean) => ({
        message_thread_id: withThread && outbound.threadId ? Number(outbound.threadId) : undefined,
        reply_to_message_id:
          withReply && outbound.replyToMessageId ? Number(outbound.replyToMessageId) : undefined,
        reply_markup:
          withButtons && usableButtons(outbound.buttons ?? []).length
            ? buildKeyboard(outbound.buttons ?? [], outbound.buttonsPerRow)
            : undefined,
      });
      const rich = outbound.format === 'marks';
      let html = rich;
      const call = (withThread: boolean, withReply: boolean) =>
        this.#throttled(
          () =>
            withTimeout(
              this.#bot.api.sendMessage(
                chatId,
                html ? telegramHtml(chunk) : rich ? stripMarks(chunk) : chunk,
                html
                  ? { ...options(withThread, withReply), parse_mode: 'HTML' as const }
                  : options(withThread, withReply),
              ),
              20_000,
              'sendMessage timed out',
            ),
          { chatId, priority: 'alta', createsMessage: true },
        );
      // Negritas reales: si Telegram rechaza el HTML («can't parse entities»), el
      // mismo trozo sale UNA vez como texto plano en vez de perder la respuesta.
      const callWithFallback = async (withThread: boolean, withReply: boolean) => {
        try {
          return await call(withThread, withReply);
        } catch (err) {
          if (!html || !isEntityParseError(err)) throw err;
          log.warn('telegram rejected the HTML, sending plain text', {
            error: describeError(err),
          });
          html = false;
          return call(withThread, withReply);
        }
      };
      let sent: Awaited<ReturnType<typeof call>>;
      try {
        sent = await callWithFallback(true, true);
      } catch (err) {
        // Un reply a un mensaje borrado o un tema cerrado da un 400 permanente. Antes
        // eso perdía la respuesta entera: se reintenta UNA vez sin hilo ni reply, que
        // siempre entrega (en General) en vez de dejar al usuario sin nada.
        const refProblem =
          err instanceof GrammyError &&
          err.error_code === 400 &&
          /thread|topic|reply/i.test(err.description);
        if (!refProblem || (!outbound.threadId && !outbound.replyToMessageId)) throw err;
        log.warn('telegram send rejected the thread/reply target, sending without them', {
          error: describeError(err),
        });
        sent = await callWithFallback(false, false);
      }
      if (sent?.message_id) {
        const sentId = sent.message_id;
        firstId ??= String(sentId);
        if (withButtons) {
          bindMoreButtons(outbound.buttons, String(chatId), () =>
            this.#clearKeyboard(chatId, sentId),
          );
          if (hasOpenQuickReply(outbound.buttons))
            this.#openQuickReplies.set(String(chatId), sentId);
        }
        onSent?.(String(sentId));
        this.#sentTexts.set(`${String(chatId)}:${sentId}`, {
          text: chunk,
          threadId: outbound.threadId,
        });
      } else {
        // El id de un trozo anterior no confirma la respuesta entera.
        return null;
      }
    }

    for (const image of outbound.images ?? []) {
      const sentId = await this.sendPhotoBytes(
        chatId,
        Buffer.from(image.data, 'base64'),
        outbound.threadId,
      );
      firstId ??= sentId;
    }

    if (outbound.audio) {
      const sentId = await this.#sendAudio(chatId, outbound.audio, outbound.threadId);
      firstId ??= sentId;
    }

    return firstId;
  }

  /**
   * Entrega una respuesta con texto y voz en este orden.
   *
   * El texto va primero a propósito: si la síntesis o la subida de la voz falla, el
   * usuario ya tiene la respuesta. `#sendAudio` degrada a un aviso en el log, así que
   * el id del mensaje de texto sigue siendo el valor de retorno aunque la voz falle.
   */
  async sendTextAndVoice(outbound: Outbound, audio: ChannelAudio): Promise<string | null> {
    return this.send({ ...outbound, audio });
  }

  /**
   * Send a photo.
   *
   * Telegram enforces `width + height <= 10000` and `aspect ratio <= 20` on photos
   * and answers anything else with `PHOTO_INVALID_DIMENSIONS`. A full-page browser
   * screenshot can be 1280x11000, so this validates before sending and falls back to
   * a document, which has no dimension rules and is not re-encoded. Without the
   * fallback the user gets nothing for a valid-looking image.
   */
  /**
   * Returns the id of the message it created. A live view needs that id to refresh the
   * same bubble, and without it the only alternative is to leave a trail of photos.
   */
  async sendPhotoBytes(
    chatId: number,
    bytes: Buffer,
    threadId?: string,
    size?: { width: number; height: number },
  ): Promise<string | null> {
    const input = new InputFile(bytes);
    const t = { message_thread_id: threadId ? Number(threadId) : undefined };
    if (
      size &&
      (size.width + size.height > 10_000 ||
        size.width / size.height > 20 ||
        size.height / size.width > 20)
    ) {
      log.warn('image geometry violates the photo limit, sending as a document instead', {
        ...size,
      });
      const doc = await this.#throttled(
        () =>
          withTimeout(
            this.#bot.api.sendDocument(chatId, input, t),
            60_000,
            'sendDocument timed out',
          ),
        { chatId, priority: 'media' },
      );
      return doc?.message_id ? String(doc.message_id) : null;
    }
    const sent = await this.#throttled(
      () => withTimeout(this.#bot.api.sendPhoto(chatId, input, t), 45_000, 'sendPhoto timed out'),
      { chatId, priority: 'media' },
    );
    return sent?.message_id ? String(sent.message_id) : null;
  }

  /**
   * Send a recording of the user's microphone as a voice note.
   *
   * Ogg/Opus is the native voice-note format and gets the waveform bubble; that is why
   * the capture side encodes to ogg rather than mp3.
   */
  async sendVoiceBytes(
    chatId: number,
    bytes: Buffer,
    threadId: string | undefined,
    seconds: number,
  ): Promise<void> {
    await this.#throttled(
      () =>
        withTimeout(
          this.#bot.api.sendVoice(chatId, new InputFile(bytes), {
            message_thread_id: threadId ? Number(threadId) : undefined,
            caption: fitCaption(`. ${Math.round(seconds)}s de micrófono`),
          }),
          60_000,
          'sendVoice timed out',
        ),
      { chatId, priority: 'media' },
    );
  }

  /**
   * Replace the photo of a message we already sent.
   *
   * This is what makes a live view possible. Telegram has no streaming primitive a bot
   * can use, and the documented send rate is about one message per second, so sending a
   * frame every few seconds would leave a hundred permanent photos in the chat. Editing
   * one message instead gives the user a single bubble that keeps updating in place -
   * the thing that actually feels like watching - with none of the clutter and well
   * inside the documented limits.
   */
  async editPhoto(chatId: string, messageId: string, bytes: Buffer): Promise<void> {
    await this.#throttled(
      () =>
        withTimeout(
          this.#bot.api.editMessageMedia(Number(chatId), Number(messageId), {
            type: 'photo',
            media: new InputFile(bytes),
          }),
          30_000,
          'editMessageMedia timed out',
        ),
      { chatId, priority: 'media' },
    );
  }

  /**
   * Replace the text of a message already sent.
   *
   * This is what turns the trail of "Sigo con ello" progress notes into one bubble
   * that updates in place. Failures are swallowed on purpose: Telegram refuses an
   * edit that changes nothing and edits past 48h, and a stale progress note is
   * never worth failing the turn that was reporting on.
   */
  async editMessageText(chatId: string, messageId: string, text: string): Promise<void> {
    const ref = parseMessageRef(chatId, messageId);
    if (!ref) return;
    await this.#throttled(
      () =>
        withTimeout(
          this.#bot.api.editMessageText(ref.chatId, ref.messageId, text),
          20_000,
          'editMessageText timed out',
        ),
      { chatId: ref.chatId, priority: 'normal' },
    ).catch((err: unknown) => {
      log.warn('editMessageText failed', { error: describeError(err) });
    });
  }

  /**
   * Muestra una respuesta que va creciendo sobre un único mensaje.
   *
   * La primera llamada publica el texto con `sendMessage`; las siguientes lo editan
   * con `editMessageText`. El estado vive por chat y tema, así que el llamador solo
   * tiene que ir pasando el texto acumulado. Se escribe como mucho cada
   * `minIntervalMs` (1,2 s por defecto), nunca se reescribe el mismo texto y los dos
   * 400 esperables de una edición (sin cambios o mensaje ya no editable) se toleran
   * para no romper el turno por una diferencia cosmética.
   *
   * Devuelve el id del mensaje publicado, o null si Telegram no lo devolvió.
   */
  async streamDraft(
    chatId: number,
    threadId: string | undefined,
    rawText: string,
    opts?: { minIntervalMs?: number; session?: string },
  ): Promise<string | null> {
    if (!Number.isFinite(chatId)) {
      throw new Error(`invalid telegram chat id: ${chatId}`);
    }
    // Telegram rechaza (400) un mensaje o edición de más de 4096 caracteres: el
    // borrador es solo una vista previa, así que se recorta en vez de romper el turno.
    const text = clipDraftText(rawText);
    const minIntervalMs = Math.max(0, opts?.minIntervalMs ?? DRAFT_MIN_INTERVAL_MS);

    return this.#draftGate.run(async () => {
      const key = this.#draftKey(chatId, threadId, opts?.session);
      const draft = this.#drafts.get(key);

      if (!draft) {
        const sent = await this.#throttled(
          () =>
            withTimeout(
              this.#bot.api.sendMessage(chatId, text, {
                message_thread_id: threadId ? Number(threadId) : undefined,
              }),
              20_000,
              'sendMessage timed out',
            ),
          { chatId, priority: 'alta' },
        );
        if (!sent?.message_id) return null;
        const messageId = String(sent.message_id);
        this.#drafts.set(key, {
          chatId,
          messageId,
          text,
          lastEditAt: null,
          threadId: threadId ? Number(threadId) : undefined,
        });
        return messageId;
      }

      if (text === draft.text) return draft.messageId;
      if (draft.lastEditAt !== null && Date.now() - draft.lastEditAt < minIntervalMs) {
        // La siguiente llamada con el texto acumulado aplicará esta versión; no se
        // guarda como aplicada para que el throttle no se coma el último cambio.
        return draft.messageId;
      }

      try {
        await this.#throttled(
          () =>
            withTimeout(
              this.#bot.api.editMessageText(chatId, Number(draft.messageId), text),
              20_000,
              'editMessageText timed out',
            ),
          { chatId, priority: 'alta' },
        );
      } catch (err) {
        if (!isDraftEditRefusal(err)) throw err;
      }
      draft.text = text;
      draft.lastEditAt = Date.now();
      return draft.messageId;
    });
  }

  /**
   * Cierra el borrador con la versión final, sin la cadencia de `streamDraft`.
   *
   * Sigue pasando por `#throttled` (carril alta) y olvida el estado para que
   * el próximo turno empiece con un mensaje nuevo. Devuelve si la versión
   * final quedó aplicada: si no, el llamante manda la respuesta como mensaje
   * normal (y borra el borrador) en vez de perderla en un log.
   */
  async finishDraft(
    chatId: number,
    messageId: string,
    text: string,
    opts?: {
      format?: Outbound['format'];
      buttons?: Outbound['buttons'];
      buttonsPerRow?: number;
    },
  ): Promise<boolean> {
    const ref = parseMessageRef(String(chatId), messageId);
    return this.#draftGate.run(async () => {
      let unchanged = false;
      let threadId: number | undefined;
      const rich = opts?.format === 'marks';
      const buttons = usableButtons(opts?.buttons ?? []);
      for (const [key, draft] of this.#drafts) {
        if (draft.chatId === chatId && draft.messageId === messageId) {
          unchanged = draft.text === text && !rich && buttons.length === 0;
          threadId = draft.threadId;
          this.#drafts.delete(key);
          break;
        }
      }
      if (!ref) return false;
      if (unchanged) return true;
      // Telegram rechaza más de 4096 caracteres: una respuesta final larga se
      // quedaba en el borrador a medias (solo un log). Ahora el borrador recibe el
      // primer trozo y el resto llega en mensajes nuevos.
      const [first = text, ...rest] = chunkText(text, 4000, { marks: rich, utf16: true });
      const keyboard = buttons.length ? buildKeyboard(buttons, opts?.buttonsPerRow) : undefined;
      const withHtmlFallback = async <T>(
        chunk: string,
        fn: (rendered: string, parseMode?: 'HTML') => Promise<T>,
      ): Promise<T> => {
        if (!rich) return fn(chunk);
        try {
          return await fn(telegramHtml(chunk), 'HTML');
        } catch (err) {
          if (!isEntityParseError(err)) throw err;
          log.warn('telegram rejected the HTML, sending plain text', {
            error: describeError(err),
          });
          return fn(stripMarks(chunk));
        }
      };
      const firstMarkup = rest.length === 0 ? keyboard : undefined;
      let firstEdited = false;
      await withHtmlFallback(first, (rendered, parseMode) => {
        const editOpts: { parse_mode?: 'HTML'; reply_markup?: InlineKeyboard } = {};
        if (parseMode) editOpts.parse_mode = parseMode;
        if (firstMarkup) editOpts.reply_markup = firstMarkup;
        return this.#throttled(
          () =>
            withTimeout(
              Object.keys(editOpts).length > 0
                ? this.#bot.api.editMessageText(ref.chatId, ref.messageId, rendered, editOpts)
                : this.#bot.api.editMessageText(ref.chatId, ref.messageId, rendered),
              20_000,
              'editMessageText timed out',
            ),
          { chatId: ref.chatId, priority: 'alta' },
        );
      })
        .then(() => {
          firstEdited = true;
        })
        .catch((err: unknown) => {
          log.warn('draft final edit failed', { error: describeError(err) });
        });
      if (firstEdited) {
        // Como en send(): la respuesta final queda citable por reacción.
        this.#sentTexts.set(`${String(ref.chatId)}:${ref.messageId}`, {
          text: first,
          threadId: threadId ? String(threadId) : undefined,
        });
      }
      if (firstEdited && firstMarkup) {
        bindMoreButtons(buttons, String(ref.chatId), () =>
          this.#clearKeyboard(ref.chatId, ref.messageId),
        );
        if (hasOpenQuickReply(buttons))
          this.#openQuickReplies.set(String(ref.chatId), ref.messageId);
      }
      for (const [index, part] of rest.entries()) {
        const partMarkup = index === rest.length - 1 ? keyboard : undefined;
        await withHtmlFallback(part, (rendered, parseMode) =>
          this.#throttled(
            () =>
              withTimeout(
                this.#bot.api.sendMessage(ref.chatId, rendered, {
                  message_thread_id: threadId,
                  ...(parseMode ? { parse_mode: parseMode } : {}),
                  ...(partMarkup ? { reply_markup: partMarkup } : {}),
                }),
                20_000,
                'sendMessage timed out',
              ),
            { chatId: ref.chatId, priority: 'alta' },
          ),
        )
          .then((sent) => {
            if (sent?.message_id) {
              this.#sentTexts.set(`${String(ref.chatId)}:${sent.message_id}`, {
                text: part,
                threadId: threadId ? String(threadId) : undefined,
              });
            }
            if (sent?.message_id && partMarkup) {
              bindMoreButtons(buttons, String(ref.chatId), () =>
                this.#clearKeyboard(ref.chatId, sent.message_id),
              );
              if (hasOpenQuickReply(buttons))
                this.#openQuickReplies.set(String(ref.chatId), sent.message_id);
            }
          })
          .catch((err: unknown) => {
            log.warn('draft final rest failed', { error: describeError(err) });
          });
      }
      return firstEdited;
    });
  }

  /**
   * Delete one of our own messages, so a finished task leaves no progress chatter
   * behind. Same swallow-on-failure contract as editMessageText: cleanup runs at
   * the end of a turn and must never be able to fail it.
   */
  async deleteMessage(chatId: string, messageId: string): Promise<void> {
    const ref = parseMessageRef(chatId, messageId);
    if (!ref) return;
    await this.#throttled(
      () =>
        withTimeout(
          this.#bot.api.deleteMessage(ref.chatId, ref.messageId),
          20_000,
          'deleteMessage timed out',
        ),
      { chatId: ref.chatId, priority: 'normal' },
    ).catch((err: unknown) => {
      log.warn('deleteMessage failed', { error: describeError(err) });
    });
  }

  /**
   * Send a recorded screen clip.
   *
   * `sendVideo` is documented as MPEG4, and x264 in an mp4 container is exactly
   * that. This is the only Bot API mechanism that gives real playback with seeking:
   * streaming frames as photos is capped at one message per second and Telegram
   * re-encodes every one of them, so a "live" screen over photos is neither live nor
   * cheap. The 50MB upload cap is the only documented limit.
   */
  async sendVideo(
    chatId: number,
    bytes: Buffer,
    durationSeconds: number,
    caption: string,
    threadId?: string,
  ): Promise<void> {
    // Mismo tema que el resto de envíos (foto, documento, voz): sin message_thread_id
    // el vídeo de un tema de un grupo con temas caía en «General».
    await this.#throttled(
      () =>
        withTimeout(
          this.#bot.api.sendVideo(chatId, new InputFile(bytes), {
            caption: fitCaption(`${caption} (${Math.round(durationSeconds)}s)`),
            supports_streaming: true,
            message_thread_id: threadId ? Number(threadId) : undefined,
          }),
          120_000,
          'sendVideo timed out',
        ),
      { chatId, priority: 'media' },
    );
  }

  /**
   * Send a file as a document (PDFs and anything else Telegram should not re-encode).
   * The 50MB upload cap is the only documented limit; callers check it first.
   */
  async sendDocumentBytes(
    chatId: number,
    bytes: Buffer,
    filename: string,
    caption: string,
    threadId?: string,
  ): Promise<void> {
    await this.#throttled(
      () =>
        withTimeout(
          this.#bot.api.sendDocument(chatId, new InputFile(bytes, filename), {
            caption: fitCaption(caption),
            message_thread_id: threadId ? Number(threadId) : undefined,
          }),
          120_000,
          'sendDocument timed out',
        ),
      { chatId, priority: 'media' },
    );
  }

  /**
   * Un borrador por chat, tema y sesión (turno): dos conversaciones del mismo
   * chat sin temas no deben editarse la burbuja la una a la otra.
   */
  #draftKey(chatId: number, threadId?: string, session?: string): string {
    return `${chatId}:${threadId ?? ''}:${session ?? ''}`;
  }

  /**
   * Deja constancia visible de que la aprobación caducó y retira los botones.
   *
   * Se hace en dos llamadas porque son dos operaciones distintas en la Bot API: el
   * texto pasa a APPROVAL_EXPIRED_TEXT y `editMessageReplyMarkup` con un teclado vacío borra los
   * botones. Un fallo aquí es cosmético (la aprobación ya se resolvió como denegada),
   * así que se registra y no se propaga.
   */
  /**
   * Quita el «⏳ Sigo esperando…» de una aprobación ya cerrada. Si Telegram no deja
   * borrarlo, se reescribe para que no pida pulsar botones que ya no valen.
   */
  async #retireApprovalNudge(chatId: string, messageId: string): Promise<void> {
    const ref = parseMessageRef(chatId, messageId);
    if (!ref) return;
    const deleted = await this.#throttled(() =>
      withTimeout(
        this.#bot.api.deleteMessage(ref.chatId, ref.messageId),
        20_000,
        'deleteMessage timed out',
      ),
    ).then(
      () => true,
      () => false,
    );
    if (deleted) return;
    await this.#throttled(() =>
      withTimeout(
        this.#bot.api.editMessageText(ref.chatId, ref.messageId, APPROVAL_NUDGE_CLOSED_TEXT),
        20_000,
        'editMessageText timed out',
      ),
    ).catch((err: unknown) => {
      log.warn('approval nudge cleanup failed', { error: describeError(err) });
    });
  }

  async #markApprovalExpired(chatId: string, messageId: string): Promise<void> {
    const ref = parseMessageRef(chatId, messageId);
    if (!ref) return;
    await this.#throttled(() =>
      withTimeout(
        this.#bot.api.editMessageText(ref.chatId, ref.messageId, APPROVAL_EXPIRED_TEXT),
        20_000,
        'editMessageText timed out',
      ),
    ).catch((err: unknown) => {
      if (isDraftEditRefusal(err)) return;
      log.warn('approval expiry stamp failed', { error: describeError(err) });
    });
    // Los dobles de prueba antiguos no implementan este método; en el bot real
    // siempre existe. Sin la comprobación, un doble incompleto solo generaría
    // reintentos inútiles de un TypeError.
    if (typeof this.#bot.api.editMessageReplyMarkup !== 'function') return;
    await this.#throttled(() =>
      withTimeout(
        this.#bot.api.editMessageReplyMarkup(ref.chatId, ref.messageId, {
          reply_markup: { inline_keyboard: [] },
        }),
        20_000,
        'editMessageReplyMarkup timed out',
      ),
    ).catch((err: unknown) => {
      if (isDraftEditRefusal(err)) return;
      log.warn('approval expiry keyboard clear failed', { error: describeError(err) });
    });
  }

  /**
   * Space (by lane), and retry one API call.
   *
   * `retry_after` is obeyed exactly as Telegram documents it; 5xx and network errors
   * get exponential backoff instead, because they carry no `retry_after` and
   * retrying immediately just hits the same failing endpoint again.
   *
   * The retries are FINITE and share a deadline. Before this, a dead endpoint (or a
   * 429 with a long retry_after) retried forever inside the single global send gate:
   * one stuck call froze every chat, and the turn waiting on the send could not be
   * stopped. Failing after a bounded wait is always better than never answering.
   */
  async #throttled<T>(
    call: () => Promise<T>,
    opts?: { chatId?: number | string; priority?: SendPriority; createsMessage?: boolean },
  ): Promise<T> {
    const deadline = Date.now() + SEND_MAX_TOTAL_MS;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#sendLanes.run(
          opts?.chatId === undefined ? GLOBAL_KEY : String(opts.chatId),
          opts?.priority ?? 'normal',
          call,
          { deadline },
        );
      } catch (caught) {
        let err = caught;
        // Se agotó la espera de un envío, pero la petición sigue viva: se espera su
        // respuesta un rato más. Si llega, el mensaje está entregado UNA vez; si falla
        // sin haber salido, se reintenta; si sigue sin saberse, no se repite.
        const pending = (err as { pending?: Promise<T> } | null)?.pending;
        if (pending && sendMayHaveArrived(err)) {
          const late = await settleWithin(
            pending,
            Math.min(SEND_LATE_GRACE_MS, Math.max(0, deadline - Date.now())),
          );
          if (late.state === 'ok') {
            log.info('telegram send answered late; delivered once, not resending', {
              error: describeError(err),
            });
            return late.value;
          }
          if (late.state === 'error') err = late.error;
        }
        // Algunos errores de transporte no mencionan el método. Si sabemos que
        // crea un mensaje, la ausencia del nombre no basta para darlo por fallido.
        const uncertain = opts?.createsMessage
          ? !sendDefinitelyFailed(err)
          : sendMayHaveArrived(err);
        const wait = uncertain ? null : backoffFor(err, attempt);
        if (wait === null || attempt + 1 >= SEND_MAX_ATTEMPTS || Date.now() + wait > deadline) {
          if (uncertain) {
            log.warn('telegram send may have arrived; not resending to avoid a duplicate', {
              error: describeError(err),
            });
          }
          throw err;
        }
        log.warn('telegram send failed, retrying', { attempt, wait, error: describeError(err) });
        await sleep(wait);
      }
    }
  }

  /**
   * Send synthesised speech.
   *
   * Documented since Bot API 7.3: `sendVoice` accepts ogg/opus, mp3 and m4a. A voice
   * bubble is what the user expects back for a voice note; `sendAudio` would render
   * the same bytes in the music player behind a title bar. The buffer is uploaded
   * rather than passed by URL, because the URL path documents an ogg/1MB cap that
   * would demote an mp3 to a plain attachment.
   */
  async #sendAudio(chatId: number, audio: ChannelAudio, threadId?: string): Promise<string | null> {
    const bytes = Buffer.from(audio.data, 'base64');
    if (bytes.length === 0) {
      log.warn('voice output rejected: empty bytes');
      return null;
    }
    const duration = audio.durationSeconds;
    const sent = await this.#throttled(
      () =>
        withTimeout(
          this.#bot.api.sendVoice(
            chatId,
            new InputFile(bytes, audio.mimeType === 'audio/wav' ? 'voice.wav' : 'voice.mp3'),
            {
              duration: duration && duration > 0 ? Math.ceil(duration) : undefined,
              caption: audio.durationSeconds
                ? `. ${Math.round(audio.durationSeconds)}s`
                : undefined,
              message_thread_id: threadId ? Number(threadId) : undefined,
            },
          ),
          60_000,
          'sendVoice timed out',
        ),
      { chatId, priority: 'media' },
    ).catch((err: unknown) => {
      // The text already went out, so a failed attachment is a degraded reply rather
      // than a failed one. Log and move on.
      log.warn('voice send failed', { error: describeError(err) });
      return null;
    });
    return sent?.message_id ? String(sent.message_id) : null;
  }

  /**
   * Download any file by id: photos, voice notes, documents.
   *
   * Two-step by Bot API contract: `getFile` first for the real path, then the file
   * endpoint. (The old code pasted the file_id where the path goes, so every photo
   * silently 404'd.)
   */
  async downloadFile(fileId: string, limitBytes = 20_000_000): Promise<Buffer | null> {
    const file = await withTimeout(
      this.#bot.api.getFile(fileId),
      15_000,
      'getFile timed out',
    ).catch(() => null);
    if (!file?.file_path) return null;
    const url = `https://api.telegram.org/file/bot${this.#options.token}/${file.file_path}`;
    // Al rendirse, también corta la conexión: sin señal, una descarga colgada seguía
    // abierta para siempre aunque ya hubiéramos devuelto null.
    const abort = new AbortController();
    return withTimeout(
      fetch(url, { signal: abort.signal }).then(async (r) => {
        if (!r.ok) throw new Error(`file download: HTTP ${r.status}`);
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > limitBytes) throw new Error(`file exceeds ${limitBytes} bytes`);
        return buf;
      }),
      60_000,
      'file download timed out',
    ).catch(() => {
      abort.abort();
      return null;
    });
  }

  /**
   * Show that the bot is working on something. Telegram expires the indicator after
   * about five seconds, so long tasks refresh it. It carries no content, which is
   * what makes it safe to call blindly.
   */
  async action(
    chatId: string,
    action:
      | 'typing'
      | 'upload_photo'
      | 'upload_voice'
      | 'upload_video'
      | 'upload_document' = 'typing',
  ): Promise<void> {
    const id = Number(chatId);
    if (!Number.isFinite(id)) return;
    await withTimeout(
      this.#bot.api.sendChatAction(id, action),
      15_000,
      'sendChatAction timed out',
    ).catch(() => {});
  }

  async stop(strict = false): Promise<void> {
    // Un texto largo retenido a la espera de su continuación no se pierde al parar.
    const handlers = this.#handlers;
    if (handlers) for (const key of [...this.#splitHeld.keys()]) this.#flushSplit(key, handlers);
    if (handlers) for (const key of [...this.#albumHeld.keys()]) this.#flushAlbum(key, handlers);
    this.#stopped = true;
    this.#ready = false;
    // Las respuestas recientes quedan en disco: un 👎 tras reiniciar aún las encuentra.
    await this.#sentTexts.flush();
    if (this.#retryTimer) {
      clearTimeout(this.#retryTimer);
      this.#retryTimer = null;
    }
    // grammY's bot.stop() ends with one last getUpdates (to confirm the offset)
    // that has no time limit of its own: with Telegram unreachable it could hold
    // the whole shutdown. Bounded: past STOP_MAX_MS we stop waiting; strict
    // callers hear it as an unconfirmed close, everyone else moves on.
    await withTimeout(this.#bot.stop(), STOP_MAX_MS, 'bot.stop timed out').catch(
      (error: unknown) => {
        if (strict)
          throw new Error('No se pudo confirmar el cierre de polling Telegram.', { cause: error });
      },
    );
  }

  /**
   * Photos go through the generic downloader. It stays a named method because the
   * photo path is called on every image the user sends and a failure there has a
   * different consequence (an image-less turn) than an audio failure.
   */
  async downloadPhoto(fileId: string): Promise<Buffer | null> {
    return this.downloadFile(fileId, 20_000_000);
  }
}

/**
 * Matches `/stop`, with or without the `@botname` suffix Telegram appends in
 * groups, and with or without trailing text. The old exact-match missed
 * `/stop@asistenta_personal_bot` entirely.
 */
const STOP_COMMAND = /^\/stop(@\w+)?(\s|$)/i;
export function isStopCommand(text: string): boolean {
  return STOP_COMMAND.test(text.trim());
}

/** Pieza que puede ir en un álbum retenido: foto, vídeo/GIF, documento o audio. */
function isAlbumMedia(msg: {
  photo?: unknown[];
  video?: unknown;
  animation?: unknown;
  document?: unknown;
  audio?: unknown;
}): boolean {
  return Boolean(msg.photo?.length || msg.video || msg.animation || msg.document || msg.audio);
}

/**
 * Whether a group message is addressed to the bot: an @mention of its username or
 * a reply to one of its messages. Anything else in a group is someone else's
 * conversation and must not start a run.
 *
 * The mention is matched as a whole username and case-insensitively (Telegram
 * usernames are), so `@Asistenta_bot` counts and `@asistenta_bot2` does not. A
 * reply only counts when it answers THIS bot (`botId`); a reply to any other bot
 * in the group used to start a run.
 */
export function isAddressedToBot(
  text: string,
  message: { reply_to_message?: unknown },
  botUsername: string,
  botId?: number,
): boolean {
  const name = botUsername.replace(/[^A-Za-z0-9_]/g, '');
  if (name && new RegExp(`(^|[^A-Za-z0-9_])@${name}(?![A-Za-z0-9_])`, 'i').test(text)) return true;
  const reply = message.reply_to_message as
    | { from?: { is_bot?: boolean; id?: number } }
    | undefined;
  if (reply?.from?.is_bot !== true) return false;
  return botId === undefined || reply.from.id === botId;
}

/**
 * Parse the string message references the channel layer carries into the numeric
 * pair the Bot API needs. Returns null when either side cannot name a real message,
 * so a caller can skip a doomed edit instead of throwing mid-cleanup. Group chats
 * use negative chat ids, so only zero is excluded there; message ids are positive.
 */
export function parseMessageRef(
  chatId: string,
  messageId: string,
): { chatId: number; messageId: number } | null {
  const chat = chatId.trim();
  const message = messageId.trim();
  if (chat === '' || message === '') return null;
  const chatNum = Number(chat);
  const messageNum = Number(message);
  if (!Number.isSafeInteger(chatNum) || chatNum === 0) return null;
  if (!Number.isSafeInteger(messageNum) || messageNum <= 0) return null;
  return { chatId: chatNum, messageId: messageNum };
}

/**
 * Scoped approve payloads must be read before the legacy one, or `approve:once:x`
 * would fall through and be mistaken for an id of `once:x`.
 */
const SCOPED_APPROVAL_PREFIXES: ReadonlyArray<readonly [string, ApprovalScope]> = [
  ['approve:once:', 'once'],
  ['approve:session:', 'session'],
  ['approve:always:', 'always'],
];

/**
 * Parse one inline-button callback payload into the approval it answers and the
 * scope the human chose.
 *
 * Takes the four button payloads (`approve:once:<id>`, `approve:session:<id>`,
 * `approve:always:<id>`, `deny:<id>`) plus the pre-scope `approve:<id>`, kept as
 * `scope: 'once'` so buttons already sitting in a chat still work. `deny` has no
 * scope of its own and is reported as `'once'`, which is exactly the shape a
 * refusal takes downstream (`{ approved: false, scope: 'once' }`). The id is the
 * rest of the payload verbatim, colons included, exactly as the old handler read
 * it. Anything else is foreign callback data and returns null, so a stray button
 * can never resolve somebody's pending approval by accident.
 */
export function parseApprovalCallback(data: string): { id: string; scope: ApprovalScope } | null {
  for (const [prefix, scope] of SCOPED_APPROVAL_PREFIXES) {
    if (data.startsWith(prefix)) {
      const id = data.slice(prefix.length);
      return id === '' ? null : { id, scope };
    }
  }
  const verb = data.startsWith('approve:') ? 'approve' : data.startsWith('deny:') ? 'deny' : null;
  if (!verb) return null;
  const id = data.slice(verb.length + 1);
  return id === '' ? null : { id, scope: 'once' };
}

/**
 * Aviso al pulsar un botón de una aprobación que ya no espera respuesta (resuelta,
 * caducada o de otro chat). Antes salía en inglés, lo único en inglés del bot.
 */
export const NOT_PENDING = 'Esta solicitud ya no está pendiente.';

/** Spanish verdicts, one per scope. */
const DECISION_LABELS: Record<ApprovalScope, string> = {
  once: '✅ Aprobado para esta vez',
  session: '✅ Aprobado por ahora',
  always: '✅ Aprobado siempre',
};

/**
 * The verdict line, shared by the callback toast and the fallback edit so the two
 * can never disagree about what was decided. Spanish because it is user-facing.
 */
function decisionLabel(choice: ApprovalChoice): string {
  if (!choice.approved) return '❌ Denegado';
  return DECISION_LABELS[choice.scope];
}

/**
 * One button per entry, in order, with the action's own callback data verbatim.
 *
 * The previous version searched for a button whose `action` literally equalled
 * 'approve', which never matched (actions are UUIDs), so it appended every button
 * twice *and* prefixed all of them with `approve:` — which meant the Deny button
 * approved. Callback data is passed through untouched and the decision is carried
 * inside it, so there is exactly one place that decides approve vs deny.
 */

/** Botones de respuesta rápida aún por pulsar («Sí/No», opciones de «¿A o B?»). */
export function hasOpenQuickReply(buttons: Array<{ action: string }> | undefined): boolean {
  return (buttons ?? []).some(
    (b) => b.action.startsWith(QUICK_REPLY_PREFIX) && b.action !== QUICK_REPLY_DONE,
  );
}

/** `chatTitle` de un grupo o canal (Telegram lo trae en `chat.title`); nada en privado. */
export function withChatTitle(chat: unknown): { chatTitle?: string } {
  if (!chat || typeof chat !== 'object') return {};
  const c = chat as { type?: unknown; title?: unknown };
  if (c.type === 'private' || typeof c.title !== 'string' || !c.title.trim()) return {};
  return { chatTitle: c.title };
}

export function buildKeyboard(
  buttons: Array<{ label: string; action: string }>,
  buttonsPerRow?: number,
): InlineKeyboard {
  const kb = new InlineKeyboard();
  // Hasta dos botones van en una fila; con más, filas de dos. Los cuatro botones de
  // una aprobación en una sola fila se truncaban en el móvil («Esta se…», «Siem…») y
  // era fácil pulsar el vecino. El orden y el callback_data no cambian. La bandeja
  // pide 3 (los tres botones cortos de una misma cosa); nunca más de 4.
  const perRow =
    buttonsPerRow && Number.isInteger(buttonsPerRow) ? Math.min(4, Math.max(1, buttonsPerRow)) : 2;
  usableButtons(buttons).forEach((b, i) => {
    if (i > 0 && i % perRow === 0) kb.row();
    // «url:https://…»: botón que abre el enlace (las noticias de «Tus temas»).
    if (b.action.startsWith('url:')) kb.url(b.label, b.action.slice(4));
    else if (b.action.startsWith('webapp:')) kb.webApp(b.label, b.action.slice(7));
    else kb.text(b.label, b.action);
  });
  return kb;
}

/**
 * Telegram caps a message at 4096 chars, so longer text is split.
 *
 * Antes se cortaba cada `size` puntos de código a ciegas: una respuesta larga llegaba
 * partida a mitad de palabra («recordator» / «io») o dentro de un bloque de código, y el
 * segundo mensaje empezaba con medio término. Ahora cada corte busca, por orden, el último
 * salto de párrafo, de línea, final de frase o espacio dentro de la ventana (siempre que
 * deje al menos media ventana de texto, para no generar trozos ridículos) y solo corta a
 * ciegas cuando no hay ninguno. Un bloque ``` abierto en el corte se cierra en ese mensaje
 * y se reabre en el siguiente, así ningún mensaje queda con el código a medio formatear.
 *
 * Se corta siempre entre puntos de código: cortar a mitad de un emoji deja un surrogate
 * suelto y un carácter de reemplazo en el chat. Con `utf16` el tamaño se mide como
 * Telegram (unidades UTF-16, un emoji astral cuenta 2); sin ella, en puntos de código.
 */
/** Lo mínimo de la Bot API que necesita {@link configureCommandMenu}. */
export interface CommandMenuApi {
  setMyCommands(commands: Array<{ command: string; description: string }>): Promise<unknown>;
  setChatMenuButton(opts: { menu_button: { type: 'commands' } }): Promise<unknown>;
}

/**
 * Publica el menú de comandos (en el orden de TELEGRAM_COMMANDS, que va por uso) y
 * fija el botón «Menú» junto al cuadro de texto para que abra ESA lista. Explícito:
 * si alguna vez se configuró otro botón (una web app desde BotFather), el menú
 * quedaba escondido aunque setMyCommands funcionara. Nunca lanza: un fallo aquí no
 * puede impedir que el bot arranque.
 */
export async function configureCommandMenu(api: CommandMenuApi): Promise<boolean> {
  try {
    await api.setMyCommands(TELEGRAM_COMMANDS.map((command) => ({ ...command })));
    await api.setChatMenuButton({ menu_button: { type: 'commands' } });
    return true;
  } catch (err) {
    log.warn('telegram command menu not set', { error: describeError(err) });
    return false;
  }
}

/** Telegram's 400 for markup it cannot parse (HTML parse mode). */
export function isEntityParseError(err: unknown): boolean {
  return (
    err instanceof GrammyError &&
    err.error_code === 400 &&
    /parse entities|can't find end|unsupported start tag|unexpected end tag|entity/i.test(
      err.description,
    )
  );
}

export function chunkText(
  text: string,
  size: number,
  opts: { marks?: boolean; utf16?: boolean } = {},
): string[] {
  // Telegram mide en unidades UTF-16 (un emoji astral cuenta 2): con `utf16` se cuenta
  // igual, aunque los cortes siguen cayendo entre puntos de código.
  const len = (s: string): number => (opts.utf16 ? s.length : Array.from(s).length);
  if (len(text) <= size) return [text];
  const out: string[] = [];
  let rest = text;
  let reopen: string | null = null;
  let reopenBold = false;
  while (rest.length > 0) {
    const prefix: string = reopen ? `${reopen}\n` : reopenBold ? BOLD : '';
    if (len(prefix + rest) <= size) {
      out.push(prefix + rest);
      break;
    }
    const budget = Math.max(1, size - len(prefix));
    const split = (units: number) => splitAt(rest, units, prefix, opts.utf16);
    let piece = split(budget);
    let body: string = prefix + piece.head;
    reopen = piece.fence;
    if (reopen && len(prefix) + FENCE_CLOSE_LENGTH < size) {
      // Al reservar el cierre, el nuevo corte puede caer antes de la apertura.
      piece = split(budget - FENCE_CLOSE_LENGTH);
      body = prefix + piece.head;
      reopen = piece.fence;
      // telegramHtml reconoce ambos delimitadores de tres caracteres como cierre.
      if (reopen) body += reopen.startsWith('~') ? '\n~~~' : '\n```';
    } else {
      reopen = null;
    }
    // Con marcas (HTML), una **negrita** partida a mitad de línea se cierra al final
    // de este trozo y se reabre en el siguiente; si no, cada trozo pierde la suya.
    reopenBold = false;
    if (opts.marks && !reopen && piece.midLine && boldOpen(body)) {
      if (len(body) + BOLD.length > size) {
        piece = split(Math.max(1, budget - BOLD.length));
        body = prefix + piece.head;
      }
      if (piece.midLine && boldOpen(body) && !openFence(body)) {
        body = body.endsWith(BOLD) ? body.slice(0, -BOLD.length) : body + BOLD;
        reopenBold = true;
      }
    }
    if (body.trim()) out.push(body);
    // Si lo siguiente ya era el cierre, el que añadimos lo sustituye:
    // reabrir ahora crearía un bloque vacío y una línea extra al copiar.
    const following = reopen && !piece.midLine ? afterClosingFence(piece.rest) : null;
    if (following !== null) reopen = null;
    rest = following ?? piece.rest;
  }
  return out;
}

const BOLD = '**';
const FENCE_CLOSE_LENGTH = '\n```'.length;
const LEADING_BREAKS = /^(?:[ \t]*\r?\n)+/u;

/** Devuelve la prosa posterior al cierre, o null si aún queda código. */
function afterClosingFence(text: string): string | null {
  const end = text.indexOf('\n');
  if (!FENCE_LINE.test(end < 0 ? text : text.slice(0, end))) return null;
  return end < 0 ? '' : text.slice(end).replace(LEADING_BREAKS, '');
}

/** ¿Queda un `**` sin pareja en la última línea (fuera de bloques y de `código`)? */
function boldOpen(text: string): boolean {
  if (openFence(text) !== null) return false;
  const last = text.slice(text.lastIndexOf('\n') + 1);
  const marks = last.replace(/`[^`\n]+`/g, '').match(/\*\*/g) ?? [];
  return marks.length % 2 === 1;
}

/** Misma sintaxis que telegramHtml; conserva la marca de apertura y su lenguaje. */
function openFence(text: string): string | null {
  let opening: string | null = null;
  for (const line of text.split('\n')) {
    if (FENCE_LINE.test(line)) opening = opening ? null : line.trim();
  }
  return opening;
}

/**
 * Corta `text` en un trozo de como mucho `units` puntos de código (o unidades UTF-16 si
 * `utf16`) y el resto.
 *
 * Prefiere, por orden, salto de párrafo, salto de línea, fin de frase y espacio, siempre
 * que el trozo conserve al menos media ventana; si no hay ninguno, corta a ciegas.
 */
function splitAt(
  text: string,
  units: number,
  prefix: string,
  utf16 = false,
): { head: string; rest: string; midLine: boolean; fence: string | null } {
  const points = Array.from(text);
  const budget = utf16 ? pointsWithin(points, units) : units;
  const window = points.slice(0, budget + 1).join('');
  const minimum = Math.floor(budget / 2);
  const rules: Array<{ pattern: RegExp; after: boolean }> = [
    { pattern: /\r?\n[ \t]*\r?\n/gu, after: false },
    { pattern: /\r?\n/gu, after: false },
    { pattern: /[.!?…:;](?=\s)/gu, after: true },
    { pattern: /\s/gu, after: false },
  ];
  let cut = budget;
  for (const { pattern, after } of rules) {
    let best = -1;
    for (const match of window.matchAll(pattern)) {
      const at = Array.from(window.slice(0, match.index ?? 0)).length + (after ? 1 : 0);
      if (at <= budget && at >= minimum && at > 0) best = at;
    }
    if (best > 0) {
      cut = best;
      break;
    }
  }
  cut = outsideMdLink(points, cut);
  cut = outsideBareUrl(points, cut, units, prefix, utf16);
  cut = beforeArtificialFence(points, cut);
  const head = points.slice(0, cut).join('');
  const tail = points.slice(cut).join('');
  const fence = openFence(prefix + head);
  if (fence) {
    // No dejemos la apertura sola al final de la prosa: ese <pre> vacío
    // introduciría un salto extra antes de la primera línea de código.
    const lineStart = head.lastIndexOf('\n') + 1;
    if (lineStart > 0 && FENCE_LINE.test(head.slice(lineStart))) {
      return {
        head: head.slice(0, lineStart).trimEnd(),
        rest: text.slice(lineStart),
        midLine: false,
        fence: null,
      };
    }
    // La frontera entre bloques sustituye solo UN salto. En código, incluso
    // los espacios finales, las líneas vacías y la sangría son parte del texto.
    const rest = tail.replace(/^\r?\n/u, '');
    return { head, rest, midLine: rest === tail, fence };
  }
  // En prosa el espacio entre palabras se consume solo a mitad de línea:
  // tras un salto sería la sangría de la siguiente línea.
  const midLine = cut < points.length && !/^[ \t]*\r?\n/u.test(tail);
  const rest = midLine ? tail.replace(/^ (?=\S)/u, '') : tail.replace(LEADING_BREAKS, '');
  return { head: head.trimEnd() || head, rest, midLine, fence };
}

/** Un corte a mitad de línea no debe convertir código literal en una cerca Markdown. */
function beforeArtificialFence(points: string[], cut: number): number {
  let markerStart = cut;
  while (markerStart < points.length && /[ \t]/u.test(points[markerStart] ?? '')) markerStart++;
  if (points[markerStart] !== '`' && points[markerStart] !== '~') return cut;
  let end = markerStart;
  while (end < points.length && points[end] !== '\n') end++;
  if (!FENCE_LINE.test(points.slice(cut, end).join(''))) return cut;
  // Dejamos un carácter visible al comienzo de la continuación; la sangría sola
  // no basta porque el formateador acepta cercas con espacio inicial.
  let previous = cut - 1;
  while (previous >= 0 && points[previous] !== '\n' && /\s/u.test(points[previous] ?? ''))
    previous--;
  if (previous <= 0 || points[previous] === '\n') return cut;
  const suffix = points.slice(previous, end).join('');
  if (!FENCE_LINE.test(suffix)) return previous;
  // Retroceder dentro de una racha de marcas iguales aún puede parecer una cerca.
  const marker = points[previous];
  while (previous > 0 && points[previous] === marker) previous--;
  return previous > 0 &&
    points[previous] !== '\n' &&
    !FENCE_LINE.test(points.slice(previous, end).join(''))
    ? previous
    : cut;
}

/** Cuántos puntos de código caben en `units` unidades UTF-16 (al menos 1: siempre se avanza). */
function pointsWithin(points: string[], units: number): number {
  let used = 0;
  let count = 0;
  for (const point of points) {
    if (used + point.length > units) break;
    used += point.length;
    count += 1;
  }
  return Math.max(1, count);
}

/** Enlace markdown `[texto](url)` como lo convierte telegramHtml (formatters.ts). */
const MD_LINK_SPAN = /\[[^\]\n]+\]\(https?:\/\/(?:[^\s()<>"]|\([^\s()<>"]*\))+\)/gu;

/**
 * Si el corte (en puntos de código) cae dentro de un enlace `[texto](url)`, lo
 * adelanta al inicio del enlace para que salga entero en el trozo siguiente: partido,
 * Telegram enseñaría «[texto» en un mensaje y «resto](https://…)» en el otro. Un enlace
 * que empieza el trozo (más largo que la ventana) se corta igual: no hay otra.
 */
function outsideMdLink(points: string[], cut: number): number {
  const scope = points.slice(0, cut + 1).join('');
  if (!scope.includes('[')) return cut;
  const lookahead = points.slice(0, cut + 2100).join('');
  for (const match of lookahead.matchAll(MD_LINK_SPAN)) {
    const start = Array.from(lookahead.slice(0, match.index ?? 0)).length;
    if (start >= cut) break;
    const end = start + Array.from(match[0]).length;
    if (cut < end) return start > 0 ? start : cut;
  }
  return cut;
}

/** Fin de una URL desnuda; los paréntesis también pueden formar parte de la URL. */
const URL_BOUNDARY = /[\s<>"`]/u;

/**
 * Un enlace directo (p. ej. descarga larga) puede empezar antes de media ventana y
 * acabar después del máximo. Saltarse el umbral de media ventana conserva la URL
 * clicable/copiable, pero solo si cabe entera en el siguiente trozo. No alteramos
 * los cortes de código ni el avance para una URL que no cabe en ningún mensaje.
 */
function outsideBareUrl(
  points: string[],
  cut: number,
  units: number,
  prefix: string,
  utf16: boolean,
): number {
  let start = cut;
  while (start > 0 && !URL_BOUNDARY.test(points[start - 1] ?? '')) start--;
  let end = cut;
  const limit = Math.min(points.length, cut + units + 1);
  while (end < limit && !URL_BOUNDARY.test(points[end] ?? '')) end++;
  const token = points.slice(start, end).join('');
  const scheme = /\bhttps?:\/\/./iu.exec(token);
  if (!scheme) return cut;

  let from = start + Array.from(token.slice(0, scheme.index)).length;
  const before = points[from - 1];
  if (before === '<' && points[end] === '>') {
    from--;
    end++;
  } else if (before === '(' && points[end - 1] === ')') {
    from--;
  }
  if (from <= 0 || from >= cut || end <= cut) return cut;
  const span = points.slice(from, end);
  if ((utf16 ? span.join('').length : span.length) > units) return cut;
  if (openFence(prefix + points.slice(0, from).join(''))) return cut;
  return from;
}

const AUDIO_FILE_NAME = /\.(?:mp3|m4a|aac|ogg|oga|opus|wav|flac|amr|wma)$/i;

/**
 * Is a Telegram document really an audio recording?
 *
 * "Send as file" turns a voice note, an mp3 or a WhatsApp export into a document, and
 * the document road neither saves it for /play nor transcribes it. The MIME type is
 * the evidence; when Telegram sends a generic type, the extension decides.
 */
export function isAudioDocument(doc: { mime_type?: string; file_name?: string }): boolean {
  const mime = (doc.mime_type ?? '').toLowerCase();
  if (mime.startsWith('audio/') || mime === 'application/ogg') return true;
  if (mime && mime !== 'application/octet-stream') return false;
  return AUDIO_FILE_NAME.test(doc.file_name ?? '');
}

/** Tope de Telegram para el pie de un archivo, en unidades UTF-16 (como cuenta Telegram). */
export const CAPTION_MAX = 1024;

/**
 * Pie de archivo dentro del tope de Telegram.
 *
 * Antes se cortaba con slice a 1024 a ciegas: cortaba a media palabra sin avisar y podía partir
 * un emoji (par sustituto) y dejar medio carácter, que Telegram rechaza o pinta como
 * «�». Ahora corta en el último espacio de la ventana (si no queda demasiado corto),
 * nunca parte un par sustituto y termina en «…» para que se vea que falta algo.
 */
export function fitCaption(text: string, max = CAPTION_MAX): string {
  if (text.length <= max) return text;
  let cut = max - 1; // sitio para «…»
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1; // no dejar medio emoji
  const space = text.lastIndexOf(' ', cut);
  if (space > max * 0.8) cut = space;
  return `${text.slice(0, cut).trimEnd()}…`;
}

/** Tiempo que se espera a la orden antes de contestar «Enviando…» al botón. */
const TV_BUTTON_ACK_MS = 2500;
/** Lo que cabe en el aviso de un botón (Telegram corta en 200). */
const TV_BUTTON_NOTICE_MAX = 190;
const TV_BUTTON_SENDING = 'Enviando a la tele…';
const UPDATE_BUTTON_STALE = 'Este botón ya no sirve. Escribe /actualizacion para ver cómo va.';
const UPDATE_BUTTON_FAILED = 'No he podido buscar la actualización. En el PC: pa autoupdate now.';
const TV_BUTTON_STALE =
  'Este botón ya no sirve. Dime qué hago con la tele, por ejemplo «abre Netflix».';
/**
 * Botones que Telegram acepta: texto visible y callback_data de 1 a 64 bytes. Un solo
 * botón fuera de eso hacía que Telegram rechazara el mensaje entero (BUTTON_DATA_INVALID)
 * y el dueño no recibía ni el texto; ahora ese botón se omite y el mensaje llega.
 */
export function usableButtons<T extends { label: string; action: string }>(buttons: T[]): T[] {
  return buttons.filter((b) => {
    if (!b.label?.trim()) return false;
    // Un botón-enlace lleva la URL, no un callback: https y como mucho 2048 bytes.
    if (b.action?.startsWith('url:'))
      return /^url:https:\/\/\S+$/.test(b.action) && Buffer.byteLength(b.action, 'utf8') <= 2052;
    // «webapp:https://…»: abre una Mini App de Telegram (el panel por Tailscale).
    if (b.action?.startsWith('webapp:'))
      return /^webapp:https:\/\/\S+$/.test(b.action) && Buffer.byteLength(b.action, 'utf8') <= 2055;
    const bytes = Buffer.byteLength(b.action ?? '', 'utf8');
    return bytes >= 1 && bytes <= 64;
  });
}

/**
 * Corta un texto a `max` unidades sin partir un emoji (par sustituto) por la mitad:
 * un `slice` a ciegas dejaba medio emoji al final y Telegram lo enseñaba como «�».
 */
export function clipTelegramText(text: string, max = 4000): string {
  if (text.length <= max) return text;
  let cut = max;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return text.slice(0, cut);
}

/** Límite de Telegram para el texto de un mensaje (y de una edición). */
const DRAFT_MAX_CHARS = 4096;

/**
 * Recorta el texto de un borrador al límite de Telegram, terminando en «…».
 * No parte un par sustituto (emoji) por la mitad.
 */
export function clipDraftText(text: string): string {
  if (text.length <= DRAFT_MAX_CHARS) return text;
  let cut = DRAFT_MAX_CHARS - 1;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return `${sliceSafe(text, cut)}…`;
}

/** Desde aquí un texto puede ser el primer trozo de uno que Telegram partió (4096). */
export const SPLIT_TEXT_MIN_CHARS = 3500;
/** Cierra un reenvío cuando el dueño escribe justo detrás: lo que sigue ya es suyo. */
export const FORWARDED_END = '[Fin del mensaje reenviado; lo que sigue lo escribe el dueño]';
/** Lo que se espera a la continuación de un texto partido. */
const SPLIT_TEXT_WAIT_MS = 1500;
/** Espera tras la última foto de un álbum (Telegram las manda casi seguidas). */
const ALBUM_WAIT_MS = 1200;
/** Un álbum de Telegram tiene como mucho 10 fotos. */
const ALBUM_MAX_PHOTOS = 10;
/** Aviso único de un álbum con vídeos: las fotos y el texto sí se leen. */
export const ALBUM_VIDEO_NOTE =
  'Aún no puedo ver vídeos ni GIF: del álbum te contesto a las fotos y al texto.';
/** Igual, cuando otro vídeo del mismo álbum sí se ha oído (los de más de 20 MB o un GIF no). */
export const ALBUM_VIDEO_PARTIAL_NOTE =
  'Alguno de los vídeos del álbum no lo he podido oír (pesa más de 20 MB o es un GIF); te contesto con lo demás.';

/**
 * Las actualizaciones que pide el bot a Telegram: las que escucha `start()`. La lista
 * es explícita porque las reacciones no llegan si no se piden.
 */
export const TELEGRAM_ALLOWED_UPDATES = [
  'message',
  'edited_message',
  'callback_query',
  'message_reaction',
] as const;

/** Botón de respuesta rápida ya usado (o que no se reconoce). */
const QUICK_REPLY_USED = 'Ya está contestado.';

/** Respuesta a un mensaje editado: la edición no se lee como mensaje nuevo. */
export const EDITED_MESSAGE_NOTE =
  'Has editado un mensaje, pero solo leo los nuevos. Si cambia lo que me pides, mándamelo otra vez.';

/** Aviso de un texto editado, con el botón que lo manda corregido. */
export const EDITED_RESEND_NOTE =
  'Has editado un mensaje que ya había leído. Si cambia lo que me pides, toca el botón y lo hago con la versión nueva.';
export const EDIT_RESEND_LABEL = '✏️ Mandar corregido';
export const EDIT_RESEND_PREFIX = 'edres:';
/** Marca del texto reenviado: el asistente sabe que corrige a lo anterior. */
export const EDIT_RESEND_MARK = '[Versión corregida de un mensaje anterior: manda esta]';
const EDIT_RESEND_SENT = 'Mandado ✏️';
const EDIT_RESEND_GONE = 'Esa edición ya no la tengo. Mándamelo como mensaje nuevo.';

/**
 * Aviso para los tipos de mensaje que Asistenta todavía no sabe leer. Solo cubre
 * lo que manda una persona (sticker, vídeo, GIF, contacto, encuesta,
 * dado, historia, juego, factura, contenido de pago, lista de tareas):
 * los mensajes de servicio de un grupo (alguien entra, se fija un mensaje) siguen
 * sin respuesta.
 */
export function unsupportedKindNote(msg: object): string | null {
  if ('sticker' in msg) return 'Aún no sé ver stickers. Si quieres algo, escríbemelo.';
  if ('video' in msg || 'animation' in msg)
    return 'Aún no puedo ver vídeos ni GIF. Cuéntame qué hay o mándame una captura.';
  if ('contact' in msg)
    return 'Aún no sé leer contactos compartidos. Escríbeme el nombre y el número.';
  if ('poll' in msg) return 'Aún no sé leer encuestas. Escríbeme la pregunta.';
  if ('story' in msg) return 'Aún no puedo ver historias. Cuéntame qué hay o mándame una captura.';
  if ('game' in msg) return 'Aún no sé jugar a juegos de Telegram. Si quieres algo, escríbemelo.';
  if ('invoice' in msg)
    return 'Aún no sé leer facturas de Telegram y no pago nada desde aquí. Escríbeme qué necesitas.';
  if ('paid_media' in msg)
    return 'Aún no puedo ver contenido de pago. Cuéntame qué hay o mándame una captura.';
  if ('checklist' in msg)
    return 'Aún no sé leer listas de tareas de Telegram. Escríbemelas como texto.';
  return null;
}

/**
 * Una ubicación compartida (o un sitio, «venue») como texto que el asistente entiende:
 * el nombre y la dirección si Telegram los trae, las coordenadas y un enlace de mapa.
 * Antes se contestaba «aún no sé leer ubicaciones» y había que escribir el sitio a
 * mano. Empieza por «[», así que nunca se toma por un comando. null si no es una
 * ubicación o las coordenadas no son válidas.
 */
export function sharedLocationText(msg: object): string | null {
  const m = msg as {
    location?: { latitude?: unknown; longitude?: unknown; live_period?: unknown };
    venue?: {
      location?: { latitude?: unknown; longitude?: unknown };
      title?: unknown;
      address?: unknown;
    };
  };
  const loc = m.venue?.location ?? m.location;
  const lat = Number(loc?.latitude);
  const lon = Number(loc?.longitude);
  if (!loc || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const clean = (v: unknown): string =>
    typeof v === 'string' ? sliceSafe(v.replace(/[\s[\]«»]+/g, ' ').trim(), 120).trim() : '';
  const title = clean(m.venue?.title);
  const address = clean(m.venue?.address);
  const coords = `${Number(lat.toFixed(6))}, ${Number(lon.toFixed(6))}`;
  const link = `https://www.google.com/maps?q=${Number(lat.toFixed(6))},${Number(lon.toFixed(6))}`;
  const place = [title ? `«${title}»` : '', address].filter(Boolean).join(', ');
  const live =
    !m.venue && typeof m.location?.live_period === 'number' && m.location.live_period > 0
      ? ' (en directo; la sigo para los avisos al llegar)'
      : '';
  const label = m.venue ? 'Sitio compartido' : 'Ubicación compartida';
  return `[${label}${live}: ${place ? `${place} — ` : ''}${coords} — ${link}]`;
}

/**
 * Los enlaces escondidos tras un texto (entidades `text_link` del texto o del pie): «Leer
 * más», un titular enlazado… No van en el texto, así que la bandeja no los veía y un post
 * reenviado de un canal iba a la conversación. Solo http(s), sin repetir, como mucho 10.
 */
export function hiddenLinks(msg: object): string[] {
  const m = msg as { entities?: unknown; caption_entities?: unknown };
  const out: string[] = [];
  for (const list of [m.entities, m.caption_entities]) {
    if (!Array.isArray(list)) continue;
    for (const e of list as Array<{ type?: unknown; url?: unknown }>) {
      if (e?.type !== 'text_link' || typeof e.url !== 'string') continue;
      const url = e.url.trim();
      if (!/^https?:\/\/\S+$/i.test(url) || out.includes(url)) continue;
      out.push(url);
      if (out.length >= 10) return out;
    }
  }
  return out;
}

/**
 * Marca de un mensaje reenviado, con el nombre que Telegram deja ver (persona,
 * remitente oculto, canal o grupo), o null si no es un reenvío. Empieza por «[», así
 * que el texto marcado nunca se toma por un comando.
 */
export function forwardedLabel(msg: object): string | null {
  if (!('forward_origin' in msg)) return null;
  const origin = (msg as { forward_origin?: unknown }).forward_origin as
    | {
        sender_user?: { first_name?: string; last_name?: string };
        sender_user_name?: string;
        chat?: { title?: string };
      }
    | undefined;
  if (!origin) return null;
  const user = origin.sender_user;
  const raw = user
    ? [user.first_name, user.last_name].filter(Boolean).join(' ')
    : (origin.sender_user_name ?? origin.chat?.title ?? '');
  const name = sliceSafe(raw.replace(/[\s[\]]+/g, ' ').trim(), 60).trim();
  return name ? `[Mensaje reenviado de ${name}]` : '[Mensaje reenviado]';
}

/**
 * Cita del mensaje al que se responde, para el modelo: quién lo escribió (o de quién era
 * el reenvío) y su texto en una línea, acotado. Empieza por «[», así que nunca se toma
 * por un comando; es contexto citado, no una petición. null si no tiene texto.
 */
export function replyQuoteNote(reply: object, botId?: number): string | null {
  const r = reply as {
    text?: string;
    caption?: string;
    from?: { id?: number; first_name?: string; last_name?: string };
  };
  const raw = (r.text ?? r.caption ?? sharedLocationText(reply) ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return null;
  const cut = sliceSafe(raw, 300);
  const quoted = cut.length < raw.length ? `${cut.trimEnd()}…` : cut;
  const forwarded = forwardedLabel(reply);
  let who: string;
  if (forwarded) who = `un ${forwarded.slice(1, -1).replace(/^Mensaje/, 'mensaje')}`;
  else if (botId !== undefined && r.from?.id === botId) who = 'tu mensaje';
  else {
    const name = sliceSafe(
      [r.from?.first_name, r.from?.last_name]
        .filter(Boolean)
        .join(' ')
        .replace(/[\s[\]]+/g, ' ')
        .trim(),
      60,
    ).trim();
    who = name ? `un mensaje de ${name}` : 'un mensaje';
  }
  return `[Respondiendo a ${who}: «${quoted}»]`;
}

/**
 * El trozo concreto que Nico citó al responder (Telegram deja seleccionar una parte del
 * mensaje: `quote`), en una línea y acotado. Empieza por «[», así que nunca se toma por
 * un comando. null si la respuesta no cita una parte.
 */
export function quotedPartNote(msg: object): string | null {
  const quote = (msg as { quote?: { text?: unknown } }).quote;
  const text = typeof quote?.text === 'string' ? quote.text : '';
  const raw = text.replace(/\s+/g, ' ').trim();
  if (!raw) return null;
  const cut = sliceSafe(raw, 300);
  const quoted = cut.length < raw.length ? `${cut.trimEnd()}…` : cut;
  return `[Responde en concreto a esta parte: «${quoted}»]`;
}

/**
 * Respuesta a un mensaje de OTRO chat (Telegram: «responder en otro chat»): no hay
 * `reply_to_message`, solo `external_reply` con su origen. Dice de quién era, para que
 * «¿qué opinas?» no parezca salir de la nada; el trozo citado va en `quotedPartNote`.
 */
export function externalReplyNote(msg: object): string | null {
  const ext = (msg as { external_reply?: unknown }).external_reply as
    | {
        origin?: {
          sender_user?: { first_name?: string; last_name?: string };
          sender_user_name?: string;
          sender_chat?: { title?: string };
          chat?: { title?: string };
        };
        chat?: { title?: string };
      }
    | undefined;
  if (!ext || typeof ext !== 'object') return null;
  const o = ext.origin;
  const user = o?.sender_user;
  const raw = user
    ? [user.first_name, user.last_name].filter(Boolean).join(' ')
    : (o?.sender_user_name ?? o?.sender_chat?.title ?? o?.chat?.title ?? ext.chat?.title ?? '');
  const name = sliceSafe(raw.replace(/[\s[\]«»]+/g, ' ').trim(), 60).trim();
  return name
    ? `[Respondiendo a un mensaje de ${name} de otro chat]`
    : '[Respondiendo a un mensaje de otro chat]';
}

/** Aviso para un vídeo, GIF o contenido de pago que llega con texto: se contesta solo al texto. */
export function unseenVideoNote(msg: object): string | null {
  if ('video' in msg || 'animation' in msg)
    return 'Aún no puedo ver vídeos ni GIF: te contesto solo al texto.';
  if ('paid_media' in msg) return 'Aún no puedo ver contenido de pago: te contesto solo al texto.';
  return null;
}
