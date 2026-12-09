/**
 * Contrato de «el correo solo se lee»: leer el correo (búsqueda, escáner, lector) nunca
 * marca como leído, no mueve, no borra y no cambia etiquetas. Es la base de la fase de
 * ahorro (docs/ahorro.md): Nico pidió que Gmail nunca se borre ni se marque leído.
 *
 * Tres capas:
 * 1. La librería: el FETCH de imapflow pide siempre BODY.PEEK (un BODY[] a secas marca
 *    \Seen). Si una actualización de imapflow lo cambiara, esto lo pilla.
 * 2. `searchMail` con imapflow falseado: abre el buzón en solo lectura (EXAMINE) y no
 *    llama a ninguna operación de escritura.
 * 3. El escáner de cabeceras con un cliente que revienta ante cualquier escritura.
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
        if (prop === 'search') return async () => [1, 2];
        // searchMail lee por lotes con `client.fetch(...)` (iterador asíncrono, fase 2).
        if (prop === 'fetch') {
          return async function* (_uids: number[], query: Record<string, unknown>) {
            rec.calls.push(`fetchOne:${Object.keys(query).sort().join(',')}`);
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

import { searchMail } from '../src/mail/client.js';
import { scanInbox } from '../src/mail/scan.js';

const ACCOUNT = {
  address: 'a@b.es',
  password: 'x',
  imapHost: 'h',
  imapPort: 993,
  smtpHost: 's',
  smtpPort: 465,
};

/** Todos los átomos `value` de un árbol de atributos IMAP. */
function atoms(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) for (const n of node) atoms(n, out);
  else if (node && typeof node === 'object') {
    const o = node as Record<string, unknown>;
    if (typeof o.value === 'string') out.push(o.value);
    for (const v of Object.values(o)) if (v && typeof v === 'object') atoms(v, out);
  }
  return out;
}

describe('imapflow: el FETCH usa siempre PEEK', () => {
  const shapes: Array<[string, Record<string, unknown>]> = [
    ['client.ts', { uid: true, envelope: true, source: true, flags: true }],
    ['reader.ts', { uid: true, envelope: true, source: { maxLength: 1000 }, flags: true }],
    ['scan.ts', { uid: true, envelope: true, flags: true, headers: ['list-unsubscribe', 'from'] }],
    ['estructura', { uid: true, envelope: true, bodyStructure: true }],
  ];
  for (const [name, query] of shapes) {
    it(`consulta de ${name}: ningún BODY[] sin PEEK`, async () => {
      const mod = (await import('imapflow/lib/commands/fetch.js')) as {
        default: (c: unknown, r: string, q: unknown, o: unknown) => Promise<unknown>;
      };
      let sent: unknown[] = [];
      const connection = {
        states: { SELECTED: 'S' },
        state: 'S',
        mailbox: { path: 'INBOX' },
        capabilities: new Set<string>(),
        enabled: new Set<string>(),
        exec: async (_cmd: string, attrs: unknown[]) => {
          sent = attrs;
          return { response: { attributes: [] } };
        },
      };
      await mod.default(connection, '1', query, { uid: true }).catch(() => {});
      const flat = atoms(sent).map((v) => v.toUpperCase());
      expect(flat.length).toBeGreaterThan(0);
      expect(flat).not.toContain('BODY');
      expect(flat).not.toContain('BINARY');
      if (query.source || query.headers) expect(flat.some((v) => v.endsWith('.PEEK'))).toBe(true);
    });
  }
});

describe('searchMail: solo lectura', () => {
  it('abre el buzón en solo lectura y no llama a ninguna escritura', async () => {
    rec.calls.length = 0;
    rec.lockArgs.length = 0;
    const found = await searchMail(ACCOUNT, { unreadOnly: true }, 5);
    expect(found.length).toBeGreaterThan(0);
    expect(rec.lockArgs).toHaveLength(1);
    expect(rec.lockArgs[0]?.[1]).toEqual({ readOnly: true });
    expect(rec.calls.filter((c) => WRITE_METHODS.includes(c))).toEqual([]);
  });
});

describe('escáner de cabeceras: solo lectura', () => {
  it('abre en readOnly y un cliente que revienta ante escrituras no se entera', async () => {
    const calls: string[] = [];
    const client = new Proxy(
      {
        connect: async () => {},
        logout: async () => {},
        mailboxOpen: async (_p: string, o: { readOnly: boolean }) => {
          calls.push(`open:${o.readOnly}`);
          return { readOnly: true };
        },
        search: async () => [1],
        fetchOne: async () => ({
          uid: 1,
          envelope: { subject: 's', from: [{ address: 'a@b.es' }], date: new Date(0) },
          flags: new Set<string>(),
          headers: Buffer.from(''),
        }),
      } as Record<string, unknown>,
      {
        get: (t, p: string) => {
          if (p in t) return t[p];
          if (WRITE_METHODS.includes(p)) throw new Error(`escritura prohibida: ${p}`);
          return undefined;
        },
      },
    );
    const rows = await scanInbox(client as never, { limit: 5 });
    expect(rows).toHaveLength(1);
    expect(calls).toEqual(['open:true']);
  });
});
