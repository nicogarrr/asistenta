import { describe, expect, it } from 'vitest';
import { detectSignal, groupSubscriptions, type Signal } from '../../src/ahorro/detector.js';
import type { MailMessage } from '../../src/mail/types.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5);
const mail = (o: Partial<MailMessage> & { subject: string; text: string }): MailMessage => ({
  id: o.id ?? `m${Math.random()}`,
  from: o.from ?? 'Netflix <info@mailer.netflix.com>',
  to: ['yo@example.com'],
  subject: o.subject,
  text: o.text,
  at: o.at ?? T0,
  seen: true,
  folder: 'INBOX',
});

describe('detectSignal: un correo -> señal de suscripción', () => {
  it('cargo mensual con importe', () => {
    const s = detectSignal(
      mail({
        subject: 'Recibo de tu suscripción',
        text: 'Te hemos cobrado 12,99 € de tu suscripción mensual.',
      }),
    );
    expect(s).toMatchObject({
      kind: 'charge',
      merchant: 'netflix.com',
      cents: 1299,
      period: 'mensual',
    });
  });

  it('aviso de renovación anual con fecha explícita', () => {
    const s = detectSignal(
      mail({
        from: 'Dropbox <no-reply@dropbox.com>',
        subject: 'Tu plan se renovará',
        text: 'Tu suscripción anual se renovará automáticamente el 15/03/2027 por 119,88 EUR.',
      }),
    );
    expect(s).toMatchObject({
      kind: 'renewal_notice',
      cents: 11988,
      period: 'anual',
      renewsAt: Date.UTC(2027, 2, 15),
    });
  });

  it('fin de prueba gratuita', () => {
    const s = detectSignal(
      mail({
        subject: 'Tu prueba gratuita termina pronto',
        text: 'Tu prueba gratuita termina el 2 de febrero de 2026; después pagarás 9,99 € al mes.',
      }),
    );
    expect(s).toMatchObject({
      kind: 'trial_end',
      cents: 999,
      period: 'mensual',
      renewsAt: Date.UTC(2026, 1, 2),
    });
  });

  it('inglés: monthly receipt', () => {
    const s = detectSignal(
      mail({
        from: 'Spotify <no-reply@spotify.com>',
        subject: 'Your receipt',
        text: 'Payment received. Monthly plan: 10,99 EUR.',
      }),
    );
    expect(s).toMatchObject({
      kind: 'charge',
      merchant: 'spotify.com',
      cents: 1099,
      period: 'mensual',
    });
  });

  it('promoción: nada', () => {
    expect(
      detectSignal(
        mail({
          subject: 'Oferta: suscripción a mitad de precio',
          text: 'Recibo de tu suscripción mensual: cargo de 4,99 €, descuento solo hoy.',
        }),
      ),
    ).toBeNull();
  });

  it('un pedido suelto sin palabra de suscripción ni periodo no es suscripción', () => {
    const s = detectSignal(
      mail({ from: 'Amazon <a@amazon.es>', subject: 'Tu factura', text: 'Importe: 23,40 €' }),
    );
    expect(groupSubscriptions(s ? [s] : [])).toEqual([]);
  });

  it('varios importes o importe ilegible: no se inventa el importe', () => {
    const s = detectSignal(
      mail({
        subject: 'Recibo suscripción',
        text: 'Suscripción mensual: 9,99 € más 2,00 € de gastos.',
      }),
    );
    expect(s?.cents ?? null).toBeNull();
  });

  it('abono o reembolso se marca aparte y nunca como cargo', () => {
    const s = detectSignal(
      mail({
        subject: 'Reembolso de tu suscripción',
        text: 'Te hemos reembolsado 12,99 € de tu suscripción mensual.',
      }),
    );
    expect(s?.kind).toBe('refund');
  });
});

