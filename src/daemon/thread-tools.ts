/**
 * Registro de herramientas por hilo (threadTools) fuera de cli.ts (troceo
 * fase 2): la lista exacta que recibe el agente de cada conversación, con
 * los subsistemas del daemon inyectados. De aquí eligen los especialistas
 * de `delegate`, nunca de una lista más amplia.
 */

import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { fetchIcsText } from '../agenda/ics-fetch.js';
import { readLocalCalendar } from '../agenda/sources.js';
import { scanMail } from '../ahorro/escaner.js';
import type { imapMailSource } from '../ahorro/fuente-correo.js';
import { approvals } from '../approvals/broker.js';
import type { createAltavozPlayer } from '../audio/altavoz.js';
import { AUDIO_TELE_KV_KEY, audioTeleOn, tvCasterFromVault } from '../audio/tv-cast.js';
import type { ActionLog } from '../audit/log.js';
import { KINDLE_VAULT_KEY } from '../books/kindle.js';
import { SecretLibrary } from '../books/secret.js';
import { weatherConfigFromEnv } from '../briefing-daily.js';
import type { BrowserService } from '../browser/service.js';
import type { TelegramChannel } from '../channels/telegram.js';
import type { Inbound } from '../channels/types.js';
import { chatIdOf, chatNumberOf } from '../channels/types.js';
import { CompraStore, createCompraTool } from '../compra.js';
import type { RegistroConexiones } from '../conexiones/ficha.js';
import type { Config } from '../config.js';
import type { PersonalAgent } from '../core/agent.js';
import type { BackgroundJob } from '../core/background-delegate.js';
import { createProviderHandle } from '../core/provider.js';
import { MACHINE_TOOLS } from '../core/tool-registry.js';
import type { CreadosStore } from '../creados.js';
import { localTimeZone } from '../datecontext.js';
import type { Store } from '../db.js';
import type { BaseExpertos } from '../expertos/base.js';
import { expertoDesdeDocumentos } from '../expertos/turno.js';
import { loadInstalledFactoryTools } from '../factory/loader.js';
import type { PlaybookStore } from '../gestor/playbooks.js';
import type { GestorStore } from '../gestor/store.js';
import {
  createGithubAvisosTool,
  type githubAvisosConfig,
  githubAvisosEveryMs,
} from '../github-avisos.js';
import type { GoalStore } from '../goals/store.js';
import { googleCalendarReader } from '../google/calendar.js';
import type { OrdenesStore } from '../iphone/ordenes.js';
import { type WdaClient, wdaActivo } from '../iphone/wda.js';
import { createLlegadaTool, type LlegadaDeps } from '../llegada.js';
import { log } from '../log.js';
import { loadAccount as loadMailAccount, searchMail, sendMail } from '../mail/client.js';
import { loadReadMailAccount } from '../mail/idle.js';
import { readReplyThread, searchInbox } from '../mail/reader.js';
import { loadSendMailAccount } from '../mail/reply.js';
import { guardEmpleoTools } from '../mcp/empleo.js';
import { guardReaTools } from '../mcp/rea.js';
import type { AudioRecall } from '../media/recall.js';
import { curatedFor } from '../memoria-curada.js';
import type { DecisionLedger } from '../memory/decisions.js';
import type { DocMemory } from '../memory/docs.js';
import type { EntityGraphStore } from '../memory/entity-graph.js';
import type { RecallTelemetry } from '../memory/recall-telemetry.js';
import type { semanticFromEnv } from '../memory/semantic.js';
import type { SessionStore } from '../memory/sessions.js';
import type { MemorySnapshot } from '../memory/snapshot.js';
import type { WorkstreamStore } from '../memory/workstreams.js';
import { type MemoryStore, memoryScopesFor } from '../memory.js';
import { createMercadonaTool } from '../mercadona/pedido.js';
import { PuenteMovil, puenteActivo } from '../movil/puente.js';
import { RecibosFinalesMovil } from '../movil/recibos.js';
import { createTemasTool, type TemasStore, type tarjetasDeTemas } from '../noticias-temas.js';
import { createPaginaVivaTool, type PaginasVivas } from '../paginas-vivas.js';
import { paths } from '../paths.js';
import type { Gate } from '../permissions.js';
import { toolsForMode } from '../platform.js';
import { computerPlugin } from '../plugins/computer.js';
import { iphonePlugin } from '../plugins/iphone.js';
import { ocrLocalPlugin } from '../plugins/ocr.js';
import { tvPlugin } from '../plugins/tv.js';
import type { RoutineDeliveryStore } from '../routine-delivery.js';
import type { RoutineRunner } from '../routines.js';
import type { WindowsScreen } from '../screen/windows.js';
import type { ServiceStore } from '../services/store.js';
import { detectSkillEnv } from '../skills/env.js';
import type { RepeatTracker } from '../skills/repeats.js';
import type { SkillStore } from '../skills/store.js';
import { TaskBoard } from '../tasks/board.js';
import { createAccountsTool } from '../tools/accounts.js';
import { createSelfUpdateTool } from '../tools/actualizarme.js';
import { createAgendaTool } from '../tools/agenda.js';
import { createAhorroTool } from '../tools/ahorro.js';
import { createAireTool } from '../tools/aire.js';
import { createBoeTool } from '../tools/boe.js';
import { createBookTool } from '../tools/book.js';
import { createBrowserTool } from '../tools/browser.js';
import { createCalendarTool } from '../tools/calendar.js';
import { createCasaTool } from '../tools/casa.js';
import { createCheckoutPage, createCheckoutTool } from '../tools/checkout.js';
import { createCompromisosTool } from '../tools/compromisos.js';
import type { ActionGate } from '../tools/computer.js';
import { createConexionesLeerTool } from '../tools/conexiones-leer.js';
import { createDatosEsTool } from '../tools/datos-es.js';
import { createDecisionTool } from '../tools/decision.js';
import { createDeliveriesTool } from '../tools/deliveries.js';
import { createDivisasTool } from '../tools/divisas.js';
import { createDocsTool } from '../tools/docs.js';
import { createAskTool, createDoneTool } from '../tools/done.js';
import { createDownloadTool } from '../tools/download.js';
import { createEntregableTool } from '../tools/entregable.js';
import { createExpertosTool } from '../tools/expertos.js';
import { createFactoryTool } from '../tools/factory.js';
import { createFestivosTool } from '../tools/festivos.js';
import { createFetchTool, fetchPage, isFetchableResolved } from '../tools/fetch.js';
import { fsTools } from '../tools/fs.js';
import { createGasolinerasTool } from '../tools/gasolineras.js';
import { createGastosTool } from '../tools/gastos.js';
import { createGerarAiTool } from '../tools/gerarai.js';
import { createGestionTool } from '../tools/gestion.js';
import { createGoalTool } from '../tools/goal.js';
import { createGoogleTool } from '../tools/google.js';
import { createIphoneOrdenTool } from '../tools/iphone-orden.js';
import { createIphonePantallaTool } from '../tools/iphone-pantalla.js';
import { createLuzTool } from '../tools/luz.js';
import { createMailTool } from '../tools/mail.js';
import { createMailRulesTool } from '../tools/mail-rules.js';
import { createMediaTool } from '../tools/media.js';
import { createMemoryTool } from '../tools/memory.js';
import { createMovilControlTool } from '../tools/movil-control.js';
import { createOcrTool } from '../tools/ocr.js';
import { createOpenGymTool, type OpenGymDeps } from '../tools/opengym.js';
import { createPagoIphoneTool } from '../tools/pago-iphone.js';
import { createPreparaViajeTool } from '../tools/prepara-viaje.js';
import { createPriceWatchTool } from '../tools/price-watch.js';
import { createReminderTool, liveNextOf } from '../tools/reminder.js';
import { createRenfeCliTool } from '../tools/renfe-cli.js';
import { createResumenPdfTool } from '../tools/resumen-pdf.js';
import { createResumenVideoTool } from '../tools/resumen-video.js';
import { createRoutineTool } from '../tools/rutina.js';
import { createServiceTool } from '../tools/service.js';
import { createShellTool } from '../tools/shell.js';
import { createSkillsTool } from '../tools/skills.js';
import { createSpotifyTool } from '../tools/spotify.js';
import { createSystemTool } from '../tools/system.js';
import { createBrowserTaskTool } from '../tools/tarea-navegador.js';
import { createTasksTool } from '../tools/tasks.js';
import { createTraficoTool, type TraficoVistosStore } from '../tools/trafico.js';
import { createWeatherTool } from '../tools/weather.js';
import { createWebTool } from '../tools/web.js';
import { createWindowsTool } from '../tools/windows.js';
import { tvRequest } from '../tv/lgtv.js';
import { staleGuardedCaster, staleTvOrderNotice } from '../tv/stale-order.js';
import type { SkillUsage } from '../uso-funciones.js';
import type { Mutex } from '../utils.js';
import { vaultDelete, vaultGet, vaultSet } from '../vault.js';
import { isOwnerDm } from '../vigilante.js';
import type { WakeWordListener } from '../voice/wake.js';
import type { PageWatchStore } from '../watch/pages.js';
import type { SayFn } from './comandos-correo-ojo.js';
import { recentRequestsLabel } from './command-parse.js';
import { delegateTool } from './delegate-tool.js';
import { createLatidoTool, type Latidos } from './latido.js';
import { createSpecialistAsk } from './specialist-ask.js';
import { type ThreadOutputs, threadContext } from './thread-context.js';

