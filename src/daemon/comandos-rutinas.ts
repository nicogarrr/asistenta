/**
 * Comandos /routine, /routines, /previsto, /trigger, /cron, /agenda y
 * /viaje fuera de cli.ts (troceo fase 5): misma lógica, con los subsistemas
 * del daemon inyectados. Las dependencias que nacen después del registro
 * en serveCommand (bandejaStore, briefingWeather, enqueue, runTurn) se
 * leen de `deps` en cada uso: el cableado pasa getters, misma semántica
 * tardía del closure original, sin TDZ.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadCalendar } from '../agenda/ics.js';
import { fetchIcsText } from '../agenda/ics-fetch.js';
import { readAgendaOverview } from '../agenda/overview.js';
import { readLocalCalendar } from '../agenda/sources.js';
import type { FollowupTracker } from '../alerts/followups.js';
import type { BandejaStore } from '../bandeja/store.js';
import type { WeatherConfig } from '../briefing-daily.js';
import { isAgendaTitle, isCronTitle, marksWithTitles } from '../channels/formatters.js';
import { chatKey, type Inbound } from '../channels/types.js';
import { type CommandRoutineStore, isCommandRoutine } from '../command-routine.js';
import { horarioEnLista, programadaRutinaEs } from '../cron/cadencia.js';
import { parseNatural, parseNaturalConCadencia } from '../cron/scheduler.js';
import { localDay } from '../datecontext.js';
import type { Store } from '../db.js';
import type { GoalStore } from '../goals/store.js';
import { googleCalendarReader } from '../google/calendar.js';
import type { MailIdleTransport } from '../mail/idle.js';
import { paths } from '../paths.js';
import type { RoutineDeliveryStore } from '../routine-delivery.js';
import { routineHistoryAt } from '../routine-history.js';
import {
  buildMacroPrompt,
  isMacroName,
  parseMacroArgs,
  procedurePrompt,
  type RoutineRunner,
  summarizeRoutine,
} from '../routines.js';
import { TaskBoard } from '../tasks/board.js';
import { parseViajeArgs, preparaViaje } from '../tools/prepara-viaje.js';
import { liveNextOf } from '../tools/reminder.js';
import { briefingWeatherLine } from '../tools/weather.js';
import { buildTriggerPrompt, formatTriggerList, parseTriggerAdd } from '../triggers.js';
import { vaultGet } from '../vault.js';
import { isOwnerDm } from '../vigilante.js';
import { crearBorradoresRutina } from './borrador-rutina.js';
import type { SayFn } from './comandos-correo-ojo.js';
import {
  BORRAR_SUB,
  inChatScope,
  nextRunLabel,
  routineNameFromPrompt,
  runCronCommand,
  scheduledAgendaText,
} from './cron-command.js';
import { type PreguntasPendientes, routineNameAnswer, SI_RESPUESTA } from './pregunta-pendiente.js';
import type { DurableMessageThread } from './reply-threads.js';
import type { RoutineStops } from './rutina-parar.js';
import type { Thread } from './thread-tools.js';
import { cronListButtons } from './watch-replies.js';

export interface ComandosRutinasDeps {
  say: SayFn;
  store: Store;
  commandRoutines: CommandRoutineStore;
  routineRunner: RoutineRunner;
  routineStops: RoutineStops;
  routineDelivery: RoutineDeliveryStore;
  routineBornAt: (scope: string, name: string) => string | undefined;
  preguntas: PreguntasPendientes;
  askLearnName: (inbound: Inbound) => void;
  messageThread: DurableMessageThread;
  followups: FollowupTracker;
  goalStore: GoalStore;
  mailIdle: MailIdleTransport;
  vigilanteOwnerId: number | null;
  /** Tardías: getters en el cableado, se leen en cada uso. */
  bandejaStore: BandejaStore;
  briefingWeather: WeatherConfig | null;
  enqueue: <T>(thread: Thread, task: () => Promise<T>) => Promise<T>;
  runTurn: (
    thread: Thread,
    inbound: Inbound,
    text: string,
    opts: { images?: Inbound['images'] },
  ) => Promise<void>;
}

