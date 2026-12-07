import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { AhorroEscaneo, MAX_PASADAS_POR_TICK } from '../../src/ahorro/escaneo.js';
import { MAX_SCAN_MESSAGES, type MailSource } from '../../src/ahorro/escaner.js';
import { baselineAt, listSubscriptions } from '../../src/ahorro/registro.js';
import { envSwitchOn } from '../../src/env-flags.js';
import type { MailMessage } from '../../src/mail/types.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1, 12);
const rec = (n: number): MailMessage => ({
  id: `n${n}`,
  from: 'Netflix <info@mailer.netflix.com>',
  to: ['yo@example.com'],
  subject: 'Recibo de tu suscripción',
  text: 'Te hemos cobrado 12,99 € de tu suscripción mensual.',
  at: NOW - (120 - n * 30) * DAY,
  seen: true,
  folder: 'INBOX',
});
const fuente = (
  msgs: MailMessage[],
  over: Partial<MailSource> = {},
): MailSource & { calls: number } => {
  const f = {
    calls: 0,
    async fetchSince(since: number | null) {
      f.calls++;
      return msgs.filter((m) => since === null || m.at >= since);
    },
    ...over,
  };
  return f;
};

describe('AhorroEscaneo', () => {
  it('apagado: no lee el correo y devuelve null', async () => {
    const db = new DatabaseSync(':memory:');
    const f = fuente([rec(0)]);
    const e = new AhorroEscaneo({ db, source: f, enabled: () => false, now: () => NOW });
    expect(await e.tick()).toBeNull();
    expect(f.calls).toBe(0);
    expect(baselineAt(db)).toBeNull();
  });

  it('encendido: una pasada siembra y apunta la suscripción en la base local', async () => {
    const db = new DatabaseSync(':memory:');
    const e = new AhorroEscaneo({
      db,
      source: fuente([0, 1, 2, 3].map(rec)),
      enabled: () => true,
      now: () => NOW,
    });
    const r = await e.tick();
    expect(r).toMatchObject({ ok: true, pasadas: 1, escaneados: 4, pendiente: false });
    expect(baselineAt(db)).toBe(NOW);
    expect(listSubscriptions(db)).toHaveLength(1);
  });

  it('repite pasadas mientras quede correo, hasta el tope por tick, y lo dice', async () => {
    const db = new DatabaseSync(':memory:');
    const muchos = Array.from({ length: MAX_SCAN_MESSAGES * 7 }, (_, i) => ({
      ...rec(0),
      id: `m${i}`,
      at: NOW - 300 * DAY + i * 1000,
    }));
    const f = fuente(muchos);
    const e = new AhorroEscaneo({ db, source: f, enabled: () => true, now: () => NOW });
    const r = await e.tick();
    expect(MAX_PASADAS_POR_TICK).toBe(5);
    expect(r?.pasadas).toBe(5);
    expect(r?.pendiente).toBe(true);
    expect(f.calls).toBe(5);
    expect(r?.escaneados).toBe(5 * MAX_SCAN_MESSAGES);
    expect(r?.nuevasSenales).toBe(5 * MAX_SCAN_MESSAGES);
  });

  it('si el lector falla devuelve el error fijo, no siembra y no lanza', async () => {
    const db = new DatabaseSync(':memory:');
    let llamadas = 0;
    const f = fuente([], {
      fetchSince: async () => {
        llamadas++;
        throw new Error('LOGIN a@b.es secreto');
      },
    });
    const e = new AhorroEscaneo({ db, source: f, enabled: () => true, now: () => NOW });
    const r = await e.tick();
    expect(llamadas).toBe(1);
    expect(r).toMatchObject({ ok: false, pasadas: 0, error: 'no se pudo leer el correo' });
    expect(JSON.stringify(r)).not.toContain('secreto');
    expect(baselineAt(db)).toBeNull();
  });

  it('dos ticks a la vez no se solapan: el segundo devuelve null y solo se lee una vez', async () => {
    const db = new DatabaseSync(':memory:');
    let suelta: () => void = () => {};
    const f = fuente([], {
      fetchSince: () =>
        new Promise<MailMessage[]>((res) => {
          suelta = () => res([]);
        }),
    });
    const e = new AhorroEscaneo({ db, source: f, enabled: () => true, now: () => NOW });
    const a = e.tick();
    expect(await e.tick()).toBeNull();
    suelta();
    expect((await a)?.ok).toBe(true);
  });

  it('tras terminar, el siguiente tick vuelve a funcionar', async () => {
    const db = new DatabaseSync(':memory:');
    const f = fuente([rec(3)]);
    const e = new AhorroEscaneo({ db, source: f, enabled: () => true, now: () => NOW });
    await e.tick();
    await e.tick();
    expect(f.calls).toBe(2);
  });

  it('un fallo del registro en el tick no se propaga', async () => {
    const e = new AhorroEscaneo({
      db: {
        prepare: () => {
          throw new Error('db rota');
        },
        exec: () => {
          throw new Error('db rota');
        },
      } as never,
      source: fuente([]),
      enabled: () => true,
    });
    expect(await e.tick()).toMatchObject({ ok: false, error: 'fallo inesperado en el escaneo' });
  });

  it('anota cada tick en el log con los totales, y apagado no anota nada', async () => {
    const db = new DatabaseSync(':memory:');
    const lineas: Array<[string, Record<string, unknown>]> = [];
    let on = true;
    const e = new AhorroEscaneo({
      db,
      source: fuente([0, 1, 2, 3].map(rec)),
      enabled: () => on,
      now: () => NOW,
      log: (m, d) => lineas.push([m, d]),
    });
    await e.tick();
    expect(lineas).toHaveLength(1);
    expect(lineas[0]?.[0]).toBe('ahorro escaneo');
    expect(lineas[0]?.[1]).toMatchObject({ ok: true, pasadas: 1, escaneados: 4, pendiente: false });
    on = false;
    await e.tick();
    expect(lineas).toHaveLength(1);
  });

  it('PA_AHORRO_ESCANEO viene apagado y solo lo enciende un sí explícito', () => {
    expect(envSwitchOn('PA_AHORRO_ESCANEO', {})).toBe(false);
    expect(envSwitchOn('PA_AHORRO_ESCANEO', { PA_AHORRO_ESCANEO: 'raro' })).toBe(false);
    expect(envSwitchOn('PA_AHORRO_ESCANEO', { PA_AHORRO_ESCANEO: '1' })).toBe(true);
    expect(envSwitchOn('PA_AHORRO_ESCANEO', { PA_AHORRO_ESCANEO: '0' })).toBe(false);
  });
});
