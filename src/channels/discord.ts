/**
 * Discord como canal, tras flag apagado (PA_DISCORD_CANAL=1).
 *
 * API oficial de bot: Gateway WebSocket para recibir y REST para enviar.
 * Sin flag, sin token o sin lista del dueño no se registra nada ni se
 * toca ninguna cuenta: crear el bot (y activar el intent privilegiado
 * Message Content) es decisión y cuenta de Nicolás (docs/mensajeria.md).
 *
 * `authorised` solo para los user ids de PA_DISCORD_CANAL_DUENO. Los
 * mensajes de otros bots no abren turno.
 */
import { WebSocket } from 'ws';
import { stripMarks } from './formatters.js';
import type { ChannelAdapter, ChannelHandlers, Inbound, Outbound } from './types.js';

export const DISCORD_CHANNEL = 'discord';
export const DISCORD_GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
/** GUILD_MESSAGES | DIRECT_MESSAGES | MESSAGE_CONTENT (privilegiado). */
export const DISCORD_INTENTS = (1 << 9) | (1 << 12) | (1 << 15);

export type FetchLike = typeof fetch;

export interface DiscordConfig {
  botToken: string;
  ownerIds: string[];
  account: string;
}

export function discordEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_DISCORD_CANAL === '1';
}

export function discordConfig(
  env: NodeJS.ProcessEnv = process.env,
): { config: DiscordConfig; reason?: undefined } | { config: null; reason: string } {
  const botToken = (env.PA_DISCORD_BOT_TOKEN ?? '').trim();
  const ownerIds = (env.PA_DISCORD_CANAL_DUENO ?? '').split(/[,;\s]+/).filter(Boolean);
  if (!botToken) return { config: null, reason: 'falta PA_DISCORD_BOT_TOKEN' };
  if (ownerIds.length === 0)
    return { config: null, reason: 'PA_DISCORD_CANAL_DUENO vacío: nadie puede dar órdenes' };
  return {
    config: {
      botToken,
      ownerIds,
      account: (env.PA_DISCORD_CUENTA ?? '').trim() || 'discord',
    },
  };
}

interface DiscordMessage {
  id?: string;
  channel_id?: string;
  guild_id?: string;
  content?: string;
  timestamp?: string;
  author?: { id?: string; username?: string; bot?: boolean };
  referenced_message?: { id?: string } | null;
}

/** MESSAGE_CREATE del Gateway → entrante normalizado, o null si no abre turno. */
export function parseDiscordMessage(raw: unknown, config: DiscordConfig): Inbound | null {
  const sobre = raw as { op?: number; t?: string; d?: DiscordMessage };
  if (sobre?.op !== 0 || sobre.t !== 'MESSAGE_CREATE' || !sobre.d) return null;
  const mensaje = sobre.d;
  if (!mensaje.id || !mensaje.channel_id || !mensaje.author?.id) return null;
  if (mensaje.author.bot) return null;
  const text = mensaje.content ?? '';
  if (!text) return null;
  return {
    channel: DISCORD_CHANNEL,
    account: config.account,
    chatId: mensaje.channel_id,
    userId: mensaje.author.id,
    displayName: mensaje.author.username,
    text,
    authorised: config.ownerIds.includes(mensaje.author.id),
    isGroup: Boolean(mensaje.guild_id),
    messageId: mensaje.id,
    receivedAt: new Date().toISOString(),
    ...(mensaje.timestamp ? { sentAt: mensaje.timestamp } : {}),
    ...(mensaje.referenced_message?.id ? { replyToMessageId: mensaje.referenced_message.id } : {}),
  };
}

export class DiscordChannel implements ChannelAdapter {
  readonly name = DISCORD_CHANNEL;
  readonly account: string;
  readonly #config: DiscordConfig;
  readonly #fetch: FetchLike;
  readonly #gatewayUrl: string;
  #handlers: ChannelHandlers | null = null;
  #socket: WebSocket | null = null;
  #latido: ReturnType<typeof setInterval> | null = null;
  #secuencia: number | null = null;
  #parado = true;
  #reintento: ReturnType<typeof setTimeout> | null = null;

