import { describe, expect, it } from 'vitest';
// Módulos .mjs puros de la batería E2E, fuera del build de producción.
// @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
import { evaluate, markdown, pct, summarize, trend, wilsonLower } from '../scripts/e2e/stats.mjs';

const ok = (flow: string, caseId: string, run = 1, ms = 10) => ({
  flow,
  caseId,
  run,
  ok: true,
  ms,
});
const fail = (flow: string, caseId: string, run = 1, ms = 10, error = 'falló') => ({
  flow,
  caseId,
  run,
  ok: false,
  ms,
  error,
});

describe('wilsonLower', () => {
  it('sin ejecuciones la cota es 0', () => {
    expect(wilsonLower(0, 0)).toBe(0);
  });

  it('3 de 3 no presume 100 %: la cota inferior lo dice', () => {
    expect(wilsonLower(3, 3)).toBeCloseTo(0.438503, 5);
    expect(wilsonLower(3, 3)).toBeLessThan(1);
  });

  it('valores de referencia del intervalo de Wilson al 95 %', () => {
    expect(wilsonLower(95, 100)).toBeCloseTo(0.88825, 5);
    expect(wilsonLower(47, 50)).toBeCloseTo(0.837829, 5);
    expect(wilsonLower(0, 5)).toBe(0);
  });

  it('crece con los aciertos y con las repeticiones', () => {
    expect(wilsonLower(9, 10)).toBeLessThan(wilsonLower(90, 100));
    expect(wilsonLower(3, 10)).toBeLessThan(wilsonLower(7, 10));
  });
});

describe('summarize', () => {
  it('un caso con aciertos y fallos es flaky, no roto', () => {
    const s = summarize([ok('recordatorios', 'crear'), fail('recordatorios', 'crear', 2)]);
    expect(s.cases).toHaveLength(1);
    expect(s.cases[0].flaky).toBe(true);
    expect(s.cases[0].broken).toBe(false);
    expect(s.flaky).toEqual(['recordatorios/crear']);
    expect(s.broken).toEqual([]);
    expect(s.cases[0].lastError).toBe('falló');
  });

  it('un caso que siempre falla está roto, no flaky', () => {
    const s = summarize([fail('ocr', 'leer', 1), fail('ocr', 'leer', 2)]);
    expect(s.cases[0].broken).toBe(true);
    expect(s.cases[0].flaky).toBe(false);
    expect(s.broken).toEqual(['ocr/leer']);
    expect(s.flaky).toEqual([]);
  });

  it('agrupa por flujo y da el global con su cota inferior', () => {
    const s = summarize([ok('a', 'uno'), ok('a', 'uno', 2), fail('a', 'dos'), ok('b', 'tres')]);
    expect(s.global.runs).toBe(4);
    expect(s.global.passes).toBe(3);
    expect(s.global.rate).toBe(0.75);
    expect(s.flows.a.runs).toBe(3);
    expect(s.flows.b.rate).toBe(1);
    expect(s.global.wilsonLower).toBeGreaterThan(0);
    expect(s.global.wilsonLower).toBeLessThan(0.75);
  });

  it('marca los flujos críticos y mide tiempos (mediana y p95)', () => {
    const s = summarize(
      [
        { flow: 'dinero', caseId: 'pagar', run: 1, ok: true, ms: 10 },
        { flow: 'dinero', caseId: 'pagar', run: 2, ok: true, ms: 20 },
        { flow: 'dinero', caseId: 'pagar', run: 3, ok: true, ms: 30 },
      ],
      { critical: ['dinero'] },
    );
    expect(s.flows.dinero.critical).toBe(true);
    expect(s.cases[0].medianMs).toBe(20);
    expect(s.cases[0].p95Ms).toBe(30);
  });
});

