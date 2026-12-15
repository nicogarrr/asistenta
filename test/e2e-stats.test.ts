import { describe, expect, it } from 'vitest';
// Módulos .mjs puros de la batería E2E, fuera del build de producción.
import {
  evaluate,
  markdown,
  pct,
  summarize,
  summarizeTiming,
  trend,
  wilsonLower,
  // @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
} from '../scripts/e2e/stats.mjs';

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

// Por defecto la pared es la suma de los cuatro tramos, como la define el reloj;
// un agentMs explícito en `over` la pisa (para construir filas imposibles).
const turno = (over: Record<string, unknown> = {}) => {
  const row: Record<string, unknown> = {
    modelOnlyMs: 40,
    toolOnlyMs: 30,
    overlapMs: 10,
    otherMs: 20,
    modelStreams: 1,
    toolCalls: 1,
    openModelStreams: 0,
    openToolCalls: 0,
    firstAssistantTextMs: 12,
    firstToolStartMs: 30,
    ...over,
  };
  return {
    agentMs:
      (row.modelOnlyMs as number) +
      (row.toolOnlyMs as number) +
      (row.overlapMs as number) +
      (row.otherMs as number),
    ...row,
  };
};
const conTiming = (flow: string, caseId: string, run: number, timing: unknown[]) => ({
  flow,
  caseId,
  run,
  ok: true,
  ms: 10,
  timing,
});

describe('summarizeTiming', () => {
  it('sin filas de timing devuelve null: no hay sección que enseñar', () => {
    expect(summarizeTiming([])).toBeNull();
    expect(summarizeTiming([ok('a', 'uno')])).toBeNull();
    expect(summarizeTiming([conTiming('a', 'uno', 1, [])])).toBeNull();
  });

  it('agrega por caso juntando repeticiones y conserva su orden', () => {
    const t = summarizeTiming([
      conTiming('a', 'uno', 1, [turno({ otherMs: 220 })]),
      conTiming('a', 'uno', 2, [turno(), turno({ otherMs: 120 })]),
      conTiming('b', 'dos', 1, [turno()]),
    ]);
    expect(t.turns).toBe(4);
    expect(t.discarded).toBe(0);
    expect(t.cases.map((c: { caseId: string }) => c.caseId)).toEqual(['uno', 'dos']);
    const uno = t.cases[0];
    expect(uno.turns).toBe(3);
    expect(uno.agentMs).toEqual({ median: 200, p95: 300 });
    expect(uno.modelOnlyMs).toEqual({ median: 40, p95: 40 });
    expect(t.cases[1].turns).toBe(1);
    expect(t.cases[1].agentMs.median).toBe(100);
  });

  it('descarta filas inválidas en vez de tratarlas como cero y no muta la entrada', () => {
    const buena = turno({ toolOnlyMs: 130 });
    const invalida = { ...turno(), agentMs: -5 };
    const sinCampo = { firstAssistantTextMs: 9 };
    const original = JSON.stringify([buena, invalida, sinCampo]);
    const t = summarizeTiming([conTiming('a', 'uno', 1, [buena, invalida, sinCampo])]);
    expect(t.turns).toBe(1);
    expect(t.discarded).toBe(2);
    expect(t.cases[0].agentMs.median).toBe(200);
    expect(JSON.stringify([buena, invalida, sinCampo])).toBe(original);
    expect(summarizeTiming([conTiming('a', 'uno', 1, [invalida])])).toEqual({
      turns: 0,
      discarded: 1,
      cases: [],
    });
  });

  it('descarta una fila imposible cuyos tramos no suman su pared', () => {
    // Pared de 100 ms con 900 ms de «otros»: contradice la definición del reloj.
    const imposible = turno({ otherMs: 900, agentMs: 100 });
    expect(summarizeTiming([conTiming('a', 'uno', 1, [imposible])])).toEqual({
      turns: 0,
      discarded: 1,
      cases: [],
    });
    const t = summarizeTiming([conTiming('a', 'uno', 1, [turno(), imposible])]);
    expect(t.turns).toBe(1);
    expect(t.discarded).toBe(1);
    expect(t.cases[0].otherMs.median).toBe(20);
  });

  it('admite el error de coma flotante del reloj al sumar tramos', () => {
    // 0.1 + 0.2 = 0.30000000000000004: la fila es coherente con una pared de 0.3.
    const flotante = turno({
      modelOnlyMs: 0.1,
      toolOnlyMs: 0.2,
      overlapMs: 0,
      otherMs: 0,
      agentMs: 0.3,
    });
    const t = summarizeTiming([conTiming('a', 'uno', 1, [flotante])]);
    expect(t.turns).toBe(1);
    expect(t.discarded).toBe(0);
  });

  it('un hito fuera de la pared queda no observado, nunca cero', () => {
    const t = summarizeTiming([
      conTiming('a', 'uno', 1, [turno({ firstAssistantTextMs: 99999, firstToolStartMs: 99999 })]),
    ]);
    const c = t.cases[0];
    expect(c.turns).toBe(1);
    expect(c.firstAssistantTextMs).toEqual({ observed: 0, median: null, p95: null });
    expect(c.firstToolStartMs).toEqual({ observed: 0, median: null, p95: null });
  });

  it('una primera herramienta con toolCalls 0 no cuenta aunque traiga valor', () => {
    const t = summarizeTiming([conTiming('a', 'uno', 1, [turno({ toolCalls: 0 })])]);
    const c = t.cases[0];
    expect(c.firstToolStartMs).toEqual({ observed: 0, median: null, p95: null });
    expect(c.firstAssistantTextMs).toEqual({ observed: 1, median: 12, p95: 12 });
  });

  it('los hitos agregan solo turnos observados y un hito ausente nunca vale cero', () => {
    const t = summarizeTiming([
      conTiming('a', 'uno', 1, [
        turno({ firstAssistantTextMs: 10, firstToolStartMs: null }),
        turno({ firstAssistantTextMs: 20, firstToolStartMs: null }),
        turno({ firstAssistantTextMs: 30, firstToolStartMs: null }),
        turno({ firstAssistantTextMs: null, firstToolStartMs: null }),
      ]),
    ]);
    const c = t.cases[0];
    expect(c.turns).toBe(4);
    expect(c.firstAssistantTextMs).toEqual({ observed: 3, median: 20, p95: 30 });
    expect(c.firstToolStartMs).toEqual({ observed: 0, median: null, p95: null });
  });
});

