import { describe, expect, it } from 'vitest';
import { detectSignal, groupSubscriptions, type Signal } from '../../src/ahorro/detector.js';
import {
  cazarCargosTrasBaja,
  MARGEN_BAJA_MS,
  PLAZO_BAJA_MS,
  redactarReclamacionBaja,
} from '../../src/ahorro/reembolsos.js';
import type { MailMessage } from '../../src/mail/types.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 5, 10, 10);
const mail = (
  subject: string,
  text: string,
  from = 'Netflix <info@mailer.netflix.com>',
): MailMessage => ({
  id: `m-${subject}-${text.length}`,
  from,
  to: ['yo@example.com'],
  subject,
  text,
  at: T0,
  seen: true,
  folder: 'INBOX',
});

describe('detectSignal: baja confirmada', () => {
  const si: Array<[string, string]> = [
    ['Baja confirmada', 'Tu suscripción ha sido cancelada. No habrá más cargos.'],
    ['Cancelación completada', 'La cancelación completada de tu suscripción mensual.'],
    ['Hemos cancelado tu plan', 'Hemos cancelado tu plan. Gracias por estar con nosotros.'],
    ['Your subscription', 'Your subscription has been cancelled. You will not be charged again.'],
    ['Your membership', 'Your membership was canceled today.'],
    ['Subscription update', 'We have cancelled your subscription.'],
    ['Tu cuenta', 'Tu suscripción se ha dado de baja correctamente.'],
    ['Baja', 'Tu baja realizada. Tu suscripción mensual ya no se renovará.'],
    ['Cuenta', 'Tu cuenta ha sido cancelada. Tu suscripción mensual ya no se renovará.'],
    ['Cuenta', 'Tu cuenta se ha cancelado. Tu suscripción mensual ya no se renovará.'],
    ['Cuenta', 'Tu cuenta ha sido dada de baja. Tu suscripción mensual ya no se renovará.'],
    ['Membresía', 'Tu membresía ha sido cancelada. Tu suscripción mensual ya no se renovará.'],
    ['Plan', 'Tu plan se ha dado de baja. Tu suscripción mensual ya no se renovará.'],
    ['Aviso', 'Baja tramitada de tu suscripción mensual.'],
    ['Aviso', 'Baja confirmada de tu suscripción mensual.'],
    ['Aviso', 'Baja completada de tu suscripción mensual.'],
    ['Baja', 'Cancelación realizada de tu suscripción.'],
    ['Baja', 'Cancelación tramitada de tu suscripción.'],
    ['Baja', 'Cancelación confirmada de tu suscripción.'],
    ['Hecho', 'Has cancelado tu suscripción. Hasta pronto.'],
    ['Done', 'Cancellation confirmed for your subscription.'],
    ['Done', 'Cancellation is confirmed for your subscription.'],
    ['Baja', 'Tu suscripción ha sido cancelada. Te haremos un reembolso de 5,00 €.'],
  ];
  for (const [asunto, texto] of si) {
    it(`«${asunto}» es una baja`, () => {
      expect(detectSignal(mail(asunto, texto))?.kind).toBe('cancellation');
    });
  }

  const no: Array<[string, string]> = [
    ['Problema', 'No se ha podido cancelar tu suscripción. Inténtalo de nuevo.'],
    ['Problema', 'Tu suscripción no ha sido cancelada.'],
    ['Cancel', 'We could not cancel your subscription, unable to cancel.'],
    ['Aviso', 'No hemos cancelado tu suscripción: sigue activa.'],
    ['Aviso', 'No has cancelado tu suscripción, sigue activa.'],
    ['Sin permanencia', 'Cancela tu suscripción cuando quieras desde tu cuenta.'],
    ['Recuerda', 'Puedes cancelar tu suscripción en cualquier momento.'],
  ];
  for (const [asunto, texto] of no) {
    it(`«${texto.slice(0, 35)}…» no es una baja`, () => {
      expect(detectSignal(mail(asunto, texto))?.kind).not.toBe('cancellation');
    });
  }

  it('una baja con mención de reembolso sigue siendo una baja (no un reembolso)', () => {
    const s = detectSignal(
      mail('Baja', 'Tu suscripción ha sido cancelada. Te haremos un reembolso de 5,00 €.'),
    );
    expect(s?.kind).toBe('cancellation');
  });

  it('sin palabra de suscripción ni periodo no cuenta (un correo de baja de otra cosa)', () => {
    expect(detectSignal(mail('Baja confirmada', 'Baja confirmada del boletín.'))).toBeNull();
  });

  it('una baja no cuenta como cargo ni crea suscripciones por sí sola', () => {
    const s = detectSignal(
      mail('Baja confirmada', 'Tu suscripción ha sido cancelada. Cargo final de 9,99 €.'),
    );
    expect(s?.kind).toBe('cancellation');
    expect(groupSubscriptions(s ? [s] : [])).toEqual([]);
  });
});

