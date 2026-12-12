/**
 * Journal de mensajes multicanal: qué entró y qué salió, por qué canal y con
 * qué resultado. Complementa al journal de updates de Telegram
 * (daemon/update-journal.ts, que protege el turno a medias); este es el
 * registro común de todos los canales para dedup de entrantes, auditoría de
 * salientes y «¿esto llegó a salir?» sin mirar logs.
 *
 * Nunca guarda el texto (puede llevar secretos): solo canal, cuenta, chat,
 * id, dirección, estado, longitud y un hash corto del texto para reconocer
 * el mismo mensaje sin poder leerlo. JSONL append síncrono; se compacta al
 * cargar y al pasar el tope, olvidando lo viejo.
 */

import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type JournalDirection = 'in' | 'out';
export type JournalState = 'recibido' | 'duplicado' | 'enviado' | 'fallido';

export interface MessageJournalEntry {
  at: number;
  direction: JournalDirection;
  channel: string;
  account: string;
  chatId: string;
  messageId: string;
  state: JournalState;
  /** Longitud del texto; el texto en sí no se guarda. */
  chars: number;
  /** Hash corto (12 hex) del texto: reconoce el mensaje, no lo revela. */
  textHash: string;
  /** Motivo corto en fallos (sin secretos: lo pone quien llama, recortado). */
  detail?: string;
}

export const MESSAGE_JOURNAL_TTL_MS = 30 * 24 * 3_600_000;
export const MESSAGE_JOURNAL_MAX_ENTRIES = 10_000;

export function textHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

const inboundKey = (e: Pick<MessageJournalEntry, 'channel' | 'account' | 'messageId'>) =>
  `${e.channel}:${e.account}:${e.messageId}`;

export class MessageJournal {
  readonly #file: string;
  readonly #now: () => number;
  #entries: MessageJournalEntry[] = [];
  /** Claves de entrantes ya recibidos: el dedup que sobrevive a reinicios. */
  readonly #seenInbound = new Set<string>();

  constructor(file: string, opts: { now?: () => number } = {}) {
    this.#file = file;
    this.#now = opts.now ?? Date.now;
    this.#load();
  }

  #load(): void {
    let raw = '';
    try {
      raw = readFileSync(this.#file, 'utf8');
    } catch {
      return; // aún no existe: journal vacío
    }
    const cutoff = this.#now() - MESSAGE_JOURNAL_TTL_MS;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as MessageJournalEntry;
        if (typeof e?.at !== 'number' || e.at < cutoff) continue;
        this.#entries.push(e);
        if (e.direction === 'in' && e.state === 'recibido') this.#seenInbound.add(inboundKey(e));
      } catch {
        // Línea a medias por un corte de luz: se ignora, el resto vale.
      }
    }
    if (this.#entries.length > MESSAGE_JOURNAL_MAX_ENTRIES) this.#compact();
  }

  #append(entry: MessageJournalEntry): void {
    this.#entries.push(entry);
    try {
      mkdirSync(dirname(this.#file), { recursive: true });
      appendFileSync(this.#file, `${JSON.stringify(entry)}\n`);
    } catch {
      // El journal no puede tumbar un turno: si el disco falla, queda en memoria.
    }
    if (this.#entries.length > MESSAGE_JOURNAL_MAX_ENTRIES) this.#compact();
  }

  #compact(): void {
    const cutoff = this.#now() - MESSAGE_JOURNAL_TTL_MS;
    this.#entries = this.#entries.filter((e) => e.at >= cutoff).slice(-MESSAGE_JOURNAL_MAX_ENTRIES);
    this.#seenInbound.clear();
    for (const e of this.#entries) {
      if (e.direction === 'in' && e.state === 'recibido') this.#seenInbound.add(inboundKey(e));
    }
    try {
      const tmp = `${this.#file}.tmp`;
      writeFileSync(tmp, `${this.#entries.map((e) => JSON.stringify(e)).join('\n')}\n`);
      renameSync(tmp, this.#file);
    } catch {
      // Igual que #append: compactar es higiene, no corrección.
    }
  }

  /**
   * Apunta un entrante y dice si es nuevo. Duplicado = mismo
   * (canal, cuenta, messageId) ya recibido, aunque sea tras reiniciar:
   * los webhooks de WhatsApp y los puentes de Signal reentregan, y un turno
   * ejecutado dos veces puede mandar dos veces el mismo correo.
   */
  claimInbound(input: {
    channel: string;
    account: string;
    chatId: string;
    messageId: string;
    text: string;
  }): 'nuevo' | 'duplicado' {
    const key = inboundKey(input);
    const duplicate = this.#seenInbound.has(key);
    if (!duplicate) this.#seenInbound.add(key);
    this.#append({
      at: this.#now(),
      direction: 'in',
      channel: input.channel,
      account: input.account,
      chatId: input.chatId,
      messageId: input.messageId,
      state: duplicate ? 'duplicado' : 'recibido',
      chars: input.text.length,
      textHash: textHash(input.text),
    });
    return duplicate ? 'duplicado' : 'nuevo';
  }

  /** Apunta un entrante sin decidir dedup (Telegram ya tiene su journal de updates). */
  recordInbound(input: {
    channel: string;
    account: string;
    chatId: string;
    messageId: string;
    text: string;
  }): void {
    this.#append({
      at: this.#now(),
      direction: 'in',
      channel: input.channel,
      account: input.account,
      chatId: input.chatId,
      messageId: input.messageId,
      state: 'recibido',
      chars: input.text.length,
      textHash: textHash(input.text),
    });
  }

  recordOutbound(input: {
    channel: string;
    account: string;
    chatId: string;
    messageId: string | null;
    text: string;
    ok: boolean;
    detail?: string;
  }): void {
    this.#append({
      at: this.#now(),
      direction: 'out',
      channel: input.channel,
      account: input.account,
      chatId: input.chatId,
      messageId: input.messageId ?? '',
      state: input.ok ? 'enviado' : 'fallido',
      chars: input.text.length,
      textHash: textHash(input.text),
      ...(input.detail ? { detail: input.detail.slice(0, 200) } : {}),
    });
  }

  /** Últimas entradas (las más recientes al final), para panel/doctor/tests. */
  recent(limit = 50): MessageJournalEntry[] {
    return this.#entries.slice(-limit);
  }

  get size(): number {
    return this.#entries.length;
  }
}
