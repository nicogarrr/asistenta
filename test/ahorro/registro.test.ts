import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Signal } from '../../src/ahorro/detector.js';
import {
  baselineAt,
  initAhorroStore,
  listSubscriptions,
  loadSignals,
  markBaseline,
  saveSignals,
  setSubscriptionState,
} from '../../src/ahorro/registro.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5);
const ch = (merchant: string, cents: number, at: number, msgId = `${merchant}-${at}`): Signal => ({
  kind: 'charge',
  merchant,
  cents,
  period: null,
  at,
  msgId,
});

describe('registro de suscripciones (SQLite local)', () => {
  let db: DatabaseSync;
  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    initAhorroStore(db);
  });

  it('guardar la misma señal dos veces (mismo msgId) no duplica', () => {
    const s = ch('netflix.com', 1299, T0);
    expect(saveSignals(db, [s])).toBe(1);
    expect(saveSignals(db, [s, ch('netflix.com', 1299, T0 + 30 * DAY)])).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ahorro_signals').get()).toEqual({ n: 2 });
  });

  it('guarda y recupera neutral y descriptor (si no, un cargo suelto pasaría por suscripción)', () => {
    const base = ch('billing.example', 999, T0, 'n1');
    const s: Signal = {
      ...base,
      neutral: true,
      descriptor: 'tarjeta 4242',
      strongDescriptor: true,
    };
    const w: Signal = {
      ...ch('billing.example', 999, T0 + DAY, 'n2'),
      neutral: true,
      descriptor: 'cobro realizado',
    };
    saveSignals(db, [s, w, ch('x.com', 100, T0, 'p1')]);
    const back = loadSignals(db);
    expect(back.find((x) => x.msgId === 'n1')).toMatchObject({
      neutral: true,
      descriptor: 'tarjeta 4242',
      strongDescriptor: true,
    });
    expect(back.find((x) => x.msgId === 'n2')).toMatchObject({
      neutral: true,
      descriptor: 'cobro realizado',
    });
    expect(back.find((x) => x.msgId === 'n2')?.strongDescriptor).toBeUndefined();
    const plain = back.find((x) => x.msgId === 'p1');
    expect(plain?.neutral).toBeUndefined();
    expect(plain?.descriptor).toBeUndefined();
  });

  it('una base creada antes de estas columnas se migra sin perder datos', () => {
    const old = new DatabaseSync(':memory:');
    old.exec(
      'CREATE TABLE ahorro_signals (msg_id TEXT PRIMARY KEY, kind TEXT NOT NULL, merchant TEXT NOT NULL, cents INTEGER, period TEXT, at INTEGER NOT NULL, renews_at INTEGER, created_at INTEGER NOT NULL)',
    );
    old.prepare("INSERT INTO ahorro_signals VALUES ('a','charge','m.com',100,NULL,1,NULL,1)").run();
    initAhorroStore(old);
    expect(loadSignals(old)).toHaveLength(1);
    expect(saveSignals(old, [{ ...ch('m.com', 100, 5, 'b'), neutral: true }])).toBe(1);
  });

  it('initAhorroStore se puede repetir sin perder datos', () => {
    saveSignals(db, [ch('netflix.com', 1299, T0)]);
    initAhorroStore(db);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ahorro_signals').get()).toEqual({ n: 1 });
  });

  it('las señales guardadas se agrupan en suscripciones, con estado inicial «vista»', () => {
    saveSignals(db, [
      ch('netflix.com', 1299, T0),
      ch('netflix.com', 1299, T0 + 30 * DAY),
      ch('netflix.com', 1299, T0 + 60 * DAY),
    ]);
    const subs = listSubscriptions(db);
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({
      merchant: 'netflix.com',
      period: 'mensual',
      confidence: 'alta',
      state: 'vista',
    });
  });

  it('el estado que se marca sobrevive a nuevas señales', () => {
    saveSignals(db, [ch('hbo.com', 899, T0), ch('hbo.com', 899, T0 + 30 * DAY)]);
    setSubscriptionState(db, 'hbo.com', 'descartada');
    saveSignals(db, [ch('hbo.com', 899, T0 + 60 * DAY)]);
    expect(listSubscriptions(db)[0]).toMatchObject({
      merchant: 'hbo.com',
      state: 'descartada',
      charges: 3,
    });
  });

  it('un estado desconocido se rechaza y no cambia nada', () => {
    saveSignals(db, [ch('hbo.com', 899, T0), ch('hbo.com', 899, T0 + 30 * DAY)]);
    expect(() => setSubscriptionState(db, 'hbo.com', 'cancelada' as never)).toThrow();
    expect(listSubscriptions(db)[0]?.state).toBe('vista');
  });

  it('marcar un comercio que no existe no inventa suscripciones', () => {
    setSubscriptionState(db, 'nada.es', 'descartada');
    expect(listSubscriptions(db)).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ahorro_subs').get()).toEqual({ n: 0 });
  });

  it('la marca de siembra: solo se fija la primera vez', () => {
    expect(baselineAt(db)).toBeNull();
    markBaseline(db, 1000);
    markBaseline(db, 2000);
    expect(baselineAt(db)).toBe(1000);
  });

  it('el estado «cancelada» no existe: esta fase no cancela nada', () => {
    expect(() => setSubscriptionState(db, 'x.es', 'cancelada' as never)).toThrow();
  });
});
