import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Freno de presupuesto diario (F2): la decisión, el modelo barato, las frases
 * del dueño, el aviso con botones y el almacén de override + fondo aplazado.
 *
 * `paths.ts` congela PA_STATE_DIR al importarse, así que el directorio temporal
 * se prepara antes del import dinámico de usage.ts (mismo patrón que
 * usage.test.ts). budget-brake.ts no lee rutas al importarse.
 */
const stateDir = mkdtempSync(join(tmpdir(), 'pa-budget-brake-'));
const logDir = join(stateDir, 'log');
process.env.PA_STATE_DIR = stateDir;

const PRICE_KEYS = ['PA_PRICE_INPUT_PER_MTOK', 'PA_PRICE_OUTPUT_PER_MTOK'] as const;
const savedEnv = new Map<string, string | undefined>();
for (const key of PRICE_KEYS) {
  savedEnv.set(key, process.env[key]);
  delete process.env[key];
}

const usage = await import('../src/core/usage.js');
const { formatUsageReport } = await import('../src/core/usage-format.js');
const {
  BUDGET_BRAKE_MAX_DEFERRED,
  BudgetBrakeStore,
  budgetBrakeDecision,
  budgetStatusLine,
  budgetWarningText,
  cheapModelFor,
  parseBudgetOwnerIntent,
  shouldDegradeTurn,
} = await import('../src/core/budget-brake.js');

afterAll(() => {
  for (const key of PRICE_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  delete process.env.PA_STATE_DIR;
  rmSync(stateDir, { recursive: true, force: true });
});

beforeEach(() => {
  rmSync(logDir, { recursive: true, force: true });
  for (const key of PRICE_KEYS) delete process.env[key];
});

const TODAY = '2026-12-07';
const YESTERDAY = '2026-12-06';
const base = (over: Record<string, unknown> = {}) => ({
  mode: 'frenar' as const,
  budgetEur: 1,
  todayCostEur: 1.5,
  overrideDay: null as string | null,
  today: TODAY,
  ...over,
});

describe('budgetBrakeDecision: cuándo frena', () => {
  it('en modo avisar nunca frena, aunque se supere el presupuesto', () => {
    expect(budgetBrakeDecision(base({ mode: 'avisar' })).active).toBe(false);
  });

  it('sin presupuesto (0) nunca frena', () => {
    expect(budgetBrakeDecision(base({ budgetEur: 0 })).active).toBe(false);
  });

  it('dentro del presupuesto no frena; al superarlo, sí', () => {
    expect(budgetBrakeDecision(base({ todayCostEur: 0.5 })).active).toBe(false);
    expect(budgetBrakeDecision(base({ todayCostEur: 1 })).active).toBe(false);
    expect(budgetBrakeDecision(base({ todayCostEur: 1.01 })).active).toBe(true);
  });

  it('el override del dueño vale solo ese día: mañana el freno vuelve', () => {
    expect(budgetBrakeDecision(base({ overrideDay: TODAY })).active).toBe(false);
    expect(budgetBrakeDecision(base({ overrideDay: YESTERDAY })).active).toBe(true);
  });
});

describe('cheapModelFor: el modelo barato del freno', () => {
  it('rápido, si no el de fondo, si no el de respaldo; vacíos no cuentan', () => {
    expect(
      cheapModelFor({ fastModel: 'rapido', utilityModel: 'barato', fallbackModel: 'respaldo' }),
    ).toBe('rapido');
    expect(
      cheapModelFor({ fastModel: '  ', utilityModel: 'barato', fallbackModel: 'respaldo' }),
    ).toBe('barato');
    expect(cheapModelFor({ utilityModel: '', fallbackModel: 'respaldo' })).toBe('respaldo');
    expect(cheapModelFor({})).toBeUndefined();
  });
});

describe('shouldDegradeTurn: qué turnos bajan al modelo barato', () => {
  const active = {
    brakeActive: true,
    cheapModel: 'rapido',
    modelChoice: undefined,
    awaitingApproval: false,
  };

  it('con el freno activo, el turno nuevo va al barato', () => {
    expect(shouldDegradeTurn(active)).toEqual({
      degrade: true,
      model: 'rapido',
      reason: expect.stringContaining('presupuesto diario superado'),
    });
  });

  it('con una aprobación pendiente nunca se degrada', () => {
    expect(shouldDegradeTurn({ ...active, awaitingApproval: true }).degrade).toBe(false);
  });

  it('/modelo manda sobre el freno', () => {
    expect(shouldDegradeTurn({ ...active, modelChoice: 'otro' }).degrade).toBe(false);
  });

  it('sin modelo barato no hay a dónde degradar', () => {
    expect(shouldDegradeTurn({ ...active, cheapModel: undefined }).degrade).toBe(false);
  });

  it('con el freno inactivo no se degrada nada', () => {
    expect(shouldDegradeTurn({ ...active, brakeActive: false }).degrade).toBe(false);
  });

  it('property test: con aprobación pendiente, nunca se degrada (300 casos)', () => {
    // Sin fast-check en el repo: PRNG con semilla fija, mismo invariante.
    let seed = 0x9e3779b9;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)] as T;
    for (let i = 0; i < 300; i++) {
      const input = {
        brakeActive: pick([true, false]),
        cheapModel: pick(['rapido', undefined] as const),
        modelChoice: pick(['otro', undefined] as const),
        awaitingApproval: pick([true, false]),
      };
      const out = shouldDegradeTurn(input);
      if (input.awaitingApproval) expect(out.degrade).toBe(false);
      if (out.degrade) {
        // Degradar solo puede pasar con todo a favor: freno, barato, sin
        // elección del dueño y sin aprobación pendiente.
        expect(input.brakeActive).toBe(true);
        expect(input.cheapModel).toBeDefined();
        expect(input.modelChoice).toBeUndefined();
        expect(input.awaitingApproval).toBe(false);
        expect(out.model).toBe(input.cheapModel);
      }
    }
  });
});

