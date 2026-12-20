import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { ArbitroAvisos } from '../src/arbitro-avisos.js';
import { ingestDeliveries } from '../src/mail/deliveries.js';
import { recordDownload, setDownloadsEnabled } from '../src/ojo-downloads.js';
import { findScreenFindings, recordScreenFindings, setScreenEnabled } from '../src/ojo-screen.js';
import { runVigilanteOnce } from '../src/vigilante.js';

const TZ = 'Europe/Madrid';
const T0 = Date.UTC(2026, 9, 18, 10);
const STEP = 11 * 60_000;
const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

function fixture() {
  const db = new DatabaseSync(':memory:');
  dbs.push(db);
  let now = T0;
  let accepted = true;
  const attempts: string[] = [];
  const arbiter = new ArbitroAvisos({
    db,
    now: () => now,
    pace: () => 'normal',
    quiet: () => ({ startHour: 22, endHour: 8 }),
    timeZone: () => TZ,
  });
  const sweep = () =>
    runVigilanteOnce(
      {
        db,
        now: () => now,
        agenda: async () => ({
          today: [],
          upcoming: [],
          pending: [],
          notes: [],
          days: 7,
          generatedAt: now,
          counts: { calendar: 0, mail: 0, pending: 0 },
        }),
        send: async (text) => {
          attempts.push(text);
          return accepted;
        },
        arbitro: (aviso) => arbiter.intentar({ ...aviso, carril: 'vigilante' }),
      },
      TZ,
    );
  return {
    db,
    now: () => now,
    advance: (ms = STEP) => {
      now += ms;
    },
    accept: (ok: boolean) => {
      accepted = ok;
    },
    attempts,
    sweep,
  };
}

it('no trata dos descargas diferentes como el mismo aviso y sí respeta el cooldown', async () => {
  const f = fixture();
  const dir = resolve('descargas-de-prueba');
  setDownloadsEnabled(f.db, true);
  expect(
    recordDownload(
      f.db,
      dir,
      {
        kind: 'created',
        path: resolve(dir, 'primero.pdf'),
        bytes: 42,
        at: new Date(f.now()).toISOString(),
      },
      f.now(),
    ),
  ).toBe(true);
  await f.sweep();
  expect(
    recordDownload(
      f.db,
      dir,
      {
        kind: 'created',
        path: resolve(dir, 'segundo.pdf'),
        bytes: 42,
        at: new Date(f.now()).toISOString(),
      },
      f.now(),
    ),
  ).toBe(true);
  f.advance(60_000);
  await f.sweep();
  expect(f.attempts).toHaveLength(1);
  f.advance();
  await f.sweep();
  expect(f.attempts).toHaveLength(2);
  expect(f.attempts[1]).toContain('segundo.pdf');
  expect(f.attempts[1]).not.toContain('primero.pdf');
  f.advance();
  await f.sweep();
  expect(f.attempts).toHaveLength(2);
});

it('avisa de nuevos hallazgos de pantalla y recupera un rechazo explícito sin duplicar la entrega', async () => {
  const f = fixture();
  setScreenEnabled(f.db, true);
  const primer = 'Factura de prueba 10,00 €';
  const segundo = 'Factura de prueba 20,00 €';
  expect(recordScreenFindings(f.db, findScreenFindings([primer]), f.now())).toBe(1);
  await f.sweep();
  f.advance();
  expect(recordScreenFindings(f.db, findScreenFindings([segundo]), f.now())).toBe(1);
  f.accept(false);
  await f.sweep();
  f.accept(true);
  await f.sweep();
  expect(f.attempts).toHaveLength(3);
  expect(f.attempts[1]).toContain(segundo);
  expect(f.attempts[2]).toBe(f.attempts[1]);
  f.advance();
  await f.sweep();
  expect(f.attempts).toHaveLength(3);
});

it('avisa de un cambio de estado posterior del mismo envío', async () => {
  const f = fixture();
  const mail = {
    from: 'notificaciones@correos.es',
    at: f.now(),
    to: [],
    seen: false,
    folder: 'INBOX',
    text: 'Seguimiento: PQ4B6M0712345670128001V',
  };
  expect(
    ingestDeliveries(
      f.db,
      [{ ...mail, id: 'primero', subject: 'Tu paquete PQ4B6M0712345670128001V está en reparto' }],
      f.now(),
    ),
  ).toBe(1);
  await f.sweep();
  expect(f.attempts).toHaveLength(1);
  f.advance();
  expect(
    ingestDeliveries(
      f.db,
      [
        {
          ...mail,
          at: f.now(),
          id: 'segundo',
          subject: 'Tu paquete PQ4B6M0712345670128001V ha sido entregado',
        },
      ],
      f.now(),
    ),
  ).toBe(1);
  await f.sweep();
  expect(f.attempts).toHaveLength(2);
  expect(f.attempts[1]).toContain('entregado');
});

it('separa categorías aunque coincidan sus claves internas', async () => {
  const f = fixture();
  const dir = resolve('descargas-de-prueba');
  const path = resolve(dir, 'prueba.pdf');
  setDownloadsEnabled(f.db, true);
  setScreenEnabled(f.db, true);
  expect(
    recordDownload(
      f.db,
      dir,
      { kind: 'created', path, bytes: 42, at: new Date(f.now()).toISOString() },
      f.now(),
    ),
  ).toBe(true);
  await f.sweep();
  f.advance();
  const snippet = 'Factura de prueba 30,00 €';
  expect(recordScreenFindings(f.db, [{ key: `${path}|42`, snippet }], T0)).toBe(1);
  await f.sweep();
  expect(f.attempts).toHaveLength(2);
  expect(f.attempts[1]).toContain(snippet);
  expect(f.attempts[1]).not.toContain('prueba.pdf');
});
