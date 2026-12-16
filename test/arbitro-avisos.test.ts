import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import type { AgendaItem, UnifiedAgenda } from '../src/agenda/unified.js';
import { ArbitroAvisos, PRESUPUESTO_AVISOS } from '../src/arbitro-avisos.js';
import type { Pace } from '../src/notice-pace.js';
import { AttentionQueue } from '../src/ojo-events.js';
import { runVigilanteOnce } from '../src/vigilante.js';

const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs.splice(0)) d.close();
});

// 2026-10-18 10:00 UTC = 12:00 en Madrid (fuera de silencio 22-8).
const T0 = Date.UTC(2026, 9, 18, 10);
const HOUR = 3_600_000;

function mk(pace: Pace = 'normal') {
  const db = new DatabaseSync(':memory:');
  dbs.push(db);
  let now = T0;
  const arbitro = new ArbitroAvisos({
    db,
    now: () => now,
    pace: () => pace,
    quiet: () => ({ startHour: 22, endHour: 8 }),
    timeZone: () => 'Europe/Madrid',
  });
  return {
    arbitro,
    db,
    avanzar: (ms: number) => {
      now += ms;
    },
    fijar: (t: number) => {
      now = t;
    },
  };
}

function enviar(
  arbitro: ArbitroAvisos,
  carril: string,
  prioridad: 'critica' | 'alta' | 'normal' | 'baja',
  clave?: string,
) {
  const d = arbitro.intentar({ carril, prioridad, clave });
  if (d.permitido) d.reserva.confirmar();
  return d;
}

it('día malo: el total entre carriles no pasa del presupuesto aunque cada carril respete el suyo', () => {
  const { arbitro, avanzar } = mk();
  const carriles = ['vigilante', 'ojo', 'briefing', 'watch', 'metas', 'ahorro'];
  let enviados = 0;
  for (let ronda = 0; ronda < 6; ronda++) {
    for (const carril of carriles) {
      avanzar(11 * 60_000); // fuera del cooldown global
      if (enviar(arbitro, carril, 'normal').permitido) enviados++;
    }
  }
  // Sin árbitro serían 36 avisos «correctos»; con él, lo normal se para en
  // presupuesto menos la reserva de alta (12 - 3 = 9).
  expect(enviados).toBe(PRESUPUESTO_AVISOS.normal - 3);
  expect(arbitro.resumen24h().usados).toBe(enviados);
});

it('la reserva de alta: lo normal no deja sin sitio al briefing ni a las metas', () => {
  const { arbitro, avanzar } = mk();
  for (let i = 0; i < 9; i++) {
    avanzar(11 * 60_000);
    expect(enviar(arbitro, 'ojo', 'normal').permitido).toBe(true);
  }
  avanzar(11 * 60_000);
  expect(enviar(arbitro, 'vigilante', 'normal')).toEqual({
    permitido: false,
    motivo: 'presupuesto',
  });
  expect(enviar(arbitro, 'briefing', 'alta').permitido).toBe(true);
  expect(enviar(arbitro, 'metas', 'alta').permitido).toBe(true);
  expect(enviar(arbitro, 'metas', 'alta').permitido).toBe(true);
  // Agotado también el presupuesto entero, alta espera; crítica no.
  expect(enviar(arbitro, 'briefing', 'alta')).toEqual({
    permitido: false,
    motivo: 'presupuesto',
  });
  expect(enviar(arbitro, 'vigilante', 'critica').permitido).toBe(true);
});

it('cooldown global: dos carriles no escriben a la vez; alta y crítica se lo saltan', () => {
  const { arbitro, avanzar } = mk();
  expect(enviar(arbitro, 'vigilante', 'normal').permitido).toBe(true);
  avanzar(60_000);
  expect(enviar(arbitro, 'ojo', 'normal')).toEqual({ permitido: false, motivo: 'cooldown' });
  expect(enviar(arbitro, 'briefing', 'alta').permitido).toBe(true);
  expect(enviar(arbitro, 'vigilante', 'critica').permitido).toBe(true);
  avanzar(11 * 60_000);
  expect(enviar(arbitro, 'ojo', 'normal').permitido).toBe(true);
});

it('silencio: lo no crítico espera y lo crítico sale; el carril que ya filtró puede declararlo', () => {
  const { arbitro, fijar } = mk();
  fijar(Date.UTC(2026, 9, 18, 1)); // 03:00 en Madrid
  expect(enviar(arbitro, 'ojo', 'normal')).toEqual({ permitido: false, motivo: 'silencio' });
  expect(enviar(arbitro, 'briefing', 'alta')).toEqual({ permitido: false, motivo: 'silencio' });
  expect(enviar(arbitro, 'vigilante', 'critica').permitido).toBe(true);
  // El vigilante ya aplicó su silencio (solo crítico de noche): no se le re-aplica.
  const d = arbitro.intentar({
    carril: 'vigilante',
    prioridad: 'critica',
    respetarSilencio: false,
  });
  expect(d.permitido).toBe(true);
});