export function createComandosRutinas(deps: ComandosRutinasDeps) {
  const {
    say,
    store,
    commandRoutines,
    routineRunner,
    routineStops,
    routineDelivery,
    routineBornAt,
    preguntas,
    askLearnName,
    messageThread,
    followups,
    goalStore,
    mailIdle,
    vigilanteOwnerId,
  } = deps;
  const cmdRoutine = async (thread: Thread, inbound: Inbound, args: string): Promise<void> => {
    const name = args.trim().split(/\s+/)[0] ?? '';
    if (!name) {
      const names = store
        .listRoutines()
        .filter(
          (r) =>
            (r.scope === thread.key || r.scope === `${thread.chatKey}#main`) &&
            r.kind === 'procedure',
        )
        .map((r) => r.name);
      if (!names.length) {
        await say(
          inbound,
          'Aún no me has enseñado ninguna rutina. Si quieres, dime cómo la llamo y te miro mientras la haces.',
          { quote: true },
        );
        askLearnName(inbound);
        return;
      }
      preguntas.ask(chatKey(inbound), 'routine', {
        answer: routineNameAnswer(names),
      });
      await say(inbound, `¿Qué rutina repito? Tienes: ${names.slice(0, 10).join(', ')}.`, {
        quote: true,
      });
      return;
    }
    const routine =
      store.getRoutine(thread.key, name) ?? store.getRoutine(`${thread.chatKey}#main`, name);
    if (!routine) {
      // «/routine Pedir cita» o «/routine Informe»: el nombre dicho normal (mayúsculas,
      // tildes, espacios en vez de guiones) es el de una rutina que ya existe.
      const loose = routineNameAnswer(
        store
          .listRoutines()
          .filter((r) => r.scope === thread.key || r.scope === `${thread.chatKey}#main`)
          .map((r) => r.name),
      );
      const whole = loose(args);
      const first = whole ? null : loose(name);
      const again =
        whole ?? (first ? [first, ...args.trim().split(/\s+/).slice(1)].join(' ') : null);
      if (again && again !== args.trim()) return cmdRoutine(thread, inbound, again);
      // Not a stored name, so it may be how a person asks for a new one:
      // "/routine cada mañana a las 8 resumen del día". The Spanish schedule in
      // the words becomes a real cron routine instead of "no such routine".
      const parsed = parseNatural(args.trim()) ?? parseNaturalConCadencia(args.trim());
      if (parsed) {
        const created = store.saveRoutine({
          scope: thread.key,
          name: routineNameFromPrompt(parsed.prompt),
          kind: 'schedule',
          prompt: parsed.prompt,
          schedule: parsed.schedule,
        });
        // Live at once: a routine that only fires after a restart is one the user
        // has to remember they asked for.
        routineRunner.sync();
        const live = routineRunner
          .status()
          .find((s) => s.scope === created.scope && s.name === created.name);
        await say(
          inbound,
          [
            `Rutina "${created.name}" ${programadaRutinaEs(created)}.`,
            `Tarea: ${created.prompt}`,
            `Próxima ejecución: ${nextRunLabel(created.schedule, live?.next)}.`,
            'La verás en tu agenda.',
          ].join('\n'),
          { quote: true },
        );
        return;
      }
      await say(inbound, `No tengo ninguna rutina llamada "${name}".`, { quote: true });
      return;
    }
    // A macro takes clave=valor arguments and validates ALL of them before
    // substituting anything: a bad call gets the full error list and runs
    // nothing. A plain routine takes no arguments at all.
    const tokens = args.trim().split(/\s+/).slice(1);
    let prompt: string;
    if (isMacroName(routine.name) && !routine.params?.length) {
      // The macro/ namespace never falls back to a plain replay: without a
      // valid contract the steps would reach the model with raw {placeholders}.
      await say(
        inbound,
        `La macro ${routine.name} no tiene un contrato de parámetros válido: no se ejecuta. Habría que enseñármela otra vez.`,
        { quote: true },
      );
      return;
    } else if (routine.params?.length) {
      const parsed = parseMacroArgs(tokens);
      if (!parsed.ok) {
        preguntas.ask(chatKey(inbound), 'routine', {
          answer: (t) => (/^\S+=\S+(?:\s+\S+=\S+)*$/.test(t) ? `${routine.name} ${t}` : null),
        });
        await say(
          inbound,
          `${parsed.error} Dime los datos así: «${routine.params.map((p) => `${p.name}=...`).join(' ')}».`,
          { quote: true },
        );
        return;
      }
      const built = buildMacroPrompt(routine, parsed.args);
      if (!built.ok) {
        await say(inbound, built.error, { quote: true });
        return;
      }
      prompt = built.prompt;
    } else if (tokens.length) {
      preguntas.ask(chatKey(inbound), 'routine', {
        answer: (t) => (SI_RESPUESTA.test(t) ? routine.name : null),
      });
      await say(
        inbound,
        `"${routine.name}" no tiene parámetros: se repite tal cual. ¿La repito? Dime «sí».`,
        { quote: true },
      );
      return;
    } else {
      prompt =
        routine.kind === 'schedule' && routine.prompt ? routine.prompt : procedurePrompt(routine);
    }
    // F4: una rutina de comando jamás se manda al modelo.
    if (isCommandRoutine(routine)) {
      preguntas.ask(chatKey(inbound), 'cron', {
        answer: (t) => (SI_RESPUESTA.test(t) ? `probar ${routine.name}` : null),
      });
      await say(
        inbound,
        `"${routine.name}" es una rutina de comando: no la hago con el modelo. ¿La pruebo ahora? Dime «sí».`,
        { quote: true },
      );
      return;
    }
    store.markRoutineRun(routine.scope, routine.name);
    messageThread.set(`${chatKey(inbound)}:${inbound.messageId}`, thread.key);
    await deps.enqueue(thread, () => deps.runTurn(thread, inbound, prompt, {}));
  };

  const cmdRoutines = async (inbound: Inbound): Promise<void> => {
    const chatKey_ = chatKey(inbound);
    const list = store.listRoutines().filter((r) => inChatScope(r.scope, chatKey_));
    if (!list.length) {
      await say(inbound, 'Todavía no hay rutinas. Si quieres enseñarme una, dime cómo la llamo.', {
        quote: true,
      });
      return;
    }
    await say(
      inbound,
      [
        `Rutinas: ${list.length}`,
        ...list.map((r) =>
          [
            `- ${r.name} (${r.kind})${r.schedule ? ` [${horarioEnLista(r)}]` : ''}`,
            summarizeRoutine(r),
          ].join(': '),
        ),
      ].join('\n'),
      { quote: true },
    );
  };

  /** /previsto: lo que haré por ti, por hora (recordatorios, rutinas, resumen de la bandeja). */
  const cmdPrevisto = async (inbound: Inbound, args: string): Promise<void> => {
    const { extrasBandeja, previstoFilas, previstoRango, previstoTexto } = await import(
      '../previsto.js'
    );
    const rango = previstoRango(args);
    if (!rango) {
      await say(inbound, 'Uso: /previsto (24 h), /previsto hoy o /previsto semana.', {
        quote: true,
      });
      return;
    }
    const chatKey_ = chatKey(inbound);
    const routines = store.listRoutines().filter((r) => inChatScope(r.scope, chatKey_));
    const extras: Array<{ at: Date; text: string; cada?: string }> = [];
    if (isOwnerDm(inbound, vigilanteOwnerId)) {
      // El resumen de la noche de la bandeja (src/bandeja/resumen.ts), a su hora.
      // Solo sale si hay algo: se dice cuántas lleva esta noche (extrasBandeja).
      const { digestHora, digestItems } = await import('../bandeja/resumen.js');
      const [h, m] = digestHora(deps.bandejaStore).split(':');
      const hoy = localDay();
      extras.push(
        ...extrasBandeja(`${Number(m)} ${Number(h)} * * *`, new Date(), {
          pendientes: digestItems(deps.bandejaStore, inbound.chatId, hoy).length,
          yaSalioHoy: deps.bandejaStore.getMeta('last_digest_day') === hoy,
        }),
      );
    }
    const now = new Date();
    const out = previstoFilas(
      routines,
      liveNextOf(() => routineRunner.status()),
      rango,
      now,
      extras,
    );
    await say(inbound, previstoTexto(out, rango, now), { quote: true });
  };

  /**
   * /cron: gestión de las rutinas programadas del chat, viva y sin reinicio
   * (routineRunner.sync tras cada cambio). Limitación declarada (hallazgo del
   * item 14): las entradas PA_CRON del entorno se parsean y validan al boot
   * pero NUNCA se programan ni tienen chat destino; este comando opera sobre
   * las rutinas del store, que son las que de verdad disparan.
   */
  /**
   * /disparador: event triggers for stored routines, token-zero dispatch.
   * Same live rule as /cron: a saved trigger works without a daemon restart
   * (the engine reads the store on every event, no timers to rebuild).
   */
  const cmdTrigger = async (thread: Thread, inbound: Inbound, args: string): Promise<void> => {
    const chatKey_ = chatKey(inbound);
    const [subRaw, ...restParts] = args.trim().split(/\s+/).filter(Boolean);
    const sub = (subRaw ?? '').toLowerCase();
    const rest = restParts.join(' ');
    if (BORRAR_SUB.test(sub)) {
      const n = Number(rest.trim());
      const scoped = store.listTriggers().filter((t) => inChatScope(t.scope, chatKey_));
      const victim = Number.isInteger(n) && n >= 1 ? scoped[n - 1] : undefined;
      if (!victim) {
        if (!scoped.length) {
          await say(inbound, 'No tienes disparadores que quitar.', { quote: true });
          return;
        }
        // La respuesta normal («el 2») completa el /disparador del (Nico, 1 nov).
        preguntas.ask(chatKey_, 'disparador', {
          answer: (t) => {
            const k = Number(/^(?:el\s+|la\s+)?(\d+)[.!]*$/i.exec(t.trim())?.[1]);
            return Number.isInteger(k) && k >= 1 && k <= scoped.length ? `del ${k}` : null;
          },
        });
        await say(inbound, `¿Cuál quito? Dime su número.\n${formatTriggerList(scoped)}`, {
          quote: true,
        });
        return;
      }
      store.deleteTrigger(victim.id);
      await say(
        inbound,
        `Disparador ${n} borrado: [${victim.event}] "${victim.match}" ya no dispara ${victim.routine}.`,
        { quote: true },
      );
      return;
    }
    if (!rest.trim() && !sub) {
      await say(
        inbound,
        formatTriggerList(store.listTriggers().filter((t) => inChatScope(t.scope, chatKey_))),
        { quote: true },
      );
      return;
    }
    const parsed = parseTriggerAdd(args.trim());
    if (!parsed.ok) {
      preguntas.ask(chatKey_, 'disparador', { accepts: (t) => parseTriggerAdd(t).ok });
      await say(inbound, parsed.error, { quote: true });
      return;
    }
    const { event, match, routine: routineName, args: macroArgs } = parsed.value;
    const routine =
      store.getRoutine(thread.key, routineName) ??
      store.getRoutine(`${chatKey_}#main`, routineName);
    if (!routine) {
      await say(
        inbound,
        `No tengo ninguna rutina llamada "${routineName}". Enséñamela primero y luego la engancho a este disparador.`,
        { quote: true },
      );
      return;
    }
    if (!routine.enabled) {
      await say(
        inbound,
        `La rutina "${routineName}" está desactivada: reactívala antes de dispararla.`,
        { quote: true },
      );
      return;
    }
    // A macro is only triggerable when its fixed args satisfy the whole contract
    // TODAY: an event can never supply what is missing later.
    const probe = buildTriggerPrompt(routine, {
      id: '',
      scope: routine.scope,
      routine: routine.name,
      event,
      match,
      args: macroArgs,
      enabled: true,
      cooldownSeconds: 0,
      lastFiredAt: null,
      createdAt: '',
    });
    if (!probe.ok) {
      if (isMacroName(routineName)) {
        preguntas.ask(chatKey_, 'disparador', {
          answer: (t) => (/^\S+=\S+(?:\s+\S+=\S+)*$/.test(t) ? `${args.trim()} ${t}` : null),
        });
      }
      await say(
        inbound,
        `Esa rutina no se puede disparar por evento: ${probe.error}. ` +
          (isMacroName(routineName)
            ? 'Dime sus parámetros fijos como clave=valor, por ejemplo «fichero=documentos», y lo guardo.'
            : ''),
        { quote: true },
      );
      return;
    }
    const scope = routine.scope;
    const saved = store.saveTrigger({
      scope,
      routine: routine.name,
      event,
      match,
      args: macroArgs,
      // «evento» ya dispara una sola vez por evento (calendar-trigger.ts): con el enfriamiento
      // de 5 min, dos reuniones seguidas no avisarían la segunda.
      ...(event === 'evento' ? { cooldownSeconds: 0 } : {}),
    });
    // Un disparador de correo necesita la conexión IDLE: arranca ya, sin reiniciar
    // (start() no hace nada si ya estaba en marcha).
    if (event === 'correo') mailIdle.start();
    await say(
      inbound,
      `Disparador guardado: cuando [${event}] contenga "${match}", disparo "${routine.name}" ` +
        `(mínimo cada ${saved.cooldownSeconds}s). Lo verás en la lista de disparadores.`,
      { quote: true },
    );
  };

  const borrador = crearBorradoresRutina();
  const cmdCron = async (thread: Thread, inbound: Inbound, args: string): Promise<void> => {
    // La lógica vive en runCronCommand (exportada) para que los canarios del
    // comando — colisiones, aislamiento por chat, sync en vivo — corran
    // contra un Store y un RoutineRunner reales sin levantar el daemon.
    const text = marksWithTitles(
      runCronCommand(
        {
          store,
          routineRunner,
          threadKey: thread.key,
          chatKey: chatKey(inbound),
          delivery: routineDelivery,
          commands: commandRoutines,
          isOwner: isOwnerDm(inbound, vigilanteOwnerId),
          borrador:
            inbound.authorised &&
            !inbound.isGroup &&
            inbound.forwardedFrom === undefined &&
            thread.chatKey === chatKey(inbound)
              ? borrador
              : undefined,
          commandCwd: homedir(),
          goals: goalStore,
          ask: (opts) => preguntas.ask(chatKey(inbound), 'cron', opts),
          history: routineHistoryAt(paths.state, routineBornAt),
          stops: routineStops,
        },
        args,
      ),
      isCronTitle,
    );
    // Solo la lista (/cron sin más) lleva botones; las respuestas de una suborden no.
    const buttons = args.trim()
      ? undefined
      : cronListButtons(store.listRoutines().filter((r) => inChatScope(r.scope, chatKey(inbound))));
    await say(inbound, text, { quote: true, format: 'marks', buttons });
  };

  /**
   * The scheduled half of the routines, with their next fire.
   *
   * The live runner is the source of truth for "when": it is what will actually
   * fire, held first runs included. The store is the source of truth for what
   * exists, so a routine that failed to register is still listed instead of
   * silently missing from the agenda.
   */
  const scheduledAgenda = (inbound: Inbound): string =>
    scheduledAgendaText({
      store,
      routineRunner,
      chatKey: chatKey(inbound),
      commands: commandRoutines,
    });

  const personalAgenda = (inbound: Inbound, days = 7): Promise<string> =>
    readAgendaOverview(
      {
        authorised: () => inbound.authorised && isOwnerDm(inbound, vigilanteOwnerId),
        calendar: (window) =>
          loadCalendar({
            readLocal: () => readLocalCalendar(join(paths.state, 'calendar', 'local.ics')),
            getUrl: () => vaultGet('calendar:icsUrl'),
            fetchText: (url) => fetchIcsText(url),
            readGoogle: googleCalendarReader(),
            days: window,
          }),
        followups: () => followups.forChat(chatKey(inbound), 200),
        routines: () => scheduledAgenda(inbound),
        goals: () => goalStore.list().filter((goal) => inChatScope(goal.scope, chatKey(inbound))),
        tasks: () => new TaskBoard(join(paths.state, 'tareas.json')).all(chatKey(inbound)),
        // El tiempo de hoy arriba, el mismo del resumen (PA_WEATHER_*); sin configurar, nada.
        // Capturado al llamar: deps.briefingWeather es un getter tardío y
        // el closure no conserva el estrechamiento de tipo.
        weather: (() => {
          const weather = deps.briefingWeather;
          return weather ? () => briefingWeatherLine(weather) : undefined;
        })(),
      },
      days,
    );
  const cmdAgenda = async (inbound: Inbound, args = ''): Promise<void> => {
    // Keep the established routine listing available without revealing private sources.
    const text =
      args.trim() === 'rutinas' || !isOwnerDm(inbound, vigilanteOwnerId)
        ? scheduledAgenda(inbound)
        : await personalAgenda(inbound);
    await say(inbound, marksWithTitles(text, isAgendaTitle), { quote: true, format: 'marks' });
  };

  /**
   * /viaje <origen> <destino> <fecha> [desde HH:MM] [carreteras]: trenes Renfe,
   * tráfico DGT, tiempo y choques de agenda, sin pasar por el modelo. El calendario
   * local y Google solo se leen en el chat privado del dueño, como en la herramienta
   * `calendar`; fuera de ahí, la agenda sale como «sin calendario».
   */
  const cmdViaje = async (inbound: Inbound, args = ''): Promise<void> => {
    const parsed = parseViajeArgs(args, new Date());
    if (!parsed.ok) {
      await say(inbound, parsed.error, { quote: true });
      return;
    }
    const owner = isOwnerDm(inbound, vigilanteOwnerId);
    const { text } = await preparaViaje(parsed.args, {
      env: process.env,
      calendarSources: {
        readLocal: () =>
          owner
            ? readLocalCalendar(join(paths.state, 'calendar', 'local.ics'))
            : Promise.resolve(undefined),
        getUrl: () => vaultGet('calendar:icsUrl'),
        fetchText: (url) => fetchIcsText(url),
        readGoogle: () => (owner ? googleCalendarReader()() : Promise.resolve(undefined)),
      },
    });
    await say(inbound, text, { quote: true });
  };

  return {
    cmdRoutine,
    cmdRoutines,
    cmdPrevisto,
    cmdTrigger,
    cmdCron,
    personalAgenda,
    cmdAgenda,
    cmdViaje,
  };
}
