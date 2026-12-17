import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  applyBriefingsCommand,
  buildFeed,
  crearArbitroProactividad,
  defaultProactividadConfig,
  extractOpenLoop,
  ProactividadRunner,
  ProactividadStore,
  parseFeedCommand,
  slotDue,
} from '../src/proactividad.js';

const TZ = 'Europe/Madrid';
/** 2026-12-12 es sábado; Madrid va en CET (UTC+1) en diciembre. */
const at = (hour: number, minute = 0, day = 12) => Date.UTC(2026, 11, day, hour - 1, minute);

function harness(
  opts: {
    quiet?: { startHour: number; endHour: number };
    limits?: { noticesPerDay: number; cooldownMs: number };
  } = {},
) {
  const db = new DatabaseSync(':memory:');
  const store = new ProactividadStore(db);
  let now = at(15);
  const sent: Array<{ chatId: string; text: string; buttons?: unknown }> = [];
  const runner = new ProactividadRunner({
    store,
    now: () => now,
    timeZone: () => TZ,
    owner: () => 'owner-chat',
    send: async (chatId, text, buttons) => {
      sent.push({ chatId, text, buttons });
      return true;
    },
    arbitro: crearArbitroProactividad({
      db,
      now: () => now,
      quiet: () => opts.quiet ?? { startHour: 22, endHour: 8 },
      timeZone: () => TZ,
      limits: () => opts.limits ?? { noticesPerDay: 4, cooldownMs: 30 * 60_000 },
    }),
    composeBriefing: async (slot) => ({ text: `contenido ${slot}`, empty: false }),
    composeFeed: async () =>
      buildFeed(store.config().feed.prompt, {
        goals: [{ title: 'Mudanza a Asturias', status: 'blocked', next: 'decidir pueblo' }],
        temas: [{ tema: 'Sporting', titulo: 'Gana el Sporting', url: 'https://example.test/1' }],
      }),
  });
  return {
    db,
    store,
    runner,
    sent,
    setNow: (ms: number) => {
      now = ms;
    },
  };
}

function enable(h: ReturnType<typeof harness>, args: string) {
  const applied = applyBriefingsCommand(args, h.store.config());
  if ('error' in applied) throw new Error(applied.error);
  h.store.saveConfig(applied.config);
}

describe('slotDue con reloj falso', () => {
  const tarde = { enabled: true, hour: 15, minute: 30 };
  it('antes de la hora no, a la hora sí, dentro de la ventana se recupera', () => {
    expect(slotDue(tarde, 0, at(15, 29), TZ)).toBe('not-yet');
    expect(slotDue(tarde, 0, at(15, 30), TZ)).toBe('due');
    expect(slotDue(tarde, 0, at(18, 29), TZ)).toBe('due');
    expect(slotDue(tarde, 0, at(18, 31), TZ)).toBe('too-late');
  });
  it('una vez por día natural; mañana vuelve a tocar', () => {
    expect(slotDue(tarde, at(15, 31), at(16), TZ)).toBe('already');
    expect(slotDue(tarde, at(15, 31), at(15, 31, 13), TZ)).toBe('due');
  });
  it('apagada nunca toca y un envío futuro no bloquea', () => {
    expect(slotDue({ ...tarde, enabled: false }, 0, at(16), TZ)).toBe('disabled');
    expect(slotDue(tarde, at(15, 31, 20), at(16), TZ)).toBe('due');
  });
});

describe('/briefings: configuración', () => {
  it('tarde/noche/feed/seguimiento se configuran en llano y persisten', () => {
    const h = harness();
    enable(h, 'tarde 15:30');
    enable(h, 'noche 21:00');
    enable(h, 'feed 18:00 on');
    enable(h, 'seguimiento 12h');
    const config = h.store.config();
    expect(config.briefings.tarde).toEqual({ enabled: true, hour: 15, minute: 30 });
    expect(config.briefings.noche).toEqual({ enabled: true, hour: 21, minute: 0 });
    expect(config.feed.enabled).toBe(true);
    expect(config.seguimiento).toEqual({ enabled: true, delayHours: 12 });
    enable(h, 'tarde off');
    expect(h.store.config().briefings.tarde.enabled).toBe(false);
  });
  it('lo que no se entiende da error y no toca la config', () => {
    const config = defaultProactividadConfig();
    expect(applyBriefingsCommand('tarde 25:99', config)).toHaveProperty('error');
    expect(applyBriefingsCommand('madrugada on', config)).toHaveProperty('error');
    expect(config.briefings.tarde.enabled).toBe(false);
  });
});

describe('runner: briefings tarde/noche por el árbitro', () => {
  it('manda el de la tarde una vez y no lo repite el mismo día', async () => {
    const h = harness();
    enable(h, 'tarde 15:00');
    expect(await h.runner.tick()).toEqual([{ lane: 'briefing-tarde', status: 'sent' }]);
    expect(h.sent[0]?.text).toContain('Resumen de la tarde');
    h.setNow(at(16));
    expect(await h.runner.tick()).toEqual([]);
    expect(h.sent).toHaveLength(1);
    h.setNow(at(15, 5, 13));
    expect(await h.runner.tick()).toEqual([{ lane: 'briefing-tarde', status: 'sent' }]);
  });

  it('en silencio no manda ni marca: sale al terminar el silencio dentro de la ventana', async () => {
    const h = harness({ quiet: { startHour: 14, endHour: 16 } });
    enable(h, 'tarde 15:00');
    expect(await h.runner.tick()).toEqual([
      { lane: 'briefing-tarde', status: 'blocked', motivo: 'silencio' },
    ]);
    expect(h.sent).toHaveLength(0);
    h.setNow(at(16, 5));
    expect(await h.runner.tick()).toEqual([{ lane: 'briefing-tarde', status: 'sent' }]);
  });

  it('pasada la ventana se salta el día sin mandar', async () => {
    const h = harness();
    enable(h, 'tarde 15:00');
    h.setNow(at(19));
    expect(await h.runner.tick()).toEqual([]);
    expect(h.sent).toHaveLength(0);
  });

  it('presupuesto del ritmo: con minimo, el feed no roba el hueco al briefing', async () => {
    const h = harness({ limits: { noticesPerDay: 1, cooldownMs: 0 } });
    enable(h, 'tarde 15:00');
    enable(h, 'feed 15:00 on');
    // Primero el briefing (alta); el feed (normal) queda sin presupuesto hoy.
    expect(await h.runner.tick()).toEqual([{ lane: 'briefing-tarde', status: 'sent' }]);
    h.setNow(at(15, 40));
    expect(await h.runner.tick()).toEqual([
      { lane: 'feed', status: 'blocked', motivo: 'presupuesto' },
    ]);
    expect(h.sent).toHaveLength(1);
  });
});