describe('markdown con tiempos QA', () => {
  const base = () => summarize([conTiming('a', 'uno', 1, [turno()])]);

  it('pinta segmentos y hitos por caso, en ms, con sus denominadores', () => {
    const timing = summarizeTiming([
      conTiming('a', 'uno', 1, [turno({ modelOnlyMs: 50.4 })]),
      conTiming('a', 'uno', 2, [turno({ otherMs: 120, firstToolStartMs: null })]),
    ]);
    const md: string = markdown(base(), evaluate(base()), {}, null, timing);
    expect(md).toContain('## Tiempos del agente (QA)');
    expect(md).toContain('no el TTFT del proveedor');
    expect(md).toContain('Turnos con fila válida: 2');
    expect(md).toContain('segmentos disjuntos (ms');
    expect(md).toContain('| a/uno | 2 | 110 / 200 | 40 / 50 | 30 / 30 | 10 / 10 | 20 / 120 |');
    expect(md).toContain('Hitos desde el inicio de agent.run (ms');
    expect(md).toContain('| a/uno | 12 (2/2) | 30 (1/2) |');
  });

  it('declara las filas descartadas en el denominador de la muestra', () => {
    const timing = summarizeTiming([
      conTiming('a', 'uno', 1, [turno(), turno({ otherMs: 900, agentMs: 100 })]),
    ]);
    const md: string = markdown(base(), evaluate(base()), {}, null, timing);
    expect(md).toContain('Turnos con fila válida: 1. Filas descartadas en el resumen: 1.');
    expect(md).toContain('| a/uno | 1 | 100 / 100 | 40 / 40 | 30 / 30 | 10 / 10 | 20 / 20 |');
  });

  it('un hito nunca observado se pinta como ausente, no como cero', () => {
    const timing = summarizeTiming([
      conTiming('a', 'uno', 1, [turno({ firstAssistantTextMs: null, firstToolStartMs: null })]),
    ]);
    const md: string = markdown(base(), evaluate(base()), {}, null, timing);
    expect(md).toContain('| a/uno | sin dato (0/1) | sin dato (0/1) |');
  });

  it('sin resumen de tiempos no hay sección, como hasta ahora', () => {
    const md: string = markdown(base(), evaluate(base()));
    expect(md).not.toContain('Tiempos del agente');
  });
});
