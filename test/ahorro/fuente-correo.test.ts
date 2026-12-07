import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MAX_SCAN_MESSAGES, scanMail } from '../../src/ahorro/escaner.js';
import {
  HISTORIAL_DIAS,
  imapMailSource,
  TOPE_VENTANA,
  VENTANA_DIAS,
} from '../../src/ahorro/fuente-correo.js';
import { listSubscriptions } from '../../src/ahorro/registro.js';
import type { MailAccount, MailMessage, MailSearchQuery } from '../../src/mail/types.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1, 12);
const ACCOUNT: MailAccount = {
  address: 'a@b.es',
  password: 'x',
  imapHost: 'h',
  imapPort: 993,
  smtpHost: 's',
  smtpPort: 465,
};
const msg = (id: string, at: number, seen = false): MailMessage => ({
  id,
  from: 'Netflix <info@mailer.netflix.com>',
  to: ['yo@example.com'],
  subject: 'Recibo de tu suscripción',
  text: 'Te hemos cobrado 12,99 € de tu suscripción mensual.',
  at,
  seen,
  folder: 'INBOX',
});

/** Buzón de mentira que respeta since/before y devuelve lo más nuevo primero, con tope. */
function buzon(all: MailMessage[]) {
  const queries: Array<{ q: MailSearchQuery; limit: number; deadline?: number }> = [];
  return {
    queries,
    search: async (_a: MailAccount, q: MailSearchQuery, limit: number, deadline?: number) => {
      queries.push({ q, limit, deadline });
      return all
        .filter(
          (m) =>
            (q.since === undefined || m.at >= q.since) &&
            (q.before === undefined || m.at < q.before),
        )
        .sort((a, b) => b.at - a.at)
        .slice(0, limit);
    },
  };
}
const deps = (b: ReturnType<typeof buzon>, over: object = {}) => ({
  account: async () => ACCOUNT,
  search: b.search,
  now: () => NOW,
  ...over,
});

describe('imapMailSource', () => {
  it('sin cuenta falla con un error fijo y no lee nada', async () => {
    const b = buzon([]);
    const s = imapMailSource(deps(b, { account: async () => null }));
    await expect(s.fetchSince(null)).rejects.toThrow('no hay cuenta de correo configurada');
    expect(b.queries).toHaveLength(0);
  });

  it('con since null siembra HISTORIAL_DIAS atrás y trae todo lo del rango, sin duplicados', async () => {
    const dentro = [msg('a', NOW - 10 * DAY), msg('b', NOW - 200 * DAY), msg('c', NOW - 399 * DAY)];
    const fuera = msg('viejo', NOW - (HISTORIAL_DIAS + 20) * DAY);
    const b = buzon([...dentro, fuera]);
    const out = await imapMailSource(deps(b)).fetchSince(null);
    expect(out.map((m) => m.id).sort()).toEqual(['a', 'b', 'c']);
  });

  it('con since lee desde ese instante y deja fuera lo anterior (aunque el margen lo traiga)', async () => {
    const since = NOW - 5 * DAY;
    const b = buzon([msg('antes', since - 1), msg('justo', since), msg('despues', NOW - DAY)]);
    const out = await imapMailSource(deps(b)).fetchSince(since);
    expect(out.map((m) => m.id).sort()).toEqual(['despues', 'justo']);
  });

  it('lee por ventanas de VENTANA_DIAS, de la más antigua a la más nueva, con plazo duro y tope fijo', async () => {
    const b = buzon([]);
    await imapMailSource(deps(b)).fetchSince(NOW - 70 * DAY);
    expect(b.queries.length).toBe(3);
    const since = b.queries.map((x) => x.q.since as number);
    expect([...since].sort((x, y) => x - y)).toEqual(since);
    expect(since[1] - since[0]).toBe(VENTANA_DIAS * DAY);
    for (const x of b.queries) {
      expect(x.limit).toBe(TOPE_VENTANA);
      expect(x.deadline).toBe(60_000);
      expect(x.q.unreadOnly).toBeUndefined();
    }
  });

  it('un correo en el borde entre dos ventanas llega una sola vez', async () => {
    const since = NOW - 70 * DAY;
    const borde = msg('borde', since + VENTANA_DIAS * DAY);
    const b = buzon([borde]);
    const out = await imapMailSource(deps(b)).fetchSince(since);
    expect(out.map((m) => m.id)).toEqual(['borde']);
  });

  it('una ventana que llena el tope de lectura falla cerrado (no pierde lo más antiguo en silencio)', async () => {
    const llena = Array.from({ length: TOPE_VENTANA }, (_, i) => msg(`m${i}`, NOW - DAY - i));
    const b = buzon(llena);
    await expect(imapMailSource(deps(b)).fetchSince(NOW - 5 * DAY)).rejects.toThrow(
      'ventana de correo demasiado grande',
    );
  });

  it('una ventana justo por debajo del tope se lee entera', async () => {
    const casi = Array.from({ length: TOPE_VENTANA - 1 }, (_, i) => msg(`m${i}`, NOW - DAY - i));
    const out = await imapMailSource(deps(buzon(casi))).fetchSince(NOW - 5 * DAY);
    expect(out).toHaveLength(TOPE_VENTANA - 1);
  });

  it('pasado el tope del escáner deja de leer ventanas (lo que falta es lo más reciente)', async () => {
    const muchos = Array.from({ length: MAX_SCAN_MESSAGES + 5 }, (_, i) =>
      msg(`m${i}`, NOW - 249 * DAY + i * (DAY / 20)),
    );
    const b = buzon(muchos);
    const out = await imapMailSource(deps(b)).fetchSince(NOW - 250 * DAY);
    expect(out.length).toBeGreaterThan(MAX_SCAN_MESSAGES);
    expect(b.queries.length).toBe(4);
  });

  it('un fallo del buzón se propaga y el escáner devuelve su error fijo sin sembrar', async () => {
    const db = new DatabaseSync(':memory:');
    const fuente = imapMailSource(
      deps(buzon([]), {
        search: async () => {
          throw new Error('LOGIN a@b.es secreto');
        },
      }),
    );
    const r = await scanMail(db, fuente, NOW);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('no se pudo leer el correo');
    expect(JSON.stringify(r)).not.toContain('secreto');
  });

  it('de punta a punta con el escáner: detecta la suscripción y no toca el estado leído de nada', async () => {
    const db = new DatabaseSync(':memory:');
    const todos = [0, 1, 2, 3].map((n) => msg(`n${n}`, NOW - (120 - n * 30) * DAY));
    const antes = JSON.stringify(todos);
    const r = await scanMail(db, imapMailSource(deps(buzon(todos))), NOW);
    expect(r.ok).toBe(true);
    expect(r.scanned).toBe(4);
    expect(listSubscriptions(db).length).toBe(1);
    expect(JSON.stringify(todos)).toBe(antes);
  });
});
