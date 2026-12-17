import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { AgendaItem } from '../src/agenda/unified.js';
import { initTrackStore, loadTracked, trackable, trackItems } from '../src/ojo-track.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const DAY = 86_400_000;
const correo = (over: Partial<AgendaItem> = {}): AgendaItem => ({
  at: NOW + 5 * DAY,
  title: 'Caduca el seguro',
  kind: 'deadline',
  where: 'correo',
  ...over,
});

const dbNueva = () => {
  const db = new DatabaseSync(':memory:');
  initTrackStore(db);
  return db;
};

describe('trackable', () => {
  it('solo lo del correo con fecha, no lo del calendario ni lo ya confirmado en dos sitios', () => {
    expect(trackable(correo())).toBe(true);
    expect(trackable(correo({ where: 'calendario' }))).toBe(false);
    expect(trackable(correo({ where: 'pendiente' }))).toBe(false);
    expect(trackable(correo({ at: null }))).toBe(false);
    expect(trackable(correo({ sources: ['correo', 'calendario'] }))).toBe(false);
    expect(trackable(correo({ sources: ['correo'] }))).toBe(true);
  });
});

describe('trackItems y loadTracked', () => {
  it('guarda lo del correo y lo devuelve vigente; lo del calendario no entra', () => {
    const db = dbNueva();
    trackItems(db, [correo(), correo({ where: 'calendario', title: 'Cita' })], NOW);
    const cargado = loadTracked(db, NOW);
    expect(cargado).toHaveLength(1);
    expect(cargado[0]?.title).toBe('Caduca el seguro');
  });
  it('repetir el seguimiento no duplica la fila', () => {
    const db = dbNueva();
    trackItems(db, [correo()], NOW);
    trackItems(db, [correo()], NOW + 1000);
    expect(loadTracked(db, NOW)).toHaveLength(1);
  });
  it('lo ya vencido se descarta de la base al leer', () => {
    const db = dbNueva();
    trackItems(db, [correo({ title: 'Viejo', at: NOW - 3 * DAY })], NOW - 3 * DAY);
    trackItems(db, [correo({ title: 'Vigente' })], NOW);
    const cargado = loadTracked(db, NOW);
    expect(cargado.map((i) => i.title)).toEqual(['Vigente']);
    const quedan = db.prepare('SELECT COUNT(*) AS n FROM vigilante_tracked').get() as {
      n: number;
    };
    expect(quedan.n).toBe(1);
  });
  it('una fila corrupta se ignora y no tumba la lectura', () => {
    const db = dbNueva();
    db.prepare(
      'INSERT INTO vigilante_tracked (occ_key, item, due_at, created_at) VALUES (?, ?, ?, ?)',
    ).run('rota', '{json roto', NOW + DAY, NOW);
    trackItems(db, [correo()], NOW);
    const cargado = loadTracked(db, NOW);
    expect(cargado).toHaveLength(1);
    expect(cargado[0]?.title).toBe('Caduca el seguro');
  });
});
