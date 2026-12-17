/**
 * Dependencias del resumen de la mañana (briefingDeps) fuera de cli.ts
 * (troceo fase 2): misma construcción, con los subsistemas del daemon
 * inyectados. El ritmo y la composición viven en src/briefing-daily.ts.
 */

import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { loadCalendar } from '../agenda/ics.js';
import { fetchIcsText } from '../agenda/ics-fetch.js';
import { readLocalCalendar } from '../agenda/sources.js';
import { buildAgenda } from '../agenda/unified.js';
import { type FollowupTracker, ownerDmFollowups, ownerDmKeyFor } from '../alerts/followups.js';
import {
  fetchGerarAiResumen,
  geraraiResumenConfigFromEnv,
  mockGerarAiResumen,
} from '../alerts/gerarai-resumen.js';
import { LINK_SECRET_MIN_LENGTH } from '../alerts/link-gerarai.js';
import type { ArbitroAvisos } from '../arbitro-avisos.js';
import {
  agendaTodayLines,
  briefingSpeaker,
  type DailyBriefingDeps,
  followupsDue,
  pickImportantMail,
  scheduledForToday,
  weatherConfigFromEnv,
} from '../briefing-daily.js';
import { briefingHour, envOn } from '../briefing-env.js';
import type { TelegramChannel } from '../channels/telegram.js';
import {
  CIERRE_MENSUAL_SCOPE,
  leerCobrosCierre,
  runCierreMensualIfDue,
} from '../cierre-mensual.js';
import type { BudgetBrakeStore } from '../core/budget-brake.js';
import { localDay, localTimeZone } from '../datecontext.js';
import type { Store } from '../db.js';
import { createHolidayCheck, createProximoFestivo } from '../festivos-rutinas.js';
import type { GoalStore } from '../goals/store.js';
import { googleCalendarReader } from '../google/calendar.js';
import { log } from '../log.js';
import { loadAccount as loadMailAccount, searchMail } from '../mail/client.js';
import { activeDeliveries } from '../mail/deliveries.js';
import { briefingDeliveries } from '../mail/deliveries-text.js';
import { upcomingDates } from '../memory/fechas.js';
import { ENTRY_SEPARATOR, type MemorySnapshot } from '../memory/snapshot.js';
import { type MemoryStore, memoriaCaducada, memoryScopesFor } from '../memory.js';
import {
  type Resumidor,
  resumirTemas,
  type TemasStore,
  type tarjetasDeTemas,
} from '../noticias-temas.js';
import { isOwnerPrivateScope } from '../owner-scope.js';
import { paths } from '../paths.js';
import type { ProactividadStore } from '../proactividad.js';
import type { RoutineRunner } from '../routines.js';
import { briefingTasks, TaskBoard } from '../tasks/board.js';
import { briefingWeatherLine } from '../tools/weather.js';
import { vaultGet } from '../vault.js';
import { resolveOwnerDmChatId } from '../vigilante.js';
import { REPLY_TTS_BUDGET_MS, speakWithin } from '../voice/tts.js';
import type { createTtsConVozLocal } from '../voice/voz-local.js';
import type { PageWatchStore } from '../watch/pages.js';
import type { WeeklyState } from '../weekly.js';
import { briefingHourFor } from './briefing-quiet.js';
import { inChatScope } from './cron-command.js';
import { envioProactivoTelegram } from './proactividad-wiring.js';
import { trimForSpeech } from './speech-text.js';

export interface BriefingDepsInput {
  /** chatKeys de los hilos vivos (para localizar el DM del dueño). */
  threadChatKeys: () => string[];
  vigilanteOwnerId: number | null;
  proactividadStore: ProactividadStore;
  snapshot: MemorySnapshot;
  weeklyState: WeeklyState;
  telegram: TelegramChannel;
  memoryDb: DatabaseSync;
  arbitroAvisos: ArbitroAvisos;
  brakeStore: BudgetBrakeStore;
  desktop: boolean;
  tts: ReturnType<typeof createTtsConVozLocal>;
  temasStore: TemasStore;
  noticiasDeTemas: () => ReturnType<typeof tarjetasDeTemas>;
  temasResumidor: () => Promise<Resumidor | undefined>;
  memory: MemoryStore;
  goalStore: GoalStore;
  pageWatches: PageWatchStore;
  store: Store;
  routineRunner: RoutineRunner;
  followups: FollowupTracker;
  ownerDmFollowupKey: () => string | undefined;
}

