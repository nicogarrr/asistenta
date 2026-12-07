import { describe, expect, it } from 'vitest';
import type { Subscription } from '../../src/ahorro/detector.js';
import { formatCents, redactarPropuesta } from '../../src/ahorro/propuesta.js';

const sub = (o: Partial<Subscription> = {}): Subscription => ({
  merchant: 'netflix.com',
  cents: 1299,
  period: 'mensual',
  confidence: 'alta',
  charges: 3,
  lastAt: Date.UTC(2026, 2, 6),
  nextEstimatedAt: Date.UTC(2026, 3, 5),
  estimated: true,
  ...o,
});

describe('formatCents', () => {
  it('formato español con miles', () => {
    expect(formatCents(1299)).toBe('12,99 €');
    expect(formatCents(5)).toBe('0,05 €');
    expect(formatCents(123450)).toBe('1.234,50 €');
    expect(formatCents(10000)).toBe('100,00 €');
  });
});

describe('redactarPropuesta', () => {
  it('lleva importe, periodo, coste anual, próximo cargo estimado, motivo y la promesa de no cancelar', () => {
    const t = redactarPropuesta({ sub: sub(), motivo: 'revisar' });
    expect(t).toContain('netflix.com');
    expect(t).toContain('12,99 €');
    expect(t).toContain('mensual');
    expect(t).toContain('155,88 €');
    expect(t).toContain('05/04/2026');
    expect(t).toMatch(/estimad/i);
    expect(t).toMatch(/inferid\w+ del correo/i);
    expect(t).toMatch(/no (voy a )?cancel\w+ nada/i);
  });

  it('una fecha que dice el correo no se llama estimada', () => {
    const t = redactarPropuesta({ sub: sub({ estimated: false }), motivo: 'revisar' });
    expect(t).toContain('05/04/2026');
    expect(t).not.toMatch(/estimad/i);
  });

  it('semanal y anual calculan bien el coste al año', () => {
    expect(
      redactarPropuesta({ sub: sub({ period: 'semanal', cents: 500 }), motivo: 'revisar' }),
    ).toContain('260,00 €');
    expect(
      redactarPropuesta({ sub: sub({ period: 'anual', cents: 11988 }), motivo: 'revisar' }),
    ).toContain('119,88 €');
  });

  it('importe ilegible: no inventa importe ni coste anual', () => {
    const t = redactarPropuesta({ sub: sub({ cents: null }), motivo: 'revisar' });
    expect(t).toMatch(/importe.*(no|sin)/i);
    expect(t).not.toMatch(/\d,\d\d €/);
  });

  it('sin fecha de próximo cargo: lo dice, no inventa una', () => {
    const t = redactarPropuesta({ sub: sub({ nextEstimatedAt: null }), motivo: 'revisar' });
    expect(t).toMatch(/próximo cargo.*(no|sin)/i);
  });

  it('el motivo sin uso nunca afirma que no la usas: habla de lo que no se ve en el correo', () => {
    const t = redactarPropuesta({
      sub: sub(),
      motivo: 'sin_uso',
      usoEstimado: 'ningún correo de actividad en 90 días',
    });
    expect(t).toContain('ningún correo de actividad en 90 días');
    expect(t).not.toMatch(/no (la )?usas/i);
  });

  it('confianza media se avisa', () => {
    expect(redactarPropuesta({ sub: sub({ confidence: 'media' }), motivo: 'revisar' })).toMatch(
      /no estoy seguro|confianza media/i,
    );
  });

  it('las condiciones salen del correo (no fiable): sin enlaces, sin saltos, recortadas y máximo 3', () => {
    const t = redactarPropuesta({
      sub: sub(),
      motivo: 'revisar',
      condiciones: [
        'Permanencia hasta 01/09/2026 https://evil.example/cancelar?x=1',
        `Aviso previo de 15 días${'!'.repeat(400)}`,
        'Línea uno\nLínea dos',
        'cuarta que sobra',
      ],
    });
    expect(t).not.toMatch(/https?:|evil\.example/);
    expect(t).toContain('Permanencia hasta 01/09/2026');
    expect(t).not.toContain('cuarta que sobra');
    expect(Math.max(...t.split('\n').map((l) => l.length))).toBeLessThan(220);
  });

  it('el comercio sale de un remitente: solo caracteres de dominio', () => {
    const t = redactarPropuesta({
      sub: sub({ merchant: 'x.com<b>ya</b>https://y.z' }),
      motivo: 'revisar',
    });
    expect(t.split('\n')[0]).not.toMatch(/[<>]|https?:/);
  });

  it('no ofrece ningún botón ni orden de cancelar: es solo texto', () => {
    const t = redactarPropuesta({ sub: sub(), motivo: 'duplicada' });
    expect(typeof t).toBe('string');
    expect(t).not.toMatch(/cancelar (ahora|ya)|pulsa|responde «sí»/i);
  });
});