describe('groupSubscriptions: señales -> suscripciones recurrentes', () => {
  const ch = (merchant: string, cents: number, at: number): Signal => ({
    kind: 'charge',
    merchant,
    cents,
    period: null,
    at,
    msgId: `${merchant}-${at}`,
  });

  it('tres cargos iguales cada ~30 días: mensual, confianza alta, próximo estimado', () => {
    const subs = groupSubscriptions([
      ch('netflix.com', 1299, T0),
      ch('netflix.com', 1299, T0 + 30 * DAY),
      ch('netflix.com', 1299, T0 + 61 * DAY),
    ]);
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({
      merchant: 'netflix.com',
      cents: 1299,
      period: 'mensual',
      confidence: 'alta',
      charges: 3,
    });
    expect(subs[0]?.nextEstimatedAt).toBeGreaterThan(T0 + 61 * DAY);
    expect(subs[0]?.estimated).toBe(true);
  });

  it('dos cargos iguales a ~30 días: mensual pero confianza media', () => {
    const subs = groupSubscriptions([ch('hbo.com', 899, T0), ch('hbo.com', 899, T0 + 31 * DAY)]);
    expect(subs[0]).toMatchObject({ period: 'mensual', confidence: 'media', charges: 2 });
  });

  it('el mismo correo leído dos veces (mismo id) cuenta una sola vez', () => {
    const a = ch('hbo.com', 899, T0);
    const b = { ...ch('hbo.com', 899, T0 + 30 * DAY), msgId: 'otro' };
    expect(groupSubscriptions([a, a, b])[0]).toMatchObject({ period: 'mensual', charges: 2 });
  });

  it('importes distintos o intervalos irregulares: no es recurrente', () => {
    expect(
      groupSubscriptions([ch('tienda.es', 1000, T0), ch('tienda.es', 2500, T0 + 30 * DAY)]),
    ).toEqual([]);
    expect(
      groupSubscriptions([
        ch('tienda.es', 1000, T0),
        ch('tienda.es', 1000, T0 + 4 * DAY),
        ch('tienda.es', 1000, T0 + 90 * DAY),
      ]),
    ).toEqual([]);
  });

  it('un solo cargo con periodo declarado en el correo: confianza media', () => {
    const s: Signal = {
      kind: 'charge',
      merchant: 'spotify.com',
      cents: 1099,
      period: 'mensual',
      at: T0,
      msgId: 'a',
    };
    expect(groupSubscriptions([s])[0]).toMatchObject({
      merchant: 'spotify.com',
      period: 'mensual',
      confidence: 'media',
      charges: 1,
    });
  });

  it('un aviso de renovación anual aporta la fecha exacta, sin marcarla como estimada', () => {
    const n: Signal = {
      kind: 'renewal_notice',
      merchant: 'dropbox.com',
      cents: 11988,
      period: 'anual',
      at: T0,
      msgId: 'n',
      renewsAt: Date.UTC(2027, 2, 15),
    };
    expect(groupSubscriptions([n])[0]).toMatchObject({
      nextEstimatedAt: Date.UTC(2027, 2, 15),
      estimated: false,
      confidence: 'media',
    });
  });

  it('un reembolso no cuenta como cargo', () => {
    const r: Signal = {
      kind: 'refund',
      merchant: 'netflix.com',
      cents: 1299,
      period: null,
      at: T0 + 31 * DAY,
      msgId: 'r',
    };
    const subs = groupSubscriptions([ch('netflix.com', 1299, T0), r]);
    expect(subs.every((x) => x.charges <= 1)).toBe(true);
  });

  describe('cargos sin palabra de suscripción ni periodo', () => {
    const cobro = (at: number, id: string, extra: { subject?: string; text?: string } = {}) =>
      detectSignal(
        mail({
          id,
          from: 'Pagos <no-reply@billing.example>',
          subject: extra.subject ?? 'Cobro realizado',
          text: extra.text ?? 'Hemos cobrado 9,99 EUR en tu tarjeta.',
          at,
        }),
      ) as Signal;

    it('un cargo suelto sin palabra clave NO da suscripción', () => {
      const s = cobro(T0, 'a');
      expect(s).toMatchObject({ kind: 'charge', cents: 999, period: null });
      expect(groupSubscriptions([s])).toEqual([]);
    });

    it('sin descriptor, dos cargos no bastan: hacen falta 3 y la confianza es «baja»', () => {
      expect(groupSubscriptions([cobro(T0, 'a'), cobro(T0 + 30 * DAY, 'b')])).toEqual([]);
      const subs = groupSubscriptions([0, 30, 60].map((d, i) => cobro(T0 + d * DAY, `m${i}`)));
      expect(subs).toHaveLength(1);
      expect(subs[0]).toMatchObject({
        merchant: 'billing.example',
        cents: 999,
        period: 'mensual',
        confidence: 'baja',
        charges: 3,
      });
    });

    it('caso de la auditora: dos compras distintas del mismo remitente no se agrupan', () => {
      const subs = groupSubscriptions([
        cobro(T0, 'a', { subject: 'Tu pedido de zapatillas' }),
        cobro(T0 + 30 * DAY, 'b', { subject: 'Tu pedido de un libro' }),
      ]);
      expect(subs).toEqual([]);
      const three = groupSubscriptions([
        cobro(T0, 'a', { subject: 'Tu pedido de zapatillas' }),
        cobro(T0 + 30 * DAY, 'b', { subject: 'Tu pedido de un libro' }),
        cobro(T0 + 60 * DAY, 'c', { subject: 'Tu pedido de una funda' }),
      ]);
      expect(three).toEqual([]);
    });

    it('con últimos dígitos de tarjeta, dos cargos iguales dan un grupo «baja»', () => {
      const t = 'Hemos cobrado 9,99 EUR en tu tarjeta terminada en 4242.';
      const subs = groupSubscriptions([
        cobro(T0, 'a', { text: t }),
        cobro(T0 + 30 * DAY, 'b', { text: t }),
      ]);
      expect(subs).toHaveLength(1);
      expect(subs[0]?.confidence).toBe('baja');
    });

    it('distinta tarjeta = grupo distinto', () => {
      const subs = groupSubscriptions([
        cobro(T0, 'a', { text: 'Hemos cobrado 9,99 EUR, tarjeta terminada en 1111.' }),
        cobro(T0 + 30 * DAY, 'b', { text: 'Hemos cobrado 9,99 EUR, tarjeta terminada en 2222.' }),
      ]);
      expect(subs).toEqual([]);
    });

    it('el mes o el número en el asunto no separa recibos de una misma cuota', () => {
      const subs = groupSubscriptions([
        cobro(T0, 'a', { subject: 'Recibo de enero 2026 nº 123' }),
        cobro(T0 + 30 * DAY, 'b', { subject: 'Recibo de febrero 2026 nº 456' }),
        cobro(T0 + 60 * DAY, 'c', { subject: 'Recibo de marzo 2026 nº 789' }),
      ]);
      expect(subs).toHaveLength(1);
    });

    it('un cargo con periodo declarado sigue siendo «media» y no baja', () => {
      const m = (id: string, at: number) =>
        detectSignal(
          mail({
            id,
            subject: 'Recibo',
            text: 'Te hemos cobrado 12,99 € de tu suscripción mensual.',
            at,
          }),
        ) as Signal;
      const subs = groupSubscriptions([m('a', T0)]);
      expect(subs[0]?.confidence).toBe('media');
    });

    it('dos cargos iguales sin intervalo regular no son suscripción', () => {
      const subs = groupSubscriptions([
        cobro(T0, 'a') as Signal,
        cobro(T0 + 12 * DAY, 'b') as Signal,
      ]);
      expect(subs).toEqual([]);
    });

    it('un reembolso, un aviso o una oferta sin palabra clave no dan señal', () => {
      expect(
        detectSignal(mail({ subject: 'Reembolso', text: 'Reembolso de 9,99 EUR en tu tarjeta.' })),
      ).toBeNull();
      expect(
        detectSignal(mail({ subject: 'Oferta', text: 'Cargo de 9,99 EUR con descuento' })),
      ).toBeNull();
    });
  });
});