it('dedup entre carriles: la misma clave no sale dos veces la mande quien la mande', () => {
  const { arbitro, avanzar } = mk();
  expect(enviar(arbitro, 'vigilante', 'normal', 'pago:luz:2026-10').permitido).toBe(true);
  avanzar(11 * 60_000);
  expect(enviar(arbitro, 'ojo', 'normal', 'pago:luz:2026-10')).toEqual({
    permitido: false,
    motivo: 'duplicado',
  });
  expect(
    arbitro.registrar({ carril: 'watch', prioridad: 'normal', clave: 'pago:luz:2026-10' }),
  ).toBe(false);
  // Pasada la ventana de dedup (7 días) la clave puede volver a salir.
  avanzar(7 * 24 * HOUR);
  expect(enviar(arbitro, 'ojo', 'normal', 'pago:luz:2026-10').permitido).toBe(true);
});

it('liberar devuelve presupuesto y clave: un envío fallido no bloquea el reintento', () => {
  const { arbitro } = mk('minimo');
  const d = arbitro.intentar({ carril: 'vigilante', prioridad: 'normal', clave: 'x' });
  expect(d.permitido).toBe(true);
  if (d.permitido) d.reserva.liberar();
  expect(arbitro.resumen24h().usados).toBe(0);
  expect(enviar(arbitro, 'vigilante', 'normal', 'x').permitido).toBe(true);
});

it('una reserva abandonada caduca y no bloquea para siempre', () => {
  const { arbitro, avanzar } = mk();
  const d = arbitro.intentar({ carril: 'ojo', prioridad: 'normal', clave: 'y' });
  expect(d.permitido).toBe(true); // nunca se confirma ni se libera (proceso muerto)
  avanzar(11 * 60_000);
  expect(enviar(arbitro, 'vigilante', 'normal', 'y').permitido).toBe(true);
});

it('registrar no bloquea al carril pedido por el dueño pero cuenta para los demás', () => {
  const { arbitro, avanzar } = mk('minimo'); // presupuesto 3, tope normal 2
  for (let i = 0; i < 3; i++) {
    expect(arbitro.registrar({ carril: 'latido', prioridad: 'alta' })).toBe(true);
  }
  avanzar(3 * HOUR);
  expect(enviar(arbitro, 'ojo', 'normal')).toEqual({ permitido: false, motivo: 'presupuesto' });
  expect(arbitro.resumen24h().porCarril).toEqual({ latido: 3 });
});

it('el resumen cuenta solo los carriles de la persona, también en filas antiguas', () => {
  const { arbitro, db } = mk();
  arbitro.registrar({ carril: 'latido', prioridad: 'alta' });
  db.exec("UPDATE arbitro_avisos SET persona=NULL WHERE carril='latido'");
  arbitro.registrar({ carril: 'ojo', prioridad: 'normal', persona: 'Ana' });
  arbitro.registrar({ carril: 'agenda', prioridad: 'critica', persona: 'Ana' });
  expect(arbitro.resumen24h()).toMatchObject({ usados: 1, porCarril: { latido: 1 } });
  expect(arbitro.resumen24h().porCarril).toEqual({ latido: 1 });
  expect(arbitro.resumen24h(' Ana ').porCarril).toEqual({ ojo: 1, agenda: 1 });
  expect(arbitro.resumen24h('Ana').usados).toBe(1);
  expect(arbitro.resumen24h('Luis').porCarril).toEqual({});
});

it('los límites de reserva, presupuesto y deduplicación se liberan al cumplirse el plazo', () => {
  const { arbitro, avanzar, fijar } = mk();
  const intento = { carril: 'ojo', prioridad: 'alta', clave: 'evento' } as const;
  expect(arbitro.intentar(intento).permitido).toBe(true);
  avanzar(10 * 60_000);
  expect(arbitro.registrar(intento)).toBe(true);
  avanzar(24 * HOUR);
  expect(arbitro.resumen24h().usados).toBe(0);
  expect(arbitro.resumen24h().porCarril).toEqual({});
  fijar(T0 + 10 * 60_000 + 7 * 24 * HOUR);
  expect(arbitro.registrar(intento)).toBe(true);
});

it('el ritmo minimo aprieta presupuesto y cooldown globales', () => {
  const { arbitro, avanzar } = mk('minimo');
  expect(enviar(arbitro, 'vigilante', 'normal').permitido).toBe(true);
  avanzar(30 * 60_000); // en normal ya habría pasado el cooldown; en minimo no
  expect(enviar(arbitro, 'ojo', 'normal')).toEqual({ permitido: false, motivo: 'cooldown' });
  avanzar(2 * HOUR);
  expect(enviar(arbitro, 'ojo', 'normal').permitido).toBe(true);
  avanzar(2 * HOUR);
  expect(enviar(arbitro, 'ojo', 'normal')).toEqual({ permitido: false, motivo: 'presupuesto' });
});

