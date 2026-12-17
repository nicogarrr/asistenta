/**
 * Correo como canal de conversacion (F10). APAGADO por defecto
 * (PA_CORREO_CANAL=1). Solo el dueño: un correo entra como turno unicamente si
 *   1. el asunto lleva la etiqueta «[asistenta]»,
 *   2. el From es UNA direccion de la lista PA_CORREO_CANAL_REMITENTES, y
 *   3. la cabecera Authentication-Results que añadio NUESTRO servidor (la
 *      primera cuyo authserv-id es PA_CORREO_CANAL_AUTHSERV, por defecto
 *      mx.google.com) dice dkim=pass con header.d alineado con el dominio del
 *      From. Las cabeceras Authentication-Results que trae el propio correo
 *      (mas abajo, puestas por quien lo envia) no cuentan: se pueden falsificar.
 * Lo demas se ignora y se audita con el motivo. La respuesta va en el mismo
 * hilo (In-Reply-To/References). Las aprobaciones NUNCA van por correo: el
 * adaptador quita los botones y remite a Telegram. Un turno que entra por
 * correo cuenta como contenido externo (fuente «correo») para la puerta.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SendRequest, SendResult } from '../mail/types.js';
import { sliceSafe } from '../text.js';
import { stripMarks } from './formatters.js';
import type { ChannelAdapter, ChannelHandlers, Inbound, Outbound } from './types.js';

export const EMAIL_CHANNEL = 'correo';
export const EMAIL_SUBJECT_TAG = '[asistenta]';
export const EMAIL_TAINT_SOURCE = 'correo';

/** Lo mínimo del Gate que necesita un turno que entra por correo. */
export interface EmailTurnGate {
  markTainted(sessionId: string, source: string): void;
  taintSessionPrivate(sessionId: string, source: string): void;
  recordExternalText?(sessionId: string, text: string): void;
}

/**
 * Marca un turno que entra por correo antes de correr el agente. El cuerpo del
 * correo va al prompt sin pasar por una herramienta, así que hay que marcar las
 * dos cosas a mano: es externo (lo escribe un tercero → lo que no sea lectura
 * pregunta, F2) y es privado (es tu buzón → una salida a la red con datos
 * pregunta, #376/#492). Solo endurece.
 */
export function taintEmailTurn(gate: EmailTurnGate, sessionId: string, text = ''): void {
  gate.markTainted(sessionId, EMAIL_TAINT_SOURCE);
  gate.taintSessionPrivate(sessionId, 'el correo que acaba de llegar');
  // El texto del correo también se apunta: un recuerdo o recordatorio que lo copie pregunta.
  if (text) gate.recordExternalText?.(sessionId, text);
}
export const EMAIL_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_AUTHSERV = 'mx.google.com';
const MAX_TEXT = 8_000;

export interface EmailChannelConfig {
  allow: string[];
  authserv: string;
}

export function emailChannelEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_CORREO_CANAL === '1';
}

export function emailChannelConfig(env: NodeJS.ProcessEnv = process.env): EmailChannelConfig {
  const allow = (env.PA_CORREO_CANAL_REMITENTES ?? '')
    .split(/[,;\s]+/)
    .map((a) => a.trim().toLowerCase())
    .filter((a) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a));
  const authserv = (env.PA_CORREO_CANAL_AUTHSERV ?? '').trim().toLowerCase() || DEFAULT_AUTHSERV;
  return { allow, authserv };
}

/** Un correo tal y como lo lee el buzon (cabeceras en crudo, en orden). */
export interface RawCommandMail {
  uid: string;
  /** Cabeceras completas, en el orden del mensaje (la primera es la mas reciente). */
  headers: string;
  text: string;
  /** Tamaño total del mensaje en bytes. */
  size: number;
}

export interface AcceptedMail {
  ok: true;
  from: string;
  subject: string;
  text: string;
  messageId: string | null;
  inReplyTo?: string | null;
  references: string[];
}

export interface RejectedMail {
  ok: false;
  reason: string;
  /**
   * Solo cuando el remitente YA está verificado (lista + dkim=pass) y el correo
   * se descarta por tamaño: a quién avisar en el mismo hilo. A un remitente sin
   * verificar nunca se le contesta (sería rebote a una dirección falsificada).
   */
  notify?: AcceptedMail;
}

/** Aviso al remitente verificado cuyo correo se ha descartado por tamaño. */
export const EMAIL_TOO_BIG_TEXT =
  'Tu correo pesa más de 5 MB (seguramente por un adjunto) y no lo he leído. Mándame la petición en un correo sin adjuntos grandes, o compárteme un enlace al fichero.';

