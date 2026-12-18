/**
 * Matrix como canal, tras flag apagado (PA_MATRIX_CANAL=1).
 *
 * Protocolo estándar abierto (Client-Server API): `/sync` con long-poll
 * para recibir y `send/m.room.message` para enviar. Sin flag, sin token o
 * sin lista del dueño no se registra nada ni se toca ninguna cuenta:
 * crear la cuenta del bot es decisión de Nicolás (docs/mensajeria.md).
 *
 * El homeserver tiene que ser https, salvo loopback (un homeserver local
 * de pruebas): el token de acceso no viaja en claro por la red.
 * `authorised` solo para los MXID de PA_MATRIX_CANAL_DUENO; los mensajes
 * propios del bot no abren turno.
 */
import { randomUUID } from 'node:crypto';
import { stripMarks } from './formatters.js';
import type { ChannelAdapter, ChannelHandlers, Inbound, Outbound } from './types.js';

export const MATRIX_CHANNEL = 'matrix';

export type FetchLike = typeof fetch;

export interface MatrixConfig {
  /** Base del homeserver, sin barra final (https o loopback). */
  homeserver: string;
  accessToken: string;
  /** MXID del bot (@asistenta:servidor): cuenta del adaptador. */
  botId: string;
  /** MXID del dueño que pueden dar órdenes. */
  ownerIds: string[];
}

export function matrixEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_MATRIX_CANAL === '1';
}

export function matrixConfig(
  env: NodeJS.ProcessEnv = process.env,
): { config: MatrixConfig; reason?: undefined } | { config: null; reason: string } {
  const homeserver = (env.PA_MATRIX_HOMESERVER ?? '').trim().replace(/\/$/, '');
  const accessToken = (env.PA_MATRIX_TOKEN ?? '').trim();
  const botId = (env.PA_MATRIX_CUENTA ?? '').trim();
  const ownerIds = (env.PA_MATRIX_CANAL_DUENO ?? '').split(/[,;\s]+/).filter(Boolean);
  let url: URL;
  try {
    url = new URL(homeserver);
  } catch {
    return { config: null, reason: 'PA_MATRIX_HOMESERVER no es una URL válida' };
  }
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !loopback) {
    return {
      config: null,
      reason: 'PA_MATRIX_HOMESERVER tiene que ser https (o loopback): el token no viaja en claro',
    };
  }
  if (!accessToken) return { config: null, reason: 'falta PA_MATRIX_TOKEN' };
  if (!botId.startsWith('@'))
    return { config: null, reason: 'falta PA_MATRIX_CUENTA (@bot:servidor)' };
  if (ownerIds.length === 0)
    return { config: null, reason: 'PA_MATRIX_CANAL_DUENO vacío: nadie puede dar órdenes' };
  return { config: { homeserver, accessToken, botId, ownerIds } };
}

interface MatrixEvent {
  type?: string;
  event_id?: string;
  sender?: string;
  origin_server_ts?: number;
  content?: { msgtype?: string; body?: string };
}

/** Respuesta de /sync → entrantes normalizados (sin los propios del bot). */
export function parseMatrixSync(raw: unknown, config: MatrixConfig): Inbound[] {
  const sync = raw as {
    rooms?: { join?: Record<string, { timeline?: { events?: MatrixEvent[] } }> };
  };
  const entrantes: Inbound[] = [];
  for (const [roomId, sala] of Object.entries(sync?.rooms?.join ?? {})) {
    for (const event of sala.timeline?.events ?? []) {
      if (event.type !== 'm.room.message') continue;
      if (event.content?.msgtype !== 'm.text' || !event.content.body) continue;
      if (!event.event_id || !event.sender || event.sender === config.botId) continue;
      entrantes.push({
        channel: MATRIX_CHANNEL,
        account: config.botId,
        chatId: roomId,
        userId: event.sender,
        text: event.content.body,
        authorised: config.ownerIds.includes(event.sender),
        // Sin mirar miembros no se sabe si es DM o grupo: se declara grupo
        // salvo que el dueño hable, y authorised ya va por MXID exacto.
        isGroup: true,
        messageId: event.event_id,
        receivedAt: new Date().toISOString(),
        ...(event.origin_server_ts
          ? { sentAt: new Date(event.origin_server_ts).toISOString() }
          : {}),
      });
    }
  }
  return entrantes;
}

export class MatrixChannel implements ChannelAdapter {
  readonly name = MATRIX_CHANNEL;
  readonly account: string;
  readonly #config: MatrixConfig;
  readonly #fetch: FetchLike;
  #handlers: ChannelHandlers | null = null;
  #parado = true;
  #desde: string | null = null;
  #listo = false;

  constructor(config: MatrixConfig, fetchImpl: FetchLike = fetch) {
    this.#config = config;
    this.account = config.botId;
    this.#fetch = fetchImpl;
  }

  async start(handlers: ChannelHandlers): Promise<void> {
    this.#handlers = handlers;
    this.#parado = false;
    void this.#bucleSync();
  }

  async #bucleSync(): Promise<void> {
    while (!this.#parado) {
      try {
        const params = new URLSearchParams({ timeout: '30000' });
        if (this.#desde) params.set('since', this.#desde);
        const respuesta = await this.#fetch(
          `${this.#config.homeserver}/_matrix/client/v3/sync?${params}`,
          { headers: { authorization: `Bearer ${this.#config.accessToken}` } },
        );
        if (!respuesta.ok) throw new Error(`sync HTTP ${respuesta.status}`);
        const datos = (await respuesta.json()) as { next_batch?: string };
        const primeraVez = this.#desde === null;
        if (datos.next_batch) this.#desde = datos.next_batch;
        this.#listo = true;
        // El primer sync trae historial: solo fija el cursor, no abre
        // turnos viejos como si acabaran de llegar.
        if (!primeraVez && this.#handlers) {
          for (const inbound of parseMatrixSync(datos, this.#config)) {
            await this.#handlers.onMessage(inbound);
          }
        }
      } catch {
        this.#listo = false;
        if (!this.#parado) await new Promise((resolve) => setTimeout(resolve, 5_000));
      }
    }
  }

  async send(outbound: Outbound): Promise<string | null> {
    const txn = randomUUID();
    const respuesta = await this.#fetch(
      `${this.#config.homeserver}/_matrix/client/v3/rooms/${encodeURIComponent(outbound.chatId)}` +
        `/send/m.room.message/${txn}`,
      {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${this.#config.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ msgtype: 'm.text', body: stripMarks(outbound.text) }),
      },
    );
    const datos = (await respuesta.json().catch(() => null)) as { event_id?: string } | null;
    if (!respuesta.ok) throw new Error(`Matrix rechazó el envío: HTTP ${respuesta.status}`);
    return datos?.event_id ?? null;
  }

  async stop(): Promise<void> {
    this.#parado = true;
    this.#listo = false;
  }

  isReady(): boolean {
    return this.#listo && !this.#parado;
  }
}

export function setupMatrixChannel(
  env: NodeJS.ProcessEnv = process.env,
): { channel: MatrixChannel } | { channel: null; reason: string } {
  if (!matrixEnabled(env)) return { channel: null, reason: 'PA_MATRIX_CANAL apagado' };
  const { config, reason } = matrixConfig(env);
  if (!config) return { channel: null, reason: reason ?? 'configuración Matrix incompleta' };
  return { channel: new MatrixChannel(config) };
}