it('la ventana de 24 h rueda: ayer no cuenta contra hoy', () => {
  const { arbitro, avanzar } = mk('minimo');
  enviar(arbitro, 'vigilante', 'alta');
  enviar(arbitro, 'briefing', 'alta');
  enviar(arbitro, 'metas', 'alta');
  expect(enviar(arbitro, 'metas', 'alta').permitido).toBe(false);
  avanzar(24 * HOUR + 60_000);
  expect(enviar(arbitro, 'metas', 'alta').permitido).toBe(true);
});

it('vigilante cableado: con el presupuesto agotado el digest espera sin marcarse y sale después', async () => {
  const { arbitro, db, avanzar } = mk('minimo');
  // Otros carriles agotan el presupuesto (3) antes del barrido.
  for (let i = 0; i < 3; i++) arbitro.registrar({ carril: 'latido', prioridad: 'alta' });
  const item: AgendaItem = {
    title: 'Reunión con gestoría',
    at: T0 + 30 * HOUR,
    kind: 'meeting',
    where: 'calendario',
    timed: true,
  };
  const agenda: UnifiedAgenda = {
    today: [],
    upcoming: [item],
    pending: [],
    generatedAt: T0,
    days: 7,
    counts: { calendar: 1, mail: 0, pending: 0 },
    notes: [],
  };
  const sent: string[] = [];
  let now = T0;
  const deps = {
    db,
    agenda: async () => agenda,
    send: async (t: string) => {
      sent.push(t);
      return true;
    },
    now: () => now,
    arbitro: ({
      prioridad,
      clave,
    }: {
      prioridad: 'critica' | 'alta' | 'normal' | 'baja';
      clave: string;
    }) => arbitro.intentar({ carril: 'vigilante', prioridad, clave, respetarSilencio: false }),
  };
  const aplazado = await runVigilanteOnce(deps, 'Europe/Madrid');
  expect(aplazado.notified).toBe(0);
  expect(sent).toHaveLength(0);
  // Rueda la ventana de 24 h: el mismo hallazgo sale (no se marcó como visto).
  avanzar(24 * HOUR + 60_000);
  now = T0 + 24 * HOUR + 60_000;
  const enviado = await runVigilanteOnce(deps, 'Europe/Madrid');
  expect(enviado.notified).toBeGreaterThan(0);
  expect(sent).toHaveLength(1);
});

it('ojo cableado: si el árbitro no permite, no se gasta modelo y el evento queda pendiente', async () => {
  const { arbitro, db } = mk('minimo');
  for (let i = 0; i < 3; i++) arbitro.registrar({ carril: 'briefing', prioridad: 'alta' });
  let judgeCalls = 0;
  const sent: string[] = [];
  const q = new AttentionQueue({
    db,
    now: () => T0,
    timeZone: 'Europe/Madrid',
    enabled: () => true,
    judge: async () => {
      judgeCalls++;
      return JSON.stringify({ relevant: true, score: 0.95, evidence: 'Pedido duplicado' });
    },
    send: async (t) => {
      sent.push(t);
      return true;
    },
    arbitro: (clave) =>
      arbitro.intentar({ carril: 'ojo', prioridad: 'normal', clave: `ojo:${clave}` }),
  });
  await q.offer([
    { source: 'mail', id: 'm1', text: 'Pedido duplicado confirmado en el recibo', at: T0 },
  ]);
  expect(judgeCalls).toBe(0);
  expect(sent).toHaveLength(0);
  const row = db.prepare('SELECT state FROM attention_events').get() as { state: string };
  expect(row.state).toBe('pending');
});

it('un aviso previo no oculta una escalada crítica, pero dos críticas sí se deduplican', () => {
  const { arbitro } = mk();
  expect(enviar(arbitro, 'agenda', 'normal', 'plazo').permitido).toBe(true);
  expect(enviar(arbitro, 'ojo', 'critica', 'plazo').permitido).toBe(true);
  expect(arbitro.registrar({ carril: 'watch', prioridad: 'critica', clave: 'plazo' })).toBe(false);
});
it('el resumen por carril solo cuenta avisos de su destinatario', () => {
  const { arbitro } = mk();
  arbitro.registrar({ carril: 'watch', prioridad: 'normal', persona: 'otra' });
  expect(arbitro.resumen24h().porCarril).toEqual({});
  expect(arbitro.resumen24h('otra').porCarril).toEqual({ watch: 1 });
});

it('el presupuesto mostrado respeta el máximo personal sin aplicarlo a otras personas', () => {
  const { db } = mk();
  const arbitro = new ArbitroAvisos({
    db,
    now: () => T0,
    pace: () => 'normal',
    quiet: () => ({ startHour: 22, endHour: 8 }),
    timeZone: () => 'Europe/Madrid',
    politica: () => ({
      nivel: null,
      soloUrgente: false,
      sinResumenes: false,
      silencio: null,
      presupuestoMax: 2,
      cooldownMinMs: null,
    }),
  });
  expect(arbitro.resumen24h().presupuesto).toBe(2);
  expect(arbitro.resumen24h('otra').presupuesto).toBe(PRESUPUESTO_AVISOS.normal);
});