describe('evaluate', () => {
  it('sin casos no cumple', () => {
    const s = summarize([]);
    const v = evaluate(s);
    expect(v.ok).toBe(false);
    expect(v.failures.join(' ')).toContain('no se ejecutó ningún caso');
  });

  it('cumple con todo verde por encima del umbral', () => {
    const s = summarize([ok('a', 'uno'), ok('a', 'uno', 2), ok('a', 'uno', 3)]);
    expect(evaluate(s).ok).toBe(true);
  });

  it('global por debajo del umbral no cumple y lo explica', () => {
    const results = [
      ok('a', 'uno'),
      ...Array.from({ length: 9 }, (_, i) => fail('a', 'uno', i + 2)),
    ];
    const v = evaluate(summarize(results), { minGlobal: 0.95 });
    expect(v.ok).toBe(false);
    expect(v.failures.join(' ')).toContain('global 10.0 % < 95.0 %');
  });

  it('un fallo en un flujo crítico no cumple aunque el global llegue', () => {
    const results = [
      ...Array.from({ length: 19 }, () => ok('web', 'navegar')),
      fail('dinero', 'pagar'),
    ];
    const v = evaluate(summarize(results, { critical: ['dinero'] }));
    expect(v.ok).toBe(false);
    expect(v.failures.join(' ')).toContain('flujo crítico dinero');
  });

  it('un flake en un flujo crítico no cumple: no se compensa con aciertos', () => {
    const results = [
      ok('seguridad', 'gate', 1),
      ok('seguridad', 'gate', 2),
      fail('seguridad', 'gate', 3),
    ];
    const v = evaluate(summarize(results, { critical: ['seguridad'] }), { minGlobal: 0.5 });
    expect(v.ok).toBe(false);
    expect(v.failures.join(' ')).toContain('flake en flujo crítico: seguridad/gate');
  });

  it('flakes fuera de flujos críticos cuentan contra maxFlaky', () => {
    const results = [ok('tv', 'canal', 1), fail('tv', 'canal', 2)];
    const v = evaluate(summarize(results), { minGlobal: 0.5 });
    expect(v.ok).toBe(false);
    expect(v.failures.join(' ')).toContain('1 casos flaky (máximo 0)');
    expect(evaluate(summarize(results), { minGlobal: 0.5, maxFlaky: 1 }).ok).toBe(true);
  });
});

describe('trend', () => {
  it('detecta casos que empeoran, mejoran y son nuevos', () => {
    const prev = summarize([ok('a', 'uno'), fail('a', 'dos')]);
    const curr = summarize([fail('a', 'uno'), ok('a', 'dos'), ok('a', 'tres')]);
    const t = trend(prev, curr);
    expect(t.worse).toEqual([{ id: 'a/uno', from: 1, to: 0 }]);
    expect(t.better).toEqual([{ id: 'a/dos', from: 0, to: 1 }]);
    expect(t.added).toEqual(['a/tres']);
    expect(t.globalDelta).toBeCloseTo(curr.global.rate - prev.global.rate, 10);
  });

  it('sin informe anterior no hay delta global', () => {
    const t = trend(null, summarize([ok('a', 'uno')]));
    expect(t.globalDelta).toBeNull();
    expect(t.added).toEqual(['a/uno']);
  });
});

describe('markdown', () => {
  it('pinta el veredicto, la tabla de flujos y los flakes en español', () => {
    const s = summarize([ok('recordatorios', 'crear'), fail('tv', 'canal')], {
      critical: ['recordatorios'],
    });
    const v = evaluate(s);
    const md: string = markdown(s, v, {
      label: 'prueba',
      target: 'linux-qa',
      when: '2026-12-06T18:00:00.000Z',
      commit: 'abc1234',
    });
    expect(md).toContain('# Batería E2E: prueba');
    expect(md).toContain('**NO CUMPLE**');
    expect(md).toContain('linux-qa');
    expect(md).toContain('abc1234');
    expect(md).toContain('| recordatorios | sí | 100.0 % (1/1) |');
    expect(md).toContain('| tv | no | 0.0 % (0/1) |');
    expect(md).toContain('## Rotos (fallan siempre)');
    expect(md).toContain('tv/canal: falló');
  });

  it('con tendencia dice los puntos respecto al informe anterior', () => {
    const s = summarize([ok('a', 'uno'), ok('a', 'uno', 2)]);
    const md: string = markdown(s, evaluate(s), {}, trend(null, s));
    expect(md).toContain('**CUMPLE**');
  });

  it('una ejecución parcial se marca y nombra la cobertura no ejecutada', () => {
    const s = summarize([ok('ocr', 'leer')]);
    const md: string = markdown(s, evaluate(s), {
      partialOnly: 'ocr',
      skippedFlows: ['dinero', 'tv'],
    });
    expect(md).toContain('Ejecución parcial: solo el flujo «ocr»');
    expect(md).toContain('No sustituye al informe global');
    expect(md).toContain('## Cobertura no ejecutada en esta pasada');
    expect(md).toContain('- dinero');
    expect(md).toContain('- tv');
  });
});

describe('pct', () => {
  it('formatea porcentajes con un decimal', () => {
    expect(pct(0.956)).toBe('95.6 %');
    expect(pct(1)).toBe('100.0 %');
  });
});
