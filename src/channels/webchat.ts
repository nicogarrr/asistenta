/**
 * WebChat como canal, tras flag apagado (PA_WEBCHAT_CANAL=1).
 *
 * Es el canal local del panel: no hay cuenta externa ni red. El panel
 * (ya autenticado como dueño) inyecta entrantes con `recibir()` y recibe
 * salientes por el callback `alEnviar`; el adaptador solo normaliza al
 * mismo Inbound/Outbound que el resto de canales para que journal,
 * bindings y aprobaciones por código funcionen igual.
 *
 * `authorised` solo para el id del dueño (PA_WEBCHAT_DUENO, por defecto
 * «dueno»): quien inyecte con otro id entra como no autorizado y el
 * daemon no abre turno, igual que en cualquier canal.
 *
 * Residual declarado: la ruta del panel que llama a `recibir()` y pinta
 * `alEnviar` es del frente de frontend; este adaptador deja la costura
 * registrada en el ChannelRegistry y testeada sin inventar UI aquí.
 */
import type { ChannelAdapter, ChannelHandlers, Inbound, Outbound } from './types.js';

export const WEBCHAT_CHANNEL = 'webchat';

export interface WebChatConfig {
  ownerId: string;
  account: string;
}

export function webchatEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_WEBCHAT_CANAL === '1';
}

export function webchatConfig(env: NodeJS.ProcessEnv = process.env): WebChatConfig {
  return {
    ownerId: (env.PA_WEBCHAT_DUENO ?? '').trim() || 'dueno',
    account: (env.PA_WEBCHAT_CUENTA ?? '').trim() || 'panel',
  };
}

export class WebChatChannel implements ChannelAdapter {
  readonly name = WEBCHAT_CHANNEL;
  readonly account: string;
  readonly #config: WebChatConfig;
  #handlers: ChannelHandlers | null = null;
  #contador = 0;
  /** Salientes esperando a que el panel los pinte (tope: no es un buzón). */
  readonly salientes: Outbound[] = [];
  /** Costura del panel: se llama con cada saliente además de guardarlo. */
  alEnviar: ((outbound: Outbound) => void) | null = null;

  constructor(config: WebChatConfig) {
    this.#config = config;
    this.account = config.account;
  }

  async start(handlers: ChannelHandlers): Promise<void> {
    this.#handlers = handlers;
  }

  /** Entrada del panel ya autenticado. Devuelve el entrante normalizado. */
  async recibir(
    texto: string,
    opciones: { userId?: string; chatId?: string } = {},
  ): Promise<Inbound> {
    const userId = opciones.userId ?? this.#config.ownerId;
    this.#contador += 1;
    const inbound: Inbound = {
      channel: WEBCHAT_CHANNEL,
      account: this.account,
      chatId: opciones.chatId ?? 'panel',
      userId,
      text: texto,
      authorised: userId === this.#config.ownerId,
      isGroup: false,
      messageId: `webchat-${this.#contador}`,
      receivedAt: new Date().toISOString(),
    };
    if (this.#handlers) await this.#handlers.onMessage(inbound);
    return inbound;
  }

  async send(outbound: Outbound): Promise<string | null> {
    this.salientes.push(outbound);
    if (this.salientes.length > 100) this.salientes.splice(0, this.salientes.length - 100);
    this.alEnviar?.(outbound);
    return `webchat-out-${this.salientes.length}`;
  }

  async stop(): Promise<void> {
    this.#handlers = null;
  }

  isReady(): boolean {
    return this.#handlers !== null;
  }
}

export function setupWebChatChannel(
  env: NodeJS.ProcessEnv = process.env,
): { channel: WebChatChannel } | { channel: null; reason: string } {
  if (!webchatEnabled(env)) return { channel: null, reason: 'PA_WEBCHAT_CANAL apagado' };
  return { channel: new WebChatChannel(webchatConfig(env)) };
}
