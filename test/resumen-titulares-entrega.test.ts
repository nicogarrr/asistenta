import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArbitroAvisos } from '../src/arbitro-avisos.js';
import {
  answerBriefingOnDemand,
  composeDailyBriefing,
  runDailyBriefingIfDue,
} from '../src/briefing-daily.js';
import type { TelegramChannel } from '../src/channels/telegram.js';
import { type BriefingDepsInput, createBriefingDeps } from '../src/daemon/briefing-deps.js';
import {
  createProactividadWiring,
  envioProactivoTelegram,
} from '../src/daemon/proactividad-wiring.js';
import { type Tarjeta, TemasStore } from '../src/noticias-temas.js';
import { ProactividadStore } from '../src/proactividad.js';

const bases: DatabaseSync[] = [];
const start = Date.UTC(2026, 11, 17, 7, 5);
const tarjetas: [Tarjeta, Tarjeta] = [
  { tema: 'Gijón', titulo: 'Abre la exposición', url: 'https://example.test/a' },
  { tema: 'Asturias', titulo: 'Nueva ruta costera', url: 'https://example.test/b' },
];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const db of bases.splice(0)) db.close();
});

function entorno(options: { soloTemas?: boolean; silencioHasta?: number } = {}) {
  vi.useFakeTimers({ now: start, toFake: ['Date'] });
  vi.stubEnv('PA_TIMEZONE', 'Europe/Madrid');
  vi.stubEnv('PA_BRIEFING', '1');
  vi.stubEnv('PA_BRIEFING_VOZ', '0');
  const db = new DatabaseSync(':memory:');
  bases.push(db);
  const proactividadStore = new ProactividadStore(db);
  const temasStore = new TemasStore();
  const noticiasDeTemas = vi.fn(async () => tarjetas.filter((t) => !temasStore.seen(t.url)));
  const vistos = () => tarjetas.filter((t) => temasStore.seen(t.url)).map((t) => t.url);
  const send = vi.fn<TelegramChannel['send']>(async () => '934');
  let lastSent = 0;
  const markSent = vi.fn((at: number) => {
    lastSent = at;
  });
  const arbitroAvisos = new ArbitroAvisos({
    db,
    pace: () => 'normal',
    quiet: () => ({ startHour: 22, endHour: options.silencioHasta ?? 8 }),
    timeZone: () => 'Europe/Madrid',
  });
  const { briefingDeps } = createBriefingDeps({
    threadChatKeys: () => ['telegram:test:7'],
    vigilanteOwnerId: 7,
    proactividadStore,
    snapshot: { load: () => '' },
    weeklyState: {
      lastSent: () => lastSent,
      markSent: (_scope: string, at: number) => markSent(at),
    },
    telegram: { account: 'test', send },
    arbitroAvisos,
    temasStore,
    noticiasDeTemas,
    temasResumidor: async () => undefined,
  } as unknown as BriefingDepsInput);
  // Solo adaptadores locales e inyectados. No agenda, correo, tiempo, voz, ni GerarAI reales.
  const speak = vi.fn(async () => {});
  const warn = vi.fn();
  const d = {
    ...briefingDeps,
    agenda: async () => (options.soloTemas ? [] : [{ title: 'Revisión', when: '10:30' }]),
    festivo: undefined,
    mail: undefined,
    weather: undefined,
    routines: undefined,
    reminders: undefined,
    followups: undefined,
    deliveries: undefined,
    dates: undefined,
    goals: undefined,
    watches: undefined,
    gerarai: undefined,
    budgetBrakeLine: undefined,
    cierreMensual: undefined,
    speak,
    warn,
  };
  return {
    d,
    send,
    speak,
    markSent,
    vistos,
    noticiasDeTemas,
    arbitroAvisos,
    temasStore,
    proactividadStore,
    warn,
  };
}

const desconexion = (code: string) => Object.assign(new Error('transporte simulado'), { code });

