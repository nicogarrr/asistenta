import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnifiedAgenda } from '../../src/agenda/unified.js';
import type { MailSource } from '../../src/ahorro/escaner.js';
import { listSubscriptions, setSubscriptionState } from '../../src/ahorro/registro.js';
import type { MailMessage } from '../../src/mail/types.js';
import { pendientesAhorro } from '../../src/vigilante.js';

vi.mock('../src/log.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { runVigilanteOnce } = await import('../../src/vigilante.js');

const TZ = 'Europe/Madrid';
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5);
const NOW = T0 + 100 * DAY;

const emptyAgenda = (now: number): UnifiedAgenda => ({
  today: [],
  upcoming: [],
  pending: [],
  generatedAt: now,
  days: 7,
  counts: { calendar: 0, mail: 0, pending: 0 },
  notes: [],
});

/** Recibo con periodo declarado: un solo cargo ya es suscripción (historial sembrado). */
const recSub = (
  n: number,
  from = 'Netflix <info@mailer.netflix.com>',
  cents = '12,99',
  at = T0 + n * 30 * DAY,
): MailMessage => ({
  id: `${from}-${n}`,
  from,
  to: ['yo@example.com'],
  subject: 'Recibo de tu suscripción',
  text: `Te hemos cobrado ${cents} € de tu suscripción mensual.`,
  at,
  seen: true,
  folder: 'INBOX',
});

/**
 * Cargo neutro (sin palabra de suscripción ni periodo, con tarjeta): uno solo no
 * es suscripción; dos iguales a 30 días sí. Así aparece como nueva en la 2ª pasada.
 */
const recNeutro = (n: number, merchant: string, cents = '8,99', at: number): MailMessage => ({
  id: `${merchant}-${n}`,
  from: `X <a@${merchant}>`,
  to: ['yo@example.com'],
  subject: 'Recibo',
  text: `Te hemos cobrado ${cents} € con tu tarjeta terminada en 1234.`,
  at,
  seen: true,
  folder: 'INBOX',
});

/** Lector de mentira: devuelve lo que haya con `at >= since` (null = todo). */
function source(all: MailMessage[]): MailSource {
  return {
    async fetchSince(since) {
      return all.filter((m) => since === null || m.at >= since);
    },
  };
}