/** Cabeceras desplegadas (lineas de continuacion unidas), en orden. */
export function parseHeaders(raw: string): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  for (const line of raw.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i < 1) continue;
    out.push({ name: line.slice(0, i).trim().toLowerCase(), value: line.slice(i + 1).trim() });
  }
  return out;
}

const header = (hs: Array<{ name: string; value: string }>, name: string): string[] =>
  hs.filter((h) => h.name === name).map((h) => h.value);

/** La direccion de un From con exactamente un buzon; si no, null. */
export function singleAddress(from: string): string | null {
  const angle = [...from.matchAll(/<([^<>\s]+@[^<>\s]+)>/g)];
  if (angle.length > 1) return null;
  if (angle.length === 1) {
    const outside = from.replace(/"[^"]*"/g, '').replace(/<[^<>]*>/g, '');
    if (outside.includes('@') || outside.includes(',')) return null;
    return (angle[0]?.[1] ?? '').toLowerCase();
  }
  const bare = from.trim();
  return /^[^@\s,<>]+@[^@\s,<>]+$/.test(bare) ? bare.toLowerCase() : null;
}

/**
 * dkim=pass alineado en la cabecera de NUESTRO servidor: la primera
 * Authentication-Results cuyo authserv-id es `authserv`. Si la primera
 * cabecera de ese servidor no dice pass, no se busca otra mas abajo.
 */
export function dkimPassFor(
  hs: Array<{ name: string; value: string }>,
  domain: string,
  authserv: string,
): boolean {
  const ours = header(hs, 'authentication-results').find(
    (v) => (v.split(';')[0] ?? '').trim().split(/\s+/)[0]?.toLowerCase() === authserv,
  );
  if (!ours) return false;
  const d = domain.toLowerCase();
  for (const part of ours.split(';').slice(1)) {
    const m = /^\s*dkim\s*=\s*(\w+)/i.exec(part);
    if (!m || m[1]?.toLowerCase() !== 'pass') continue;
    const signer = /header\.(?:d|i)\s*=\s*@?([^\s;]+)/i.exec(part)?.[1]?.toLowerCase();
    if (!signer) continue;
    const sd = signer.includes('@') ? (signer.split('@')[1] ?? '') : signer;
    if (d === sd || d.endsWith(`.${sd}`)) return true;
  }
  return false;
}

const ids = (s: string): string[] =>
  s.match(/<[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9.-]+>/g) ?? [];

/** Quita la cita del correo anterior («> …», «El … escribió:», firma «-- »). */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (/^\s*(El|On)\s.+(escribió|wrote):\s*$/i.test(line)) break;
    if (/^-- ?$/.test(line)) break;
    if (/^\s*>/.test(line)) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

export function verifyCommandMail(
  mail: RawCommandMail,
  cfg: EmailChannelConfig,
): AcceptedMail | RejectedMail {
  const hs = parseHeaders(mail.headers);
  const subject = header(hs, 'subject')[0] ?? '';
  if (!subject.toLowerCase().includes(EMAIL_SUBJECT_TAG))
    return { ok: false, reason: 'sin etiqueta [asistenta]' };
  const froms = header(hs, 'from');
  const from = froms.length === 1 ? singleAddress(froms[0] ?? '') : null;
  if (!from) return { ok: false, reason: 'From ausente, repetido o con varias direcciones' };
  if (!cfg.allow.includes(from))
    return { ok: false, reason: `remitente fuera de la lista: ${from}` };
  const domain = from.split('@')[1] ?? '';
  if (!dkimPassFor(hs, domain, cfg.authserv)) {
    return { ok: false, reason: `sin dkim=pass de ${cfg.authserv} para ${domain}` };
  }
  const mid = header(hs, 'message-id');
  const messageId =
    mid.length === 1 && ids(mid[0] ?? '').length === 1 ? (ids(mid[0] ?? '')[0] ?? null) : null;
  const irt = ids(header(hs, 'in-reply-to').join(' '));
  const inReplyTo = irt[0] ?? null;
  const references = [...new Set(ids(header(hs, 'references').join(' ')))].slice(-20);
  if (mail.size > EMAIL_MAX_BYTES) {
    return {
      ok: false,
      reason: 'correo de más de 5 MB',
      notify: { ok: true, from, subject, text: '', messageId, inReplyTo, references },
    };
  }
  const text = sliceSafe(stripQuoted(mail.text), MAX_TEXT);
  if (!text) return { ok: false, reason: 'correo sin texto' };
  return { ok: true, from, subject, text, messageId, inReplyTo, references };
}

/**
 * Root thread ID for multi-turn email conversations:
 * `References[0] ?? In-Reply-To ?? Message-ID ?? fallback`.
 */