describe('resumen: solo consume titulares efectivamente entregados', () => {
  it('previsualizar dos veces no consume la sección ni manda nada', async () => {
    const h = entorno();
    expect((await composeDailyBriefing(h.d)).text).toContain('Abre la exposición');
    expect((await composeDailyBriefing(h.d)).text).toContain('Abre la exposición');
    expect(h.vistos()).toEqual([]);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.markSent).not.toHaveBeenCalled();
  });

  it('cuando solo hay titulares, los conserva aunque el resumen automático se omita', async () => {
    const h = entorno({ soloTemas: true });
    expect((await runDailyBriefingIfDue(h.d)).status).toBe('skipped-empty');
    expect(h.send).not.toHaveBeenCalled();
    expect(h.speak).not.toHaveBeenCalled();
    expect(h.vistos()).toEqual([]);
  });

  it('DNS fallido libera la reserva: ambos titulares se mantienen hasta reintentar', async () => {
    const h = entorno();
    h.send.mockRejectedValueOnce(desconexion('ENOTFOUND'));
    expect((await runDailyBriefingIfDue(h.d)).status).toBe('send-failed');
    expect(h.vistos()).toEqual([]);
    expect(h.arbitroAvisos.resumen24h().usados).toBe(0);
    expect(h.speak).not.toHaveBeenCalled();
    vi.setSystemTime(start + 60_000);
    expect((await runDailyBriefingIfDue(h.d)).status).toBe('sent');
    expect(h.send.mock.calls[1]?.[0]).toEqual(h.send.mock.calls[0]?.[0]);
    expect(h.vistos()).toEqual(tarjetas.map((t) => t.url));
    expect(h.speak).toHaveBeenCalledOnce();
  });

  it('el silencio no consume ni envía; se comprueba de nuevo al terminar', async () => {
    const h = entorno({ silencioHasta: 9 });
    expect((await runDailyBriefingIfDue(h.d)).status).toBe('send-failed');
    expect(h.vistos()).toEqual([]);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.markSent).not.toHaveBeenCalled();
    expect(h.speak).not.toHaveBeenCalled();
    vi.setSystemTime(start + 3_600_000);
    expect((await runDailyBriefingIfDue(h.d)).status).toBe('sent');
    expect(h.vistos()).toEqual(tarjetas.map((t) => t.url));
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it.each(['sin id', 'corte ambiguo', 'primer trozo y luego fallo'])(
    '%s cierra el intento sin volver a avisar, ni voz ni consumo',
    async (modo) => {
      const h = entorno();
      h.send.mockImplementationOnce(async (_outbound, onSent) => {
        if (modo === 'sin id') return null;
        if (modo === 'corte ambiguo') throw desconexion('ECONNRESET');
        onSent?.('935');
        throw desconexion('ENOTFOUND');
      });
      expect((await runDailyBriefingIfDue(h.d)).status).toBe('send-unconfirmed');
      expect(h.arbitroAvisos.resumen24h().usados).toBe(1);
      expect(h.vistos()).toEqual([]);
      expect(h.speak).not.toHaveBeenCalled();
      vi.setSystemTime(start + 60_000);
      expect((await runDailyBriefingIfDue(h.d)).status).toBe('not-due');
      expect(h.send).toHaveBeenCalledOnce();
    },
  );

  it('una agenda larga no consume lo recortado ni deja enlaces sueltos', async () => {
    const h = entorno();
    h.d.agenda = async () =>
      Array.from({ length: 24 }, (_, i) => ({
        title: `Reunión ${i} ${'x'.repeat(100)}`,
        when: 'hoy',
      }));
    expect((await runDailyBriefingIfDue(h.d)).status).toBe('sent');
    expect(h.send.mock.calls[0]?.[0].text).not.toContain('Tus temas');
    expect(h.send.mock.calls[0]?.[0].buttons).toBeUndefined();
    expect(h.vistos()).toEqual([]);
  });

  it('si queda visible solo un titular, solo ofrece su enlace y lo consume', async () => {
    const h = entorno();
    h.d.agenda = async () =>
      Array.from({ length: 15 }, () => ({ title: 'X'.repeat(107), when: 'hoy' }));
    expect((await runDailyBriefingIfDue(h.d)).status).toBe('sent');
    const text = h.send.mock.calls[0]?.[0].text;
    expect(text).toContain('- Gijón: Abre la exposición…');
    expect(text).not.toContain('Nueva ruta costera');
    expect(h.vistos()).toEqual([tarjetas[0].url]);
    const links = h.send.mock.calls[0]?.[0].buttons?.filter((b) => b.action.startsWith('url:'));
    expect(links?.map((b) => b.action)).toEqual(['url:https://example.test/a']);
  });

  it('la línea resumida agrupa sus dos fuentes, sin duplicar la marca', async () => {
    const h = entorno();
    h.noticiasDeTemas.mockResolvedValueOnce([
      { ...tarjetas[0], resumen: 'La nueva exposición amplía la programación local' },
      { ...tarjetas[1], tema: 'Gijón' },
    ]);
    const marcar = vi.spyOn(h.temasStore, 'markSeen');
    expect((await runDailyBriefingIfDue(h.d)).status).toBe('sent');
    const aviso = h.send.mock.calls[0]?.[0];
    expect(aviso?.text).toContain('- Gijón: La nueva exposición amplía la programación local');
    expect(aviso?.text).not.toContain('Nueva ruta costera');
    expect(aviso?.buttons?.filter((b) => b.action.startsWith('url:'))).toHaveLength(2);
    expect(marcar).toHaveBeenCalledExactlyOnceWith(tarjetas.map((t) => t.url));
  });

  it('una fuente que llega después del plazo no gasta titulares de la edición ya enviada', async () => {
    const h = entorno();
    let resolver: (cards: Tarjeta[]) => void = () => {};
    h.noticiasDeTemas.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolver = resolve;
        }),
    );
    h.d.sourceTimeoutMs = 5;
    expect((await runDailyBriefingIfDue(h.d)).status).toBe('sent');
    expect(h.send.mock.calls[0]?.[0].text).not.toContain('Tus temas');
    resolver(tarjetas);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.vistos()).toEqual([]);
  });

  it('un fallo del historial tras el acuse no provoca segundo envío ni filtra el enlace', async () => {
    const h = entorno();
    vi.spyOn(h.temasStore, 'markSeen').mockImplementationOnce(() => {
      throw new Error('URL privada https://example.test/privada');
    });
    expect((await runDailyBriefingIfDue(h.d)).status).toBe('sent');
    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.warn.mock.calls)).not.toContain('example.test');
    expect((await runDailyBriefingIfDue(h.d)).status).toBe('not-due');
    expect(h.send).toHaveBeenCalledOnce();
  });

  it('/resumen hoy sin acuse no consume; con acuse no cambia el ritmo automático', async () => {
    const h = entorno({ soloTemas: true });
    const reply = vi.fn<Parameters<typeof answerBriefingOnDemand>[2]>();
    reply.mockResolvedValueOnce(null).mockResolvedValueOnce('936');
    await answerBriefingOnDemand(h.d, '7', reply);
    expect(h.vistos()).toEqual([]);
    expect(h.speak).not.toHaveBeenCalled();
    await answerBriefingOnDemand(h.d, '7', reply);
    expect(h.vistos()).toEqual(tarjetas.map((t) => t.url));
    expect(h.markSent).not.toHaveBeenCalled();
    expect(h.speak).toHaveBeenCalledTimes(1);
  });
});

