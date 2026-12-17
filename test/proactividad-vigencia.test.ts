import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArbitroAvisos } from '../src/arbitro-avisos.js';
import { runDailyBriefingIfDue } from '../src/briefing-daily.js';
import { politicaDesdeRespuestas } from '../src/personal/proactividad.js';
import {
  dayKey,
  type FeedEdition,
  type ProactividadConfig,
  ProactividadRunner,
  ProactividadStore,
  SEGUIMIENTO_MAX_AGE_MS,
  SLOT_WINDOW_MS,
} from '../src/proactividad.js';

const DB: DatabaseSync[] = [];
const MADRID = 'Europe/Madrid';
const day = (localHour: number, minute = 0, date = 17) =>
  Date.UTC(2026, 11, date, localHour - 1, minute);

afterEach(() => {
  vi.unstubAllEnvs();
  for (const db of DB.splice(0)) db.close();
});

function barrier<T>() {
  let resolve: (value: T) => void = () => {};
  const wait = new Promise<T>((done) => {
    resolve = done;
  });
  return { wait, resolve };
}

function tarde(at = day(15), edit?: (c: ProactividadConfig) => void) {
  const db = new DatabaseSync(':memory:');
  DB.push(db);
  let now = at;
  let owner: string | null = '7';
  let veto = false;
  let quiet = { startHour: 22, endHour: 8 };
  let zone = MADRID;
  const store = new ProactividadStore(db);
  const config = store.config();
  config.briefings.tarde.enabled = true;
  edit?.(config);
  store.saveConfig(config);
  const editar = (change: (c: ProactividadConfig) => void) => {
    const actual = store.config();
    change(actual);
    store.saveConfig(actual);
  };
  const reloj = {
    now: () => now,
    owner: () => owner,
    timeZone: () => zone,
  };
  const arbitro = new ArbitroAvisos({
    db,
    ...reloj,
    quiet: () => quiet,
    pace: () => 'normal',
    politica: () =>
      politicaDesdeRespuestas(
        veto
          ? [{ preguntaId: 'avisos', categoria: 'proactividad', texto: 'No quiero resúmenes' }]
          : [],
      ),
  });
  const prepared = barrier<void>();
  const resume = barrier<void>();
  const onDelivered = vi.fn();
  const compose = async () => {
    prepared.resolve();
    await resume.wait;
    return { text: 'Una tarea que no debe salir fuera del chat', empty: false, onDelivered };
  };
  const composeFeed = async (): Promise<FeedEdition> => ({
    ...(await compose()),
    ideas: [{ title: 'Tarea de prueba', action: 'tarea', detail: 'solo fixture' }],
  });
  const send = vi.fn(async (_id: string, _text: string) => true);
  const runner = new ProactividadRunner({
    ...reloj,
    store,
    arbitro,
    send,
    composeBriefing: compose,
    composeFeed,
  });
  return {
    store,
    runner,
    arbitro,
    prepared,
    resume,
    send,
    onDelivered,
    editar,
    reloj,
    setOwner: (id: string | null) => {
      owner = id;
    },
    setNow: (value: number) => {
      now = value;
    },
    setQuiet: (value: typeof quiet) => {
      quiet = value;
    },
    setVeto: () => {
      veto = true;
    },
    setZone: (value: string) => {
      zone = value;
    },
  };
}