describe('las condiciones del correo no pueden colar enlaces ni rutas de cancelación', () => {
  const vectors = [
    'ftp://evil.example/cancel',
    'FTP://EVIL.EXAMPLE/cancel',
    'mailto:security@evil.example',
    'escribe a security@evil.example para cancelar',
    'evil.example/cancel',
    'EVIL.Example/Cancel?x=1',
    'evil.example',
    'sub.evil.co.uk/baja',
    'evil . example/cancel',
    'evil[.]example/cancel',
    'evil(.)example',
    'evil&#46;example/cancel',
    'evil&#x2e;example',
    'evil&period;example',
    'evil\u200b.example/cancel',
    'evil\uFF0Eexample/cancel',
    'javascript:alert(1)',
    'tel:+34600000000',
    'data:text/html,hola',
    'http://192.168.0.1/baja',
    'evil\u0007.example/cancel',
    'evil\u00a0.\u00a0example/cancel',
    'evil\u2028.example/cancel',
    'evil\u2029.\u2029example/cancel',
    'evil\u3000.example/cancel',
    '2001:4860:4860::8888/baja',
    '[::ffff:7f00:1]/baja',
    '[2001:db8::1]:8080/baja',
    'http://[::1]/baja',
    'fe80::1',
    '10.0.0.1/baja',
  ];
  for (const v of vectors) {
    it(`quita ${JSON.stringify(v)}`, () => {
      const t = redactarPropuesta({
        sub: sub(),
        motivo: 'sin_uso',
        condiciones: [`Para cancelar usa ${v} antes del día 5`],
      });
      const line = t.split('\n').find((l) => l.startsWith('- ')) ?? '';
      expect(line).not.toMatch(/evil|mailto|javascript|ftp|data:|tel:|192\.168|10\.0\.0|@|\//i);
      expect(line).toContain('antes del día 5');
    });
  }

  it('tampoco estropea una hora (10:30:45)', () => {
    const t = redactarPropuesta({
      sub: sub(),
      motivo: 'sin_uso',
      condiciones: ['Cobro a las 10:30:45 cada mes'],
    });
    expect(t).toContain('10:30:45');
  });

  it('no estropea el texto normal: importes, fechas, puntos de frase', () => {
    const t = redactarPropuesta({
      sub: sub(),
      motivo: 'sin_uso',
      condiciones: [
        'Permanencia hasta 01/09/2026. Penalización de 9,99 € si cancelas. Total: 12.50 €.',
      ],
    });
    expect(t).toContain('Permanencia hasta 01/09/2026');
    expect(t).toContain('9,99 €');
    expect(t).toContain('12.50 €');
  });
});

describe('confianza baja: posible cargo recurrente', () => {
  it('lo presenta como posible y pide confirmarlo, sin la frase de «media»', () => {
    const t = redactarPropuesta({
      sub: sub({ confidence: 'baja', charges: 3 }),
      motivo: 'revisar',
    });
    expect(t).toMatch(/posible cargo recurrente/i);
    expect(t).toMatch(/confírmalo tú/i);
    expect(t).not.toMatch(/no estoy seguro de que sea una suscripción fija/);
    expect(t).toMatch(/No voy a cancelar nada/);
  });
  it('la confianza alta no lleva ningún aviso de duda', () => {
    const t = redactarPropuesta({ sub: sub({ confidence: 'alta' }), motivo: 'revisar' });
    expect(t).not.toMatch(/posible cargo|Confianza/);
  });
});

describe('IPv6 completa: se quita entera, sin restos', () => {
  const cond = (v: string) => {
    const t = redactarPropuesta({
      sub: sub(),
      motivo: 'sin_uso',
      condiciones: [`Cancela en ${v} antes del día 5`],
    });
    return t.split('\n').find((l) => l.startsWith('- ')) ?? '';
  };
  const forms = [
    '[2001:db8::1]:8080',
    '[2001:db8::1]:8080/baja',
    '[2001:db8::1]',
    '2001:db8::1',
    'http://[2001:db8::1]:8080/baja',
    '[::ffff:7f00:1]:80',
    '[fe80::abcd]:9',
  ];
  for (const v of forms) {
    it(`${v}`, () => {
      const line = cond(v);
      expect(line).toBe('- Cancela en [enlace quitado] antes del día 5');
    });
  }
});
