/**
 * Gateway multicanal: la puerta única de salida sobre el registro de
 * adaptadores. Antes cada llamante mandaba «por Telegram» a mano y un canal
 * nuevo obligaba a tocar todos los sitios; ahora el llamante dice qué
 * necesita (botones, streaming, un chat concreto) y el gateway decide con
 * la tabla de capacidades:
 *
 * - Trocea el texto al tope del canal (botones solo en el último trozo).
 * - Si se piden botones y el canal no los tiene, falla en voz alta en vez
 *   de mandar un mensaje sin la decisión que llevaba.
 * - Apunta cada envío en el journal de mensajes (enviado/fallido).
 * - Streaming: en canales editables publica borrador vivo (mismo patrón que
 *   daemon/telegram-stream.ts, que sigue siendo el llamante de Telegram en
 *   el turno); en los demás acumula y manda una sola vez al final, que es
 *   lo único honesto sin edición.
 * - Aprobaciones por canal: Telegram con botones; WhatsApp (Cloud API
 *   oficial) con código textual de un solo uso («APROBAR <id>») solo desde
 *   un remitente autorizado. La política de canales (`src/canales/`)
 *   deniega aprobar desde canales sin API oficial (Signal) y desde el
 *   correo, siempre. El código es el id de la petición, que caduca y se
 *   consume al resolver: reenviarlo no aprueba nada dos veces.
 */

import { canalPuedeAprobar } from '../canales/politica.js';
import { DraftStream } from '../daemon/telegram-stream.js';
import { approvalCapableChannels, capabilitiesFor } from './capabilities.js';
import type { MessageJournal } from './message-journal.js';
import type { ChannelRegistry } from './registry.js';
import type { ApprovalRequest, Inbound, Outbound } from './types.js';

/** Adaptador con borrador editable (firma real de Telegram). El resto no lo implementa. */
interface DraftCapable {
  streamDraft(chatId: number, threadId: string | undefined, text: string): Promise<string | null>;
  finishDraft(chatId: number, messageId: string, text: string): Promise<boolean>;
}

const draftCapable = (a: unknown): a is DraftCapable =>
  typeof (a as DraftCapable)?.streamDraft === 'function' &&
  typeof (a as DraftCapable)?.finishDraft === 'function';

