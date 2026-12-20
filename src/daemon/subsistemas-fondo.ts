/**
 * Subsistemas de fondo del daemon fuera de cli.ts (troceo fase 4, la parte
 * que no solapa con las fases 5/6): briefing diario y proactividad,
 * gimnasio, evolución, consolidación, retención y los temporizadores de
 * vigilancias/resumen/evolución, con los subsistemas de serveCommand
 * inyectados. Misma lógica, sin cambio de comportamiento; cli.ts solo lo
 * cablea. Los temporizadores arrancan al crear la factory, igual que
 * arrancaban en ese punto de serveCommand.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FollowupTracker } from '../alerts/followups.js';
import type { ArbitroAvisos } from '../arbitro-avisos.js';
import { isBackupDue, localBackupDone, runBackup, staleStagingNotice } from '../backup.js';
import {
  BACKUP_PASSPHRASE_KEY,
  BACKUP_PASSPHRASE_MIN_LENGTH,
  backupEncryptionEnabled,
} from '../backup-crypto.js';
import {
  answerBriefingOnDemand,
  composeDailyBriefing,
  startDailyBriefingTimer,
} from '../briefing-daily.js';
import type { TelegramChannel } from '../channels/telegram.js';
import type { Inbound } from '../channels/types.js';
import { chatKey } from '../channels/types.js';
import type { Config } from '../config.js';
import type { BudgetBrakeStore } from '../core/budget-brake.js';
import { localDay, localTimeZone } from '../datecontext.js';
import type { Store } from '../db.js';
import { envSwitchOn } from '../env-flags.js';
import {
  applyCandidate,
  candidateFromReport,
  discardCandidate,
  findCandidate,
  fullPatchText,
  ghIn,
  gitIn,
  latestCandidate,
  reviewButtons,
  reviewMessage,
} from '../evolve/review.js';
import { addHypothesis, describeLast, isEvolveDue, runEvolution } from '../evolve/run.js';
import { repoRoot } from '../evolve/worktree.js';
import type { GoalStore } from '../goals/store.js';
import { log } from '../log.js';
import { retentionIfDue } from '../maintenance.js';
import { curatedMemory } from '../memoria-curada.js';
import {
  archivarEpisodios,
  escribirIndiceMemoria,
  notaEpisodiosRecientes,
} from '../memory/carpeta.js';
import { consolidationDue, runConsolidation } from '../memory/consolidate.js';
import type { DocMemory } from '../memory/docs.js';
import { createEntityExtractorFromConfig } from '../memory/entity-extract.js';
import type { EntityGraphStore } from '../memory/entity-graph.js';
import { generarResumenesEpisodicos } from '../memory/episodica-resumenes.js';
import type { InstinctStore } from '../memory/instincts.js';
import type { RecallTelemetry } from '../memory/recall-telemetry.js';
import { recallHealth } from '../memory/recall-telemetry.js';
import type { semanticFromEnv } from '../memory/semantic.js';
import type { MemorySnapshot } from '../memory/snapshot.js';
import type { abrirMemoriaPrincipal } from '../memory.js';
import type { Resumidor, TemasStore, tarjetasDeTemas } from '../noticias-temas.js';
import { resumirTemas } from '../noticias-temas.js';
import type { QuietHours } from '../ojo.js';
import { evolveNowAnswer } from '../palabras-vigilancia.js';
import { paths } from '../paths.js';
import type { ProactividadStore } from '../proactividad.js';
import { startProactividadTimer } from '../proactividad.js';
import type { RoutineRunner } from '../routines.js';
import { GrillMe } from '../skills/grill.js';
import { curateSkills } from '../skills/refine.js';
import type { SkillStore } from '../skills/store.js';
import type { openSqlite } from '../sqlite.js';
import { TaskBoard } from '../tasks/board.js';
import { type GymKind, gymAnswer } from '../tools/opengym.js';
import type { SkillUsage } from '../uso-funciones.js';
import { vaultGet } from '../vault.js';
import { isOwnerDm } from '../vigilante.js';
import type { createTtsConVozLocal } from '../voice/voz-local.js';
import type { PageWatchStore } from '../watch/pages.js';
import type { WeeklyState } from '../weekly.js';
import { isWeeklyDue } from '../weekly.js';
import { createBriefingDeps } from './briefing-deps.js';
import type { SayFn } from './comandos-correo-ojo.js';
import { backupFailedNotice, failedReply } from './owner-notices.js';
import type { PreguntasPendientes } from './pregunta-pendiente.js';
import { createProactividadWiring, envioProactivoTelegram } from './proactividad-wiring.js';
import type { Thread } from './thread-tools.js';
import { safeRemember } from './turn-helpers.js';

export interface SubsistemasFondoDeps {
  allowed: number[];
  arbitroAvisos: ArbitroAvisos;
  brakeStore: BudgetBrakeStore;
  budgetBrakeActive: () => boolean;
  checkPageWatch: (id: string) => Promise<void>;
  config: Config;
  desktop: boolean;
  docMemory: DocMemory;
  entityGraph: EntityGraphStore;
  followups: FollowupTracker;
  goalStore: GoalStore;
  gymDeps: Parameters<typeof gymAnswer>[0];
  instincts: InstinctStore;
  memory: ReturnType<typeof abrirMemoriaPrincipal>;
  memoryDb: ReturnType<typeof openSqlite>;
  noticiasDeTemas: () => ReturnType<typeof tarjetasDeTemas>;
  ownerDmFollowupKey: () => string | undefined;
  ownerQuiet: () => QuietHours;
  pageWatches: PageWatchStore;
  preguntas: PreguntasPendientes;
  proactividadStore: ProactividadStore;
  recallTelemetry: RecallTelemetry;
  routineRunner: RoutineRunner;
  say: SayFn;
  semanticRecall: ReturnType<typeof semanticFromEnv>;
  sendWeeklyIfDue: (chatId: string) => Promise<void>;
  skillUsage: SkillUsage;
  skills: SkillStore;
  snapshot: MemorySnapshot;
  store: Store;
  telegram: TelegramChannel;
  temasResumidor: () => Promise<Resumidor | undefined>;
  temasStore: TemasStore;
  threads: Map<string, Thread>;
  tts: ReturnType<typeof createTtsConVozLocal>;
  vigilanteOwnerId: number | null;
  weeklyState: WeeklyState;
  weeklyText: (chatId: string) => Promise<string>;
}

export function createSubsistemasFondo(deps: SubsistemasFondoDeps) {
  const {
    allowed,
    arbitroAvisos,
    brakeStore,
    budgetBrakeActive,
    checkPageWatch,
    config,
    desktop,
    docMemory,
    entityGraph,
    followups,
    goalStore,
    gymDeps,
    instincts,
    memory,
    memoryDb,
    noticiasDeTemas,
    ownerDmFollowupKey,
    ownerQuiet,
    pageWatches,
    preguntas,
    proactividadStore,
    recallTelemetry,
    routineRunner,
    say,
    semanticRecall,
    sendWeeklyIfDue,
    skillUsage,
    skills,
    snapshot,
    store,
    telegram,
    temasResumidor,
    temasStore,
    threads,
    tts,
    vigilanteOwnerId,
    weeklyState,
    weeklyText,
  } = deps;
  const { briefingOwner, briefingDeps, briefingWeather } = createBriefingDeps({
    threadChatKeys: () => [...threads.values()].map((t) => t.chatKey),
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
  });

  // Proactividad programada (briefings tarde/noche, seguimiento y feed):
  // runner y comandos en daemon/proactividad-wiring.ts, árbitro global dentro.
  const {
    runner: proactividad,
    cmdBriefings,
    cmdFeed,
  } = createProactividadWiring({
    store: proactividadStore,
    timeZone: localTimeZone,
    owner: briefingOwner,
    send: (chatId, text, buttons) =>
      envioProactivoTelegram((onSent) =>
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
      ),
    arbitro: arbitroAvisos,
    composeBriefing: () => composeDailyBriefing(briefingDeps),
    feed: {
      cards: () => noticiasDeTemas(),
      resumir: async (cards) => resumirTemas(cards, await temasResumidor()),
      goals: briefingDeps.goals,
      followups: briefingDeps.followups,
      tasks: briefingDeps.tasks,
      watches: briefingDeps.watches,
      markSeen: (urls) => temasStore.markSeen(urls),
    },
    say,
    isOwner: (inbound) => isOwnerDm(inbound, vigilanteOwnerId),
    ownerQuiet,
    addTask: (inbound, title) =>
      new TaskBoard(join(paths.state, 'tareas.json')).add(chatKey(inbound), title, localDay()),
    warn: (msg, meta) => log.warn(msg, meta ?? {}),
  });

  const cmdGym = async (inbound: Inbound, what: GymKind): Promise<void> => {
    await say(inbound, await gymAnswer(gymDeps, what), { quote: true });
  };

  let evolving = false;
  // Una petición hablada que llega con un ciclo en marcha se prueba al terminar ese.
  let evolveAgain = false;
  const featureAsks = new Map<string, { idea: string; at: number }>();
  const grillMe = new GrillMe();
  const runEvolveCycle = async (chatId: string): Promise<void> => {
    if (evolving) {
      evolveAgain = true;
      return;
    }
    evolving = true;
    try {
      const out = await runEvolution({
        stateDir: paths.state,
        log: (m) => log.info(`evolve: ${m}`),
      });
      await telegram
        .send({ channel: 'telegram', account: telegram.account, chatId, text: out.text })
        .catch((err: unknown) => log.warn('evolve report failed', { err }));
      // Revisar antes de aplicar: la ficha del candidato con «Ver parche / Aplicar /
      // Descartar». Nada entra en la copia sin ese toque.
      const candidate = candidateFromReport(paths.state, out.report);
      if (candidate) {
        const review = reviewMessage(candidate);
        await telegram
          .send({
            channel: 'telegram',
            account: telegram.account,
            chatId,
            text: review.text,
            buttons: review.buttons,
          })
          .catch((err: unknown) => log.warn('evolve review failed', { err }));
      }
    } finally {
      evolving = false;
    }
    if (evolveAgain) {
      evolveAgain = false;
      void runEvolveCycle(chatId);
    }
  };

  /** Domingo de madrugada, una vez por semana. Solo se lanza si hay proponedor configurado. */
  const evolveIfDue = async (chatId: string): Promise<void> => {
    if (!process.env.PA_EVOLVE_PROPOSER) return;
    if (!isEvolveDue(new Date(), weeklyState.lastSent('evolve'))) return;
    // Freno de presupuesto (F2): la batería se aplaza, no se pierde. No se
    // marca como enviada: al levantarse el freno toca en el siguiente tick.
    // No se toca src/evolve/*: solo se retrasa el disparo.
    if (budgetBrakeActive()) {
      brakeStore.noteDeferred(localDay(), 'evolve', 1, { oncePerDay: true });
      return;
    }
    weeklyState.markSent('evolve', Date.now());
    await runEvolveCycle(chatId);
  };

  /**
   * Copia diaria del estado, las últimas 7. Solo cuenta como hecha si terminó bien: un
   * fallo se reintenta en el siguiente tick (10 min) y se AVISA al usuario una vez al día,
   * porque una copia que falla en silencio es peor que no tenerla.
   */
  const backupIfDue = async (chatId: string): Promise<void> => {
    if (!isBackupDue(new Date(), weeklyState.lastSent('backup'))) return;
    try {
      // PA_BACKUP_CIFRADO=1 (apagado por defecto): copia cifrada con la clave
      // del vault. Si falta la clave NO se cae a copia en claro: falla y avisa.
      let passphrase: string | undefined;
      if (backupEncryptionEnabled()) {
        passphrase = await vaultGet(BACKUP_PASSPHRASE_KEY).catch(() => undefined);
        if (!passphrase || passphrase.length < BACKUP_PASSPHRASE_MIN_LENGTH) {
          throw new Error(
            `PA_BACKUP_CIFRADO=1 pero falta ${BACKUP_PASSPHRASE_KEY} en el vault (${BACKUP_PASSPHRASE_MIN_LENGTH}+ caracteres)`,
          );
        }
      } else if (process.env.PA_BACKUP_MIRROR) {
        log.warn(
          'backup: el espejo (PA_BACKUP_MIRROR) recibe la copia EN CLARO; activa PA_BACKUP_CIFRADO=1 con backup:clave en el vault si es una carpeta sincronizada',
          {},
        );
      }
      const r = runBackup({
        stateDir: paths.state,
        destDir: process.env.PA_BACKUP_DIR || undefined,
        mirrorDir: process.env.PA_BACKUP_MIRROR || undefined,
        passphrase,
      });
      weeklyState.markSent('backup', Date.now());
      log.info('backup done', {
        dir: r.dir,
        databases: r.databases.length,
        pruned: r.pruned.length,
        mirror: r.mirrorDir,
        verifiedFiles: r.verified.files,
        verifiedDatabases: r.verified.databases.length,
        staleTmp: r.staleTmp.count,
      });
      // Restos a medias o diagnóstico incompleto (un escaneo que falló sin ver
      // nada también avisa): visibles en el registro, nunca borrados por
      // Asistenta. Aviso acotado: total, muestra ≤5 nombres y códigos cortos.
      const staleNotice = staleStagingNotice(r);
      if (staleNotice) {
        log.warn(
          'backup staging leftovers o diagnóstico incompleto (no se borra nada)',
          staleNotice,
        );
      }
    } catch (err) {
      log.warn('backup failed', { err });
      // Solo falló el espejo: la copia local está hecha, no repetirla cada 10 minutos.
      if (localBackupDone(err)) weeklyState.markSent('backup', Date.now());
      if (Date.now() - weeklyState.lastSent('backup-aviso') < 20 * 3_600_000) return;
      weeklyState.markSent('backup-aviso', Date.now());
      await telegram
        .send({
          channel: 'telegram',
          account: telegram.account,
          chatId,
          text: backupFailedNotice(err),
        })
        .catch((e: unknown) => log.warn('backup notice failed', { e }));
    }
  };

  /**
   * Consolidacion nocturna de la memoria (encendida por defecto; PA_MEMORY_CONSOLIDATE=0 la apaga): fusiona
   * duplicados con supersedes y copia recuperable previa (src/memory/consolidate.ts).
   * Mismo patron que el backup de las 03:00: solo cuenta como hecha si termina bien;
   * un fallo se reintenta en el siguiente tick y queda en el log.
   */
  /** Episodios recientes del chat para la nota del turno; nunca rompe el turno. */
  const episodiosDelTurno = (chat: string): string => {
    try {
      return notaEpisodiosRecientes(paths.memoria, chat);
    } catch {
      return '';
    }
  };

  const consolidateIfDue = async (): Promise<void> => {
    if (!envSwitchOn('PA_MEMORY_CONSOLIDATE')) return;
    if (!consolidationDue(weeklyState.lastSent('consolida'), new Date())) return;
    // Freno de presupuesto (F2): la consolidación se aplaza, no se pierde. No
    // se marca como hecha: al levantarse el freno toca en el siguiente tick.
    if (budgetBrakeActive()) {
      brakeStore.noteDeferred(localDay(), 'consolidación', 1, { oncePerDay: true });
      return;
    }
    try {
      // Grafo de entidades: solo con ruta gratuita clara (0 €); sin ella la
      // pasada consolida como siempre y el grafo espera.
      const entityExtractor = createEntityExtractorFromConfig(config);
      const report = await runConsolidation({
        store: memory,
        snapshot,
        backupDir: join(paths.state, 'memory-consolidation'),
        embedder: semanticRecall,
        reviewQueuePath: join(paths.state, 'contradicciones.json'),
        entities: entityExtractor ? { graph: entityGraph, extract: entityExtractor } : undefined,
      });
      // Los diarios viejos pasan al archivo del mes (sin perder líneas), el índice se rehace
      // y se curan skills/instintos en la misma pasada diaria.
      safeRemember(() => {
        archivarEpisodios(paths.memoria);
        escribirIndiceMemoria(paths.memoria);
        const lastUsed = Object.fromEntries(
          Object.entries(skillUsage.all()).map(([id, use]) => [id, Number(use?.last) || 0]),
        );
        curateSkills(skills, { lastUsed });
        instincts.decay(90);
      });
      weeklyState.markSent('consolida', Date.now());
      curatedMemory.grantAfterConsolidation();
      log.info('memory consolidation finished', {
        scopes: report.scopes.length,
        backups: report.backups.length,
        contradictionsQueued: report.contradictionsQueued ?? 0,
      });
    } catch (err) {
      log.warn('memory consolidation failed', { err: String(err) });
    }
  };

  /**
   * Retención de conversaciones (src/maintenance.ts): una vez al día, a partir de las
   * 04:00, borra las sesiones TERMINADAS de hace más de PA_SESSION_RETENTION_DAYS días
   * (365 por defecto; 0 la apaga). Sin esto la base de sesiones crecía sin límite.
   */
  const retentionTick = (): void => {
    try {
      const r = retentionIfDue({
        db: memoryDb,
        now: new Date(),
        lastRunMs: weeklyState.lastSent('retencion'),
        markRun: (at) => weeklyState.markSent('retencion', at),
        pruneDocs: (ms) => docMemory.pruneOlderThan(ms),
        stateDir: paths.state,
      });
      if (r.ran)
        log.info('retention done', {
          sessions: r.sessions,
          documents: r.documents,
          files: r.files,
        });
    } catch (err) {
      log.warn('session retention failed', { err: String(err) });
    }
  };

  /**
   * Volcado semanal de la telemetría de recall (#2459): misma cadencia que el
   * resumen semanal (domingo desde las 18:00, sin repetir en 6 días). Agrega
   * los últimos 7 días en `<estado>/recall-metrics/recall-weekly-<semana>.json`
   * y poda los eventos de más de 90 días. Solo cuenta como hecho si termina
   * bien; un fallo se reintenta en el siguiente tick y queda en el log.
   */
  const recallWeeklyIfDue = (): void => {
    if (!isWeeklyDue(new Date(), weeklyState.lastSent('recall-semanal'))) return;
    try {
      const dump = recallTelemetry.weeklyDump(new Date());
      weeklyState.markSent('recall-semanal', Date.now());
      if (dump) {
        // Lector del volcado: salud de recall en el log, aviso si degrada.
        const health = recallHealth(dump.summary);
        log.info('recall weekly dump written', {
          file: dump.file,
          total: dump.summary.total,
          health: health.line,
        });
        if (health.warn) log.warn('recall degradado esta semana', { health: health.line });
      } else log.info('recall weekly dump: no events this week');
    } catch (err) {
      log.warn('recall weekly dump failed', { err: String(err) });
    }
  };

  /**
   * «Revisar antes de aplicar» (botones de la ficha o `/evolucion revisar|parche|aplicar|
   * descartar [id]`): ver el candidato, su parche entero, aplicarlo como commit local o
   * descartarlo. Aplicar y descartar solo el dueño, en su chat privado.
   */
  const reviewEvolveCandidate = async (
    inbound: Inbound,
    action: string,
    id: string,
  ): Promise<void> => {
    if ((action === 'aplicar' || action === 'descartar') && !isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Solo el dueño, en su chat privado, puede aplicar o descartar cambios.', {
        quote: true,
      });
      return;
    }
    const candidate = id ? findCandidate(paths.state, id) : latestCandidate(paths.state);
    if (!candidate) {
      await say(
        inbound,
        id
          ? 'Ese candidato ya no está pendiente (aplicado, descartado o de otra copia).'
          : 'No hay ningún cambio de la auto-mejora pendiente de revisar.',
        { quote: true },
      );
      return;
    }
    try {
      if (action === 'revisar') {
        const review = reviewMessage(candidate);
        await say(inbound, review.text, { quote: true, buttons: review.buttons });
      } else if (action === 'parche') {
        const patch = readFileSync(candidate.patchFile, 'utf8');
        await say(inbound, fullPatchText(candidate, patch), {
          quote: true,
          buttons: reviewButtons(candidate.id).slice(1),
        });
      } else if (action === 'aplicar') {
        const r = await applyCandidate(candidate, gitIn(repoRoot()), ghIn(repoRoot()));
        await say(inbound, r.text, { quote: true });
      } else {
        const r = await discardCandidate(candidate, gitIn(repoRoot()));
        await say(inbound, r.text, { quote: true });
      }
    } catch (err) {
      await say(inbound, failedReply('No he podido hacerlo', err), { quote: true });
    }
  };

  const cmdEvolucion = async (inbound: Inbound, args: string): Promise<void> => {
    const a = args.trim();
    if (/^idea\b/i.test(a)) {
      try {
        addHypothesis(paths.state, a.replace(/^idea\s*/i, ''));
        await say(inbound, 'Anotada. La probará el próximo ciclo.', { quote: true });
      } catch (err) {
        await say(inbound, failedReply('No la he anotado', err), { quote: true });
      }
      return;
    }
    const review = /^(revisar|parche|aplicar|descartar)\b\s*(\S*)$/i.exec(a);
    if (review) {
      await reviewEvolveCandidate(inbound, (review[1] as string).toLowerCase(), review[2] ?? '');
      return;
    }
    if (/^ahora$/i.test(a)) {
      if (evolving) {
        await say(inbound, 'Ya hay un ciclo en marcha.', { quote: true });
        return;
      }
      await say(inbound, 'Lanzo un ciclo de auto-mejora. Tarda; te cuento al terminar.', {
        quote: true,
      });
      void runEvolveCycle(inbound.chatId);
      return;
    }
    preguntas.ask(chatKey(inbound), 'evolucion', {
      answer: (t) => (evolveNowAnswer(t) ? 'ahora' : null),
    });
    await say(inbound, describeLast(paths.state), { quote: true });
  };

  const cmdResumen = async (inbound: Inbound, args = ''): Promise<void> => {
    if (/^(hoy|dia|día|manana|mañana)$/i.test(args.trim())) {
      // El resumen de la mañana bajo demanda: misma composición, sin tocar el ritmo.
      if (!isOwnerDm(inbound, vigilanteOwnerId)) {
        await say(
          inbound,
          'El resumen del día solo está disponible en el chat privado del dueño.',
          {
            quote: true,
          },
        );
        return;
      }
      await answerBriefingOnDemand(briefingDeps, inbound.chatId, (text, buttons) =>
        say(inbound, text, { quote: true, ...(buttons ? { buttons } : {}) }),
      );
      return;
    }
    await say(inbound, await weeklyText(inbound.chatId), { quote: true });
  };

  const PAGE_WATCH_EVERY_MS = 2 * 60 * 60 * 1000;
  let stopped = false;
  const pageWatchTimer = setInterval(
    () => {
      if (stopped) return;
      try {
        for (const w of pageWatches.due(PAGE_WATCH_EVERY_MS)) void checkPageWatch(w.id);
      } catch (err) {
        log.warn('page watch tick failed', { err: String(err) });
      }
      if (stopped) return;
      for (const userId of allowed) void sendWeeklyIfDue(String(userId));
      const first = [...allowed][0];
      if (first !== undefined) void evolveIfDue(String(first));
      if (first !== undefined) void backupIfDue(String(first));
      if (envSwitchOn('PA_MEMORY_CONSOLIDATE')) void consolidateIfDue();
      // Resúmenes episódicos día/semana + cierre de sesiones inactivas,
      // solo con su interruptor; un fallo aquí no tumba el tic de fondo.
      if (envSwitchOn('PA_RESUMENES_EPISODICOS')) {
        try {
          const r = generarResumenesEpisodicos(memoryDb, { timeZone: localTimeZone() });
          if (r.cerradas || r.rollups) log.info('resúmenes episódicos', r);
        } catch (err) {
          log.warn('resúmenes episódicos fallaron; el daemon sigue', { err: String(err) });
        }
      }
      retentionTick();
      recallWeeklyIfDue();
    },
    10 * 60 * 1000,
  );
  pageWatchTimer.unref();
  // El resumen diario se comprueba cada minuto (antes, cada 2 h con las vigilancias).
  const stopDailyBriefing = startDailyBriefingTimer(briefingDeps);
  // Briefings de tarde/noche, seguimiento y feed: mismo tic de un minuto, todo
  // por el árbitro de silencio/ritmo (src/proactividad.ts).
  const stopProactividad = startProactividadTimer(proactividad);
  return {
    briefingDeps,
    briefingOwner,
    briefingWeather,
    cmdBriefings,
    cmdEvolucion,
    cmdFeed,
    cmdGym,
    cmdResumen,
    episodiosDelTurno,
    featureAsks,
    grillMe,
    proactividad,
    runEvolveCycle,
    isEvolving: () => evolving,
    stop: () => {
      stopped = true;
      clearInterval(pageWatchTimer);
      stopDailyBriefing();
      stopProactividad();
    },
  };
}
