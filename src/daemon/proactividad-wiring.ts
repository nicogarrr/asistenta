/**
 * Cableado de la proactividad programada (briefings tarde/noche, seguimiento
 * tras conversación y feed personal) fuera de cli.ts: el runner y los
 * comandos /briefings y /feed viven aquí con dependencias inyectadas, igual
 * que el resto de piezas extraídas a daemon/ en el troceo de cli.ts.
 * Todo envío pasa por el árbitro global de avisos antes de salir.
 */
import type { Inbound } from '../channels/types.js';
import {
  aplicarRutinaCommand,
  PERSONA_DEFECTO,
  parseRutinaCommand,
  revisionPersonal,
} from '../personal/rutina.js';
import {
  type ArbitroProactividad,
  applyBriefingsCommand,
  buildFeed,
  dayKey,
  type FeedEdition,
  type FeedSources,
  feedButtons,
  ProactividadRunner,
  type ProactividadStore,
  parseFeedCommand,
  proactividadText,
} from '../proactividad.js';

export interface ProactividadWiringDeps {
  store: ProactividadStore;
  timeZone: () => string;
  owner: () => string | null;
  send: (
    chatId: string,
    text: string,
    buttons?: Array<{ label: string; action: string }>,
  ) => Promise<boolean>;
  arbitro: ArbitroProactividad;
  composeBriefing: () => Promise<{
    text: string;
    empty: boolean;
    buttons?: Array<{ label: string; action: string }>;
  }>;
  /** Fuentes crudas del feed; el wiring las lee con safe y marca vistos. */
  feed: {
    cards: () => Promise<NonNullable<FeedSources['temas']>>;
    resumir: (
      cards: NonNullable<FeedSources['temas']>,
    ) => Promise<NonNullable<FeedSources['temas']>>;
    goals?: () => FeedSources['goals'] | Promise<FeedSources['goals']> | undefined;
    followups?: () => FeedSources['followups'] | Promise<FeedSources['followups']> | undefined;
    tasks?: () => FeedSources['tasks'] | Promise<FeedSources['tasks']> | undefined;
    watches?: () =>
      | Array<{ label: string; lastCents?: number | null; targetCents?: number | null }>
      | Promise<
          | Array<{ label: string; lastCents?: number | null; targetCents?: number | null }>
          | undefined
        >
      | undefined;
    markSeen: (urls: string[]) => void;
  };
  say: (
    inbound: Inbound,
    text: string,
    opts?: { quote?: boolean; buttons?: Array<{ label: string; action: string }> },
  ) => Promise<unknown>;
  isOwner: (inbound: Inbound) => boolean;
  ownerQuiet: () => { startHour: number; endHour: number };
  addTask: (inbound: Inbound, title: string) => { id: number | string };
  warn: (msg: string, meta?: Record<string, unknown>) => void;
}

