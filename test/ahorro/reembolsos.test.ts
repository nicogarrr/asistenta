import { describe, expect, it } from 'vitest';
import type { Signal } from '../../src/ahorro/detector.js';
import { cazarCargosDuplicados, redactarReclamacion } from '../../src/ahorro/reembolsos.js';

const H = 3_600_000;
const T0 = Date.UTC(2026, 5, 10, 10);
const cargo = (id: string, at: number, o: Partial<Signal> = {}): Signal => ({
  kind: 'charge',
  merchant: 'tienda.com',
  cents: 4990,
  period: null,
  at,
  msgId: id,
  descriptor: 'pedido confirmado',
  ...o,
});

describe('cazarCargosDuplicados', () => {
  it('mismo comercio, importe y asunto en menos de 48 h: un caso con el original y el repetido', () => {
    const r = cazarCargosDuplicados([cargo('b', T0 + 5 * H), cargo('a', T0)]);
    expect(r).toHaveLength(1);
    expect(r[0]?.original.msgId).toBe('a');
    expect(r[0]?.repetido.msgId).toBe('b');
    expect(r[0]?.cents).toBe(4990);
    expect(r[0]?.regla).toBe('cargo_duplicado');
  });

  it('48 h exactas cuentan; 48 h y un milisegundo no', () => {
    expect(cazarCargosDuplicados([cargo('a', T0), cargo('b', T0 + 48 * H)])).toHaveLength(1);
    expect(cazarCargosDuplicados([cargo('a', T0), cargo('b', T0 + 48 * H + 1)])).toHaveLength(0);
  });

  it('un cargo suelto, otro comercio, otro importe u otro asunto no son duplicado', () => {
    expect(cazarCargosDuplicados([cargo('a', T0)])).toHaveLength(0);
    expect(
      cazarCargosDuplicados([cargo('a', T0), cargo('b', T0 + H, { merchant: 'otra.com' })]),
    ).toHaveLength(0);
    expect(
      cazarCargosDuplicados([cargo('a', T0), cargo('b', T0 + H, { cents: 4991 })]),
    ).toHaveLength(0);
    expect(
      cazarCargosDuplicados([cargo('a', T0), cargo('b', T0 + H, { descriptor: 'otro' })]),
    ).toHaveLength(0);
  });

  it('importe ilegible o sin descriptor: sin prueba positiva, no hay caso', () => {
    expect(
      cazarCargosDuplicados([cargo('a', T0, { cents: null }), cargo('b', T0 + H, { cents: null })]),
    ).toHaveLength(0);
    expect(
      cazarCargosDuplicados([
        cargo('a', T0, { descriptor: undefined }),
        cargo('b', T0 + H, { descriptor: undefined }),
      ]),
    ).toHaveLength(0);
  });

  it('el mismo correo dos veces (mismo msgId) no es un duplicado', () => {
    expect(cazarCargosDuplicados([cargo('a', T0), cargo('a', T0 + H)])).toHaveLength(0);
  });

  it('solo cuentan los cargos: un aviso de renovación o un abono con el mismo importe no', () => {
    expect(
      cazarCargosDuplicados([cargo('a', T0), cargo('b', T0 + H, { kind: 'renewal_notice' })]),
    ).toHaveLength(0);
    expect(
      cazarCargosDuplicados([cargo('a', T0), cargo('b', T0 + H, { kind: 'refund' })]),
    ).toHaveLength(0);
  });

  it('tres cobros seguidos: dos casos, cada uno contra el anterior', () => {
    const r = cazarCargosDuplicados([cargo('a', T0), cargo('b', T0 + H), cargo('c', T0 + 2 * H)]);
    expect(r.map((x) => [x.original.msgId, x.repetido.msgId])).toEqual([
      ['a', 'b'],
      ['b', 'c'],
    ]);
  });

  it('un abono posterior del mismo comercio con ese importe (o sin importe legible) lo da por atendido', () => {
    const base = [cargo('a', T0), cargo('b', T0 + H)];
    for (const cents of [4990, null]) {
      const abono: Signal = { ...cargo('r', T0 + 10 * H), kind: 'refund', cents };
      expect(cazarCargosDuplicados([...base, abono])).toHaveLength(0);
    }
  });

  it('un abono en el mismo instante que el segundo cargo lo atiende (at >= cargo)', () => {
    const base = [cargo('a', T0), cargo('b', T0 + 2 * H)];
    const abono: Signal = { ...cargo('r', T0 + 2 * H), kind: 'refund' };
    expect(cazarCargosDuplicados([...base, abono])).toHaveLength(0);
    expect(cazarCargosDuplicados([...base, { ...abono, at: T0 + 2 * H - 1 }])).toHaveLength(1);
  });

  it('un abono de otro importe, de otro comercio o anterior al segundo cargo no lo atiende', () => {
    const base = [cargo('a', T0), cargo('b', T0 + 2 * H)];
    const abono = (o: Partial<Signal>): Signal => ({
      ...cargo('r', T0 + 10 * H),
      kind: 'refund',
      ...o,
    });
    expect(cazarCargosDuplicados([...base, abono({ cents: 100 })])).toHaveLength(1);
    expect(cazarCargosDuplicados([...base, abono({ merchant: 'otra.com' })])).toHaveLength(1);
    expect(cazarCargosDuplicados([...base, abono({ at: T0 + H })])).toHaveLength(1);
  });
});