export function rootThreadId(
  mail: Pick<AcceptedMail, 'references' | 'inReplyTo' | 'messageId'>,
  fallback: string,
): string {
  return mail.references[0] ?? mail.inReplyTo ?? mail.messageId ?? fallback;
}

/** La respuesta en el mismo hilo. */
export function replyRequest(to: AcceptedMail, text: string): SendRequest {
  const subject = /^re:/i.test(to.subject) ? to.subject : `Re: ${to.subject}`;
  const chain: string[] = [];
  for (const id of [
    ...to.references,
    ...(to.inReplyTo ? [to.inReplyTo] : []),
    ...(to.messageId ? [to.messageId] : []),
  ]) {
    if (!chain.includes(id)) chain.push(id);
  }
  const refs = chain.slice(-20);
  return {
    to: [to.from],
    subject,
    text,
    ...(to.messageId ? { inReplyTo: to.messageId } : {}),
    ...(refs.length > 0 ? { references: refs } : {}),
  };
}

export type EmailAuditEvent = {
  uid: string;
  accepted: boolean;
  reason?: string;
  /** Correo descartado por tamaño: si el aviso al remitente verificado salió. */
  notified?: boolean;
};

/**
 * Lo ignorado va al registro de auditoría (`pa auditoria`), no solo al log:
 * es la única huella de que alguien intentó mandar órdenes por correo.
 */
export function emailAuditRecord(e: EmailAuditEvent): {
  actor: string;
  action: string;
  target: string;
  result: 'blocked';
  detail: string;
} {
  const detail = e.reason ?? 'ignorado';
  return {
    actor: EMAIL_CHANNEL,
    action: 'correo.ignorado',
    target: `uid:${e.uid}`,
    result: 'blocked',
    detail:
      e.notified === undefined
        ? detail
        : `${detail}; aviso al remitente ${e.notified ? 'enviado' : 'NO enviado'}`,
  };
}

export interface EmailChannelDeps {
  config: EmailChannelConfig;
  /** Correos nuevos desde la ultima llamada (el buzon recuerda su cursor). */
  poll(): Promise<RawCommandMail[]>;
  send(req: SendRequest): Promise<SendResult>;
  /** Registro de auditoria de lo ignorado. */
  audit(event: EmailAuditEvent): void;
  intervalMs?: number;
  now?: () => Date;
  /** Optional directory where active email reply thread metadata is persisted. */
  stateDir?: string;
  /** Optional explicit JSON file path for persisting active email reply thread metadata. */
  stateFile?: string;
}

interface PersistedEmailThread {
  from: string;
  subject: string;
  messageId: string | null;
  inReplyTo?: string | null;
  references: string[];
}

export const EMAIL_THREADS_FILENAME = 'correo-threads.json';

/**
 * Hilos de correo recordados para engancharles la respuesta. Sin tope, un daemon que
 * dura semanas guardaba en memoria cada correo recibido (con su texto) para siempre.
 */
export const EMAIL_THREADS_MAX = 1000;

export const EMAIL_APPROVAL_NOTE =
  'Esto necesita tu aprobación: te la he mandado por Telegram (las aprobaciones nunca van por correo).';

/**
 * Adaptador de canal. Los correos de una misma cadena comparten el hilo raíz:
 * chatId «correo:<remitente>», threadId = References[0] ?? In-Reply-To ?? Message-ID,
 * y cada respuesta se engancha al último mensaje recibido en ese hilo.
 */
export class EmailChannel implements ChannelAdapter {
  readonly name = EMAIL_CHANNEL;
  readonly account: string;
  readonly #deps: EmailChannelDeps;
  readonly #threads = new Map<string, AcceptedMail>();
  readonly #statePath: string | null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #handlers: ChannelHandlers | null = null;
  #polling = false;

  constructor(account: string, deps: EmailChannelDeps) {
    this.account = account;
    this.#deps = deps;
    this.#statePath =
      deps.stateFile ?? (deps.stateDir ? join(deps.stateDir, EMAIL_THREADS_FILENAME) : null);
    this.#loadThreads();
  }

  async start(handlers: ChannelHandlers): Promise<void> {
    this.#handlers = handlers;
    await this.pollOnce();
    this.#timer = setInterval(() => void this.pollOnce(), this.#deps.intervalMs ?? 60_000);
    this.#timer.unref?.();
  }

