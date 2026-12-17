import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArbitroAvisos } from '../src/arbitro-avisos.js';
import {
  createProactividadWiring,
  envioProactivoTelegram,
  type ProactividadWiringDeps,
} from '../src/daemon/proactividad-wiring.js';
import { TemasStore } from '../src/noticias-temas.js';
import { ProactividadStore } from '../src/proactividad.js';

const dbs: DatabaseSync[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const db of dbs.splice(0)) db.close();
});

const entrada = {
  channel: 'telegram',
  account: 'prueba',
  chatId: '7',
  userId: '7',
  authorised: true,
  messageId: '500',
  receivedAt: '2026-12-16T17:00:00Z',
  text: '/feed',
};

const titulares = Array.from({ length: 6 }, (_, i) => ({
  tema: `Grupo ${Math.floor(i / 2)}`,
  titulo: `Noticia ${i}`,
  url: `https://example.test/${i}`,
}));

function entorno() {
  vi.useFakeTimers({ now: Date.parse(entrada.receivedAt) });
  const db = new DatabaseSync(':memory:');
  dbs.push(db);
  const store = new ProactividadStore(db);
  const config = store.config();
  config.feed.enabled = true;
  config.feed.prompt = 'chocolate';
  store.saveConfig(config);
  const timeZone = () => 'Europe/Madrid';
  const ownerQuiet = () => ({ startHour: 22, endHour: 8 });
  const arbitro = new ArbitroAvisos({ db, pace: () => 'normal', quiet: ownerQuiet, timeZone });
  const temas = new TemasStore();
  const vistos = () => titulares.filter((t) => temas.seen(t.url)).map((t) => t.titulo);
  const cards = vi.fn(async () => titulares.filter((t) => !temas.seen(t.url)));
  const marcar = vi.fn((urls: string[]) => temas.markSeen(urls));
  const send = vi.fn<ProactividadWiringDeps['send']>(async () => true);
  const say = vi.fn<ProactividadWiringDeps['say']>(async () => '501');
  const warn = vi.fn();
  const feed: ProactividadWiringDeps['feed'] = {
    cards,
    resumir: async (t) => t,
    markSeen: marcar,
    tasks: () => [{ title: 'Revisar la bici', late: true }],
  };
  const { runner, cmdFeed } = createProactividadWiring({
    store,
    ownerQuiet,
    timeZone,
    arbitro,
    send,
    say,
    warn,
    feed,
    owner: () => '7',
    isOwner: (i) => i.chatId === '7',
    addTask: () => {
      throw new Error('no se pidió crear ninguna tarea');
    },
    composeBriefing: async () => ({ text: '', empty: true }),
  });
  return { runner, cmdFeed, store, arbitro, feed, vistos, cards, marcar, send, say, warn };
}