describe('un proactivo pendiente de composición vuelve a comprobar alcance y vigencia', () => {
  it.each([null, '8'])('el destinatario ya no es el que se autorizó (%s)', async (nuevo) => {
    const h = tarde();
    const tick = h.runner.tick();
    await h.prepared.wait;
    h.setOwner(nuevo);
    h.resume.resolve();
    expect(await tick).toEqual([{ lane: 'briefing-tarde', status: 'stale' }]);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.onDelivered).not.toHaveBeenCalled();
    expect(h.store.lastSent('briefing-tarde')).toBe(0);
    expect(h.arbitro.resumen24h().usados).toBe(0);
  });

  it.each(['vence', 'apagado', 'reprogramado', 'cambia zona', 'otro día'] as const)(
    'la edición no sale si cambia la vigencia (%s)',
    async (modo) => {
      const h = tarde(modo === 'vence' ? day(15) + SLOT_WINDOW_MS - 1 : day(15, 5));
      const tick = h.runner.tick();
      await h.prepared.wait;
      if (modo === 'vence') h.setNow(day(15) + SLOT_WINDOW_MS + 1);
      if (modo === 'apagado')
        h.editar((c) => {
          c.briefings.tarde.enabled = false;
        });
      if (modo === 'reprogramado')
        h.editar((c) => {
          c.briefings.tarde.minute = 3;
        });
      if (modo === 'cambia zona') h.setZone('Europe/Lisbon');
      if (modo === 'otro día') h.setNow(day(15, 5, 18));
      h.resume.resolve();
      expect(await tick).toEqual([{ lane: 'briefing-tarde', status: 'stale' }]);
      expect(h.send).not.toHaveBeenCalled();
      expect(h.store.lastSent('briefing-tarde')).toBe(0);
      expect(h.arbitro.resumen24h().usados).toBe(0);
    },
  );

  it('el silencio empieza durante la consulta; se reintenta al terminar si aún toca', async () => {
    const h = tarde(day(21, 59), (c) => {
      c.briefings.tarde.hour = 21;
    });
    const tick = h.runner.tick();
    await h.prepared.wait;
    h.setNow(day(22, 1));
    h.resume.resolve();
    expect(await tick).toEqual([{ lane: 'briefing-tarde', status: 'blocked', motivo: 'silencio' }]);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.arbitro.resumen24h().usados).toBe(0);
    expect(h.store.lastSent('briefing-tarde')).toBe(0);
    h.setQuiet({ startHour: 23, endHour: 8 });
    expect(await h.runner.tick()).toEqual([{ lane: 'briefing-tarde', status: 'sent' }]);
    expect(await h.runner.tick()).toEqual([]);
    expect(h.send).toHaveBeenCalledExactlyOnceWith(
      '7',
      expect.stringContaining('Una tarea'),
      undefined,
    );
    expect(h.arbitro.resumen24h().usados).toBe(1);
  });

  it('respeta «no quiero resúmenes» guardado después de la primera reserva', async () => {
    const h = tarde();
    const tick = h.runner.tick();
    await h.prepared.wait;
    h.setVeto();
    h.resume.resolve();
    expect(await tick).toEqual([
      { lane: 'briefing-tarde', status: 'blocked', motivo: 'proactividad' },
    ]);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.arbitro.resumen24h().usados).toBe(0);
  });

  it.each(['apagado', 'nuevo criterio'] as const)(
    'un feed con %s antes de salir no envía ni guarda botones',
    async (modo) => {
      const h = tarde(day(18, 5), (c) => {
        c.briefings.tarde.enabled = false;
        c.feed.enabled = true;
      });
      const tick = h.runner.tick();
      await h.prepared.wait;
      h.editar((c) => {
        if (modo === 'apagado') c.feed.enabled = false;
        else c.feed.prompt = 'Nuevo criterio para la siguiente edición';
      });
      h.resume.resolve();
      expect(await tick).toEqual([{ lane: 'feed', status: 'stale' }]);
      expect(h.store.idea(1)).toBeNull();
      expect(h.send).not.toHaveBeenCalled();
      expect(h.onDelivered).not.toHaveBeenCalled();
    },
  );

  it('una reserva caducada durante la preparación no borra el envío que hizo otra instancia', async () => {
    const h = tarde();
    const tick = h.runner.tick();
    await h.prepared.wait;
    h.setNow(day(15, 11));
    const otra = h.arbitro.intentar({
      carril: 'briefing-tarde',
      prioridad: 'alta',
      clave: `briefing:tarde:${dayKey(day(15), MADRID)}`,
    });
    if (!otra.permitido) throw new Error('la primera reserva debía haber caducado');
    otra.reserva.confirmar();
    h.resume.resolve();
    expect(await tick).toEqual([
      { lane: 'briefing-tarde', status: 'blocked', motivo: 'duplicado' },
    ]);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.arbitro.resumen24h().usados).toBe(1);
  });

  it.each(['cancelado', 'caducado'] as const)(
    'no pregunta el seguimiento %s mientras espera',
    async (modo) => {
      const start = day(15);
      const h = tarde(start, (c) => {
        c.briefings.tarde.enabled = false;
      });
      const due = modo === 'caducado' ? start - SEGUIMIENTO_MAX_AGE_MS : start;
      h.store.addSeguimiento('revisar la llave', due - 10_000, due);
      const intentar = h.arbitro.intentar.bind(h.arbitro);
      let enEspera = false;
      vi.spyOn(h.arbitro, 'intentar').mockImplementation((aviso) => {
        const d = intentar(aviso);
        if (d.permitido && aviso.carril === 'seguimiento' && !enEspera) {
          enEspera = true;
          // Ya eligió y reservó el seguimiento. Cambia mientras espera la composición.
          queueMicrotask(() => {
            if (modo === 'cancelado') h.runner.ownerWrote();
            if (modo === 'caducado') h.setNow(start + 1);
          });
        }
        return d;
      });
      expect(await h.runner.tick()).toEqual([{ lane: 'seguimiento', status: 'stale' }]);
      expect(enEspera).toBe(true);
      expect(h.send).not.toHaveBeenCalled();
      expect(h.arbitro.resumen24h().usados).toBe(0);
    },
  );

  it('un acuse después de medianoche no marca como enviada la edición de mañana', async () => {
    const h = tarde(day(23, 58), (c) => {
      c.briefings.tarde.hour = 23;
    });
    h.setQuiet({ startHour: 0, endHour: 0 });
    const enCanal = barrier<void>();
    const acuse = barrier<boolean>();
    h.send.mockImplementationOnce(async () => {
      enCanal.resolve();
      return acuse.wait;
    });
    const tick = h.runner.tick();
    h.resume.resolve();
    await enCanal.wait;
    h.setNow(day(0, 1, 18));
    acuse.resolve(true);
    expect(await tick).toEqual([{ lane: 'briefing-tarde', status: 'sent' }]);
    expect(dayKey(h.store.lastSent('briefing-tarde'), MADRID)).toBe('2026-12-17');
    h.setNow(day(23, 0, 18));
    expect(await h.runner.tick()).toEqual([{ lane: 'briefing-tarde', status: 'sent' }]);
    expect(h.send).toHaveBeenCalledTimes(2);
  });
});

