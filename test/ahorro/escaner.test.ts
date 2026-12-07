import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { type MailSource, scanMail } from '../../src/ahorro/escaner.js';
import { baselineAt, initAhorroStore, listSubscriptions } from '../../src/ahorro/registro.js';
import type { MailMessage } from '../../src/mail/types.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5);
const NOW = T0 + 100 * DAY;
const rec = (
  n: number,
  from = 'Netflix <info@mailer.netflix.com>',
  cents = '12,99',
): MailMessage => ({
  id: `${from}-${n}`,
  from,
  to: ['yo@example.com'],
  subject: 'Recibo de tu suscripción',
  text: `Te hemos cobrado ${cents} € de tu suscripción mensual.`,
  at: T0 + n * 30 * DAY,
  seen: true,
  folder: 'INBOX',
});
const other: MailMessage = {
  id: 'x1',
  from: 'Ana <ana@gmail.com>',
  to: ['yo@example.com'],
  subject: 'Cena',
  text: 'Nos vemos el viernes',
  at: T0,
  seen: true,
  folder: 'INBOX',
};

/** Lector de mentira: guarda las llamadas y solo sabe leer. */
function source(
  all: MailMessage[],
  fail = false,
  ignoreSince = false,
): MailSource & { calls: Array<number | null> } {
  const calls: Array<number | null> = [];
  return {
    calls,
    async fetchSince(since) {
      calls.push(since);
      if (fail) throw new Error('imap caído');
      return all.filter((m) => ignoreSince || since === null || m.at >= since);
    },
  };
}