describe('redactarReclamacion', () => {
  const caso = cazarCargosDuplicados([cargo('a', T0), cargo('b', T0 + 5 * H)])[0];
  if (!caso) throw new Error('sin caso');
  const t = redactarReclamacion(caso);

  it('lleva comercio, importe y las dos fechas, y dice que es borrador sin enviar y sin destinatario', () => {
    expect(t).toContain('BORRADOR (no enviado)');
    expect(t).toContain('tienda.com');
    expect(t).toContain('49,90 €');
    expect(t).toContain('10/06/2026');
    expect(t).toMatch(/Destinatario: sin elegir/);
    expect(t).toMatch(/no se envía nada sin que Nico apruebe/i);
    expect(t).toMatch(/inferido del correo/i);
  });

  it('fechas en días distintos: «el 10/06/2026 y el 11/06/2026», original primero', () => {
    const c = cazarCargosDuplicados([cargo('a', T0), cargo('b', T0 + 24 * H)])[0];
    if (!c) throw new Error('sin caso');
    const x = redactarReclamacion(c);
    expect(x).toContain('el 10/06/2026 y el 11/06/2026,');
    expect(x).not.toContain('el 11/06/2026 y el 10/06/2026');
  });

  it('el importe aparece en el asunto, en los dos cobros y en la petición de devolución, y solo ese', () => {
    expect(t.split('49,90 €')).toHaveLength(4);
    expect(t).toContain('Asunto: Cargo duplicado de 49,90 €');
    expect(t).toContain('me devuelvan los 49,90 € del segundo cobro');
    expect(t).not.toMatch(/\d+,\d\d €(?<!49,90 €)/);
  });

  it('texto completo del borrador', () => {
    expect(t).toBe(
      [
        '✉️ BORRADOR (no enviado) · reclamación a tienda.com',
        'Destinatario: sin elegir. Hay que indicar la dirección de soporte del comercio; no la adivino.',
        '',
        'Asunto: Cargo duplicado de 49,90 €',
        '',
        'Hola:',
        'Veo en mi correo dos cobros iguales de 49,90 €, el 10/06/2026 y el 10/06/2026, con el mismo concepto. Creo que el segundo es un cargo duplicado.',
        'Os pido que lo revisen y, si es así, me devuelvan los 49,90 € del segundo cobro por el mismo medio de pago.',
        'Gracias.',
        '',
        'Inferido del correo, no de mi banco. No se envía nada sin que Nico apruebe el texto exacto y el destinatario.',
      ].join('\n'),
    );
  });

  it('no inventa datos: sin direcciones, enlaces ni número de pedido', () => {
    expect(t).not.toMatch(/@|https?:|www\./);
    expect(t).not.toMatch(/pedido/i);
  });

  it('el remitente se reduce a un dominio limpio', () => {
    const sucio = { ...caso, merchant: 'evil.com/<b>cancela</b> [x]' };
    const x = redactarReclamacion(sucio);
    expect(x).toContain('evil.com');
    expect(x).not.toMatch(/[<>[\]]/);
  });
});