describe('detectSignal: una fecha explícita anterior al propio correo no es la próxima renovación', () => {
  const aviso = (at: number, fecha: string) =>
    detectSignal(
      mail({
        from: 'Dropbox <no-reply@dropbox.com>',
        subject: 'Tu plan se renovará',
        text: `Tu suscripción anual se renovará automáticamente. Última factura: ${fecha}. Importe 119,88 EUR.`,
        at,
      }),
    );

  it('fecha pasada respecto al correo: se ignora (sin renewsAt)', () => {
    const s = aviso(Date.UTC(2027, 5, 1), '15/03/2026');
    expect(s?.kind).toBe('renewal_notice');
    expect(s?.renewsAt).toBeUndefined();
  });

  it('fecha futura respecto al correo: se conserva', () => {
    const s = aviso(Date.UTC(2027, 1, 1), '15/03/2027');
    expect(s?.renewsAt).toBe(Date.UTC(2027, 2, 15));
  });

  it('fecha del mismo día del correo: se conserva', () => {
    const s = aviso(Date.UTC(2027, 2, 15, 18), '15/03/2027');
    expect(s?.renewsAt).toBe(Date.UTC(2027, 2, 15));
  });

  it('una fecha antigua no pisa la estimación por intervalo al agrupar', () => {
    const old = aviso(Date.UTC(2026, 5, 1), '15/03/2025') as Signal;
    const subs = groupSubscriptions([
      old,
      { ...old, kind: 'charge', msgId: 'c1', at: Date.UTC(2026, 4, 1) },
      { ...old, kind: 'charge', msgId: 'c2', at: Date.UTC(2026, 5, 1) },
    ]);
    expect(subs[0]?.nextEstimatedAt ?? 0).toBeGreaterThan(Date.UTC(2026, 5, 1));
  });
});