describe('resúmenes tarde y noche con el mismo acuse del feed', () => {
  it.each([
    { slot: 'tarde', horas: 7, id: '934', status: 'sent' },
    { slot: 'tarde', horas: 7, id: null, status: 'send-unconfirmed' },
    { slot: 'noche', horas: 13, id: '935', status: 'sent' },
    { slot: 'noche', horas: 13, id: null, status: 'send-unconfirmed' },
  ] as const)('$slot con id=$id: $status', async ({ slot, horas, id, status }) => {
    const h = entorno();
    h.send.mockResolvedValueOnce(id);
    vi.setSystemTime(start + horas * 3_600_000);
    const config = h.proactividadStore.config();
    config.briefings.tarde.enabled = slot === 'tarde';
    config.briefings.noche.enabled = slot === 'noche';
    config.briefings.noche.hour = 21;
    h.proactividadStore.saveConfig(config);
    const { runner } = createProactividadWiring({
      store: h.proactividadStore,
      timeZone: () => 'Europe/Madrid',
      owner: () => '7',
      ownerQuiet: () => ({ startHour: 22, endHour: 8 }),
      arbitro: h.arbitroAvisos,
      composeBriefing: () => composeDailyBriefing(h.d),
      send: (chatId, text, buttons) =>
        envioProactivoTelegram((onSent) =>
          h.send({ channel: 'telegram', account: 'test', chatId, text, buttons }, onSent),
        ),
      feed: {
        cards: h.noticiasDeTemas,
        resumir: async (cards) => cards,
        markSeen: (urls) => h.temasStore.markSeen(urls),
      },
      say: async () => null,
      isOwner: () => true,
      warn: h.warn,
      addTask: () => {
        throw new Error('no se pidió una tarea');
      },
    });
    expect(await runner.tick()).toEqual([{ lane: `briefing-${slot}`, status }]);
    expect(h.vistos()).toEqual(id ? tarjetas.map((t) => t.url) : []);
    expect(await runner.tick()).toEqual([]);
    expect(h.send).toHaveBeenCalledOnce();
  });
});