describe('parseBudgetOwnerIntent: «seguir igual hoy»', () => {
  it('la frase y la etiqueta del botón levantan el freno', () => {
    expect(parseBudgetOwnerIntent('Seguir igual hoy')).toBe('override');
    expect(parseBudgetOwnerIntent('sigue igual hoy')).toBe('override');
    expect(parseBudgetOwnerIntent('  ¿Seguir igual hoy?  ')).toBe('override');
    expect(parseBudgetOwnerIntent('sin freno hoy')).toBe('override');
    expect(parseBudgetOwnerIntent('modelo normal hoy')).toBe('override');
  });

  it('«seguir con el freno» lo deja como está', () => {
    expect(parseBudgetOwnerIntent('Seguir con el freno')).toBe('keep-brake');
    expect(parseBudgetOwnerIntent('mantener el freno')).toBe('keep-brake');
  });

  it('cualquier otra cosa no es una frase del freno', () => {
    expect(parseBudgetOwnerIntent('hola')).toBeNull();
    expect(parseBudgetOwnerIntent('sigue con lo que estabas')).toBeNull();
    expect(parseBudgetOwnerIntent('')).toBeNull();
  });
});

describe('budgetWarningText: el aviso con botones', () => {
  it('en modo avisar, el texto de siempre y sin botones', () => {
    const w = budgetWarningText({ mode: 'avisar', budgetEur: 1, todayCostEur: 1.5 });
    expect(w.text).toBe('Aviso: has alcanzado el presupuesto diario configurado.');
    expect(w.buttons).toBeUndefined();
  });

  it('en modo frenar, dice estimado, el modelo barato y trae los dos botones', () => {
    const w = budgetWarningText({
      mode: 'frenar',
      budgetEur: 1,
      todayCostEur: 1.5,
      cheapModel: 'rapido',
    });
    expect(w.text).toContain('estimado');
    expect(w.text).toContain('1,50 €');
    expect(w.text).toContain('rapido');
    expect(w.buttons).toEqual([
      { label: 'Seguir igual hoy', action: 'qr:o1' },
      { label: 'Seguir con el freno', action: 'qr:o2' },
    ]);
    // Las etiquetas de los botones son frases que el dueño puede decir.
    for (const b of w.buttons ?? []) {
      expect(parseBudgetOwnerIntent(b.label)).not.toBeNull();
    }
  });
});

