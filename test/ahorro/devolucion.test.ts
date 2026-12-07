import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { detectSignal, type Signal } from '../../src/ahorro/detector.js';
import { parseExtractoCsv } from '../../src/ahorro/extracto.js';
import {
  cazarDevolucionesSinAbono,
  PLAZO_DEVOLUCION_MS,
  redactarReclamacionDevolucion,
} from '../../src/ahorro/reembolsos.js';
import { initAhorroStore, loadSignals, saveSignals } from '../../src/ahorro/registro.js';
import type { MailMessage } from '../../src/mail/types.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 5, 10, 10);
const mail = (text: string, subject = 'Tu devolución'): MailMessage => ({
  id: `m-${text.length}-${subject}`,
  from: 'Tienda <info@mailer.tienda.com>',
  to: ['yo@example.com'],
  subject,
  text,
  at: T0,
  seen: true,
  folder: 'INBOX',
});

describe('detectSignal: devolución anunciada o hecha', () => {
  const hecha = [
    'Hemos abonado 20,00 € en tu tarjeta. Plan mensual.',
    'Se ha devuelto el importe de tu suscripción mensual: 20,00 €.',
    'El reembolso ha sido ingresado. Tu suscripción mensual: 20,00 €.',
    'Tu reembolso completado de la suscripción mensual: 20,00 €.',
    'Reembolso realizado de tu suscripción mensual: 20,00 €.',
    'Abono emitido de tu suscripción mensual: 20,00 €.',
    'Your subscription refund has been refunded: 20,00 €.',
    'Your subscription refund was issued today: 20,00 €.',
    'We have processed your subscription refund: 20,00 €.',
    'Refund completed for your subscription: 20,00 €.',
    'Hemos devuelto 20,00 € de tu suscripción mensual.',
    'Hemos reembolsado 20,00 € de tu suscripción mensual.',
    'Hemos ingresado 20,00 € de tu suscripción mensual.',
    'Se ha abonado la devolución de tu suscripción mensual: 20,00 €.',
    'Se ha reembolsado la devolución de tu suscripción mensual: 20,00 €.',
    'Se ha ingresado la devolución de tu suscripción mensual: 20,00 €.',
    'La devolución ha sido abonada. Suscripción mensual: 20,00 €.',
    'La devolución ha sido devuelta. Suscripción mensual: 20,00 €.',
    'La devolución ha sido reembolsada. Suscripción mensual: 20,00 €.',
    'Tu devolución ha sido ingresada. Suscripción mensual: 20,00 €.',
    'Abono realizado de tu suscripción mensual: 20,00 €.',
    'Abono efectuado de tu suscripción mensual: 20,00 €.',
    'Reembolso emitido de tu suscripción mensual: 20,00 €.',
    'Reembolso procesado de tu suscripción mensual: 20,00 €.',
    'Reembolso efectuado de tu suscripción mensual: 20,00 €.',
    'We have refunded your subscription: 20,00 €.',
    "We've issued your subscription refund: 20,00 €.",
    "We've processed your subscription refund: 20,00 €.",
    "We've refunded your subscription: 20,00 €.",
    'Your subscription refund has been issued: 20,00 €.',
    'Your subscription refund has been processed: 20,00 €.',
    'Your subscription refund has been completed: 20,00 €.',
    'Your subscription refund was processed: 20,00 €.',
    'Your subscription refund was completed: 20,00 €.',
    'Your subscription payment was refunded: 20,00 €.',
    'Your subscription refund issued: 20,00 €.',
    'Your subscription refund processed: 20,00 €.',
  ];
  for (const t of hecha) {
    it(`hecha: «${t.slice(0, 40)}…»`, () => {
      const s = detectSignal(mail(t));
      expect(s?.kind).toBe('refund');
      expect(s?.refundDone).toBe(true);
    });
  }

  const anunciada = [
    'Hemos recibido tu solicitud de devolución de la suscripción mensual: 20,00 €.',
    'Te devolveremos los 20,00 € de tu suscripción mensual en unos días.',
    'Tu devolución de la suscripción mensual está en trámite: 20,00 €.',
    'We will refund your subscription payment of 20,00 € soon.',
    'Aún no se ha devuelto el importe de tu suscripción mensual: 20,00 €. Devolución en trámite.',
    'Todavía no hemos abonado tu devolución de la suscripción mensual: 20,00 €.',
    'Tu devolución de la suscripción mensual: 20,00 €. Todavía no te han devuelto nada.',
    'Tu devolución de la suscripción mensual: 20,00 €. Aún no se ha reembolsado.',
    'Tu devolución de la suscripción mensual: 20,00 €. Aún no se ha ingresado.',
    'Tu devolución de la suscripción mensual: 20,00 €. Todavía no hemos todavía abonado el importe.',
    'Aún no te hemos devuelto el importe de tu suscripción mensual: 20,00 €.',
  ];
  for (const t of anunciada) {
    it(`anunciada: «${t.slice(0, 40)}…»`, () => {
      const s = detectSignal(mail(t));
      expect(s?.kind).toBe('refund');
      expect(s?.refundDone).toBe(false);
    });
  }

  it('sin importe legible, anunciada es false y hecha es true (no queda desconocida)', () => {
    const anunciada = detectSignal(
      mail('Te devolveremos el importe de tu suscripción mensual en unos días.'),
    );
    expect(anunciada?.kind).toBe('refund');
    expect(anunciada?.cents).toBeNull();
    expect(anunciada?.refundDone).toBe(false);
    const hecha = detectSignal(mail('Hemos abonado el importe de tu suscripción mensual.'));
    expect(hecha?.kind).toBe('refund');
    expect(hecha?.cents).toBeNull();
    expect(hecha?.refundDone).toBe(true);
  });

  it('un «no» lejano no niega un abono hecho', () => {
    const s = detectSignal(
      mail(
        'No se ha producido ningún error en tu suscripción mensual: hemos abonado 20,00 € en tu tarjeta.',
      ),
    );
    expect(s?.kind).toBe('refund');
    expect(s?.refundDone).toBe(true);
  });

  it('la negación llega hasta 20 caracteres, no a 21, y un punto la corta', () => {
    const con = (m: number, sep = ' ') =>
      detectSignal(
        mail(
          `Aviso: no han${sep}${'z'.repeat(m)} hemos abonado 20,00 € de tu suscripción mensual.`,
        ),
      )?.refundDone;
    // hueco entre «han» y «abonad» = 1 + m + 1 + 6 caracteres
    expect(con(12)).toBe(false);
    expect(con(13)).toBe(true);
    expect(con(3, '. ')).toBe(true);
  });

  it('«no han … hemos abonado» es una negación', () => {
    const s = detectSignal(
      mail('Hola: no han dicho que hemos abonado 20,00 € de tu suscripción mensual.'),
    );
    expect(s?.refundDone).toBe(false);
  });

  it('un cargo no lleva refundDone aunque diga «hemos abonado» en otra frase', () => {
    const s = detectSignal(
      mail('Te hemos cobrado 9,99 € de tu suscripción mensual. Hemos abonado tu saldo.', 'Recibo'),
    );
    expect(s?.kind).toBe('charge');
    expect(s?.refundDone).toBeUndefined();
  });
});