describe('el feed consume únicamente las noticias que llegan', () => {
  it('el envío fallido permite recuperar los mismos titulares dentro de la ventana', async () => {
    const h = entorno();
    h.send.mockResolvedValueOnce(false);
    expect(await h.runner.tick()).toEqual([{ lane: 'feed', status: 'send-failed' }]);
    expect(h.vistos()).toEqual([]);
    expect(h.arbitro.resumen24h().usados).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await h.runner.tick()).toEqual([{ lane: 'feed', status: 'sent' }]);
    expect(h.send.mock.calls[1]?.[1]).toBe(h.send.mock.calls[0]?.[1]);
    expect(h.vistos()).toEqual(['Noticia 0', 'Noticia 1', 'Noticia 2', 'Noticia 3']);
    expect(await h.runner.tick()).toEqual([]);
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it('el /feed manual no agota las noticias que quedaron fuera del top cinco', async () => {
    const h = entorno();
    await h.cmdFeed(entrada, '');
    expect(h.say.mock.calls[0]?.[1]).toContain('Revisar la bici');
    expect(h.say.mock.calls[0]?.[1]).not.toContain('Noticia 4');
    expect(h.vistos()).toHaveLength(4);
    await h.cmdFeed(entrada, '');
    expect(h.say.mock.calls[1]?.[1]).toContain('Noticia 4');
    expect(h.say.mock.calls[1]?.[1]).toContain('Noticia 5');
    expect(h.vistos()).toHaveLength(6);
  });

  it('sin id de mensaje en /feed no presupone entrega', async () => {
    const h = entorno();
    h.say.mockResolvedValueOnce(null);
    await h.cmdFeed(entrada, '');
    expect(h.marcar).not.toHaveBeenCalled();
  });

  it('un acuse ambiguo no se reenvía a ciegas ni consume noticias', async () => {
    const h = entorno();
    h.send.mockResolvedValueOnce(null);
    expect(await h.runner.tick()).toEqual([{ lane: 'feed', status: 'send-unconfirmed' }]);
    expect(h.marcar).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await h.runner.tick()).toEqual([]);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('si las cinco prioridades son tareas no marca ni una URL', async () => {
    const h = entorno();
    h.feed.tasks = () => Array.from({ length: 5 }, (_, i) => ({ title: `Tarea ${i}`, late: true }));
    await h.runner.tick();
    expect(h.send.mock.calls[0]?.[1]).not.toContain('Noticia');
    expect(h.marcar).not.toHaveBeenCalled();
  });

  it('si falla guardar el historial no duplica la entrega ni registra URLs', async () => {
    const h = entorno();
    h.marcar.mockImplementationOnce(() => {
      throw new Error('sin disco https://example.test/privado');
    });
    expect(await h.runner.tick()).toEqual([{ lane: 'feed', status: 'sent' }]);
    expect(await h.runner.tick()).toEqual([]);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.warn.mock.calls)).not.toContain('example.test');
  });

  it('no consulta noticias para otro chat ni en horario de silencio', async () => {
    const h = entorno();
    await h.cmdFeed({ ...entrada, chatId: '8' }, '');
    const config = h.store.config();
    config.feed.hour = 22;
    h.store.saveConfig(config);
    await vi.advanceTimersByTimeAsync(4 * 3_600_000);
    expect(await h.runner.tick()).toEqual([
      { lane: 'feed', status: 'blocked', motivo: 'silencio' },
    ]);
    expect(h.cards).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.marcar).not.toHaveBeenCalled();
  });

  it('consulta las fuentes independientes en paralelo, sin cambiar el orden editorial', async () => {
    const h = entorno();
    const tras = <T>(ms: number, value: T) => new Promise<T>((r) => setTimeout(() => r(value), ms));
    h.feed.cards = () => tras(500, titulares);
    h.feed.resumir = (cards) => tras(500, cards);
    h.feed.goals = () => tras(1000, [{ title: 'Esperando', status: 'blocked' as const }]);
    h.feed.tasks = () => tras(500, [{ title: 'Revisar', late: true }]);
    h.feed.followups = () => tras(900, [{ subject: 'Respuesta' }]);
    const start = Date.now();
    let elapsed = 0;
    h.send.mockImplementationOnce(async () => {
      elapsed = Date.now() - start;
      return true;
    });
    const tick = h.runner.tick();
    await vi.advanceTimersByTimeAsync(4000);
    expect(elapsed).toBe(1000);
    expect(h.send).toHaveBeenCalledTimes(1);
    const texto = h.send.mock.calls[0]?.[1] ?? '';
    expect(texto).toMatch(/Esperando[\s\S]+Respuesta[\s\S]+Revisar[\s\S]+Noticia 0/);
    await tick;
  });

  it('comparte el plazo entre leer y resumir y conserva los originales si expira', async () => {
    const h = entorno();
    h.feed.cards = () => new Promise((resolve) => setTimeout(() => resolve(titulares), 14_000));
    h.feed.resumir = () => new Promise(() => {});
    const tick = h.runner.tick();
    await vi.advanceTimersByTimeAsync(15_001);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send.mock.calls[0]?.[1]).toContain('Noticia 0');
    expect(h.vistos()).toHaveLength(4);
    await tick;
  });

  it('una fuente colgada no bloquea para siempre el runner ni otros seguimientos', async () => {
    const h = entorno();
    h.feed.goals = () => new Promise(() => {});
    const tick = h.runner.tick();
    await vi.advanceTimersByTimeAsync(15_001);
    expect(h.send).toHaveBeenCalledTimes(1);
    await tick;
    const now = Date.now();
    h.store.addSeguimiento('la bici', now, now);
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(await h.runner.tick()).toEqual([{ lane: 'seguimiento', status: 'sent' }]);
  });
});

describe('el adaptador de proactividad distingue acuse, fallo y entrega incierta', () => {
  it('solo un id de mensaje confirma la entrega', async () => {
    expect(await envioProactivoTelegram(async () => '502')).toBe(true);
    expect(await envioProactivoTelegram(async () => null)).toBeNull();
  });

  it('distingue un fallo DNS de un corte que pudo llegar', async () => {
    const fallo = (code: string) => async () => {
      throw Object.assign(new Error('transporte'), { code });
    };
    expect(await envioProactivoTelegram(fallo('ENOTFOUND'))).toBe(false);
    expect(await envioProactivoTelegram(fallo('ECONNRESET'))).toBeNull();
  });

  it('si llegó un trozo no repite el aviso aunque el siguiente haya fallado antes de salir', async () => {
    const result = await envioProactivoTelegram(async (onSent) => {
      onSent('502');
      throw Object.assign(new Error('transporte'), { code: 'ENOTFOUND' });
    });
    expect(result).toBeNull();
  });
});