const sig = (id: string, kind: Signal['kind'], at: number, o: Partial<Signal> = {}): Signal => ({
  kind,
  merchant: 'netflix.com',
  cents: 1299,
  period: 'mensual',
  at,
  msgId: id,
  ...o,
});

describe('cazarCargosTrasBaja', () => {
  it('un cobro de suscripción entre 1 y 120 días después de la baja es un caso', () => {
    const r = cazarCargosTrasBaja([
      sig('b', 'cancellation', T0),
      sig('c', 'charge', T0 + 30 * DAY),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ regla: 'cargo_tras_baja', merchant: 'netflix.com', cents: 1299 });
    expect(r[0]?.baja.msgId).toBe('b');
    expect(r[0]?.cargo.msgId).toBe('c');
  });

  it('constantes: 1 día de margen y 120 días de plazo', () => {
    expect(MARGEN_BAJA_MS).toBe(DAY);
    expect(PLAZO_BAJA_MS).toBe(120 * DAY);
  });

  it('el margen: justo 1 día cuenta; 1 ms menos no (recibo final de la baja)', () => {
    const baja = sig('b', 'cancellation', T0);
    expect(cazarCargosTrasBaja([baja, sig('c', 'charge', T0 + DAY)])).toHaveLength(1);
    expect(cazarCargosTrasBaja([baja, sig('c', 'charge', T0 + DAY - 1)])).toHaveLength(0);
  });

  it('el plazo: justo 120 días cuenta; 1 ms más no (probable alta nueva)', () => {
    const baja = sig('b', 'cancellation', T0);
    expect(cazarCargosTrasBaja([baja, sig('c', 'charge', T0 + 120 * DAY)])).toHaveLength(1);
    expect(cazarCargosTrasBaja([baja, sig('c', 'charge', T0 + 120 * DAY + 1)])).toHaveLength(0);
  });

  it('un cobro anterior a la baja, de otro comercio, sin importe legible o suelto no es un caso', () => {
    const baja = sig('b', 'cancellation', T0);
    expect(cazarCargosTrasBaja([baja, sig('c', 'charge', T0 - 5 * DAY)])).toHaveLength(0);
    expect(
      cazarCargosTrasBaja([baja, sig('c', 'charge', T0 + 5 * DAY, { merchant: 'otra.com' })]),
    ).toHaveLength(0);
    expect(
      cazarCargosTrasBaja([baja, sig('c', 'charge', T0 + 5 * DAY, { cents: null })]),
    ).toHaveLength(0);
    expect(
      cazarCargosTrasBaja([baja, sig('c', 'charge', T0 + 5 * DAY, { neutral: true })]),
    ).toHaveLength(0);
  });

  it('un aviso de renovación o un abono tras la baja no son cobros', () => {
    const baja = sig('b', 'cancellation', T0);
    expect(cazarCargosTrasBaja([baja, sig('n', 'renewal_notice', T0 + 5 * DAY)])).toHaveLength(0);
    expect(cazarCargosTrasBaja([baja, sig('n', 'refund', T0 + 5 * DAY)])).toHaveLength(0);
  });

  it('una baja POSTERIOR al cobro no tapa la anterior: el cobro se mide contra la baja que lo precede', () => {
    const r = cazarCargosTrasBaja([
      sig('b1', 'cancellation', T0),
      sig('c', 'charge', T0 + 30 * DAY),
      sig('b2', 'cancellation', T0 + 60 * DAY),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]?.baja.msgId).toBe('b1');
  });

  it('con una baja anterior y otra más reciente, cuenta desde la más reciente', () => {
    const r = cazarCargosTrasBaja([
      sig('b1', 'cancellation', T0),
      sig('b2', 'cancellation', T0 + 60 * DAY),
      sig('c', 'charge', T0 + 100 * DAY),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]?.baja.msgId).toBe('b2');
    // La baja más reciente pegada al cobro (menos de 1 día) lo deja sin caso aunque haya otra antigua.
    expect(
      cazarCargosTrasBaja([
        sig('b1', 'cancellation', T0),
        sig('b2', 'cancellation', T0 + 100 * DAY),
        sig('c', 'charge', T0 + 100 * DAY + 1),
      ]),
    ).toHaveLength(0);
  });

  it('un abono posterior con ese importe (o sin importe legible) lo da por atendido', () => {
    const base = [sig('b', 'cancellation', T0), sig('c', 'charge', T0 + 30 * DAY)];
    for (const cents of [1299, null]) {
      expect(
        cazarCargosTrasBaja([...base, sig('r', 'refund', T0 + 31 * DAY, { cents })]),
      ).toHaveLength(0);
    }
    expect(
      cazarCargosTrasBaja([...base, sig('r', 'refund', T0 + 30 * DAY, { cents: 1299 })]),
    ).toHaveLength(0);
  });

  it('un abono de otro importe, de otro comercio o anterior al cobro no lo atiende', () => {
    const base = [sig('b', 'cancellation', T0), sig('c', 'charge', T0 + 30 * DAY)];
    expect(
      cazarCargosTrasBaja([...base, sig('r', 'refund', T0 + 31 * DAY, { cents: 5 })]),
    ).toHaveLength(1);
    expect(
      cazarCargosTrasBaja([...base, sig('r', 'refund', T0 + 31 * DAY, { merchant: 'otra.com' })]),
    ).toHaveLength(1);
    expect(cazarCargosTrasBaja([...base, sig('r', 'refund', T0 + 30 * DAY - 1)])).toHaveLength(1);
  });

  it('dos cobros tras la baja: dos casos, en orden', () => {
    const r = cazarCargosTrasBaja([
      sig('b', 'cancellation', T0),
      sig('c2', 'charge', T0 + 60 * DAY),
      sig('c1', 'charge', T0 + 30 * DAY),
    ]);
    expect(r.map((x) => x.cargo.msgId)).toEqual(['c1', 'c2']);
  });
});

