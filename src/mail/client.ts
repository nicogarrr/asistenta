/**
 * Talking to a real mailbox over IMAP and SMTP.
 *
 * Why these two libraries and not raw sockets: IMAP is not a line protocol you can
 * half-implement. It has literals, untagged responses, a state machine per folder and
 * an IDLE mode whose inactivity timer will disconnect you at exactly the wrong moment.
 * `imapflow` handles all of that and is MIT; `nodemailer` does the same for SMTP. Both
 * are free and both are what everyone else uses, which is the point — a bespoke
 * protocol implementation is the thing that breaks silently at 3 a.m.
 *
 * Everything that can hold a secret is loaded from the vault at the moment of use and
 * discarded when the call ends. `redactSecrets` runs on every error that is about to
 * be logged, because an IMAP error message is allowed to quote the command that failed
 * and that command can carry the login.
 */

import type { ImapFlow } from 'imapflow';
import { localTimeZone } from '../datecontext.js';
import { invitacionLineas } from '../ics.js';
import { log } from '../log.js';
import { foldAccents } from '../text.js';
import { vaultGet } from '../vault.js';
import { calendarPartsOf, extractBodyText } from './mime.js';
import {
  GMAIL_IMAP_HOST,
  GMAIL_IMAP_PORT,
  GMAIL_SMTP_HOST,
  GMAIL_SMTP_PORT,
  type MailAccount,
  type MailMessage,
  type MailSearchQuery,
  redactSecrets,
  type SendRequest,
  type SendResult,
} from './types.js';

/**
 * Read the account out of the vault.
 *
 * Returns null rather than throwing when it is not configured: a half-configured
 * mailbox is a normal state while the user is still setting it up, and a daemon that
 * refuses to start over a missing app password would be worse than one that says
 * "no hay correo configurado" when asked.
 */
export async function loadAccount(): Promise<MailAccount | null> {
  const address = (await vaultGet('mail:address'))?.trim();
  const password = await vaultGet('mail:password');
  if (!address || !password) return null;
  return {
    address,
    password,
    imapHost: await hostSetting('mail:imapHost', GMAIL_IMAP_HOST),
    imapPort: await portSetting('mail:imapPort', GMAIL_IMAP_PORT),
    smtpHost: await hostSetting('mail:smtpHost', GMAIL_SMTP_HOST),
    smtpPort: await portSetting('mail:smtpPort', GMAIL_SMTP_PORT),
  };
}

/**
 * Un ajuste vaciado en el vault («») vale lo mismo que uno ausente: el valor por
 * defecto. Antes un host «» conectaba a localhost y un puerto «» se leía como 0.
 */
async function hostSetting(key: string, fallback: string): Promise<string> {
  const value = (await vaultGet(key))?.trim();
  return value ? value : fallback;
}

/** Puerto válido (1–65535) o el de por defecto; «abc» ya no da NaN. */
async function portSetting(key: string, fallback: number): Promise<number> {
  const raw = (await vaultGet(key))?.trim();
  if (!raw || !/^\d+$/.test(raw)) return fallback;
  const port = Number(raw);
  return port >= 1 && port <= 65_535 ? port : fallback;
}

/**
 * Turn an IMAP envelope + body text into the shape the agent sees.
 *
 * The raw message is not kept. It is the RFC 5322 source, which carries the Received
 * chain, the sender's IP and every header the sending server chose to add; none of
 * that is what the agent needs and all of it is a leak.
 */
