import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArbitroAvisos } from '../src/arbitro-avisos.js';
import { runDailyBriefingIfDue } from '../src/briefing-daily.js';
import { type BriefingDepsInput, createBriefingDeps } from '../src/daemon/briefing-deps.js';
import { politicaDesdeRespuestas } from '../src/personal/proactividad.js';
import {
  type ArbitroProactividad,
  crearArbitroProactividad,
  ProactividadRunner,
  ProactividadStore,
} from '../src/proactividad.js';

const bases: DatabaseSync[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const db of bases.splice(0)) db.close();
});

function entorno() {
  const db = new DatabaseSync(':memory:');
  bases.push(db);
  let at = Date.UTC(2026, 11, 16, 14); // 15:00 en Madrid
  let veto = false;
  const reloj = {
    db,
    now: () => at,
    timeZone: () => 'Europe/Madrid',
    quiet: () => ({ startHour: 22, endHour: 8 }),
  };
  const global = () =>
    new ArbitroAvisos({
      ...reloj,
      pace: () => 'normal',
      politica: () =>
        politicaDesdeRespuestas(
          veto
            ? [{ preguntaId: 'avisos', categoria: 'proactividad', texto: 'No quiero resúmenes' }]
            : [],
        ),
    });
  const local = () =>
    crearArbitroProactividad({
      ...reloj,
      limits: () => ({ noticesPerDay: 4, cooldownMs: 60_000 }),
    });
  const store = new ProactividadStore(db);
  const config = store.config();
  config.briefings.tarde.enabled = true;
  store.saveConfig(config);
  const send = vi.fn(async () => true);
  const compose = vi.fn(async () => ({ text: 'Una tarea', empty: false }));
  const runner = (arbitro: ArbitroProactividad) =>
    new ProactividadRunner({
      ...reloj,
      store,
      owner: () => 'privado',
      arbitro,
      send,
      composeBriefing: compose,
      composeFeed: async () => ({ ideas: [], text: '', empty: true }),
    });
  return {
    global,
    local,
    store,
    runner,
    send,
    compose,
    avanzar: (minutos: number) => {
      at += minutos * 60_000;
    },
    sinResumenes: (valor: boolean) => {
      veto = valor;
    },
  };
}

const tarde = {
  carril: 'briefing-tarde',
  prioridad: 'alta',
  clave: 'briefing:tarde:2026-12-16',
} as const;

describe('árbitro global + runner de proactividad', () => {
  it.each(['briefing', 'briefing-tarde', 'briefing-noche', 'resumen'])(
    '«no quiero resúmenes» incluye %s aunque use la reserva de alta prioridad',
    (carril) => {
      const h = entorno();
      h.sinResumenes(true);
      const a = h.global();
      expect(a.intentar({ carril, prioridad: 'alta' })).toEqual({
        permitido: false,
        motivo: 'proactividad',
      });
      expect(a.intentar({ carril: 'metas', prioridad: 'alta' }).permitido).toBe(true);
      expect(a.intentar({ carril, prioridad: 'critica' }).permitido).toBe(true);
      expect(a.intentar({ carril, prioridad: 'alta', persona: 'otra' }).permitido).toBe(true);
    },
  );

  it('el resumen de la mañana con veto no consulta fuentes ni entra en reintentos', async () => {
    const h = entorno();
    vi.stubEnv('PA_BRIEFING', '1');
    h.sinResumenes(true);
    const { briefingDeps } = createBriefingDeps({
      proactividadStore: h.store,
      arbitroAvisos: h.global(),
    } as BriefingDepsInput);
    expect(briefingDeps.enabled()).toBe(false);
    expect(await runDailyBriefingIfDue(briefingDeps)).toEqual({ status: 'disabled' });
    h.sinResumenes(false);
    expect(briefingDeps.enabled()).toBe(true);
    vi.stubEnv('PA_BRIEFING', '0');
    expect(briefingDeps.enabled()).toBe(false);
  });

  it('no compone ni gasta un aviso con el veto; al retirarlo entrega una vez', async () => {
    const h = entorno();
    h.sinResumenes(true);
    const a = h.global();
    const runner = h.runner(a);
    expect(await runner.tick()).toEqual([
      { lane: tarde.carril, status: 'blocked', motivo: 'proactividad' },
    ]);
    expect(h.compose).not.toHaveBeenCalled();
    expect(a.resumen24h().usados).toBe(0);
    h.sinResumenes(false);
    expect(await runner.tick()).toEqual([{ lane: tarde.carril, status: 'sent' }]);
    expect(await runner.tick()).toEqual([]);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it.each(['global', 'local'] as const)(
    'una reserva %s en curso no equivale a una entrega',
    async (tipo) => {
      const h = entorno();
      const d = h[tipo]().intentar(tarde);
      if (!d.permitido) throw new Error(d.motivo);
      const runner = h.runner(h[tipo]());
      expect(await runner.tick()).toEqual([
        { lane: tarde.carril, status: 'blocked', motivo: 'duplicado' },
      ]);
      expect(h.store.lastSent(tarde.carril)).toBe(0);
      expect(h.send).not.toHaveBeenCalled();
      d.reserva.liberar();
      expect(await runner.tick()).toEqual([{ lane: tarde.carril, status: 'sent' }]);
      expect(await runner.tick()).toEqual([]);
      expect(h.send).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['global', 'local'] as const)(
    'tras reiniciar, el seguimiento sobrevive a la reserva %s hasta que caduca',
    async (tipo) => {
      const h = entorno();
      h.avanzar(-60);
      const original = h[tipo]();
      const pendiente = h.store.addSeguimiento(
        'documentos',
        Date.UTC(2026, 11, 15, 13),
        Date.UTC(2026, 11, 16, 13),
      );
      if (!pendiente) throw new Error('falta el seguimiento');
      const d = original.intentar({
        carril: 'seguimiento',
        prioridad: 'normal',
        clave: `seguimiento:${pendiente.id}`,
      });
      if (!d.permitido) throw new Error(d.motivo);
      h.avanzar(1);
      const runner = h.runner(h[tipo]());
      expect(await runner.tick()).toEqual([
        { lane: 'seguimiento', status: 'blocked', motivo: 'duplicado' },
      ]);
      h.avanzar(9);
      expect(await runner.tick()).toEqual([{ lane: 'seguimiento', status: 'sent' }]);
      expect(await runner.tick()).toEqual([]);
      expect(h.send).toHaveBeenCalledTimes(1);
    },
  );

  it('un duplicado confirmado sí cierra el día sin volver a componer ni enviar', async () => {
    const h = entorno();
    const d = h.global().intentar(tarde);
    if (!d.permitido) throw new Error(d.motivo);
    d.reserva.confirmar();
    const runner = h.runner(h.global());
    expect(await runner.tick()).toEqual([
      { lane: tarde.carril, status: 'blocked', motivo: 'duplicado' },
    ]);
    expect(h.store.lastSent(tarde.carril)).toBeGreaterThan(0);
    expect(await runner.tick()).toEqual([]);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.compose).not.toHaveBeenCalled();
  });
});