describe('escáner de correo (solo lectura)', () => {
  let db: DatabaseSync;
  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    initAhorroStore(db);
  });

  it('la primera pasada siembra el historial y no propone nada', async () => {
    const r = await scanMail(db, source([rec(0), rec(1), rec(2), other]), NOW);
    expect(r).toMatchObject({ ok: true, seeded: true, scanned: 4, newSignals: 3, nuevas: [] });
    expect(baselineAt(db)).toBe(NOW);
    expect(listSubscriptions(db)).toHaveLength(1);
  });

  it('la primera pasada lee todo el historial (since null); la segunda, desde la última marca con margen', async () => {
    const src = source([rec(0)]);
    await scanMail(db, src, NOW);
    await scanMail(db, src, NOW + DAY);
    expect(src.calls[0]).toBeNull();
    expect(src.calls[1]).toBe(NOW - DAY);
  });

  it('después de sembrar, una suscripción nueva se devuelve como nueva una sola vez', async () => {
    await scanMail(db, source([rec(0), rec(1), rec(2)]), NOW);
    const hbo = [rec(0, 'HBO <a@hbo.com>', '8,99'), rec(1, 'HBO <a@hbo.com>', '8,99')];
    const r2 = await scanMail(db, source([...hbo], false, true), NOW + DAY);
    expect(r2.nuevas.map((s) => s.merchant)).toEqual(['hbo.com']);
    const r3 = await scanMail(db, source([...hbo], false, true), NOW + 2 * DAY);
    expect(r3.nuevas).toEqual([]);
    expect(r3.newSignals).toBe(0);
  });

  it('si el lector falla no se mueve la marca y no se pierde nada', async () => {
    await scanMail(db, source([rec(0), rec(1), rec(2)]), NOW);
    const r = await scanMail(db, source([], true), NOW + DAY);
    expect(r).toMatchObject({ ok: false, seeded: false, scanned: 0, nuevas: [] });
    expect(r.error).toBe('no se pudo leer el correo');
    const src = source([rec(3)]);
    await scanMail(db, src, NOW + 2 * DAY);
    expect(src.calls[0]).toBe(NOW - DAY);
  });

  it('si el primer intento falla no hay siembra: el siguiente sigue siendo la primera pasada', async () => {
    await scanMail(db, source([], true), NOW);
    expect(baselineAt(db)).toBeNull();
    const r = await scanMail(db, source([rec(0), rec(1), rec(2)]), NOW + DAY);
    expect(r).toMatchObject({ ok: true, seeded: true, nuevas: [] });
  });

  it('el error no filtra el mensaje del lector (puede llevar datos de la cuenta)', async () => {
    const leaky: MailSource = {
      async fetchSince() {
        throw new Error('LOGIN failed for yo@example.com password=hunter2');
      },
    };
    const r = await scanMail(db, leaky, NOW);
    expect(JSON.stringify(r)).not.toMatch(/hunter2|example\.com/);
  });

  it('tope por pasada: no procesa más de 2000 correos y avisa de que quedan más', async () => {
    const many = Array.from({ length: 2500 }, (_, i) => ({ ...other, id: `o${i}`, at: T0 + i }));
    const r = await scanMail(db, source(many), NOW);
    expect(r.scanned).toBe(2000);
    expect(r.hasMore).toBe(true);
  });

  // Defecto reproducido por la auditora: con 2001 recibos válidos, el 2001 no se registraba nunca.
  it('con más correos que el tope, las pasadas siguientes recuperan los que quedaron fuera', async () => {
    const many = Array.from({ length: 2001 }, (_, i) =>
      rec(0, `Tienda${i} <a@tienda${i}.com>`, '5,00'),
    ).map((m, i) => ({ ...m, at: T0 + i * 1000, text: `${m.text} Plan mensual.` }));
    // IMAP suele devolver lo más nuevo primero: el escáner no puede fiarse del orden.
    const src = source([...many].reverse());
    const r1 = await scanMail(db, src, NOW);
    expect(r1).toMatchObject({ scanned: 2000, hasMore: true, seeded: false });
    expect(baselineAt(db)).toBeNull();
    const r2 = await scanMail(db, src, NOW + 1);
    expect(r2.hasMore).toBe(false);
    expect(r2.seeded).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ahorro_signals').get()).toEqual({ n: 2001 });
    expect(baselineAt(db)).not.toBeNull();
  });

  it('mientras la siembra no termina no se proponen suscripciones antiguas como nuevas', async () => {
    const many = Array.from({ length: 2001 }, (_, i) => ({
      ...rec(0, `Tienda${i} <a@tienda${i}.com>`, '5,00'),
      at: T0 + i * 1000,
    }));
    const src = source(many);
    const r1 = await scanMail(db, src, NOW);
    const r2 = await scanMail(db, src, NOW + 1);
    expect(r1.nuevas).toEqual([]);
    expect(r2.nuevas).toEqual([]);
  });

  it('una pasada completa sigue avanzando la marca a «ahora»', async () => {
    const src = source([rec(0)]);
    await scanMail(db, src, NOW);
    await scanMail(db, src, NOW + 10 * DAY);
    await scanMail(db, src, NOW + 11 * DAY);
    expect(src.calls[2]).toBe(NOW + 10 * DAY - DAY);
  });

  describe('cargos sin palabra de suscripción (de extremo a extremo, con el registro)', () => {
    const cobro = (n: number, subject: string): MailMessage => ({
      id: `p${n}`,
      from: 'Pagos <no-reply@billing.example>',
      to: ['yo@example.com'],
      subject,
      text: 'Hemos cobrado 9,99 EUR en tu tarjeta.',
      at: T0 + n * 30 * DAY,
      seen: true,
      folder: 'INBOX',
    });

    it('tres cobros iguales del mismo concepto: una suscripción de confianza baja', async () => {
      await scanMail(db, source([other]), NOW - 100 * DAY);
      const r = await scanMail(db, source([0, 1, 2].map((n) => cobro(n, 'Cobro realizado'))), NOW);
      expect(r.nuevas).toHaveLength(1);
      expect(r.nuevas[0]).toMatchObject({ merchant: 'billing.example', confidence: 'baja' });
      expect(listSubscriptions(db)[0]?.confidence).toBe('baja');
    });

    it('tres compras de conceptos distintos del mismo remitente: nada', async () => {
      await scanMail(db, source([other]), NOW - 100 * DAY);
      const r = await scanMail(
        db,
        source([
          cobro(0, 'Tu pedido de zapatillas'),
          cobro(1, 'Tu pedido de un libro'),
          cobro(2, 'Tu pedido de una funda'),
        ]),
        NOW,
      );
      expect(r.nuevas).toEqual([]);
      expect(listSubscriptions(db)).toEqual([]);
    });
  });
});
