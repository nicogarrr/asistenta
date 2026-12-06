/** Epoch-bound, read-only Gmail reader. Header claims are metadata, never authority. */
import { createHash } from 'node:crypto';
import type { FetchMessageObject, ImapFlow } from 'imapflow';
import { toMessage } from './client.js';
import type { ReadMailAccount } from './idle.js';
import {
  bajarCalendarios,
  type CalendarStructNode,
  calendarioCortado,
  SOURCE_MAX_BYTES,
} from './invitacion-grande.js';
import type { MailMessage } from './types.js';

export interface ReplyMessage extends MailMessage {
  messageId: string | null;
  references: string[];
  replyTo: string[];
  authenticationResults: string;
  /** Las Authentication-Results en crudo y en orden (la primera es la de nuestro servidor). */
  authenticationResultsList: string[];
  threadDigest: string;
  threadCount: number;
  /** Names and sizes only (from BODYSTRUCTURE); the bytes are never downloaded here. */
  attachments?: MailAttachment[];
}
export function parseHeaderMetadata(headers: Buffer | undefined) {
  const text = (headers?.toString('utf8') ?? '').replace(/\r?\n[ \t]+/g, ' ');
  const fields = new Map<string, string[]>();
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i < 1) continue;
    const key = line.slice(0, i).toLowerCase();
    fields.set(key, [...(fields.get(key) ?? []), line.slice(i + 1).trim()]);
  }
  const ids = (s: string) => s.match(/<[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9.-]+>/g) ?? [];
  const mid = fields.get('message-id') ?? [];
  return {
    messageId:
      mid.length === 1 && ids(mid[0] ?? '').length === 1 && ids(mid[0] ?? '')[0] === mid[0]
        ? (mid[0] ?? null)
        : null,
    references: [...new Set(ids((fields.get('references') ?? []).join(' ')))].slice(-20),
    // La lista entera, sin cortar ni plegar: de ella sale el dkim=pass que decide si un
    // correo vale para un código de registro; el resumen plegado es solo para enseñar.
    authenticationResultsList: fields.get('authentication-results') ?? [],
    authenticationResults: (fields.get('authentication-results') ?? [])
      .join(' | ')
      .replace(/\s+/g, ' ')
      .slice(0, 350),
  };
}
const QUERY = {
  uid: true,
  envelope: true,
  source: { maxLength: SOURCE_MAX_BYTES },
  flags: true,
  threadId: true,
  bodyStructure: true,
  headers: ['message-id', 'references', 'authentication-results'],
} as const;
async function withReader<T>(
  account: ReadMailAccount,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  const { ImapFlow } = await import('imapflow');
  const client = new ImapFlow({
    host: account.imapHost,
    port: account.imapPort,
    secure: true,
    auth: { user: account.address, pass: account.password },
    logger: false,
    socketTimeout: 15000,
  });
  const timer = setTimeout(() => client.close(), 20000);
  try {
    await client.connect();
    return await fn(client);
  } finally {
    clearTimeout(timer);
    client.close();
  }
}
function message(raw: FetchMessageObject, calendariosAparte: string[] = []): ReplyMessage {
  const meta = parseHeaderMetadata(raw.headers);
  return {
    ...toMessage(raw as never, 'INBOX', calendariosAparte),
    ...meta,
    replyTo: (raw.envelope?.replyTo ?? []).map((a) => a.address ?? '').filter(Boolean),
    attachments: attachmentsOf(raw.bodyStructure as StructNode | undefined),
    threadDigest: '',
    threadCount: 0,
  };
}
export async function listReplyInbox(
  account: ReadMailAccount,
): Promise<Array<{ ref: string; from: string; subject: string }>> {
  return withReader(account, async (client) => {
    const box = await client.mailboxOpen('INBOX', { readOnly: true });
    if (!box.readOnly) throw new Error('Read-only required');
    const found = await client.search({ all: true }, { uid: true });
    if (!Array.isArray(found)) throw new Error('Search failed');
    const result = [];
    for (const uid of found.slice(-8).reverse()) {
      const row = await client.fetchOne(String(uid), { uid: true, envelope: true }, { uid: true });
      if (row)
        result.push({
          ref: `${box.uidValidity}:${uid}`,
          from: row.envelope?.from?.map((a) => a.address ?? '').join(', ') ?? '',
          subject: row.envelope?.subject ?? '(sin asunto)',
        });
    }
    return result;
  });
}
export async function readReplyThread(
  account: ReadMailAccount,
  ref: string,
): Promise<ReplyMessage | null> {
  if (!/^[1-9]\d*:[1-9]\d*$/.test(ref)) throw new Error('Invalid reference');
  return withReader(account, async (client) => {
    const [validity, uid] = ref.split(':');
    const inbox = await client.mailboxOpen('INBOX', { readOnly: true });
    if (!inbox.readOnly || String(inbox.uidValidity) !== validity)
      throw new Error('Referencia caducada');
    const raw = await client.fetchOne(
      uid ?? '',
      { ...QUERY, headers: [...QUERY.headers] },
      { uid: true },
    );
    if (!raw) return null;
    if (!raw.threadId) throw new Error('Servidor sin identidad de hilo Gmail');
    // Invitación detrás de un HTML grande (la fuente se pide cortada): solo esa parte.
    const cortados = calendarioCortado(raw.source, raw.bodyStructure as CalendarStructNode);
    const result = message(
      raw,
      cortados.length ? await bajarCalendarios(client, raw.uid, cortados) : [],
    );
    if (!result.messageId) throw new Error('Sin Message-ID RFC válido');
    // Gmail's special-use All Mail includes user's sent replies as well as inbox messages.
    const folders = await client.list();
    const all = folders.filter((f) => f.specialUse === '\\All');
    if (all.length !== 1) throw new Error('No se puede verificar Todo el correo');
    const box = await client.mailboxOpen(all[0]?.path ?? '', { readOnly: true });
    if (!box.readOnly) throw new Error('Read-only required');
    const uids = await client.search({ threadId: raw.threadId }, { uid: true });
    if (!Array.isArray(uids) || !uids.length || uids.length > 30)
      throw new Error('Hilo no verificable o demasiado largo');
    const rows = [];
    for (const id of uids.sort((a, b) => a - b)) {
      const row = await client.fetchOne(
        String(id),
        { uid: true, envelope: true, headers: ['message-id', 'references'] },
        { uid: true },
      );
      if (!row) throw new Error('Hilo cambió durante lectura');
      rows.push([
        row.uid,
        row.envelope?.messageId,
        row.envelope?.from,
        row.envelope?.to,
        row.envelope?.subject,
        row.envelope?.date,
        parseHeaderMetadata(row.headers).messageId,
      ]);
    }
    const after = await client.search({ threadId: raw.threadId }, { uid: true });
    if (
      !Array.isArray(after) ||
      JSON.stringify([...after].sort((a, b) => a - b)) !== JSON.stringify(uids)
    )
      throw new Error('Hilo cambió durante lectura');
    result.threadCount = rows.length;
    result.threadDigest = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    return result;
  });
}
/** Only an explicit reply to one specific bot card selects "ese". Never last-message guessing. */
export function resolveReplyCard(
  text: string,
  replyTo: string | undefined,
  cards: Map<string, string>,
): string | null {
  return /^responde(?:r)? a ese\s*\n/i.test(text) && replyTo ? (cards.get(replyTo) ?? null) : null;
}