describe('budgetStatusLine: estado del freno en /consumo', () => {
  it('en modo avisar no hay línea de freno', () => {
    expect(budgetStatusLine({ ...base(), mode: 'avisar' })).toBeNull();
  });

  it('con el freno activo dice el modelo barato y el fondo aplazado', () => {
    const line = budgetStatusLine({ ...base(), cheapModel: 'rapido' });
    expect(line).toContain('Freno activo');
    expect(line).toContain('rapido');
    expect(line).toContain('aplazado');
  });

  it('con override hoy dice que está en pausa', () => {
    expect(budgetStatusLine({ ...base(), overrideDay: TODAY })).toContain('en pausa hoy');
  });

  it('la línea sale en el informe de /consumo', () => {
    const text = formatUsageReport(usage.usageReport(1), {
      budgetEur: 1,
      brakeLine: budgetStatusLine({ ...base(), cheapModel: 'rapido' }),
    });
    expect(text).toContain('Freno activo');
  });
});

describe('BudgetBrakeStore: override y fondo aplazado', () => {
  const file = () => join(stateDir, `brake-${Math.random()}.json`);
  const store = () => new BudgetBrakeStore(file());

  it('el override vale solo el día que se pone', () => {
    const s = store();
    expect(s.isOverridden(TODAY)).toBe(false);
    s.setOverride(TODAY);
    expect(s.isOverridden(TODAY)).toBe(true);
    expect(s.isOverridden(YESTERDAY)).toBe(false);
    expect(s.overrideDay()).toBe(TODAY);
  });

  it('el fondo aplazado se cuenta por tipo y se lee en el resumen de la mañana', () => {
    const s = store();
    s.noteDeferred(TODAY, 'correo', 3);
    s.noteDeferred(TODAY, 'bandeja', 1);
    expect(s.deferredCount(TODAY)).toBe(4);
    expect(s.deferredCount(YESTERDAY)).toBe(0);
    // El mismo día no sale nada: aún se puede retomar hoy.
    expect(s.morningLine(TODAY)).toBeNull();
    const line = s.morningLine('2026-12-08');
    expect(line).toContain('4 tareas');
    expect(line).toContain('correo 3');
    expect(line).toContain('bandeja 1');
    expect(line).toContain('no se perdieron');
    // Al leerla se borra: el resumen de mañana no la repite.
    expect(s.morningLine('2026-12-08')).toBeNull();
    expect(s.deferredCount(TODAY)).toBe(0);
  });

  it('oncePerDay: el resumen, la consolidación y evolve cuentan una vez por día', () => {
    const s = store();
    s.noteDeferred(TODAY, 'bandeja', 1, { oncePerDay: true });
    s.noteDeferred(TODAY, 'bandeja', 1, { oncePerDay: true });
    s.noteDeferred(TODAY, 'consolidación', 1, { oncePerDay: true });
    expect(s.deferredCount(TODAY)).toBe(2);
  });

  it(`el conteo tiene tope (${BUDGET_BRAKE_MAX_DEFERRED}) y el resumen lo dice`, () => {
    const s = store();
    s.noteDeferred(TODAY, 'correo', BUDGET_BRAKE_MAX_DEFERRED + 20);
    s.noteDeferred(TODAY, 'correo', 5);
    expect(s.deferredCount(TODAY)).toBe(BUDGET_BRAKE_MAX_DEFERRED);
    const line = s.morningLine('2026-12-08');
    expect(line).toContain(`${BUDGET_BRAKE_MAX_DEFERRED} tareas`);
    expect(line).toContain('tope');
  });

  it('un fichero roto no tumba nada: se aparta y se empieza vacío', () => {
    const f = file();
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(f, '{roto');
    const s = new BudgetBrakeStore(f);
    expect(s.isOverridden(TODAY)).toBe(false);
    expect(s.morningLine('2026-12-08')).toBeNull();
    s.setOverride(TODAY);
    expect(s.isOverridden(TODAY)).toBe(true);
    expect(existsSync(f)).toBe(true);
  });
});