/** Trocea a `max` buscando el último salto de línea o espacio antes del tope. */
export function chunkForChannel(text: string, max: number): string[] {
  if (max <= 0 || text.length <= max) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
    const at = cut > max * 0.25 ? cut : max;
    chunks.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export interface GatewayDeps {
  registry: ChannelRegistry;
  journal?: MessageJournal;
  env?: NodeJS.ProcessEnv;
}

export class MessageGateway {
  readonly #registry: ChannelRegistry;
  readonly #journal?: MessageJournal;
  readonly #env: NodeJS.ProcessEnv;

  constructor(deps: GatewayDeps) {
    this.#registry = deps.registry;
    this.#journal = deps.journal;
    this.#env = deps.env ?? process.env;
  }

  /**
   * Canales listos que pueden pedir una aprobación: la tabla de
   * capacidades dice el cómo (botones/código) y la política de canales
   * dice el quién puede (solo oficial + dueño; correo y Signal nunca).
   */
  approvalChannels() {
    return approvalCapableChannels(
      this.#registry
        .all()
        .filter((a) => a.isReady())
        .map((a) => a.name),
      this.#env,
    ).filter((caps) => canalPuedeAprobar(canalOficialDe(caps.channel), true));
  }

  /**
   * Envía por el canal pedido, troceado a su tope. Devuelve el id del
   * último trozo. Lanza si el canal no está registrado/listo o si se piden
   * botones en un canal sin botones: un envío a medias en silencio es peor
   * que un error que el llamante puede enseñar.
   */
  async send(outbound: Outbound): Promise<string | null> {
    const adapter = this.#registry.get(outbound.channel, outbound.account);
    if (!adapter) throw new Error(`canal no registrado: ${outbound.channel}:${outbound.account}`);
    const caps = capabilitiesFor(outbound.channel, this.#env);
    if (outbound.buttons?.length && caps && !caps.buttons) {
      throw new Error(
        `${caps.label} no tiene botones: la decisión va por un canal con botones o por código`,
      );
    }
    const chunks = chunkForChannel(outbound.text, caps?.maxTextChars ?? 4_096);
    let lastId: string | null = null;
    for (const [i, chunk] of chunks.entries()) {
      const piece: Outbound = {
        ...outbound,
        text: chunk,
        ...(i < chunks.length - 1 ? { buttons: undefined } : {}),
      };
      try {
        lastId = await adapter.send(piece);
        this.#journal?.recordOutbound({
          channel: outbound.channel,
          account: outbound.account,
          chatId: outbound.chatId,
          messageId: lastId,
          text: chunk,
          ok: true,
        });
      } catch (err) {
        this.#journal?.recordOutbound({
          channel: outbound.channel,
          account: outbound.account,
          chatId: outbound.chatId,
          messageId: null,
          text: chunk,
          ok: false,
          detail: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    }
    return lastId;
  }

  /**
   * Streaming de una respuesta: consume deltas y, según el canal, publica
   * borrador editable o acumula para un único envío final. Devuelve el id
   * del mensaje final (o null si no salió nada). Nunca manda dos veces:
   * si el borrador salió, se cierra con finishDraft; si no, envío normal.
   */
  async stream(
    target: Pick<Outbound, 'channel' | 'account' | 'chatId' | 'threadId'>,
    deltas: AsyncIterable<string>,
    opts: { clean?: (text: string) => string; delayMs?: number; minChars?: number } = {},
  ): Promise<string | null> {
    const adapter = this.#registry.get(target.channel, target.account);
    if (!adapter) throw new Error(`canal no registrado: ${target.channel}:${target.account}`);
    const caps = capabilitiesFor(target.channel, this.#env);
    let full = '';
    if (caps?.editable && draftCapable(adapter)) {
      const draft = new DraftStream({
        stream: (text) => adapter.streamDraft(Number(target.chatId), target.threadId, text),
        clean: opts.clean,
        delayMs: opts.delayMs,
        minChars: opts.minChars,
      });
      for await (const d of deltas) {
        full += d;
        draft.delta(d);
      }
      const draftId = await draft.settle();
      const finalText = opts.clean ? opts.clean(full) : full;
      if (!finalText.trim()) return draftId;
      if (draftId) {
        const applied = await adapter.finishDraft(Number(target.chatId), draftId, finalText);
        if (applied) {
          this.#journal?.recordOutbound({
            channel: target.channel,
            account: target.account,
            chatId: target.chatId,
            messageId: draftId,
            text: finalText,
            ok: true,
          });
          return draftId;
        }
        // finishDraft no aplicó: la final sale como mensaje normal, no se pierde.
      }
      return this.send({ ...target, text: finalText });
    }
    for await (const d of deltas) full += d;
    const finalText = opts.clean ? opts.clean(full) : full;
    if (!finalText.trim()) return null;
    return this.send({ ...target, text: finalText });
  }

  /**
   * Pide una aprobación por los canales de código listos (WhatsApp/Signal)
   * al chat del dueño en cada uno. Telegram sigue yendo por botones desde
   * el handler de siempre; esto cubre los canales sin botones. Devuelve los
   * canales a los que salió de verdad.
   */
  async dispatchApprovalByCode(
    req: Pick<ApprovalRequest, 'id' | 'tool' | 'summary' | 'expiresAt'>,
    ownerChatByChannel: Record<string, string>,
  ): Promise<string[]> {
    const sent: string[] = [];
    for (const caps of this.approvalChannels()) {
      if (caps.approvals !== 'codigo') continue;
      const chatId = ownerChatByChannel[caps.channel];
      const adapter = this.#registry.get(caps.channel);
      if (!chatId || !adapter) continue;
      await this.send({
        channel: caps.channel,
        account: adapter.account,
        chatId,
        text:
          `Aprobación pedida: ${req.tool}\n${req.summary}\n` +
          `Responde «APROBAR ${req.id}» o «DENEGAR ${req.id}» antes de ${req.expiresAt}.`,
      });
      sent.push(caps.channel);
    }
    return sent;
  }
}

/**
 * Canal real → id oficial del SDK de canales. WhatsApp aquí es la Cloud
 * API de Meta (`whatsapp-cloud`); el resto conserva su nombre y la
 * política decide si es cimiento admisible.
 */
export function canalOficialDe(channel: string): string {
  return channel === 'whatsapp' ? 'whatsapp-cloud' : channel;
}

/**
 * Lee una respuesta de aprobación por código. Solo vale si el entrante ya
 * viene autorizado por su adaptador (lista del dueño), el canal aprueba
 * por código y la política de canales lo admite como cimiento oficial:
 * un «APROBAR x» por correo, por Signal o de un desconocido no es nada.
 * Devuelve null si el texto no es una respuesta de aprobación.
 */
export function parseApprovalReply(
  inbound: Pick<Inbound, 'channel' | 'text' | 'authorised'>,
  env: NodeJS.ProcessEnv = process.env,
): { id: string; approved: boolean } | null {
  if (!inbound.authorised) return null;
  if (!canalPuedeAprobar(canalOficialDe(inbound.channel), true)) return null;
  if (capabilitiesFor(inbound.channel, env)?.approvals !== 'codigo') return null;
  const m = /^\s*(APROBAR|DENEGAR)\s+([A-Za-z0-9_-]{4,64})\s*$/i.exec(inbound.text);
  if (!m) return null;
  return { id: m[2] as string, approved: (m[1] as string).toUpperCase() === 'APROBAR' };
}
