/**
 * WhatsApp como canal, tras flag apagado (PA_WHATSAPP_CANAL=1).
 *
 * Adaptador contra la Cloud API oficial de Meta: entrantes por webhook
 * (payload parseado aquí, firma HMAC verificada aquí) y salientes por la
 * Graph API con fetch inyectable. Sin flag, sin token o sin lista del dueño
 * no se registra nada y no se toca ninguna cuenta: encenderlo exige un
 * número de WhatsApp Business y un webhook público, decisión y gasto de
 * Nicolás (docs/mensajeria.md).
 *
 * Seguridad: `authorised` solo si el remitente está en
 * PA_WHATSAPP_CANAL_DUENO (números E.164 sin «+»). El resto entra marcado
 * no autorizado y el agente ya sabe qué hacer con eso. La firma del webhook
 * (x-hub-signature-256 con el app secret) se verifica antes de parsear:
 * un POST sin firma válida no es un mensaje, es ruido de internet.
 *
 * Botones: la Cloud API admite mensajes interactivos con hasta 3 botones
 * de respuesta (título ≤20 caracteres, id ≤256). Salen cuando el
 * `Outbound` trae `buttons` (p. ej. el «👍 Útil / 👎 No útil» del
 * feedback, personal/feedback.ts); más de 3 es un error claro, no un
 * recorte en silencio. La pulsación vuelve como `interactive`
 * (button_reply/list_reply) y entra como texto normal con el título del
 * botón y `replyToMessageId` al mensaje que llevaba los botones, igual
 * que una respuesta citada (`context.id`) o una reacción (👍/👎 a una
 * respuesta: entra como texto entre corchetes, nunca como comando).
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { stripMarks } from './formatters.js';
import type { ChannelAdapter, ChannelHandlers, Inbound, Outbound } from './types.js';

export const WHATSAPP_CHANNEL = 'whatsapp';

export interface WhatsAppConfig {
  /** Phone number id de la Cloud API (cuenta del adaptador). */
  phoneNumberId: string;
  /** Token de la Graph API. Vive en el .env del dueño, nunca en logs. */
  token: string;
  /** App secret para verificar la firma del webhook. */
  appSecret: string;
  /** Verify token del handshake GET del webhook. */
  verifyToken: string;
  /** Números del dueño (E.164 sin «+») que pueden dar órdenes. */
  ownerNumbers: string[];
}

const digits = (s: string) => s.replace(/\D/g, '');

export function whatsAppEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_WHATSAPP_CANAL === '1';
}

export function whatsAppConfig(
  env: NodeJS.ProcessEnv = process.env,
): { config: WhatsAppConfig } | { config: null; reason: string } {
  const phoneNumberId = (env.PA_WHATSAPP_PHONE_ID ?? '').trim();
  const token = (env.PA_WHATSAPP_TOKEN ?? '').trim();
  const appSecret = (env.PA_WHATSAPP_APP_SECRET ?? '').trim();
  const verifyToken = (env.PA_WHATSAPP_VERIFY_TOKEN ?? '').trim();
  const ownerNumbers = (env.PA_WHATSAPP_CANAL_DUENO ?? '')
    .split(/[,;\s]+/)
    .map(digits)
    .filter((n) => n.length >= 7);
  if (!phoneNumberId || !token)
    return { config: null, reason: 'faltan PA_WHATSAPP_PHONE_ID/PA_WHATSAPP_TOKEN' };
  if (!appSecret || !verifyToken)
    return {
      config: null,
      reason:
        'faltan PA_WHATSAPP_APP_SECRET/PA_WHATSAPP_VERIFY_TOKEN (webhook sin verificar no entra)',
    };
  if (ownerNumbers.length === 0)
    return { config: null, reason: 'PA_WHATSAPP_CANAL_DUENO vacío: nadie puede dar órdenes' };
  return { config: { phoneNumberId, token, appSecret, verifyToken, ownerNumbers } };
}