  /** Una pasada por el buzon; devuelve cuantos correos entraron como turno. */
  async pollOnce(): Promise<number> {
    if (this.#polling || !this.#handlers) return 0;
    this.#polling = true;
    let accepted = 0;
    try {
      for (const raw of await this.#deps.poll()) {
        const v = verifyCommandMail(raw, this.#deps.config);
        if (!v.ok) {
          if (v.notify) {
            const r = await this.#deps
              .send(replyRequest(v.notify, EMAIL_TOO_BIG_TEXT))
              .catch(() => ({ ok: false }) as SendResult);
            this.#deps.audit({ uid: raw.uid, accepted: false, reason: v.reason, notified: r.ok });
          } else {
            this.#deps.audit({ uid: raw.uid, accepted: false, reason: v.reason });
          }
          continue;
        }
        this.#deps.audit({ uid: raw.uid, accepted: true });
        const messageId = v.messageId ?? `uid:${raw.uid}`;
        const threadId = rootThreadId(v, messageId);
        this.#threads.delete(threadId);
        this.#threads.set(threadId, v);
        while (this.#threads.size > EMAIL_THREADS_MAX) {
          const oldest = this.#threads.keys().next();
          if (oldest.done) break;
          this.#threads.delete(oldest.value);
        }
        this.#saveThreads();
        const inbound: Inbound = {
          channel: EMAIL_CHANNEL,
          account: this.account,
          chatId: `${EMAIL_CHANNEL}:${v.from}`,
          threadId,
          userId: v.from,
          text: v.text,
          authorised: true,
          messageId,
          receivedAt: (this.#deps.now?.() ?? new Date()).toISOString(),
        };
        accepted++;
        await this.#handlers.onMessage(inbound);
      }
    } finally {
      this.#polling = false;
    }
    return accepted;
  }

  async send(outbound: Outbound): Promise<string | null> {
    const to =
      (outbound.threadId ? this.#threads.get(outbound.threadId) : undefined) ??
      (outbound.replyToMessageId ? this.#threads.get(outbound.replyToMessageId) : undefined) ??
      (outbound.replyToMessageId
        ? [...this.#threads.values()].find((m) => m.messageId === outbound.replyToMessageId)
        : undefined);
    if (!to) return null;
    const body = outbound.format === 'marks' ? stripMarks(outbound.text) : outbound.text;
    const text = outbound.buttons?.length ? `${body}\n\n${EMAIL_APPROVAL_NOTE}` : body;
    const r = await this.#deps.send(replyRequest(to, text));
    return r.ok ? (r.id ?? null) : null;
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#handlers = null;
    this.#saveThreads();
  }

  isReady(): boolean {
    return this.#handlers !== null;
  }

  #loadThreads(): void {
    if (!this.#statePath) return;
    try {
      const raw = readFileSync(this.#statePath, 'utf8');
      const parsed = JSON.parse(raw) as {
        threads?: Array<[string, PersistedEmailThread]>;
      };
      if (!parsed || !Array.isArray(parsed.threads)) return;
      for (const entry of parsed.threads.slice(-EMAIL_THREADS_MAX)) {
        if (!Array.isArray(entry) || entry.length !== 2) continue;
        const [key, meta] = entry;
        if (
          typeof key !== 'string' ||
          !key ||
          !meta ||
          typeof meta !== 'object' ||
          typeof meta.from !== 'string' ||
          typeof meta.subject !== 'string'
        ) {
          continue;
        }
        const references = Array.isArray(meta.references)
          ? meta.references.filter((r): r is string => typeof r === 'string').slice(-20)
          : [];
        this.#threads.set(key, {
          ok: true,
          from: meta.from,
          subject: meta.subject,
          text: '',
          messageId: typeof meta.messageId === 'string' ? meta.messageId : null,
          inReplyTo: typeof meta.inReplyTo === 'string' ? meta.inReplyTo : null,
          references,
        });
      }
    } catch {
      // Missing or corrupted state file starts fresh without crashing the channel.
    }
  }

  #saveThreads(): void {
    if (!this.#statePath) return;
    try {
      mkdirSync(dirname(this.#statePath), { recursive: true });
      const threads: Array<[string, PersistedEmailThread]> = [];
      for (const [key, m] of this.#threads) {
        threads.push([
          key,
          {
            from: m.from,
            subject: m.subject,
            messageId: m.messageId,
            inReplyTo: m.inReplyTo ?? null,
            references: m.references,
          },
        ]);
      }
      const data = JSON.stringify({ version: 1, threads }, null, 2);
      const tmp = `${this.#statePath}.tmp`;
      writeFileSync(tmp, data, 'utf8');
      try {
        renameSync(tmp, this.#statePath);
      } catch {
        writeFileSync(this.#statePath, data, 'utf8');
      }
    } catch {
      // Best-effort persistence: disk errors must not break mail polling.
    }
  }
}