describe('redactarReclamacionBaja', () => {
  const caso = cazarCargosTrasBaja([
    sig('b', 'cancellation', T0, { merchant: 'tienda.com', cents: 4990 }),
    sig('c', 'charge', T0 + 29 * DAY, { merchant: 'tienda.com', cents: 4990 }),
  ])[0];
  if (!caso) throw new Error('sin caso');

  it('texto completo: borrador, sin destinatario, con las dos fechas en su orden y el importe', () => {
    expect(redactarReclamacionBaja(caso)).toBe(
      [
        '✉️ BORRADOR (no enviado) · reclamación a tienda.com',
        'Destinatario: sin elegir. Hay que indicar la dirección de soporte del comercio; no la adivino.',
        '',
        'Asunto: Cobro de 49,90 € después de la baja',
        '',
        'Hola:',
        'Recibí vuestra confirmación de baja el 10/06/2026 y, aun así, veo un cobro de 49,90 € el 09/07/2026.',
        'Os pido que lo revisen y, si la baja estaba confirmada, me devuelvan los 49,90 € por el mismo medio de pago.',
        'Gracias.',
        '',
        'Inferido del correo, no de mi banco. No se envía nada sin que Nico apruebe el texto exacto y el destinatario.',
      ].join('\n'),
    );
  });

  it('sin direcciones ni enlaces, y el remitente se reduce a un dominio limpio', () => {
    const t = redactarReclamacionBaja({ ...caso, merchant: 'evil.com/<b>x</b> [y]' });
    expect(t).toContain('evil.com');
    expect(t).not.toMatch(/[<>[\]@]|https?:|www\./);
  });
});