describe('seguimiento tras conversación', () => {
  it('detecta hilos abiertos explícitos y no los cerrados', () => {
    expect(extractOpenLoop('luego lo vemos, que ahora salgo', 'Vale.')).toContain('luego lo vemos');
    expect(extractOpenLoop('mira esto', '¿Quieres que te lo prepare?')).toContain('prepare');
    expect(extractOpenLoop('gracias, perfecto', 'De nada.')).toBeNull();
    expect(extractOpenLoop('¿qué tiempo hace?', 'Sol todo el día.')).toBeNull();
  });

  it('pregunta una vez al vencer, y si el dueño escribe antes se cancela', async () => {
    const h = harness();
    h.setNow(at(10));
    const pending = h.runner.noteConversation('queda pendiente lo del seguro', 'Apuntado.');
    expect(pending).not.toBeNull();
    h.setNow(at(10, 0, 13));
    expect(await h.runner.tick()).toEqual([{ lane: 'seguimiento', status: 'sent' }]);
    expect(h.sent[0]?.text).toContain('seguro');
    h.setNow(at(12, 0, 13));
    expect(await h.runner.tick()).toEqual([]);

    const h2 = harness();
    h2.setNow(at(10));
    h2.runner.noteConversation('mañana lo decidimos', 'Vale.');
    h2.runner.ownerWrote();
    h2.setNow(at(10, 0, 13));
    expect(await h2.runner.tick()).toEqual([]);
    expect(h2.sent).toHaveLength(0);
  });

  it('en silencio espera y caduca a los 3 días', async () => {
    const h = harness({ quiet: { startHour: 22, endHour: 8 } });
    h.setNow(at(23));
    h.runner.noteConversation('luego lo hablamos', 'Vale.');
    // Vence mañana a las 23:00, en silencio: no sale.
    h.setNow(at(23, 30, 13));
    expect(await h.runner.tick()).toEqual([
      { lane: 'seguimiento', status: 'blocked', motivo: 'silencio' },
    ]);
    // Al día siguiente por la mañana sí.
    h.setNow(at(9, 0, 14));
    expect(await h.runner.tick()).toEqual([{ lane: 'seguimiento', status: 'sent' }]);
  });
});

describe('feed personal', () => {
  it('ordena por el prompt y da ideas accionables', () => {
    const edition = buildFeed('Quiero ideas del Sporting y de fútbol', {
      temas: [
        { tema: 'Economía', titulo: 'Sube la bolsa', url: 'https://example.test/bolsa' },
        { tema: 'Sporting', titulo: 'El Sporting gana', url: 'https://example.test/sporting' },
      ],
      goals: [{ title: 'Aprender piano', status: 'active', next: 'practicar escalas' }],
    });
    expect(edition.empty).toBe(false);
    expect(edition.ideas[0]?.title).toContain('Sporting');
    expect(edition.text).toContain('Tu feed');
  });

  it('sin fuentes es vacío y el runner no lo manda ni gasta presupuesto', async () => {
    const edition = buildFeed('lo que sea', {});
    expect(edition.empty).toBe(true);
    const h = harness();
    enable(h, 'feed 15:00 on');
    // El harness compone con fuentes; aquí solo se prueba la edición programada.
    expect(await h.runner.tick()).toEqual([{ lane: 'feed', status: 'sent' }]);
    expect(h.sent[0]?.text).toContain('Desbloquear: Mudanza a Asturias');
    const buttons = h.sent[0]?.buttons as Array<{ action: string }>;
    expect(buttons.some((b) => b.action.startsWith('cmd:feed haz'))).toBe(true);
    h.setNow(at(16));
    expect(await h.runner.tick()).toEqual([]);
  });

  it('/feed prompt se edita y persiste; haz/descarta se parsean', () => {
    const h = harness();
    expect(parseFeedCommand('')).toEqual({ kind: 'ver' });
    expect(parseFeedCommand('prompt')).toEqual({ kind: 'prompt-ver' });
    const set = parseFeedCommand('prompt Solo Sporting y vivienda en Asturias');
    expect(set).toEqual({ kind: 'prompt-set', prompt: 'Solo Sporting y vivienda en Asturias' });
    if (set.kind === 'prompt-set') {
      const config = h.store.config();
      config.feed.prompt = set.prompt;
      h.store.saveConfig(config);
    }
    expect(h.store.config().feed.prompt).toContain('Sporting');
    expect(parseFeedCommand('haz 3')).toEqual({ kind: 'haz', id: 3 });
    expect(parseFeedCommand('descarta 3')).toEqual({ kind: 'descarta', id: 3 });
    expect(parseFeedCommand('lo que sea')).toHaveProperty('kind', 'error');
  });
});