describe('vigilante: carril de ahorro', () => {
  let db: DatabaseSync;
  let sent: string[];
  let sendOk: boolean;
  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    sent = [];
    sendOk = true;
  });

  const sweep = (
    now: number,
    mail: MailMessage[],
    quiet?: { startHour: number; endHour: number },
  ) =>
    runVigilanteOnce(
      {
        db,
        agenda: async () => emptyAgenda(now),
        send: async (text) => {
          sent.push(text);
          return sendOk;
        },
        now: () => now,
        ahorroMail: source(mail),
        ...(quiet ? { quiet } : {}),
      },
      TZ,
    );

  it('la primera pasada siembra y no propone nada; la segunda propone la suscripción nueva una sola vez', async () => {
    await sweep(NOW, [
      recSub(0),
      recSub(1),
      recSub(2),
      recNeutro(0, 'hbo.com', '8,99', NOW - 30 * DAY),
    ]);
    expect(sent).toEqual([]);
    expect(listSubscriptions(db).map((s) => s.merchant)).toEqual(['netflix.com']);

    await sweep(NOW + DAY, [recNeutro(1, 'hbo.com', '8,99', NOW + DAY)]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('hbo.com');
    expect(sent[0]).toContain('8,99 €');
    expect(sent[0]).toContain('No voy a cancelar nada');
    expect(sent[0]).not.toContain('netflix.com');
    expect(listSubscriptions(db).find((s) => s.merchant === 'hbo.com')?.state).toBe('propuesta');

    await sweep(NOW + 2 * DAY, []);
    expect(sent).toHaveLength(1);
  });

  it('si el envío falla, la propuesta queda pendiente y sale en el próximo barrido', async () => {
    await sweep(NOW, [
      recSub(0),
      recSub(1),
      recSub(2),
      recNeutro(0, 'hbo.com', '8,99', NOW - 30 * DAY),
    ]);
    sendOk = false;
    await sweep(NOW + DAY, [recNeutro(1, 'hbo.com', '8,99', NOW + DAY)]);
    expect(sent).toHaveLength(1);
    expect(listSubscriptions(db).find((s) => s.merchant === 'hbo.com')?.state).toBe('vista');
    expect(pendientesAhorro(db)).toEqual(['hbo.com']);

    sendOk = true;
    await sweep(NOW + 2 * DAY, []);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('hbo.com');
    expect(listSubscriptions(db).find((s) => s.merchant === 'hbo.com')?.state).toBe('propuesta');
    expect(pendientesAhorro(db)).toEqual([]);
  });

  it('en horas de silencio no se propone, y sale al terminar', async () => {
    await sweep(NOW, [
      recSub(0),
      recSub(1),
      recSub(2),
      recNeutro(0, 'hbo.com', '8,99', NOW - 30 * DAY),
    ]);
    // 23:00 local: silencio (22-08).
    const noche = Date.UTC(2026, 3, 15, 21, 0);
    await sweep(noche, [recNeutro(1, 'hbo.com', '8,99', noche)], {
      startHour: 22,
      endHour: 8,
    });
    expect(sent).toEqual([]);
    expect(pendientesAhorro(db)).toEqual(['hbo.com']);

    const manana = noche + 12 * 3_600_000;
    await sweep(manana, []);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('hbo.com');
  });

  it('una suscripción descartada por el dueño no se vuelve a proponer', async () => {
    await sweep(NOW, [
      recSub(0),
      recSub(1),
      recSub(2),
      recNeutro(0, 'hbo.com', '8,99', NOW - 30 * DAY),
    ]);
    sendOk = false;
    await sweep(NOW + DAY, [recNeutro(1, 'hbo.com', '8,99', NOW + DAY)]);
    expect(sent).toHaveLength(1);
    expect(pendientesAhorro(db)).toEqual(['hbo.com']);
    setSubscriptionState(db, 'hbo.com', 'descartada');

    sendOk = true;
    await sweep(NOW + 2 * DAY, []);
    expect(sent).toHaveLength(1);
    expect(pendientesAhorro(db)).toEqual([]);
  });

  it('con más de 3 nuevas, propone 3 y deja el resto para el próximo barrido', async () => {
    const merchants = ['a.com', 'b.com', 'c.com', 'd.com'];
    const seed = merchants.map((m) => recNeutro(0, m, '9,99', NOW - 30 * DAY));
    const fresh = merchants.map((m) => recNeutro(1, m, '9,99', NOW + DAY));
    await sweep(NOW, seed);
    expect(sent).toEqual([]);
    await sweep(NOW + DAY, fresh);
    expect(sent).toHaveLength(1);
    const propuestas = merchants.filter((m) => sent[0]?.includes(m));
    expect(propuestas).toHaveLength(3);
    expect(pendientesAhorro(db)).toHaveLength(1);
    await sweep(NOW + 2 * DAY, []);
    expect(sent).toHaveLength(2);
    expect(pendientesAhorro(db)).toEqual([]);
  });

  it('con el escaneo apagado (PA_AHORRO_ESCANEO) no escanea ni propone nada', async () => {
    const hbo1 = recNeutro(0, 'hbo.com', '8,99', NOW - 30 * DAY);
    await sweep(NOW, [recSub(0), recSub(1), recSub(2), hbo1]);
    expect(sent).toEqual([]);
    const r = await runVigilanteOnce(
      {
        db,
        agenda: async () => emptyAgenda(NOW + DAY),
        send: async (text) => {
          sent.push(text);
          return true;
        },
        now: () => NOW + DAY,
        ahorroMail: source([recNeutro(1, 'hbo.com', '8,99', NOW + DAY)]),
        ahorroEnabled: () => false,
      },
      TZ,
    );
    expect(r).toEqual({ seen: 0, fresh: 0, notified: 0 });
    expect(sent).toEqual([]);
    expect(listSubscriptions(db).map((s) => s.merchant)).toEqual(['netflix.com']);
  });

  it('sin lector de ahorro no escanea ni propone nada', async () => {
    const r = await runVigilanteOnce(
      {
        db,
        agenda: async () => emptyAgenda(NOW),
        send: async (text) => {
          sent.push(text);
          return true;
        },
        now: () => NOW,
      },
      TZ,
    );
    expect(r).toEqual({ seen: 0, fresh: 0, notified: 0 });
    expect(sent).toEqual([]);
    expect(listSubscriptions(db)).toEqual([]);
  });
});