/** Una conversación dentro de un chat (antes en cli.ts). */
export interface Thread {
  /** Stable key: chatKey + '#' + name. Also the browser profile and memory scope. */
  key: string;
  chatKey: string;
  name: string;
  agent: PersonalAgent;
  gate: Gate;
  /** Serialises turns inside this thread only. Threads run in parallel. */
  tail: Promise<unknown>;
  /** Bumped by /stop so a cancelled turn can tell it was cancelled. */
  generation: number;
  /** True while a turn is executing, not merely queued. */
  active: boolean;
  /** Cuándo empezó el turno en marcha (para el aviso de cola, daemon/busy-note.ts). */
  activeSince?: number;
  /** `activeSince` del turno por el que ya se avisó de que un mensaje queda en cola. */
  busyNoted?: number;
  /** `activeSince` del turno cortado con «⏹ Pararlo»: su respuesta ya no sale. */
  busyStopped?: number;
  /** Short label shown by /topics. */
  label: string;
  createdAt: number;
  /**
   * Recent messages received in this thread, verbatim (voice transcripts included, document
   * text excluded). Origin is NOT verified: forwarded text and other senders can be in here. Shown at a purchase confirmation so the
   * human compares them with the page. Not interpreted: no message is picked as "the" goal.
   */
  userRequests?: string[];
}