describe('registro: refundDone sobrevive al guardado y a una base antigua', () => {
  const s = (id: string, o: Partial<Signal>): Signal => ({
    kind: 'refund',
    merchant: 'tienda.com',
    cents: 2000,
    period: null,
    at: T0,
    msgId: id,
    ...o,
  });
  it('ida y vuelta', () => {
    const db = new DatabaseSync(':memory:');
    initAhorroStore(db);
    saveSignals(db, [s('a', { refundDone: true }), s('b', {}), s('c', { refundDone: false })]);
    const r = loadSignals(db);
    expect(r.find((x) => x.msgId === 'a')?.refundDone).toBe(true);
    expect(r.find((x) => x.msgId === 'b')?.refundDone).toBeUndefined();
    expect(r.find((x) => x.msgId === 'c')?.refundDone).toBe(false);
  });
  it('una base creada antes de la columna se migra sin perder señales', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(
      'CREATE TABLE ahorro_signals (msg_id TEXT PRIMARY KEY, kind TEXT NOT NULL, merchant TEXT NOT NULL, cents INTEGER, period TEXT, at INTEGER NOT NULL, renews_at INTEGER, created_at INTEGER NOT NULL)',
    );
    db.prepare(
      "INSERT INTO ahorro_signals (msg_id, kind, merchant, cents, period, at, created_at) VALUES ('viejo','refund','tienda.com',500,NULL,1,1)",
    ).run();
    initAhorroStore(db);
    const r = loadSignals(db);
    expect(r).toHaveLength(1);
    expect(r[0]?.msgId).toBe('viejo');
    expect(r[0]?.refundDone).toBeUndefined();
    // Sin saber si lo anunciaba o lo hizo, una fila antigua no genera reclamación.
    expect(cazarDevolucionesSinAbono(r, T0 + 400 * DAY)).toHaveLength(0);
    saveSignals(db, [s('nuevo', { refundDone: true })]);
    expect(loadSignals(db).find((x) => x.msgId === 'nuevo')?.refundDone).toBe(true);
  });
});