export function createBriefingDeps(deps: BriefingDepsInput): {
  ownerChatKey: (chatId: string) => string | undefined;
  briefingOwner: () => string | null;
  briefingDeps: DailyBriefingDeps;
  briefingWeather: ReturnType<typeof weatherConfigFromEnv>;
} {
  const {
    threadChatKeys,
    vigilanteOwnerId,
    proactividadStore,
    snapshot,
    weeklyState,
    telegram,
    memoryDb,
    arbitroAvisos,
    brakeStore,
    desktop,
    tts,
    temasStore,
    noticiasDeTemas,
    temasResumidor,
    memory,
    goalStore,
    pageWatches,
    store,
    routineRunner,
    followups,
    ownerDmFollowupKey,
  } = deps;
  /**
   * Resumen de la mañana (opt-in PA_BRIEFING=1): agenda de hoy, correo sin leer que
   * importa, tiempo (si hay PA_BRIEFING_LAT/LON), rutinas, recordatorios y
   * seguimientos. Solo al DM del dueño verificado; ritmo en src/briefing-daily.ts.
   */
  const ownerChatKey = (chatId: string): string | undefined =>
    ownerDmKeyFor(threadChatKeys(), chatId);
  const briefingOwner = (): string | null =>
    resolveOwnerDmChatId(threadChatKeys(), vigilanteOwnerId);
  const briefingWeather = weatherConfigFromEnv();
  const briefingDeps: DailyBriefingDeps = {
    // PA_BRIEFING enciende el de la mañana; «/briefings manana off» lo apaga.
    enabled: () =>
      envOn(process.env.PA_BRIEFING) &&
      proactividadStore.config().briefings.manana.enabled &&
      arbitroAvisos.admiteResumenes(),
    now: () => new Date(),
    // Si el dueño dijo «no me escribas antes de las 10», el de las 8 sale a las 10.
    // «/briefings manana 9:00» mueve la hora; sin tocarlo manda PA_BRIEFING_HOUR.
    get hour() {
      return briefingHourFor(
        proactividadStore.config().briefings.manana.hour ??
          briefingHour(process.env.PA_BRIEFING_HOUR),
        snapshot.load().split(ENTRY_SEPARATOR),
      );
    },
    lastSent: () => weeklyState.lastSent('briefing'),
    markSent: (at) => weeklyState.markSent('briefing', at),
    // [F4 cierre mensual] Una sola llamada, en el temporizador del resumen diario:
    // el día 1 (o al arrancar, si el PC estaba apagado) manda al DM del dueño el
    // cierre del mes anterior, con lo que el Ojo ya apuntó en vigilante_charges.
    // Mismo permiso que el resumen (PA_BRIEFING=1); una vez al mes, sin duplicados.
    cierreMensual: () =>
      runCierreMensualIfDue({
        enabled: () => envOn(process.env.PA_BRIEFING),
        now: () => new Date(),
        lastSent: () => weeklyState.lastSent(CIERRE_MENSUAL_SCOPE),
        markSent: (at) => weeklyState.markSent(CIERRE_MENSUAL_SCOPE, at),
        owner: briefingOwner,
        send: (chatId, text) =>
          telegram
            .send({ channel: 'telegram', account: telegram.account, chatId, text })
            .then(() => true),
        leerCobros: () => leerCobrosCierre(memoryDb, Date.now()),
        timeZone: () => localTimeZone(),
        warn: (msg, meta) => log.warn(msg, meta),
      }).then(() => undefined),
    owner: briefingOwner,
    // [F2 presupuesto-freno] Una sola llamada: la línea de lo aplazado ayer.
    budgetBrakeLine: (now) => brakeStore.morningLine(localDay(now)),
    // Árbitro global (alta, con reserva de presupuesto): si el día ya va muy
    // cargado devuelve false y el temporizador reintenta al minuto sin marcar
    // enviado. La clave por día impide un segundo briefing aunque se pierda
    // la marca de enviado. El resumen bajo demanda no pasa por aquí.
    send: async (chatId, text, buttons) => {
      const decision = arbitroAvisos.intentar({
        carril: 'briefing',
        prioridad: 'alta',
        clave: `briefing:${localDay()}`,
      });
      if (!decision.permitido) return false;
      const enviado = await envioProactivoTelegram((onSent) =>
        telegram.send(
          {
            channel: 'telegram',
            account: telegram.account,
            chatId,
            text,
            ...(buttons?.length ? { buttons } : {}),
          },
          onSent,
        ),
      );
      if (enviado === false) decision.reserva.liberar();
      else decision.reserva.confirmar();
      return enviado;
    },
    festivo: createProximoFestivo(),
    agenda: async () => {
      const agenda = await buildAgenda({
        calendar: async () =>
          (
            await loadCalendar({
              readLocal: () => readLocalCalendar(join(paths.state, 'calendar', 'local.ics')),
              getUrl: () => vaultGet('calendar:icsUrl'),
              fetchText: (url) => fetchIcsText(url),
              readGoogle: googleCalendarReader(),
              days: 1,
            })
          ).events,
        days: 1,
      });
      return agendaTodayLines(agenda.today, localTimeZone());
    },
    mail: async () => {
      const account = await loadMailAccount();
      if (!account) return [];
      const since = Date.now() - 24 * 3_600_000;
      const messages = await searchMail(account, { since, unreadOnly: true }, 30, 15_000);
      return pickImportantMail(messages, Date.now());
    },
    speak:
      envOn(process.env.PA_BRIEFING_VOZ) && desktop
        ? briefingSpeaker({
            synth: (text) =>
              speakWithin(tts, trimForSpeech(text), REPLY_TTS_BUDGET_MS, (reason) =>
                log.warn('briefing: sin voz', { reason }),
              ),
            send: (chatId, spoken) =>
              telegram.send({
                channel: 'telegram',
                account: telegram.account,
                chatId,
                text: '🔊 Resumen de hoy',
                audio: {
                  mimeType: spoken.mimeType,
                  data: spoken.data.toString('base64'),
                  durationSeconds: spoken.durationSeconds,
                },
              }),
          })
        : undefined,
    tasks: () => {
      const owner = briefingOwner();
      const key = owner ? ownerChatKey(owner) : undefined;
      return key ? briefingTasks(new TaskBoard(join(paths.state, 'tareas.json')), key) : [];
    },
    deliveries: () => briefingDeliveries(activeDeliveries(memoryDb, Date.now())),
    // Cargar sin consumir: solo el acuse confirma los titulares de esa edición.
    temas: async () => {
      if (!briefingOwner()) return [];
      const cards = await noticiasDeTemas();
      // Con PA_UTILITY_MODEL, una línea por tema hecha por el modelo barato (nunca el principal).
      return resumirTemas(cards, await temasResumidor());
    },
    markTemasSeen: (urls) => temasStore.markSeen(urls),
    dates: () => {
      const owner = briefingOwner();
      const key = owner ? ownerChatKey(owner) : undefined;
      if (!owner || !key || !isOwnerPrivateScope(key, owner)) return [];
      const now = new Date();
      const today = localDay(now);
      // threadChatKeys da la clave del chat sin #main. Lee también las notas
      // antiguas del mismo DM, sin ampliar a otras superficies del dueño.
      const scopes = key.includes('#') ? memoryScopesFor(key).read : [`${key}#main`, key];
      const remembered = memory
        .allIn(scopes)
        .filter((e) => e.supersededBy === null && !memoriaCaducada(e, today))
        .map((e) => e.text);
      return upcomingDates([...snapshot.load().split(ENTRY_SEPARATOR), ...remembered], now);
    },
    goals: () => {
      const owner = briefingOwner();
      const key = owner ? ownerChatKey(owner) : undefined;
      if (!key) return [];
      return goalStore
        .list()
        .filter((g) => g.scope === key || g.scope.startsWith(`${key}#`))
        .filter((g) => g.status === 'active' || g.status === 'blocked')
        .map((g) => ({
          title: g.title,
          status: g.status as 'active' | 'blocked',
          next:
            g.status === 'blocked'
              ? (g.blockedReason ?? undefined)
              : g.plan.find((s) => !s.done)?.text,
        }));
    },
    watches: () => {
      const owner = briefingOwner();
      if (!owner) return [];
      return pageWatches
        .list(owner)
        .filter((w) => w.active && (w.targetCents !== null || w.dropPct !== null))
        .map((w) => ({
          label: w.label || w.url,
          lastCents: pageWatches.summary(w.id)?.lastCents ?? null,
          targetCents: w.targetCents,
        }));
    },
    // La línea del día más «lluvia probable de 15:00 a 18:00» si hoy se espera lluvia.
    weather: briefingWeather ? () => briefingWeatherLine(briefingWeather) : undefined,
    // --- F5: puente GerarAI (solo lectura) -----------------------------------
    // PA_GERARAI_RESUMEN=1 (o «mock») lo enciende; apagado por defecto. Solo
    // lee tesis con novedad; si GerarAI cae o falta el secreto, la sección se
    // omite y el resto del resumen sale igual. Una sola llamada, aquí.
    gerarai: async () => {
      const cfg = geraraiResumenConfigFromEnv();
      if (!cfg) return [];
      if (cfg.mode === 'mock') return mockGerarAiResumen();
      if (!cfg.baseUrl) {
        log.warn('briefing: GerarAI sin URL válida (PA_GERARAI_URL)', {});
        return [];
      }
      const secret = await vaultGet('gerarai:resumen-secret').catch(() => undefined);
      if (!secret || secret.trim().length < LINK_SECRET_MIN_LENGTH) {
        log.warn('briefing: GerarAI sin secreto en el vault (gerarai:resumen-secret)', {});
        return [];
      }
      return fetchGerarAiResumen({
        baseUrl: cfg.baseUrl,
        secret: secret.trim(),
        warn: (msg, meta) => log.warn(msg, meta ?? {}),
      });
    },
    ...(() => {
      // «excepto festivos»: un festivo no suenan, así que el resumen no las anuncia.
      const isHoliday = createHolidayCheck();
      const today = async () => {
        const owner = briefingOwner();
        const key = owner ? ownerChatKey(owner) : undefined;
        if (!key) return { routines: [], reminders: [] };
        const holiday = await isHoliday(localDay()).catch(() => false);
        const live = new Map(
          routineRunner.status().map((s) => [`${s.scope}\u0000${s.name}`, s.next]),
        );
        return scheduledForToday(
          store
            .listRoutines()
            .filter((r) => r.kind === 'schedule' && inChatScope(r.scope, key))
            .map((r) => ({
              name: r.name,
              prompt: r.prompt,
              enabled: r.enabled,
              next: live.get(`${r.scope}\u0000${r.name}`) ?? null,
            })),
          new Date(),
          localTimeZone(),
          holiday,
        );
      };
      return {
        routines: async () => (await today()).routines,
        reminders: async () => (await today()).reminders,
      };
    })(),
    followups: () => followupsDue(ownerDmFollowups(followups, ownerDmFollowupKey()), new Date()),
    warn: (msg, meta) => log.warn(msg, meta ?? {}),
  };
  return { ownerChatKey, briefingOwner, briefingDeps, briefingWeather };
}