export function toMessage(
  raw: {
    uid: number;
    envelope?: {
      from?: Array<{ address?: string }>;
      to?: Array<{ address?: string }>;
      subject?: string;
      date?: Date;
    };
    source?: Buffer | string;
    flags?: Set<string>;
  },
  folder: string,
  /** Invitaciones bajadas aparte porque la fuente vino cortada (mail/invitacion-grande.ts). */
  calendariosAparte: readonly string[] = [],
): MailMessage {
  const envelope = raw.envelope ?? {};
  // Cuerpo decodificado (MIME, quoted-printable, base64, charset), prefiriendo
  // text/plain; el HTML pierde el marcado para no citar el píxel de seguimiento.
  const text = extractBodyText(raw.source ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // Una invitación de calendario (.ics) va en un adjunto que el cuerpo no trae: su fecha, su
  // sitio o que es una cancelación, leídos sin modelo, delante (no los corta el tope de 8000).
  let invitaciones: string[] = [];
  try {
    invitaciones = invitacionLineas(
      [...calendarPartsOf(raw.source ?? ''), ...calendariosAparte],
      localTimeZone(),
    );
  } catch {
    invitaciones = [];
  }
  const withInvite = invitaciones.length ? `${invitaciones.join('\n')}\n\n${text}` : text;

  return {
    id: String(raw.uid),
    from:
      envelope.from
        ?.map((f) => f.address ?? '')
        .filter(Boolean)
        .join(', ') ?? '',
    to: (envelope.to ?? []).map((t) => t.address ?? '').filter(Boolean),
    subject: envelope.subject?.trim() ? envelope.subject : '(sin asunto)',
    text: withInvite.slice(0, 8000),
    // Una cabecera Date ilegible llega como Invalid Date: NaN rompería ordenar y
    // comparar fechas aguas abajo (agenda, resúmenes). 0 = «sin fecha».
    at: envelope.date && Number.isFinite(envelope.date.getTime()) ? envelope.date.getTime() : 0,
    seen: raw.flags?.has('\\Seen') ?? false,
    folder,
  };
}

/**
 * Open, do one thing, close.
 *
 * A long-lived IMAP connection is the thing that silently dies behind a NAT and turns
 * the next call into a hang. Short connections are slower per call and always work,
 * which is the right trade for a mailbox the agent touches a few times a day.
 */
async function withImap<T>(
  account: MailAccount,
  folder: string,
  fn: (client: ImapFlow) => Promise<T>,
  deadlineMs?: number,
): Promise<T> {
  const { ImapFlow } = await import('imapflow');
  const client = new ImapFlow({
    host: account.imapHost,
    port: account.imapPort,
    secure: true,
    auth: { user: account.address, pass: account.password },
    logger: false,
    socketTimeout: 30_000,
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const work = (async (): Promise<T> => {
      await client.connect();
      // EXAMINE, no SELECT: withImap solo sirve a lecturas (searchMail). Con el buzón en
      // solo lectura el servidor rechaza cualquier cambio de flags aunque un día se cuele uno.
      const lock = await client.getMailboxLock(folder, { readOnly: true });
      try {
        return await fn(client);
      } finally {
        lock.release();
      }
    })();
    if (deadlineMs === undefined) return await work;
    // Deadline duro, no de inactividad: un servidor que gotea bytes derrota el
    // socketTimeout. Al vencer se cierra el socket y la operación MUERE aquí —
    // no queda una conexión colgada apilándose tras el barrido que la abandonó.
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => {
        client.close();
        reject(new Error(`imap: más de ${deadlineMs} ms sin respuesta`));
      }, deadlineMs);
      timer.unref?.();
      work.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (err: unknown) => {
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
  } finally {
    if (timer) clearTimeout(timer);
    await client.logout().catch(() => {});
  }
}

/** Build the IMAP search query the same way for every caller. */
function searchCriteria(query: MailSearchQuery): Record<string, unknown> {
  const criteria: Record<string, unknown> = { all: true };
  if (query.unreadOnly) criteria.unseen = true;
  if (query.since) criteria.since = new Date(query.since);
  if (query.before) criteria.before = new Date(query.before);
  if (query.from) criteria.from = query.from;
  if (query.subject) criteria.subject = query.subject;
  return criteria;
}

function matchesFreeText(message: MailMessage, q: string): boolean {
  // Sin tildes ni mayúsculas: «reunion» encuentra «Reunión».
  const needle = foldAccents(q.trim());
  return (
    foldAccents(message.subject).includes(needle) || foldAccents(message.text).includes(needle)
  );
}

/** Cuántos correos, como mucho, se leen para un filtro de texto libre. */
const FREE_TEXT_SCAN = 200;
/** Máximo de UIDs por lote en `client.fetch(...)` para evitar peticiones IMAP individuales. */
const FETCH_BATCH_SIZE = 50;

export async function searchMail(
  account: MailAccount,
  query: MailSearchQuery,
  limit = 20,
  deadlineMs?: number,
  /** true: solo sobre, flags y fecha; el cuerpo ni se pide al servidor (`text` queda vacío). */
  soloCabeceras = false,
): Promise<MailMessage[]> {
  return withImap(
    account,
    'INBOX',
    async (client) => {
      const uids = await client.search(searchCriteria(query), { uid: true });
      const list = Array.isArray(uids) ? uids : [];
      // Newest first: a mailbox search is almost always "what came in recently", and
      // IMAP hands back uids in ascending order.
      const newestFirst = list.slice().reverse();
      const wanted = Math.max(1, limit);
      const freeText = query.q?.trim() ?? '';
      // Sin texto libre bastan los `limit` más nuevos. Con texto libre el filtro es
      // local, así que se sigue mirando hacia atrás hasta reunir `limit` aciertos
      // (con techo): antes solo se miraban los `limit` más nuevos y un correo que
      // coincidía pero era algo más antiguo no aparecía nunca.
      const scan = freeText ? Math.max(wanted, FREE_TEXT_SCAN) : wanted;
      const targetUids = newestFirst.slice(0, scan);
      if (targetUids.length === 0) return [];
      const fetchFields = soloCabeceras
        ? { uid: true, envelope: true, flags: true }
        : { uid: true, envelope: true, source: true, flags: true };
      const batchSize = freeText
        ? Math.min(FETCH_BATCH_SIZE, Math.max(wanted, 5))
        : FETCH_BATCH_SIZE;
      const found: MailMessage[] = [];
      for (let i = 0; i < targetUids.length && found.length < wanted; i += batchSize) {
        const batch = targetUids.slice(i, i + batchSize);
        const byUid = new Map<number, MailMessage>();
        for await (const raw of client.fetch(batch, fetchFields, { uid: true })) {
          if (!raw) continue;
          byUid.set(raw.uid, toMessage(raw as never, 'INBOX'));
        }
        for (const uid of batch) {
          if (found.length >= wanted) break;
          const message = byUid.get(uid);
          if (!message) continue;
          if (freeText && !matchesFreeText(message, freeText)) continue;
          found.push(message);
        }
      }
      return found;
    },
    deadlineMs,
  );
}

const SMTP_TIMEOUT_MS = 30_000;
const SMTP_SOCKET_TIMEOUT_MS = 60_000;

/**
 * Send one message.
 *
 * Sending is the side of the mailbox the user has to approve: it is the only action
 * here that reaches another person. The approval is not asked for here — the gate owns
 * that — but every send is logged so "did it actually go out" is answerable.
 */
export async function sendMail(account: MailAccount, req: SendRequest): Promise<SendResult> {
  // «  » o «» no son destinatarios: antes contaban y el fallo llegaba del SMTP.
  const to = req.to.map((addr) => addr.trim()).filter(Boolean);
  if (!to.length) return { ok: false, error: 'falta el destinatario' };
  if (!req.subject.trim() || !req.text.trim()) return { ok: false, error: 'falta asunto o cuerpo' };

  // nodemailer solo se carga al enviar de verdad (no en cada arranque de `pa`).
  const { createTransport } = await import('nodemailer');
  const smtpSecure =
    (account as MailAccount & { smtpSecure?: boolean }).smtpSecure ?? account.smtpPort === 465;
  const transport = createTransport({
    host: account.smtpHost,
    port: account.smtpPort,
    secure: smtpSecure,
    auth: { user: account.address, pass: account.password },
    // Sin esto nodemailer espera hasta 2 min a conectar y 10 min a un socket
    // callado: un SMTP colgado dejaba el turno parado ese tiempo.
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
  });

  try {
    const info = await transport.sendMail({
      from: account.address,
      to: to.join(', '),
      ...(req.cc?.length ? { cc: req.cc.join(', ') } : {}),
      subject: req.subject,
      text: req.text,
      ...(req.attachments?.length ? { attachments: req.attachments } : {}),
      ...(req.inReplyTo
        ? { inReplyTo: req.inReplyTo, references: req.references ?? [req.inReplyTo] }
        : {}),
    });
    log.info('mail sent', { to: to.length, subject: req.subject.length });
    return { ok: true, id: String(info.messageId ?? '') };
  } catch (err) {
    const why = redactSecrets(err instanceof Error ? err.message : String(err));
    log.warn('mail send failed', { error: why });
    return { ok: false, error: why };
  } finally {
    transport.close();
  }
}