export function createProactividadWiring(deps: ProactividadWiringDeps): {
  runner: ProactividadRunner;
  cmdBriefings: (inbound: Inbound, args: string) => Promise<void>;
  cmdFeed: (inbound: Inbound, args: string) => Promise<void>;
} {
  const { store } = deps;
  const composeFeedEdition = async (): Promise<FeedEdition> => {
    const safe = async <T>(
      read: () => T | Promise<T | undefined> | undefined,
      fallback: T,
    ): Promise<T> => {
      try {
        return (await read()) ?? fallback;
      } catch {
        return fallback;
      }
    };
    const cards = deps.owner() ? await safe(() => deps.feed.cards(), []) : [];
    const edition = buildFeed(store.config().feed.prompt, {
      temas: await safe(() => deps.feed.resumir(cards), cards),
      goals: await safe(() => deps.feed.goals?.(), []),
      followups: await safe(() => deps.feed.followups?.(), []),
      tasks: await safe(() => deps.feed.tasks?.(), []),
      watches: (await safe(() => deps.feed.watches?.(), [])).map((w) => ({
        label: w.label,
        hit:
          typeof w.lastCents === 'number' &&
          typeof w.targetCents === 'number' &&
          w.lastCents <= w.targetCents,
      })),
    });
    if (!edition.empty) deps.feed.markSeen(cards.map((t) => t.url));
    return edition;
  };
  const runner = new ProactividadRunner({
    store,
    now: Date.now,
    timeZone: deps.timeZone,
    owner: deps.owner,
    send: deps.send,
    arbitro: deps.arbitro,
    composeBriefing: deps.composeBriefing,
    composeFeed: composeFeedEdition,
    warn: deps.warn,
  });

  /** `/briefings [tarde 15:30|noche off|seguimiento 12h|feed 18:00 on]`: proactividad. */
  const cmdBriefings = async (inbound: Inbound, args: string): Promise<void> => {
    if (!deps.isOwner(inbound)) {
      await deps.say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    // Rutina personal y revisión: «/briefings rutina …», «/briefings revision».
    const [primera, ...restoArgs] = args.trim().split(/\s+/);
    if (primera === 'rutina' || primera === 'revisión' || primera === 'revision') {
      const personal = deps.arbitro.personal;
      if (!personal) {
        await deps.say(inbound, 'La rutina personal no está cableada en este arranque.', {
          quote: true,
        });
        return;
      }
      if (primera === 'rutina') {
        await deps.say(
          inbound,
          aplicarRutinaCommand(personal, PERSONA_DEFECTO, parseRutinaCommand(restoArgs.join(' '))),
          { quote: true },
        );
        return;
      }
      const safe = async <T>(
        read: () => T | Promise<T | undefined> | undefined,
        fb: T,
      ): Promise<T> => {
        try {
          return (await read()) ?? fb;
        } catch {
          return fb;
        }
      };
      const goals = await safe(() => deps.feed.goals?.(), []);
      const followups = await safe(() => deps.feed.followups?.(), []);
      const revision = revisionPersonal({
        objetivos: goals.map((g) => ({
          titulo: g.title,
          estado: g.status,
          actualizadoAt: null,
          siguientePaso: g.next ?? null,
        })),
        compromisos: followups.map((f) => ({
          titulo: f.subject,
          venceAt: f.due ?? null,
          actualizadoAt: null,
        })),
        rutina: personal,
        persona: PERSONA_DEFECTO,
      });
      await deps.say(inbound, revision.texto, { quote: true });
      return;
    }
    const applied = applyBriefingsCommand(args, store.config());
    if ('error' in applied) {
      await deps.say(inbound, applied.error, { quote: true });
      return;
    }
    const config = store.saveConfig(applied.config);
    const quiet = deps.ownerQuiet();
    await deps.say(
      inbound,
      `${proactividadText(config)}\nSilencio: de ${quiet.startHour}:00 a ${quiet.endHour}:00.`,
      { quote: true },
    );
  };

  /** `/feed [prompt …|haz N|descarta N]`: feed personal con ideas accionables. */
  const cmdFeed = async (inbound: Inbound, args: string): Promise<void> => {
    if (!deps.isOwner(inbound)) {
      await deps.say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const command = parseFeedCommand(args);
    if (command.kind === 'error') {
      await deps.say(inbound, command.error, { quote: true });
      return;
    }
    if (command.kind === 'prompt-ver') {
      await deps.say(
        inbound,
        `Prompt de tu feed: «${store.config().feed.prompt}»\nCámbialo con «/feed prompt …».`,
        { quote: true },
      );
      return;
    }
    if (command.kind === 'prompt-set') {
      const config = store.config();
      config.feed.prompt = command.prompt;
      store.saveConfig(config);
      await deps.say(inbound, `Prompt del feed guardado: «${command.prompt}». Míralo con /feed.`, {
        quote: true,
      });
      return;
    }
    if (command.kind === 'haz' || command.kind === 'descarta') {
      const idea = store.idea(command.id);
      if (!idea || idea.status !== 'pending') {
        await deps.say(
          inbound,
          'Esa idea ya no está en tu feed. Pide /feed para ver las de ahora.',
          {
            quote: true,
          },
        );
        return;
      }
      if (command.kind === 'descarta') {
        store.setIdeaStatus(idea.id, 'dismissed');
        // Descartar enseña al anti-spam personal: estrecha presupuesto y,
        // repetido, pausa el carril feed para esta persona.
        deps.arbitro.personal?.registrarDescarte(PERSONA_DEFECTO, 'feed');
        await deps.say(inbound, `Descartada: «${idea.title}».`, { quote: true });
        return;
      }
      const task = deps.addTask(inbound, idea.title);
      store.setIdeaStatus(idea.id, 'done');
      deps.arbitro.personal?.registrarAceptado(PERSONA_DEFECTO, 'feed');
      await deps.say(inbound, `Apuntada como tarea de hoy (#${task.id}): «${idea.title}».`, {
        quote: true,
      });
      return;
    }
    const edition = await composeFeedEdition();
    if (edition.empty) {
      await deps.say(inbound, edition.text, { quote: true });
      return;
    }
    const ideas = store.saveIdeas(dayKey(Date.now(), deps.timeZone()), edition.ideas, Date.now());
    await deps.say(inbound, edition.text, { quote: true, buttons: feedButtons(ideas) });
  };

  return { runner, cmdBriefings, cmdFeed };
}