export interface ThreadToolsDeps {
  config: Config;
  desktop: boolean;
  store: Store;
  memory: MemoryStore;
  docMemory: DocMemory;
  memoryDb: DatabaseSync;
  goalsDb: DatabaseSync;
  sessions: SessionStore;
  workstreams: WorkstreamStore;
  decisionLedger: DecisionLedger;
  entityGraph: EntityGraphStore;
  snapshot: MemorySnapshot;
  temasStore: TemasStore;
  temasDeNico: () => string[];
  noticiasDeTemas: () => ReturnType<typeof tarjetasDeTemas>;
  skills: SkillStore;
  skillUsage: SkillUsage;
  skillRepeats: RepeatTracker;
  playbooks: PlaybookStore;
  adoptedServices: ServiceStore;
  actions: ActionLog;
  telegram: TelegramChannel;
  gymDeps: OpenGymDeps;
  screen: WindowsScreen;
  machine: Mutex;
  ocrAvailability: boolean;
  baseExpertos: BaseExpertos;
  recall: AudioRecall;
  altavozPlayer: ReturnType<typeof createAltavozPlayer>;
  currentWake: () => WakeWordListener | null;
  withMicrophone: <T>(fn: () => Promise<T>) => Promise<T>;
  browserFor: (threadKey: string) => BrowserService;
  mcpTools: AgentTool[];
  iphoneWda: () => WdaClient;
  iphoneOrdenes: OrdenesStore;
  iphoneCorreos: () => Promise<{ iphone: string; remitente: string } | null>;
  avisarDueno: (text: string) => Promise<void>;
  semanticRecall: ReturnType<typeof semanticFromEnv>;
  recallTelemetry: RecallTelemetry;
  pageWatches: PageWatchStore;
  paginasVivas: PaginasVivas;
  creados: CreadosStore;
  githubAvisosConf: ReturnType<typeof githubAvisosConfig>;
  ensureGithubAvisos: () => void;
  threadInbound: Map<string, Inbound>;
  threadOutputs: ThreadOutputs;
  startBackgroundDelegate: (thread: Thread, job: BackgroundJob) => boolean;
  inboundFor: (thread: Thread) => Inbound;
  esHiloDueno: (thread: Thread) => boolean;
  factorySyncs: Map<string, () => Promise<void>>;
  resumenProgress: (thread: Thread) => {
    show: (text: string) => Promise<void>;
    clear: () => Promise<void>;
  };
  conexiones: RegistroConexiones;
  ahorroFuenteCorreo: ReturnType<typeof imapMailSource>;
  pressUpdateButton: (
    data: string,
    isOwner: boolean,
  ) => Promise<import('../autoupdate-boton.js').UpdateButtonReply>;
  saveTvClientKey: (key: string) => Promise<void>;
  playbackSuppressMs: number;
  wakeTailMs: number;
  /**
   * Subsistemas que nacen DESPUÉS de registrar las herramientas en
   * serveCommand: se leen con getter al construir las tools de un hilo,
   * nunca al registrar (misma semántica tardía que el closure original).
   */
  readonly vigilanteOwnerId: number | null;
  readonly askOncePerTurn: (
    thread: Thread,
    summary: string,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  readonly askCheckout: (
    thread: Thread,
    action: string,
    summary: string,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  readonly say: SayFn;
  readonly goalStore: GoalStore;
  readonly gestorStore: GestorStore;
  readonly routineRunner: RoutineRunner;
  readonly routineDelivery: RoutineDeliveryStore;
  readonly traficoVistos: TraficoVistosStore;
  readonly latidos: Latidos;
  readonly llegadaDeps: () => LlegadaDeps;
  readonly sendToChat: (
    chatId: string,
    text: string,
    buttons?: Array<{ label: string; action: string }>,
  ) => Promise<unknown>;
  readonly personalAgenda: (inbound: Inbound, days?: number) => Promise<string>;
  readonly startLiveViewFromThread: (
    thread: Thread,
    source: 'screen' | 'camera',
    intervalMs: number,
  ) => Promise<string>;
  readonly stopLiveViewFromThread: (thread: Thread) => Promise<string>;
}

export function createThreadTools(deps: ThreadToolsDeps): (thread: Thread) => AgentTool[] {
  const {
    config,
    desktop,
    store,
    memory,
    docMemory,
    memoryDb,
    goalsDb,
    sessions,
    workstreams,
    decisionLedger,
    entityGraph,
    snapshot,
    temasStore,
    temasDeNico,
    noticiasDeTemas,
    skills,
    skillUsage,
    skillRepeats,
    playbooks,
    adoptedServices,
    actions,
    telegram,
    gymDeps,
    screen,
    machine,
    ocrAvailability,
    baseExpertos,
    recall,
    altavozPlayer,
    currentWake,
    withMicrophone,
    browserFor,
    mcpTools,
    iphoneWda,
    iphoneOrdenes,
    iphoneCorreos,
    avisarDueno,
    semanticRecall,
    recallTelemetry,
    pageWatches,
    paginasVivas,
    creados,
    githubAvisosConf,
    ensureGithubAvisos,
    threadInbound,
    threadOutputs,
    startBackgroundDelegate,
    inboundFor,
    esHiloDueno,
    factorySyncs,
    resumenProgress,
    conexiones,
    ahorroFuenteCorreo,
    pressUpdateButton,
    saveTvClientKey,
    playbackSuppressMs,
    wakeTailMs,
  } = deps;
  const threadTools = (thread: Thread): AgentTool[] => {
    const {
      vigilanteOwnerId,
      askOncePerTurn,
      askCheckout,
      say,
      goalStore,
      gestorStore,
      routineRunner,
      routineDelivery,
      traficoVistos,
      latidos,
      llegadaDeps,
      sendToChat,
      personalAgenda,
      startLiveViewFromThread,
      stopLiveViewFromThread,
    } = deps;
    const scope = () => thread.key;
    const computerGate: ActionGate = (call) =>
      thread.gate.check(thread.key, { ...call, actor: 'asistenta' });
    const ctx = threadContext({ key: thread.key, outputs: threadOutputs, gate: computerGate });
    // Lo que recibe de verdad el agente del hilo (modo y mutex incluidos): de aqui
    // eligen los especialistas de `delegate`, nunca de una lista mas amplia.
    let threadFinal: AgentTool[] = [];
    const all: AgentTool[] = [
      ...fsTools,
      createFetchTool(),
      // «Resume este vídeo» de YouTube o X: solo lee, el modelo normal del agente resume
      // y un aviso «🎧 Transcribiendo…» en el chat mientras se transcribe el audio.
      // «Resume este PDF» (enlace): descarga con la puerta pública, lee el texto y resume.
      createResumenPdfTool({
        complete: async () => {
          const handle = await createProviderHandle(config);
          const model = handle.modelFor('pa-resumen-pdf');
          return async (systemPrompt, user, opts) => {
            const reply = await handle.models.completeSimple(
              model,
              {
                systemPrompt,
                messages: [
                  { role: 'user', content: [{ type: 'text', text: user }], timestamp: Date.now() },
                ],
              },
              { maxTokens: opts.maxTokens, sessionId: 'pa-resumen-pdf', signal: opts.signal },
            );
            return reply.content
              .map((b) => (b.type === 'text' ? b.text : ''))
              .join('')
              .trim();
          };
        },
      }),
      createResumenVideoTool({
        cookiesFromBrowser: config.downloadCookiesBrowser,
        complete: async () => {
          const handle = await createProviderHandle(config);
          const model = handle.modelFor('pa-resumen-video');
          return async (systemPrompt, user, opts) => {
            const reply = await handle.models.completeSimple(
              model,
              {
                systemPrompt,
                messages: [
                  { role: 'user', content: [{ type: 'text', text: user }], timestamp: Date.now() },
                ],
              },
              { maxTokens: opts.maxTokens, sessionId: 'pa-resumen-video', signal: opts.signal },
            );
            return reply.content
              .map((b) => (b.type === 'text' ? b.text : ''))
              .join('')
              .trim();
          };
        },
        progress: resumenProgress(thread),
      }),
      createTemasTool({ store: temasStore, temas: temasDeNico, news: noticiasDeTemas }),
      createWebTool(config),
      createDoneTool(),
      createAskTool(),
      createShellTool(config, { selfRepo: fileURLToPath(new URL('../..', import.meta.url)) }),
      // «actualízate»: el actualizador aparte, nunca git pull / npm ci desde su propio shell.
      createSelfUpdateTool({
        allowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
        start: async () => {
          const { UPDATE_CALLBACK } = await import('../autoupdate-boton.js');
          return pressUpdateButton(UPDATE_CALLBACK, true);
        },
      }),
      // Especialistas: eligen de las herramientas finales de este hilo (threadFinal). Los
      // de PC/tele/casa preguntan en este chat cada acción, sin botones de «Siempre»; en
      // un turno del panel, en la tarjeta «Aprobaciones» del panel (daemon/specialist-ask.ts).
      delegateTool(
        config,
        () => threadFinal,
        createSpecialistAsk({
          panelTurn: () => threadOutputs.get(thread.key) !== undefined,
          viaChannel: (question, signal) => askOncePerTurn(thread, question, signal),
          broker: approvals,
          chatId: chatIdOf(thread.chatKey),
        }),
        (job) => startBackgroundDelegate(thread, job),
        // Los especialistas marcan «ocupada» a nombre de este chat (/stop de otro no los suelta).
        thread.chatKey,
      ),
      // Each thread has its own gate and its own session key, so batch sub-actions
      // are policed by THIS conversation's approvals and an unwired gate never
      // silently blocks every batch. `sendPhoto` is what lets the model put a
      // capture in the user's chat instead of only in its own context: a
      // screenshot the user cannot see is a screenshot nobody sent.
      // Gate y envío de capturas salen del contexto del hilo: en un turno del panel la
      // captura va al panel (thread-context.ts); en Telegram, igual que siempre.
      // Computer Use como plugin (src/plugins/computer.ts), mismo sitio en la lista.
      ...computerPlugin.tools({
        config,
        screen,
        ctx,
        channelPhoto: async (bytes, opts) => {
          const chatId = chatNumberOf(thread.chatKey);
          const threadId = inboundFor(thread).threadId;
          await telegram.action(chatIdOf(thread.chatKey), 'upload_photo');
          return telegram
            .sendPhotoBytes(chatId, bytes, threadId, opts)
            .then(() => true)
            .catch((err: unknown) => {
              log.warn('desktop screenshot send failed', { err });
              return false;
            });
        },
      }),
      createBrowserTool(browserFor(thread.key), scope, (png) =>
        ctx.sendPhoto(png, () =>
          telegram
            .sendPhotoBytes(chatNumberOf(thread.chatKey), png, inboundFor(thread).threadId)
            .then(() => true),
        ),
      ),
      createBrowserTaskTool(paths.state), // diario de tareas web reanudables
      // Buying something, from searching to the payment screen, with one question at
      // the end and no way through it: `confirm` takes no selector and `select` refuses
      // any button that reads as a charge. The buyer's details come from the vault by
      // name and never reach the model's context - see commerce/profile.ts.
      //
      // The page is the thread's own browser, not a second one: a second Chromium would
      // mean a second login session and a second set of domain approvals for the same
      // site, and the flow would walk into a wall the user had to open twice.
      createCheckoutTool({
        page: createCheckoutPage(browserFor(thread.key), scope),
        requireApproval: (action, summary, signal) => askCheckout(thread, action, summary, signal),
        goal: () => recentRequestsLabel(thread),
        maxAmountCents: 30_000,
      }),
      // The durable memory plus the model's own procedural skills. The snapshot is
      // what makes the model stop asking who the user is; the skills are what make it
      // stop re-deriving a procedure it already worked out.
      // El perfil (PERFIL.md) es del dueño: save_profile/profile/forget_profile solo
      // existen en su chat privado; en grupos y con otros usuarios no hay snapshot.
      createMemoryTool(
        memory,
        scope,
        () => (esHiloDueno(thread) ? snapshot : undefined),
        semanticRecall,
        sessions,
        () => curatedFor(() => esHiloDueno(thread)),
        {
          onRecall: (e) => recallTelemetry.record(e),
          // Recall transversal al dueño (P1-13): solo en su DM, sus otros
          // chats; la herramienta filtra, marca y topa (máx. 3).
          ownerRead: () => (esHiloDueno(thread) ? memory.scopes() : []),
          ownerId: () => vigilanteOwnerId,
          entityGraph,
        },
      ),
      createDocsTool(docMemory, scope, {
        // «Guarda mi carpeta de apuntes en mis documentos»: solo el dueño en su chat privado.
        folderAllowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
        semantic: semanticRecall,
        onRecall: (e) => recallTelemetry.record(e),
        ownerRead: () => (esHiloDueno(thread) ? docMemory.scopes() : []),
      }),
      // Lectura de GerarAI (tesis, cartera, alertas) con el vínculo /link + HMAC:
      // solo el dueño en su chat privado. Ver docs/gerarai-cliente.md.
      createGerarAiTool({
        docMemory,
        scopeOf: scope,
        allowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
        getConfig: async () => ({
          baseUrl: await vaultGet('gerarai:url'),
          secret: await vaultGet('gerarai:link-secret'),
          lecturaSecret: await vaultGet('gerarai:lectura-secret'),
        }),
      }),
      createDecisionTool({
        ledger: decisionLedger,
        workstreams,
        scopeOf: scope,
        inbound: () => {
          const live = threadInbound.get(thread.key);
          if (!live?.text) return undefined;
          return {
            messageId: live.messageId ?? '',
            userId: live.userId,
            text: live.text,
            receivedAt: live.receivedAt ?? '',
            authorised: live.authorised,
            scope: thread.key,
          };
        },
      }),
      createReminderTool({
        store,
        scopeOf: scope,
        sync: () => routineRunner.sync(),
        nextOf: liveNextOf(() => routineRunner.status()),
      }),
      // «Cada lunes a las 9 revisa el gasto y me avisas»: rutina de agente programada
      // (no un recordatorio): la hace Asistenta a su hora y el resultado llega al chat.
      createRoutineTool({
        store,
        scopeOf: scope,
        sync: () => routineRunner.sync(),
        nextOf: liveNextOf(() => routineRunner.status()),
      }),
      createLatidoTool({
        latidos,
        scopeOf: scope,
        chatIdOf: () => chatIdOf(thread.chatKey),
        timeZone: localTimeZone(),
      }),
      createGasolinerasTool({
        store,
        scopeOf: scope,
        sync: () => routineRunner.sync(),
        delivery: {
          set: (s, name, setting) => routineDelivery.set(s, name, setting),
          commit: (s, name, hash) => routineDelivery.commit(s, name, hash),
        },
      }),
      // «Avísame si sale algo en el BOE sobre X»: rutina que solo escribe si sale algo.
      createBoeTool({
        store,
        scopeOf: scope,
        sync: () => routineRunner.sync(),
        delivery: {
          set: (s, name, setting) => routineDelivery.set(s, name, setting),
          commit: (s, name, hash) => routineDelivery.commit(s, name, hash),
        },
      }),
      // «Avísame si baja de X»: mismo registro que /vigila, lecturas sin modelo.
      createPriceWatchTool({
        watches: pageWatches,
        scopeOf: () => inboundFor(thread).chatId,
        isFetchable: (url) => isFetchableResolved(url),
      }),
      createAgendaTool((days) => personalAgenda(inboundFor(thread), days)),
      createFestivosTool(),
      createConexionesLeerTool({
        registro: conexiones,
        broker: approvals,
        googleVault: { get: vaultGet, set: vaultSet, delete: vaultDelete },
      }),
      createDeliveriesTool({
        db: memoryDb,
        recentMail: async (since) => {
          const account = await loadMailAccount();
          return account ? searchMail(account, { since }, 60, 30_000) : null;
        },
      }),
      createWeatherTool(() => weatherConfigFromEnv()),
      // «¿Cómo está el aire?» / «¿hay polen?»: mismo sitio que el tiempo (o Gijón), solo lectura.
      createAireTool(() => weatherConfigFromEnv()),
      // «¿Cuánto son 120 dólares en euros?»: tipos del BCE, solo lectura.
      createDivisasTool(),
      // «Según mis apuntes de derecho…»: busca en sus apuntes por tema y cita archivo y página.
      createExpertosTool(baseExpertos, {
        allowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
        // «pasa el contrato de mis documentos a derecho»: el texto guardado al llegar.
        fromDocs: (ref) =>
          expertoDesdeDocumentos(
            docMemory.listIn(memoryScopesFor(scope()).read, 500),
            ref,
            join(paths.docs, 'mirror'),
          ),
      }),
      // «Hazme una página con mis gastos (y que se rehaga cada mañana)»: tarjeta Páginas del panel.
      createPaginaVivaTool({
        store: paginasVivas,
        allowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
      }),
      // «Hazme una gráfica de mis gastos», «pásamelo en Excel / en PDF»: el archivo se
      // genera en el PC (sin red) y va a esta conversación (al panel en un turno del panel).
      createEntregableTool({
        sendPhoto: (png) => {
          creados.guardar(png, 'grafica.png');
          return ctx
            .sendPhoto(png, () =>
              telegram
                .sendPhotoBytes(chatNumberOf(thread.chatKey), png, inboundFor(thread).threadId)
                .then(() => true),
            )
            .then(() => true)
            .catch((err: unknown) => {
              log.warn('entregable: no se pudo mandar la imagen', { err: String(err) });
              return false;
            });
        },
        sendDocument: (bytes, filename, caption) => {
          creados.guardar(bytes, filename);
          return ctx
            .sendFile({ bytes, name: filename }, () =>
              telegram
                .sendDocumentBytes(
                  chatNumberOf(thread.chatKey),
                  bytes,
                  filename,
                  caption,
                  inboundFor(thread).threadId,
                )
                .then(() => true),
            )
            .then(() => true)
            .catch((err: unknown) => {
              log.warn('entregable: no se pudo mandar el archivo', { err: String(err) });
              return false;
            });
        },
      }),
      // «Avísame cuando falle el CI de nicogarrr/asistenta»: avisos de GitHub sin tocar el .env.
      createGithubAvisosTool({
        kv: { get: (k) => store.kvGet(k), set: (k, v) => store.kvSet(k, v) },
        envRepos: () => githubAvisosConf?.repos ?? [],
        allowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
        onChange: () => ensureGithubAvisos(),
        everyMs: () => githubAvisosConf?.everyMs ?? githubAvisosEveryMs(),
      }),
      // «¿Cuánto he gastado este mes?»: los cobros que el Ojo ya apunta del correo; solo el dueño.
      // Google Calendar (escribir), Contactos y Drive con su OAuth; solo el dueño.
      createGoogleTool({
        google: () => ({ vault: { get: vaultGet, set: vaultSet, delete: vaultDelete } }),
        allowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
        // Si Google no lo apunta (sin conectar, permiso caducado…), el evento le llega en un
        // «📲 .ics» para añadirlo en el iPhone. Solo un fichero a su chat; nada se apunta.
        enviarIcs: (bytes, filename, caption) =>
          ctx
            .sendFile({ bytes, name: filename }, () =>
              telegram
                .sendDocumentBytes(
                  chatNumberOf(thread.chatKey),
                  bytes,
                  filename,
                  caption,
                  inboundFor(thread).threadId,
                )
                .then(() => true),
            )
            .then(() => true)
            .catch((err: unknown) => {
              log.warn('google: .ics no enviado', { err: String(err) });
              return false;
            }),
      }),
      // Spotify por API (PA_SPOTIFY_CLIENT_ID): «pon X», pausa, siguiente… solo el dueño.
      createSpotifyTool({
        spotify: () => ({
          env: process.env,
          vault: { get: vaultGet, set: vaultSet, delete: vaultDelete },
        }),
        allowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
      }),
      createAhorroTool({
        db: memoryDb,
        allowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
        scan: () => scanMail(memoryDb, ahorroFuenteCorreo),
      }),
      createGastosTool({
        db: memoryDb,
        allowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
        paginas: paginasVivas,
      }),
      // «¿Hay algo en la A-8?»: incidencias de la DGT en vivo, solo lectura.
      // «Avísame si cortan la AS-II»: rutina que solo escribe si aparece algo nuevo.
      createTraficoTool({
        store,
        scopeOf: scope,
        sync: () => routineRunner.sync(),
        delivery: {
          set: (s, name, setting) => routineDelivery.set(s, name, setting),
          commit: (s, name, hash) => routineDelivery.commit(s, name, hash),
        },
        vistos: {
          get: (s, name) => traficoVistos.get(s, name),
          set: (s, name, value) => traficoVistos.set(s, name, value),
        },
      }),
      // «/viaje Oviedo Madrid 2026-12-20»: trenes Renfe + tráfico DGT + tiempo +
      // festivo + choques de agenda, en una sola respuesta. Renfe solo se ofrece
      // aquí dentro (docs/prepara-viaje.md): sin inicio de sesión ni compra.
      createPreparaViajeTool({
        env: process.env,
        calendarSources: {
          readLocal: () =>
            isOwnerDm(inboundFor(thread), vigilanteOwnerId)
              ? readLocalCalendar(join(paths.state, 'calendar', 'local.ics'))
              : Promise.resolve(undefined),
          getUrl: () => vaultGet('calendar:icsUrl'),
          fetchText: (url) => fetchIcsText(url),
          readGoogle: () =>
            isOwnerDm(inboundFor(thread), vigilanteOwnerId)
              ? googleCalendarReader()()
              : Promise.resolve(undefined),
        },
      }),
      // Home Assistant local, solo si el dueño puso PA_HA_URL (token en el vault).
      ...(process.env.PA_HA_URL?.trim()
        ? [
            createCasaTool({
              config: async () => {
                const token = await vaultGet('homeassistant:token');
                const url = process.env.PA_HA_URL?.trim() ?? '';
                return token && url ? { url, token } : null;
              },
            }),
          ]
        : []),
      createDatosEsTool(),
      // Trenes: renfe-cli si está instalado (opcional); si no, datos_es. Ver THIRD_PARTY_NOTICES.md.
      createRenfeCliTool({
        store,
        scopeOf: scope,
        sync: () => routineRunner.sync(),
        delivery: {
          set: (s, name, setting) => routineDelivery.set(s, name, setting),
          commit: (s, name, hash) => routineDelivery.commit(s, name, hash),
        },
      }),
      createLuzTool({ store, scopeOf: scope, sync: () => routineRunner.sync() }),
      createAccountsTool(),
      createTasksTool({ board: new TaskBoard(join(paths.state, 'tareas.json')), scopeOf: scope }),
      // «cuando llegue a casa recuérdame…»: salta con la ubicación en directo (src/llegada.ts).
      createLlegadaTool(llegadaDeps(), () => thread.chatKey.split(':')[1] ?? ''),
      // «añade leche», «ya he comprado el pan»: la lista de la compra de este chat (/compra con botones).
      createCompraTool(
        new CompraStore(join(paths.state, 'lista-compra.json'), thread.chatKey),
        (url) =>
          fetchPage(url, { format: 'html', maxChars: 3_000_000, timeoutMs: 30_000 }).then(
            (p) => p.text,
          ),
      ),
      // «el pedido de Mercadona los lunes»: el día del aviso semanal (pedir y pagar van con botones).
      createMercadonaTool(join(paths.state, 'mercadona.json')),
      // «prepárame la cesta y la pago yo»: el carrito o el pago a Telegram con un botón que
      // lo abre en Safari (Apple Pay en el iPhone). Nunca paga (src/tools/pago-iphone.ts).
      createPagoIphoneTool(
        { send: (chatId, text, buttons) => sendToChat(chatId, text, buttons) },
        () => thread.chatKey.split(':')[1] ?? '',
      ),
      createMailRulesTool({ account: () => loadMailAccount() }),
      createGoalTool({
        goals: goalStore,
        scopeOf: scope,
        store,
        sync: () => routineRunner.sync(),
        workstreams,
        humanRepliedAfter: (scopeKey, sinceIso) =>
          sessions.hasHumanTurnSince(scopeKey, Date.parse(sinceIso)),
        ownerSurface: () => esHiloDueno(thread),
        ownerId: () => vigilanteOwnerId,
      }),
      // Compromisos rastreados (reservas/entregas/planes con fecha) en la misma
      // base que las metas; avisos fuera solo tras PA_COMPROMISOS_AVISOS y árbitro.
      createCompromisosTool({
        db: goalsDb,
        rutinaDb: memoryDb,
        ownerSurface: () => esHiloDueno(thread),
        ownerId: () => vigilanteOwnerId,
        scopeOf: scope,
        programados: (scopeKey) => [
          ...store
            .listRoutines(scopeKey)
            .filter((r) => r.schedule)
            .map((r) => ({
              tipo: (r.name.startsWith('objetivo:') ? 'objetivo' : 'rutina') as
                | 'objetivo'
                | 'rutina',
              nombre: r.name,
              cuando: r.schedule ?? '',
              activo: r.enabled,
              proximaAt: null,
              ultimaAt: r.lastRunAt,
            })),
          ...store.listTriggers(scopeKey).map((t) => ({
            tipo: 'disparador' as const,
            nombre: t.routine,
            cuando: `${t.event}: ${t.match}`,
            activo: t.enabled,
            proximaAt: null,
            ultimaAt: t.lastFiredAt,
          })),
        ],
      }),
      createGestionTool({ gestor: gestorStore, scopeOf: scope, playbooks, routines: store }),
      // Adopt a third-party service and serve it back privately (tailnet only):
      // proponer is free, instalar is always-ask in the Gate.
      createServiceTool({ services: adoptedServices, servicesDir: join(paths.state, 'services') }),
      createSkillsTool({
        store: skills,
        onUse: (id) => skillUsage.record(id),
        semantic: semanticRecall,
        repeats: skillRepeats,
        // Auto-chequeo con lo que hay de verdad (correo, calendario, herramientas).
        checkEnv: () =>
          detectSkillEnv({
            vault: (key) => vaultGet(key),
            hasLocalCalendar: () => existsSync(join(paths.state, 'calendar', 'local.ics')),
            toolNames: async () => [
              ...toolsForMode(all, desktop).map((t) => t.name),
              ...(await loadInstalledFactoryTools()).map((t) => t.name),
            ],
          }),
      }),
      // The tool factory: build -> subprocess test -> install with approval.
      // Installed tools are loaded right after agent creation (below), and an
      // install mid-chat lands on the next message via this onChange.
      createFactoryTool({
        onChange: () => {
          const sync = factorySyncs.get(thread.key);
          if (sync) void sync();
        },
      }),
      // Window and UI Automation inspection. Read-only, so it is not under the
      // machine mutex: two conversations may both look at the window list at once.
      createWindowsTool(),
      // Reading the screen as text: the vision model cannot always read what it sees,
      // and a control name it cannot read is a control it cannot click.
      createOcrTool({
        screenshotToFile: async () => {
          const shot = await screen.screenshot();
          const file = join(paths.voice, `ocr-${Date.now()}.jpg`);
          writeFileSync(file, shot.image);
          return file;
        },
        // Cached once per process: asking Windows whether it has an OCR engine costs a
        // PowerShell round trip, and the answer does not change while we run.
        ocrAvailable: async () => ocrAvailability,
      }),
      // What is in the calendar. Free, read-only and stale by design; see the tool.
      createCalendarTool({
        readLocal: () =>
          isOwnerDm(inboundFor(thread), vigilanteOwnerId)
            ? readLocalCalendar(join(paths.state, 'calendar', 'local.ics'))
            : Promise.resolve(undefined),
        getUrl: () => vaultGet('calendar:icsUrl'),
        fetchText: (url) => fetchIcsText(url),
        // Tu Google Calendar, como el local: solo en el chat privado del dueño.
        readGoogle: () =>
          isOwnerDm(inboundFor(thread), vigilanteOwnerId)
            ? googleCalendarReader()()
            : Promise.resolve(undefined),
      }),
      // «correo»: el buzón de Gmail, solo lectura y solo en el chat privado del dueño.
      createMailTool({
        allowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
        account: () => loadReadMailAccount(),
        search: (account, query, limit) => searchInbox(account, query, limit),
        read: (account, ref) => readReplyThread(account, ref),
        // Enviar: la Gate enseña el borrador exacto y pregunta cada vez.
        sendAccount: () => loadSendMailAccount(),
        send: (account, req) => sendMail(account, req),
      }),
      // The machine itself: volume, mute, lock, and how it is doing.
      createSystemTool(),
      // "Descarga este vídeo / pásame este PDF" with a link: yt-dlp for video sites, a
      // direct fetch for PDFs, sent back to the chat as MP4 or document.
      // Free and public-domain books (Gutenberg, Internet Archive): search, download as
      // EPUB, send to this chat and/or to the user's Kindle by email (approval each time).
      createBookTool({
        // Biblioteca Secreta por la cuenta de Telegram del usuario (userbot de
        // `pa books setup`): fallback cuando las fuentes de dominio publico no
        // tienen el libro. Perezoso: sin setup, la tool lo dice y sigue.
        secret: new SecretLibrary(),
        sendDocument: (bytes, filename, caption) =>
          ctx.sendFile({ bytes, name: filename }, () =>
            telegram
              .sendDocumentBytes(
                chatNumberOf(thread.chatKey),
                bytes,
                filename,
                caption,
                inboundFor(thread).threadId,
              )
              .then(() => true),
          ),
        saveKindleAddress: (address) => vaultSet(KINDLE_VAULT_KEY, address),
        kindle: {
          getAddress: async () => (await vaultGet(KINDLE_VAULT_KEY)) ?? null,
          loadAccount: loadMailAccount,
          send: sendMail,
          // Como las compras: marca «esperando aprobación» y la señal del turno retira
          // la pregunta con /stop o el turno cortado (solo deniega antes).
          requireApproval: (_action, summary, signal) =>
            askOncePerTurn(thread, `¿${summary}?`, signal),
        },
      }),
      createDownloadTool({
        onResult: (r) =>
          actions.record({
            actor: 'asistenta',
            action: 'descarga',
            target: r.host,
            result: r.ok ? 'ok' : 'error',
            detail: r.ok ? r.kind : r.reason,
          }),
        sendVideo: (bytes, seconds, label) =>
          ctx.sendFile({ bytes, name: `${label || 'video'}.mp4` }, () =>
            telegram
              .sendVideo(
                chatNumberOf(thread.chatKey),
                bytes,
                seconds,
                label,
                inboundFor(thread).threadId,
              )
              .then(() => true),
          ),
        sendDocument: (bytes, filename, caption) =>
          ctx.sendFile({ bytes, name: filename }, () =>
            telegram
              .sendDocumentBytes(
                chatNumberOf(thread.chatKey),
                bytes,
                filename,
                caption,
                inboundFor(thread).threadId,
              )
              .then(() => true),
          ),
        progress: (what) => telegram.action(inboundFor(thread).chatId, what),
        options: {
          cookiesFromBrowser: config.downloadCookiesBrowser,
          curlImpersonatePath: config.curlImpersonatePath,
        },
      }),
      // Audio, camera and microphone in ordinary language. Everything here is also a
      // slash command; the tool exists for "suéltame ese audio" and "grábame con mi
      // voz", which are requests about an attachment rather than commands.
      createOpenGymTool(gymDeps),
      createMediaTool({
        chatKey: thread.key,
        recall,
        downloadAudio: (fileId, limitBytes) => telegram.downloadFile(fileId, limitBytes),
        chatId: chatIdOf(thread.chatKey),
        maxEdge: config.screenshotMaxEdge,
        // Telegram's photo sender wants both dimensions together, and a caller that
        // knows neither has nothing useful to say about the size anyway.
        sendPhoto: (bytes, opts) =>
          ctx
            .sendPhoto(bytes, () => {
              const chatId = chatNumberOf(thread.chatKey);
              const threadId = inboundFor(thread).threadId;
              return opts?.width !== undefined && opts.height !== undefined
                ? telegram.sendPhotoBytes(chatId, bytes, threadId, {
                    width: opts.width,
                    height: opts.height,
                  })
                : telegram.sendPhotoBytes(chatId, bytes, threadId);
            })
            .then((sent) => (sent === true ? 'panel' : sent)),
        sendVideo: (bytes, seconds, label) =>
          ctx.sendFile({ bytes, name: `${label || 'video'}.mp4` }, () =>
            telegram
              .sendVideo(
                chatNumberOf(thread.chatKey),
                bytes,
                seconds,
                label,
                inboundFor(thread).threadId,
              )
              .then(() => true),
          ),
        sendVoice: (bytes, seconds) =>
          ctx.sendFile({ bytes, name: 'nota-de-voz.ogg' }, () =>
            telegram
              .sendVoiceBytes(
                chatNumberOf(thread.chatKey),
                bytes,
                inboundFor(thread).threadId,
                seconds,
              )
              .then(() => true),
          ),
        progress: (what) => telegram.action(inboundFor(thread).chatId, what),
        live: {
          start: (source, intervalSeconds) =>
            startLiveViewFromThread(thread, source, intervalSeconds * 1000),
          stop: () => stopLiveViewFromThread(thread),
        },
        withMicrophone,
        // The speakers are the microphone's other half. Quieten the listener before
        // the sound comes out or the agent answers its own playback.
        // «Reprodúcelo en la tele»: en caliente con el flag audio:tele (kv), como el
        // altavoz; apagado por defecto hasta el primer «/altavoz tele» (docs/audio-altavoz.md).
        // Un mensaje de Telegram viejo tampoco manda audio a la tele (src/tv/stale-order.ts).
        castToTv: staleGuardedCaster(
          (file) =>
            audioTeleOn(store.kvGet(AUDIO_TELE_KV_KEY))
              ? tvCasterFromVault(vaultGet, tvRequest, { saveClientKey: saveTvClientKey })(file)
              : Promise.resolve({
                  ok: false as const,
                  message:
                    'La tele no está activada para audio: actívala con «/altavoz tele» (queda guardado, sin tocar el .env).',
                }),
          () => staleTvOrderNotice(inboundFor(thread).sentAt, inboundFor(thread).receivedAt),
          (file) => rmSync(file, { force: true }),
        ),
        // Si la tele aceptó pero nunca bajó el fichero: aviso del firewall al chat.
        notifyChat: (text) => {
          void say(inboundFor(thread), text);
        },
        // /stop en este chat para también lo que «reprodúcelo en la tele» mandó (<2 min).
        onTeleCast: (stop, close) => altavozPlayer.noteTele(thread.chatKey, stop, close),
        beforePlayback: () => currentWake()?.suppress(playbackSuppressMs),
        afterPlayback: () => currentWake()?.suppress(wakeTailMs),
      }),
    ] as AgentTool[];

    // La tele LG se mira y se controla por SSAP (src/tv). Las acciones de solo
    // lectura NO entran en el mutex: mirar la tele no mueve la maquina y puede ir
    // en paralelo con una captura del escritorio. El estado de la ultima mirada
    // se guarda en la tabla kv de la Store, para que el agente sepa que habia en
    // pantalla sin volver a despertar la tele.
    // Un mensaje de Telegram viejo (Asistenta apagada) no mueve la tele: src/tv/stale-order.ts.
    all.push(
      ...tvPlugin.tools({
        store,
        staleOrder: () =>
          staleTvOrderNotice(inboundFor(thread).sentAt, inboundFor(thread).receivedAt),
      }),
    );
    // El iPhone (esp32-iphone-agent): pantalla por AirPlay y toques por ESP32.
    all.push(...iphonePlugin.tools({}));
    // iPhone por WebDriverAgent (experimental, PA_IPHONE_WDA=1): solo el dueño; cada toque pregunta.
    if (wdaActivo() && isOwnerDm(inboundFor(thread), vigilanteOwnerId)) {
      all.push(createIphonePantallaTool(() => iphoneWda()));
    }
    // Móvil por el puente Stardive-Windows (iPhone iCTRL / Android ADB, doble
    // llave PA_MOVIL_PUENTE=1 + token): solo el dueño; cada toque pregunta.
    if (puenteActivo() && isOwnerDm(inboundFor(thread), vigilanteOwnerId)) {
      all.push(
        createMovilControlTool(() => PuenteMovil.desdeEnv(), {
          recibos: new RecibosFinalesMovil(
            join(paths.state, 'movil', 'recibos.sqlite3'),
            (process.env.PA_MOVIL_PUENTE_TOKEN ?? '').trim(),
          ),
        }),
      );
    }
    // Órdenes al iPhone por correo: solo en el chat privado del dueño, y cada una pregunta.
    if (isOwnerDm(inboundFor(thread), vigilanteOwnerId)) {
      all.push(
        createIphoneOrdenTool({
          store: iphoneOrdenes,
          correos: iphoneCorreos,
          enviar: async (to, subject, text) => {
            const account = await loadMailAccount();
            if (!account) return { ok: false, error: 'no hay cuenta de correo' };
            return sendMail(account, { to: [to], subject, text });
          },
          avisar: (t) => avisarDueno(t),
        }),
      );
    }
    // OCR local opcional (PP-OCRv5 / GLM-OCR): sin PA_OCR_LOCAL=1 no aporta nada.
    all.push(...ocrLocalPlugin.tools({}));
    if (mcpTools.length)
      all.push(
        ...guardEmpleoTools(
          guardReaTools(mcpTools, () => isOwnerDm(inboundFor(thread), vigilanteOwnerId)),
        ),
      );

    // Only the tools that move the machine take the mutex. Wrapping read-only tools
    // would throw away the parallelism that makes multiple conversations worth having.
    const raw = toolsForMode(all, desktop);
    threadFinal = raw.map((tool): AgentTool => {
      if (!MACHINE_TOOLS.has(tool.name)) return tool;
      const inner = tool.execute.bind(tool);
      return {
        ...tool,
        execute: (id, params, signal, onUpdate) =>
          // El signal de pi viaja al mutex: /stop cancela también la cola.
          machine.run(() => inner(id, params, signal, onUpdate), signal),
      };
    });
    return threadFinal;
  };
  return threadTools;
}