/** Handshake GET del webhook: devuelve el challenge solo si el token cuadra. */
export function whatsAppWebhookChallenge(
  query: Record<string, string | undefined>,
  verifyToken: string,
): string | null {
  if (query['hub.mode'] !== 'subscribe') return null;
  if (!verifyToken || query['hub.verify_token'] !== verifyToken) return null;
  return query['hub.challenge'] ?? null;
}

/** Firma x-hub-signature-256 («sha256=<hex>») sobre el cuerpo crudo. */
export function verifyWhatsAppSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader?.startsWith('sha256=') || !appSecret) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const given = signatureHeader.slice('sha256='.length);
  if (given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

interface WaMessage {
  from?: string;
  id?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  image?: { id?: string; caption?: string };
  document?: { id?: string; caption?: string; filename?: string };
  audio?: { id?: string };
  /** Respuesta citada o pulsación de botón: id del mensaje original. */
  context?: { id?: string };
  interactive?: {
    type?: string;
    button_reply?: { id?: string; title?: string };
    list_reply?: { id?: string; title?: string };
  };
  reaction?: { message_id?: string; emoji?: string };
}

/** Topes de la Cloud API para botones de respuesta interactivos. */
export const WHATSAPP_MAX_BOTONES = 3;
export const WHATSAPP_BOTON_TITULO_MAX = 20;
export const WHATSAPP_BOTON_ID_MAX = 256;

/** Payload del webhook → entrantes normalizados. Lo que no es mensaje, fuera. */
export function parseWhatsAppWebhook(payload: unknown, config: WhatsAppConfig): Inbound[] {
  const out: Inbound[] = [];
  const entries = (payload as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entries)) return out;
  for (const entry of entries) {
    const changes = (entry as { changes?: unknown[] })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const value = (change as { value?: { messages?: WaMessage[]; contacts?: unknown[] } })?.value;
      const names = new Map<string, string>();
      for (const c of value?.contacts ?? []) {
        const contact = c as { wa_id?: string; profile?: { name?: string } };
        if (contact.wa_id && contact.profile?.name) names.set(contact.wa_id, contact.profile.name);
      }
      for (const msg of value?.messages ?? []) {
        if (!msg.from || !msg.id) continue;
        const from = digits(msg.from);
        // Pulsación de botón/lista: el título ES lo que la persona eligió
        // («👍 Útil»); el id del botón viaja en el texto entre corchetes
        // solo si no coincide con el título, para que la acción opaca
        // (p. ej. `fb:util:<id>`) no se pierda por el camino.
        const reply = msg.interactive?.button_reply ?? msg.interactive?.list_reply;
        const emoji = msg.type === 'reaction' ? msg.reaction?.emoji?.trim() : undefined;
        const text =
          msg.text?.body ??
          msg.image?.caption ??
          msg.document?.caption ??
          (reply?.title
            ? reply.id && reply.id !== reply.title
              ? `${reply.title} [${reply.id}]`
              : reply.title
            : emoji
              ? `[Reacción ${emoji} a tu mensaje]`
              : '');
        if (!text && msg.type !== 'audio' && msg.type !== 'image' && msg.type !== 'document') {
          continue;
        }
        const replyTo = msg.context?.id ?? (emoji ? msg.reaction?.message_id : undefined);
        // Un timestamp corrupto no tumba el lote: sin fecha, no NaN.
        const ts = msg.timestamp ? Number(msg.timestamp) : NaN;
        out.push({
          channel: WHATSAPP_CHANNEL,
          account: config.phoneNumberId,
          chatId: from,
          userId: from,
          displayName: names.get(msg.from),
          text,
          authorised: config.ownerNumbers.includes(from),
          messageId: msg.id,
          receivedAt: new Date().toISOString(),
          ...(Number.isFinite(ts) && ts > 0
            ? { sentAt: new Date(ts * 1000).toISOString() }
            : {}),
          ...(replyTo ? { replyToMessageId: replyTo } : {}),
          ...(msg.image?.id ? { photoFileId: msg.image.id } : {}),
          ...(msg.document?.id
            ? { documentFileId: msg.document.id, documentName: msg.document.filename }
            : {}),
          ...(msg.audio?.id ? { audioFileId: msg.audio.id } : {}),
        });
      }
    }
  }
  return out;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class WhatsAppChannel implements ChannelAdapter {
  readonly name = WHATSAPP_CHANNEL;
  readonly account: string;
  readonly #config: WhatsAppConfig;
  readonly #fetch: FetchLike;
  #handlers: ChannelHandlers | null = null;
  #ready = false;

  constructor(config: WhatsAppConfig, fetchImpl: FetchLike = globalThis.fetch as FetchLike) {
    this.#config = config;
    this.account = config.phoneNumberId;
    this.#fetch = fetchImpl;
  }

  async start(handlers: ChannelHandlers): Promise<void> {
    // No hay socket que abrir: los entrantes llegan por la ruta
    // /webhook/whatsapp del servidor webhook local (src/webhook.ts), que el
    // dueño expone tras su proxy; aquí solo se guardan los handlers.
    this.#handlers = handlers;
    this.#ready = true;
  }

  async stop(): Promise<void> {
    this.#ready = false;
    this.#handlers = null;
  }

  isReady(): boolean {
    return this.#ready;
  }

  /**
   * Entrada del webhook ya verificada (firma) por quien monta el HTTP.
   * Devuelve cuántos mensajes pasaron al agente.
   */
  /** Handshake GET de Meta: challenge solo si el verify token cuadra. */
  webhookChallenge(query: Record<string, string | undefined>): string | null {
    return whatsAppWebhookChallenge(query, this.#config.verifyToken);
  }

  async handleWebhook(rawBody: string, signatureHeader: string | undefined): Promise<number> {
    if (!this.#handlers) return 0;
    if (!verifyWhatsAppSignature(rawBody, signatureHeader, this.#config.appSecret)) {
      this.#handlers.log('warn', 'whatsapp: webhook con firma inválida, ignorado');
      return 0;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return 0;
    }
    const inbound = parseWhatsAppWebhook(payload, this.#config);
    for (const msg of inbound) await this.#handlers.onMessage(msg);
    return inbound.length;
  }

  async send(outbound: Outbound): Promise<string | null> {
    const body = outbound.format === 'marks' ? stripMarks(outbound.text) : outbound.text;
    const buttons = outbound.buttons ?? [];
    if (buttons.length > WHATSAPP_MAX_BOTONES) {
      throw new Error(
        `WhatsApp admite como mucho ${WHATSAPP_MAX_BOTONES} botones por mensaje y se pidieron ${buttons.length}: la decisión va por Telegram o por código`,
      );
    }
    const payload: Record<string, unknown> = {
      messaging_product: 'whatsapp',
      to: digits(outbound.chatId),
      ...(outbound.replyToMessageId
        ? { context: { message_id: outbound.replyToMessageId } }
        : {}),
      ...(buttons.length
        ? {
            type: 'interactive',
            interactive: {
              type: 'button',
              body: { text: body },
              action: {
                buttons: buttons.map((b) => ({
                  type: 'reply',
                  reply: {
                    id: b.action.slice(0, WHATSAPP_BOTON_ID_MAX),
                    title: b.label.slice(0, WHATSAPP_BOTON_TITULO_MAX),
                  },
                })),
              },
            },
          }
        : { type: 'text', text: { body } }),
    };
    const res = await this.#fetch(
      `https://graph.facebook.com/v21.0/${this.#config.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.#config.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) throw new Error(`WhatsApp Graph API respondió ${res.status}`);
    const data = (await res.json()) as { messages?: Array<{ id?: string }> };
    return data.messages?.[0]?.id ?? null;
  }
}

export function setupWhatsAppChannel(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: FetchLike,
): { channel: WhatsAppChannel } | { channel: null; reason: string } {
  if (!whatsAppEnabled(env)) return { channel: null, reason: 'apagado (PA_WHATSAPP_CANAL)' };
  const { config, reason } = whatsAppConfig(env) as
    | { config: WhatsAppConfig; reason?: undefined }
    | { config: null; reason: string };
  if (!config) return { channel: null, reason };
  return { channel: new WhatsAppChannel(config, fetchImpl) };
}