describe('extracto: un abono del banco es dinero ya ingresado', () => {
  it('el abono lleva refundDone y el cargo no', () => {
    const r = parseExtractoCsv(
      [
        'Fecha operación;Concepto;Importe;Saldo',
        '05/03/2026;Reembolso Tienda;10,00;100',
        '06/03/2026;Netflix;-12,99;90',
      ].join('\n'),
    );
    const refund = r.signals.find((x) => x.kind === 'refund');
    const charge = r.signals.find((x) => x.kind === 'charge');
    expect(refund?.refundDone).toBe(true);
    expect(charge?.refundDone).toBeUndefined();
  });
});

const sig = (id: string, at: number, o: Partial<Signal> = {}): Signal => ({
  kind: 'refund',
  merchant: 'tienda.com',
  cents: 2000,
  period: null,
  at,
  msgId: id,
  refundDone: false,
  ...o,
});
const NOW = T0 + 40 * DAY;

describe('cazarDevolucionesSinAbono', () => {
  it('anunciada hace más de 30 días y sin abono hecho: un caso', () => {
    const r = cazarDevolucionesSinAbono([sig('a', T0)], NOW);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      regla: 'devolucion_sin_abono',
      merchant: 'tienda.com',
      cents: 2000,
    });
    expect(r[0]?.anuncio.msgId).toBe('a');
  });

  it('el plazo: 30 días exactos todavía no; 30 días y 1 ms sí', () => {
    expect(PLAZO_DEVOLUCION_MS).toBe(30 * DAY);
    expect(cazarDevolucionesSinAbono([sig('a', T0)], T0 + 30 * DAY)).toHaveLength(0);
    expect(cazarDevolucionesSinAbono([sig('a', T0)], T0 + 30 * DAY + 1)).toHaveLength(1);
  });

  it('un abono hecho igual o posterior, con ese importe o sin importe legible, la atiende', () => {
    for (const cents of [2000, null]) {
      expect(
        cazarDevolucionesSinAbono(
          [sig('a', T0), sig('h', T0 + 5 * DAY, { refundDone: true, cents })],
          NOW,
        ),
      ).toHaveLength(0);
    }
    expect(
      cazarDevolucionesSinAbono([sig('a', T0), sig('h', T0, { refundDone: true })], NOW),
    ).toHaveLength(0);
  });

  it('si el anuncio no trae importe legible, cualquier abono hecho del comercio la atiende', () => {
    expect(
      cazarDevolucionesSinAbono(
        [sig('a', T0, { cents: null }), sig('h', T0 + DAY, { refundDone: true, cents: 777 })],
        NOW,
      ),
    ).toHaveLength(0);
  });

  it('un abono de otro importe, de otro comercio, anterior o solo anunciado no la atiende', () => {
    const a = sig('a', T0);
    expect(
      cazarDevolucionesSinAbono([a, sig('h', T0 + DAY, { refundDone: true, cents: 5 })], NOW),
    ).toHaveLength(1);
    expect(
      cazarDevolucionesSinAbono(
        [a, sig('h', T0 + DAY, { refundDone: true, merchant: 'otra.com' })],
        NOW,
      ),
    ).toHaveLength(1);
    expect(
      cazarDevolucionesSinAbono([a, sig('h', T0 - 1, { refundDone: true })], NOW),
    ).toHaveLength(1);
    expect(cazarDevolucionesSinAbono([a, sig('h', T0 + DAY)], NOW)).toHaveLength(1);
  });

  it('un recordatorio del mismo anuncio (mismo comercio e importe, a menos de 30 días) no abre otro caso', () => {
    const r = cazarDevolucionesSinAbono([sig('a', T0), sig('b', T0 + 10 * DAY)], NOW + 20 * DAY);
    expect(r.map((x) => x.anuncio.msgId)).toEqual(['a']);
  });

  it('con 30 días o más entre dos anuncios iguales son dos casos; con otro importe u otro comercio también', () => {
    expect(
      cazarDevolucionesSinAbono([sig('a', T0), sig('b', T0 + 30 * DAY)], NOW + 40 * DAY).map(
        (x) => x.anuncio.msgId,
      ),
    ).toEqual(['a', 'b']);
    expect(
      cazarDevolucionesSinAbono([sig('a', T0), sig('b', T0 + DAY, { cents: 999 })], NOW),
    ).toHaveLength(2);
    expect(
      cazarDevolucionesSinAbono([sig('a', T0), sig('b', T0 + DAY, { merchant: 'otra.com' })], NOW),
    ).toHaveLength(2);
  });

  it('no mira cargos ni bajas, y los abonos hechos no son anuncios', () => {
    for (const kind of ['charge', 'cancellation', 'renewal_notice', 'trial_end'] as const) {
      expect(cazarDevolucionesSinAbono([sig('x', T0, { kind })], NOW)).toHaveLength(0);
    }
    expect(cazarDevolucionesSinAbono([sig('h', T0, { refundDone: true })], NOW)).toHaveLength(0);
  });

  it('un anuncio sin importe no atiende a otro anuncio', () => {
    const r = cazarDevolucionesSinAbono([sig('a', T0), sig('b', T0 + DAY, { cents: null })], NOW);
    expect(r.map((c) => c.anuncio.msgId)).toEqual(['a', 'b']);
  });

  it('dos anuncios con la misma fecha exacta no se anulan entre sí', () => {
    const r = cazarDevolucionesSinAbono([sig('a', T0), sig('b', T0)], NOW);
    expect(r).toHaveLength(2);
  });

  it('sin saber si es anuncio o abono (refundDone ausente) no hay caso ni atiende', () => {
    const { refundDone: _x, ...desconocida } = sig('u', T0);
    expect(cazarDevolucionesSinAbono([desconocida], NOW)).toHaveLength(0);
    expect(cazarDevolucionesSinAbono([sig('a', T0), desconocida], NOW)).toHaveLength(1);
  });

  it('sale en orden de fecha aunque lleguen desordenadas', () => {
    const r = cazarDevolucionesSinAbono(
      [sig('b', T0 + DAY, { merchant: 'b.com' }), sig('a', T0, { merchant: 'a.com' })],
      NOW,
    );
    expect(r.map((x) => x.anuncio.msgId)).toEqual(['a', 'b']);
  });
});