describe('freno contra el gasto real del día (umbral exacto y cambio de día)', () => {
  it('gastar exactamente el presupuesto no frena; un céntimo más, sí', () => {
    process.env.PA_PRICE_INPUT_PER_MTOK = '10';
    usage.recordUsage({
      sessionId: 'freno',
      model: 'modelo-de-pago',
      inputTokens: 100_000,
      outputTokens: 0,
      kind: 'turn',
    });
    expect(usage.usageToday().costEur).toBe(1);
    expect(usage.dailyBudgetExceeded(1)).toBe(false);
    expect(budgetBrakeDecision({ ...base(), budgetEur: 1, todayCostEur: 1 }).active).toBe(false);
    expect(budgetBrakeDecision({ ...base(), budgetEur: 0.99, todayCostEur: 1 }).active).toBe(true);
  });

  it('el gasto de ayer no cuenta hoy: el freno se resetea con el día', () => {
    const yesterday = usage.localDay(new Date(Date.now() - 86_400_000));
    const record = usage.recordUsage({
      sessionId: 'ayer',
      model: 'modelo-de-pago',
      inputTokens: 100_000,
      outputTokens: 0,
      kind: 'turn',
    });
    mkdirSync(logDir, { recursive: true });
    writeFileSync(
      join(logDir, `usage-${yesterday}.jsonl`),
      `${JSON.stringify({ ...record, day: yesterday })}\n`,
    );
    rmSync(join(logDir, `usage-${usage.localDay()}.jsonl`), { force: true });
    expect(usage.usageToday().costEur).toBe(0);
    expect(usage.usageToday().calls).toBe(0);
    expect(budgetBrakeDecision({ ...base(), budgetEur: 0.01, todayCostEur: 0 }).active).toBe(false);
    expect(readFileSync(join(logDir, `usage-${yesterday}.jsonl`), 'utf8')).toContain(
      '"sessionId":"ayer"',
    );
  });

  it('un gasto real por debajo del céntimo se muestra como «<0,01 €»', async () => {
    const { formatEur } = await import('../src/core/usage-format.js');
    expect(formatEur(1)).toBe('<0,01 €');
    expect(formatEur(9_999)).toBe('<0,01 €');
    expect(formatEur(10_000)).toBe('0,01 €');
  });
});

describe('config PA_BUDGET_MODO', () => {
  it('default avisar, acepta frenar y rechaza valores raros', async () => {
    const { loadConfig, resetConfigForTests } = await import('../src/config.js');
    const previous = process.env.PA_BUDGET_MODO;
    try {
      delete process.env.PA_BUDGET_MODO;
      resetConfigForTests();
      expect(loadConfig().budgetMode).toBe('avisar');

      process.env.PA_BUDGET_MODO = 'frenar';
      resetConfigForTests();
      expect(loadConfig().budgetMode).toBe('frenar');

      process.env.PA_BUDGET_MODO = 'parar';
      resetConfigForTests();
      expect(() => loadConfig()).toThrow(/PA_BUDGET_MODO/);
    } finally {
      if (previous === undefined) delete process.env.PA_BUDGET_MODO;
      else process.env.PA_BUDGET_MODO = previous;
      resetConfigForTests();
    }
  });
});
