/**
 * La fuente de correo de ahorro, pasando por el `searchMail` real con imapflow falseado:
 * buzón en solo lectura, ninguna operación de escritura y el criterio BEFORE llega al servidor.
 */
import { describe, expect, it, vi } from 'vitest';

const WRITE_METHODS = [
  'messageFlagsAdd',
  'messageFlagsSet',
  'messageFlagsRemove',
  'messageDelete',
  'messageMove',
  'messageCopy',
  'append',
  'mailboxCreate',
  'mailboxDelete',
  'mailboxRename',
  'setFlagColor',
];
const rec = vi.hoisted(() => ({
  calls: [] as string[],
  lockArgs: [] as unknown[][],
  criteria: [] as Array<Record<string, unknown>>,
}));

vi.mock('imapflow', () => {
  const base = {};
  function ImapFlow() {
    return new Proxy(base, {
      get: (t, prop: string) => {
        if (prop === 'connect' || prop === 'close' || prop === 'logout') return async () => {};
        if (prop === 'getMailboxLock') {
          return async (...a: unknown[]) => {
            rec.lockArgs.push(a);
            return { release: () => {} };
          };
        }
        if (prop === 'search') {
          return async (c: Record<string, unknown>) => {
            rec.criteria.push(c);
            return [1];
          };
        }
        // searchMail lee por lotes con `client.fetch(...)` (iterador asíncrono, fase 2).
        if (prop === 'fetch') {
          return async function* () {
            yield {
              uid: 1,
              envelope: { subject: 'hola', from: [{ address: 'a@b.es' }], date: new Date(0) },
              source: Buffer.from('Subject: hola\r\n\r\ncuerpo'),
              flags: new Set<string>(),
            };
          };
        }
        if (typeof prop === 'string' && !(prop in t)) {
          return async () => {
            rec.calls.push(prop);
          };
        }
        return (t as never)[prop];
      },
    });
  }
  return { ImapFlow };
});

import { imapMailSource } from '../../src/ahorro/fuente-correo.js';

describe('imapMailSource sobre searchMail real', () => {
  it('abre en solo lectura, no escribe nada y pide since y before al servidor', async () => {
    const NOW = Date.UTC(2026, 11, 1);
    const fuente = imapMailSource({
      account: async () => ({
        address: 'a@b.es',
        password: 'x',
        imapHost: 'h',
        imapPort: 993,
        smtpHost: 's',
        smtpPort: 465,
      }),
      now: () => NOW,
    });
    await fuente.fetchSince(NOW - 3 * 86_400_000);
    expect(rec.lockArgs.length).toBeGreaterThan(0);
    for (const a of rec.lockArgs) expect(a[1]).toEqual({ readOnly: true });
    expect(rec.calls.filter((c) => WRITE_METHODS.includes(c))).toEqual([]);
    expect(rec.criteria.length).toBeGreaterThan(0);
    for (const c of rec.criteria) {
      expect(c.since).toBeInstanceOf(Date);
      expect(c.before).toBeInstanceOf(Date);
      expect(c.unseen).toBeUndefined();
    }
  });
});