export interface InboxQuery {
  from?: string;
  subject?: string;
  text?: string;
  unreadOnly?: boolean;
  /** Only messages at or after this epoch ms. */
  since?: number;
}
export interface InboxRow {
  ref: string;
  from: string;
  subject: string;
  at: number;
  seen: boolean;
}
/** IMAP SEARCH criteria for the inbox list. Pure, so it is testable without a server. */
export function inboxCriteria(query: InboxQuery): Record<string, unknown> {
  const criteria: Record<string, unknown> = {};
  if (query.from?.trim()) criteria.from = query.from.trim();
  if (query.subject?.trim()) criteria.subject = query.subject.trim();
  if (query.text?.trim()) criteria.text = query.text.trim();
  if (query.unreadOnly) criteria.seen = false;
  if (query.since && Number.isFinite(query.since)) criteria.since = new Date(query.since);
  return Object.keys(criteria).length ? criteria : { all: true };
}
/** Read-only inbox search for the chat tool: envelopes only, newest first, refs `UIDVALIDITY:UID`. */
export async function searchInbox(
  account: ReadMailAccount,
  query: InboxQuery,
  limit = 10,
): Promise<InboxRow[]> {
  return withReader(account, async (client) => {
    const box = await client.mailboxOpen('INBOX', { readOnly: true });
    if (!box.readOnly) throw new Error('Read-only required');
    const found = await client.search(inboxCriteria(query), { uid: true });
    if (!Array.isArray(found)) throw new Error('Search failed');
    const rows: InboxRow[] = [];
    for (const uid of found.slice(-Math.max(1, Math.min(limit, 20))).reverse()) {
      const row = await client.fetchOne(
        String(uid),
        { uid: true, envelope: true, flags: true },
        { uid: true },
      );
      if (!row) continue;
      rows.push({
        ref: `${box.uidValidity}:${uid}`,
        from: row.envelope?.from?.map((a) => a.address ?? '').join(', ') ?? '',
        subject: row.envelope?.subject ?? '(sin asunto)',
        at: row.envelope?.date ? new Date(row.envelope.date).getTime() : 0,
        seen: row.flags?.has('\\Seen') ?? false,
      });
    }
    return rows;
  });
}

export interface MailAttachment {
  name: string;
  size: number;
}
/** The subset of an IMAP BODYSTRUCTURE node this module reads. */
export interface StructNode {
  type?: string;
  size?: number;
  disposition?: string;
  parameters?: Record<string, string>;
  dispositionParameters?: Record<string, string>;
  childNodes?: StructNode[];
}
/** Attachment names and sizes from BODYSTRUCTURE (max 20). Inline text bodies are not attachments. */
export function attachmentsOf(root: StructNode | undefined): MailAttachment[] {
  const out: MailAttachment[] = [];
  const walk = (node: StructNode | undefined, depth: number) => {
    if (!node || depth > 20 || out.length >= 20) return;
    if (node.childNodes?.length) {
      for (const child of node.childNodes) walk(child, depth + 1);
      return;
    }
    const name = node.dispositionParameters?.filename ?? node.parameters?.name ?? '';
    const isAttachment = node.disposition?.toLowerCase() === 'attachment' || Boolean(name);
    if (!isAttachment) return;
    const clean = name
      .replace(/[\r\n\t\u2028\u2029]+/g, ' ')
      .trim()
      .slice(0, 120);
    out.push({ name: clean || `(sin nombre, ${node.type ?? 'archivo'})`, size: node.size ?? 0 });
  };
  walk(root, 0);
  return out;
}