describe('el resumen de la mañana revalida su edición antes de invocar el canal', () => {
  it.each(['cierre', 'otro día', 'encendido', 'destinatario', 'hora', 'ya enviado'] as const)(
    'descarta lo preparado si cambia %s mientras espera a la agenda',
    async (cambio) => {
      vi.stubEnv('PA_TIMEZONE', MADRID);
      let now = cambio === 'cierre' ? day(11, 59) : day(8, 5);
      let owner: string | null = '7';
      let enabled = true;
      let hour = 8;
      let ultimaEntrega = 0;
      const agenda = barrier<Array<{ title: string; when: string }>>();
      const send = vi.fn(async () => true);
      const markSent = vi.fn();
      const lastSent = () => ultimaEntrega;
      const tick = runDailyBriefingIfDue({
        enabled: () => enabled,
        now: () => new Date(now),
        owner: () => owner,
        get hour() {
          return hour;
        },
        lastSent,
        markSent,
        send,
        agenda: () => agenda.wait,
      });
      if (cambio === 'cierre') now = day(12, 0);
      if (cambio === 'otro día') now = day(8, 6, 18);
      if (cambio === 'encendido') enabled = false;
      if (cambio === 'destinatario') owner = '8';
      if (cambio === 'hora') hour = 9;
      if (cambio === 'ya enviado') ultimaEntrega = now;
      agenda.resolve([{ title: 'Revisión', when: '10:30' }]);
      expect((await tick).status).toBe('stale');
      expect(send).not.toHaveBeenCalled();
      expect(markSent).not.toHaveBeenCalled();
    },
  );
});
