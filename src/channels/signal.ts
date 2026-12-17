/**
 * Signal como canal, tras flag apagado (PA_SIGNAL_CANAL=1).
 *
 * Adaptador contra un puente signal-cli en modo REST (signal-cli-rest-api),
 * que corre en la máquina del dueño con su número enlazado como dispositivo
 * secundario. Sin flag, sin puente o sin lista del dueño no se registra
 * nada: enlazar el número es decisión de Nicolás (docs/mensajeria.md).
 *
 * Seguridad: el puente solo se acepta en localhost por defecto — un puente
 * Signal expuesto a la red es la cuenta entera de quien lo expone — y
 * `authorised` solo para los números de PA_SIGNAL_CANAL_DUENO. Los mensajes
 * propios sincronizados (syncMessage) no abren turno: serían el dueño
 * hablándose a sí mismo desde el móvil y el agente contestando en bucle.
 */

import { stripMarks } from './formatters.js';
import type { ChannelAdapter, ChannelHandlers, Inbound, Outbound } from './types.js';
import type { FetchLike } from './whatsapp.js';

export const SIGNAL_CHANNEL = 'signal';

export interface SignalConfig {
  /** URL del puente signal-cli REST (localhost salvo opt-in explícito). */
  bridgeUrl: string;
  /** Número enlazado en el puente (cuenta del adaptador). */
  number: string;
  /** Números del dueño (E.164 con «+») que pueden dar órdenes. */
  ownerNumbers: string[];
}

const e164 = (s: string) => {
  const d = s.replace(/[^\d+]/g, '');
  return d.startsWith('+') ? d : `+${d}`;
};

export function signalEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_SIGNAL_CANAL === '1';
}

export function signalConfig(
  env: NodeJS.ProcessEnv = process.env,
): { config: SignalConfig } | { config: null; reason: string } {
  const bridgeUrl = (env.PA_SIGNAL_PUENTE ?? 'http://127.0.0.1:8080').trim().replace(/\/$/, '');
  const number = (env.PA_SIGNAL_NUMERO ?? '').trim();
  const ownerNumbers = (env.PA_SIGNAL_CANAL_DUENO ?? '')
    .split(/[,;\s]+/)
    .filter(Boolean)
    .map(e164);
  let host = '';
  try {
    host = new URL(bridgeUrl).hostname;
  } catch {
    return { config: null, reason: 'PA_SIGNAL_PUENTE no es una URL válida' };
  }
  const local = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (!local && env.PA_SIGNAL_PUENTE_REMOTO !== '1') {
    return {
      config: null,
      reason: 'el puente Signal no es localhost (PA_SIGNAL_PUENTE_REMOTO=1 si es a propósito)',
    };
  }
  if (!number)
    return { config: null, reason: 'falta PA_SIGNAL_NUMERO (número enlazado en el puente)' };
  if (ownerNumbers.length === 0)
    return { config: null, reason: 'PA_SIGNAL_CANAL_DUENO vacío: nadie puede dar órdenes' };
  return { config: { bridgeUrl, number: e164(number), ownerNumbers } };
}

interface SignalEnvelope {
  sourceNumber?: string;
  sourceName?: string;
  timestamp?: number;
  dataMessage?: {
    message?: string;
    timestamp?: number;
    groupInfo?: { groupId?: string };
    attachments?: Array<{ id?: string; contentType?: string; filename?: string }>;
  };
  syncMessage?: unknown;
}

