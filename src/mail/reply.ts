/** Explicit owner-command reply adapter. No autonomous send entry point or model tool. */
import { createHash } from 'node:crypto';
import { vaultGet } from '../vault.js';
import { sendMail } from './client.js';
import type { ReadMailAccount } from './idle.js';
import { type ReplyMessage, readReplyThread } from './reader.js';
import type { MailAccount, SendResult } from './types.js';

export interface SendMailAccount extends MailAccount {
  /** Optional explicit TLS mode for SMTP (true = implicit TLS/465, false = STARTTLS/587). */
  smtpSecure?: boolean;
}

export interface SmtpConfig {
  custom: boolean;
  host: string;
  port: number;
  secure: boolean;
}

function parseSmtpSecure(raw: string | undefined): boolean | undefined {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v) return undefined;
  if (v === '1' || v === 'true' || v === 'yes') return true;
  if (v === '0' || v === 'false' || v === 'no') return false;
  throw new Error(`PA_SMTP_SECURE debe ser 1/true o 0/false, no "${raw}".`);
}

function parseSmtpPort(raw: string | undefined, fallback: number): number {
  const v = (raw ?? '').trim();
  if (!v) return fallback;
  if (!/^\d+$/.test(v)) throw new Error(`PA_SMTP_PORT no es un puerto válido: "${raw}".`);
  const port = Number(v);
  if (port < 1 || port > 65_535) throw new Error(`PA_SMTP_PORT fuera de rango: ${port}.`);
  return port;
}

/**
 * Resolves SMTP settings from environment variables (`PA_SMTP_HOST`, `PA_SMTP_PORT`,
 * `PA_SMTP_SECURE`), defaulting to Gmail (`smtp.gmail.com:465`, implicit TLS) when
 * `PA_SMTP_HOST` is not set.
 */
export function resolveSmtpConfig(env: NodeJS.ProcessEnv = process.env): SmtpConfig {
  const rawHost = (env.PA_SMTP_HOST ?? '').trim();
  const explicitSecure = parseSmtpSecure(env.PA_SMTP_SECURE);
  if (!rawHost) {
    const port = parseSmtpPort(env.PA_SMTP_PORT, explicitSecure === false ? 587 : 465);
    return {
      custom: false,
      host: 'smtp.gmail.com',
      port,
      secure: explicitSecure ?? port === 465,
    };
  }
  if (rawHost.length > 253 || !/^[a-zA-Z0-9.-]+$/.test(rawHost) || rawHost.startsWith('.')) {
    throw new Error(`PA_SMTP_HOST no es un servidor SMTP válido: "${rawHost}".`);
  }
  const defaultPort = explicitSecure === false ? 587 : 465;
  const port = parseSmtpPort(env.PA_SMTP_PORT, defaultPort);
  return {
    custom: true,
    host: rawHost,
    port,
    secure: explicitSecure ?? port === 465,
  };
}

export async function loadSendMailAccount(
  get: (key: string) => Promise<string | undefined | null> = vaultGet,
  env: NodeJS.ProcessEnv = process.env,
): Promise<SendMailAccount | null> {
  const address = (await get('mailSend:address'))?.trim();
  const rawPassword = await get('mailSend:password');
  if (!address || !rawPassword?.trim()) return null;
  const smtp = resolveSmtpConfig(env);
  if (!smtp.custom) {
    const password = rawPassword.replace(/ /g, '');
    if (!/^[^@\s]+@gmail\.com$/i.test(address) || !/^[a-zA-Z]{16}$/.test(password))
      throw new Error('mailSend requiere Gmail y contraseña de aplicación dedicada.');
    return {
      address,
      password,
      imapHost: 'imap.gmail.com',
      imapPort: 993,
      smtpHost: smtp.host,
      smtpPort: smtp.port,
      ...(smtp.secure !== (smtp.port === 465) ? { smtpSecure: smtp.secure } : {}),
    };
  }
  if (!/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(address)) {
    throw new Error('mailSend requiere una dirección de correo válida.');
  }
  const password = rawPassword.trim();
  const imapHost = (env.PA_IMAP_HOST ?? '').trim() || smtp.host.replace(/^smtp([.-])/i, 'imap$1');
  return {
    address,
    password,
    imapHost,
    imapPort: 993,
    smtpHost: smtp.host,
    smtpPort: smtp.port,
    smtpSecure: smtp.secure,
  };
}
function recipient(from: string): string {
  if (!/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(from))
    throw new Error('Remitente no es una dirección única válida.');
  return from;
}
function fingerprint(message: ReplyMessage): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        message.id,
        message.from,
        message.subject,
        message.text,
        message.at,
        message.messageId,
        message.references,
        message.replyTo,
        message.threadDigest,
      ]),
    )
    .digest('hex');
}
export interface ReplyDeps {
  readAccount: () => Promise<ReadMailAccount | null>;
  sendAccount: () => Promise<MailAccount | null>;
  read?: (account: ReadMailAccount, id: string) => Promise<ReplyMessage | null>;
  send?: typeof sendMail;
  review: (preview: string) => Promise<boolean>;
}
/** Owner-only dispatcher invokes this once per explicit command, never from a model. */
export async function replyOnOwnerRequest(
  id: string,
  body: string,
  deps: ReplyDeps,
): Promise<SendResult> {
  if (!/^[1-9]\d*:[1-9]\d*$/.test(id) || !body.trim() || body.length > 2500)
    throw new Error('Necesita UIDVALIDITY:UID y texto de 1 a 2500 caracteres.');
  const reader = await deps.readAccount();
  const sender = await deps.sendAccount();
  if (!reader || !sender) throw new Error('Falta configurar mailRead o mailSend.');
  if (reader.address.toLowerCase() !== sender.address.toLowerCase())
    throw new Error('Cuenta de lectura y envío distintas.');
  const read = deps.read ?? readReplyThread;
  const original = await read(reader, id);
  if (!original) throw new Error('Correo no disponible.');
  if (!original.messageId || !original.threadDigest) throw new Error('Hilo no verificable');
  const to = recipient(original.from);
  const subject = /^re:/i.test(original.subject) ? original.subject : `Re: ${original.subject}`;
  if (/[\r\n\u2028\u2029]/u.test(subject) || subject.length > 300)
    throw new Error('Asunto no válido.');
  const text = body.trim();
  const preview = `De: ${sender.address}\nPara: ${to}\nCC/BCC: nadie\nRemitente observado, identidad no verificada. Reply-To no se usa: ${original.replyTo.join(', ') || 'ninguno'}. Auth informativa (sin verificar): ${original.authenticationResults || 'no disponible'}. Hilo: ${original.threadCount} mensajes.\nAsunto: ${subject}\n\n${text}\n\n¿Enviar exactamente este correo?`;
  if (!(await deps.review(preview))) return { ok: false, error: 'Envío no aprobado.' };
  // Last read before sending: changed source requires a new review, never a silent edit.
  const current = await read(reader, id);
  if (!current || fingerprint(current) !== fingerprint(original))
    return { ok: false, error: 'El correo cambió durante la revisión. No enviado.' };
  return (deps.send ?? sendMail)(sender, {
    to: [to],
    subject,
    text,
    inReplyTo: original.messageId,
    references: [...original.references, original.messageId],
  });
}
