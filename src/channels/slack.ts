/**
 * Slack como canal, tras flag apagado (PA_SLACK_CANAL=1).
 *
 * API oficial y solo oficial: Socket Mode para recibir (sin webhook
 * público que exponer) y `chat.postMessage` para enviar. Sin flag, sin
 * tokens o sin lista del dueño no se registra nada ni se toca ninguna
 * cuenta: crear la app de Slack es decisión y cuenta de Nicolás
 * (docs/mensajeria.md).
 *
 * `authorised` solo para los user ids de PA_SLACK_CANAL_DUENO. Los
 * mensajes de bots y los subtipos (ediciones, joins…) no abren turno.
 */
import { WebSocket } from 'ws';
import { stripMarks } from './formatters.js';
import type { ChannelAdapter, ChannelHandlers, Inbound, Outbound } from './types.js';

export const SLACK_CHANNEL = 'slack';

export type FetchLike = typeof fetch;

export interface SlackConfig {
  /** Token de app (xapp-…) para Socket Mode. */
  appToken: string;
  /** Token de bot (xoxb-…) para enviar. */
  botToken: string;
  /** User ids del dueño que pueden dar órdenes. */
  ownerIds: string[];
  account: string;
}

export function slackEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_SLACK_CANAL === '1';
}

export function slackConfig(
  env: NodeJS.ProcessEnv = process.env,
): { config: SlackConfig; reason?: undefined } | { config: null; reason: string } {
  const appToken = (env.PA_SLACK_APP_TOKEN ?? '').trim();
  const botToken = (env.PA_SLACK_BOT_TOKEN ?? '').trim();
  const ownerIds = (env.PA_SLACK_CANAL_DUENO ?? '').split(/[,;\s]+/).filter(Boolean);
  if (!appToken.startsWith('xapp-'))
    return { config: null, reason: 'falta PA_SLACK_APP_TOKEN (xapp-…, Socket Mode)' };
  if (!botToken.startsWith('xoxb-'))
    return { config: null, reason: 'falta PA_SLACK_BOT_TOKEN (xoxb-…)' };
  if (ownerIds.length === 0)
    return { config: null, reason: 'PA_SLACK_CANAL_DUENO vacío: nadie puede dar órdenes' };
  return {
    config: {
      appToken,
      botToken,
      ownerIds,
      account: (env.PA_SLACK_CUENTA ?? '').trim() || 'slack',
    },
  };
}

interface SlackEvent {
  type?: string;
  subtype?: string;
  bot_id?: string;
  user?: string;
  channel?: string;
  channel_type?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
}

/** Evento de Socket Mode → entrante normalizado, o null si no abre turno. */
export function parseSlackEvent(raw: unknown, config: SlackConfig): Inbound | null {
  const envelope = raw as { type?: string; payload?: { event?: SlackEvent } };
  if (envelope?.type !== 'events_api') return null;
  const event = envelope.payload?.event;
  if (!event || (event.type !== 'message' && event.type !== 'app_mention')) return null;
  if (event.bot_id || event.subtype) return null;
  if (!event.user || !event.channel || !event.text) return null;
  const ts = event.ts ?? '';
  return {
    channel: SLACK_CHANNEL,
    account: config.account,
    chatId: event.channel,
    ...(event.thread_ts && event.thread_ts !== ts ? { threadId: event.thread_ts } : {}),
    userId: event.user,
    text: event.text,
    authorised: config.ownerIds.includes(event.user),
    isGroup: event.channel_type !== 'im',
    messageId: `${event.channel}:${ts}`,
    receivedAt: new Date().toISOString(),
    ...(ts ? { sentAt: new Date(Number(ts) * 1000).toISOString() } : {}),
  };
}

export class SlackChannel implements ChannelAdapter {
  readonly name = SLACK_CHANNEL;
  readonly account: string;
  readonly #config: SlackConfig;
  readonly #fetch: FetchLike;
  #handlers: ChannelHandlers | null = null;
  #socket: WebSocket | null = null;
  #parado = true;
  #reintento: ReturnType<typeof setTimeout> | null = null;

  constructor(config: SlackConfig, fetchImpl: FetchLike = fetch) {
    this.#config = config;
    this.account = config.account;
    this.#fetch = fetchImpl;
  }

  async start(handlers: ChannelHandlers): Promise<void> {
    this.#handlers = handlers;
    this.#parado = false;
    await this.#conectar();
  }

  async #conectar(): Promise<void> {
    const respuesta = await this.#fetch('https://slack.com/api/apps.connections.open', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.#config.appToken}` },
    });
    const datos = (await respuesta.json().catch(() => null)) as {
      ok?: boolean;
      url?: string;
      error?: string;
    } | null;
    if (!datos?.ok || !datos.url) {
      throw new Error(`Slack Socket Mode rechazó la conexión: ${datos?.error ?? respuesta.status}`);
    }
    const socket = new WebSocket(datos.url);
    this.#socket = socket;
    socket.on('message', (crudo) => {
      void this.#alMensaje(crudo.toString('utf8'));
    });
    socket.on('close', () => {
      if (this.#socket === socket) this.#socket = null;
      if (!this.#parado) this.#programarReconexion();
    });
    socket.on('error', () => {
      // El cierre programa la reconexión; un error suelto no tumba el daemon.
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
  }

  #programarReconexion(): void {
    if (this.#reintento) return;
    this.#reintento = setTimeout(() => {
      this.#reintento = null;
      if (this.#parado) return;
      void this.#conectar().catch(() => this.#programarReconexion());
    }, 5_000);
    this.#reintento.unref();
  }

  async #alMensaje(texto: string): Promise<void> {
    let crudo: unknown;
    try {
      crudo = JSON.parse(texto) as unknown;
    } catch {
      return;
    }
    const envelope = crudo as { envelope_id?: string; type?: string };
    // Socket Mode exige ack por sobre; sin ack, Slack reentrega (el journal
    // deduplica, pero el ack es lo que corta la reentrega en origen).
    if (envelope.envelope_id && this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
    }
    if (envelope.type === 'disconnect') {
      this.#socket?.close();
      return;
    }
    const inbound = parseSlackEvent(crudo, this.#config);
    if (inbound && this.#handlers) await this.#handlers.onMessage(inbound);
  }

  async send(outbound: Outbound): Promise<string | null> {
    const respuesta = await this.#fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.#config.botToken}`,
        'content-type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        channel: outbound.chatId,
        text: stripMarks(outbound.text),
        ...(outbound.threadId ? { thread_ts: outbound.threadId } : {}),
      }),
    });
    const datos = (await respuesta.json().catch(() => null)) as {
      ok?: boolean;
      ts?: string;
      error?: string;
    } | null;
    if (!datos?.ok) throw new Error(`Slack rechazó el envío: ${datos?.error ?? respuesta.status}`);
    return datos.ts ?? null;
  }

  async stop(): Promise<void> {
    this.#parado = true;
    if (this.#reintento) clearTimeout(this.#reintento);
    this.#reintento = null;
    this.#socket?.close();
    this.#socket = null;
  }

  isReady(): boolean {
    return this.#socket?.readyState === WebSocket.OPEN;
  }
}

export function setupSlackChannel(
  env: NodeJS.ProcessEnv = process.env,
): { channel: SlackChannel } | { channel: null; reason: string } {
  if (!slackEnabled(env)) return { channel: null, reason: 'PA_SLACK_CANAL apagado' };
  const { config, reason } = slackConfig(env);
  if (!config) return { channel: null, reason: reason ?? 'configuración Slack incompleta' };
  return { channel: new SlackChannel(config) };
}