  constructor(
    config: DiscordConfig,
    fetchImpl: FetchLike = fetch,
    gatewayUrl = DISCORD_GATEWAY_URL,
  ) {
    this.#config = config;
    this.account = config.account;
    this.#fetch = fetchImpl;
    this.#gatewayUrl = gatewayUrl;
  }

  async start(handlers: ChannelHandlers): Promise<void> {
    this.#handlers = handlers;
    this.#parado = false;
    this.#conectar();
  }

  #conectar(): void {
    const socket = new WebSocket(this.#gatewayUrl);
    this.#socket = socket;
    socket.on('message', (crudo) => {
      void this.#alMensaje(crudo.toString('utf8'));
    });
    socket.on('close', () => {
      if (this.#socket === socket) this.#socket = null;
      if (this.#latido) clearInterval(this.#latido);
      this.#latido = null;
      if (!this.#parado) this.#programarReconexion();
    });
    socket.on('error', () => {
      // El cierre programa la reconexión.
    });
  }

  #programarReconexion(): void {
    if (this.#reintento) return;
    this.#reintento = setTimeout(() => {
      this.#reintento = null;
      if (!this.#parado) this.#conectar();
    }, 5_000);
    this.#reintento.unref();
  }

  async #alMensaje(texto: string): Promise<void> {
    let sobre: { op?: number; t?: string; s?: number; d?: unknown };
    try {
      sobre = JSON.parse(texto) as typeof sobre;
    } catch {
      return;
    }
    if (typeof sobre.s === 'number') this.#secuencia = sobre.s;
    if (sobre.op === 10) {
      // HELLO: latido + IDENTIFY con los intents mínimos.
      const intervalo = (sobre.d as { heartbeat_interval?: number })?.heartbeat_interval ?? 41_250;
      if (this.#latido) clearInterval(this.#latido);
      this.#latido = setInterval(() => {
        if (this.#socket?.readyState === WebSocket.OPEN) {
          this.#socket.send(JSON.stringify({ op: 1, d: this.#secuencia }));
        }
      }, intervalo);
      this.#latido.unref();
      this.#socket?.send(
        JSON.stringify({
          op: 2,
          d: {
            token: this.#config.botToken,
            intents: DISCORD_INTENTS,
            properties: { os: process.platform, browser: 'asistenta', device: 'asistenta' },
          },
        }),
      );
      return;
    }
    if (sobre.op === 7 || sobre.op === 9) {
      // Reconnect / Invalid Session: cerrar y que la reconexión re-identifique.
      this.#socket?.close();
      return;
    }
    const inbound = parseDiscordMessage(sobre, this.#config);
    if (inbound && this.#handlers) await this.#handlers.onMessage(inbound);
  }

  async send(outbound: Outbound): Promise<string | null> {
    const respuesta = await this.#fetch(
      `https://discord.com/api/v10/channels/${encodeURIComponent(outbound.chatId)}/messages`,
      {
        method: 'POST',
        headers: {
          authorization: `Bot ${this.#config.botToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          content: stripMarks(outbound.text).slice(0, 2_000),
          ...(outbound.replyToMessageId
            ? { message_reference: { message_id: outbound.replyToMessageId } }
            : {}),
        }),
      },
    );
    const datos = (await respuesta.json().catch(() => null)) as { id?: string } | null;
    if (!respuesta.ok) throw new Error(`Discord rechazó el envío: HTTP ${respuesta.status}`);
    return datos?.id ?? null;
  }

  async stop(): Promise<void> {
    this.#parado = true;
    if (this.#reintento) clearTimeout(this.#reintento);
    this.#reintento = null;
    if (this.#latido) clearInterval(this.#latido);
    this.#latido = null;
    this.#socket?.close();
    this.#socket = null;
  }

  isReady(): boolean {
    return this.#socket?.readyState === WebSocket.OPEN;
  }
}

export function setupDiscordChannel(
  env: NodeJS.ProcessEnv = process.env,
): { channel: DiscordChannel } | { channel: null; reason: string } {
  if (!discordEnabled(env)) return { channel: null, reason: 'PA_DISCORD_CANAL apagado' };
  const { config, reason } = discordConfig(env);
  if (!config) return { channel: null, reason: reason ?? 'configuración Discord incompleta' };
  return { channel: new DiscordChannel(config) };
}
