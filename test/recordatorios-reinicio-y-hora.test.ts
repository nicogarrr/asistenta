// A-4: casos de recordatorios que la comparativa marcaba «no medidos»: reinicio justo en
// la ventana del disparo, varios vencidos con envíos que fallan, y el cambio de hora
// (25-oct-2026 y 29-mar-2026, Europe/Madrid) para puntuales y repetidos. Solo tests: no
// cambia el producto. Modelo falso: el envío es una función inyectada, sin Telegram ni red.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/db.js';
import { RoutineRunner, scheduleRunsAfter } from '../src/routines.js';
import {
  checkRepeating,
  deliverMissedReminders,
  dueOfOneShot,
  lateReminderText,
  missedOneShots,
  onceCron,
  oneShotStillPending,
  parseLocalStamp,
  RETRY_MAX_AGE_MS,
  reminderText,
  settleOneShot,
  springForwardShift,
} from '../src/tools/reminder.js';

vi.mock('../src/log.js', () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  redact: (fields: Record<string, unknown>): Record<string, unknown> => fields,
}));

const SCOPE = 'telegram:main:1';
let dir = '';
let store: Store;

beforeEach(() => {
  vi.useFakeTimers();
  dir = mkdtempSync(join(tmpdir(), 'pa-rem-reinicio-'));
  store = new Store(join(dir, 'test.db'));
});
afterEach(() => {
  vi.useRealTimers();
  store.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const save = (text: string, stamp: string, scope = SCOPE): void => {
  store.saveRoutine({
    scope,
    name: `recordatorio-1: ${text} @${stamp}`,
    kind: 'schedule',
    prompt: text,
    schedule: onceCron(parseLocalStamp(stamp) as Date),
  });
};

/** Un runner como el del daemon: al sonar entrega y borra el puntual (settleOneShot). */
function runner(fired: string[]): RoutineRunner {
  return new RoutineRunner({
    store,
    timeoutMs: 5_000,
    run: async (_prompt, ctx) => {
      fired.push(reminderText(ctx.routine));
      settleOneShot(store, ctx.routine, true);
    },
  });
}

// TZ=Europe/Madrid (vitest.config). 5-oct-2026 es CEST (UTC+2): 10:05 Madrid = 08:05Z.
describe('reinicio justo en la ventana del disparo', () => {
  it('apagar a las 10:04:30 y arrancar a las 10:04:40: suena UNA vez a las 10:05', async () => {
    vi.setSystemTime(new Date('2026-10-05T08:00:00Z'));
    save('apagar el horno', '2026-10-05 10:05');
    const fired: string[] = [];
    const a = runner(fired);
    a.start();
    await vi.advanceTimersByTimeAsync(270_000); // 10:04:30
    a.stop();
    await vi.advanceTimersByTimeAsync(10_000); // apagado: no suena nada
    expect(fired).toEqual([]);
    const b = runner(fired);
    await deliverMissedReminders({ store, send: async () => true }); // aún no vence
    b.start();
    await vi.advanceTimersByTimeAsync(120_000); // hasta 10:06:40
    b.stop();
    expect(fired).toEqual(['apagar el horno']);
    expect(store.listRoutines()).toEqual([]);
  });

  it('arrancar a las 10:06 (ya vencido): lo entrega la recuperación, UNA vez, y el planificador no repite', async () => {
    vi.setSystemTime(new Date('2026-10-05T08:06:00Z'));
    save('apagar el horno', '2026-10-05 10:05');
    const sent: string[] = [];
    const fired: string[] = [];
    // Como el daemon: primero la recuperación, después el planificador.
    const r = await deliverMissedReminders({
      store,
      send: async (_s, text) => {
        sent.push(text);
        return true;
      },
    });
    const b = runner(fired);
    b.start();
    await vi.advanceTimersByTimeAsync(3_600_000);
    b.stop();
    expect(r).toEqual({ delivered: 1, failed: 0, invalid: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('apagar el horno');
    expect(fired).toEqual([]);
    expect(store.listRoutines()).toEqual([]);
  });

  it('dos reinicios seguidos sin que el envío funcione: sigue pendiente y suena al fin, una sola vez entregado', async () => {
    vi.setSystemTime(new Date('2026-10-05T08:06:00Z'));
    save('llamar al médico', '2026-10-05 10:05');
    const down = async (): Promise<boolean> => false;
    expect(await deliverMissedReminders({ store, send: down })).toMatchObject({ failed: 1 });
    expect(await deliverMissedReminders({ store, send: down })).toMatchObject({ failed: 1 });
    expect(store.listRoutines()).toHaveLength(1);
    const sent: string[] = [];
    const ok = await deliverMissedReminders({
      store,
      send: async (_s, t) => {
        sent.push(t);
        return true;
      },
    });
    expect(ok).toMatchObject({ delivered: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(store.listRoutines()).toEqual([]);
  });
});

describe('varios vencidos a la vez', () => {
  it('uno que falla (rechaza) y otro que lanza no impiden entregar los demás; solo los fallidos quedan', async () => {
    vi.setSystemTime(new Date('2026-10-05T10:00:00Z'));
    const textos = ['uno', 'dos', 'tres', 'cuatro', 'cinco'];
    textos.forEach((t, i) => {
      save(t, `2026-10-05 ${String(6 + i).padStart(2, '0')}:00`);
    });
    save('futuro', '2026-10-06 09:00');
    store.saveRoutine({
      scope: SCOPE,
      name: 'resumen de la mañana',
      kind: 'schedule',
      prompt: 'p',
      schedule: '0 8 * * *',
    });
    const intentos: string[] = [];
    const send = async (_s: string, _t: string, texto: string): Promise<boolean> => {
      intentos.push(texto);
      if (texto === 'dos') return false;
      if (texto === 'cuatro') throw new Error('telegram caído');
      return true;
    };
    const r = await deliverMissedReminders({ store, send, now: Date.now() });
    expect(r).toEqual({ delivered: 3, failed: 2, invalid: 0 });
    expect([...intentos].sort()).toEqual([...textos].sort());
    const quedan = store
      .listRoutines()
      .map((x) => x.name)
      .sort();
    expect(quedan).toEqual([
      expect.stringContaining('cuatro'),
      expect.stringContaining('dos'),
      expect.stringContaining('futuro'),
      'resumen de la mañana',
    ]);
    // Segundo arranque con el canal ya sano: solo los dos fallidos, cada uno una vez.
    const otra: string[] = [];
    const r2 = await deliverMissedReminders({
      store,
      send: async (_s, _t, texto) => {
        otra.push(texto);
        return true;
      },
      now: Date.now(),
    });
    expect(r2).toEqual({ delivered: 2, failed: 0, invalid: 0 });
    expect(otra.sort()).toEqual(['cuatro', 'dos']);
  });

  it('el mismo texto en dos chats distintos se entrega a cada uno y se borra solo el suyo', async () => {
    vi.setSystemTime(new Date('2026-10-05T10:00:00Z'));
    save('pastilla', '2026-10-05 09:00', 'telegram:main:1');
    save('pastilla', '2026-10-05 09:00', 'telegram:main:2');
    const a = await deliverMissedReminders({
      store,
      send: async (scope) => scope === 'telegram:main:1',
      now: Date.now(),
    });
    expect(a).toEqual({ delivered: 1, failed: 1, invalid: 0 });
    expect(store.listRoutines().map((x) => x.scope)).toEqual(['telegram:main:2']);
  });
});

describe('cambio de hora (Europe/Madrid)', () => {
  it('otoño 25-oct-2026: un puntual a las 02:30 (hora que se repite) suena UNA vez en esa noche', () => {
    const due = parseLocalStamp('2026-10-25 02:30') as Date;
    expect(due).not.toBeNull();
    // Medido: la hora guardada del aviso es la SEGUNDA 02:30 (CET, 01:30Z)...
    expect(due.toISOString()).toBe('2026-10-25T01:30:00.000Z');
    expect(dueOfOneShot('recordatorio-1: x @2026-10-25 02:30')?.getTime()).toBe(due.getTime());
    // ...y el cron del planificador suena en la PRIMERA (CEST, 00:30Z): una hora antes de la
    // guardada, pero una sola vez en las dos 02:30; no se duplica ni se pierde. Si el PC
    // estaba apagado, la recuperación lo entrega al arrancar (ya vencido) y lo borra.
    const noche = scheduleRunsAfter(onceCron(due), new Date('2026-10-24T12:00:00Z'), 3).filter(
      (d) => d.getTime() < Date.parse('2026-10-26T12:00:00Z'),
    );
    expect(noche.map((d) => d.toISOString())).toEqual(['2026-10-25T00:30:00.000Z']);
  });

  it('primavera 29-mar-2026: la 02:30 que no existe se rechaza y se ofrece la 03:30', () => {
    expect(parseLocalStamp('2026-03-29 02:30')).toBeNull();
    const shifted = springForwardShift('2026-03-29 02:30');
    expect(shifted?.toISOString()).toBe('2026-03-29T01:30:00.000Z'); // 03:30 CEST
  });

  it('un diario a las 02:30 pasa por los dos cambios sin saltarse ni repetir un día', () => {
    expect(checkRepeating('30 2 * * *')).toBeNull();
    const dia = (d: Date): string => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
    for (const [desde, dias] of [
      ['2026-10-22T12:00:00Z', 7],
      ['2026-03-26T12:00:00Z', 7],
    ] as const) {
      const runs = scheduleRunsAfter('30 2 * * *', new Date(desde), dias);
      expect(runs).toHaveLength(dias);
      const days = runs.map(dia);
      expect(new Set(days).size).toBe(dias); // un disparo por día local
    }
  });

  it('un diario a las 08:00 sigue sonando a las 08:00 locales antes y después del cambio', () => {
    const horas = (desde: string): string[] =>
      scheduleRunsAfter('0 8 * * *', new Date(desde), 4).map((d) =>
        d.toLocaleTimeString('sv-SE', { timeZone: 'Europe/Madrid', hour12: false }),
      );
    expect(horas('2026-10-23T12:00:00Z')).toEqual(['08:00:00', '08:00:00', '08:00:00', '08:00:00']);
    expect(horas('2026-03-27T12:00:00Z')).toEqual(['08:00:00', '08:00:00', '08:00:00', '08:00:00']);
  });
});

const fila = (name: string, enabled = true) => ({
  id: 'x',
  scope: SCOPE,
  name,
  kind: 'schedule' as const,
  params: null,
  steps: null,
  prompt: 't',
  schedule: '0 0 1 1 *',
  enabled,
  createdAt: '',
  updatedAt: '',
  lastRunAt: null,
});

describe('onceCron, lateReminderText y missedOneShots: valores exactos', () => {
  it('onceCron fija minuto, hora, día Y MES (distinto mes, distinto cron)', () => {
    expect(onceCron(new Date(2026, 10, 3, 7, 5))).toBe('5 7 3 11 *');
    expect(onceCron(new Date(2026, 0, 3, 7, 5))).toBe('5 7 3 1 *');
    expect(onceCron(new Date(2026, 11, 31, 23, 59))).toBe('59 23 31 12 *');
  });

  it('lateReminderText: hoy, ayer y fecha, con HH:MM y día/mes de dos cifras', () => {
    const ahora = new Date(2026, 10, 5, 12, 0).getTime(); // 5-nov-2026 12:00 local
    const t = (stamp: string) =>
      lateReminderText({ name: `recordatorio-1: x @${stamp}`, prompt: 'x' }, ahora);
    expect(t('2026-11-05 08:05')).toBe(
      '⏰ Te lo recuerdo con retraso, era para hoy a las 08:05: x',
    );
    expect(t('2026-11-04 23:30')).toBe(
      '⏰ Te lo recuerdo con retraso, era para ayer a las 23:30: x',
    );
    expect(t('2026-11-03 09:07')).toBe(
      '⏰ Te lo recuerdo con retraso, era para el 03/11 a las 09:07: x',
    );
    expect(t('2026-02-01 00:00')).toBe(
      '⏰ Te lo recuerdo con retraso, era para el 01/02 a las 00:00: x',
    );
    // Sin hora legible: texto sin hora.
    expect(lateReminderText({ name: 'recordatorio-1: x', prompt: 'x' }, ahora)).toBe(
      '⏰ Te lo recuerdo con retraso: x',
    );
  });

  it('lateReminderText: «ayer» también tras una noche de 25 h (cambio de hora de otoño)', () => {
    const ahora = new Date(2026, 9, 26, 0, 30).getTime(); // 26-oct 00:30, noche de 25 h
    const texto = lateReminderText(
      { name: 'recordatorio-1: x @2026-10-25 23:50', prompt: 'x' },
      ahora,
    );
    expect(texto).toBe('⏰ Te lo recuerdo con retraso, era para ayer a las 23:50: x');
  });

  it('missedOneShots ignora los desactivados', () => {
    const vencido = '@2026-10-05 08:00';
    const r = missedOneShots(
      [fila(`recordatorio-1: on ${vencido}`), fila(`recordatorio-1: off ${vencido}`, false)],
      new Date(2026, 9, 5, 10, 0).getTime(),
    );
    expect(r.missed.map((x) => x.name)).toEqual([`recordatorio-1: on ${vencido}`]);
    expect(r.invalid).toEqual([]);
  });

  it('un nombre con fecha inexistente o hora saltada va a invalid, nunca a missed', () => {
    const ahora = new Date(2026, 9, 5, 10, 0).getTime();
    const r = missedOneShots(
      [
        fila('recordatorio-1: feb @2026-02-31 10:00'),
        fila('recordatorio-1: primavera @2026-03-29 02:30'),
        fila('recordatorio-1: sin hora'),
      ],
      ahora,
    );
    expect(r.invalid).toHaveLength(3);
    expect(r.missed).toEqual([]);
  });

  it('borde: vence EXACTAMENTE ahora cuenta como vencido; un milisegundo antes, no', () => {
    const due = new Date(2026, 9, 5, 10, 0).getTime();
    const f = [fila('recordatorio-1: x @2026-10-05 10:00')];
    expect(missedOneShots(f, due).missed).toHaveLength(1);
    expect(missedOneShots(f, due + 1).missed).toHaveLength(1);
    expect(missedOneShots(f, due - 1).missed).toHaveLength(0);
  });
});

describe('«ayer», reintento y entradas raras', () => {
  const texto = (stamp: string, ahora: Date) =>
    lateReminderText({ name: `recordatorio-1: x @${stamp}`, prompt: 'x' }, ahora.getTime());

  it('«ayer» con el día anterior de 23 h (29-mar) y con la noche de 25 h (25-oct)', () => {
    // 30-mar 00:30: restando 24 h cae el 28; solo restando 23 h cae el 29.
    expect(texto('2026-03-29 12:00', new Date(2026, 2, 30, 0, 30))).toContain(
      'para ayer a las 12:00',
    );
    // 26-oct 23:30: restando 23 h cae HOY (26); solo restando 24 h cae el 25.
    expect(texto('2026-10-25 12:00', new Date(2026, 9, 26, 23, 30))).toContain(
      'para ayer a las 12:00',
    );
    // Hace dos días no es «ayer».
    expect(texto('2026-10-24 12:00', new Date(2026, 9, 26, 23, 30))).toContain('para el 24/10');
  });

  it('settleOneShot: entregado se borra; fallido se reprograma a 5 min; pasada la hora exacta se descarta', () => {
    const due = new Date(2026, 9, 5, 10, 0).getTime();
    save('x', '2026-10-05 10:00');
    const r = store.listRoutines()[0] as NonNullable<ReturnType<Store['listRoutines']>[0]>;
    expect(settleOneShot(store, r, false, due + RETRY_MAX_AGE_MS)).toBe('retry'); // justo 1 h: aún reintenta
    expect(store.listRoutines()).toHaveLength(1);
    expect(settleOneShot(store, r, false, due + RETRY_MAX_AGE_MS + 1)).toBe('dropped');
    expect(store.listRoutines()).toEqual([]);
    // Sin hora legible en el nombre y sin entregar: no se descarta, se reintenta.
    const sinHora = { scope: SCOPE, name: 'recordatorio-1: sin hora', prompt: 'x' };
    expect(settleOneShot(store, sinHora, false, due + 10 * RETRY_MAX_AGE_MS)).toBe('retry');
  });

  it('oneShotStillPending: true solo mientras sigue guardado', () => {
    save('x', '2026-10-05 10:00');
    const r = store.listRoutines()[0] as NonNullable<ReturnType<Store['listRoutines']>[0]>;
    expect(oneShotStillPending(store, r)).toBe(true);
    store.deleteRoutine(r.scope, r.name);
    expect(oneShotStillPending(store, r)).toBe(false);
  });

  it('springForwardShift y parseLocalStamp: basura, 31 de febrero y hora 23:xx', () => {
    expect(parseLocalStamp('basura')).toBeNull();
    expect(springForwardShift('basura')).toBeNull();
    expect(springForwardShift('2026-02-31 10:00')).toBeNull();
    expect(springForwardShift('2026-10-05 10:00')).toBeNull(); // existe: no hay que desplazar
    expect(springForwardShift('2026-03-29 02:30')?.toISOString()).toBe('2026-03-29T01:30:00.000Z');
    expect(springForwardShift('2026-03-29 02:30:00')?.toISOString()).toBe(
      '2026-03-29T01:30:00.000Z',
    );
  });
});

describe('parseLocalStamp en las noches del cambio de hora: necesita las dos pasadas', () => {
  it('29-mar-2026 (Madrid, CET->CEST): 01:00 y 01:30 son 00:00Z y 00:30Z', () => {
    expect(parseLocalStamp('2026-03-29 01:00')?.toISOString()).toBe('2026-03-29T00:00:00.000Z');
    expect(parseLocalStamp('2026-03-29 01:30')?.toISOString()).toBe('2026-03-29T00:30:00.000Z');
  });
  it('25-oct-2026 (Madrid, CEST->CET): 01:00 y 01:30 son 23:00Z y 23:30Z del 24', () => {
    expect(parseLocalStamp('2026-10-25 01:00')?.toISOString()).toBe('2026-10-24T23:00:00.000Z');
    expect(parseLocalStamp('2026-10-25 01:30')?.toISOString()).toBe('2026-10-24T23:30:00.000Z');
  });
});