/** Sobre del puente (receive) → entrante normalizado, o null si no abre turno. */
export function parseSignalEnvelope(raw: unknown, config: SignalConfig): Inbound | null {
  const envelope = (raw as { envelope?: SignalEnvelope })?.envelope;
  if (!envelope || envelope.syncMessage) return null;
  const data = envelope.dataMessage;
  if (!data || !envelope.sourceNumber) return null;
  const from = e164(envelope.sourceNumber);
  const text = data.message ?? '';
  const attachment = data.attachments?.[0];
  if (!text && !attachment) return null;
  const groupId = data.groupInfo?.groupId;
  const ts = data.timestamp ?? envelope.timestamp;
  return {
    channel: SIGNAL_CHANNEL,
    account: config.number,
    chatId: groupId ? `group:${groupId}` : from,
    userId: from,
    displayName: envelope.sourceName,
    text,
    authorised: config.ownerNumbers.includes(from),
    isGroup: Boolean(groupId),
    messageId: `${from}:${ts ?? ''}`,
    receivedAt: new Date().toISOString(),
    ...(ts ? { sentAt: new Date(ts).toISOString() } : {}),
    ...(attachment?.id
      ? attachment.contentType?.startsWith('image/')
        ? { photoFileId: attachment.id }
        : { documentFileId: attachment.id, documentName: attachment.filename }
      : {}),
  };
}

export class SignalChannel implements ChannelAdapter {
  readonly name = SIGNAL_CHANNEL;
  readonly account: string;
  readonly #config: SignalConfig;
  readonly #fetch: FetchLike;
  readonly #pollMs: number;
  #handlers: ChannelHandlers | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #polling = false;

  constructor(
    config: SignalConfig,
    fetchImpl: FetchLike = globalThis.fetch as FetchLike,
    opts: { pollMs?: number } = {},
  ) {
    this.#config = config;
    this.account = config.number;
    this.#fetch = fetchImpl;
    this.#pollMs = opts.pollMs ?? 5_000;
  }

  async start(handlers: ChannelHandlers): Promise<void> {
    this.#handlers = handlers;
    // Primera pasada inmediata (mensajes acumulados con el daemon parado) y
    // luego sondeo; el dedup del journal evita reprocesar reentregas.
    await this.pollOnce().catch((err) =>
      handlers.log('warn', 'signal: primer sondeo falló', { err: String(err) }),
    );
    this.#timer = setInterval(() => {
      void this.pollOnce().catch((err) =>
        handlers.log('warn', 'signal: sondeo falló', { err: String(err) }),
      );
    }, this.#pollMs);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#handlers = null;
  }

  isReady(): boolean {
    return this.#handlers !== null;
  }

  /** Un sondeo al puente; devuelve cuántos mensajes pasaron al agente. */
  async pollOnce(): Promise<number> {
    if (!this.#handlers || this.#polling) return 0;
    this.#polling = true;
    try {
      const res = await this.#fetch(
        `${this.#config.bridgeUrl}/v1/receive/${encodeURIComponent(this.#config.number)}`,
        { method: 'GET', headers: {}, body: '' },
      );
      if (!res.ok) throw new Error(`puente Signal respondió ${res.status}`);
      const items = (await res.json()) as unknown[];
      let passed = 0;
      for (const item of Array.isArray(items) ? items : []) {
        const inbound = parseSignalEnvelope(item, this.#config);
        if (!inbound) continue;
        await this.#handlers.onMessage(inbound);
        passed++;
      }
      return passed;
    } finally {
      this.#polling = false;
    }
  }

  async send(outbound: Outbound): Promise<string | null> {
    const group = outbound.chatId.startsWith('group:');
    const res = await this.#fetch(`${this.#config.bridgeUrl}/v2/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        number: this.#config.number,
        recipients: group ? [] : [e164(outbound.chatId)],
        ...(group ? { group_id: outbound.chatId.slice('group:'.length) } : {}),
        message: outbound.format === 'marks' ? stripMarks(outbound.text) : outbound.text,
      }),
    });
    if (!res.ok) throw new Error(`puente Signal respondió ${res.status}`);
    const data = (await res.json().catch(() => ({}))) as { timestamp?: number };
    return data.timestamp ? String(data.timestamp) : null;
  }
}

export function setupSignalChannel(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: FetchLike,
): { channel: SignalChannel } | { channel: null; reason: string } {
  if (!signalEnabled(env)) return { channel: null, reason: 'apagado (PA_SIGNAL_CANAL)' };
  const { config, reason } = signalConfig(env) as
    | { config: SignalConfig; reason?: undefined }
    | { config: null; reason: string };
  if (!config) return { channel: null, reason };
  return { channel: new SignalChannel(config, fetchImpl) };
}
