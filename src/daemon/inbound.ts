/**
 * Piezas del manejo de mensajes entrantes del daemon (antes dentro de
 * serveCommand en cli.ts). Movidas tal cual, sin cambio de comportamiento:
 * cli.ts las usa y el arnés e2e (test/helpers/e2e-core.ts) importa las mismas.
 */

import { preserveQaBatch } from '../channels/qa-origin.js';
import { telegramLinkArgs } from '../channels/telegram-shared.js';
import type { Inbound } from '../channels/types.js';
import { sliceSafe } from '../text.js';
import type { UpdateJournal } from './update-journal.js';

/** Telegram entrega al menos una vez: un update repetido dentro de esta ventana se ignora. */
export const SEEN_MESSAGE_TTL_MS = 3_600_000;
/** Tope de ids recordados; al pasarlo se olvida el más antiguo. */
export const SEEN_MESSAGE_MAX = 2000;

/**
 * ¿Es `key` (`<chatKey>:<messageId>`) un update ya visto hace menos de una hora?
 * Si no lo es, queda apuntado (y se olvida el más antiguo al pasar el tope).
 */
export function isDuplicateUpdate(
  seen: Map<string, number>,
  key: string,
  now: number = Date.now(),
): boolean {
  const seenAt = seen.get(key);
  if (seenAt !== undefined && now - seenAt < SEEN_MESSAGE_TTL_MS) return true;
  seen.set(key, now);
  if (seen.size > SEEN_MESSAGE_MAX) {
    const oldest = seen.keys().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return false;
}

/**
 * Bot de Telegram: su nombre de usuario siempre acaba en «bot» (regla de Telegram), así que
 * una mención a un bot se distingue de la de una persona sin saber el nuestro.
 */
const BOT_MENTION = '@[A-Za-z][A-Za-z0-9_]{1,28}[Bb][Oo][Tt]';
const LEADING_BOT_MENTION = new RegExp(`^${BOT_MENTION}(?![A-Za-z0-9_])[\\s,:;.!]*`, 'u');
const TRAILING_BOT_MENTION = new RegExp(`[\\s,]+${BOT_MENTION}(?=[.!?…]*$)`, 'u');

/**
 * En un grupo el bot solo atiende si lo mencionan, y la mención llega en el texto
 * («@asistenta_bot deja de vigilar», «más @asistenta_bot»). Los atajos sin modelo (deja de
 * vigilar, modo altavoz, «más», «no te entiendo», los disparadores de mensaje…) comparan el
 * texto entero, así que en un grupo no saltaba ninguno, y «deja de vigilar @asistenta_bot»
 * buscaba una vigilancia llamada «@asistenta_bot» (bugs-36). Quita la mención de un bot al
 * principio o al final; la de una persona («@pepe») y la del medio se quedan. Si no queda
 * nada (una foto con solo la mención), devuelve el texto tal cual.
 */
export function sinMencionDelBot(text: string): string {
  const out = text.trim().replace(LEADING_BOT_MENTION, '').replace(TRAILING_BOT_MENTION, '').trim();
  return out ? out : text;
}

/** Lo mínimo de un hilo para encolar turnos: su cola y su generación (/stop la sube). */
export interface QueueableThread {
  tail: Promise<unknown>;
  generation: number;
}

/** Cadena de trabajos del hilo, sin cerrar tanda de mensajes (uso interno). */
function chainThreadWork<T>(
  thread: QueueableThread,
  work: () => Promise<T>,
): Promise<T | undefined> {
  const gen = thread.generation;
  const next = thread.tail.then(async () => {
    if (thread.generation !== gen) return undefined;
    return work();
  });
  thread.tail = next.catch(() => {});
  return next;
}

/**
 * Encola `work` detrás de lo que ya corre en el hilo. Hilos distintos corren a la
 * vez; dentro de un hilo, en orden. Si /stop sube la generación antes de que le
 * toque, el trabajo no corre (devuelve undefined). Un fallo no rompe la cola.
 *
 * Encolar trabajo cierra la tanda de mensajes abierta (ver queueMessageTurn): lo
 * que el usuario escriba después queda detrás de este trabajo, nunca se cuela
 * delante por ir fundido en una tanda anterior.
 */
export function queueThreadTurn<T>(
  thread: QueueableThread,
  work: () => Promise<T>,
): Promise<T | undefined> {
  closeMessageBatch(thread);
  return chainThreadWork(thread, work);
}

interface PendingMessageTurn {
  inbound: Inbound;
  resolve: () => void;
}

interface MessageBatch {
  entries: PendingMessageTurn[];
  /** Un trabajo encolado detrás la cerró: ya no admite más mensajes. */
  closed: boolean;
}

/** Tanda de mensajes abierta por hilo (a lo sumo una). */
const openMessageBatches = new WeakMap<QueueableThread, MessageBatch>();

export function closeMessageBatch(thread: QueueableThread): void {
  const box = openMessageBatches.get(thread);
  if (box) {
    box.closed = true;
    openMessageBatches.delete(thread);
  }
}

/**
 * Turno de mensaje de chat con batching (idea «eventos en ráfaga» del diseño
 * super-agente): si llegan varios mensajes mientras el hilo corre otra cosa, el
 * siguiente turno los funde TODOS en una sola llamada al modelo en vez de gastar
 * un turno por mensaje. `run` recibe los inbounds en orden; con uno solo el
 * comportamiento es exactamente el de antes, sin espera añadida.
 *
 * El orden contra comandos y otros trabajos es estricto: encolar trabajo con
 * queueThreadTurn cierra la tanda abierta, así que un mensaje nunca adelanta a
 * un comando que llegó antes. Lo que llega mientras corre la tanda fundida abre
 * tanda nueva detrás. Con /stop (generación nueva) la tanda no corre.
 */
export function queueMessageTurn(
  thread: QueueableThread,
  inbound: Inbound,
  run: (merged: readonly Inbound[]) => Promise<void>,
  /**
   * ¿Puede `next` unirse a la tanda abierta? Si no, la tanda se cierra (va sola,
   * delante) y `next` abre otra detrás. Sin esto, todo se une (como antes).
   */
  canJoin?: (open: readonly Inbound[], next: Inbound) => boolean,
): Promise<void> {
  let box = openMessageBatches.get(thread);
  if (
    box &&
    canJoin &&
    !canJoin(
      box.entries.map((e) => e.inbound),
      inbound,
    )
  ) {
    closeMessageBatch(thread);
    box = undefined;
  }
  if (!box) {
    const mine: MessageBatch = { entries: [], closed: false };
    box = mine;
    openMessageBatches.set(thread, mine);
    void chainThreadWork(thread, async () => {
      mine.closed = true;
      if (openMessageBatches.get(thread) === mine) openMessageBatches.delete(thread);
      if (mine.entries.length > 0) await run(mine.entries.map((e) => e.inbound));
    }).then(
      () => {
        for (const e of mine.entries) e.resolve();
      },
      () => {
        for (const e of mine.entries) e.resolve();
      },
    );
  }
  return new Promise((resolve) => {
    box.entries.push({ inbound, resolve });
  });
}

/**
 * ¿Puede este mensaje ir fundido con otros? Solo texto: lo que trae foto, audio, vídeo,
 * documento, álbum o ubicación se lee en su propio turno (el turno fundido solo lleva
 * los adjuntos del último, así que los de antes se perdían), y un comando nunca.
 */
export function isBatchableInbound(inbound: Inbound): boolean {
  if (!inbound.text.trim() || inbound.text.trimStart().startsWith('/')) return false;
  for (const [key, value] of Object.entries(inbound)) {
    if (!/file|album|image|photo|audio|video|voice|document|location|sticker/i.test(key)) continue;
    if (Array.isArray(value) ? value.length > 0 : Boolean(value)) return false;
  }
  return true;
}

/**
 * Regla de unión de la tanda: solo texto, y de la misma persona en el mismo chat. En
 * un grupo, el mensaje de otro miembro no puede viajar con la autoridad del último.
 */
export function canJoinMessageBatch(open: readonly Inbound[], next: Inbound): boolean {
  if (!isBatchableInbound(next)) return false;
  return open.every(
    (o) =>
      isBatchableInbound(o) &&
      o.userId === next.userId &&
      o.channel === next.channel &&
      o.chatId === next.chatId,
  );
}

export const BATCH_HEADER =
  '[Varios mensajes seguidos del usuario mientras trabajabas, en orden; contesta a todos juntos]';

/**
 * La tanda → el mensaje que contesta el turno: el último (se le cita a él), con el
 * texto de todos, en orden y separados, cada uno con su hora. Lo que traía cada uno
 * va dentro de SU pieza: la marca de reenviado (y lo que sigue, que es de otra
 * persona, hasta la pieza siguiente) y la cita del mensaje al que respondía si el
 * hilo no la tiene ya (`linked`). Con uno solo sale tal cual.
 */
export function mergeBatchedInbounds(
  items: readonly Inbound[],
  opts: { linked: (inbound: Inbound) => boolean; time: (iso: string) => string },
): Inbound {
  const last = items[items.length - 1] as Inbound;
  if (items.length <= 1) return last;
  const pieces = items.map((item, i) => {
    const at = item.sentAt ?? item.receivedAt;
    const when = at ? ` · ${opts.time(at)}` : '';
    const quote =
      (item.replyQuote && !opts.linked(item) ? `${item.replyQuote}\n` : '') +
      (item.replyQuotePart ? `${item.replyQuotePart}\n` : '');
    return `[Mensaje ${i + 1} de ${items.length}${when}]\n${quote}${item.text}`;
  });
  // Las citas ya van en su pieza; la marca de reenviado, en el texto de la suya.
  const { replyQuote: _quote, replyQuotePart: _part, forwardedFrom: _forwarded, ...rest } = last;
  return preserveQaBatch(items, { ...rest, text: [BATCH_HEADER, ...pieces].join('\n\n') });
}

export interface InboundLog {
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
}

/** Pie de un audio que se recuerda 2 h en disco; los códigos de vinculación no. */
export function audioCaption(text: string): string | undefined {
  const t = text.trim();
  if (!t || telegramLinkArgs(t) !== null) return undefined;
  return t;
}

export interface ReceivedAudioEntry {
  fileId: string;
  mimeType: string;
  messageId: Inbound['messageId'];
  durationSeconds?: number;
  caption?: string;
}

export interface BeginInboundDeps {
  /** Ids ya vistos (ver isDuplicateUpdate). */
  seen: Map<string, number>;
  /**
   * Journal persistente de updates (update-journal.ts): dedup que sobrevive
   * a reinicios y caza lo que quedó a medias. Sin él, solo memoria.
   */
  journal?: UpdateJournal;
  log: InboundLog;
  /** Disparador 'mensaje' del chat (TriggerEngine.emit). */
  emitMessageTrigger: (scope: string, text: string) => Promise<unknown>;
  /** Dónde se contesta la palabra de activación y qué es «el último audio». */
  setLastChat: (chat: { key: string; chatId: string; threadId?: string }) => void;
  /** Guarda el audio recibido (media/recall). */
  recordAudio: (chatKey: string, audio: ReceivedAudioEntry) => void;
}

/**
 * Arranque de cada mensaje entrante del daemon, antes de altavoz y comandos:
 * log, descarte de updates repetidos, disparador 'mensaje' (solo texto que no
 * es comando, sin bloquear), último chat y registro del audio recibido.
 * Devuelve `null` si el update es repetido (no hay que hacer nada más).
 */
export function beginInbound(
  inbound: Inbound,
  chatKey: string,
  deps: BeginInboundDeps,
): { dedupKey: string; interrupted?: boolean } | null {
  deps.log.info('message', {
    chatId: inbound.chatId,
    user: inbound.displayName,
    chars: inbound.text.length,
    hasPhoto: Boolean(inbound.photoFileId),
    hasVoice: Boolean(inbound.audioFileId),
  });

  // Telegram delivers at-least-once; a redelivered update must not run the task
  // twice. Bounded by a one hour TTL, which comfortably outlives a redelivery.
  const dedupKey = `${chatKey}:${inbound.messageId}`;
  if (isDuplicateUpdate(deps.seen, dedupKey)) {
    deps.log.info('duplicate update ignored', { messageId: inbound.messageId });
    return null;
  }
  // Journal en disco ANTES de procesar: si el daemon muere a mitad, al
  // volver se sabe que este mensaje quedó a medias (no se pierde en
  // silencio ni se repite a ciegas: `interrupted` lo decide el llamante).
  if (deps.journal) {
    const claim = deps.journal.claim(dedupKey, inbound.chatId, inbound.messageId);
    if (claim === 'duplicado') {
      deps.log.info('duplicate update ignored (journal)', { messageId: inbound.messageId });
      return null;
    }
    if (claim === 'interrumpido') return { dedupKey, interrupted: true };
  }

  // Disparador 'mensaje': texto normal (nunca un comando) cruza los
  // triggers del chat. No bloquea la respuesta al usuario.
  if (inbound.text && !inbound.text.trimStart().startsWith('/')) {
    void deps.emitMessageTrigger(chatKey, inbound.text).catch((err) => {
      deps.log.warn('trigger mensaje falló', { err: String(err) });
    });
  }

  // Where a wake word gets answered, and what "the last audio" means from now on.
  deps.setLastChat({ key: chatKey, chatId: inbound.chatId, threadId: inbound.threadId });

  // Recorded before the command dispatch, because "/play" typed as the caption of
  // an audio has to be able to find that audio by its own message id.
  if (inbound.audioFileId) {
    deps.recordAudio(chatKey, {
      fileId: inbound.audioFileId,
      mimeType: inbound.audioMimeType ?? 'audio/ogg',
      messageId: inbound.messageId,
      durationSeconds: inbound.audioDurationSeconds,
      // Ni /link ni /start ga_… deben guardar un código de un solo uso en disco.
      caption: audioCaption(inbound.text),
    });
    // El resto de audios de un álbum, cada uno con su message_id: «/play» respondiendo
    // al 2.º soltaba el último (solo se recordaba el primero).
    for (const extra of inbound.albumAudios ?? []) {
      if (!extra.messageId) continue;
      deps.recordAudio(chatKey, {
        fileId: extra.fileId,
        mimeType: extra.mimeType ?? 'audio/ogg',
        messageId: extra.messageId,
        durationSeconds: extra.durationSeconds,
      });
    }
  }
  return { dedupKey };
}

/**
 * Las demás piezas de un álbum apuntan al hilo de su turno (que va con el message_id de
 * la primera): responder a la 2.ª foto caía en otra conversación.
 */
export function linkAlbumPieces(
  messageThread: { set(key: string, threadKey: string): unknown },
  chatKey: string,
  inbound: Pick<Inbound, 'albumMessageIds'>,
  threadKey: string,
): void {
  for (const id of inbound.albumMessageIds ?? []) messageThread.set(`${chatKey}:${id}`, threadKey);
}

/** «responde a ese» + salto de línea + texto: respuesta al último correo (va a /correo). */
export function isMailReplyRequest(text: string): boolean {
  return /^responde(?:r)? a ese\s*\n/i.test(text);
}

/** Resultado de routeInboundControl: el mensaje ya está atendido, o sigue hacia un hilo. */
export type InboundControlResult = 'handled' | 'continue';

export interface InboundControlDeps<I, C> {
  /** «responde a ese» + texto: va a /correo. */
  mailReply: (inbound: I) => Promise<unknown>;
  /** Confirmación pendiente de /borrar_chat en este chat (null si no hay ninguna). */
  consumeErase: (key: string, text: string) => 'confirmed' | 'cancelled' | null;
  eraseConfirmed: (inbound: I) => Promise<unknown>;
  eraseCancelled: (inbound: I) => Promise<unknown>;
  parseCommand: (text: string) => C | null;
  runCommand: (inbound: I, command: C) => Promise<unknown>;
  /** Respuesta en texto normal a la última pregunta de un comando (null si no hay). */
  consumeAnswer?: (key: string, text: string) => C | null;
  /** Un comando nuevo anula la pregunta pendiente de este chat. */
  clearAnswer?: (key: string) => void;
}

/**
 * Lo que va antes de cualquier hilo, en este orden (movido tal cual de onMessage):
 * respuesta a un correo, confirmación de /borrar_chat y comandos, que nunca pasan
 * por el agente. Un «cancelado» de /borrar_chat avisa pero no corta: el mismo
 * mensaje sigue como comando o como petición normal. Sin nada de Telegram (el
 * altavoz se queda en el manejador de Telegram), así el panel y la voz pueden usarlo.
 */
export async function routeInboundControl<I extends { text: string }, C>(
  inbound: I,
  key: string,
  deps: InboundControlDeps<I, C>,
): Promise<InboundControlResult> {
  if (isMailReplyRequest(inbound.text)) {
    await deps.mailReply(inbound);
    return 'handled';
  }
  const erase = deps.consumeErase(key, inbound.text);
  if (erase === 'confirmed') {
    await deps.eraseConfirmed(inbound);
    return 'handled';
  }
  if (erase === 'cancelled') await deps.eraseCancelled(inbound);
  const command = deps.parseCommand(inbound.text);
  if (command) {
    deps.clearAnswer?.(key);
    await deps.runCommand(inbound, command);
    return 'handled';
  }
  const answer = deps.consumeAnswer?.(key, inbound.text);
  if (answer) {
    await deps.runCommand(inbound, answer);
    return 'handled';
  }
  return 'continue';
}

/** Lo mínimo de un hilo que necesita resolveInboundThread. */
export interface ThreadLike {
  active: boolean;
}

export interface ResolveThreadDeps<T extends ThreadLike> {
  /** /topic elegido en el chat (gana a todo). */
  activeTopic: { get(chatKey: string): string | undefined };
  /** `<chatKey>:<messageId>` → clave del hilo que lo envió. */
  messageThread: {
    get(key: string): string | undefined;
    set(key: string, threadKey: string): unknown;
  };
  threads: { get(threadKey: string): T | undefined };
  /**
   * Respaldo en disco del mapa anterior: sobrevive a un reinicio o a una
   * autoactualización (reply-threads.ts). Sin él, como antes.
   */
  durableThread?: (key: string) => { threadKey: string; label?: string } | undefined;
  /** Respaldo durable: id de un aviso de objetivo ya enviado → su ámbito. */
  goalScopeBySentId: (chatKey: string, sentId: string) => string | null | undefined;
  splitGoalScope: (scope: string) => { chatKey: string; thread: string };
  getOrCreateThread: (chatKey: string, name: string, label: string) => Promise<T>;
  defaultThread: (chatKey: string) => Promise<T>;
  looksLikeFollowUp: (text: string) => boolean;
}

/**
 * ¿A qué hilo va un mensaje? En orden: /topic activo; respuesta a un mensaje
 * de un hilo vivo (o, tras un reinicio, al aviso de un objetivo de este chat);
 * tema del foro; el hilo principal si está libre o el texto sigue la
 * conversación; si no, un hilo nuevo con el nombre del mensaje.
 */
export async function resolveInboundThread<T extends ThreadLike>(
  inbound: Inbound,
  chatKey: string,
  deps: ResolveThreadDeps<T>,
): Promise<T> {
  const explicit = deps.activeTopic.get(chatKey);
  if (explicit) return deps.getOrCreateThread(chatKey, explicit, explicit);

  if (inbound.replyToMessageId) {
    const mapped = deps.messageThread.get(`${chatKey}:${inbound.replyToMessageId}`);
    const found = mapped ? deps.threads.get(mapped) : undefined;
    if (found) return found;
    // Durable fallback: a goal notification's sent id lives in SQLite, so a
    // reply to a pending decision finds its owning thread even after a
    // daemon restart emptied messageThread.
    const goalScope = deps.goalScopeBySentId(chatKey, inbound.replyToMessageId);
    if (goalScope) {
      const { chatKey: goalChatKey, thread: goalThread } = deps.splitGoalScope(goalScope);
      if (goalChatKey === chatKey) {
        deps.messageThread.set(`${chatKey}:${inbound.replyToMessageId}`, goalScope);
        return deps.getOrCreateThread(
          goalChatKey,
          goalThread,
          goalThread === 'main' ? 'principal' : goalThread,
        );
      }
    }
    // El hilo que envió ese mensaje ya no está vivo (reinicio, autoactualización o
    // retirado por inactividad): se reconstruye con su nombre y sigue ahí, en vez de
    // caer en el principal. Solo hilos de este mismo chat.
    const saved = mapped
      ? { threadKey: mapped }
      : deps.durableThread?.(`${chatKey}:${inbound.replyToMessageId}`);
    if (saved) {
      const { chatKey: savedChatKey, thread: savedThread } = deps.splitGoalScope(saved.threadKey);
      if (savedChatKey === chatKey && saved.threadKey.startsWith(`${chatKey}#`)) {
        return deps.getOrCreateThread(
          chatKey,
          savedThread,
          savedLabel(savedThread, 'label' in saved ? saved.label : undefined),
        );
      }
    }
  }

  if (inbound.threadId) {
    return deps.getOrCreateThread(chatKey, `t${inbound.threadId}`, `hilo ${inbound.threadId}`);
  }

  const main = await deps.defaultThread(chatKey);
  if (!main.active) return main;
  if (deps.looksLikeFollowUp(inbound.text)) return main;

  // Its own conversation, named after the message that started it so the label is
  // traceable. The label shown to the user is a trimmed version of the request.
  const label = sliceSafe(inbound.text.trim(), 40) || 'petición';
  return deps.getOrCreateThread(chatKey, `m${inbound.messageId}`, label);
}

/** Etiqueta de un hilo reconstruido: la guardada o la que le daría su nombre. */
function savedLabel(name: string, label: string | undefined): string {
  if (label?.trim()) return label;
  if (name === 'main') return 'principal';
  const forum = /^t(\d+)$/.exec(name);
  if (forum) return `hilo ${forum[1]}`;
  return name;
}

/**
 * «Dime más» / «sigue» sin fotos: la respuesta completa que quedó guardada para
 * este hilo (se consume), o `undefined` si no aplica y toca turno normal.
 */
export function cachedFullReply(
  inbound: Pick<Inbound, 'text' | 'images'>,
  threadKey: string,
  more: {
    isMoreRequest(text: string): boolean;
    takeFullReply(threadKey: string): string | null | undefined;
  },
): string | null | undefined {
  if (inbound.images?.length || !more.isMoreRequest(inbound.text)) return undefined;
  return more.takeFullReply(threadKey);
}

/**
 * Cada mensaje de una respuesta (todos sus trozos) apunta al hilo que la produjo, así
 * que responder a cualquiera de ellos sigue esa conversación. Antes solo se apuntaba el
 * primer trozo de una respuesta normal y ninguno del texto completo pedido con «más»
 * escrito, y responder ahí caía en la conversación principal del chat.
 */
export function threadForSentIds(
  messageThread: { set(key: string, threadKey: string): unknown },
  chatKey: string,
  threadKey: string,
): (messageId: string) => void {
  return (messageId) => {
    messageThread.set(`${chatKey}:${messageId}`, threadKey);
  };
}
