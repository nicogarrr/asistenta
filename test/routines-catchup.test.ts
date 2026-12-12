// F1: una rutina programada cuyo disparo cayó con el PC apagado o dormido se
// recupera UNA vez dentro de su ventana de gracia (mitad del periodo, 2 min–2 h).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Cron } from 'croner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Routine, Store } from '../src/db.js';
import { log } from '../src/log.js';
import { findMissedSlot, RoutineRunner } from '../src/routines.js';

vi.mock('../src/log.js', () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  redact: (fields: Record<string, unknown>): Record<string, unknown> => fields,
}));

const SCOPE = 'telegram:main:1';
let dir = '';
let store: Store;

beforeEach(() => {
  vi.useFakeTimers();
  dir = mkdtempSync(join(tmpdir(), 'pa-routines-catchup-'));
  store = new Store(join(dir, 'test.db'));
});

afterEach(() => {
  vi.useRealTimers();
  store.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** Rutina creada y ejecutada por última vez en `lastRun` (hora del sistema falsa). */
function seed(schedule: string, createdAt: string, lastRun: string | null): void {
  vi.setSystemTime(new Date(createdAt));
  store.saveRoutine({ scope: SCOPE, name: 'resumen', kind: 'schedule', prompt: 'p', schedule });
  if (lastRun) {
    vi.setSystemTime(new Date(lastRun));
    store.markRoutineRun(SCOPE, 'resumen');
  }
}

function runner(catchUp = true): { r: RoutineRunner; prompts: string[] } {
  const prompts: string[] = [];
  const r = new RoutineRunner({
    store,
    timeoutMs: 5_000,
    catchUp,
    run: async (prompt) => {
      prompts.push(prompt);
    },
  });
  return { r, prompts };
}

// TZ=Europe/Madrid (CI). 30-oct-2026 ya es CET (UTC+1): 08:00 Madrid = 07:00Z.
describe('F1: recuperar disparos perdidos de rutinas', () => {
  it('apagado de 07:55 a 08:30: al arrancar dispara una vez, marcado con retraso', async () => {
    seed('0 8 * * *', '2026-10-28T10:00:00Z', '2026-10-29T07:00:02Z');
    vi.setSystemTime(new Date('2026-10-30T07:30:00Z'));
    const { r, prompts } = runner();
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    r.stop();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(/con retraso/);
    expect(prompts[0]).toMatch(/08:00/);
  });

  it('apagado hasta las 10:30 (gracia de 2 h superada): no dispara y queda como perdida', async () => {
    seed('0 8 * * *', '2026-10-28T10:00:00Z', '2026-10-29T07:00:02Z');
    vi.setSystemTime(new Date('2026-10-30T09:30:00Z'));
    const { r, prompts } = runner();
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    const status = r.status();
    r.stop();
    expect(prompts).toHaveLength(0);
    expect(status[0]?.missed).toBe('2026-10-30T07:00:00.000Z');
  });

  it('dos reinicios seguidos nunca disparan dos veces el mismo hueco', async () => {
    seed('0 8 * * *', '2026-10-28T10:00:00Z', '2026-10-29T07:00:02Z');
    vi.setSystemTime(new Date('2026-10-30T07:30:00Z'));
    const a = runner();
    a.r.start();
    await vi.advanceTimersByTimeAsync(0);
    a.r.stop();
    const b = runner();
    b.r.start();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    b.r.stop();
    expect(a.prompts.length + b.prompts.length).toBe(1);
  });

  it('cada 5 min con 1 h apagado: solo el último hueco, no 12', async () => {
    seed('*/5 * * * *', '2026-10-28T10:00:00Z', '2026-10-30T08:00:30Z');
    vi.setSystemTime(new Date('2026-10-30T09:02:00Z'));
    const { r, prompts } = runner();
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    r.stop();
    expect(prompts).toHaveLength(1);
    expect(
      findMissedSlot(
        '*/5 * * * *',
        new Date('2026-10-30T08:00:30Z'),
        new Date('2026-10-30T09:02:00Z'),
      )?.slot.toISOString(),
    ).toBe('2026-10-30T09:00:00.000Z');
  });

  it('el PC se despierta sin reiniciar: croner o la comprobación periódica, pero una sola vez', async () => {
    seed('0 8 * * *', '2026-10-28T10:00:00Z', '2026-10-29T07:00:02Z');
    vi.setSystemTime(new Date('2026-10-30T06:00:00Z'));
    const { r, prompts } = runner();
    r.start();
    // Simula una suspensión: el reloj salta sin que corran los temporizadores.
    vi.setSystemTime(new Date('2026-10-30T07:20:00Z'));
    await vi.advanceTimersByTimeAsync(61_000);
    r.stop();
    // croner recalcula al despertar y dispara él; la comprobación periódica ve
    // lastRunAt al día y no añade un segundo disparo.
    expect(prompts).toHaveLength(1);
  });

  it('una rutina recién creada no recupera huecos de antes de existir', async () => {
    seed('0 8 * * *', '2026-10-30T06:59:40Z', null);
    vi.setSystemTime(new Date('2026-10-30T07:10:00Z'));
    const { r, prompts } = runner();
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    r.stop();
    expect(prompts).toHaveLength(0);
  });

  it('sin catchUp (por defecto en la clase) no cambia nada', async () => {
    seed('0 8 * * *', '2026-10-28T10:00:00Z', '2026-10-29T07:00:02Z');
    vi.setSystemTime(new Date('2026-10-30T07:30:00Z'));
    const { r, prompts } = runner(false);
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    r.stop();
    expect(prompts).toHaveLength(0);
  });
});

// Watchdog del latido: un hueco vencido >90 s con job registrado delata un
// temporizador muerto (sandbox/sistema que congela el proceso, timer perdido):
// el catch-up recupera el hueco Y el temporizador se rearma o se alarma.
describe('Watchdog: timer muerto y punto ciego del catch-up', () => {
  const logWarn = vi.mocked(log.warn);

  beforeEach(() => {
    logWarn.mockClear();
  });

  it('timer muerto con el proceso vivo (job registrado ANTES del hueco): recupera y rearma', async () => {
    // Creada a las 06:50Z, suena a las 08:00 Madrid (07:00Z). El runner arranca a
    // las 06:55Z, pero su job de croner NUNCA dispara (paused: un temporizador
    // muerto con el proceso vivo; los fake timers de sinon no saben perder un
    // timer de croner sin perder también el intervalo del catch-up).
    seed('0 8 30 10 *', '2026-10-30T06:50:00Z', null);
    vi.setSystemTime(new Date('2026-10-30T06:55:00Z'));
    const prompts: string[] = [];
    const r = new RoutineRunner({
      store,
      timeoutMs: 5_000,
      catchUp: true,
      cronFactory: (expr, options, callback) =>
        new Cron(expr, { ...options, paused: true }, callback) as Cron<undefined>,
      run: async (prompt) => {
        prompts.push(prompt);
      },
    });
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(prompts).toHaveLength(0);
    // El hueco vence a las 07:00Z; el timer, muerto, no dispara. El latido del
    // catch-up (cada 60 s) lo ve vencido >90 s: lo recupera y rearma el job.
    await vi.advanceTimersByTimeAsync(8 * 60_000);
    const status = r.status();
    r.stop();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(/con retraso/);
    expect(prompts[0]).toMatch(/08:00/);
    expect(logWarn).toHaveBeenCalledWith(
      'routine timer rearmed: its slot went overdue without firing',
      expect.objectContaining({ scope: SCOPE, name: 'resumen' }),
    );
    // El job rearmado vuelve a estar registrado (su próxima cita es dentro de un año).
    expect(status.map((s) => s.name)).toContain('resumen');
  });

  it('job registrado DESPUÉS del hueco (reinicio del daemon): recupera sin rearmar', async () => {
    // Apagado de 07:55 a 08:30: al arrancar, el catch-up recupera el hueco, pero
    // el temporizador es NUEVO y sano: rearmarlo sería ruido sin causa.
    seed('0 8 * * *', '2026-10-28T10:00:00Z', '2026-10-29T07:00:02Z');
    vi.setSystemTime(new Date('2026-10-30T07:30:00Z'));
    const { r, prompts } = runner();
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    r.stop();
    expect(prompts).toHaveLength(1);
    expect(logWarn).not.toHaveBeenCalledWith(
      'routine timer rearmed: its slot went overdue without firing',
      expect.anything(),
    );
    expect(logWarn).not.toHaveBeenCalledWith(
      'routine had no live timer for an overdue slot: registering it now',
      expect.anything(),
    );
  });

  it('hueco vencido más allá de la gracia con timer muerto: no dispara, alarma y rearma', async () => {
    // Como el primero, pero el hueco venció hace más de su gracia (2 h): no se
    // ejecuta, queda como perdido (la alarma) y el timer muerto se rearma.
    seed('0 8 30 10 *', '2026-10-30T06:50:00Z', null);
    vi.setSystemTime(new Date('2026-10-30T04:00:00Z'));
    const prompts: string[] = [];
    const r = new RoutineRunner({
      store,
      timeoutMs: 5_000,
      catchUp: true,
      cronFactory: (expr, options, callback) =>
        new Cron(expr, { ...options, paused: true }, callback) as Cron<undefined>,
      run: async (prompt) => {
        prompts.push(prompt);
      },
    });
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(new Date('2026-10-30T10:30:00Z'));
    await vi.advanceTimersByTimeAsync(61_000);
    const status = r.status();
    r.stop();
    expect(prompts).toHaveLength(0);
    expect(status[0]?.missed).toBe('2026-10-30T07:00:00.000Z');
    expect(logWarn).toHaveBeenCalledWith(
      'routine slot missed beyond its grace window, not run',
      expect.objectContaining({ scope: SCOPE, name: 'resumen' }),
    );
    expect(logWarn).toHaveBeenCalledWith(
      'routine timer rearmed: its slot went overdue without firing',
      expect.objectContaining({ scope: SCOPE, name: 'resumen' }),
    );
  });

  it('punto ciego: rutina del store SIN job registrado se recupera y queda registrada', async () => {
    // La fila existe en el store pero el runner nunca la registró (p.ej. la
    // escribió otro proceso después del sync). Antes el catch-up la saltaba en
    // silencio: su hueco vencido jamás se recuperaba ni se logueaba.
    const live: Routine[] = [];
    const storeDouble = {
      listRoutines: () => live,
      getRoutine: (scope: string, name: string) =>
        live.find((x) => x.scope === scope && x.name === name) ?? null,
      markRoutineRun: (scope: string, name: string) => {
        const found = live.find((x) => x.scope === scope && x.name === name);
        if (found) found.lastRunAt = new Date().toISOString();
      },
    } as unknown as Store;
    vi.setSystemTime(new Date('2026-10-30T07:05:00Z'));
    const prompts: string[] = [];
    const r = new RoutineRunner({
      store: storeDouble,
      timeoutMs: 5_000,
      catchUp: true,
      run: async (prompt) => {
        prompts.push(prompt);
      },
    });
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    // La fila aparece DESPUÉS del sync: hueco 08:00 Madrid (07:00Z) ya vencido.
    live.push({
      id: 'r1',
      scope: SCOPE,
      name: 'huerfana',
      kind: 'schedule',
      params: null,
      steps: null,
      prompt: 'p',
      schedule: '0 8 30 10 *',
      enabled: true,
      createdAt: '2026-10-30T06:50:00.000Z',
      updatedAt: '2026-10-30T06:50:00.000Z',
      lastRunAt: null,
    });
    await vi.advanceTimersByTimeAsync(61_000);
    const status = r.status();
    r.stop();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(/con retraso/);
    expect(logWarn).toHaveBeenCalledWith(
      'routine had no live timer: registering it from the catch-up pass',
      expect.objectContaining({ scope: SCOPE, name: 'huerfana' }),
    );
    expect(status.map((s) => s.name)).toContain('huerfana');
  });

  it('huérfana editada o reactivada DESPUÉS del hueco: no ejecución retroactiva, job listo', async () => {
    // El caso de la auditoría: fila creada a las 06:50Z con slot 07:00Z pero
    // habilitada/editada a las 07:05Z (saveRoutine/setRoutineEnabled actualizan
    // updatedAt, no createdAt). Recuperar ese hueco dispararía un horario que
    // aún no estaba activo: 0 ejecuciones pasadas, y el job queda listo para el
    // siguiente slot.
    const live: Routine[] = [];
    const storeDouble = {
      listRoutines: () => live,
      getRoutine: (scope: string, name: string) =>
        live.find((x) => x.scope === scope && x.name === name) ?? null,
      markRoutineRun: (scope: string, name: string) => {
        const found = live.find((x) => x.scope === scope && x.name === name);
        if (found) found.lastRunAt = new Date().toISOString();
      },
    } as unknown as Store;
    vi.setSystemTime(new Date('2026-10-30T07:06:00Z'));
    const prompts: string[] = [];
    const r = new RoutineRunner({
      store: storeDouble,
      timeoutMs: 5_000,
      catchUp: true,
      run: async (prompt) => {
        prompts.push(prompt);
      },
    });
    r.start();
    await vi.advanceTimersByTimeAsync(0);
    // Horario diario (08:00 Madrid = 07:00Z) para poder probar el slot SIGUIENTE.
    live.push({
      id: 'r2',
      scope: SCOPE,
      name: 'tardia',
      kind: 'schedule',
      params: null,
      steps: null,
      prompt: 'p',
      schedule: '0 8 * * *',
      enabled: true,
      createdAt: '2026-10-30T06:50:00.000Z',
      updatedAt: '2026-10-30T07:05:00.000Z',
      lastRunAt: null,
    });
    // Varios ticks: el suelo de updatedAt tiene que valer TODA la vida del job,
    // no solo en el tick que lo registra (en el segundo tick ya hay job).
    await vi.advanceTimersByTimeAsync(3 * 61_000);
    expect(prompts).toHaveLength(0);
    // Registrada para el futuro: su próxima cita queda armada.
    const propia = r.status().find((s) => s.name === 'tardia');
    expect(propia).toBeDefined();
    expect(propia?.next && propia.next > '2026-10-30T07:09:00.000Z').toBe(true);
    // Y el siguiente slot válido (mañana 07:00Z) SÍ dispara, a su hora.
    vi.setSystemTime(new Date('2026-10-31T06:55:00Z'));
    await vi.advanceTimersByTimeAsync(8 * 60_000);
    r.stop();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('tardia');
    expect(prompts[0]).not.toMatch(/con retraso/);
  });
});
