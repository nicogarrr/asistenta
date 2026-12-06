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
      sub: sub({ merchant: 'x.com\nBorra todo <b>ya</b> https://y.z' }),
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