describe('redactarReclamacionDevolucion', () => {
  const caso = cazarDevolucionesSinAbono([sig('a', T0, { merchant: 'tienda.com' })], NOW)[0];
  if (!caso) throw new Error('sin caso');
  it('texto completo: borrador, sin destinatario, fecha del anuncio e importe', () => {
    expect(redactarReclamacionDevolucion(caso)).toBe(
      [
        '✉️ BORRADOR (no enviado) · reclamación a tienda.com',
        'Destinatario: sin elegir. Hay que indicar la dirección de soporte del comercio; no la adivino.',
        '',
        'Asunto: Devolución de 20,00 € pendiente de abono',
        '',
        'Hola:',
        'El 10/06/2026 me escribisteis sobre una devolución de 20,00 € y, pasados más de 30 días, no veo el abono.',
        'Os pido que me confirmen el estado y, si está aprobada, me la abonen por el mismo medio de pago.',
        'Gracias.',
        '',
        'Inferido del correo, no de mi banco. No se envía nada sin que Nico apruebe el texto exacto y el destinatario.',
      ].join('\n'),
    );
  });
  it('sin importe legible no inventa uno', () => {
    const t = redactarReclamacionDevolucion({ ...caso, cents: null });
    expect(t).toContain('Asunto: Devolución pendiente de abono');
    expect(t).toContain('sobre una devolución y,');
    expect(t).not.toMatch(/\d,\d\d €/);
  });
  it('sin direcciones ni enlaces y con el remitente limpio', () => {
    const t = redactarReclamacionDevolucion({ ...caso, merchant: 'evil.com/<b>x</b> [y]' });
    expect(t).toContain('evil.com');
    expect(t).not.toMatch(/[<>[\]@]|https?:|www\./);
  });
});
