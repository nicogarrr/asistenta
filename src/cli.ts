// FIRST import, always: loads the optional .env before any module that
// captures process.env at evaluation time (paths.ts, log.ts). See envfile.ts.

import { createCalendarTriggerTick, startCalendarTriggers } from './calendar-trigger.js';
import { CIERRE_MENSUAL_SCOPE, leerCobrosCierre, runCierreMensualIfDue } from './cierre-mensual.js';
import {
  BOOKS_USAGE,
  OPENGYM_PAIR_USAGE,
  OPENGYM_USAGE,
  STOP_USAGE,
  WATCHDOG_USAGE,
} from './cli-uso.js';
import { alCaerConexion, entregarAvisosPendientes } from './conexion-caida.js';
import { comandoConexiones } from './conexiones/comando.js';
import { RegistroConexiones, vaultTokenStore } from './conexiones/ficha.js';
import { atenderConexiones, CB_HISTORIAL, crearBotonConexiones } from './conexiones/panel.js';
import { persistenciaEnFichero, persistenciaUsosEnFichero } from './conexiones/persistencia.js';
import { manejarTokenPegado } from './conexiones/token-pegado.js';
import { resolveHarness } from './core/harness.js';
import { doneCheckLine } from './core/hecho.js';
import { resolveModelCaps } from './core/models.js';
import { RouteStore, routeAfterTurn, routesOn } from './core/rutas.js';
import { CREADOS_MAX_FIJADOS, CreadosStore } from './creados.js';
import {
  learnNameAnswer,
  PreguntasPendientes,
  routineNameAnswer,
  SI_RESPUESTA,
} from './daemon/pregunta-pendiente.js';
import {
  ERASE_BUSY_ASK,
  ERASE_PROMPT,
  EraseConfirm,
  eraseChat,
  eraseSummary,
} from './erase-command.js';
import {
  chatRepos,
  createGithubAvisosTool,
  GithubAvisos,
  githubAvisosConfig,
  githubAvisosEveryMs,
  githubTokenSource,
  githubTriggerNote,
  startGithubAvisos,
} from './github-avisos.js';
import { metasComando } from './goals/metas.js';
import { corregirRecuerdoPanel, olvidarRecuerdoPanel } from './memoria-panel.js';
import {
  formatModelos,
  ModelChoiceStore,
  modelSwitchWarnings,
  parseModelo,
} from './model-choice.js';
import { createPaginaVivaTool, PaginasVivas, panelPagina, panelPaginas } from './paginas-vivas.js';
import {
  cleanProjectPath,
  ProjectContextStore,
  projectAnswer,
  projectLinkedReply,
  projectStateReply,
} from './project-context.js';
import {
  compactarRetryTarget,
  compactForRetry,
  formatTokens,
  LastTurns,
  RETRY_BUTTON_LABEL,
  RETRY_STALE_TEXT,
  retryMatches,
  retryTarget,
  rewindLastTurn,
} from './retry-turn.js';
import { enviarAvisosCompromisos } from './seguimiento/avisos.js';
import { CompromisoStore } from './seguimiento/compromisos.js';
import { arrancaSenuelo, SENUELO_AVISO_FILE } from './senuelo-arranque.js';
import { fileFallbackText, foldAccents, sliceSafe } from './text.js';
import { startWebhookServer, webhookConfig } from './webhook.js';
import './envfile.js';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { loadCalendar } from './agenda/ics.js';
import { fetchIcsText } from './agenda/ics-fetch.js';
import { readAgendaOverview } from './agenda/overview.js';
import { readLocalCalendar } from './agenda/sources.js';
import { buildAgenda, calendarDaysFor } from './agenda/unified.js';
import { scanMail } from './ahorro/escaner.js';
import { estimateDueAt, hasDateSignal } from './alerts/due.js';
import { FollowupTracker, ownerDmFollowups, ownerDmKeyFor } from './alerts/followups.js';
import { ArbitroAvisos } from './arbitro-avisos.js';
import {
  altavozConfirmText,
  altavozVoiceReplyEnabled,
  routeInboundToAltavoz,
  routeReplyToAltavoz,
} from './audio/altavoz-inbound.js';
import { ActionLog } from './audit/log.js';
import { answerPendingNovedades } from './autoupdate-novedades.js';
import {
  BackupMirrorError,
  backupMirrorNotice,
  isBackupDue,
  localBackupDone,
  runBackup,
} from './backup.js';
import {
  BACKUP_PASSPHRASE_KEY,
  BACKUP_PASSPHRASE_MIN_LENGTH,
  backupEncryptionEnabled,
} from './backup-crypto.js';
import { KINDLE_VAULT_KEY } from './books/kindle.js';
import {
  BOOT_NOTICE_FILE,
  bootBanner,
  maybeSendBootNotice,
  telegramBotSend,
} from './boot-notice.js';
import { BoundedMap } from './bounded-map.js';
import { BrowserService, ownerBrowserProfileKey } from './browser/service.js';
import { EMAIL_CHANNEL, emailAuditRecord, taintEmailTurn } from './channels/email.js';
import { setupEmailChannel } from './channels/email-setup.js';
import { MessageJournal } from './channels/message-journal.js';
import { setupSignalChannel } from './channels/signal.js';
import { setupWhatsAppChannel } from './channels/whatsapp.js';
import {
  cleanForTelegram,
  friendlyError,
  isAgendaTitle,
  isCronTitle,
  isReminderTitle,
  isStatusTitle,
  isWatchListTitle,
  marksCardTitle,
  marksWithTitles,
  progressNote,
  shorten,
  stripVoicePrefix,
} from './channels/formatters.js';
import { ChannelRegistry } from './channels/registry.js';
import type { TelegramChannel } from './channels/telegram.js';
import {
  InboundReceipt,
  LiveNote,
  RECEIPT_READ_TEXT,
  receiptKind,
  receiptStartsFor,
  receiptStartText,
  voiceHeardText,
} from './channels/telegram-receipts.js';
import { quickReplyButtons } from './channels/telegram-respuestas.js';
import type {
  AlbumAudio,
  AlbumDocument,
  ChannelAudio,
  Inbound,
  Outbound,
} from './channels/types.js';
import { chatIdOf, chatKey, chatNumberOf, parseChatKey } from './channels/types.js';
import { ChatTitulos } from './chat-titulos.js';
import { aplicarClaveGo } from './clave-panel.js';
import { type Config, loadConfig, resetConfigForTests } from './config.js';
import { type ControlStartup, controlledDaemon } from './controlled-daemon.js';
import type { AgentRunResult } from './core/agent.js';
import { PersonalAgent } from './core/agent.js';
import {
  attentionAvailable,
  attentionRoute,
  createAttentionJudge,
} from './core/attention-model.js';
import {
  chatReplyText,
  isOutageError,
  MODEL_ERROR_ACTION_LABEL,
  MODEL_ERROR_QUESTION,
  type ModelErrorAction,
  modelErrorCard,
  modelErrorFollowUp,
  modelErrorMark,
} from './core/friendly-error.js';
import { countUnverifiedInSummaries, dedupeNewFacts, splitCaducidad } from './core/history.js';
import {
  checkProviderKey,
  createProviderHandle,
  fallbackChainIds,
  goHeaders,
  isOpenCodeEndpoint,
} from './core/provider.js';
import { createDelegateWiring } from './core/subagent-wiring.js';
import { baseTools, MACHINE_TOOLS } from './core/tool-registry.js';
import { horarioEnLista, programadaRutinaEs } from './cron/cadencia.js';
import { parseNatural, parseNaturalConCadencia } from './cron/scheduler.js';
import {
  AUTO_RETRY_DELAYS_MS,
  AUTO_RETRY_GAVE_UP,
  AutoRetries,
  autoRetryNote,
} from './daemon/auto-retry.js';
import { briefingHourFor } from './daemon/briefing-quiet.js';
import { capturaDeLaPagina, sigueLaTareaEnCurso } from './daemon/captura-tarea.js';
import { CloseLoop, closedLine } from './daemon/close-loop.js';
import { buildCommandTable, dispatchCommand } from './daemon/commands.js';
import { createGoalNotifySend } from './daemon/goal-notify.js';
import { createGoalTickExecute } from './daemon/goal-tick.js';
import {
  beginInbound,
  cachedFullReply,
  canJoinMessageBatch,
  closeMessageBatch,
  linkAlbumPieces,
  mergeBatchedInbounds,
  queueMessageTurn,
  queueThreadTurn,
  resolveInboundThread,
  routeInboundControl,
  sinMencionDelBot,
  threadForSentIds,
} from './daemon/inbound.js';
import { LatencyStats, latencyLine } from './daemon/latency.js';
import {
  createLatidoTool,
  Latidos,
  latidoLine,
  latidoListRequest,
  latidoRoutineName,
  latidoStopRequest,
} from './daemon/latido.js';
import { learnFromRun } from './daemon/learn-from-run.js';
import { runPanelChat, type TurnOutput, withSpecialistNote } from './daemon/panel-chat.js';
import { ParcelCheckIn, parcelAnswerReply } from './daemon/parcel-checkin.js';
import { ProgressMilestones } from './daemon/progress-milestone.js';
import { createPurchaseApprovals } from './daemon/purchase-approvals.js';
import { durableMessageThread, openReplyThreadStore } from './daemon/reply-threads.js';
import {
  accionDeDisparo,
  chatIdOfScope,
  createRoutineFire,
  deliverMissedThenStart,
} from './daemon/routine-fire.js';
import { RoutineResendQueue } from './daemon/routine-resend-queue.js';
import { createRoutineTask } from './daemon/routine-task.js';
import { RoutineStops, runStoppable } from './daemon/rutina-parar.js';
import { createSpecialistAsk, denySpecialistAsksForChat } from './daemon/specialist-ask.js';
import { TareasAgente, tareasAgenteTickMs } from './daemon/tareas-agente.js';
import { DraftStream } from './daemon/telegram-stream.js';
import { ThreadOutputs, threadContext } from './daemon/thread-context.js';
import { evictIdleThreads as evictThreads } from './daemon/thread-evict.js';
import { TurnAck, TurnSetbacks } from './daemon/turn-ack.js';
import { parseVerdict, TurnWatchdog, turnWatchdogScan } from './daemon/turn-watchdog.js';
import { UpdateJournal } from './daemon/update-journal.js';
import { pideVoz } from './daemon/voice-ask.js';
import { voiceSideInbound, voiceUtteranceTurn } from './daemon/voice-turn.js';
import { applyConfiguredTimeZone, localDay, localTimeZone, wallHourMinute } from './datecontext.js';
import { Store } from './db.js';
import { formatWakes, recordWake, wakesReport } from './despertares.js';
import { announceDropped, DROPPED_NOTICE_EVERY_MS } from './dropped-notice.js';
import { ASK_QUEUED, ASK_QUEUED_BUSY, handleFeatureAsk } from './evolve/ask.js';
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
} from './evolve/review.js';
import { addHypothesis, describeLast, isEvolveDue, runEvolution } from './evolve/run.js';
import { repoRoot } from './evolve/worktree.js';
import { BaseExpertos, sePuedeLeer } from './expertos/base.js';
import { panelApuntes } from './expertos/panel.js';
import {
  expertoDesdeDocumentos,
  notaApuntes,
  temaParaAnadir,
  textoComandoExperto,
} from './expertos/turno.js';
import { createFactorySync, loadInstalledFactoryTools } from './factory/loader.js';
import { createHolidayCheck, createProximoFestivo } from './festivos-rutinas.js';
import { PlaybookStore } from './gestor/playbooks.js';
import { effectOverrideReason, GestorStore } from './gestor/store.js';
import { GoalNotifier, NOTIFY_FLUSH_INTERVAL_MS, goalNotifyTarget } from './goals/notify.js';
import { GoalRunner } from './goals/runner.js';
import { GoalStore, splitGoalScope } from './goals/store.js';
import { googleCalendarReader } from './google/calendar.js';
import { borrarEvento, crearEvento, eventoDeInvitacion, moverEvento } from './google/workspace.js';
import { icsDeEvento, icsNombre } from './ics.js';
import { LEARN_END_RESPUESTA, LearnRecorder } from './learn.js';
import { assertNotRunning, installLifecycle } from './lifecycle.js';
import { endpointKind, llmHealthCommand, providerKeyFor, providerKeySource } from './llm-health.js';
import { log, logFile, redact } from './log.js';
import { configurarAdjuntos, raicesPorDefecto } from './mail/adjuntos.js';
import { loadAccount as loadMailAccount, searchMail, sendMail } from './mail/client.js';
import { pollGmailCommandMail } from './mail/command-inbox.js';
import { activeDeliveries } from './mail/deliveries.js';
import { briefingDeliveries } from './mail/deliveries-text.js';
import { type IdleCursor, loadReadMailAccount, MailIdleTransport } from './mail/idle.js';
import { listReplyInbox, readReplyThread, resolveReplyCard, searchInbox } from './mail/reader.js';
import { loadSendMailAccount, replyOnOwnerRequest } from './mail/reply.js';
import { mailStatus } from './mail/status.js';
import { mailAttentionText } from './mail/triage.js';
import { createMailTriggerFeed, kvSeenIds } from './mail/trigger.js';
import type { MailMessage } from './mail/types.js';
import {
  necesitaIdle,
  setVigilarLigero,
  textoVigilar,
  trasAvisos,
  vigilarLigero,
  vigilarOrden,
} from './mail/vigilar-ligero.js';
import { findCurlImpersonate } from './media/download.js';
import { AudioRecall } from './media/recall.js';
import { curatedFor, curatedMemory } from './memoria-curada.js';
import {
  archivarEpisodios,
  asegurarCarpetaMemoria,
  diaLocal,
  episodioPermitido,
  escribirIndiceMemoria,
  notaEpisodiosRecientes,
  registrarEpisodio,
  resumenCarpetaMemoria,
  textoCarpetaMemoria,
} from './memory/carpeta.js';
import { consolidationDue, runConsolidation } from './memory/consolidate.js';
import { DecisionLedger } from './memory/decisions.js';
import { canExtract, DocMemory, extractText as extractDocText } from './memory/docs.js';
import { upcomingDates } from './memory/fechas.js';
import { imageExtension, imageNote, ocrImageBytes } from './memory/images.js';
import {
  IMPORT_FILE_MAX_BYTES,
  IMPORT_PREFIX,
  IMPORT_PROMPT,
  ImportsPendientes,
  importAnswer,
  importDoneLine,
  importPreview,
  importTextFromFile,
  isImportFile,
  isImportPaste,
  planImport,
} from './memory/importar.js';
import { formatInstinctsNote, InstinctStore } from './memory/instincts.js';
import { instinctsCommand, instinctsSummaryLine } from './memory/instincts-command.js';
import {
  correctionHint,
  forgetLearnedRule,
  forgetRuleWords,
  formatLearnedRules,
  learnCorrectionsEnabled,
  learnedRules,
  learnedRulesCommand,
  learnFromTurn,
} from './memory/learned-rules.js';
import { detectMemoryWorthy } from './memory/nudges.js';
import {
  aboutMeText,
  aboutTopicRequest,
  alreadySaid,
  factSavedLine,
  forgetRequest,
  forgotLine,
  isAboutMeRequest,
  RecentFacts,
  SAID_PREFIX,
  statedFact,
  supersededBy,
} from './memory/owner-facts.js';
import { answerOwnerQuestion } from './memory/owner-questions.js';
import { ownerQuietHours } from './memory/owner-quiet.js';
import {
  ownerInstinctScopes,
  ownerInstinctWriteScope,
  ownerReadScopes,
} from './memory/owner-scopes.js';
import { RecallTelemetry, recallHealth } from './memory/recall-telemetry.js';
import { aboutTopicAnywhere } from './memory/recuerdas.js';
import { contradictionsReply } from './memory/review.js';
import { semanticFromEnv } from './memory/semantic.js';
import { SessionStore } from './memory/sessions.js';
import { ENTRY_SEPARATOR, MemorySnapshot } from './memory/snapshot.js';
import { NudgeTracker } from './memory/usermodel.js';
import { WorkstreamStore } from './memory/workstreams.js';
import {
  abrirMemoriaPrincipal,
  looksLikeCredential,
  type MemoryStore,
  memoryScopesFor,
  panelMemoryEntries,
  panelMemoryReadScopes,
  panelMemoryScopeDefault,
} from './memory.js';
import { browserTransport, buscarProductos } from './mercadona/api.js';
import {
  avisoSemanal,
  createMercadonaTool,
  fijarDia,
  MERCA_PREFIX,
  type MercadonaDeps,
  mercadonaIntent,
  mercadonaPress,
  pagoEnWeb,
  textoAjustes,
} from './mercadona/pedido.js';
import { aplicarModeloPanel, MODELOS_PANEL } from './modelos-panel.js';
import {
  createTemasTool,
  noticiasOrden,
  type Resumidor,
  resumirTemas,
  TemasStore,
  tarjetasDeTemas,
  temasDelPerfil,
} from './noticias-temas.js';
import { type OcrMode, parseOcrMode, runOcrJob } from './ocrdoc/job.js';
import { createOcrEspera, OCR_SIN_ARCHIVO, ocrWordsMode } from './ocrdoc/palabras.js';
import { OcrFolderWatcher, watchModeFromEnv } from './ocrdoc/watcher.js';
import { windowsDeps } from './ocrdoc/windows.js';
import { describeBusy, openBusyItems, releaseBusyOpenedBefore, trackBusyIn } from './ocupada.js';
import { inQuietHours, type QuietHours } from './ojo.js';
import {
  createDownloadsController,
  getDownloadsEnabled,
  resolveDownloadsDir,
  setDownloadsEnabled,
} from './ojo-downloads.js';
import { AttentionQueue } from './ojo-events.js';
import {
  activateRule,
  deleteRule,
  dismissNotice,
  formatRules,
  ignoraAnswer,
  listRules,
  rulesAnswer,
} from './ojo-ignore.js';
import {
  DOWNLOADS_DIR_ASK,
  DOWNLOADS_OFF_TEXT,
  downloadsDirAnswer,
  downloadsDirMissingText,
  downloadsDirSavedText,
  MEMORIA_FORGET_ASK,
  memoriaForgetAnswer,
  OJO_OFF_HINT,
  ojoOffAnswer,
  ojoOnAnswer,
  SCREEN_OFF_TEXT,
  WIDE_EXAMPLE,
} from './ojo-respuestas.js';
import {
  getScreenEnabled,
  type ScanOutcome,
  scanScreenOnce,
  screenStatusText,
  setScreenEnabled,
} from './ojo-screen.js';
import { openGymCliError, openGymPaired } from './opengym/cli-text.js';
import { OpenGymError } from './opengym/client.js';
import { makeOpenGymClient, NOT_CONFIGURED, pairOpenGym } from './opengym/setup.js';
import { ensureDirs, paths, REPO_DIR } from './paths.js';
import { launchPausaHelper, pausaPcButtons } from './pausa-cli.js';
import {
  type Comprobacion,
  clearPausa,
  createPausaConfirm,
  informarLevantado,
  LAUNCH_FAILED as PAUSA_LAUNCH_FAILED,
  writePausa,
} from './pausa-pc.js';
import { Gate, runPermisosCommand } from './permissions.js';
import { AskFirstStore, askFirstFromText, runAskFirstCommand } from './preguntar-antes.js';
import { migrateLocalPresetPin } from './preset-migration.js';
import { deepResearch, renderReport } from './research/deep-research.js';
import {
  parseWideArgs,
  renderWideReport,
  WIDE_MAX_ITEMS,
  wideCsvAttachment,
  wideResearch,
  wideResearchEnabled,
} from './research/wide-research.js';
import { routineHistoryAt } from './routine-history.js';
import { type ScriptEvent, scriptsCommand, UserScripts } from './scripts-eventos.js';
import { drainThreadTails } from './shutdown-drain.js';
import { skillsCatalogReply } from './skills/catalog.js';
import { curateSkills } from './skills/refine.js';
import {
  fetchSkillIndex,
  formatSkillSearch,
  type SkillIndexEntry,
  searchSkillIndex,
  skillPickAnswer,
} from './skills/search.js';
import { openSqlite } from './sqlite.js';
import {
  checkTelegramToken,
  SERVE_TELEGRAM_RETRY_DELAYS_MS,
  startupFailureMessage,
  withInboundFailureReply,
} from './startup.js';
import { WebDemoRecorder, webDemoFollowUp } from './teach-demo-web.js';
import {
  buildTriggerPrompt,
  formatTriggerList,
  parseEventoMatch,
  parseTriggerAdd,
  TriggerEngine,
} from './triggers.js';
import {
  CONVERSACION_OFF_HINT,
  conversacionOffAnswer,
  corteAnswer,
  corteAsk,
  MIC_CLOSED_ASK,
  MIC_OFF_TEXT,
  WAKE_AGAIN_ASK,
} from './wake-texts.js';

/**
 * Never-writable paths, in every mode: the user's secrets, the OS, and the
 * parts of this repo that guard the agent itself (protectedRepoPaths locates
 * the repo from the module's own URL, so any cwd works). The self-improve
 * loop runs through these same gates: it can improve any code except the code
 * that keeps it honest. This guards path-carrying tools (write/edit); shell
 * commands that write files are a separate, unsolved surface - partial
 * protection, not a full cage.
 */
/**
 * Tool `delegate` (multi-agente). El hijo solo recibe herramientas de lectura del
 * padre, con Gate propia sin approver: ver core/subagent-wiring.ts. Un pool por
 * proceso para que los limites de concurrencia valgan para todos los hilos.
 */
let delegateWiring: ReturnType<typeof createDelegateWiring> | undefined;
/**
 * Con `threadTools`, los especialistas (correo, calendario…) eligen de las
 * herramientas de ESE hilo, con sus propias comprobaciones; el pool es el mismo.
 */
/** Herramientas de solo lectura del proceso para un hijo genérico (delegate las vuelve a filtrar). */
function defaultDelegateParentTools(config: Config): AgentTool[] {
  return [...fsTools, createFetchTool(), createWebTool(config)] as AgentTool[];
}

function delegateTool(
  config: Config,
  threadTools?: () => readonly AgentTool[],
  approve?: (question: string) => Promise<boolean>,
  background?: (job: BackgroundJob) => boolean,
  owner?: string,
): AgentTool {
  delegateWiring ??= createDelegateWiring({
    config,
    protectedPaths: protectedPaths(),
    secretPaths: secretStatePaths(),
    secretFiles: secretFilePaths(),
    parentTools: () => defaultDelegateParentTools(config),
  });
  return threadTools
    ? delegateWiring.forThread(threadTools, approve, background, owner)
    : delegateWiring.tool;
}

import { confirmacionCalendario, preguntaFechaPasada } from './agenda/calendario-pasado.js';
import { respuestaCalendarioPasado } from './agenda/calendario-respuesta.js';
import { parseFechaCalendarioDicha, parseTramoCalendario } from './agenda/fecha-natural.js';
import { appendEvent, localUidHash } from './agenda/write.js';
import { AhorroEscaneo } from './ahorro/escaneo.js';
import { imapMailSource } from './ahorro/fuente-correo.js';
import {
  fetchGerarAiResumen,
  geraraiResumenConfigFromEnv,
  mockGerarAiResumen,
} from './alerts/gerarai-resumen.js';
import { type AlertInbox, startAlertInbox } from './alerts/inbox.js';
import { handleLinkCommand, LINK_SECRET_MIN_LENGTH } from './alerts/link-gerarai.js';
import { approvals } from './approvals/broker.js';
import {
  ALTAVOZ_USAGE,
  AltavozStore,
  altavozStatusText,
  altavozWords,
  createAltavozPlayer,
  parseAltavozArgs,
  stopReplyText,
} from './audio/altavoz.js';
import {
  AUDIO_TELE_KV_KEY,
  audioTeleOn,
  tvCasterFromVault,
  tvStopperFromVault,
} from './audio/tv-cast.js';
import { verifyCallAudit } from './audit/calls.js';
import { detectCapture, pidioAdjunto, ultimaRespuesta } from './bandeja/captura.js';
import {
  bandejaCommand,
  bandejaSlowSub,
  captureAndAck,
  captureOn,
  icsAviso,
} from './bandeja/comando.js';
import {
  autoKindle,
  deliverToKindle,
  type KindleTarget,
  kindleReplyWord,
  kindleSettings,
} from './bandeja/kindle.js';
import { type BandejaComplete, BandejaQueue, type ProcesarDeps } from './bandeja/procesar.js';
import { bandejaMaxMinutes, type DigestDeps, startDigestTimer } from './bandeja/resumen.js';
import { type BandejaItem, BandejaStore } from './bandeja/store.js';
import { SecretLibrary } from './books/secret.js';
import {
  agendaTodayLines,
  answerBriefingOnDemand,
  briefingSpeaker,
  composeDailyBriefing,
  type DailyBriefingDeps,
  followupsDue,
  pickImportantMail,
  scheduledForToday,
  startDailyBriefingTimer,
  stopBriefingVoice,
  weatherConfigFromEnv,
} from './briefing-daily.js';
import { briefingDoctorLine, briefingHour, envOn } from './briefing-env.js';
import { answerBtw, BTW_USAGE, btwFromText } from './btw.js';
import { permisosListaReply } from './channels/permisos-lista.js';
import { helpReply, startText, startWelcomeDue } from './channels/telegram-help.js';
import {
  cacheFullReply,
  commandButton,
  isMoreRequest,
  moreButton,
  takeFullReply,
  tooBigForBotDownload,
} from './channels/telegram-shared.js';
import {
  CommandRoutineStore,
  commandRoutinesEnabled,
  fireCommandRoutine,
  isCommandRoutine,
} from './command-routine.js';
import {
  CompraStore,
  compraIntent,
  compraPress,
  createCompraTool,
  itemsFromText,
  recetaACompra,
  runCompraIntent,
} from './compra.js';
import {
  type BudgetBrakeRun,
  BudgetBrakeStore,
  budgetBrakeDecision,
  budgetStatusLine,
  budgetWarningText,
  cheapModelFor,
  parseBudgetOwnerIntent,
} from './core/budget-brake.js';
import { fetchGoQuota } from './core/go-quota.js';
import {
  dailyBudgetExceeded,
  recentTurns,
  recordUsage,
  usageReport,
  usageToday,
} from './core/usage.js';
import {
  formatGoQuota,
  formatTurnList,
  formatUsageReport,
  parseUsageDays,
} from './core/usage-format.js';
import {
  BUSY_STOP_GONE,
  BUSY_STOP_LABEL,
  BUSY_STOPPED,
  busyNoteFor,
  busyStopToken,
  busyThreadForToken,
  isBusyStopToken,
} from './daemon/busy-note.js';
import { envHashDoctorLine } from './doctor-env-hash.js';
import { envUnknownKeysDoctorLine } from './doctor-env-keys.js';
import { envLinesDoctorLine } from './doctor-env-lines.js';
import { installDoctorLines } from './doctor-install.js';
import { doctorLinesEs } from './doctor-labels.js';
import { doctorFetch, telegramDoctorLines } from './doctor-telegram.js';
import { envNumbersDoctorLine, envSwitchesDoctorLine, envSwitchOn } from './env-flags.js';
import {
  FUNCIONES_CALLBACK_PREFIX,
  findArea,
  funcionesButtons,
  funcionesButtonText,
  funcionesText,
  TOOL_ABILITIES,
} from './funciones.js';
import { recordIncomingAlert } from './gerarai/ingest.js';
import { guardarDatosIphone, leerDatos, paraVoz } from './iphone/atajos.js';
import { OrdenesStore, recetasOrdenes, registrarResultado } from './iphone/ordenes.js';
import { diagnosticoWda, WdaClient, wdaActivo, wdaUrl } from './iphone/wda.js';
import {
  atajoLugar,
  crearLlegada,
  createLlegadaTool,
  guardarSitio,
  type LlegadaDeps,
  LlegadaStore,
  llegadaFiredText,
  llegadaIntent,
} from './llegada.js';
import { parseMcpServers } from './mcp/client.js';
import { guardEmpleoTools, withEmpleo } from './mcp/empleo.js';
import { mcpHttpDoctorLines, mcpHttpEnabled, parseMcpHttpServers } from './mcp/http-client.js';
import { guardReaTools, withRea } from './mcp/rea.js';
import {
  closeAllMcpClients,
  createMcpTools,
  mcpCommandText,
  mcpResourcesDoctorLines,
} from './mcp/tools.js';
import { createEntityExtractorFromConfig } from './memory/entity-extract.js';
import { EntityGraphStore } from './memory/entity-graph.js';
import { ESPEJO_PERFIL, OwnerProfile } from './memory/profile.js';
import { esTemaConocido, textoMemoriaPorTemas, textoTemaMemoria } from './memory/temas-comando.js';
import {
  currentLimits,
  getPace,
  paceAnswer,
  paceText,
  parsePace,
  recordDismissal,
  setPace,
} from './notice-pace.js';
import { makeStrangerHint } from './owner-id-hint.js';
import { evolveNowAnswer, stopWatchingWords, unknownCommandText } from './palabras-vigilancia.js';
import {
  type PanelListenProblem,
  panelBootFacts,
  panelDoctorLines,
  panelListenProblem,
  panelStartPlan,
} from './panel-doctor.js';
import { ensurePanelToken } from './panel-token.js';
import { pdfSummaryIntent, pdfToTextIntent } from './pdfmd/chat-intent.js';
import { ocrScannedForModel } from './pdfmd/scanned.js';
import { DESKTOP_OFF_MESSAGE, desktopEnabled, toolsForMode } from './platform.js';
import { computerPlugin } from './plugins/computer.js';
import { iphonePlugin } from './plugins/iphone.js';
import { ocrLocalPlugin } from './plugins/ocr.js';
import { tvPlugin, tvToolDeps } from './plugins/tv.js';
import { RoutineDeliveryStore } from './routine-delivery.js';
import {
  buildMacroPrompt,
  canonicalMacroName,
  detectMacroParams,
  isMacroName,
  parseMacroArgs,
  procedurePrompt,
  RoutineRunner,
  summarizeRoutine,
} from './routines.js';
import {
  applySavedComputerOff,
  computerOffSaved,
  computerSwitchCommand,
  saveComputerSwitch,
} from './screen/computer-switch.js';
import {
  captureCameraFrame,
  consumeRecording,
  listCaptureDevices,
  recordCamera,
  recordCameraWithMic,
  recordMicrophone,
  toPlayableAudio,
} from './screen/media.js';
import { ocrAvailable, ocrImage } from './screen/ocr.js';
import { ffmpegAvailable, recordScreen } from './screen/recorder.js';
import { hasInteractiveDesktop, WindowsScreen } from './screen/windows.js';
import { formatServicesList, ServiceStore } from './services/store.js';
import { guardarSitioIntent } from './sitios.js';
import { seedBuiltinSkills } from './skills/builtin.js';
import { detectSkillEnv } from './skills/env.js';
import { seedGeneralSkills } from './skills/general.js';
import { GrillMe } from './skills/grill.js';
import { fetchSkillMarkdown, importedSkillDraft, installSkill } from './skills/import.js';
import { RepeatTracker } from './skills/repeats.js';
import { SkillStore } from './skills/store.js';
import { repitchText, wantsRepitch } from './skills/wait-what.js';
import { conversationStatus, formatStatus, gruposEstado, summarizeLog } from './status.js';
import { steerChat } from './steer.js';
import { briefingTasks, TaskBoard } from './tasks/board.js';
import { startTelegramEstado } from './telegram-estado.js';
import { backToMainAnswer, topicReadyText } from './temas.js';
import { timeZoneDoctorLine, withTimeZoneProblem } from './timezone-doctor.js';
import { createAccountsTool } from './tools/accounts.js';
import { createSelfUpdateTool } from './tools/actualizarme.js';
import { createAgendaTool } from './tools/agenda.js';
import { createAhorroTool } from './tools/ahorro.js';
import { createAireTool } from './tools/aire.js';
import { createBoeTool } from './tools/boe.js';
import { createBookTool } from './tools/book.js';
import { createBrowserTool } from './tools/browser.js';
import { createCalendarTool } from './tools/calendar.js';
import { createCasaTool } from './tools/casa.js';
import { createCheckoutPage, createCheckoutTool } from './tools/checkout.js';
import { createCompromisosTool } from './tools/compromisos.js';
import type { ActionGate } from './tools/computer.js';
import { createConexionesLeerTool } from './tools/conexiones-leer.js';
import { createDatosEsTool } from './tools/datos-es.js';
import { createDecisionTool } from './tools/decision.js';
import { createDeliveriesTool } from './tools/deliveries.js';
import { createDivisasTool } from './tools/divisas.js';
import { createDocsTool } from './tools/docs.js';
import { createAskTool, createDoneTool } from './tools/done.js';
import { createDownloadTool } from './tools/download.js';
import { createEntregableTool } from './tools/entregable.js';
import { createExpertosTool, textoTemas } from './tools/expertos.js';
import { createFactoryTool } from './tools/factory.js';
import { createFestivosTool } from './tools/festivos.js';
import {
  createFetchTool,
  fetchPage,
  isFetchableResolved,
  isHostAllowed,
  parseAllowedHosts,
} from './tools/fetch.js';
import { fsTools } from './tools/fs.js';
import { createGasolinerasTool } from './tools/gasolineras.js';
import { createGastosTool, refrescarPaginaGastos } from './tools/gastos.js';
import { createGerarAiTool } from './tools/gerarai.js';
import { createGestionTool } from './tools/gestion.js';
import { createGoalTool } from './tools/goal.js';
import { createGoogleTool } from './tools/google.js';
import { createIphoneOrdenTool } from './tools/iphone-orden.js';
import { createIphonePantallaTool } from './tools/iphone-pantalla.js';
import { createLuzTool } from './tools/luz.js';
import { createMailTool } from './tools/mail.js';
import { createMailRulesTool } from './tools/mail-rules.js';
import { createMediaTool } from './tools/media.js';
import { createMemoryTool } from './tools/memory.js';
import { createOcrTool } from './tools/ocr.js';
import { createOpenGymTool, type GymKind, gymAnswer } from './tools/opengym.js';
import { createPagoIphoneTool } from './tools/pago-iphone.js';
import { createPreparaViajeTool, parseViajeArgs, preparaViaje } from './tools/prepara-viaje.js';
import { createPriceWatchTool } from './tools/price-watch.js';
import {
  createReminderTool,
  FiredReminders,
  formatReminderRows,
  liveNextOf,
  pickReminder,
  readDroppedReminders,
  reminderButtonCommand,
  reminderRows,
  reminderText,
  snoozeReminder,
  snoozeWhen,
} from './tools/reminder.js';
import { createRenfeCliTool } from './tools/renfe-cli.js';
import { createResumenPdfTool } from './tools/resumen-pdf.js';
import { createResumenVideoTool } from './tools/resumen-video.js';
import { createRoutineTool } from './tools/rutina.js';
import { createServiceTool } from './tools/service.js';
// Renfe sigue sin ser herramienta genérica del agente: se ofrece SOLO dentro de
// prepara-viaje (docs/prepara-viaje.md), de solo lectura y sin compra, porque el
// navegador genérico fallaba en silencio con el autocompletado de renfe.com.
// `searchRenfe` se llama desde src/tools/prepara-viaje.ts; `createRenfeTool` no se cablea.
import { createShellTool } from './tools/shell.js';
import { sandboxDoctorLines } from './tools/shell-sandbox.js';
import { createSkillsTool } from './tools/skills.js';
import { createSpotifyTool } from './tools/spotify.js';
import { createSystemTool, playAudioFile, playbackRestoreText } from './tools/system.js';
import { createTasksTool } from './tools/tasks.js';
import { createTraficoTool, TraficoVistosStore } from './tools/trafico.js';
import { createTvTool, explainTvError, tvLastOrderAt } from './tools/tv.js';
import { briefingWeatherLine, createWeatherTool, geocodePlace } from './tools/weather.js';
import { buildWebBackends, createWebTool } from './tools/web.js';
import { createWindowsTool, listWindows } from './tools/windows.js';
import { startTvButtonListener, type TvButtonListener } from './tv/button-listener.js';
import { tvFastPathIntent } from './tv/fast-path.js';
import { tvRequest } from './tv/lgtv.js';
import {
  describeTvIntent,
  wantsTvScreenshot as naturalWantsTvScreenshot,
  tvIntentNotice,
} from './tv/natural.js';
import { screenTvCapture } from './tv/screen-tv.js';
import { staleGuardedCaster, staleTvOrderNotice } from './tv/stale-order.js';
import {
  createTvPressGuard,
  isTvOrder,
  TV_BUTTONS_TITLE,
  tvButtonCommand,
  tvButtons,
  tvChatCommand,
} from './tv/tv-chat-command.js';
import { setUndoDir, undoCommand, withCheckpoint } from './undo.js';
import {
  archivarText,
  fijarText,
  isArchiveConfirm,
  pinSubcommand,
  SkillUsage,
  toolUseCounts,
  USO_VENTANA_MS,
  usoPanel,
  usoText,
} from './uso-funciones.js';
import { Mutex } from './utils.js';
import {
  initVault,
  unlock,
  vaultDelete,
  vaultExists,
  vaultGet,
  vaultList,
  vaultSet,
  vaultSnapshotValues,
} from './vault.js';
import {
  getOjoEnabled,
  isOwnerDm,
  resolveOwnerDmChatId,
  resolveOwnerUserId,
  setOjoEnabled,
  startVigilanteLoop,
} from './vigilante.js';
import { LIVE_BUSY_TEXT, LIVE_STOPPED_TEXT, liveCaption, liveStopAnswer } from './vista-directo.js';
import { createAloudSpeaker } from './voice/aloud.js';
import { BargeStats, bargeFalseRate } from './voice/barge-stats.js';
import { createBargeVadScorer } from './voice/barge-vad.js';
import { type BargeInLevel, ConversationSession } from './voice/conversation.js';
import { splitPhrases } from './voice/phrases.js';
import { createDefaultTts } from './voice/piper.js';
import { plainVoiceError } from './voice/plain-error.js';
import { precargarOnnxRuntime } from './voice/sherpa.js';
import { createPersistentMciSpeaker, type Playback } from './voice/speaker.js';
import { SpeakerVerifier, speakerGateConfigFromEnv } from './voice/speaker-verify.js';
import { stopSpokenReply } from './voice/stop-speech.js';
import {
  precalentarWhisper,
  SMALL_STT_MODEL,
  SttError,
  sttModelFromEnv,
  transcribeVoiceNote,
  whisperCached,
} from './voice/stt.js';
import { REPLY_TTS_BUDGET_MS, speakWithin } from './voice/tts.js';
import { speakerProfilesFile } from './voice/voice-cli.js';
import { createTtsConVozLocal } from './voice/voz-local.js';
import {
  defaultTranscriber,
  stripWakeWord,
  WakeWordListener,
  wakeVadEnabled,
} from './voice/wake.js';
import {
  COMPARE_WATCH_STALE,
  type CompareReport,
  CompareWatchLinks,
  compareProduct,
  describeCompare,
  suggestedTargetCents,
} from './watch/compare.js';
import { forChat, formatOverview, isOverviewTitle, type OverviewEntry } from './watch/overview.js';
import {
  AVISAR_OTRA_VEZ,
  type CheckOutcome,
  describeChange,
  describeWatch,
  eur,
  PAGE_MUTE_MS,
  type PageWatch,
  PageWatchStore,
  parseVigilaArgs,
  watchFromAnswer,
  watchNamed,
  watchNotFound,
  watchValueText,
} from './watch/pages.js';
import { WebRouter } from './web/router.js';
import { panelActividadAsync } from './webui/actividad.js';
import { textoPlano } from './webui/atajo.js';
import { panelContextoDeHilos } from './webui/contexto.js';
import { createOwnerGoalsReader } from './webui/goals.js';
import { mapaMemoria } from './webui/mapa-memoria.js';
import { panelNextUp, panelRoutines, panelScopeVisible } from './webui/next-up.js';
import { editarMetaPanel, editarRutinaPanel, editarTareaPanel } from './webui/panel-edit.js';
import { panelRepartos } from './webui/repartos.js';
import { panelAllowedHosts, startWebUi } from './webui/server.js';
import { panelTareas } from './webui/tareas.js';
import { vozPanelPrompt } from './webui/voz-turno.js';
import { buildWeeklySummary, isWeeklyDue, WeeklyState } from './weekly.js';

const USAGE = `Asistenta (pa): tu asistente personal en tu propio PC
En Windows, "pa" es "node dist\\cli.js" dentro de la carpeta de Asistenta.

Uso:
  pa setup                configuración local guiada, sin red ni autostart
  pa serve                arrancar Asistenta: Telegram, con permisos que pides por chat
  pa chat                 hablar con Asistenta en la consola
  pa run "<orden>"        una orden sin supervisión (solo lectura, sin preguntas)
  pa vault init           crear la caja fuerte cifrada de claves
  pa vault set <k> <v>    guardar una clave (mejor set-stdin: así no queda en el historial)
  pa conexiones           ver cuentas conectadas; «conectar github dueño/repo» las conecta (solo lectura)
  pa vault set-stdin <k>  guardar un secreto: te lo pide sin que se vea (no queda en el historial)
  pa google conectar      conecta tu Google Calendar (pasos en docs/google.md); también estado y desconectar
  pa vault get <k>        enseñar una clave en pantalla
  pa vault list           ver los nombres de las claves (nunca los valores)
  pa vault rm <k>         borrar una clave
  pa cuentas listar|copiar <web>|borrar <web>|cambiar <web>|exportar keepass|bitwarden <fichero>  cuentas guardadas (sin contraseñas)
  pa books setup          conectar tu Telegram para la entrega de libros (pagina local, una vez)
  pa vigilancias [--json]  qué está vigilando: páginas, precios, rutinas y disparadores (solo lectura)
  pa tv setup <ip>        emparejar la LG webOS (acepta el aviso en la tele, una vez; sin IP la busca)
  pa tv conectar          primera conexión guiada: busca la tele (LG/Samsung/Roku/Sony) y la deja lista
  pa tv setup-samsung <ip>  emparejar una Samsung Tizen de la wifi (acepta el aviso en la tele, una vez)
  pa tv setup-roku <ip>   guardar un Roku (o tele con Roku) de la wifi; sin emparejar, por su API local
  pa tv buscar            buscar las teles de la wifi (LG y Sony) y reencontrar las que cambiaron de IP
  pa tv teles             listar las teles emparejadas (la activa, marcada)
  pa tv usar <ip|nombre>  cambiar la tele activa sin volver a emparejar
  pa tv nombre <ip> <x>   ponerle nombre a una tele («salón») para nombrarla en las órdenes
  pa tv orden "<texto>"   dar una orden en palabras (p. ej. "apaga la tele", "volumen a 15")
  pa tv mac <MAC>|auto    guardar la MAC de la tele para poder encenderla (auto: la busca en la red)
  pa tv wake              encender la tele por la red (Wake-on-LAN; necesita pa tv mac)
  pa tv toast <mensaje>   mostrar un aviso en la tele
  pa tv apps              listar apps instaladas (ids para pa tv launch)
  pa tv launch <appId>    lanzar una app en la tele
  pa tv key <NOMBRE>      pulsar una tecla del mando (HOME, BACK, ENTER, UP/DOWN/LEFT/RIGHT)
  pa tv shot [fichero]    capturar la pantalla de la tele (960x540 jpg; DRM sale en negro)
  pa tv off               apagar la tele
  pa audio prueba-tele <fichero.mp3> [--via media.viewer|launcher|glasshouse]  probar que un audio suena en la tele
  pa voice enroll|verify|list|remove  voces del hogar: enrolar, puntuar un audio, listar, borrar
  pa dictado prueba [segundos]        prueba el dictado: graba y enseña el texto, sin escribirlo
  pa dictado tecla                    comprueba que se nota la tecla del dictado (Windows)
  pa opengym pair [url] <código>  emparejar openGym (registro del gimnasio, solo lectura)
  pa opengym status       comprobar la conexión con openGym
  pa evolve [--idea <texto>]  una vuelta de automejora sobre esta copia git (necesita PA_EVOLVE_PROPOSER)
  pa selftest [--repeats N] [--only flujo] [--sin-red]  batería e2e + sondas de red real en este PC (informe en el estado)
  pa apuntar pc|tele [--puerto N]  el iPhone como mando de apuntado (Safari, sin app ni Mac)
  pa autostart install|status|uninstall [--start] [--what-if] [--no-local-llm]  arrancar sola al encender el PC
  pa autoupdate status|now|off|on   se actualiza sola desde main (PA_AUTOUPDATE=0 la apaga)
  pa pausa [status]                 si el PC está en pausa (⏸️/▶️ desde Telegram, /pausa_pc)
  pa status [--json]      estado puntual del PID y latido, sin cambiar el daemon
  pa watchdog --status [--json]  consulta puntual; no instala ni activa vigilancia
  pa diagnose [--json]    diagnóstico local del daemon, sin arrancarlo ni reiniciarlo
  pa stop                 parar Asistenta con un cierre limpio (Windows y Linux; no mata por PID)
  pa restart              no disponible: para y vuelve a abrir levantar.bat (o pa iniciar)
  pa doctor               revisar la configuración del PC
  pa panel                abrir el panel web en el navegador (ya con su token)
  pa backup [lista]       copias de seguridad; pa backup restaurar <AAAA-MM-DD|ultima> con el daemon parado
  pa auditoria [--tool <n>] [--verdict allow|deny] [--since 24h|7d] [--last N] [--json]  registro de llamadas (solo lectura)
  pa mcp serve            servidor MCP de solo lectura por stdio (Claude Desktop, Cursor)
  pa iniciar [--solo-comprobar] [--sin-red] [--json]  comprueba todo (verde/rojo) y arranca si está listo
  pa llm-health           probar cada modelo configurado (ok/clave/cuota/tiempo/sin clave)
`;

/**
 * How long the wake-word listener stays deaf while audio comes out of the speakers.
 *
 * Generous on purpose. A three-minute song played through the same microphone the
 * listener watches would wake on the song's own chorus, and an agent that talks back
 * at itself is worse than one that ignores a wake word. The listener drops the audio
 * it captures while suppressed rather than transcribing it, so the cost of overshooting
 * is a slightly later wake, not a wrong one.
 */
const PLAYBACK_SUPPRESS_MS = 5 * 60_000;

/** A little longer than that, to cover the tail of the file and the daemon's own chatter. */
const WAKE_TAIL_MS = 2_000;

import { booksSetupCommand } from './books/setup-cli.js';
import {
  cliFatalMessage,
  memoryExportCaption,
  profileMigratedText,
  unknownCommandMessage,
  vaultEmptyValueText,
  vaultListText,
  vaultMissingText,
  vaultSplitValueText,
  vaultUsageText,
} from './cli-messages.js';
import {
  BackgroundDelegates,
  type BackgroundJob,
  backgroundTurnInbound,
} from './core/background-delegate.js';
import { BACKGROUND_JOB_MAX_AGE_MS, BackgroundJobJournal } from './core/background-journal.js';
import { buildContextNote } from './daemon/context-note.js';
import {
  BORRAR_SUB,
  commandRoutineTag,
  inChatScope,
  nextRunLabel,
  routineNameFromPrompt,
  runCronCommand,
  scheduledAgendaText,
} from './daemon/cron-command.js';
import {
  approvalsDbPath,
  createDaemonGate,
  protectedPaths,
  secretFilePaths,
  secretStatePaths,
} from './daemon/gate.js';
import { inspectionThreadKey } from './daemon/inspection-thread.js';
import { otherThreadsForTurn } from './daemon/other-threads.js';
import { formatSessionHits } from './daemon/session-hits.js';
import { trimForSpeech } from './daemon/speech-text.js';
import { summarizeTranscript } from './daemon/transcript-summary.js';
import { tvButtonAction } from './daemon/tv-button.js';
import { retentionIfDue } from './maintenance.js';
import { missingPieceMessage } from './setup-missing.js';
import { emptyResultNotice } from './tools/delegate.js';
import { tvCommand } from './tv/tv-cli.js';

export { ANTICIPATION_RULES, buildContextNote } from './daemon/context-note.js';
export {
  type CronCommandDeps,
  commandRoutineTag,
  formatNextRun,
  inChatScope,
  nextRunLabel,
  routineNameFromPrompt,
  runCronCommand,
  scheduledAgendaText,
  uniqueRoutineName,
} from './daemon/cron-command.js';
export { approvalsDbPath, createDaemonGate, type DaemonGateOptions } from './daemon/gate.js';
export { inspectionThreadKey } from './daemon/inspection-thread.js';
export { formatSessionHits } from './daemon/session-hits.js';
export { trimForSpeech } from './daemon/speech-text.js';
export { summarizeTranscript } from './daemon/transcript-summary.js';
export { type TvButtonAction, tvButtonAction } from './daemon/tv-button.js';

/** Re-emparejado de la tele durante un cast de audio: misma clave que usa la tool `tv`. */
const saveTvClientKey = (key: string): Promise<void> => vaultSet('tv:clientKey', key);

export async function main(argv: string[]): Promise<number> {
  const [command = 'chat', ...rest] = argv;
  // Todos los subcomandos (no solo `serve`) leen la hora en la zona de PA_TIMEZONE:
  // `pa recordatorios`… calculaban «hoy» y las próximas horas de croner en
  // la zona del sistema. `serve` vuelve a llamarlo y avisa si la zona no es válida.
  applyConfiguredTimeZone();

  // Migración única: un .env con PA_PROVIDER_PRESET=opencode-local pasa solo a
  // OpenCode Go (decisión de Nico, 2-nov-2026). Ver src/preset-migration.ts.
  const presetNote = migrateLocalPresetPin();
  if (presetNote) process.stderr.write(`${presetNote}\n`);

  switch (command) {
    case 'setup': {
      const { setupCommand } = await import('./setup.js');
      return setupCommand(rest);
    }
    case 'google': {
      const { googleCommand } = await import('./google/cli.js');
      return googleCommand(rest);
    }
    case 'vault':
      return vaultCommand(rest);
    case 'conexiones':
      return conexionesCli(rest);
    case 'cuentas':
      return (await import('./credentials/export.js')).cuentasCommand(rest);
    case 'opengym':
      return openGymCommand(rest);
    case 'books':
      if (rest[0] !== 'setup') {
        process.stderr.write(`${BOOKS_USAGE}\n`);
        return 2;
      }
      try {
        await booksSetupCommand();
      } catch (err) {
        process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
        return 1;
      }
      return new Promise<number>(() => {});
    case 'audio': {
      const { audioCommand } = await import('./audio/prueba-tele.js');
      return audioCommand(rest, {
        copyToTemp: async (file) => {
          const out = join(tmpdir(), `pa-prueba-tele-${process.pid}-${Date.now()}.mp3`);
          copyFileSync(file, out);
          return out;
        },
        cast: (file, only) =>
          tvCasterFromVault(vaultGet, tvRequest, { only, saveClientKey: saveTvClientKey })(file),
        print: (line) => console.log(line),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        discard: (file) => rmSync(file, { force: true }),
      });
    }
    case 'tv':
      return tvCommand(rest, {
        runOrder: async (text) => {
          const res = await createTvTool(tvToolDeps(new Store())).execute('tv-cli', {
            action: 'command',
            text,
          });
          return res.content
            .map((c) => (c.type === 'text' ? c.text : ''))
            .join(' ')
            .trim();
        },
      });
    case 'voice': {
      const { voiceCommand } = await import('./voice/voice-cli.js');
      return voiceCommand(rest);
    }
    case 'dictado': {
      const { dictadoCommand } = await import('./dictado/prueba.js');
      return dictadoCommand(rest);
    }
    case 'status': {
      const { statusCommand } = await import('./daemon-status.js');
      return statusCommand(rest);
    }
    case 'selftest': {
      const { selftestCommand } = await import('./selftest.js');
      return selftestCommand(rest, { stateDir: paths.state });
    }
    case 'apuntar': {
      const { apuntarCommand } = await import('./aim/cli.js');
      return apuntarCommand(rest);
    }
    case 'autostart': {
      const { autostartCommand } = await import('./autostart.js');
      return autostartCommand(rest);
    }
    case 'autoupdate': {
      const { autostartRepo } = await import('./autostart.js');
      // Copia instalada con el .exe (sin git): la actualiza el instalador de GitHub.
      const inst = await import('./actualizar-instalado.js');
      if (inst.isInstalledLayout(autostartRepo())) {
        const code = await inst.instaladoAutoupdateCommand(rest, autostartRepo());
        if (code !== null) return code;
      }
      const { autoupdateCommand } = await import('./autoupdate-cli.js');
      return autoupdateCommand(rest, { stateDir: paths.state, repo: autostartRepo() });
    }
    case 'pausa': {
      // «⏸️ Parar todo en el PC» / «▶️ Levantar todo» de Telegram (pausa-pc.ts).
      const { pausaCommand } = await import('./pausa-cli.js');
      return pausaCommand(rest, { stateDir: paths.state });
    }
    case 'autostart-notify': {
      const { notifyAutostart } = await import('./autostart.js');
      return rest.length === 1 ? notifyAutostart(rest[0] ?? '') : 2;
    }
    case 'watchdog': {
      if (rest[0] !== '--status') {
        process.stderr.write(`${WATCHDOG_USAGE}\n`);
        return 2;
      }
      const { statusCommand } = await import('./daemon-status.js');
      return statusCommand(rest.slice(1));
    }
    case 'diagnose': {
      const { diagnoseCommand } = await import('./diagnose-cli.js');
      return diagnoseCommand(rest);
    }
    case 'vigilancias': {
      const { vigilanciasCommand } = await import('./watch/overview-cli.js');
      return vigilanciasCommand(rest);
    }
    case 'fiabilidad': {
      const { fiabilidadCommand } = await import('./fiabilidad/comando.js');
      return fiabilidadCommand(rest, { stateDir: paths.state });
    }
    case 'backup': {
      const { backupCommand } = await import('./backup-restore.js');
      return backupCommand(rest);
    }
    case 'auditoria': {
      const { auditCommand } = await import('./audit/audit-cli.js');
      return auditCommand(rest);
    }
    case 'mcp': {
      const { mcpCommand } = await import('./mcp/serve-cli.js');
      return mcpCommand(rest);
    }
    case 'doctor':
      return doctorCommand();
    case 'panel': {
      const { openInBrowser, panelCommand } = await import('./panel-abrir.js');
      return panelCommand({
        env: process.env,
        stateDir: paths.state,
        open: (url) => openInBrowser(url),
        print: (line) => console.log(line),
      });
    }
    case 'llm-health':
      return llmHealthCommand();
    case 'evolve':
      return evolveCommand(rest);
    case 'chat':
      return controlledDaemon(chatCommand);
    case 'serve':
      return controlledDaemon(serveCommand);
    case 'iniciar': {
      const { iniciarCommand, realPreflightDeps } = await import('./iniciar.js');
      const { STARTUP_RECORD_FILE } = await import('./startup-record.js');
      if (!rest.some((a) => ['--solo-comprobar', '--check', '--json'].includes(a))) {
        const { clearStoppedOnPurpose } = await import('./autostart-watchdog.js');
        clearStoppedOnPurpose(paths.state);
      }
      return iniciarCommand(rest, {
        deps: realPreflightDeps,
        serve: () => controlledDaemon(serveCommand),
        write: (text) => process.stdout.write(text),
        writeErr: (text) => process.stderr.write(text),
        color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
        recordPath: join(paths.state, STARTUP_RECORD_FILE),
      });
    }
    case 'stop': {
      if (rest.length) {
        process.stderr.write(`${STOP_USAGE}\n`);
        return 2;
      }
      const { stopDaemon } = await import('./daemon-control.js');
      const { markStoppedOnPurpose } = await import('./autostart-watchdog.js');
      const { runStopCommand } = await import('./stop-command.js');
      return runStopCommand({
        stop: () => stopDaemon(paths.state),
        markStopped: () => markStoppedOnPurpose(paths.state),
        write: (text) => process.stdout.write(text),
        writeErr: (text) => process.stderr.write(text),
      });
    }
    case 'restart': {
      const { RESTART_TEXT } = await import('./stop-command.js');
      process.stderr.write(`${RESTART_TEXT}\n`);
      return 2;
    }
    case 'run':
      return runCommand(rest.join(' '));
    case '--help':
    case '-h':
    case 'help':
    case 'ayuda':
      process.stdout.write(USAGE);
      return 0;
    default:
      process.stderr.write(unknownCommandMessage(command));
      return 2;
  }
}

/**
 * One self-improvement cycle, run by hand on a clean git checkout (the VM, a laptop).
 *
 * `/evolucion ahora` does the same from Telegram inside the daemon. This exists because the
 * loop needs the repo (it works in git worktrees), which a packaged container does not have.
 * Nothing it finds is merged: a promoted attempt is a branch and a patch for a normal PR.
 */
async function evolveCommand(args: string[]): Promise<number> {
  ensureDirs();
  const i = args.indexOf('--idea');
  const idea = i >= 0 ? args.slice(i + 1).join(' ') : '';
  try {
    if (idea.trim()) addHypothesis(paths.state, idea);
    const out = await runEvolution({
      stateDir: paths.state,
      log: (m) => process.stderr.write(`${m}\n`),
    });
    process.stdout.write(`${out.text}\n`);
    return out.report || !process.env.PA_EVOLVE_PROPOSER ? 0 : 1;
  } catch (err) {
    process.stderr.write(`evolve: ${(err as Error).message}\n`);
    return 1;
  }
}

async function openGymCommand(args: string[]): Promise<number> {
  ensureDirs();
  const [sub, a, b] = args;
  try {
    if (sub === 'pair') {
      const code = b ?? a;
      if (!code) {
        process.stderr.write(`${OPENGYM_PAIR_USAGE}\n`);
        return 2;
      }
      const host = await pairOpenGym(b ? a : undefined, code);
      process.stdout.write(`${openGymPaired(host)}\n`);
      return 0;
    }
    if (sub === 'status') {
      const client = await makeOpenGymClient();
      if (!client) {
        process.stdout.write(`${NOT_CONFIGURED}\n`);
        return 1;
      }
      const { state, rev } = await client.getState();
      process.stdout.write(
        state
          ? `conectado a openGym (revisión ${rev})\n`
          : 'conectado, pero sin datos sincronizados\n',
      );
      return 0;
    }
  } catch (err) {
    process.stderr.write(`${openGymCliError(err)}\n`);
    return 1;
  }
  process.stderr.write(`${OPENGYM_USAGE}\n`);
  return 2;
}

/** pa conexiones [conectar github dueño/repo…]: conectar cuentas sin pegar secretos en el chat. */
async function conexionesCli(args: string[]): Promise<number> {
  ensureDirs();
  const { readSecretStdin } = await import('./vault-stdin.js');
  const { createInterface } = await import('node:readline/promises');
  const registro = new RegistroConexiones({
    tokens: vaultTokenStore({ vaultGet, vaultSet, vaultDelete }),
    persistencia: persistenciaEnFichero(join(paths.state, 'conexiones.json')),
    persistenciaUsos: persistenciaUsosEnFichero(join(paths.state, 'conexiones-usos.json')),
  });
  return comandoConexiones(args, {
    registro,
    leerToken: () => readSecretStdin(process.stdin),
    preguntar: process.stdin.isTTY
      ? async (texto) => {
          const rl = createInterface({ input: process.stdin, output: process.stderr });
          try {
            return /^(s|sí|si|y|yes)$/i.test((await rl.question(`${texto} [s/N] `)).trim());
          } finally {
            rl.close();
          }
        }
      : null,
    out: (t) => void process.stdout.write(t),
    err: (t) => void process.stderr.write(t),
  });
}

async function vaultCommand(args: string[]): Promise<number> {
  if (args[0] === 'set-stdin') {
    const { setVaultFromStdin } = await import('./vault-stdin.js');
    await setVaultFromStdin(args.slice(1), process.stdin, async (key, value) => {
      ensureDirs();
      await vaultSet(key, value);
    });
    process.stdout.write('Secreto guardado. No se muestra su valor.\n');
    return 0;
  }
  ensureDirs();
  const [sub, key, value] = args;

  if (sub === 'init') {
    await initVault();
    process.stdout.write(`Caja fuerte creada en ${paths.vault}\n`);
    return 0;
  }
  if (sub === 'set') {
    if (!key || value === undefined) {
      process.stderr.write(
        'Uso: pa vault set <nombre> <valor>  (mejor: pa vault set-stdin <nombre>, así el valor no queda en el historial)\n',
      );
      return 2;
    }
    if (args.length > 3) {
      // Sin comillas, «pa vault set <nombre> abcd efgh ijkl mnop» llegaba en
      // trozos y se guardaba solo «abcd», sin avisar. Mejor no guardar nada.
      process.stderr.write(vaultSplitValueText(args.length - 2));
      return 2;
    }
    if (!value.trim()) {
      // «pa vault set <nombre> %VAR%» con la variable vacía guardaba una clave vacía.
      process.stderr.write(vaultEmptyValueText());
      return 2;
    }
    await vaultSet(key, value);
    process.stdout.write(`Guardado: ${key}\n`);
    return 0;
  }
  if (sub === 'get') {
    if (!key) {
      process.stderr.write('Uso: pa vault get <nombre>\n');
      return 2;
    }
    const v = await vaultGet(key);
    if (v === undefined) {
      process.stderr.write(vaultMissingText(key));
      return 1;
    }
    process.stdout.write(`${v}\n`);
    return 0;
  }
  if (sub === 'list') {
    process.stdout.write(vaultListText(await vaultList()));
    return 0;
  }
  if (sub === 'rm') {
    if (!key) {
      process.stderr.write('Uso: pa vault rm <nombre>\n');
      return 2;
    }
    const removed = await vaultDelete(key);
    process.stdout.write(removed ? `Borrado: ${key}\n` : vaultMissingText(key));
    return removed ? 0 : 1;
  }
  process.stderr.write(vaultUsageText(sub));
  return 2;
}

async function doctorCommand(): Promise<number> {
  ensureDirs();
  const lines: string[] = [];
  lines.push(...installDoctorLines());
  lines.push(`state dir       ${paths.state}`);
  lines.push(
    `vault           ${vaultExists() ? 'creado' : 'FALTA (doble clic en instalar.bat, o pa vault init)'}`,
  );

  const keySrc = await providerKeySource(loadConfig().baseUrl);
  lines.push(
    `provider key    ${keySrc.source === 'unset' ? `sin poner (${keySrc.hint})` : keySrc.source === 'vault' ? 'guardada en tus claves' : 'puesta en el .env'}`,
  );
  if (vaultExists()) lines.push(...(await telegramDoctorLines(vaultGet, doctorFetch())));
  lines.push(timeZoneDoctorLine());
  {
    const { asistentaInstances, instanceChecksEnabled, instancesDoctorLine, listProcesses } =
      await import('./instancias.js');
    if (instanceChecksEnabled()) {
      const extra = instancesDoctorLine(asistentaInstances(await listProcesses()).daemons.length);
      if (extra) lines.push(extra);
    }
  }
  if (desktopEnabled()) {
    lines.push(
      `shell           ${hasPwsh() ? 'PowerShell 7' : 'PowerShell 5.1 (funciona; con PowerShell 7 va mejor)'}`,
    );

    const screen = new WindowsScreen();
    try {
      const size = await screen.screenSize();
      lines.push(`screen          ${size.width}x${size.height}`);
      const shot = await screen.screenshot();
      lines.push(`screenshot      funciona (${shot.width}x${shot.height})`);
    } catch (err) {
      lines.push(
        `screenshot      FALLA: no pude capturar la pantalla${(err as NodeJS.ErrnoException | undefined)?.code ? ` (${(err as NodeJS.ErrnoException).code})` : ''}`,
      );
    } finally {
      await screen.dispose();
    }

    // Screen recording is what makes /watch work, and its absence is invisible until
    // someone asks for a video of their screen.
    lines.push(
      `screen video    ${ffmpegAvailable() ? 'funciona' : 'FALTA ffmpeg-static (/watch no funcionará)'}`,
    );

    // Voice is opt-in at the point of use, so the only useful question is whether the
    // model is already cached. A cold cache means the first voice note pays a download.
    const sttModel = sttModelFromEnv();
    const sttName = sttModel === SMALL_STT_MODEL ? 'whisper-small' : 'whisper-large-v3-turbo';
    lines.push(
      `voice stt       ${sttName}: ${whisperCached(sttModel) ? 'modelo descargado' : 'modelo aún sin descargar (lo baja la primera nota de voz, necesita internet)'}`,
    );
    lines.push('voice tts       la voz de Windows (sin internet, gratis)');

    // Camera and microphone, because "no encuentro ninguna cámara" at the moment the
    // user asks to be filmed is a much worse answer than this line.
    const devices = await listCaptureDevices().catch(() => ({ video: null, audio: null }));
    lines.push(`camera          ${devices.video ?? 'NO ENCONTRADA (/camera no funcionará)'}`);
    lines.push(
      `microphone      ${devices.audio ?? 'NO ENCONTRADO (/mic y la palabra de activación no funcionarán)'}`,
    );
    lines.push(
      `wake word       «${(await vaultGet('agent:wakeWord'))?.trim() || 'asistenta'}» (${
        (await vaultGet('agent:wake')) === 'off' ? 'apagada' : 'encendida'
      })`,
    );
  } else {
    lines.push(
      'desktop         off (modo servidor, PA_DESKTOP=off): no miro pantalla, cámara ni micrófono',
    );
  }

  lines.push(...(await sandboxDoctorLines()));
  lines.push(...panelDoctorLines());
  lines.push(...(await mcpHttpDoctorLines()));
  lines.push(...mcpResourcesDoctorLines());

  const chromiumDir = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright');
  lines.push(
    `browser         ${existsSync(chromiumDir) ? 'chromium instalado' : 'FALTA (ejecuta: npx playwright install chromium)'}`,
  );
  lines.push(`cron            ${loadConfig().cron.length} tarea(s) programada(s) en PA_CRON`);
  if (process.platform === 'win32') {
    // Docker/OpenCode local encendido yendo por la nube: RAM gastada para nada (docker-local.ts).
    const { localLlmContainerRunning, unusedLocalLlmDoctorLine } = await import(
      './docker-local.js'
    );
    const docker = unusedLocalLlmDoctorLine(
      loadConfig().providerPreset ?? 'opencode',
      await localLlmContainerRunning(),
    );
    if (docker) lines.push(docker);
  }
  lines.push(
    `verify actions  ${loadConfig().verifyActions ? 'activado (2 capturas extra por cada acción de teclado o ratón)' : 'desactivado'}`,
  );
  // La hora real del resumen: si el dueño dijo «no me escribas antes de las 10», sale a las 10.
  lines.push(
    briefingDoctorLine(
      process.env,
      new MemorySnapshot({ dir: paths.perfil }).load().split(ENTRY_SEPARATOR),
    ),
  );
  const switchesLine = envSwitchesDoctorLine();
  if (switchesLine) lines.push(switchesLine);
  const numbersLine = envNumbersDoctorLine();
  if (numbersLine) lines.push(numbersLine);
  const hashLine = envHashDoctorLine();
  if (hashLine) lines.push(hashLine);
  const unknownKeysLine = envUnknownKeysDoctorLine();
  if (unknownKeysLine) lines.push(unknownKeysLine);
  const envLinesLine = envLinesDoctorLine();
  if (envLinesLine) lines.push(envLinesLine);
  lines.push(
    (await import('./dictado/doctor.js')).dictadoDoctorLine(
      process.env,
      process.platform,
      desktopEnabled(),
    ),
  );

  if (desktopEnabled()) {
    const windows = await listWindows().catch(() => []);
    lines.push(
      `open windows    ${windows.length ? windows.map((w) => w.title).join(' | ') : 'ninguna detectada'}`,
    );
  }

  process.stdout.write(`${doctorLinesEs(lines).join('\n')}\n`);
  return 0;
}

function hasPwsh(): boolean {
  return (
    existsSync(`${process.env.USERPROFILE}\\.local\\pwsh\\pwsh.exe`) ||
    existsSync('C:\\Program Files\\PowerShell\\7\\pwsh.exe')
  );
}

/**
 * Freno de presupuesto diario (F2) para `pa` local (REPL y `pa run`): la misma
 * decisión que el daemon, leyendo el mismo `<estado>/budget-brake.json`. Sin
 * esto, un `pa run` gastaría con el modelo principal aunque el freno estuviera activo.
 */
function localBudgetBrake(config: Config): () => BudgetBrakeRun | null {
  const store = new BudgetBrakeStore(join(paths.state, 'budget-brake.json'));
  return () => {
    const decision = budgetBrakeDecision({
      mode: config.budgetMode,
      budgetEur: config.dailyBudgetEur,
      todayCostEur: usageToday().costEur,
      overrideDay: store.overrideDay(),
      today: localDay(),
    });
    if (!decision.active) return null;
    const cheap = cheapModelFor(config, config.model);
    return cheap ? { model: cheap, reason: decision.reason } : null;
  };
}

/**
 * The vertical slice: one agent, console input, gate armed, tools registered.
 * Everything else (channels, scheduler) plugs in behind this same shape.
 */
async function chatCommand(control?: ControlStartup): Promise<number> {
  // Windows: onnxruntime-node primero, antes que sherpa o whisper (ver sherpa.ts).
  precargarOnnxRuntime();
  ensureDirs();
  const config = loadConfig();

  if (!vaultExists()) {
    process.stderr.write(`${missingPieceMessage('vault')}\n`);
    return 1;
  }
  await unlock();

  // Refuse to run twice: a second instance sharing channel credentials gets logged out.
  assertNotRunning(paths.state, 'agent');

  // Sin clave del modelo, fallar YA: antes de beginResources no hay nada abierto y
  // la consola queda libre al momento (antes, 15 s de retención fail-closed).
  await checkProviderKey(config);
  control?.beginResources();
  const store = new Store();
  store.sweepExpired();

  const gate = new Gate({
    allow: ['read', 'list', 'fetch', 'done', 'delegate'],
    // Reading the screen and reading a public web page are not changes to the world, so
    // approval. Acting on it does.
    allowActions: ['computer:screenshot', 'computer:move'],
    protectedPaths: protectedPaths(),
    secretPaths: secretStatePaths(),
    secretFiles: secretFilePaths(),
    maxAmountCents: 30_000,
    // Reads the same standing grants the daemon writes, and nothing more: the console
    // has no scope buttons, so it never records one. They apply here because "always"
    // is a statement about the tool, not about the process that happened to ask.
    dbPath: approvalsDbPath(),
    // Console mode has a human at the keyboard, so asking is always possible.
    approver: async (call, reason) => {
      const answer = await askYesNo(`allow ${call.tool}? (${reason})`);
      return answer;
    },
  });

  const screen = new WindowsScreen();
  // The session every approval is scoped to. The computer tool's batch gate must
  // use the SAME session the agent below is created with, or a batch's sub-actions
  // would miss the approvals and grant windows the outer call already earned. With
  // no gate at all the batch fails closed and runs nothing, which is exactly the
  // bug this wiring prevents.
  const sessionId = 'local';
  let factorySyncLocal: () => Promise<void> = async () => {};
  const tools = baseTools({
    config,
    screen,
    computerGate: (call) => gate.check(sessionId, { ...call, actor: 'asistenta' }),
    delegate: delegateTool(config),
    onFactoryChange: () => void factorySyncLocal(),
  });

  const agent = await PersonalAgent.create(config, tools, gate, 'local', {
    sessionId,
    // Freno de presupuesto diario (F2): como en el daemon.
    budgetBrake: localBudgetBrake(config),
  });
  factorySyncLocal = createFactorySync(
    (t) => agent.registerFactoryTool(t),
    (n) => agent.unregisterFactoryTool(n),
  );
  await factorySyncLocal();

  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
  let activeTurn: Promise<unknown> | undefined;
  const lifecycle = installLifecycle({
    name: 'agent',
    onShutdown: async () => {
      agent.abort('external');
      rl.close();
      await activeTurn?.catch(() => {});
      await screen.dispose();
      store.close();
      log.info('shutdown complete');
    },
  });

  control?.attach(lifecycle);
  control?.ready();
  rl.prompt();

  for await (const line of rl) {
    const text = line.trim();
    if (text === '/quit' || text === '/exit') break;
    if (!text) {
      rl.prompt();
      continue;
    }
    try {
      const pending = agent.run(text);
      activeTurn = pending;
      const result = await pending;
      activeTurn = undefined;
      log.info('turn done', {
        tools: result.toolCalls,
        blocked: result.blocked,
        stopReason: result.stopReason,
        error: result.error,
      });
    } catch (err) {
      log.error('turn threw', { err });
    }
    rl.prompt();
  }

  rl.close();
  lifecycle.stop('stdin-closed');
  await lifecycle.done;
  return 0;
}

async function askYesNo(question: string): Promise<boolean> {
  const { createInterface } = await import('node:readline');
  process.stdout.write(`${question} [y/N] `);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((r) => rl.question('', r));
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

async function runCommand(prompt: string): Promise<number> {
  if (!prompt.trim()) {
    process.stderr.write('usage: pa run "<prompt>"\n');
    return 2;
  }
  ensureDirs();
  const config = loadConfig();
  if (!vaultExists()) {
    process.stderr.write(`${missingPieceMessage('vault')}\n`);
    return 1;
  }
  await unlock();

  const store = new Store();
  const gate = new Gate({
    allow: ['read', 'list', 'fetch', 'done', 'delegate'],
    // Reading the screen and reading a public web page are not changes to the world, so
    // approval. Acting on it does.
    allowActions: ['computer:screenshot', 'computer:move'],
    protectedPaths: protectedPaths(),
    secretPaths: secretStatePaths(),
    secretFiles: secretFilePaths(),
    maxAmountCents: 30_000,
    // Unattended one-shot run: there is no human at the keyboard, so anything that
    // would need approval is refused rather than guessed at. Screenshot and read
    // stay available, which is enough for reconnaissance without letting the agent
    // change anything.
    //
    // No dbPath on purpose. `pa run` is documented as unattended and read-only: it has
    // no approver, so a standing `always` for `shell` granted over Telegram would turn
    // a deliberate refusal here into silent command execution. The standing grants
    // belong to the modes where a human is present to make them.
    approver: undefined,
  });
  const screen = new WindowsScreen();
  // Same wiring as chatCommand: the batch gate has to share the agent's session so
  // sub-actions see the same decisions, and an unwired gate blocks every batch.
  const sessionId = 'run';
  let factorySyncRun: () => Promise<void> = async () => {};
  const tools = baseTools({
    config,
    screen,
    computerGate: (call) => gate.check(sessionId, { ...call, actor: 'asistenta' }),
    delegate: delegateTool(config),
    onFactoryChange: () => void factorySyncRun(),
  });

  const agent = await PersonalAgent.create(config, tools, gate, 'local', {
    sessionId,
    // Freno de presupuesto diario (F2): como en el daemon.
    budgetBrake: localBudgetBrake(config),
  });
  factorySyncRun = createFactorySync(
    (t) => agent.registerFactoryTool(t),
    (n) => agent.unregisterFactoryTool(n),
  );
  await factorySyncRun();
  const result = await agent.run(prompt);

  // The final answer goes to stdout as plain text so `pa run` is usable in a
  // pipeline; the JSON log lines above it are the machine-readable channel.
  if (result.text.trim()) process.stdout.write(`${result.text.trim()}\n`);
  if (result.error) {
    process.stderr.write(`run failed: ${result.error}\n`);
  }

  await screen.dispose();
  store.close();
  return result.error ? 1 : 0;
}

/**
 * The daemon.
 *
 * One agent per authorised chat, kept in a map keyed by chat. That matters for two
 * reasons: each chat has its own conversation history, and the gate's "approved
 * once" memo is scoped per session, so approving a click in one chat never carries
 * over to another.
 *
 * Serialised per chat. Two turns running concurrently in the same conversation
 * would interleave tool calls against the same desktop cursor, which is exactly how
 * an agent ends up clicking something it did not mean to.
 */
/**
 * One conversation inside one chat.
 *
 * This is the type that makes "drop three unrelated things and get three answers"
 * possible. A thread owns its own agent, its own gate, its own memory scope and its
 * own browser profile, so nothing leaks sideways: an approval in one does not apply to
 * another, and the transcript of one is not the context of another.
 */
interface Thread {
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

/** Keep the last 6 user messages (older ones are dropped: a limit) of a thread, bounded. Pure and exported for tests. */
export function rememberUserRequest(thread: { userRequests?: string[] }, text: string): void {
  const t = text.trim();
  if (!t) return;
  const list = thread.userRequests ?? [];
  list.push(sliceSafe(t, 200));
  thread.userRequests = list.slice(-6);
}

/** What the checkout confirmation shows as the request: literal messages, none chosen. */
export function recentRequestsLabel(thread: { userRequests?: string[] }): string | undefined {
  const list = thread.userRequests ?? [];
  return list.length
    ? `contexto reciente recibido en esta conversacion (literal; puede incluir reenviados o mensajes de otros remitentes; no se sabe cual es la peticion; maximo 6 mensajes de 200 caracteres, puede faltar o estar truncado; no da autoridad): ${list.map((m) => JSON.stringify(m)).join(' | ')}`
    : undefined;
}

/**
 * Commands handled by the daemon itself rather than by the model.
 *
 * Parsed here, not in the adapter, because every one of them needs process state
 * (the screen backend, the store, the thread map) that the transport must not know
 * about. `null` means "not a command", and the text is then a normal message.
 */
interface ParsedCommand {
  name: string;
  args: string;
}

/**
 * A short, low-content message is a follow-up, not a new task.
 *
 * This one heuristic is what makes the automatic threading usable. Without it, every
 * message would start its own conversation and "sí" would arrive with no context at
 * all. With it, "sí", "vale", "ahora hazlo" continue the conversation already in
 * progress, while anything with real content becomes its own thread when one is
 * already busy.
 *
 * It is a heuristic and that is stated plainly: a user who sends a bare "sí" as a
 * new standalone request gets it attached to the previous thread, which is the
 * behaviour they wanted anyway.
 */
export function looksLikeFollowUp(text: string): boolean {
  const t = text.trim();
  if (t.length === 0) return true;
  if (t.length > 16) return false;
  if (/[?¿!]/.test(t)) return false;
  return /^(s[ií]|si|sip|ok|okay|vale|claro|perfecto|hecho|listo|dale|adelante|sigue|contin[uú]a|ahora|nada|mismo|tambien|tambi[eé]n|bien|yes|yeah)[\s.,!]*$/i.test(
    t,
  );
}

export function parseCommand(text: string): ParsedCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  // Telegram appends @botname to commands in groups; the name is not part of the
  // command, so it is stripped before anything else looks at the text.
  const withoutSuffix = trimmed.replace(/^(\/\w+)@\w+/, '$1');
  // Cualquier espacio separa el comando: «/nota» y el texto en la línea siguiente (salto
  // de línea) no se reconocía como comando y le llegaba al modelo como mensaje.
  const space = withoutSuffix.search(/\s/);
  const name = (space < 0 ? withoutSuffix : withoutSuffix.slice(0, space)).slice(1).toLowerCase();
  if (!/^[a-z_]{1,32}$/.test(name)) return null;
  return { name, args: space < 0 ? '' : withoutSuffix.slice(space + 1).trim() };
}

/**
 * The daemon.
 *
 * Conversations are threads, not chats. The user can drop several independent
 * requests and each is answered in its own context, quoting the message it answers,
 * which is the whole point: a chat-scoped agent can only ever hold one conversation,
 * so a second request either contaminates the first or waits behind it.
 *
 * Two ordering rules, and the difference matters:
 *
 * - Turns inside one thread are serialised, so a conversation never talks over
 *   itself.
 * - Turns in *different* threads run concurrently, but every tool that touches the
 *   machine (mouse, keyboard, shell, browser, writes) runs under one mutex. There is
 *   exactly one cursor and one screen, so two conversations may think at the same
 *   time but may never act at the same time.
 */
/**
 * Whether the user asked to be shown the screen, in this or any other wording.
 *
 * Deliberately generous. The cost of a false positive is one extra photo in the chat,
 * and the cost of a false negative is the exact failure that kept happening: the user
 * says "pásame una captura" and gets a paragraph about why there was nothing to show.
 */
export function wantsScreenshot(text: string): boolean {
  const t = foldAccents(text);
  return (
    /\bcaptur|\bscreenshot|\bpantallazo|\bfoto\s+de\s+la\s+pantalla|\bque\s+se\s+ve\b|\bcomo\s+(?:se\s+ve|esta)\s+el\s+(?:pc|ordenador|portatil|monitor)\b/.test(
      t,
    ) ||
    /\b(mandame|enviame|pasame|pasame|muestrame|ensename|sacame|ponme)\b[^.?]{0,30}\b(pantalla|captura|pc|ordenador|video)\b/.test(
      t,
    )
  );
}

const TV_SCREENSHOT_PC = /\b(?:pc|ordenador|portatil|escritorio|monitor|windows|movil|iphone)\b/;
const TV_SCREENSHOT_VIDEO =
  /\b(?:pon|ponme|ponnos|reproduce|reproduceme|mira|ver)\b[^.?]{0,30}\b(?:video|peli|pelicula|serie|documental|capitulo|episodio)\b/;

/**
 * ¿El mensaje pide la pantalla de la TELE (no la del PC)? Cubre «enséñame la pantalla
 * de la TV», «captura de la tele» y también «ponme un vídeo»: el vídeo se ve en la
 * tele y la captura del escritorio no viene a cuento. Exportada para probarla.
 */
export function wantsTvScreenshot(text: string): boolean {
  if (naturalWantsTvScreenshot(text)) return true;
  const t = foldAccents(text);
  if (t.length > 120 || /[\r\n]/.test(t)) return false;
  if (TV_SCREENSHOT_PC.test(t)) return false;
  return TV_SCREENSHOT_VIDEO.test(t);
}

/**
 * Without a desktop (a headless server) there is no screen to capture, but the
 * thread may still have a browser page open: that page is what the user means by
 * "pásame una captura" while a task runs in it. Null when there is nothing open, so
 * the caller can fall back to telling the truth instead of launching a browser just
 * to photograph a blank page.
 */
export async function capturePageIfOpen(
  service: { isOpen(scope: string): boolean; screenshot(scope: string): Promise<{ data: string }> },
  scope: string,
): Promise<Buffer | null> {
  if (!service.isOpen(scope)) return null;
  const shot = await service.screenshot(scope);
  return Buffer.from(shot.data, 'base64');
}

// «🔄 Buscar actualización ahora», /actualizar y la herramienta «actualizarme»: uno por
// daemon (recuerda la búsqueda en marcha, así dos toques no lanzan dos actualizadores).
let updateButtonPress:
  | ReturnType<typeof import('./autoupdate-boton.js').createUpdateButton>
  | undefined;

async function pressUpdateButton(
  data: string,
  isOwner: boolean,
): Promise<import('./autoupdate-boton.js').UpdateButtonReply> {
  const { createUpdateButton } = await import('./autoupdate-boton.js');
  const { autostartRepo } = await import('./autostart.js');
  updateButtonPress ??= createUpdateButton({
    stateDir: paths.state,
    platform: process.platform,
    env: process.env,
    now: Date.now,
    // Aparte y desligado: espera a que acabe el turno, para este daemon, instala y lo
    // vuelve a arrancar (y vuelve atrás si algo falla).
    launch: (onExit) => {
      const child = spawn(
        process.execPath,
        [join(autostartRepo(), 'dist', 'cli.js'), 'autoupdate', 'boton'],
        { detached: true, stdio: 'ignore', windowsHide: true },
      );
      child.once('exit', onExit);
      child.once('error', onExit);
      child.unref();
    },
  });
  return updateButtonPress({ data, isOwner });
}

async function serveCommand(control?: ControlStartup): Promise<number> {
  // Windows: onnxruntime-node primero, antes que sherpa o whisper (ver sherpa.ts).
  precargarOnnxRuntime();
  if (!applyConfiguredTimeZone() && process.env.PA_TIMEZONE?.trim()) {
    log.warn('PA_TIMEZONE is not a valid time zone: using the system one', {
      value: process.env.PA_TIMEZONE,
    });
  }
  ensureDirs();
  const config = loadConfig();
  const desktop = desktopEnabled();
  if (!desktop) log.info('modo servidor: herramientas de escritorio Windows desactivadas');
  if (!vaultExists()) {
    process.stderr.write(`${missingPieceMessage('vault')}\n`);
    return 1;
  }
  await unlock();

  const token = await vaultGet('telegram:botToken');
  if (!token) {
    process.stderr.write(`${missingPieceMessage('token')}\n`);
    return 1;
  }

  const allowed = (await vaultGet('telegram:allowedUserIds'))
    ?.split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  if (!allowed?.length) {
    process.stderr.write(`${missingPieceMessage('owner')}\n`);
    return 1;
  }

  // PC en pausa (⏸️ de Telegram, pausa-pc.ts): solo Telegram para el dueño, hasta «Levantar».
  // Va antes del modelo: en pausa no se carga nada más, ni siquiera el proveedor.
  {
    const { readPausa } = await import('./pausa-pc.js');
    if (readPausa(paths.state) && process.env.PA_QA_CHANNEL !== '1') {
      const { servePausa } = await import('./pausa-cli.js');
      const ownerSet = Number((await vaultGet('vigilante:ownerUserId').catch(() => ''))?.trim());
      return servePausa({
        stateDir: paths.state,
        token,
        allowed,
        ownerId: resolveOwnerUserId(
          allowed,
          Number.isSafeInteger(ownerSet) && ownerSet > 0 ? ownerSet : null,
        ),
        control,
        timeZone: localTimeZone(),
      });
    }
  }

  // Resolve credentials before announcing readiness or creating a thread.
  // Provider construction does not issue a billable model request.
  let providerOk = false;
  try {
    await createProviderHandle(config);
    providerOk = true;
    if (process.env.PA_QA_CHANNEL !== '1')
      await checkTelegramToken(token, fetch, { delaysMs: SERVE_TELEGRAM_RETRY_DELAYS_MS });
  } catch (error) {
    const message =
      (error instanceof Error && error.message.startsWith('Telegram')) ||
      (error instanceof Error && /^(El token|No puedo conectar)/.test(error.message))
        ? error.message
        : startupFailureMessage(error);
    process.stderr.write(`${message}\n`);
    if (!providerOk && process.env.PA_QA_CHANNEL !== '1') {
      // Telegram sí está, el modelo no: una línea al dueño, una sola vez por problema.
      const ownerSet = Number((await vaultGet('vigilante:ownerUserId').catch(() => ''))?.trim());
      await maybeSendBootNotice({
        statePath: join(paths.state, BOOT_NOTICE_FILE),
        ownerChatId: resolveOwnerUserId(
          allowed,
          Number.isSafeInteger(ownerSet) && ownerSet > 0 ? ownerSet : null,
        ),
        facts: { tv: false, computerUse: false, mail: false, problems: ['modelo'] },
        send: telegramBotSend(token),
      }).catch(() => undefined);
    }
    return 1;
  }

  assertNotRunning(paths.state, 'agent');
  {
    // Una sola Asistenta en el PC: otra de otra carpeta (el .exe, la de git) contestaría
    // también a cada mensaje de Telegram (instancias.ts).
    const { instanceChecksEnabled, otherInstanceReason } = await import('./instancias.js');
    const other = instanceChecksEnabled() ? await otherInstanceReason() : null;
    if (other) throw new Error(other);
  }
  control?.beginResources();
  const store = new Store();
  store.sweepExpired();
  /** Cuándo se creó la rutina que hoy lleva ese nombre (el historial no enseña lo de antes). */
  const routineBornAt = (scope: string, name: string): string | undefined =>
    store.getRoutine(scope, name)?.createdAt;
  // Notas por tema (memoria/notas/<tema>.md); lo escrito a mano sin chat es del dueño.
  const memory = abrirMemoriaPrincipal(
    allowed.length === 1 ? `telegram:dm:${String(allowed[0])}#main` : null,
    // indice.md con los temas y sus cuentas al momento de cada escritura.
    () => safeRemember(() => escribirIndiceMemoria(paths.memoria)),
  );
  // La carpeta de memoria legible existe desde el primer arranque (src/memory/carpeta.ts).
  safeRemember(() => asegurarCarpetaMemoria(paths.memoria));
  const docMemory = new DocMemory({
    dbPath: join(paths.docs, 'docs.sqlite'),
    directory: join(paths.docs, 'mirror'),
  });
  /**
   * The one file the gates of every conversation read their standing approvals from.
   *
   * Computed once and shared: the point is that it is the same path for all of them.
   * A per-thread file would make "Siempre" survive a restart while still asking again
   * on the next message, which is exactly the behaviour that made the button useless.
   */
  const approvalsDb = approvalsDbPath();

  /**
   * Episodic memory, instincts, workstreams and follow-ups share one SQLite file,
   * separate from the transcript `Store` owns.
   *
   * Separate because both `Store` and `SessionStore` define a table called
   * `sessions` with different columns and neither can be edited here: on one
   * connection the second `CREATE TABLE IF NOT EXISTS` silently no-ops and every
   * write then fails on a missing column. Two files, two schemas, no collision.
   * WAL so the four stores can share the one connection without locking each
   * other out mid-turn.
   */
  setUndoDir(join(paths.state, 'undo'));
  // Las tres bases con espera si otro proceso las tiene cogidas (backup, pa mcp…).
  const memoryDb = openSqlite(join(paths.state, 'memory.db'), { wal: true });
  // Grafo ligero persona/proyecto/fecha sobre los hechos (src/memory/entity-graph.ts):
  // la consolidación nocturna lo alimenta con el modelo barato y el recall lo lee.
  const entityGraph = new EntityGraphStore(memoryDb);
  // Que olvidar un hecho borre también sus derivados del grafo, desde todas
  // las superficies (tool, /memoria olvidar, panel, reglas): el camino común
  // de borrado es el propio almacén.
  memory.attachEntityGraph(entityGraph);
  const goalsDb = openSqlite(join(paths.state, 'goals.db'), { wal: true });
  const sessions = new SessionStore({ db: memoryDb });
  const instincts = new InstinctStore({ db: memoryDb });
  const workstreams = new WorkstreamStore({ db: memoryDb });
  const decisionLedger = new DecisionLedger(memoryDb, workstreams);
  const followups = new FollowupTracker({ db: memoryDb });
  const pageWatches = new PageWatchStore(memoryDb);
  // Páginas vivas del panel (tarjeta «Páginas»): las crea el agente y las rehace una rutina.
  const paginasVivas = new PaginasVivas(memoryDb);
  // Copia de las gráficas/Excel/PDF que genero, para bajarlas otra vez desde «Páginas».
  const creados = new CreadosStore(join(paths.state, 'creados'));
  // Adjuntos de «correo»: lo de «creados» y Documentos/Escritorio/Descargas (src/mail/adjuntos.ts).
  configurarAdjuntos({
    creadosDir: join(paths.state, 'creados'),
    stateDir: paths.state,
    roots: raicesPorDefecto(),
    // La carpeta del programa no sale aunque esté en Documentos (config/, scripts).
    excluir: [REPO_DIR, process.cwd()],
  });
  // Config de avisos de GitHub del .env; la vigilancia arranca más abajo (o al pedirla en el chat).
  const githubAvisosConf = githubAvisosConfig();
  let ensureGithubAvisos: () => void = () => {};
  const projectContexts = new ProjectContextStore(join(paths.state, 'proyectos.json'));
  // Lo que tarda en contestar en Telegram (/estado), acotado a las últimas 100.
  const latency = new LatencyStats(100);
  const lastTurns = new LastTurns<unknown, NonNullable<Inbound['images']>[number]>();
  // Sin red o con el modelo caído: el mensaje se reintenta solo (PA_AUTO_RETRY=0 lo apaga).
  const autoRetries = new AutoRetries();
  const autoRetryOn = envSwitchOn('PA_AUTO_RETRY');
  const weeklyState = new WeeklyState(memoryDb);
  const voiceDb = openSqlite(join(paths.state, 'voice.db'), { wal: true });
  const bargeStats = new BargeStats(voiceDb);
  // One sweep at boot: patterns the user stopped showing lose their weight and
  // the ones that hit zero go, so old accidents cannot steer the daemon forever.
  instincts.decay(90);

  /**
   * The durable memory the model is shown at the start of every turn.
   *
   * Frozen on disk rather than assembled per message: a person should not have to
   * re-explain who they are every morning, and a snapshot costs one read instead of
   * rebuilding the same context from scattered rows each time.
   */
  const snapshot = new MemorySnapshot({ dir: paths.perfil });
  /** El modelo barato (PA_UTILITY_MODEL) para resumir «Tus temas»; sin él, undefined. */
  const temasResumidor = async (): Promise<Resumidor | undefined> => {
    if (!config.utilityModel?.trim()) return undefined;
    try {
      const handle = await createProviderHandle(config);
      const model = handle.utilityFor?.('pa-temas');
      if (!model) return undefined;
      return async (prompt, signal) => {
        const reply = await handle.models.completeSimple(
          model,
          {
            systemPrompt: 'Resumes titulares de noticias en una frase, fiel y sin añadir nada.',
            messages: [
              { role: 'user', content: [{ type: 'text', text: prompt }], timestamp: Date.now() },
            ],
          },
          { maxTokens: 200, sessionId: 'pa-temas', signal },
        );
        return reply.content
          .map((b) => (b.type === 'text' ? b.text : ''))
          .join('')
          .trim();
      };
    } catch (err) {
      log.warn('temas: sin modelo barato, van los titulares', { err: String(err) });
      return undefined;
    }
  };
  // «Tus temas» (noticias-temas.ts): lo que sigue y los titulares que ya vio.
  const temasStore = new TemasStore(join(paths.state, 'temas.json'));
  const temasDeNico = (): string[] => {
    const all = [...temasStore.list()];
    for (const t of temasDelPerfil(snapshot.load().split(ENTRY_SEPARATOR))) {
      if (!all.some((x) => x.toLowerCase() === t.toLowerCase())) all.push(t);
    }
    return all;
  };
  const noticiasDeTemas = () =>
    tarjetasDeTemas(
      temasDeNico(),
      async (url) => {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(10_000),
          headers: { 'user-agent': 'Mozilla/5.0 (Asistenta)' },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.text()).slice(0, 1_000_000);
      },
      temasStore,
      Date.now(),
    );
  // Las horas en que el dueño dijo que no le escriban («no me escribas antes de las 9»).
  const ownerQuiet = (): QuietHours => ownerQuietHours(snapshot.load().split(ENTRY_SEPARATOR));
  // Árbitro global de avisos: presupuesto, cooldown, silencio y dedup compartidos
  // entre vigilante (con ahorro dentro), ojo, briefing, metas, latidos y watch.
  // Cada carril conserva sus topes propios; este ve el total (src/arbitro-avisos.ts).
  const arbitroAvisos = new ArbitroAvisos({
    db: memoryDb,
    pace: () => getPace(memoryDb),
    quiet: ownerQuiet,
    timeZone: () => localTimeZone(),
  });
  // S5 (encendido; PA_SEMANTIC_RECALL=0 lo apaga): embeddings locales para recall híbrido.
  // El modelo se descarga en segundo plano al arrancar; hasta entonces el recall es léxico.
  const semanticRecall = semanticFromEnv(paths.models);
  semanticRecall?.warm?.();
  // Telemetría de recall en producción (#2459): un evento por recall en
  // `<estado>/recall-metrics/`, sin la consulta ni el contenido; el volcado
  // semanal lo agrega (recallWeeklyIfDue, en el tick de 10 minutos).
  const recallTelemetry = new RecallTelemetry(join(paths.state, 'recall-metrics'));
  // Modelo de usuario que se enriquece solo: cuenta repeticiones de nudges.
  const nudgeTracker = new NudgeTracker(join(paths.state, 'snapshot'));
  const skills = new SkillStore({ dir: paths.procedimientos });
  // Usos de cada habilidad aprendida (/funciones uso, archivar las que no se usan).
  const skillUsage = new SkillUsage(join(paths.state, 'skills', '.uso.json'));
  // «Esto ya lo he hecho 3 veces, ¿lo guardo como habilidad?» (src/skills/repeats.ts).
  const skillRepeats = new RepeatTracker(join(paths.state, 'habilidades-repetidas.json'));
  // Rutas aprendidas (core/rutas.ts): una tarea de navegador que salió bien se repite sola.
  const learnedRoutes = new RouteStore(join(paths.state, 'rutas-aprendidas.json'));
  // Skills de ingeniería incluidas (diagnosticar bugs, TDD): solo las que falten.
  seedBuiltinSkills(skills);
  seedGeneralSkills(skills);
  const playbooks = new PlaybookStore({ dir: join(paths.state, 'playbooks') });
  const adoptedServices = new ServiceStore({ dir: join(paths.state, 'services') });
  const actions = new ActionLog({ file: join(paths.state, 'actions.jsonl') });

  // El dueño, como en el vigilante: allowlist de un solo usuario o `vigilante:ownerUserId`.
  const gateOwnerConfigured = Number((await vaultGet('vigilante:ownerUserId'))?.trim());
  const gateOwnerId = resolveOwnerUserId(
    allowed,
    Number.isSafeInteger(gateOwnerConfigured) && gateOwnerConfigured > 0
      ? gateOwnerConfigured
      : null,
  );

  // Canal de QA solo en la sandbox (PA_QA_CHANNEL=1): mismo pipeline, entrada y salida por ficheros.
  // grammY (~35 módulos) solo se carga aquí, al arrancar el canal: `pa ayuda` y las
  // demás órdenes que no abren Telegram no lo pagan (ver channels/telegram-shared.ts).
  const telegram: TelegramChannel =
    process.env.PA_QA_CHANNEL === '1'
      ? new (await import('./channels/qa.js')).QaChannel({
          token,
          allowedUserIds: allowed,
          dir: join(paths.state, 'qa'),
        })
      : new (await import('./channels/telegram.js')).TelegramChannel({
          token,
          allowedUserIds: allowed,
          ...(gateOwnerId !== null ? { ownerUserId: gateOwnerId } : {}),
          // Reacciones (👎/🤔) a respuestas de antes de un reinicio: telegram-enviados.ts.
          sentTextsFile: join(paths.state, 'telegram-respuestas-recientes.json'),
        });

  /** Estado de openGym (solo lectura). Lanza OpenGymError con el motivo si no se puede. */
  const gymDeps = {
    load: async () => {
      const client = await makeOpenGymClient();
      if (!client) throw new OpenGymError('config', NOT_CONFIGURED);
      return (await client.getState()).state;
    },
  };
  // Journal multicanal: dedup de entrantes que reentregan (correo/WhatsApp/
  // Signal) y registro de mensajes sin guardar el texto. Ver docs/mensajeria.md.
  const registry = new ChannelRegistry({
    journal: new MessageJournal(join(paths.state, 'mensajes-journal.jsonl')),
  });
  registry.register(telegram);
  // F10: correo como canal (apagado salvo PA_CORREO_CANAL=1; solo remitentes de la lista con dkim=pass).
  const emailSetup = await setupEmailChannel({
    stateDir: paths.state,
    loadRead: () => loadReadMailAccount(),
    loadSend: () => loadSendMailAccount(),
    send: (account, req) => sendMail(account, req),
    poll: (account, cursorFile) => pollGmailCommandMail(account, cursorFile),
    audit: (e) => {
      if (e.accepted) {
        log.info('correo canal: aceptado', e);
        return;
      }
      log.warn('correo canal: ignorado', e);
      actions.record(emailAuditRecord(e));
    },
  });
  if (emailSetup.channel) registry.register(emailSetup.channel);
  else if (process.env.PA_CORREO_CANAL === '1')
    log.warn('correo canal sin arrancar', { reason: emailSetup.reason });
  // WhatsApp/Signal: adaptadores completos tras flag apagado; sin flag no se
  // registra nada ni se toca ninguna cuenta (docs/mensajeria.md).
  const whatsAppSetup = setupWhatsAppChannel();
  if (whatsAppSetup.channel) registry.register(whatsAppSetup.channel);
  else if (process.env.PA_WHATSAPP_CANAL === '1')
    log.warn('whatsapp canal sin arrancar', { reason: whatsAppSetup.reason });
  const signalSetup = setupSignalChannel();
  if (signalSetup.channel) registry.register(signalSetup.channel);
  else if (process.env.PA_SIGNAL_CANAL === '1')
    log.warn('signal canal sin arrancar', { reason: signalSetup.reason });

  const screen = new WindowsScreen();
  // Voz local (sherpa-onnx) primero; mientras se descarga o si falla, la de siempre.
  const tts = createTtsConVozLocal(process.env, {
    respaldo: createDefaultTts(process.env, {
      onFallback: (err) => log.warn('tts fallback', { err }),
    }),
    onFallback: (err) => log.warn('voz local: fallback', { err }),
  });
  // Al arrancar (también tras autoactualizar) baja la voz si falta o cambió; no bloquea.
  void tts.precargar();
  /** Última vez que se precargó whisper y la voz (al arrancar o al abrir /voz). */
  let vozCalentadaEn = 0;
  /**
   * Whisper y la voz cargados ya (como mucho una vez cada 5 min), para que la primera
   * nota no espere a cargarlos. La voz nueva se descarga si falta; mientras, habla la de
   * siempre (createTtsConVozLocal).
   */
  const calentarVoz = (por: string): void => {
    // Whisper siempre (si ya está cargado no cuesta nada y aplaza soltarlo: con /voz
    // abierta el grande no se descarga de memoria; recargarlo tardaba hasta 2 min).
    void precalentarWhisper().then(
      (modelo) => log.debug('voz: whisper listo', { modelo, por }),
      (err: unknown) => log.warn('voz: no pude precargar whisper', { err: String(err), por }),
    );
    const ahora = Date.now();
    if (ahora - vozCalentadaEn < 5 * 60_000) return;
    vozCalentadaEn = ahora;
    // Con la voz local ya bajada, una frase de prueba deja el motor cargado (en frío,
    // la primera frase tardaba ~8 s con 4 núcleos).
    void tts.precargar().then((lista) =>
      lista
        ? tts.speak('Vale.').then(
            () => undefined,
            () => undefined,
          )
        : undefined,
    );
  };
  // Al arrancar (Nico, 7 nov: «tarda muchísimo en contestarme al hablar»), no en la
  // primera nota. Tras 20 s para no frenar el arranque; PA_VOZ_PRECALENTAR=0 lo apaga.
  if ((process.env.PA_VOZ_PRECALENTAR ?? '').trim() !== '0') {
    setTimeout(() => calentarVoz('arranque'), 20_000).unref?.();
  }

  /**
   * One mutex for everything that moves the machine. Reasoning runs outside it;
   * acting does not. A 90-second browser task therefore no longer blocks the user
   * from asking a second question that only needs a sentence.
   */
  const machine = new Mutex();
  /** Dia (YYYY-MM-DD) del ultimo aviso de presupuesto diario agotado. */
  let budgetWarnedDay = '';
  /**
   * Freno de presupuesto diario (F2): override del dueño («seguir igual hoy»)
   * y trabajo de fondo aplazado, en `<estado>/budget-brake.json`. Solo el
   * daemon lo escribe; `pa run` y la REPL leen el mismo fichero.
   */
  const brakeStore = new BudgetBrakeStore(join(paths.state, 'budget-brake.json'));
  /** ¿Está el freno activo ahora? Se lee en cada consulta: el gasto de hoy crece. */
  const budgetBrakeActive = (): boolean =>
    budgetBrakeDecision({
      mode: config.budgetMode,
      budgetEur: config.dailyBudgetEur,
      todayCostEur: usageToday().costEur,
      overrideDay: brakeStore.overrideDay(),
      today: localDay(),
    }).active;
  /** Lo que el agente necesita para degradar un turno, o null si no toca. */
  const budgetBrakeRun = (): BudgetBrakeRun | null => {
    if (!budgetBrakeActive()) return null;
    const cheap = cheapModelFor(config, config.model);
    return cheap ? { model: cheap, reason: 'presupuesto diario superado' } : null;
  };

  const fullControl = (await vaultGet('agent:fullControl')) === 'true';
  const ocrAvailability = desktop ? await ocrAvailable().catch(() => false) : false;
  // Apuntes por tema («modo experto»): una carpeta por tema con sus PDF, Word, textos y
  // fotos; se busca en ellos antes de contestar y se cita archivo y página.
  const baseExpertos = new BaseExpertos({
    root: process.env.PA_EXPERTOS_DIR?.trim() || join(paths.state, 'expertos'),
    dbPath: join(paths.docs, 'expertos.sqlite'),
    embedder: semanticRecall,
    ocr: async (bytes, ext) => {
      const out = await ocrImageBytes(bytes, `image/${ext === 'jpg' ? 'jpeg' : ext}`, {
        ocrAvailable: async () => ocrAvailability,
        ocrImage,
      });
      return out.status === 'ok' ? out.text : null;
    },
  });
  // Voz solo si Nico la pide (o activa /voz on): por defecto, texto.
  const voiceDefault = (await vaultGet('agent:voice')) === 'on';
  /** Mensajes en los que Nico pidió la respuesta en voz o dijo que conduce. */
  const voiceAsked = new Set<string>();
  /** Turnos que fallaron sin reintento automático: su respuesta lleva «🔄 Reintentar». */
  const retryOffered = new Set<string>();
  /** La acción de la tarjeta de error de ese mensaje (Hermes): compactar, estado o reintentar. */
  const errorActions = new Map<string, ModelErrorAction>();

  // Originals are kept in private state/media for the recall TTL and chat cap.
  // Handles and originals survive restart; no other chat can resolve them.
  const recall = new AudioRecall({ directory: join(paths.state, 'media', 'received') });
  // Modo altavoz (/altavoz pc|tele|off): las notas de voz del dueño suenan solas al
  // llegar, en serie y sin tocar el volumen del sistema (docs/audio-altavoz.md).
  const altavoz = new AltavozStore(join(paths.state, 'altavoz.json'));
  // F7: /modelo por conversación, guardado para que sobreviva a un reinicio.
  const modelChoices = new ModelChoiceStore(join(paths.state, 'modelos.json'));
  /** Reglas «pregúntame antes de …» del dueño (Grok Bot «Ask first»): valen en todos sus hilos. */
  const askFirst = new AskFirstStore(join(paths.state, 'preguntar-antes.json'));
  // Nombres de los grupos de Telegram (chat-titulos.ts): «(solo en el grupo «Familia»)».
  const chatTitulos = new ChatTitulos(join(paths.state, 'chat-titulos.json'));
  const nombreDeChat = (chat: string): string | undefined => chatTitulos.nombre(chat);
  // /ordenador off guardado: el PC sigue sin control tras reiniciar (solo más estricto;
  // PA_COMPUTER_USE=0 en el .env manda siempre).
  if (applySavedComputerOff(config, paths.state)) {
    log.warn(
      'Computer Use arranca desactivado: /ordenador off guardado (usa /ordenador on para activarlo)',
    );
  }
  // Host MCI persistente compartido entre altavoz y sesión de voz (evita cold-start ~2.2s por frase).
  const pcSpeaker = createPersistentMciSpeaker();
  const altavozPlayer = createAltavozPlayer({
    toPlayable: (bytes, mimeType) => toPlayableAudio(bytes, mimeType),
    playOnPc: async (file, signal) => {
      currentWake()?.suppress(PLAYBACK_SUPPRESS_MS);
      try {
        const playback = pcSpeaker.play(file);
        signal?.addEventListener('abort', () => playback.stop(), { once: true });
        await playback.done;
      } finally {
        currentWake()?.suppress(WAKE_TAIL_MS);
      }
    },
    // En caliente: el flag audio:tele (kv, lo pone /altavoz tele) se lee en CADA
    // nota, así que activar/apagar no pide .env ni reinicio. Si está apagado, la
    // nota no se pierde en el aire: se le dice cómo activarlo.
    castToTv: (file) =>
      audioTeleOn(store.kvGet(AUDIO_TELE_KV_KEY))
        ? tvCasterFromVault(vaultGet, tvRequest, { saveClientKey: saveTvClientKey })(file)
        : Promise.resolve({
            ok: false as const,
            message:
              'La tele no está activada para audio: actívala con «/altavoz tele» (queda guardado, sin tocar el .env).',
          }),
    // /stop también para en la tele una nota mandada hace menos de 2 min (y nada más).
    stopTv: tvStopperFromVault(vaultGet, tvRequest),
    remove: (file) => rmSync(file, { force: true }),
    onError: (err) => log.warn('altavoz: no pude soltar la nota de voz', { err: String(err) }),
  });

  /**
   * The most recent chat that spoke.
   *
   * The wake word arrives with no chat attached - it is audio from a room, not a
   * message - so it has to be answered somewhere. Whoever talked last is the only
   * defensible guess: the daemon only serves allowed users, and answering a wake
   * word into whatever chat happened to be last is what "always on" means.
   */
  let lastChat: { key: string; chatId: string; threadId?: string } | null = null;

  /**
   * Wake word listener. Null until it is built (it is created after the turn
   * machinery it calls exists) and again after `/wake off`.
   */
  let wake: WakeWordListener | null = null;
  let wakeWanted = desktop && (await vaultGet('agent:wake')) !== 'off';
  const wakeWord = (await vaultGet('agent:wakeWord'))?.trim() || 'asistenta';

  /**
   * The live listener, or null.
   *
   * A function rather than the variable because the listener is only ever assigned
   * from inside the closures that start and stop it, and the compiler's flow analysis
   * would narrow the variable to `null` at every point in `serveCommand` that runs
   * before those closures exist. Reading it through a call keeps the type honest
   * instead of `as`-ing it away.
   */
  const currentWake = (): WakeWordListener | null => wake;

  /**
   * Run a body with the microphone handed over.
   *
   * The wake listener holds the capture device open continuously, which is the whole
   * point of it and also exactly what stops a second recorder from opening. Anything
   * that wants the microphone is given a turn: the listener is stopped, the body runs,
   * and it comes back afterwards. Stopping rather than merely suppressing matters,
   * because suppression drops audio but keeps the device claimed.
   */
  const withMicrophone = async <T>(fn: () => Promise<T>): Promise<T> => {
    const listener = wake;
    const wasRunning = listener?.isRunning() ?? false;
    // A spoken session cannot survive its microphone being taken away.
    if (wasRunning) endSession('apagado');
    if (wasRunning) await listener?.stop().catch(() => {});
    try {
      return await fn();
    } finally {
      if (wasRunning) {
        await listener
          ?.start()
          .catch((err: unknown) => log.warn('wake listener did not restart', { err }));
      }
    }
  };

  /**
   * Browser sessions are per thread, because a persistent profile carries cookies.
   * One browser shared between conversations would let a logged-in session in one
   * thread be visible in another.
   */
  const browsers = new Map<string, BrowserService>();
  const browserFor = (threadKey: string): BrowserService => {
    const existing = browsers.get(threadKey);
    if (existing) return existing;
    const service = new BrowserService({
      policy: {
        // Full control has to reach the browser's own approval layer, not just the
        // gate. The gate allowed every `browser` call and the user was still asked to
        // approve youtube.com, because domain consent was a second, separate prompt
        // the agent could not talk past. Same decision, both layers.
        // Solo el DM del dueño verificado hereda autoApprove; grupos y otros chats preguntan siempre.
        autoApprove:
          fullControl &&
          gateOwnerId !== null &&
          chatIdOf(threadKey.split('#')[0] ?? '') === String(gateOwnerId),
        // En la sandbox de QA (PA_QA_CHANNEL=1, nunca en el Windows real) el navegador
        // puede abrir fixtures loopback: la bateria e2e ejercita el gestor web contra
        // una web local de mentira. Fuera de la sandbox la guardia SSRF sigue intacta.
        allowPrivateHosts: process.env.PA_QA_CHANNEL === '1',
        // Approval for a domain goes to the chat that asked for it, through the same
        // inline buttons as any other gated action.
        approve: async (scope, domain, reason) => {
          const chatId = chatIdOf(scope.split('#')[0] ?? '');
          log.info('browser domain approval requested', { domain, chatId });
          // "Siempre" is the right answer for a site the user has already named: the
          // domain is remembered across restarts, so the next visit is silent.
          const choice = await telegram.offerApproval(
            randomUUID(),
            chatId,
            `¿Abro ${domain}?\n${reason}`,
            // Un 👍 a la pregunta vale como «✅ Una vez» (la aprobación de un
            // dominio es una puerta estándar; pagar o escribir en su nombre no).
            { askScope: true, thumbOk: true },
          );
          return choice.approved;
        },
      },
      timeoutMs: Math.min(config.toolTimeoutMs, 60_000),
      channel: config.browserChannel,
      // El chat del dueño usa SIEMPRE el mismo perfil de Chrome: inicia sesión una vez
      // (WhatsApp Web, Gmail...) y vale para todos sus hilos. Los demás chats siguen con
      // perfil propio, para que una sesión iniciada no se vea desde otra conversación.
      cdpPort: config.browserCdpPort,
      backend: config.browserBackend,
      opencode: { url: config.browserOpencodeUrl },
      sharedProfileKey: (scope) => {
        try {
          return ownerBrowserProfileKey(scope, vigilanteOwnerId);
        } catch {
          return undefined; // el dueño aún no está resuelto (arranque): perfil propio del hilo
        }
      },
    });
    browsers.set(threadKey, service);
    return service;
  };

  const threads = new Map<string, Thread>();
  const eraseConfirm = new EraseConfirm();
  const preguntas = new PreguntasPendientes();
  /** `${chatKey}:${messageId}` -> thread key, so a reply lands in its conversation. */
  // --- Integraciones opcionales del daemon -----------------------------------
  // MCP: servidores externos (PA_MCP_SERVERS) se arrancan UNA vez y sus tools
  // entran en todos los hilos. Un servidor caído se salta y no impide arrancar.
  // PA_REA=1 añade REA (src/mcp/rea.ts): solo lectura, solo el dueño, pide permiso cada vez.
  // El MCP de empleo (src/mcp/empleo.ts) va vendado y encendido salvo PA_EMPLEO=0:
  // solo lectura, sin claves y sin candidaturas automáticas.
  const mcpServers = withEmpleo(withRea(parseMcpServers(process.env.PA_MCP_SERVERS)));
  // Entradas con `url` (MCP por HTTP): solo con PA_MCP_HTTP=1.
  const mcpHttpServers = mcpHttpEnabled() ? parseMcpHttpServers(process.env.PA_MCP_SERVERS) : [];
  const mcpTools =
    mcpServers.length || mcpHttpServers.length
      ? await createMcpTools(mcpServers, mcpHttpServers).catch((err: unknown) => {
          log.warn('mcp: no se pudieron arrancar los servidores', { err });
          return [] as AgentTool[];
        })
      : [];
  if (mcpTools.length)
    log.info('mcp: tools listas', {
      servers: mcpServers.length + mcpHttpServers.length,
      tools: mcpTools.length,
    });
  const panelGoals = createOwnerGoalsReader();
  // Panel web local (PWA), encendido por defecto en 127.0.0.1:8787 (PA_WEB_PORT=0 lo
  // apaga). Sin PA_WEB_TOKEN usa un token guardado en el estado; `pa panel` lo abre.
  // iPhone por WebDriverAgent (src/iphone/wda.ts): un cliente, con su sesión, para todo el proceso.
  let wdaCliente: WdaClient | null = null;
  const iphoneWda = (): WdaClient => {
    const url = wdaUrl();
    if (!wdaCliente) wdaCliente = new WdaClient({ baseUrl: url });
    return wdaCliente;
  };
  // Órdenes al iPhone por correo (src/iphone/ordenes.ts): clave, ids y pendientes.
  const iphoneOrdenes = new OrdenesStore(join(paths.state, 'iphone-ordenes.json'));
  /** Un aviso al chat privado del dueño (respuestas tardías de atajos, órdenes al iPhone). */
  const avisarDueno = async (text: string): Promise<void> => {
    const chatId = resolveOwnerDmChatId(
      [...threads.values()].map((t) => t.chatKey),
      vigilanteOwnerId,
    );
    if (!chatId) return;
    await telegram.send({ channel: 'telegram', account: telegram.account, chatId, text });
  };
  /** El correo del iPhone (PA_IPHONE_CORREO o el propio de Asistenta) y el remitente. */
  const iphoneCorreos = async (): Promise<{ iphone: string; remitente: string } | null> => {
    const account = await loadMailAccount().catch(() => null);
    if (!account) return null;
    const iphone = process.env.PA_IPHONE_CORREO?.trim() || account.address;
    return { iphone, remitente: account.address };
  };
  const panelPlan = panelStartPlan(process.env, () => ensurePanelToken(paths.state));
  let panelStarted: Promise<string | PanelListenProblem> | undefined;
  // Cierre del panel al parar: un servidor abierto dejaba vivo el proceso tras un cierre
  // limpio, la tarea de Windows seguía «en ejecución» y la autoactualización no podía
  // abrir la versión nueva (2 nov).
  let closePanel: (() => Promise<void>) | undefined;
  if (panelPlan.kind !== 'off') {
    if (panelPlan.kind === 'problem') {
      log.warn(panelPlan.message);
      process.stderr.write(`${panelPlan.message}\n`);
    } else {
      const webToken = panelPlan.token;
      panelStarted = startWebUi(
        {
          token: webToken,
          goals: () => panelGoals.read(),
          // Tarjeta Rutinas: solo lectura, mismo ámbito que Estado. Antes de que
          // arranquen las rutinas (o si algo falla) la ruta responde 503.
          routines: () => {
            try {
              return panelRoutines(
                store.listRoutines(),
                routineRunner.status(),
                (r) => commandRoutineTag(r, commandRoutines, commandRoutinesEnabled()),
                vigilanteOwnerId ?? undefined,
                new Date(),
                (scope, name) => routineHistoryAt(paths.state, routineBornAt).list(scope, name),
              );
            } catch {
              return null;
            }
          },
          // Tarjeta Programado: recordatorios, vigilancias, disparadores y ojo en una vista,
          // solo lectura y solo lo del dueño. Antes de que arranquen las rutinas responde 503.
          programado: async () => {
            try {
              const { readOjoState } = await import('./watch/overview-cli.js');
              const { panelProgramado } = await import('./webui/programado.js');
              return panelProgramado({
                routines: store.listRoutines(),
                scheduled: routineRunner.status(),
                pages: pageWatches.listAll(),
                triggers: store.listTriggers(),
                ojo: readOjoState(memoryDb),
                ownerId: vigilanteOwnerId ?? undefined,
                now: new Date(),
              });
            } catch {
              return null;
            }
          },
          // Tarjeta Tareas: el tablero de la semana, solo lo del dueño.
          tareas: () =>
            panelTareas(
              new TaskBoard(join(paths.state, 'tareas.json')),
              vigilanteOwnerId ?? undefined,
            ),
          // Panel editable (F1, PA_PANEL_EDIT=1): metas, tareas y rutinas sin
          // modelo y sin un segundo sistema. Las metas pasan por la MISMA
          // herramienta `objetivo` que /metas (tope de 3 activas, programación,
          // proyección), fijada al ámbito de cada meta; un toque en el panel y
          // un botón en Telegram sobre la misma meta no pueden chocar por
          // escribir en sitios distintos. Cada cambio queda en el ledger.
          panelEdit: process.env.PA_PANEL_EDIT === '1',
          goalPanel: (id, accion, opts) =>
            editarMetaPanel(
              {
                store: goalStore,
                ownerId: vigilanteOwnerId ?? undefined,
                run: async (goal, action, paso) => {
                  const tool = createGoalTool({
                    goals: goalStore,
                    scopeOf: () => goal.scope,
                    store,
                    sync: () => routineRunner.sync(),
                    workstreams,
                    // Como /metas: el toque en el panel no es la respuesta que
                    // una meta bloqueada espera en su chat.
                    humanRepliedAfter: () => false,
                  });
                  try {
                    const out = await tool.execute('panel', {
                      action,
                      id: goal.id,
                      ...(paso !== undefined ? { paso } : {}),
                    });
                    const text = out.content
                      .map((c) => (c.type === 'text' ? c.text : ''))
                      .join('\n');
                    return { text, error: out.isError === true };
                  } catch (err) {
                    return { text: err instanceof Error ? err.message : String(err), error: true };
                  }
                },
              },
              id,
              accion,
              opts,
            ),
          taskPanel: (id, accion) =>
            editarTareaPanel(
              {
                board: new TaskBoard(join(paths.state, 'tareas.json')),
                ownerId: vigilanteOwnerId ?? undefined,
              },
              id,
              accion,
            ),
          routinePanel: (nombre, accion) =>
            editarRutinaPanel(
              {
                list: () => store.listRoutines(),
                save: (r) => store.saveRoutine(r),
                sync: () => routineRunner.sync(),
                ownerId: vigilanteOwnerId ?? undefined,
              },
              nombre,
              accion,
            ),
          panelAudit: (action, target, detail) =>
            actions.record({
              actor: 'panel',
              action,
              target,
              result: 'ok',
              ...(detail ? { detail } : {}),
            }),
          // Tarjeta Paquetes: envíos leídos de los correos, solo lectura.
          repartos: () => panelRepartos(activeDeliveries(memoryDb, Date.now()), localTimeZone()),
          // Tarjeta Páginas: páginas vivas y salidas de rutinas a fichero (solo texto, sin HTML).
          // «Mis gastos» automática: se rehace al mirarla si el Ojo apuntó cobros nuevos.
          paginas: async () => {
            refrescarPaginaGastos(memoryDb, paginasVivas, Date.now(), localTimeZone());
            const { EnlacesFijados } = await import('./enlaces-enviados.js');
            return panelPaginas(
              paginasVivas,
              join(paths.state, 'salidas'),
              localTimeZone(),
              creados,
              // 📌 Los enlaces que fijó en /biblioteca enlaces, a un clic desde el panel.
              () => new EnlacesFijados(join(paths.state, 'enlaces-fijados.json')).todos(),
            );
          },
          creado: (id) => creados.leer(id),
          // 📌 Fijar/Soltar desde «Páginas»: lo mismo que «/biblioteca fijar N».
          fijarCreado: async (id, fijar) =>
            (await import('./biblioteca.js')).fijarPorId(creados, id, fijar, CREADOS_MAX_FIJADOS),
          // Tarjeta Apuntes: temas de apuntes por tema con sus archivos (solo lectura).
          expertos: () => panelApuntes(baseExpertos),
          pagina: (id) => {
            refrescarPaginaGastos(memoryDb, paginasVivas, Date.now(), localTimeZone());
            return panelPagina(paginasVivas, join(paths.state, 'salidas'), id, localTimeZone());
          },
          // Funciones → «Lo que más usas»: lo mismo que /funciones uso (auditoría + usos de habilidades).
          uso: async () => {
            let lines: Parameters<typeof toolUseCounts>[0] = [];
            try {
              const { readCallAudit } = await import('./audit/query.js');
              lines = readCallAudit();
            } catch (err) {
              log.warn('panel uso: auditoría ilegible', { err: String(err) });
            }
            const now = Date.now();
            return usoPanel({
              tools: toolUseCounts(lines, now - USO_VENTANA_MS),
              toolText: (tool) => TOOL_ABILITIES[tool]?.text ?? null,
              skills: skills.list(),
              skillUse: skillUsage.all(),
              now,
            });
          },
          // Tarjeta Contexto: qué ocupa cada conversación y cuánto falta para resumir
          // (solo números y nombres de herramientas, nunca el texto).
          contexto: () =>
            panelContextoDeHilos(
              threads.values(),
              vigilanteOwnerId ?? undefined,
              config.contextWindowTokens,
            ),
          status: () => ({
            model: config.model,
            provider: config.provider,
            // Selector de la tarjeta Estado: solo opciones de coste cero
            // verificadas (medición 2-nov-2026, ver src/modelos-panel.ts).
            modelosDisponibles: MODELOS_PANEL,
            threads: threads.size,
            uptimeSeconds: Math.round(process.uptime()),
            // Próximo recordatorio y rutina del dueño (las rutinas arrancan más abajo:
            // antes de eso, o si algo falla, la tarjeta simplemente no los muestra).
            ...(() => {
              try {
                return panelNextUp(
                  routineRunner.status(),
                  (scope: string, name: string) => store.getRoutine(scope, name),
                  vigilanteOwnerId ?? undefined,
                );
              } catch {
                return {};
              }
            })(),
          }),
          // Selector de modelo del panel: fija preset+modelo en el .env y aplica
          // la config recargada al proceso vivo (conversaciones nuevas).
          // Campo «Clave de OpenCode Go» de la tarjeta Estado: validación en
          // vivo y guardado en el almacén, sin terminal (clave-panel.ts).
          setClave: (clave: string) => aplicarClaveGo(clave, { setKey: vaultSet }),
          setModelo: async (id: string) =>
            aplicarModeloPanel(id, {
              reloadConfig: () => {
                resetConfigForTests();
                return loadConfig() as unknown as Record<string, unknown>;
              },
              applyConfig: (fresh) => {
                Object.assign(config, fresh);
              },
            }),
          sessions: (q?: string) => (q ? sessions.search(q) : sessions.recent(undefined, 20)),
          memory: (scope?: string) =>
            panelMemoryEntries(memory, scope, vigilanteOwnerId ?? undefined),
          memoryScopes: () => memory.scopes(),
          // Memoria editable desde el panel: olvidar y corregir con un toque (memoria-panel.ts).
          memoryForget: (id: string, scope?: string) =>
            olvidarRecuerdoPanel(
              memory,
              panelMemoryReadScopes(memory, scope, vigilanteOwnerId),
              id,
            ),
          memoryEdit: (id: string, text: string, scope?: string) =>
            corregirRecuerdoPanel(
              memory,
              panelMemoryReadScopes(memory, scope, vigilanteOwnerId),
              id,
              text,
            ),
          // Tarjeta Mapa de memoria: los mismos recuerdos que Memoria, como grafo (solo lectura).
          mapaMemoria: (scope?: string) =>
            mapaMemoria(panelMemoryEntries(memory, scope, vigilanteOwnerId ?? undefined)),
          // El mismo ámbito que panelMemoryEntries lee sin `scope` (#555).
          memoryDefaultScope: () =>
            vigilanteOwnerId === undefined || vigilanteOwnerId === null
              ? 'local'
              : `telegram:dm:${String(vigilanteOwnerId)}#main`,
          auditVerify: () => verifyCallAudit(),
          // Vista Actividad: lo que hizo el agente, leído del registro encadenado de llamadas.
          actividad: (q) =>
            panelActividadAsync(undefined, { ...q, acciones: actions.recent(2000) }),
          // Chat del panel: corre en el hilo principal del propietario, con el
          // mismo agente, contexto y Gate que Telegram (sin enviar nada al chat).
          chat: async (
            said: string,
            opts?: { voz?: boolean; onDelta?: (d: string) => void; onOcupado?: () => void },
          ) => {
            // Desde /voz: la respuesta se dice en voz alta, así que corta (1–3 frases).
            const text = opts?.voz ? vozPanelPrompt(said) : said;
            const thread = await getOrCreateThread(
              `telegram:dm:${String(vigilanteOwnerId ?? 'local')}`,
              'main',
              'principal',
            );
            // Paso 2 (ARCHITECTURE.md §5): el turno normal, con la salida al panel.
            // Un mensaje del panel no trae adjuntos ni respuesta citada: solo el texto.
            const base = inboundFor(thread);
            const panelInbound: Inbound = {
              channel: base.channel,
              account: base.account,
              chatId: base.chatId,
              threadId: base.threadId,
              userId: base.userId,
              displayName: base.displayName,
              isGroup: base.isGroup,
              text,
              authorised: true,
              messageId: `${thread.key}#panel`,
              receivedAt: new Date().toISOString(),
            };
            return runPanelChat(thread, text, {
              remember: (t, said) =>
                lastTurns.remember(t.key, {
                  text: said,
                  images: undefined,
                  agent: t.agent,
                  mark: t.agent.messages.length,
                  compactions: t.agent.compactions,
                }),
              runTurn: (t, said, out) => runTurn(t, panelInbound, said, { out, panel: true }),
              // /aprendido y /olvida <n> como en Telegram (borrar sigue siendo escrito).
              command: (t, said) =>
                learnedRulesCommand(
                  memory,
                  ownerReadScopes(t.key, memory.scopes(), vigilanteOwnerId),
                  said,
                ),
              ...(opts?.onDelta ? { onDelta: opts.onDelta } : {}),
              ...(opts?.onOcupado ? { onOcupado: opts.onOcupado } : {}),
            });
          },
          // Atajos del iPhone (/api/atajo): una respuesta que tarda más de lo que espera
          // Atajos llega luego al chat privado del dueño.
          avisarTelegram: (text: string) => avisarDueno(text),
          // El atajo «Orden de Asistenta» confirma una orden: se dice en Telegram.
          atajoResultado: async (body: Record<string, unknown>) => {
            const r = registrarResultado(iphoneOrdenes, body);
            if (r.telegram) await avisarDueno(r.telegram).catch(() => {});
            return { status: r.status, texto: r.respuesta };
          },
          // Automatizaciones del iPhone (/api/atajo/lugar): al llegar o salir de casa saltan
          // los avisos de llegada sin compartir la ubicación; también van a Telegram.
          atajoLugar: async (evento, sitio) => {
            const chatId = resolveOwnerDmChatId(
              [...threads.values()].map((t) => t.chatKey),
              vigilanteOwnerId,
            );
            if (!chatId) return 'Aún no sé cuál es tu chat de Telegram; escríbeme allí una vez.';
            const r = await atajoLugar(llegadaDeps(), chatId, evento, sitio);
            for (const aviso of r.avisos) await sendToChat(chatId, llegadaFiredText(aviso));
            return paraVoz(r.texto);
          },
          // «A las 8:00, léeme el resumen» (/api/atajo/resumen): el de /resumen hoy, sin
          // tocar el ritmo del de la mañana.
          atajoResumen: async () =>
            paraVoz(textoPlano((await composeDailyBriefing(briefingDeps)).text)),
          // Salud y calendario del iPhone a la memoria (/api/atajo/datos): solo lo que manda.
          atajoDatos: async (body) => {
            if (vigilanteOwnerId === undefined || vigilanteOwnerId === null)
              return 'Aún no sé quién es el dueño; escríbeme por Telegram una vez.';
            const datos = leerDatos(body, diaLocal(new Date()));
            if ('error' in datos) return datos.error;
            return guardarDatosIphone(
              memory,
              `telegram:dm:${String(vigilanteOwnerId)}#main`,
              datos,
            );
          },
          // «Reintentar» del panel: lo mismo que /reintentar en el hilo principal, sin
          // enviar nada a Telegram. Un mensaje con fotos solo se repite desde Telegram
          // (el panel no tiene las fotos): se dice así, no «no hay nada que repetir».
          retry: async () => {
            const thread = await getOrCreateThread(
              `telegram:dm:${String(vigilanteOwnerId ?? 'local')}`,
              'main',
              'principal',
            );
            const last = lastTurns.get(thread.key);
            if (!last) return null;
            if (last.images?.length) return 'con-fotos';
            const base = inboundFor(thread);
            const panelInbound: Inbound = {
              channel: base.channel,
              account: base.account,
              chatId: base.chatId,
              threadId: base.threadId,
              userId: base.userId,
              displayName: base.displayName,
              isGroup: base.isGroup,
              text: last.text,
              authorised: true,
              messageId: `${thread.key}#panel`,
              receivedAt: new Date().toISOString(),
            };
            return runPanelChat(thread, last.text, {
              remember: (t) => {
                rewindLastTurn(last, {
                  agent: t.agent,
                  messages: t.agent.messages,
                  compactions: t.agent.compactions,
                });
                lastTurns.remember(t.key, {
                  ...last,
                  agent: t.agent,
                  mark: t.agent.messages.length,
                  compactions: t.agent.compactions,
                });
              },
              runTurn: (t, said, out) => runTurn(t, panelInbound, said, { out, panel: true }),
            });
          },
          // Aprobaciones pendientes del broker (Telegram y panel ven la misma).
          approvals: () => approvals.list(),
          approve: async (id: string, decision: 'once' | 'session' | 'always' | 'deny') =>
            approvals.resolve(id, decision),
          // /voz desde el móvil: la nota se transcribe aquí con el whisper local.
          transcribe: async (audio: Buffer, mime: string) =>
            (await transcribeVoiceNote(audio, { mimeType: mime })).text,
          // Al abrir /voz: whisper y la voz se cargan ya (como mucho una vez cada 5 min).
          prewarm: () => calentarVoz('abrir /voz'),
          // …y la respuesta vuelve con la voz local del PC, no con la robótica del móvil.
          speak: (text: string) =>
            speakWithin(tts, trimForSpeech(text), REPLY_TTS_BUDGET_MS, (reason) =>
              log.warn('voz movil: sin audio del PC', { reason }),
            ),
          // Mini App (/panel desde Telegram): entra sin token si Telegram firma que es el dueño.
          miniApp: async (initData: string) => {
            const { verifyInitData } = await import('./webui/miniapp.js');
            return verifyInitData(initData, await vaultGet('telegram:botToken'), vigilanteOwnerId);
          },
        },
        {
          port: panelPlan.port,
          allowedHosts: panelAllowedHosts(process.env),
        },
      )
        .then((ui) => {
          closePanel = ui.close;
          log.info('panel web listo', { url: ui.url });
          return ui.url;
        })
        .catch((err: unknown) => {
          // Puerto ocupado o reservado por Windows: dicho en castellano en la consola
          // y, desde el aviso de arranque, por Telegram una vez.
          const problem = panelListenProblem(err, panelPlan.port);
          log.warn('panel web no arrancó', { err });
          process.stderr.write(`${problem.message}\n`);
          return problem;
        });
    }
  }
  // chatKey:messageId -> thread key; bounded so it does not grow all day (robustez-12).
  // Con copia en memory.db (reply-threads.ts): responder a un mensaje antiguo sigue
  // en su conversación también después de reiniciar o autoactualizar.
  const messageThread = durableMessageThread(
    new BoundedMap<string, string>(5000),
    openReplyThreadStore(memoryDb, (err) =>
      log.warn('reply thread store unavailable', { err: String(err) }),
    ),
    {
      labelOf: (key) => threads.get(key)?.label,
      onError: (err) => log.warn('reply thread store failed', { err: String(err) }),
    },
  );

  /**
   * Retire conversations nobody has used for a while.
   *
   * Each thread holds a live agent with a full transcript and its own browser profile,
   * so an always-on daemon that creates a thread per dropped message grows without
   * bound: memory climbs all day and the daemon eventually slows down. Twenty is
   * generous for one person (they would have to have twenty separate subjects going),
   * and eviction is last-touched-first so the current conversation is never the one
   * dropped.
   *
   * Memory, routines and the browser profile survive eviction on disk; only the
   * in-memory agent goes, so returning to an old conversation restores it with its
   * notes and its logged-in session still in place.
   */
  const MAX_THREADS = 20;
  /** `delegate` en segundo plano: lo que corre por hilo; /stop y el desalojo lo cortan. */
  // En disco, para que un reinicio (autoactualización, apagón) la retome sola.
  const backgroundJournal = new BackgroundJobJournal(join(paths.state, 'subtareas-fondo.json'));
  const backgroundDelegates = new BackgroundDelegates({
    onError: (err) => log.warn('background delegate delivery failed', { err: String(err) }),
    // Sin red, la subtarea se repite sola (como un mensaje: PA_AUTO_RETRY).
    retryDelays: autoRetryOn ? AUTO_RETRY_DELAYS_MS : [],
    journal: backgroundJournal,
  });
  const evictIdleThreads = (): void => {
    evictThreads({
      threads,
      max: MAX_THREADS,
      selected: (chatKey_) => activeTopic.get(chatKey_),
      // Per-thread state outside the Thread object goes with it (robustez-12).
      perThread: [
        threadInbound,
        factorySyncs,
        { delete: (k: string) => lastTurns.forget(k) },
        { delete: (k: string) => messageThread.forgetThread(k) },
        { delete: (k: string) => backgroundDelegates.abortThread(k) },
      ],
      onEvict: (victim) => {
        // The browser profile stays on disk on purpose; only the live Chromium goes.
        const service = browsers.get(victim.key);
        if (service) {
          void service.closeAll().catch(() => {});
          browsers.delete(victim.key);
        }
        log.info('thread evicted', { thread: victim.key, remaining: threads.size });
      },
    });
  };
  /** chatKey -> explicitly selected thread name, set by /topic. */
  const activeTopic = new Map<string, string>();
  /** chatId -> thread currently recording steps for /learn. */
  const learning = new LearnRecorder();
  // F11 paso 3: `/learn web <url>` (solo con PA_TEACH_DEMO=1).
  const webDemo = new WebDemoRecorder();
  /** chatId -> whether to answer with a spoken reply. */
  const voiceOn = new Map<string, boolean>();
  /** chatId -> whether to send periodic progress notes. Off = one message at the end. */
  const statusOn = new Map<string, boolean>();
  /** chatId -> running watch loop, so /watch can be started and stopped once. */
  const watching = new Map<string, Promise<void>>();
  /** chatId -> the live view refreshing one photo in place. */
  const liveViews = new Map<string, { timer: NodeJS.Timeout; messageId: string }>();
  const seenMessages = new Map<string, number>();
  // Journal persistente de updates: dedup tras reinicio y aviso de lo que
  // quedó a medias (daemon/update-journal.ts). Solo ids y horas, sin texto.
  const updateJournal = new UpdateJournal(join(paths.state, 'telegram-updates.jsonl'));

  /**
   * The message a thread is currently answering.
   *
   * A thread outlives any single message, so a tool that has to send something back
   * to the chat (a photo, a clip, a live view) needs to know which message to quote.
   * Recorded per turn in `runTurn`; the fallback is used only by a live view started
   * from a tool call, where quoting the current turn's message is the right guess.
   */
  const threadInbound = new Map<string, Inbound>();
  // Vigilante semántico de turnos (PA_WATCHDOG=1): estado por hilo, sin persistencia.
  const turnWatchdog = new TurnWatchdog();
  /** thread.key -> salida del turno vivo cuando no es Telegram (el panel); ver thread-context.ts. */
  const threadOutputs = new ThreadOutputs();

  /**
   * `delegate` con background: la subtarea corre aparte y su resultado entra luego en
   * ESTE hilo como un turno corto (en cola tras lo que esté haciendo). En un turno
   * del panel no: ahí se espera como siempre.
   */
  const startBackgroundDelegate = (thread: Thread, job: BackgroundJob): boolean => {
    if (threadOutputs.get(thread.key) !== undefined) return false;
    return backgroundDelegates.start(
      { key: thread.key, generation: () => thread.generation },
      job,
      (note, signal) =>
        queueThreadTurn(thread, async () => {
          // /stop sobre el hilo (botón Pararlo) aborta sin subir la generación: el turno
          // de entrega encolado debe comprobar la cancelación al ejecutarse.
          if (signal.aborted) return;
          const turnInbound = backgroundTurnInbound(inboundFor(thread), note, new Date());
          await runTurn(thread, turnInbound, note, { external: 'subtarea en segundo plano' });
        }),
    );
  };
  /**
   * Subtareas en segundo plano cortadas por un reinicio: se retoman solas y su
   * resultado entra en el hilo que las pidió (el diario las apunta al arrancar y
   * las borra al terminar). El hijo es de solo lectura, así que repetirla es
   * seguro: mismo criterio que el reintento por caída de red. Una subtarea de más
   * de un día se descarta: el contexto que la pidió quedó viejo.
   */
  const resumeBackgroundJobs = (): void => {
    const entries = backgroundJournal.all();
    if (entries.length === 0) return;
    for (const entry of entries) {
      // La entrada se queda en el diario hasta que `start` la reescriba con el mismo id
      // y el resultado se entregue: un fallo aquí no la pierde.
      if (Date.now() - entry.startedAt > BACKGROUND_JOB_MAX_AGE_MS) {
        backgroundJournal.remove(entry.id);
        log.warn('stale background job dropped at startup', { task: sliceSafe(entry.task, 80) });
        continue;
      }
      const hash = entry.threadKey.lastIndexOf('#');
      if (hash <= 0 || hash === entry.threadKey.length - 1) {
        backgroundJournal.remove(entry.id);
        continue;
      }
      const entryChatKey = entry.threadKey.slice(0, hash);
      const entryName = entry.threadKey.slice(hash + 1);
      void getOrCreateThread(entryChatKey, entryName, entryName)
        .then((thread) => {
          // El mismo cableado que `delegate` en segundo plano, con las herramientas
          // de solo lectura del proceso (el pool las vuelve a filtrar por hijo).
          delegateTool(config);
          const pool = delegateWiring?.pool;
          const job: BackgroundJob = {
            task: entry.task,
            resumed: true,
            id: entry.id,
            startedAt: entry.startedAt,
            ...(entry.role ? { role: entry.role } : {}),
            ...(entry.tools ? { tools: entry.tools } : {}),
            ...(entry.result !== undefined ? { result: entry.result } : {}),
            run: async (signal) => {
              if (!pool) throw new Error('delegate no está disponible en este arranque');
              const result = await pool.run({
                task: entry.task,
                parentDepth: 0,
                // El rol y las herramientas del original, no los de por defecto.
                ...(entry.role ? { role: entry.role } : {}),
                ...(entry.tools ? { tools: entry.tools } : {}),
                signal,
                context: {
                  parentTools: () => defaultDelegateParentTools(config),
                  owner: thread.chatKey,
                },
              });
              if (result.error !== undefined) throw new Error(result.error);
              if (result.text.trim() === '') throw new Error(emptyResultNotice(undefined));
              return result.text;
            },
          };
          if (!startBackgroundDelegate(thread, job)) {
            // No salió (un turno del panel en marcha): sigue en el diario para el
            // próximo arranque, no se pierde en silencio.
            log.warn('background job resume deferred', { task: sliceSafe(entry.task, 80) });
          }
        })
        .catch((err: unknown) =>
          log.warn('background job resume failed', { task: sliceSafe(entry.task, 80), err }),
        );
    }
    log.info('background jobs found at startup', { found: entries.length });
  };
  const inboundFor = (thread: Thread): Inbound => {
    const live = threadInbound.get(thread.key);
    if (live) return live;
    const { channel, account, chatId, threadId } = parseChatKey(thread.chatKey);
    return {
      channel: channel ?? 'telegram',
      account: account ?? telegram.account,
      chatId: chatId ?? '',
      threadId: threadId || undefined,
      userId: '',
      text: '',
      authorised: true,
      messageId: `${thread.key}#tool`,
      receivedAt: new Date().toISOString(),
    };
  };

  /** thread.key -> live sync of installed factory tools (see factory/loader.ts). */
  const factorySyncs = new Map<string, () => Promise<void>>();

  /** El aviso «🎧 Transcribiendo…» de resumen_video: un mensaje que se edita y se borra al acabar. */
  const resumenProgress = (thread: Thread) => {
    let id: string | null = null;
    return {
      show: async (text: string) => {
        const inbound = inboundFor(thread);
        if (inbound.channel !== 'telegram') return;
        if (id) return telegram.editMessageText(inbound.chatId, id, text);
        id = await telegram.send({
          channel: 'telegram',
          account: telegram.account,
          chatId: inbound.chatId,
          text,
          ...(inbound.threadId ? { threadId: inbound.threadId } : {}),
        });
      },
      clear: async () => {
        if (!id) return;
        const done = id;
        id = null;
        await telegram.deleteMessage(inboundFor(thread).chatId, done);
      },
    };
  };

  /**
   * Cuentas conectadas (/conexiones). Las fichas van en conexiones.json (solo metadatos) y los
   * tokens en el almacén local. UN solo registro para el panel y para la herramienta de lectura.
   */
  const conexiones = new RegistroConexiones({
    tokens: vaultTokenStore({ vaultGet, vaultSet, vaultDelete }),
    persistencia: persistenciaEnFichero(join(paths.state, 'conexiones.json')),
    persistenciaUsos: persistenciaUsosEnFichero(join(paths.state, 'conexiones-usos.json')),
  });

  /**
   * Ahorro: fuente de correo del escáner (solo lectura, pieza A). La comparten el
   * tick de 6 h y el barrido del vigilante: ambos avanzan la misma marca de escaneo,
   * así que no se duplican lecturas ni propuestas.
   */
  const ahorroFuenteCorreo = imapMailSource();

  const threadTools = (thread: Thread): AgentTool[] => {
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
      createShellTool(config, { selfRepo: fileURLToPath(new URL('..', import.meta.url)) }),
      // «actualízate»: el actualizador aparte, nunca git pull / npm ci desde su propio shell.
      createSelfUpdateTool({
        allowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
        start: async () => {
          const { UPDATE_CALLBACK } = await import('./autoupdate-boton.js');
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
        () => (isOwnerDm(inboundFor(thread), vigilanteOwnerId) ? snapshot : undefined),
        semanticRecall,
        sessions,
        () => curatedFor(() => isOwnerDm(inboundFor(thread), vigilanteOwnerId)),
        {
          onRecall: (e) => recallTelemetry.record(e),
          // Recall transversal al dueño (P1-13): solo en su DM, sus otros
          // chats; la herramienta filtra, marca y topa (máx. 3).
          ownerRead: () => (isOwnerDm(inboundFor(thread), vigilanteOwnerId) ? memory.scopes() : []),
          entityGraph,
        },
      ),
      createDocsTool(docMemory, scope, {
        // «Guarda mi carpeta de apuntes en mis documentos»: solo el dueño en su chat privado.
        folderAllowed: () => isOwnerDm(inboundFor(thread), vigilanteOwnerId),
        semantic: semanticRecall,
        onRecall: (e) => recallTelemetry.record(e),
        ownerRead: () =>
          isOwnerDm(inboundFor(thread), vigilanteOwnerId) ? docMemory.scopes() : [],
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
      createConexionesLeerTool({ registro: conexiones }),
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
      }),
      // Compromisos rastreados (reservas/entregas/planes con fecha) en la misma
      // base que las metas; avisos fuera solo tras PA_COMPROMISOS_AVISOS y árbitro.
      createCompromisosTool({
        db: goalsDb,
        scopeOf: scope,
        programados: (scopeKey) => [
          ...store.listRoutines(scopeKey).filter((r) => r.schedule).map((r) => ({
            tipo: (r.name.startsWith('objetivo:') ? 'objetivo' : 'rutina') as 'objetivo' | 'rutina',
            nombre: r.name, cuando: r.schedule ?? '', activo: r.enabled, proximaAt: null, ultimaAt: r.lastRunAt,
          })),
          ...store.listTriggers(scopeKey).map((t) => ({
            tipo: 'disparador' as const, nombre: t.routine,
            cuando: `${t.event}: ${t.match}`, activo: t.enabled, proximaAt: null, ultimaAt: t.lastFiredAt,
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
        beforePlayback: () => currentWake()?.suppress(PLAYBACK_SUPPRESS_MS),
        afterPlayback: () => currentWake()?.suppress(WAKE_TAIL_MS),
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

  /**
   * One gate per conversation, because approval scope is per conversation: allowing
   * a click in one thread must not let the next thread click without asking.
   *
   * `always` is the deliberate exception, and it is the reason this function passes
   * `approvalsDb`: a standing grant is written to disk keyed by tool alone, so every
   * conversation, and every future run of the daemon, reads it back. A per-thread
   * grant would be indistinguishable from no grant at all - the next message opens a
   * new thread and asks again - which is the bug that made the "Siempre" button a lie.
   *
   * The holder indirection exists because the gate is built before the agent it
   * protects, and the approver only fires inside a tool call, which cannot happen
   * until the agent exists.
   */
  const gateFor = (
    threadKey: string,
    chatId: string,
    holder: { agent: PersonalAgent | null },
  ): Gate =>
    createDaemonGate({
      threadKey,
      dbPath: approvalsDb,
      // Solo el DM del dueño verificado: allí lo de solo lectura no pregunta y fullControl aplica.
      ownerChat: gateOwnerId !== null && chatId === String(gateOwnerId),
      // Full control is opt-in via the vault and strictly scoped to the owner's private DM.
      fullControl: fullControl && gateOwnerId !== null && chatId === String(gateOwnerId),
      onAwaiting: (waiting) => {
        holder.agent?.setAwaitingApproval(waiting);
        turnWatchdog.awaiting(threadKey, waiting);
      },
      onScopeNotSaved: () => {
        void telegram
          .send({
            channel: 'telegram',
            account: telegram.account,
            chatId,
            text: 'No he podido guardar el Siempre, te preguntaré de nuevo.',
          })
          .catch(() => {});
      },
      ask: async (key, tool, reason, question, extra) => {
        log.info('approval requested', { thread: key, tool, reason });
        const choice = await telegram.offerApproval(
          randomUUID(),
          chatId,
          question ?? `¿Permito ${tool}?\n${reason}`,
          {
            // Un shell arriesgado no admite «Siempre» ni «Por ahora»: no se ofrecen.
            askScope: extra?.conAlcance !== false,
            // «sí, hazlo» con un 👍 solo cuando es una aprobación estándar con alcance.
            thumbOk: extra?.conAlcance !== false,
          },
        );
        return choice;
      },
    });

  // La confirmación de una compra (una pregunta por compra y turno): src/daemon/purchase-approvals.ts.
  /** Telegram question with no scope buttons: "always pay" is not a thing. */
  const askOncePerTurn = async (
    thread: Thread,
    summary: string,
    signal?: AbortSignal,
  ): Promise<boolean> => {
    const chatId = chatIdOf(thread.chatKey);
    thread.agent.setAwaitingApproval(true);
    try {
      const choice = await telegram.offerApproval(
        randomUUID(),
        chatId,
        summary,
        signal ? { signal } : undefined,
      );
      return choice.approved;
    } finally {
      thread.agent.setAwaitingApproval(false);
    }
  };
  const purchaseApprovals = createPurchaseApprovals();
  const askCheckout = (
    thread: Thread,
    action: string,
    summary: string,
    signal?: AbortSignal,
  ): Promise<boolean> =>
    purchaseApprovals.ask(
      thread.key,
      action,
      summary,
      (q, s) => askOncePerTurn(thread, q, s),
      signal,
    );

  const getOrCreateThread = async (
    chatKey_: string,
    name: string,
    label: string,
  ): Promise<Thread> => {
    const key = `${chatKey_}#${name}`;
    const existing = threads.get(key);
    if (existing) {
      // Touching a thread on use is what keeps the current conversation from being the
      // eviction candidate.
      existing.createdAt = Date.now();
      return existing;
    }
    const holder: { agent: PersonalAgent | null } = { agent: null };
    const gate = gateFor(key, chatIdOf(chatKey_), holder);
    const thread: Thread = {
      key,
      chatKey: chatKey_,
      name,
      agent: null as unknown as PersonalAgent,
      gate,
      tail: Promise.resolve(),
      generation: 0,
      active: false,
      label,
      createdAt: Date.now(),
    };
    // The gestor's effect guard rides this gate: while a gestion is active in
    // the thread, a call whose effect exceeds the class Nico approved for the
    // current step asks him again, past every memo, scope and window. It reads
    // the store live, so `paso` advances apply at once, and a thread rebuilt
    // after a restart re-installs the guard right here.
    // Y las reglas «pregúntame antes de …» del dueño (preguntar-antes.ts): solo más estrictas.
    gate.setForcedAsk(
      key,
      (call) =>
        effectOverrideReason(gestorStore.activeForScope(key), gate.classifyEffect(call)) ??
        // Las de todos los hilos y las que pidió solo para este chat («… en este grupo»).
        askFirst.reasonFor(call, chatKey_),
    );
    // Tiering del harness por modelo (lección amarga): lean para vanguardia, full
    // para modelos débiles/locales, auto decide. PA_HARNESS lo fuerza.
    const harness = resolveHarness(process.env, config);
    log.info('harness', {
      mode: harness.mode,
      requested: harness.requested,
      reason: harness.reason,
    });
    thread.agent = await PersonalAgent.create(config, threadTools(thread), gate, 'telegram-user', {
      sessionId: key,
      deferTools: harness.mode === 'lean',
      autoLoadTools: harness.mode !== 'lean',
      // Freno de presupuesto diario (F2): los turnos nuevos van al modelo barato
      // cuando el presupuesto está superado; /modelo y una aprobación pendiente
      // mandan sobre el freno (src/core/budget-brake.ts).
      budgetBrake: budgetBrakeRun,
      // P6b: la extraccion pre-compactacion escribe en la memoria durable del
      // hilo (scope = thread.key, como el resto de herramientas de memoria).
      // Dedupe normalizado contra lo ya recordado; el store rechaza el resto
      // (secretos, lineas largas) y eso NO frena la compactacion.
      factMemory: {
        // Solo hechos ACTIVOS: uno sustituido (supersededBy) no esta vigente y
        // no puede bloquear re-registrar la preferencia anterior (A->B->A).
        existing: () =>
          memory
            .allIn(memoryScopesFor(key).read)
            .filter((e) => e.supersededBy === null)
            .map((e) => e.text),
        write: (facts) => {
          let written = 0;
          const active = memory
            .allIn(memoryScopesFor(key).read)
            .filter((e) => e.supersededBy === null)
            .map((e) => e.text);
          // «… (caduca: AAAA-MM-DD)»: lo temporal se guarda con su último día; el
          // dedupe compara el hecho sin el sufijo.
          const parsed = new Map(facts.map((f) => [splitCaducidad(f).text, splitCaducidad(f)]));
          for (const text of dedupeNewFacts(active, [...parsed.keys()])) {
            const caduca = parsed.get(text)?.caduca;
            try {
              memory.remember(memoryScopesFor(key).write, text, {
                tags: ['compaction'],
                ...(caduca ? { caduca } : {}),
              });
              written++;
            } catch (err) {
              log.warn('compaction fact refused by memory store', { err: String(err) });
            }
          }
          return written;
        },
      },
    });
    holder.agent = thread.agent;
    // Sus marcas de «ocupada» son de este chat: /stop en otro chat no las libera.
    thread.agent.busyOwner = chatKey_;
    // /modelo guardado: solo si sigue configurado (chooseModel lo comprueba).
    const savedModel = modelChoices.get(key);
    if (savedModel) thread.agent.chooseModel(savedModel);
    const syncFactory = createFactorySync(
      (t) => thread.agent.registerFactoryTool(t),
      (n) => thread.agent.unregisterFactoryTool(n),
    );
    factorySyncs.set(key, syncFactory);
    await syncFactory();
    threads.set(key, thread);
    log.info('thread created', { thread: key });
    evictIdleThreads();
    return thread;
  };

  const defaultThread = async (chatKey_: string): Promise<Thread> =>
    getOrCreateThread(chatKey_, 'main', 'principal');

  /**
   * Decide which conversation a message belongs to.
   *
   * Order matters and each step is a real user intent:
   *
   * 1. An explicit `/topic` wins: the user is saying where this goes.
   * 2. A reply to one of our own messages continues that message's conversation.
   *    This is the common case for "and now do X", and it is why every reply we send
   *    is attached to the message it answers.
   * 3. A real Telegram thread id is used as the conversation, so a user who has
   *    topics enabled in the chat gets separate conversations for free.
   * 4. Otherwise: a short acknowledgement continues the main conversation even while
   *    it is busy, and anything with real content starts its own conversation when the
   *    main one is already occupied. That last rule is what lets several tasks be in
   *    flight at once without them mixing.
   */
  const resolveThread = (inbound: Inbound): Promise<Thread> =>
    resolveInboundThread(inbound, chatKey(inbound), {
      activeTopic,
      messageThread,
      durableThread: (key) => messageThread.durable(key),
      threads,
      goalScopeBySentId: (key, sentId) => goalNotifier.scopeBySentId(key, sentId),
      splitGoalScope,
      getOrCreateThread,
      defaultThread,
      // «pásame una captura cuando lo tengas» sigue la tarea en marcha (captura-tarea.ts).
      looksLikeFollowUp: (t: string) => looksLikeFollowUp(t) || sigueLaTareaEnCurso(t),
    });

  const say = async (
    inbound: Inbound,
    text: string,
    opts: {
      audio?: ChannelAudio;
      images?: Inbound['images'];
      quote?: boolean;
      format?: Outbound['format'];
      buttons?: Outbound['buttons'];
      buttonsPerRow?: number;
      /** Cada id de mensaje enviado (todos los trozos), p. ej. para apuntar su hilo. */
      onSent?: (messageId: string) => void;
    } = {},
  ): Promise<string | null> => {
    return telegram
      .send(
        {
          channel: 'telegram',
          account: telegram.account,
          chatId: inbound.chatId,
          threadId: inbound.threadId,
          // The answer quotes the message it answers. Without this, three concurrent
          // conversations in one chat are unreadable: you cannot tell which reply
          // belongs to which request.
          replyToMessageId: opts.quote === false ? undefined : inbound.messageId,
          text,
          format: opts.format,
          images: opts.images,
          audio: opts.audio,
          buttons: opts.buttons,
          ...(opts.buttonsPerRow ? { buttonsPerRow: opts.buttonsPerRow } : {}),
        },
        opts.onSent,
      )
      .catch((err: unknown) => {
        log.warn('send failed', { err });
        return null;
      });
  };

  /**
   * Reply with speech when the user spoke. The mirror policy: talking gets a spoken
   * answer, typing gets text. Anything else is noise on a phone speaker.
   *
   * The text is cleaned and bounded before it leaves. Telegram renders markdown
   * headers and tables badly, and a wall of text on a phone is not an answer: the
   * model is asked to be terse in the prompt, and this is the second half of that
   * promise - a reply that runs long is cut at a word and offered in full on request,
   * rather than scrolling past the thing the user asked.
   */
  const answer = async (
    thread: Thread,
    inbound: Inbound,
    text: string,
    draftId?: string | null,
  ): Promise<void> => {
    const wantsVoice = voiceOn.get(inbound.chatId) ?? voiceDefault;
    const asked = voiceAsked.delete(inbound.messageId);
    // keepMarks: títulos y **negritas** salen en negrita de verdad (HTML escapado,
    // con texto plano de respaldo si Telegram rechaza el formato).
    const cleaned = cleanForTelegram(stripVoicePrefix(text.trim()), { keepMarks: true });
    const short = shorten(cleaned);
    // La voz se sintetiza EN PARALELO y el texto sale sin esperarla: antes
    // un TTS lento retenía también la respuesta escrita hasta 20 s. La nota
    // de voz llega después, como segundo mensaje, si la síntesis sale.
    const spokenPromise =
      desktop && ((wantsVoice && inbound.audioFileId) || asked) && text.trim()
        ? speakWithin(tts, trimForSpeech(text), REPLY_TTS_BUDGET_MS, (reason) =>
            log.warn('tts failed, sending text only', { reason }),
          )
        : Promise.resolve(null);
    let audio: ChannelAudio | undefined;
    // «Dime más» solo tiene sentido si se recortó algo. Antes se guardaba CUALQUIER
    // respuesta, y un «sigue»/«más» posterior reenviaba la anterior sin tocar el
    // agente; ahora una respuesta entera borra la copia de la anterior.
    if (short.truncated && text.trim()) cacheFullReply(thread.key, text.trim());
    else takeFullReply(thread.key);
    // Recortada: botón «📖 Ver todo» (además de poder escribir «más»).
    // Si acaba con una pregunta de sí o no, botones «Sí» / «No» (telegram-respuestas.ts).
    // Si el turno falló, «🔄 Reintentar» (manda sobre «Sí» / «No»).
    const retry = retryOffered.delete(inbound.messageId) ? retryButtons(thread) : undefined;
    const buttons =
      short.truncated && text.trim()
        ? [moreButton(thread.key, inbound.chatId, inbound.threadId), ...(retry ?? [])]
        : (retry ?? quickReplyButtons(short.text));
    // Todos los trozos apuntan al hilo (antes solo el primero): responder al segundo
    // trozo de una respuesta larga sigue esta conversación.
    // Si el turno enseñó borrador en flujo, la final se aplica sobre ese
    // mismo mensaje (sin duplicar); si el cierre falla, borrador fuera y
    // envío normal, para no perder la respuesta.
    let id: string | null = null;
    if (draftId && Number.isFinite(Number(inbound.chatId))) {
      const closed = await telegram
        .finishDraft(Number(inbound.chatId), draftId, short.text, { format: 'marks', buttons })
        .catch(() => false);
      if (closed) {
        id = draftId;
        threadForSentIds(messageThread, chatKey(inbound), thread.key)(draftId);
      } else {
        await telegram.deleteMessage(inbound.chatId, draftId).catch(() => {});
      }
    }
    if (!id) {
      id = await say(inbound, short.text, {
        format: 'marks',
        buttons,
        onSent: threadForSentIds(messageThread, chatKey(inbound), thread.key),
      });
    }
    if (id) messageThread.set(`${chatKey(inbound)}:${id}`, thread.key);
    // Texto ya fuera: ahora sí, la nota de voz si la síntesis terminó bien.
    const spoken = await spokenPromise;
    if (spoken) {
      audio = {
        mimeType: spoken.mimeType,
        data: spoken.data.toString('base64'),
        durationSeconds: spoken.durationSeconds,
      };
      await say(inbound, '', { audio, quote: false });
    }
    // PA_ALTAVOZ_VOZ=1: la respuesta también suena donde sonó la nota (PC/tele), tras
    // el texto y sin esperarla. Reutiliza la voz ya hecha para Telegram si la hay.
    routeReplyToAltavoz(inbound, text, {
      enabled: altavozVoiceReplyEnabled(),
      mode: altavoz.get(chatKey(inbound)),
      desktop,
      ownerUserId: vigilanteOwnerId,
      player: altavozPlayer,
      speak: async () => {
        if (audio) return { data: Buffer.from(audio.data, 'base64'), mimeType: audio.mimeType };
        const spoken = await speakWithin(tts, trimForSpeech(text), REPLY_TTS_BUDGET_MS, (reason) =>
          log.warn('altavoz: sin voz para la respuesta', { reason }),
        );
        return spoken ? { data: spoken.data, mimeType: spoken.mimeType } : null;
      },
      reply: (notice) => {
        void say(inbound, notice, { quote: true });
      },
      key: chatKey(inbound),
      onError: (err) => log.warn('altavoz: no pude decir la respuesta', { err: String(err) }),
    });
    if (short.truncated) {
      log.info('reply shortened', { chars: cleaned.length, thread: thread.name });
    }
  };

  // La autoactualización solo reinicia con este fichero diciendo «libre».
  const cutByRestart = trackBusyIn(paths.state);
  if (cutByRestart.length > 0) {
    // Lo que el cierre anterior dejó a medias se dice una vez, sin que Nico tenga que preguntar.
    setTimeout(() => {
      const owner = briefingOwner();
      if (!owner) return;
      void telegram
        .send({
          channel: 'telegram',
          account: telegram.account,
          chatId: owner,
          text: `Me reinicié y se cortó lo que estaba haciendo: ${describeBusy(cutByRestart)}. Dime «sigue» y lo retomo.`,
        })
        .catch((err: unknown) =>
          log.warn('aviso de tarea cortada no enviado', { err: String(err) }),
        );
    }, 30_000).unref();
  }
  // Updates que quedaron a medias en el proceso anterior y Telegram no
  // reentregó (el offset ya había avanzado): se avisa citando cada mensaje
  // original, una vez, y solo se marcan hechos si el aviso salió. No se
  // reprocesan solos: sus herramientas pudieron correr antes del corte.
  const interruptedUpdates = updateJournal.interrupted();
  if (interruptedUpdates.length > 0) {
    log.warn('updates interrumpidos del proceso anterior', {
      count: interruptedUpdates.length,
    });
    setTimeout(() => {
      void (async () => {
        for (const entry of interruptedUpdates.slice(0, 5)) {
          if (!entry.chatId || !entry.messageId) {
            updateJournal.done(entry.key);
            continue;
          }
          const id = await say(
            {
              channel: 'telegram',
              account: telegram.account,
              chatId: entry.chatId,
              userId: entry.chatId,
              text: '',
              authorised: true,
              messageId: entry.messageId,
              receivedAt: new Date(entry.firstSeenAt).toISOString(),
            },
            'Me reinicié mientras atendía este mensaje y quedó a medias. No lo he repetido por si ya había hecho algo: dime «sigue» o repítemelo y lo retomo.',
            { quote: true },
          ).catch(() => null);
          if (id) updateJournal.done(entry.key);
        }
      })();
    }, 30_000).unref();
  }
  const lifecycle = installLifecycle({
    name: 'agent',
    onShutdown: async () => {
      // El vigilante se para en el PRIMER statement: desde aquí no salen avisos
      // nuevos durante todo el cierre. Su drain (acotado por el timeout de la
      // agenda) corre en paralelo con el resto del apagado y se espera justo
      // antes de cerrar las bases de datos.
      const vigilanteDrain = vigilante.stop();
      const idleDrain = mailIdle.stop();
      const attentionDrain = attention.stop();
      const channelDrain = registry.stopAll(true);
      // Observe early rejection while aborting turns; propagate it after drains.
      void channelDrain.catch(() => {});
      downloadsCtl.stop();
      // Stop acting first: a click mid-flight must not survive the shutdown.
      for (const thread of threads.values()) thread.agent.abort('external');
      telegram.cancelApprovals();
      denySpecialistAsksForChat(approvals);
      const pending = [...threads.values()].map((t) => t.tail.catch(() => {}));
      await drainThreadTails(pending);
      clearInterval(goalDeliveryTimer);
      routineRunner.stop();
      // Release the microphone before anything else slow: an ffmpeg that is still
      // holding the capture device would keep the next app (or the next start) from
      // opening it.
      conversationOn = false;
      endSession('apagado');
      pcSpeaker.dispose();
      await stopWake();
      // El listener del boton se para antes que los navegadores: sigue siendo
      // una superficie de red abierta, y el corte no deberia dejarla escuchando
      // mientras el resto de la maquinaria se desmonta.
      await stopTvButton(true);
      await stopAlerts();
      // El panel web también: si sigue escuchando, node no termina y Windows no puede
      // volver a lanzar la tarea (ni la versión nueva de una autoactualización).
      await panelStarted;
      await closePanel?.().catch(() => {});
      // Every Chromium, or the next start refuses to claim the profile dir.
      await Promise.all([...browsers.values()].map((b) => b.closeAll(true)));
      await screen.dispose();
      await vigilanteDrain;
      await attentionDrain;
      await idleDrain;
      await channelDrain;
      // Los servidores MCP stdio son hijos del daemon: sin este cierre sobreviven
      // al apagado (visto con el MCP de tech-pay-spain en la bateria e2e).
      closeAllMcpClients();
      store.close();
      memoryDb.close();
      goalsDb.close();
      docMemory.close();
      baseExpertos.close();
      log.info('daemon stopped', { threads: threads.size });
    },
  });

  control?.attach(lifecycle);
  const goalStore = new GoalStore({ db: goalsDb });
  const gestorStore = new GestorStore({ db: goalsDb });
  const goalNotifier = new GoalNotifier({
    db: goalsDb,
    resolveGoal: (id) => goalStore.read(id),
    // A goal's messages go to the chat (and thread) that owns the goal, and nowhere else.
    // Árbitro global (alta): si el día va cargado, devuelve null y el motor de
    // entrega reintenta en su reloj (24 h), sin perder el aviso de la meta.
    send: async (goal, text) => {
      const decision = arbitroAvisos.intentar({
        carril: 'metas',
        prioridad: 'alta',
        clave: `meta:${goal.id}:${text}`,
      });
      if (!decision.permitido) return null;
      const sentId = await createGoalNotifySend({ telegram, messageThread, log })(goal, text);
      if (sentId) decision.reserva.confirmar();
      else decision.reserva.liberar();
      return sentId;
    },
  });
  // The goal delivery engine: pending notifications (a decision Nico never
  // saw, a closing note) retry on their own clock, independent of any goal's
  // cron, of pause/resume and of the daily budget. It only delivers; it never
  // runs work. Rows live in SQLite, so retries survive restarts up to 24h.
  const goalDeliveryTimer = setInterval(() => {
    void goalNotifier.flushAll().catch((err: unknown) => {
      log.warn('goal delivery flush failed', { err });
    });
  }, NOTIFY_FLUSH_INTERVAL_MS);
  goalDeliveryTimer.unref();
  void goalNotifier.flushAll().catch(() => {}); // a reboot delivers at once
  // Avisos de compromisos vencidos/próximos: tras PA_COMPROMISOS_AVISOS y con
  // el árbitro global aprobando el carril; sin flag no sale nada. Cada aviso
  // va al chat (e hilo) dueño del compromiso, como los de metas.
  const compromisoStore = new CompromisoStore({ db: goalsDb });
  const compromisosTimer = setInterval(() => {
    void (async () => {
      for (const scopeKey of compromisoStore.scopesConAbiertos()) {
        const target = goalNotifyTarget(scopeKey);
        if (!target) continue;
        await enviarAvisosCompromisos({
          store: compromisoStore,
          scope: scopeKey,
          arbitro: arbitroAvisos,
          send: async (text) => {
            const sentId = await telegram.send({
              channel: 'telegram',
              account: telegram.account,
              chatId: target.chatId,
              text,
              threadId: target.threadId,
              replyToMessageId: target.replyToMessageId,
            });
            if (sentId) messageThread.set(`${target.chatKey}:${sentId}`, scopeKey);
            return Boolean(sentId);
          },
        }).catch((err: unknown) => log.warn('compromisos avisos failed', { err }));
      }
    })();
  }, 30 * 60_000);
  compromisosTimer.unref();
  // Tick de objetivo y tarea de rutina: src/daemon/goal-tick.ts y routine-task.ts.
  const threadTickDeps = {
    threadFor: getOrCreateThread,
    sessions,
    contextNoteFor: (thread: Thread, prompt: string) => {
      const base = buildContextNote(
        thread,
        store,
        memory,
        snapshot,
        workstreams,
        skills,
        sessions,
        ownerProfile,
        prompt,
        isOwnerDm(inboundFor(thread), vigilanteOwnerId),
        projectContexts,
        {
          ownerId: vigilanteOwnerId,
          onMemoryContext: (info) =>
            recallTelemetry.record({
              source: 'context',
              mode: 'lexical',
              fallback: false,
              ...info,
            }),
        },
      );
      // Rutinas/objetivos tambien leen los instintos maduros, fundidos entre
      // las superficies del dueno como en el turno de chat.
      let note = '';
      try {
        const scopes = ownerInstinctScopes(thread.key, instincts.scopes(), vigilanteOwnerId);
        note = formatInstinctsNote(instincts.rulesIn(scopes), instincts.suggestIn(scopes));
      } catch (err) {
        log.warn('instincts note for tick failed', { err: String(err) });
      }
      return note ? `${base}\n${note}` : base;
    },
    safeRemember,
    // El trabajo autonomo aprende igual que el chat: lecciones + refine.
    learn: (thread: Thread, result: AgentRunResult) => {
      const { learned, refined } = learnFromRun(skills, result, localDay());
      if (learned.length) log.info('lessons saved (tick)', { thread: thread.name, ids: learned });
      if (refined.length)
        log.info('skills refined in use (tick)', { thread: thread.name, ids: refined });
    },
  };
  const goalTickExecute = createGoalTickExecute({ ...threadTickDeps, actions });
  const goalRunner = new GoalRunner({
    goals: goalStore,
    workstreams,
    notifier: goalNotifier,
    store,
    sync: () => routineRunner.sync(),
    onDone: (goal) => {
      if (!goal.workstreamId) return;
      safeRemember(() => workstreams.update(goal.workstreamId as string, { status: 'done' }));
    },
    execute: goalTickExecute,
  });

  // «/cron parar <rutina>»: corta solo esa ejecución (antes solo /stop, que para todo el chat).
  const routineStops = new RoutineStops();
  const runRoutineTask = createRoutineTask(threadTickDeps, {
    stops: routineStops,
    abortThread: (t) => {
      t.agent.abort('external');
      backgroundDelegates.abortThread(t.key);
    },
  });

  const routineDelivery = new RoutineDeliveryStore(join(paths.state, 'routine-delivery.json'));
  const traficoVistos = new TraficoVistosStore(join(paths.state, 'trafico-avisos.json'));
  /** Avisos al llegar: casa = PA_BRIEFING_LAT/LON; otros sitios, por nombre (Open-Meteo). */
  const llegadaDeps = (): LlegadaDeps => ({
    store: new LlegadaStore(join(paths.state, 'avisos-llegada.json')),
    home: () => weatherConfigFromEnv(),
    geocode: (place) => geocodePlace(place),
  });
  const sendToChat = (
    chatId: string,
    text: string,
    buttons?: Array<{ label: string; action: string }>,
  ) => telegram.send({ channel: 'telegram', account: telegram.account, chatId, text, buttons });
  // Botones de los avisos: en disco para que sigan sirviendo tras reiniciar (auto-update).
  const firedReminders = new FiredReminders(
    Date.now,
    200,
    join(paths.state, 'botones', 'recordatorios.json'),
  );
  // «Vigila esto cada 10 min» en el mismo chat y con su contexto (daemon/latido.ts): corre
  // como una rutina en el hilo, solo escribe si cambia algo y se para solo.
  const latidos = new Latidos({
    run: (prompt, scope, l) =>
      runRoutineTask(prompt, {
        scope,
        routine: {
          id: `latido-${l.id}`,
          scope,
          name: latidoRoutineName(l),
          kind: 'schedule',
          params: null,
          steps: null,
          prompt,
          schedule: null,
          enabled: true,
          createdAt: new Date(l.startedAt).toISOString(),
          updatedAt: new Date(l.startedAt).toISOString(),
          lastRunAt: null,
        },
      }),
    // Pedido por el dueño: el árbitro no lo bloquea (perdería el cambio), pero
    // cuenta para el presupuesto global de los demás carriles.
    send: (chatId, text) => {
      arbitroAvisos.registrar({ carril: 'latido', prioridad: 'alta' });
      return sendToChat(chatId, text);
    },
    onWake: (outcome) => recordWake('latido', outcome),
    isBusy: (scope) => [...threads.values()].some((t) => t.key === scope && t.active),
    file: join(paths.state, 'latidos.json'),
    // «Deja de vigilar» a media comprobación: corta ese turno (como /cron parar).
    abortCheck: (l) => {
      routineStops.stop(l.scope, latidoRoutineName(l));
    },
  });
  latidos.restore();
  // F4: rutinas de comando (sin modelo), apagadas salvo PA_CRON_COMANDOS=1.
  const commandRoutines = new CommandRoutineStore(join(paths.state, 'command-routines.json'));
  // Scripts del usuario en eventos (PA_SCRIPTS=1; cada uno aprobado con /scripts aprobar).
  const userScripts = new UserScripts({
    dir: join(paths.state, 'scripts'),
    logFile: join(paths.log, 'scripts.log'),
    notify: (text) => {
      const chatId = resolveOwnerDmChatId(
        [...threads.values()].map((t) => t.chatKey),
        vigilanteOwnerId,
      );
      return chatId ? sendToChat(chatId, text) : undefined;
    },
  });
  if (userScripts.enabled()) {
    try {
      userScripts.ensureDir();
    } catch (err) {
      log.warn('scripts: no pude crear la carpeta', { err: String(err) });
    }
  }
  const fireScripts = (event: ScriptEvent, text: string, extra?: Record<string, string>): void => {
    if (!userScripts.enabled()) return;
    void userScripts
      .fire(event, text, extra)
      .catch((err) => log.warn('scripts: fallo', { event, err: String(err) }));
  };
  // Dueño para filtrar lo que graba Actividad. Se asigna tras resolver vigilanteOwnerId (más
  // abajo, tras un await); hasta entonces falla cerrado: solo lo local, nunca un ReferenceError.
  let ownerIdActividad: number | undefined;
  const runRoutineFire = createRoutineFire({
    store,
    fireCommand: commandRoutinesEnabled()
      ? (ctx) =>
          runStoppable(routineStops, ctx.scope, ctx.routine.name, (signal) =>
            fireCommandRoutine(commandRoutines, ctx.routine, { enabled: true, signal }),
          )
      : undefined,
    tickGoal: (name) => goalRunner.tickByRoutineName(name),
    runTask: runRoutineTask,
    send: sendToChat,
    reminderButtons: (scope, text) => reminderButtons(firedReminders.remember(scope, text)),
    delivery: routineDelivery,
    outputDir: join(paths.state, 'salidas'),
    sync: () => routineRunner.sync(),
    droppedRemindersPath: join(paths.state, 'dropped-reminders.jsonl'),
    // Sin red o con el modelo caído, la rutina se reintenta y llega con retraso.
    outageDelaysMs: envSwitchOn('PA_AUTO_RETRY') ? undefined : [],
    // Informes que Telegram no aceptó: en disco, para reenviarlos tras un reinicio.
    resendQueue: new RoutineResendQueue(join(paths.state, 'rutinas-reenvio.json')),
    // Últimas ejecuciones de cada rutina (/cron historial y la tarjeta Rutinas).
    history: routineHistoryAt(paths.state, routineBornAt),
    onWake: (outcome) => recordWake('rutina', outcome),
    // Scripts del usuario: rutina.ps1 al terminar una rutina, recordatorio-*.ps1 al sonar.
    onDone: (d) => {
      // Queda en el registro de acciones (Actividad del panel): nombre o texto corto, nunca la salida.
      const accion = accionDeDisparo(d, ownerIdActividad);
      if (accion) actions.record(accion);
      if (d.reminder) fireScripts('recordatorio', d.text);
      else
        fireScripts('rutina', d.text, {
          ASISTENTA_RUTINA: d.name,
          ASISTENTA_OK: d.ok ? '1' : '0',
          ASISTENTA_SALIDA: d.salida.slice(0, 2000),
        });
    },
  });
  runRoutineFire.resumePending();

  // Subtareas en segundo plano cortadas por un reinicio (autoactualización, apagón):
  // se retoman solas y su resultado entra en el hilo que las pidió.
  resumeBackgroundJobs();

  // F1: recupera una vez el último disparo perdido con el PC apagado o dormido,
  // dentro de su ventana de gracia. PA_ROUTINE_CATCHUP=0 (o no/false/off) lo desactiva.
  const routineRunner = new RoutineRunner({
    store,
    run: runRoutineFire,
    catchUp: envSwitchOn('PA_ROUTINE_CATCHUP'),
  });
  // Reminders dropped while there was no connection: told once when sending works again.
  setInterval(
    () => void announceDropped(join(paths.state, 'dropped-reminders.jsonl'), sendToChat),
    DROPPED_NOTICE_EVERY_MS,
  ).unref();
  // Overdue one-time reminders are delivered and deleted BEFORE the scheduler starts,
  // so a job due this minute cannot also fire fresh (see deliverMissedThenStart).
  void deliverMissedThenStart({
    store,
    send: sendToChat,
    reminderButtons: (scope, text) => reminderButtons(firedReminders.remember(scope, text)),
    start: () => routineRunner.start(),
  });

  // Disparadores por evento (token-cero): un archivo nuevo, un aviso de precio
  // o un mensaje disparan rutinas ya guardadas. El reparto es el MISMO de las
  // rutinas cron (runRoutineFire), así que no cuesta tokens ni duplica lógica.
  const triggerEngine = new TriggerEngine({
    store,
    run: (prompt, ctx) => runRoutineFire(prompt, { scope: ctx.scope, routine: ctx.routine }),
  });

  // ---- vigilante (ojo de águila) -------------------------------------------
  // Barrido proactivo: cada 30 min mira la agenda unificada (calendario + correo
  // + pendientes) y avisa por Telegram SOLO de lo nuevo, una vez por hallazgo
  // (el módulo guarda lo ya notificado en sqlite). Primer barrido a los 5 min:
  // al arrancar, las fuentes aún se están calentando.
  // Owner de los avisos: allowlist unitaria (asistente personal, ese usuario es
  // el dueño) o config explícita `vigilante:ownerUserId` en vault. La allowlist
  // autoriza USO del bot, NO propiedad de la agenda; sin owner verificado el
  // vigilante no envía nada (fail-closed).
  const vigilanteOwnerConfigured = Number((await vaultGet('vigilante:ownerUserId'))?.trim());
  const vigilanteOwnerId = resolveOwnerUserId(
    allowed,
    Number.isSafeInteger(vigilanteOwnerConfigured) && vigilanteOwnerConfigured > 0
      ? vigilanteOwnerConfigured
      : null,
  );
  ownerIdActividad = vigilanteOwnerId ?? undefined;
  // Chat privado del dueño (DM de Telegram verificado). Vigilante y resumen diario se
  // mandan ahí, así que solo leen los seguimientos de ese chat, no los de los grupos.
  const ownerDmFollowupKey = (): string | undefined => {
    const keys = [...threads.values()].map((t) => t.chatKey);
    const chatId = resolveOwnerDmChatId(keys, vigilanteOwnerId);
    return chatId ? ownerDmKeyFor(keys, chatId) : undefined;
  };
  panelGoals.initialize(goalStore, vigilanteOwnerId);
  // Tareas pasadas al agente (src/daemon/tareas-agente.ts): una por vez, solo del chat privado
  // del dueño, con el turno de rutinas (mismo hilo y mismo gate de aprobaciones). PA_TAREAS_AGENTE=0 lo apaga.
  if (envSwitchOn('PA_TAREAS_AGENTE')) {
    const ownerScope = (): string | undefined =>
      ownerDmFollowupKey()?.split(':').slice(0, 3).join(':');
    const tareasAgente = new TareasAgente({
      board: new TaskBoard(join(paths.state, 'tareas.json')),
      scope: ownerScope,
      run: (prompt, scope, task) =>
        runRoutineTask(prompt, {
          scope,
          routine: {
            id: `tarea-agente-${task.id}`,
            scope,
            name: `tarea-agente-${task.id}`,
            kind: 'schedule',
            params: null,
            steps: null,
            prompt,
            schedule: null,
            enabled: true,
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
            lastRunAt: null,
          },
        }),
      send: (chatId, text) => sendToChat(chatId, text),
      isBusy: (scope) => [...threads.values()].some((t) => t.chatKey === scope && t.active),
      quiet: () => inQuietHours(Date.now(), ownerQuiet(), localTimeZone()),
    });
    void tareasAgente.recover().catch(() => null);
    setInterval(() => void tareasAgente.tick().catch(() => null), tareasAgenteTickMs()).unref();
  }
  // Perfil v2 por propietario: fuente del bloque <perfil> del prompt. Si está
  // vacío, buildContextNote cae al PERFIL.md legado (compatibilidad).
  const ownerProfile = new OwnerProfile(
    join(paths.state, 'profile', `${vigilanteOwnerId ?? 'local'}.json`),
    // Copia legible en la carpeta de memoria (memoria/sobre-ti.md), al día en cada cambio.
    { espejo: join(paths.memoria, ESPEJO_PERFIL) },
  );

  const attention = new AttentionQueue({
    db: memoryDb,
    now: Date.now,
    timeZone: localTimeZone(),
    enabled: () =>
      getOjoEnabled(memoryDb) &&
      attentionAvailable(config) &&
      // Freno de presupuesto (F2): el ojo se pausa (no juzga: eso gasta modelo)
      // y los eventos quedan pendientes para cuando se levante.
      !budgetBrakeActive() &&
      resolveOwnerDmChatId(
        [...threads.values()].map((t) => t.chatKey),
        vigilanteOwnerId,
      ) !== null,
    judge: createAttentionJudge(config),
    // Tope diario estricto solo en la ruta de utilidad (de pago con permiso
    // explícito); la gratuita se rige por los límites de siempre.
    callBudgetPerDay: () => {
      const route = attentionRoute(config);
      return route?.kind === 'utility' ? route.dailyMax : null;
    },
    pace: () => currentLimits(memoryDb),
    arbitro: (clave) =>
      arbitroAvisos.intentar({ carril: 'ojo', prioridad: 'normal', clave: `ojo:${clave}` }),
    send: async (text) => {
      const chatId = resolveOwnerDmChatId(
        [...threads.values()].map((t) => t.chatKey),
        vigilanteOwnerId,
      );
      if (!chatId) return false;
      await telegram.send({ channel: 'telegram', account: telegram.account, chatId, text });
      return true;
    },
  });
  // Disparador «correo» (token-cero): un correo nuevo de tal remitente y/o asunto
  // dispara una rutina guardada. Usa la misma conexión IDLE (solo lectura) que el ojo.
  const hasMailTrigger = (): boolean =>
    store.listTriggers().some((t) => t.enabled && t.event === 'correo') ||
    userScripts.wants('correo');
  const mailTriggers = createMailTriggerFeed({
    emit: (event) => {
      fireScripts('correo', event.text);
      return triggerEngine.emit(event);
    },
    seen: kvSeenIds(
      { get: (k) => store.kvGet(k), set: (k, v) => store.kvSet(k, v) },
      'trigger:correo:seen',
    ),
    active: hasMailTrigger,
    onError: (err) => log.warn('trigger correo falló', { err: String(err) }),
  });
  // Disparador «evento» (token-cero): un evento del calendario a punto de empezar dispara
  // una rutina guardada. Sin disparadores «evento» no se lee el calendario.
  startCalendarTriggers(
    createCalendarTriggerTick({
      leads: () =>
        store
          .listTriggers()
          .filter((t) => t.enabled && t.event === 'evento')
          .flatMap((t) => {
            const m = parseEventoMatch(t.match);
            return m.ok ? [m.leadMin] : [];
          }),
      load: async () =>
        (
          await loadCalendar({
            readLocal: () => readLocalCalendar(join(paths.state, 'calendar', 'local.ics')),
            getUrl: () => vaultGet('calendar:icsUrl'),
            fetchText: (url) => fetchIcsText(url),
            readGoogle: googleCalendarReader(),
            days: 2,
          })
        ).events,
      emit: (event) => triggerEngine.emit(event),
      seen: kvSeenIds(
        { get: (k) => store.kvGet(k), set: (k, v) => store.kvSet(k, v) },
        'trigger:evento:seen',
      ),
      onError: (err) => log.warn('trigger evento falló', { err: String(err) }),
    }),
  );
  /**
   * Las invitaciones de calendario de verdad (METHOD:REQUEST, futuras) que llegan al correo:
   * una tarjeta al privado del dueño con «✅ Sí, apúntala» y «📲 .ics (iPhone)». Sin modelo.
   */
  /**
   * Recordatorios por tema con el correo nuevo: quién lo manda, el asunto y el principio del
   * cuerpo. Un aviso por recordatorio (los mismos topes que al escribir: 3 veces, 24 h), con su
   * «🔕», al privado del dueño. Los ya leídos no cuentan.
   */
  const intencionesCorreo = async (messages: MailMessage[]): Promise<void> => {
    const owner = briefingOwner();
    const nuevos = messages.filter((m) => !m.seen);
    if (!owner || !nuevos.length) return;
    const it = await import('./intenciones.js');
    const store = new it.IntencionesStore(join(paths.state, 'intenciones.json'));
    const chat = chatKey({ channel: 'telegram', account: telegram.account, chatId: owner });
    for (const m of nuevos) {
      for (const i of store.disparar(chat, it.textoDeCorreo(m), Date.now())) {
        const b =
          i.veces < it.INTENCION_MAX_VECES
            ? commandButton(it.OLVIDAR_LABEL, 'intenciones', String(i.id), 'olvidar')
            : undefined;
        await telegram.send({
          channel: 'telegram',
          account: telegram.account,
          chatId: owner,
          text: it.textoAviso(i, {
            correo: { de: it.remitenteCorto(m.from), asunto: m.subject },
          }),
          ...(b ? { buttons: [b] } : {}),
        });
      }
    }
  };
  const avisarInvitacionesCorreo = async (messages: MailMessage[]): Promise<void> => {
    const owner = briefingOwner();
    const conIcs = messages.filter((m) => m.calendarios?.length);
    if (!owner || !conIcs.length) return;
    const iv = await import('./mail/invitacion-aviso.js');
    const store = new iv.InvitacionesCorreo(join(paths.state, 'invitaciones-correo.json'));
    const tz = localTimeZone();
    const now = new Date();
    for (const m of conIcs) {
      for (const inv of store.nuevas(iv.invitacionesDe(m.calendarios ?? [], m, tz, now), tz, now)) {
        // Cambio de hora o cancelación de una que se apuntó (mismo UID): mover o quitar ESA.
        const previa = store.previa(inv);
        // Gmail suele añadirla solo: si ya está en su Google Calendar, «ya está» y sin «✅».
        const gg = await import('./mail/invitacion-google.js');
        const conGoogle = gg.decidirConGoogle(
          inv,
          previa,
          inv.cancela || previa
            ? null
            : await eventoDeInvitacion(
                {
                  vault: { get: vaultGet, set: vaultSet, delete: vaultDelete },
                  timeZone: localTimeZone,
                },
                { ...(inv.uid ? { uid: inv.uid } : {}), titulo: inv.titulo, inicio: inv.inicio },
              ),
        );
        if (conGoogle.kind !== 'normal') {
          await telegram.send({
            channel: 'telegram',
            account: telegram.account,
            chatId: owner,
            text: gg.textoYaEnCalendario(inv, conGoogle),
          });
          continue;
        }
        const buttons = (
          inv.cancela
            ? [commandButton('🗑️ Sí, quítala', 'invitacion', inv.clave, 'quitar')]
            : [
                previa
                  ? commandButton('✅ Sí, cámbiala', 'invitacion', inv.clave, 'cambiar')
                  : commandButton('✅ Sí, apúntala', 'invitacion', inv.clave, 'apuntar'),
                commandButton('📲 .ics (iPhone)', 'invitacion', inv.clave, 'ics'),
              ]
        ).filter((b): b is { label: string; action: string } => b !== undefined);
        await telegram.send({
          channel: 'telegram',
          account: telegram.account,
          chatId: owner,
          text: iv.textoInvitacion(inv, previa),
          ...(buttons.length ? { buttons } : {}),
        });
      }
    }
  };
  // «/correo vigilar on»: IDLE solo para las tarjetas de invitación y los recordatorios por tema.
  const mailKv = {
    get: (k: string) => store.kvGet(k),
    set: (k: string, v: string) => store.kvSet(k, v),
  };
  /** Por qué hace falta la conexión IDLE (el ojo, un disparador «correo» o el aviso ligero). */
  const motivosIdle = () => ({
    ojo: attentionAvailable(config),
    disparador: hasMailTrigger(),
    ligero: vigilarLigero(mailKv),
  });
  // IDLE requires existing mail credentials and a verified owner DM. No new account or scope.
  // Without the free attention model it only runs when a «correo» trigger exists.
  const mailIdle = new MailIdleTransport({
    account: loadReadMailAccount,
    load: (scope) => {
      try {
        const raw = store.kvGet(`attention:imap:${scope}`);
        return raw ? (JSON.parse(raw) as IdleCursor) : null;
      } catch {
        return null;
      }
    },
    save: (scope, cursor) => store.kvSet(`attention:imap:${scope}`, JSON.stringify(cursor)),
    deliver: async (messages, scope) => {
      // «📅 Te ha llegado una invitación por correo… ¿La apunto?» (una vez por evento).
      await avisarInvitacionesCorreo(messages).catch((err: unknown) =>
        log.warn('invitación por correo: aviso no enviado', { err: String(err) }),
      );
      // «cuando hable con Marta, recuérdame…»: un correo de Marta (o que habla de Indra) también.
      await intencionesCorreo(messages).catch((err: unknown) =>
        log.warn('correo: recordatorio por tema no enviado', { err: String(err) }),
      );
      await mailTriggers(messages, scope);
      const paso = trasAvisos({
        ojo: attentionAvailable(config) && getOjoEnabled(memoryDb),
        disparador: hasMailTrigger(),
        ligero: vigilarLigero(mailKv),
      });
      // Solo disparadores o «/correo vigilar on»: el correo ya se ofreció; el ojo no lo quiere.
      if (paso === 'leido') return;
      if (paso === 'rechazar') throw new Error('Attention disabled');
      const deliveries = messages.map((m) => ({
        source: 'mail' as const,
        id: `${scope}:${m.id}`,
        text: mailAttentionText(m),
        at: m.at,
      }));
      // Freno de presupuesto (F2): el correo se aplaza, no se pierde: el throw
      // es el mismo que cuando la cola no acepta la entrega, y el cursor IMAP
      // no avanza (src/mail/idle.ts: solo avanza tras aceptación durable).
      if (budgetBrakeActive()) {
        brakeStore.noteDeferred(localDay(), 'correo', deliveries.length);
        throw new Error('Attention queue did not accept delivery');
      }
      await attention.offer(deliveries);
      if (!deliveries.every((event) => attention.accepted(event))) {
        throw new Error('Attention queue did not accept delivery');
      }
    },
    status: (state) => log.info('attention IMAP', { state }),
  });
  if (necesitaIdle(motivosIdle())) mailIdle.start();
  // Descargas: nace apagado (/ojo descargas on). Un vigilante de carpeta por encendido.
  const downloadsCtl = createDownloadsController({
    db: memoryDb,
    getOverride: async () => (await vaultGet('ojo:downloadsDir'))?.trim() || undefined,
    // Disparador 'archivo': solo entra una descarga de verdad nueva (dedupe en
    // recordDownload). Evento global (scope ''): dispara en cualquier chat.
    onNew: (filename) => {
      fireScripts('descarga', filename);
      void triggerEngine.emit({ type: 'archivo', scope: '', text: filename }).catch((err) => {
        log.warn('trigger archivo falló', { err: String(err) });
      });
    },
  });

  if (getDownloadsEnabled(memoryDb)) {
    const st = await downloadsCtl.apply().catch(() => null);
    if (!st?.running)
      log.warn('descargas: encendido pero sin vigilar', { reason: st?.reason ?? 'error' });
  }
  // Pantalla: nace apagada (/ojo pantalla on). Solo Windows con escritorio interactivo. La
  // captura va a un temporal propio que se borra siempre; no se guarda ni imagen ni texto bruto.
  let lastScreenScan: ScanOutcome | null = null;
  const screenScan = async (): Promise<ScanOutcome> => {
    if (process.platform !== 'win32') {
      lastScreenScan = { ok: false, reason: 'solo funciona en Windows' };
      return lastScreenScan;
    }
    lastScreenScan = await scanScreenOnce({
      db: memoryDb,
      interactive: hasInteractiveDesktop,
      windows: async () =>
        (await listWindows()).map((w) => ({ title: w.title, process: w.process })),
      capture: async () => {
        if (!(await ocrAvailable())) throw new Error('sin OCR de Windows');
        const shooter = new WindowsScreen();
        const dir = mkdtempSync(join(tmpdir(), 'ojo-pantalla-'));
        const cleanup = (): void => {
          rmSync(dir, { recursive: true, force: true });
          void shooter.dispose();
        };
        try {
          const shot = await shooter.screenshot();
          const file = join(dir, 'p.jpg');
          writeFileSync(file, shot.image);
          return { path: file, cleanup };
        } catch (err) {
          cleanup();
          throw err;
        }
      },
      ocr: async (path) => (await ocrImage(path)).lines.map((l) => l.text),
    });
    return lastScreenScan;
  };
  const vigilante = startVigilanteLoop(
    {
      db: memoryDb,
      get quiet() {
        return ownerQuiet();
      },
      screenScan,
      downloadsHealth: () => downloadsCtl.apply(),
      downloadsSuppressed: () => downloadsCtl.suppressed(),
      agenda: async () => {
        let calendarReason: string | undefined;
        const agenda = await buildAgenda({
          calendar: async () => {
            const calendarSnapshot = await loadCalendar({
              readLocal: () => readLocalCalendar(join(paths.state, 'calendar', 'local.ics')),
              getUrl: () => vaultGet('calendar:icsUrl'),
              fetchText: (url) => fetchIcsText(url),
              readGoogle: googleCalendarReader(),
              // Los mismos 35 días que pide la agenda de abajo (sin esto, el calendario
              // solo se leía 7 días y las caducidades a 30 días nunca llegaban de él).
              days: calendarDaysFor(VIGILANTE_AGENDA_DAYS),
            });
            calendarReason = calendarSnapshot.reason;
            const events = calendarSnapshot.events;
            // Freno de presupuesto (F2): el aviso de la reunión se aplaza; la
            // reunión sigue en la agenda del resumen de la mañana, no se pierde.
            const soon = events
              .filter(
                (e) => !e.allDay && e.start > Date.now() && e.start - Date.now() < 2 * 3_600_000,
              )
              .map((e) => ({
                source: 'meeting' as const,
                id: `${e.title}:${e.start}`,
                text: `${e.title} - ${new Date(e.start).toISOString()}`,
                at: Date.now(),
              }));
            if (budgetBrakeActive()) brakeStore.noteDeferred(localDay(), 'reunión', soon.length);
            else void attention.offer(soon);
            return events;
          },
          mail: async () => {
            const account = await loadMailAccount();
            if (!account) return [];
            // Tres días hacia atrás: el extractor solo propone fechas futuras, y un
            // buzón entero por barrido es ruido y tiempo de IMAP.
            // Deadline duro: un IMAP colgado no se apila entre barridos.
            const messages = await searchMail(
              account,
              { since: Date.now() - 3 * 86_400_000 },
              30,
              20_000,
            );
            return messages;
          },
          followups: () => ownerDmFollowups(followups, ownerDmFollowupKey()),
          // 35 días: las caducidades avisan a 30 días; lo demás sigue en 7 (collectFindings).
          days: VIGILANTE_AGENDA_DAYS,
        });
        if (calendarReason) agenda.notes.push(calendarReason);
        return agenda;
      },
      // Cargos raros: la primera vez siembra el historial (hasta 200 correos de 120 días);
      // después solo los últimos días. Mismo tope duro que el correo de la agenda.
      charges: async (sinceMs) => {
        const account = await loadMailAccount();
        if (!account) return [];
        const seeding = Date.now() - sinceMs > 10 * 86_400_000;
        return searchMail(account, { since: sinceMs }, seeding ? 200 : 30, 30_000);
      },
      // Ahorro: escáner de suscripciones (solo lectura, docs/ahorro.md). La primera
      // pasada solo siembra el historial; las nuevas se proponen en el aviso. Comparte
      // fuente y marca con el tick de 6 h, y el mismo interruptor (PA_AHORRO_ESCANEO).
      ahorroMail: ahorroFuenteCorreo,
      ahorroEnabled: () => envSwitchOn('PA_AHORRO_ESCANEO'),
      // Árbitro global: el digest (ahorro incluido) comparte presupuesto,
      // cooldown y dedup con ojo/briefing/metas. El silencio ya lo aplicó el
      // vigilante; si el árbitro aplaza, todo queda pendiente al próximo barrido.
      arbitro: ({ prioridad, clave }) =>
        arbitroAvisos.intentar({
          carril: 'vigilante',
          prioridad,
          clave,
          respetarSilencio: false,
        }),
      send: (text) => {
        // Destinatario fijo: el DM del owner verificado arriba. Un grupo — aunque
        // hable un usuario permitido — NO es destino: la agenda es privada. Sin DM
        // del owner, fail-closed: no se envía y se reintenta en el próximo barrido.
        const chatId = resolveOwnerDmChatId(
          [...threads.values()].map((t) => t.chatKey),
          vigilanteOwnerId,
        );
        if (!chatId) {
          log.warn('vigilante: sin DM de owner verificado; el hallazgo queda pendiente', {});
          return Promise.resolve(false);
        }
        return telegram
          .send({ channel: 'telegram', account: telegram.account, chatId, text })
          .then(() => true)
          .catch((err: unknown) => {
            log.warn('vigilante: send failed', { err });
            return false;
          });
      },
    },
    localTimeZone(),
    30 * 60 * 1000,
    5 * 60 * 1000,
  );

  const mailReplyCards = new Map<string, string>();
  // Explicit authenticated owner command, intentionally not exposed as an agent tool.
  const cmdCorreo = async (inbound: Inbound, args: string): Promise<void> => {
    if (
      String(inbound.userId) !== String(vigilanteOwnerId) ||
      inbound.chatId !== String(vigilanteOwnerId)
    ) {
      await say(inbound, 'Correo solo disponible en el DM del dueño.', { quote: true });
      return;
    }
    const vigilar = vigilarOrden(args);
    if (vigilar) {
      if (vigilar !== 'estado') setVigilarLigero(mailKv, vigilar === 'on');
      const m = motivosIdle();
      if (necesitaIdle(m)) mailIdle.start();
      else await mailIdle.pause();
      const cuenta = await loadReadMailAccount()
        .then((a) => a !== null)
        .catch(() => false);
      await say(
        inbound,
        textoVigilar({
          orden: vigilar,
          on: m.ligero,
          cuenta,
          otros: { ...m, ligero: false },
        }),
        { quote: true },
      );
      return;
    }
    if (args.trim() === 'estado') {
      try {
        await say(inbound, (await mailStatus()).lines.join('\n'), { quote: true });
      } catch {
        await say(inbound, 'No se pudo leer el estado del correo.', { quote: true });
      }
      return;
    }
    if (args.trim() === 'lista') {
      try {
        const account = await loadReadMailAccount();
        if (!account) {
          await say(
            inbound,
            'No tienes configurada la lectura del correo. «/correo estado» te dice qué falta.',
            { quote: true },
          );
          return;
        }
        const rows = await listReplyInbox(account);
        for (const row of rows) {
          const clean = (text: string) => sliceSafe(text.replace(/\s+/g, ' '), 180);
          const card = await say(
            inbound,
            `${row.ref}\nDe (no verificado): ${clean(row.from)}\nAsunto: ${clean(row.subject)}\nResponde a ESTE mensaje con "responde a ese" y, en nueva línea, tu texto exacto.`,
            { quote: true },
          );
          if (card) mailReplyCards.set(card, row.ref);
          while (mailReplyCards.size > 100) {
            const key = mailReplyCards.keys().next().value;
            if (key) mailReplyCards.delete(key);
          }
        }
        if (!rows.length) await say(inbound, 'INBOX no devuelve correos.', { quote: true });
      } catch (err) {
        log.warn('mail list failed', redact({ err }));
        await say(inbound, 'No se pudo leer la lista de correo.', { quote: true });
      }
      return;
    }
    const chosen = resolveReplyCard(args, inbound.replyToMessageId, mailReplyCards);
    const input = chosen ? `responder ${chosen}\n${args.slice(args.indexOf('\n') + 1)}` : args;
    const match = /^responder\s+([1-9]\d*:[1-9]\d*)\s*\n([\s\S]+)$/.exec(input);
    if (!match) {
      await say(
        inbound,
        'Para contestar un correo, responde a su aviso y escribe lo que quieres decir. Si quieres ver cómo va el correo o los últimos que han llegado, dímelo. «/correo vigilar on» te avisa de invitaciones y recordatorios por tema sin gastar modelo.',
        { quote: true },
      );
      return;
    }
    try {
      const result = await replyOnOwnerRequest(match[1] ?? '', match[2] ?? '', {
        readAccount: loadReadMailAccount,
        sendAccount: loadSendMailAccount,
        review: async (preview) =>
          (await telegram.offerApproval(randomUUID(), inbound.chatId, preview)).approved,
      });
      await say(
        inbound,
        result.ok
          ? 'Correo enviado (aceptado por SMTP, no confirma entrega).'
          : (result.error ?? 'No enviado.'),
        { quote: true },
      );
    } catch {
      await say(
        inbound,
        'No se pudo preparar o enviar el correo. No se reintenta automáticamente; revisa Enviados antes de repetir si hubo un fallo de red.',
        { quote: true },
      );
    }
  };

  /** `/ojo [on|off]`: interruptor general del ojo de águila y su estado. */
  let ocrBusy = false;
  const ocrEspera = createOcrEspera();
  /** «hazlo buscable» con el archivo, o el archivo que llega tras «/ocr» sin archivo. */
  const ocrByWords = (inbound: Inbound): OcrMode | null => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) return null;
    const mode = ocrWordsMode(inbound, ocrEspera.isArmed(inbound.chatId));
    if (inbound.documentFileId || inbound.photoFileId) ocrEspera.clear(inbound.chatId);
    return mode;
  };
  const cmdOcr = async (inbound: Inbound, args: string): Promise<void> => {
    const mode = parseOcrMode(args);
    if (!mode) {
      await say(inbound, 'Mándame el PDF o la foto y te saco el texto.', { quote: true });
      return;
    }
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    // Un álbum (varias fotos o documentos de una vez) se lee entero, no solo el primero.
    const files = ocrFiles(inbound);
    if (!files.length) {
      ocrEspera.arm(inbound.chatId);
      await say(inbound, OCR_SIN_ARCHIVO, { quote: true });
      return;
    }
    ocrEspera.clear(inbound.chatId);
    if (ocrBusy) {
      await say(
        inbound,
        'Estoy con otro documento. Este no lo he procesado: mándalo de nuevo cuando termine.',
        { quote: true },
      );
      return;
    }
    ocrBusy = true;
    try {
      await ocrEachFile(files, {
        download: (id) => telegram.downloadFile(id),
        run: (bytes, name) =>
          runOcrJob(
            bytes,
            { name, progressDir: join(paths.state, 'ocr-progreso') },
            mode,
            windowsDeps,
          ),
        sendFile: (f) =>
          telegram.sendDocumentBytes(
            Number(inbound.chatId),
            f.bytes,
            f.filename,
            '',
            inbound.threadId,
          ),
        say: (text) => say(inbound, text, { quote: true }),
      });
    } catch (err) {
      log.warn('ocr command failed', { err: String(err).slice(0, 200) });
      await say(inbound, 'No he podido terminar el OCR. Tu original no se ha tocado.', {
        quote: true,
      }).catch(() => {});
    } finally {
      ocrBusy = false;
    }
  };

  /** La respuesta «precio | iPhone 16, Pixel 9» completa la investigación amplia. */
  const askWideArgs = (inbound: Inbound): void =>
    preguntas.ask(chatKey(inbound), 'investiga', {
      prefix: 'amplio ',
      accepts: (t) => t.includes('|'),
    });
  /** «enciéndelo» tras «apagado (es lo normal)» enciende esa parte del ojo. */
  const askOjoOn = (inbound: Inbound, what: 'descargas' | 'pantalla'): void =>
    preguntas.ask(chatKey(inbound), 'ojo', {
      answer: (t) => (ojoOnAnswer(t) ? `${what} on` : null),
    });
  /** «apágalo» tras «encendido… Si quieres que lo apague» apaga esa parte del ojo. */
  const askOjoOff = (inbound: Inbound, what: 'descargas' | 'pantalla'): void =>
    preguntas.ask(chatKey(inbound), 'ojo', {
      answer: (t) => (ojoOffAnswer(t) ? `${what} off` : null),
    });
  /** Descargas encendido sin carpeta: «D:\\Descargas» (o «apágalo») tras la pregunta. */
  const askDownloadsDir = (inbound: Inbound): void =>
    preguntas.ask(chatKey(inbound), 'ojo', {
      answer: (t) => (ojoOffAnswer(t) ? 'descargas off' : downloadsDirAnswer(t)),
    });
  /** Guarda la carpeta de Descargas que dice el dueño (solo si existe) y vuelve a vigilar. */
  const setDownloadsDirByWords = async (inbound: Inbound, raw: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const dir = resolveDownloadsDir({ override: raw });
    if (!dir) {
      askDownloadsDir(inbound);
      await say(inbound, downloadsDirMissingText(raw), { quote: true });
      return;
    }
    await vaultSet('ojo:downloadsDir', dir);
    const st = getDownloadsEnabled(memoryDb) ? await downloadsCtl.apply() : null;
    await say(inbound, downloadsDirSavedText(dir, st), { quote: true });
  };
  /**
   * `/link <código>`: prueba firmada de que este chat privado es el del dueño para las
   * alertas salientes de GerarAI. El mensaje con el código se borra tras usarlo.
   */
  const cmdLink = async (inbound: Inbound, args: string): Promise<void> => {
    const res = await handleLinkCommand({
      args,
      chatId: inbound.chatId,
      userId: inbound.userId,
      isGroup: inbound.isGroup,
      isOwnerDm: isOwnerDm(inbound, vigilanteOwnerId),
      secret: await vaultGet('gerarai:link-secret'),
      baseUrl: await vaultGet('gerarai:url'),
      fetch: (url, init) => fetch(url, init),
    });
    await say(inbound, res.reply, { quote: false });
    if (res.deleteOriginal) {
      await telegram.deleteMessage(inbound.chatId, inbound.messageId).catch(() => {});
    }
  };
  const cmdOjo = async (inbound: Inbound, args: string): Promise<void> => {
    const arg = args.trim().toLowerCase();
    const dirM = /^descargas\s+carpeta\s+(.+)$/i.exec(args.trim());
    if (dirM?.[1]) {
      await setDownloadsDirByWords(inbound, dirM[1]);
      return;
    }
    const dm = /^descargas(?:\s+(on|off|estado))?$/.exec(arg);
    if (dm) {
      if (!isOwnerDm(inbound, vigilanteOwnerId)) {
        await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
          quote: true,
        });
        return;
      }
      const want = dm[1];
      if (want === 'on' || want === 'off') setDownloadsEnabled(memoryDb, want === 'on');
      const st = await downloadsCtl.apply();
      const on = getDownloadsEnabled(memoryDb);
      if (!on) askOjoOn(inbound, 'descargas');
      if (on) askOjoOff(inbound, 'descargas');
      await say(
        inbound,
        on
          ? st.running
            ? `Descargas: encendido. Te aviso de los archivos nuevos que lleguen a tu carpeta de Descargas (solo el nombre y el tipo, no los abro) en el siguiente barrido; en horas de silencio esperan. ${OJO_OFF_HINT}`
            : `Descargas: encendido, pero ${st.reason ?? 'no he podido empezar a vigilar'}. ${DOWNLOADS_DIR_ASK}`
          : DOWNLOADS_OFF_TEXT,
        { quote: true },
      );
      if (on && !st.running) askDownloadsDir(inbound);
      return;
    }
    const pm = /^pantalla(?:\s+(on|off|estado))?$/.exec(arg);
    if (pm) {
      if (!isOwnerDm(inbound, vigilanteOwnerId)) {
        await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
          quote: true,
        });
        return;
      }
      const want = pm[1];
      if (want === 'on' || want === 'off') setScreenEnabled(memoryDb, want === 'on');
      if (!getScreenEnabled(memoryDb)) askOjoOn(inbound, 'pantalla');
      if (getScreenEnabled(memoryDb)) askOjoOff(inbound, 'pantalla');
      await say(
        inbound,
        getScreenEnabled(memoryDb)
          ? `Pantalla: encendido. En cada barrido (cada 30 min, fuera de las horas de silencio) miro la pantalla un instante con el OCR de Windows y te aviso de plazos, pagos o importes que vea. No guardo la captura ni el texto bruto (solo aviso con lo que vi, ocultando IBAN, emails, números largos y claves; nombres propios no los reconoce, pueden salir); no miro si hay abierto un banco, un gestor de contraseñas, una ventana privada o algo de salud. Es una lectura que puede fallar. ${screenStatusText(lastScreenScan)} ${OJO_OFF_HINT}`
          : SCREEN_OFF_TEXT,
        { quote: true },
      );
      return;
    }
    if (arg === 'on' || arg === 'off') {
      setOjoEnabled(memoryDb, arg === 'on');
    } else if (arg && arg !== 'estado') {
      await say(inbound, 'No te he pillado. ¿Lo enciendo, lo apago o te digo cómo está?', {
        quote: true,
      });
      return;
    }
    const quiet = ownerQuiet();
    const ownerView = isOwnerDm(inbound, vigilanteOwnerId);
    const dst = ownerView && getDownloadsEnabled(memoryDb) ? await downloadsCtl.apply() : null;
    const screenLine = !ownerView
      ? null
      : getScreenEnabled(memoryDb)
        ? `Pantalla: encendido. ${screenStatusText(lastScreenScan)}`
        : 'Pantalla: apagado (es lo normal).';
    const downloadsLine = !ownerView
      ? null
      : !dst
        ? 'Descargas: apagado (es lo normal).'
        : dst.running
          ? 'Descargas: encendido y vigilando tu carpeta de Descargas.'
          : `Descargas: encendido pero SIN vigilar (${dst.reason ?? 'error'}).`;
    await say(
      inbound,
      [
        `Ojo de águila: ${getOjoEnabled(memoryDb) ? 'encendido' : 'apagado'}.`,
        downloadsLine,
        screenLine,
        'Cada 30 min miro calendario, correo y pendientes y te aviso de plazos, pagos, viajes y citas nuevos. Plazos, pagos y citas con hora llevan además un recordatorio a 24 h y otro a 2 h; los que no tienen hora, uno solo el día antes a las 9:00; los viajes, solo el aviso inicial. Lo que caduca o se renueva avisa a 30, 7 y 1 día (a las 9:00). También te aviso de citas con hora que se pisan y de cargos raros en el correo (más de 1,5 veces lo habitual o un remitente nuevo; es una lectura del correo, puede fallar). Las descargas nuevas y la lectura de pantalla solo si lo pides: /ojo descargas on, /ojo pantalla on.',
        `Cada aviso lleva su número entre corchetes: si alguno no te interesa, dime «descarta el» y su número (por ejemplo «descarta el 3») y no te lo vuelvo a recordar; tras dos parecidos te propongo dejar de avisarte de esa clase. Silencio de ${quiet.startHour}:00 a ${quiet.endHour}:00; solo rompo el silencio por un pago o plazo con hora a menos de 2 h (las citas, viajes y conflictos esperan a que acabe).`,
      ]
        .filter((l): l is string => l !== null)
        .join('\n'),
      { quote: true },
    );
  };

  /** `/ignora <n>`: descarta el aviso [#n]; a los 2 descartes parecidos propone una regla. */
  const cmdIgnora = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const m = /^#?(\d{1,9})$/.exec(args.trim());
    if (!m) {
      await say(inbound, '¿Qué aviso descarto? Dime el número que sale entre corchetes.', {
        quote: true,
      });
      return;
    }
    const res = dismissNotice(memoryDb, Number(m[1]), Date.now());
    if (!res.ok) {
      await say(inbound, res.error, { quote: true });
      return;
    }
    if (res.already) {
      await say(inbound, `El aviso #${m[1]} ya estaba descartado.`, { quote: true });
      return;
    }
    const lines = [
      `Descartado «${sliceSafe(res.title, 80)}»: no te lo vuelvo a recordar. Excepción: un pago o plazo con hora a menos de 2 h te lo aviso una vez más.`,
    ];
    if (res.noClass) {
      lines.push('Su título no da un patrón fiable, así que no cuenta para proponer reglas.');
    }
    if (res.proposal) {
      const r = res.proposal;
      lines.push(
        '',
        `Has descartado ya 2 avisos parecidos (${r.kind} · ${r.src} · «${r.pattern}»). ¿Dejo de avisarte de esa clase? Dime «sí».`,
      );
      preguntas.ask(chatKey(inbound), 'ignorados', {
        answer: (t) => (SI_RESPUESTA.test(t) ? `activar ${r.id}` : null),
      });
    }
    const stepped = recordDismissal(memoryDb, Date.now());
    if (stepped) {
      lines.push(
        '',
        `Has descartado 3 avisos en dos días, así que bajo el ritmo a «${stepped}». ${paceText(stepped)}`,
      );
      if (!res.proposal) preguntas.ask(chatKey(inbound), 'avisos', { answer: paceAnswer });
    }
    await say(inbound, lines.join('\n'), { quote: true });
  };

  /** `/avisos [menos|minimo|normal]`: ritmo de avisos; solo puede ser más estricto que el límite base. */
  const cmdAvisos = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const want = parsePace(args);
    // La respuesta en palabras («menos avisos», «normal») cambia el ritmo como /avisos.
    preguntas.ask(chatKey(inbound), 'avisos', { answer: paceAnswer });
    if (want === null) {
      await say(
        inbound,
        'No te he pillado. ¿Quieres menos avisos, solo los importantes o volver a lo normal?',
        {
          quote: true,
        },
      );
      return;
    }
    if (want !== 'estado') setPace(memoryDb, want);
    await say(inbound, paceText(getPace(memoryDb)), { quote: true });
  };

  /** `/ignorados [activar|borrar <id>]`: ver y gestionar las reglas de ignorar. */
  const cmdIgnorados = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const m = /^(activar|borrar)\s+R?(\d{1,9})$/i.exec(args.trim());
    if (args.trim() && !m) {
      await say(
        inbound,
        'No te he pillado. ¿Quieres ver las reglas, borrar una o volver a activarla? Dime cuál por su número.',
        {
          quote: true,
        },
      );
      return;
    }
    if (m) {
      const id = Number(m[2]);
      const out =
        (m[1] ?? '').toLowerCase() === 'activar'
          ? activateRule(memoryDb, id)
          : deleteRule(memoryDb, id);
      if (!out.ok) {
        await say(inbound, out.error ?? 'No se ha podido.', { quote: true });
        return;
      }
    }
    const rules = listRules(memoryDb);
    if (rules.length) preguntas.ask(chatKey(inbound), 'ignorados', { answer: rulesAnswer });
    await say(inbound, formatRules(rules), { quote: true });
  };

  /** «descarta el 3» en el chat privado del dueño: lo mismo que /ignora 3. */
  const ignoraByWords = async (inbound: Inbound): Promise<boolean> => {
    const n = isOwnerDm(inbound, vigilanteOwnerId) ? ignoraAnswer(inbound.text) : null;
    if (n === null) return false;
    await cmdIgnora(inbound, String(n));
    return true;
  };

  // ---- commands -----------------------------------------------------------

  /**
   * Take a picture of the desktop and put it in the chat.
   *
   * Separate from `cmdScreen` because the command answers and this one only sends: it
   * runs before the turn, on its own, and its failure must never take the turn down with
   * it. That is why every step is caught and the caller only ever sees a promise that
   * resolves regardless.
   */
  const sendScreenShot = async (
    inbound: Inbound,
    caption: string,
    threadKey?: string,
  ): Promise<boolean> => {
    const service = threadKey ? browsers.get(threadKey) : undefined;
    // Con escritorio también: si la tarea tiene una página abierta (el navegador va sin
    // ventana), «pásame una captura» es esa página, no el escritorio (captura-tarea.ts).
    const pagina =
      service !== undefined &&
      threadKey !== undefined &&
      capturaDeLaPagina(inbound.text, service.isOpen(threadKey));
    if (!desktop || pagina) {
      // Headless: no desktop to photograph, but the page the task is working on counts.
      if (!service || !threadKey) return false;
      try {
        const png = await capturePageIfOpen(service, threadKey);
        if (!png) return false;
        await telegram.action(inbound.chatId, 'upload_photo');
        const sent = await telegram.sendPhotoBytes(Number(inbound.chatId), png, inbound.threadId);
        if (!sent) return false;
        await say(inbound, 'Así está la página del navegador ahora mismo.', { quote: true });
        return true;
      } catch (err) {
        log.warn('browser page capture failed', { err });
        return false;
      }
    }
    try {
      await telegram.action(inbound.chatId, 'upload_photo');
      const shot = await screen.screenshot();
      const sent = await telegram.sendPhotoBytes(
        Number(inbound.chatId),
        shot.image,
        inbound.threadId,
        { width: shot.width, height: shot.height },
      );
      if (!sent) return false;
      await say(inbound, caption, { quote: true });
      log.info('screenshot sent on request', {
        chatId: inbound.chatId,
        width: shot.width,
        height: shot.height,
      });
      return true;
    } catch (err) {
      log.warn('screen capture failed', { err });
      await say(inbound, 'No he podido hacer la captura ahora mismo.', { quote: true }).catch(
        () => {},
      );
      return false;
    }
  };

  /**
   * /screen tv: captura de la TELE por SSAP. Antes mandaba la pantalla del PC
   * (bug: el arg se ignoraba). Un frame en negro (streaming con DRM bloquea la
   * captura en las LG de 2020+) NO se envia: se explica claro y se da la
   * alternativa util (que hay delante y volumen, leido en vivo).
   */
  const cmdScreenTv = async (inbound: Inbound): Promise<void> => {
    const deps = tvToolDeps(store, { keepAlive: true });
    try {
      const res = await screenTvCapture(deps);
      if (res.kind === 'text') {
        await say(inbound, res.text, { quote: true });
        return;
      }
      await telegram.action(inbound.chatId, 'upload_photo');
      const sent = await telegram
        .sendPhotoBytes(Number(inbound.chatId), res.image, inbound.threadId)
        .then(() => true)
        .catch((err: unknown) => {
          log.warn('tv screen send failed', { err });
          return false;
        });
      await say(
        inbound,
        sent ? 'Captura de la tele de ahora mismo.' : 'No he podido enviar la captura de la tele.',
        { quote: true },
      );
    } catch (err) {
      const explained = explainTvError(err);
      await say(inbound, explained instanceof Error ? explained.message : String(explained), {
        quote: true,
      }).catch(() => {});
    }
  };

  const cmdScreen = async (inbound: Inbound, args = ''): Promise<void> => {
    if (!desktop) {
      await say(inbound, DESKTOP_OFF_MESSAGE, { quote: true });
      return;
    }
    const sub = args.trim().split(/\s+/)[0] ?? '';
    if (sub === 'live' || sub === 'on') {
      const interval = Math.max(2, Math.min(30, Number(args.trim().split(/\s+/)[1]) || 5));
      await startLiveView(inbound, 'screen', interval * 1000, 15 * 60 * 1000);
      return;
    }
    if (sub === 'off' || sub === 'stop') {
      stopLiveView(inbound.chatId);
      await say(inbound, 'Vista en directo detenida.', { quote: true });
      return;
    }
    if (sub === 'tv' || sub === 'tele') {
      await cmdScreenTv(inbound);
      return;
    }
    await telegram.action(inbound.chatId, 'upload_photo');
    const shot = await screen.screenshot();
    const ok = await telegram
      .sendPhotoBytes(Number(inbound.chatId), shot.image, inbound.threadId, {
        width: shot.width,
        height: shot.height,
      })
      .then(() => true)
      .catch((err: unknown) => {
        log.warn('screen send failed', { err });
        return false;
      });
    await say(
      inbound,
      ok
        ? `Captura de ahora mismo (${shot.width}x${shot.height}).`
        : 'No he podido enviar la captura.',
      { quote: true },
    );
  };

  /**
   * Record and send a clip.
   *
   * A clip rather than a frame stream: Telegram allows about one message per second
   * in a chat and re-encodes photos, so frames would arrive at 1fps with compression
   * artefacts and stay in the chat forever. One video is one message with a player.
   */
  const cmdWatch = async (inbound: Inbound, args: string): Promise<void> => {
    const running = watching.get(inbound.chatId);
    if (running && !args) {
      watching.delete(inbound.chatId);
      await say(inbound, 'Grabación detenida.', { quote: true });
      return;
    }
    const parts = args.split(/\s+/).filter(Boolean);
    const seconds = Math.max(1, Math.min(60, Number(parts[0]) || 20));
    const fps = Math.max(1, Math.min(15, Number(parts[1]) || 8));

    if (running) {
      await say(inbound, 'Ya había una grabación en marcha; espera a que termine.', {
        quote: true,
      });
      return;
    }

    const job = (async () => {
      await say(inbound, `Grabando ${seconds}s⬦`, { quote: true });
      try {
        const recording = await recordScreen({
          seconds,
          fps,
          maxEdge: config.screenshotMaxEdge,
        });
        const bytes = readFileSync(recording.file);
        rmSync(recording.file, { force: true });
        await telegram.sendVideo(
          Number(inbound.chatId),
          bytes,
          seconds,
          'Pantalla',
          inbound.threadId,
        );
        log.info('watch clip sent', { chatId: inbound.chatId, bytes: bytes.length });
      } catch (err) {
        await say(inbound, ownerFailNote('clip', err), {
          quote: true,
        });
      } finally {
        watching.delete(inbound.chatId);
      }
    })();
    watching.set(inbound.chatId, job);
    await job;
  };

  const cmdTopic = async (inbound: Inbound, args: string): Promise<void> => {
    const chatKey_ = chatKey(inbound);
    const name = args.trim().split(/\s+/)[0] ?? '';
    if (!name) {
      const open = [...threads.values()].filter((t) => t.chatKey === chatKey_);
      const current = activeTopic.get(chatKey_) ?? 'main';
      await say(
        inbound,
        [
          `Conversaciones abiertas: ${open.length}`,
          ...open.map((t) => `- ${t.name}${t.name === current ? ' (activa)' : ''}: ${t.label}`),
          '',
          '¿Quieres abrir otra? Dime cómo la llamo.',
        ].join('\n'),
        { quote: true },
      );
      return;
    }
    activeTopic.set(chatKey_, name);
    const thread = await getOrCreateThread(chatKey_, name, name);
    messageThread.set(`${chatKey_}:${inbound.messageId}`, thread.key);
    await say(inbound, topicReadyText(name), { quote: true });
  };

  /** «vuelve a la principal» con otra conversación activa: lo mismo que /topic main. */
  const backToMainByWords = async (inbound: Inbound): Promise<boolean> => {
    const current = activeTopic.get(chatKey(inbound));
    if (!current || current === 'main' || !backToMainAnswer(inbound.text)) return false;
    await cmdTopic(inbound, 'main');
    return true;
  };

  /** «olvida la regla 2»: lo mismo que /olvida 2 (sigue siendo escrito, nunca un botón). */
  const forgetRuleByWords = async (inbound: Inbound): Promise<boolean> => {
    const n = forgetRuleWords(inbound.text);
    if (!n) return false;
    const thread = await resolveThread(inbound);
    await say(inbound, forgetLearnedRule(memory, memoryScopesFor(thread.key).read, n), {
      quote: true,
    });
    return true;
  };

  const cmdTopics = async (inbound: Inbound): Promise<void> => {
    const chatKey_ = chatKey(inbound);
    const open = [...threads.values()].filter((t) => t.chatKey === chatKey_);
    const current = activeTopic.get(chatKey_);
    await say(
      inbound,
      [
        `Conversaciones en este chat: ${open.length}`,
        ...open.map(
          (t) =>
            `- ${t.name}${t.name === current ? ' (activa)' : ''}${t.active ? ' · trabajando' : ''}: ${t.label}`,
        ),
        '',
        'Responde a cualquiera de mis mensajes para seguir esa conversación.',
      ].join('\n'),
      { quote: true },
    );
  };

  /**
   * Learn a routine.
   *
   * `/learn <name>` starts recording; the user then does the thing once with the agent
   * watching; `/learn end` makes the agent write down the steps. Learning from a
   * demonstration is the only version of "it learns" that is reliable: asking a model
   * to invent steps it never performed produces plausible fiction.
   */
  /** La respuesta normal («pedir cita») pone nombre a la rutina y empieza a grabar (Nico, 1 nov). */
  const askLearnName = (inbound: Inbound): void =>
    preguntas.ask(chatKey(inbound), 'learn', { answer: learnNameAnswer });
  /** Grabación en una web: «sí» la reintenta y el enlace como respuesta empieza otra. */
  const askWebDemo = (inbound: Inbound, msg: string, url: string): void => {
    const next = webDemoFollowUp(msg);
    const link = (t: string) => /https?:\/\/\S+/i.exec(t)?.[0];
    if (next === 'retry') {
      preguntas.ask(chatKey(inbound), 'learn', {
        answer: (t) => (SI_RESPUESTA.test(t) ? `web ${url}` : null),
      });
    } else if (next === 'link') {
      preguntas.ask(chatKey(inbound), 'learn', { needsUrl: true, answer: (t) => `web ${link(t)}` });
    }
  };
  const cmdLearn = async (thread: Thread, inbound: Inbound, args: string): Promise<void> => {
    const name = args.trim();
    if (name.toLowerCase() === 'end') {
      const web = await webDemo.finish(thread.key, {
        browser: browserFor(thread.key),
        store: playbooks,
        vaultValues: vaultSnapshotValues,
      });
      if (web !== null) {
        askWebDemo(inbound, web, '');
        await say(inbound, web, { quote: true });
        return;
      }
      const ended = learning.end(inbound.chatId, thread.key, thread.agent);
      if (!ended.ok) {
        if (ended.reason !== 'other-thread') askLearnName(inbound);
        const text =
          ended.reason === 'none'
            ? 'No estaba grabando ninguna rutina. Si quieres enseñarme una, dime cómo la llamo.'
            : ended.reason === 'other-thread'
              ? `Estoy grabando "${ended.name}" en otra conversación. Termínala allí, o empieza una nueva aquí diciéndome cómo la llamo.`
              : 'No puedo aislar con certeza lo que demostraste (la conversación se resumió o se reinició desde que empecé a grabar). Empecemos de nuevo: dime cómo la llamo.';
        await say(inbound, text, { quote: true });
        return;
      }
      const recorded = ended.name;
      await say(inbound, 'Resumiendo los pasos que acabas de hacer⬦', { quote: true });
      const transcript = summarizeTranscript(ended.segment);
      const result = await enqueue(thread, () =>
        thread.agent.run(
          [
            'Acabas de ayudar al usuario a hacer esta tarea paso a paso:',
            transcript,
            '',
            'Escribe en español los pasos reutilizables, en tercera persona e imperativo breve,',
            'uno por línea, sin numeración ni explicaciones. Empieza por el más general.',
            'Si un dato cambia de una ejecución a otra (destinatario, fichero, dominio, texto),',
            'escribe un parámetro {nombre} en vez del valor concreto: nombre con letras, números, _ o -;',
            '{fichero}, {correo} y {dominio} (o {url}) llevan validación de tipo, cualquier otro nombre es texto.',
            'No uses llaves para nada más. Tras cada paso que se pueda comprobar, añade " verifica: <qué comprobar>".',
            'Si algún paso requiere una contraseña o un pago, escribe [PIDE CONFIRMACIÓN].',
            'Si no se puede reutilizar, escribe una sola línea: NO REUTILIZABLE.',
            'No escribas nada más: ni título, ni comentarios, ni código fences.',
          ].join('\n'),
        ),
      );
      const steps = result.text.trim();
      if (!steps) {
        await say(inbound, 'No he podido resumir los pasos.', { quote: true });
        return;
      }
      // Steps with {placeholders} make it a macro: it is saved under the
      // macro/ namespace with its typed parameter contract, and the contract is
      // shown in the confirmation. Detection is only as good as what the
      // summariser emitted, so the user is told to re-record if it is wrong.
      const params = detectMacroParams(steps);
      const macro = params.length > 0;
      if (!macro && isMacroName(recorded)) {
        await say(
          inbound,
          'El prefijo macro/ es solo para macros con {parámetros}; esta grabación no tiene ninguno. Grábala con otro nombre.',
          { quote: true },
        );
        return;
      }
      const routine = store.saveRoutine({
        scope: thread.key,
        name: macro ? canonicalMacroName(recorded) : recorded,
        kind: 'procedure',
        params: macro ? params : null,
        steps,
      });
      preguntas.ask(chatKey(inbound), 'routine', {
        answer: (t) => (SI_RESPUESTA.test(t) ? routine.name : null),
      });
      await say(
        inbound,
        [
          macro
            ? `Macro "${routine.name}" guardada. ¿La pruebo ahora? Dime «sí» y te pido los datos.`
            : `Rutina "${routine.name}" guardada. ¿La repito ahora? Dime «sí».`,
          ...(macro
            ? [
                '',
                'Parámetros detectados (si falta alguno o sobra, vuelve a grabarla):',
                ...params.map((p) => `- ${p.name} (${p.type})`),
              ]
            : []),
          '',
          steps,
        ].join('\n'),
        { quote: true },
      );
      return;
    }
    const webArg = /^web(?:\s+(.*))?$/i.exec(name);
    if (webArg) {
      const msg = await webDemo.start(thread.key, webArg[1] ?? '', {
        browser: browserFor(thread.key),
      });
      if (msg !== null) {
        askWebDemo(inbound, msg, webArg[1] ?? '');
        await say(inbound, msg, { quote: true });
        return;
      }
    }
    if (!name) {
      askLearnName(inbound);
      await say(inbound, '¿Cómo llamo a la rutina? Dímelo y empiezo a grabar.', {
        quote: true,
      });
      return;
    }
    learning.start(inbound.chatId, name, thread.key, thread.agent);
    await say(
      inbound,
      `Grabando "${name}". Haz la tarea como la harías tú; cuando termines, dime «ya está».`,
      { quote: true },
    );
  };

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
    await enqueue(thread, () => runTurn(thread, inbound, prompt, {}));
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
      './previsto.js'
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
      const { digestHora, digestItems } = await import('./bandeja/resumen.js');
      const [h, m] = digestHora(bandejaStore).split(':');
      const hoy = localDay();
      extras.push(
        ...extrasBandeja(`${Number(m)} ${Number(h)} * * *`, new Date(), {
          pendientes: digestItems(bandejaStore, inbound.chatId, hoy).length,
          yaSalioHoy: bandejaStore.getMeta('last_digest_day') === hoy,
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
        weather: briefingWeather ? () => briefingWeatherLine(briefingWeather) : undefined,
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

  const cmdMemory = async (inbound: Inbound): Promise<void> => {
    // Resolución de inspección: NUNCA crea hilo y, a falta de intención
    // explícita (/topic, respuesta a un mensaje nuestro, hilo de Telegram),
    // lee main aunque esté ocupado. resolveThread aplicaría la heurística de
    // peticiones nuevas: con main ocupado crearía #m<messageId> y /memory
    // volvería a decir "No recuerdo nada" con la memoria llena (auditor #152).
    const chatKey_ = chatKey(inbound);
    const key = inspectionThreadKey({
      chatKey: chatKey_,
      activeTopic: activeTopic.get(chatKey_),
      replyThreadKey: inbound.replyToMessageId
        ? messageThread.durable(`${chatKey_}:${inbound.replyToMessageId}`)?.threadKey
        : undefined,
      // Fallback durable, como resolveThread: tras un reinicio messageThread
      // está vacío y la notificación persistida de un objetivo sigue encontrando
      // su hilo. scopeBySentId ya filtra por chatKey; inspectionThreadKey lo
      // vuelve a validar.
      replyGoalScope: inbound.replyToMessageId
        ? (goalNotifier.scopeBySentId(chatKey_, inbound.replyToMessageId) ?? undefined)
        : undefined,
      threadId: inbound.threadId,
    });
    await say(inbound, runMemoryCommand(memory, key), { quote: true });
  };

  /**
   * Texto de una página pública, por el mismo camino (y el mismo control SSRF) que la tool
   * fetch. La tool devuelve el texto dentro de una valla `<fetched_content>`; aquí se quita.
   */
  const fetchPageText = async (url: string): Promise<string> => {
    const tool = createFetchTool(50_000);
    const res = await tool.execute('pagewatch', { url, format: 'text' });
    const raw = res.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');
    const m = /<fetched_content[^>]*>\n?([\s\S]*?)\n?<\/fetched_content>/.exec(raw);
    return m?.[1] ?? raw;
  };

  /**
   * HTML crudo de una ficha, por el MISMO camino con control SSRF (fetchPage). Lo usan
   * las lecturas estructuradas de tiendas (páginas vigiladas y /compara); el extractor
   * con consenso necesita el marcado (JSON-LD/meta), no el texto plano.
   */
  const fetchPageHtml = async (url: string): Promise<string> =>
    (await fetchPage(url, { format: 'html', maxChars: 600_000 })).text;

  /**
   * /vigila <url> [objetivo=500€] [baja=15%] [palabra=agotado] [nombre]: avisa cuando
   * cambie el precio de una página, cuando baje de un objetivo o un %, o cuando una
   * palabra aparezca/desaparezca.
   */
  // «👀 Vigilar» de /compara: id corto → enlace (una vez, 24 h, mismo chat).
  const compareWatchLinks = new CompareWatchLinks(
    Date.now,
    200,
    join(paths.state, 'botones', 'compara.json'),
  );
  const cmdVigila = async (inbound: Inbound, rawArgs: string): Promise<void> => {
    let args = rawArgs;
    const fromButton = /^enlace ([0-9a-f]{8})$/.exec(rawArgs.trim());
    if (fromButton?.[1]) {
      const hit = compareWatchLinks.takeEntry(fromButton[1], inbound.chatId);
      if (!hit) return void (await say(inbound, COMPARE_WATCH_STALE, { quote: true }));
      args = vigilaArgsFromCompare(hit);
    }
    const silence = vigilaSilenceArgs(rawArgs);
    if (silence) {
      const w =
        silence.action === 'silenciar'
          ? pageWatches.mute(inbound.chatId, silence.id, PAGE_MUTE_MS)
          : pageWatches.unmute(inbound.chatId, silence.id);
      const reply = vigilaSilenceReply(silence.action, w);
      return void (await say(inbound, reply.text, {
        quote: true,
        ...(reply.buttons.length ? { buttons: reply.buttons } : {}),
      }));
    }
    let parsed: ReturnType<typeof parseVigilaArgs>;
    try {
      parsed = parseVigilaArgs(args);
    } catch (err) {
      return void (await say(inbound, friendlyError(err), { quote: true }));
    }
    const rawUrl = parsed?.url;
    if (!parsed || !rawUrl) {
      preguntas.ask(chatKey(inbound), 'vigila', { needsUrl: true });
      return void (await say(
        inbound,
        '¿Qué página quieres que vigile? Pásame el enlace y te aviso si cambia el precio.',
        { quote: true },
      ));
    }
    if (!(await isFetchableResolved(rawUrl))) {
      return void (await say(inbound, 'Solo puedo vigilar enlaces públicos http(s).', {
        quote: true,
      }));
    }
    try {
      const w = pageWatches.add(inbound.chatId, rawUrl, parsed.label, parsed.keyword, {
        targetCents: parsed.targetCents ?? undefined,
        dropPct: parsed.dropPct ?? undefined,
        notifySoldOut: parsed.notifySoldOut ?? undefined,
      });
      const extra = [
        w.keyword ? `buscando "${w.keyword}"` : '',
        w.targetCents !== null ? `objetivo ${eur(w.targetCents)}` : '',
        w.dropPct !== null ? `aviso si baja un ${w.dropPct} %` : '',
        w.notifySoldOut ? 'aviso si se agota' : '',
      ]
        .filter(Boolean)
        .join(', ');
      await say(
        inbound,
        `Vale, vigilo ${w.label || w.url} (id ${w.id})${extra ? ` (${extra})` : ''}. Miro cada 2 horas y te aviso si cambia.`,
        {
          quote: true,
        },
      );
      void checkPageWatch(w.id);
    } catch (err) {
      await say(inbound, friendlyError(err), { quote: true });
    }
  };

  const cmdVigilando = async (inbound: Inbound): Promise<void> => {
    const list = pageWatches.list(inbound.chatId);
    const text = formatWatchList(list);
    await say(inbound, marksWithTitles(text, isWatchListTitle), {
      quote: true,
      format: 'marks',
      buttons: watchListButtons(list),
    });
  };

  /** /vigilancias: todo lo que vigilo en este chat (páginas, precios, rutinas, ojo); solo lectura. */
  const cmdVigilancias = async (inbound: Inbound): Promise<void> => {
    const { collectWatches, defaultSources } = await import('./watch/overview-cli.js');
    const { entries, errors } = collectWatches(defaultSources());
    const r = vigilanciasReply(entries, inbound.chatId);
    const note = vigilanciasErrorNote(errors);
    await say(inbound, r.text + note, { quote: true, format: 'marks', buttons: r.buttons });
  };

  /** Silenciada: «avísame otra vez» quita el silencio sin escribir el comando. */
  const askAvisarOtraVez = (inbound: Inbound, id: string): void =>
    preguntas.ask(chatKey(inbound), 'vigila', {
      answer: (t) => (AVISAR_OTRA_VEZ.test(t.trim()) ? `avisar ${id}` : null),
    });
  /** Fallo del modelo en el chat: «sí» resume la conversación o repite el mensaje. */
  const modelErrorAsk = (
    inbound: Inbound,
    r: { text: string; error: string | null },
    ask: boolean,
  ): string => {
    const cmd = !ask || r.text.trim() || !r.error ? null : modelErrorFollowUp(r.error);
    if (!cmd) return '';
    preguntas.ask(chatKey(inbound), cmd, { answer: (t) => (SI_RESPUESTA.test(t) ? '' : null) });
    return ` ${MODEL_ERROR_QUESTION[cmd]}`;
  };
  /** /precio <id>: histórico de la vigilancia (mín/mediana/máx, evolución y avisos). */
  const cmdPrecio = async (inbound: Inbound, args: string): Promise<void> => {
    if (precioMuteArgs(args)) {
      return void (await say(inbound, PRICE_SWEEP_REMOVED_TEXT, { quote: true }));
    }
    const id = args.trim();
    const w = id ? watchNamed(pageWatches.list(inbound.chatId), id) : null;
    if (!w) {
      return void (await say(inbound, watchNotFound(pageWatches.list(inbound.chatId)), {
        quote: true,
      }));
    }
    if (w.mutedUntil > Date.now()) askAvisarOtraVez(inbound, w.id);
    await say(inbound, marksCardTitle(describeWatch(w, pageWatches.summary(w.id))), {
      quote: true,
      format: 'marks',
    });
  };

  /**
   * /compara <enlace>: el producto de esa ficha en las 7 tiendas, con precio de ficha
   * verificado (consenso) y emparejamiento declarado (EAN/modelo/título probable).
   */
  const cmdCompara = async (inbound: Inbound, args: string): Promise<void> => {
    const url = args.trim().split(/\s+/)[0] ?? '';
    if (!url) {
      preguntas.ask(chatKey(inbound), 'compara', { needsUrl: true });
      return void (await say(
        inbound,
        '¿Qué producto comparo? Pásame el enlace y lo busco en las tiendas grandes.',
        { quote: true },
      ));
    }
    if (!(await isFetchableResolved(url))) {
      return void (await say(inbound, 'Solo puedo comparar enlaces públicos http(s).', {
        quote: true,
      }));
    }
    await say(inbound, 'Voy a compararlo en las 7 tiendas; tardo unos segundos por tienda.', {
      quote: true,
    });
    try {
      const report = await compareProduct(url, {
        fetchHtml: fetchPageHtml,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      });
      await say(inbound, marksCardTitle(describeCompare(report)), {
        quote: true,
        format: 'marks',
        buttons: compareWatchButtons(
          compareWatchLinks.remember(inbound.chatId, url),
          ...compareTargetButton(report, (t) => compareWatchLinks.remember(inbound.chatId, url, t)),
        ),
      });
    } catch (err) {
      await say(inbound, friendlyError(err), { quote: true });
    }
  };

  /**
   * /investiga <pregunta>: modo deep research con citas. Plan de sub-preguntas
   * (modelo, con plan deterministico de reserva), busqueda y lectura
   * multi-fuente via el enrutador web propio (tope 0 EUR, fail-closed) y
   * sintesis en espanol con citas [n] a fuentes con cita verbatim. Lo no
   * verificado queda marcado. Sin modelo disponible: informe de citas
   * textuales, nunca una sintesis inventada.
   */
  const researchLlm = async (): Promise<
    ((systemPrompt: string, userPrompt: string, maxTokens: number) => Promise<string>) | undefined
  > => {
    try {
      const handle = await createProviderHandle(config);
      return async (systemPrompt, userPrompt, maxTokens) => {
        const reply = await handle.models.completeSimple(
          handle.modelFor('pa-research'),
          {
            systemPrompt,
            messages: [
              {
                role: 'user',
                content: [{ type: 'text', text: userPrompt }],
                timestamp: Date.now(),
              },
            ],
          },
          { maxTokens, sessionId: 'pa-research', signal: AbortSignal.timeout(60_000) },
        );
        return reply.content
          .map((b) => (b.type === 'text' ? b.text : ''))
          .join('')
          .trim();
      };
    } catch (err) {
      log.warn('research: sin modelo, modo solo citas', { err });
      return undefined;
    }
  };

  const cmdInvestiga = async (inbound: Inbound, args: string): Promise<void> => {
    const question = args.trim();
    if (!question) {
      preguntas.ask(chatKey(inbound), 'investiga');
      return void (await say(inbound, '¿Qué quieres que investigue?', { quote: true }));
    }
    const wide = /^amplio\b/i.test(question);
    if (wide) {
      // F8: «/investiga amplio <pregunta> | a, b, c» → una fila por elemento.
      if (!wideResearchEnabled()) {
        return void (await say(
          inbound,
          'La investigación amplia está desactivada (hace una consulta al modelo por elemento). Actívala con PA_INVESTIGA_AMPLIO=1 y reinicia Asistenta.',
          { quote: true },
        ));
      }
      const parsed = parseWideArgs(question.replace(/^amplio\b/i, ''));
      if (!parsed) {
        askWideArgs(inbound);
        return void (await say(
          inbound,
          `Dime qué quieres saber y de qué cosas (hasta ${WIDE_MAX_ITEMS}), separando con una barra. Por ejemplo: ${WIDE_EXAMPLE}.`,
          { quote: true },
        ));
      }
      await say(
        inbound,
        `Me pongo con ${parsed.items.length} elementos, 3 a la vez, cada uno con su fuente. Tardo 1-3 minutos.`,
        { quote: true },
      );
      try {
        const router = new WebRouter({
          backends: await buildWebBackends(),
          maxCostEur: config.webMaxCostEur,
          metricsPath: paths.webMetrics,
        });
        const report = await wideResearch(parsed.question, parsed.items, {
          search: async (q, max) => (await router.routeSearch(q, { maxResults: max })).result.items,
          fetch: async (url, maxChars) => (await router.routeFetch(url, { maxChars })).result.text,
          llm: await researchLlm(),
        });
        await say(inbound, renderWideReport(report), { quote: true });
        // La misma tabla como CSV adjunto, para abrirla en una hoja (solo Telegram).
        const csv = inbound.channel === 'telegram' ? wideCsvAttachment(report) : null;
        if (csv) {
          await telegram
            .sendDocumentBytes(
              Number(inbound.chatId),
              csv.bytes,
              csv.filename,
              csv.caption,
              inbound.threadId,
            )
            .catch((err) => log.warn('investiga amplio: csv no enviado', { err: String(err) }));
        }
      } catch (err) {
        await say(inbound, friendlyError(err), { quote: true });
      }
      return;
    }
    await say(
      inbound,
      'Me pongo: plan de preguntas, busqueda multi-fuente y sintesis con citas. Tardo 1-2 minutos.',
      { quote: true },
    );
    try {
      const router = new WebRouter({
        backends: await buildWebBackends(),
        maxCostEur: config.webMaxCostEur,
        metricsPath: paths.webMetrics,
      });
      const report = await deepResearch(question, {
        search: async (q, max) => (await router.routeSearch(q, { maxResults: max })).result.items,
        fetch: async (url, maxChars) => (await router.routeFetch(url, { maxChars })).result.text,
        llm: await researchLlm(),
      });
      await say(inbound, renderReport(report), { quote: true });
    } catch (err) {
      await say(inbound, friendlyError(err), { quote: true });
    }
  };

  /** «deja de vigilar» (pregunta cuál) o «deja de vigilar la tele» (si una encaja). */
  const stopWatchingByWords = async (inbound: Inbound): Promise<boolean> => {
    const rest = stopWatchingWords(inbound.text);
    if (rest === null) return false;
    const list = pageWatches.list(inbound.chatId);
    if (list.length === 0) return false;
    if (!rest) {
      await cmdDejarDeVigilar(inbound, '');
      return true;
    }
    const w = watchFromAnswer(list, rest);
    if (!w) return false;
    await cmdDejarDeVigilar(inbound, w.id);
    return true;
  };

  const cmdDejarDeVigilar = async (inbound: Inbound, args: string): Promise<void> => {
    const id = args.trim();
    const list = pageWatches.list(inbound.chatId);
    if (!id && list.length > 0) {
      // «la de la tele» o el código: la respuesta suelta dice cuál.
      preguntas.ask(chatKey(inbound), 'dejar_de_vigilar', {
        answer: (t) => watchFromAnswer(list, t)?.id ?? null,
      });
      await say(
        inbound,
        `¿Cuál dejo de vigilar? Tienes: ${list
          .slice(0, 8)
          .map((w) => w.label || w.url)
          .join(', ')}.`,
        { quote: true },
      );
      return;
    }
    const target = id ? watchNamed(list, id) : null;
    const ok = target ? pageWatches.remove(inbound.chatId, target.id) : false;
    await say(inbound, ok ? 'Hecho, ya no la vigilo.' : watchNotFound(list), {
      quote: true,
    });
  };

  const checkPageWatch = async (id: string): Promise<void> => {
    const w = pageWatches.get(id);
    if (!w?.active) return;
    const outcome = await pageWatches.check(w, fetchPageText, fetchPageHtml);
    const notice = pageNotice(w, outcome, Date.now());
    if (outcome.kind === 'changed' && panelScopeVisible(w.scope, vigilanteOwnerId ?? undefined)) {
      actions.record({
        actor: 'asistenta',
        action: 'vigila_cambio',
        target: w.label || w.url,
        result: 'ok',
      });
    }
    // Árbitro global: el cambio ya se detectó y no hay cola de pendientes, así
    // que no se bloquea; cuenta para el presupuesto y el dedup evita repetir
    // el mismo aviso si el chequeo se re-dispara.
    if (
      notice &&
      arbitroAvisos.registrar({
        carril: 'watch',
        prioridad: 'normal',
        clave: `watch:${w.id}:${notice.text}`,
      })
    ) {
      await telegram
        .send({
          channel: 'telegram',
          account: telegram.account,
          chatId: w.scope,
          text: notice.text,
          ...(notice.buttons.length ? { buttons: notice.buttons } : {}),
        })
        .catch((err: unknown) => log.warn('page watch notice failed', { err }));
    }
  };

  const weeklyText = async (chatId: string): Promise<string> => {
    // El bloque de gimnasio solo aparece si openGym está emparejado; si falla, lo dice.
    const configured = await makeOpenGymClient().catch(() => null);
    const extra = configured ? await gymAnswer(gymDeps, 'semana') : '';
    return buildWeeklySummary({
      extra,
      entries: actions.recent(5000),
      now: Date.now(),
      // Solo los pendientes de ESTE chat: con varios usuarios permitidos, cada uno
      // recibía en su privado los de todos.
      pending: followups.safe(
        () =>
          followups.summarize(Date.now(), {
            chatKey: chatKey({ channel: 'telegram', account: telegram.account, chatId }),
          }),
        '',
      ),
      playbooks: gestorStore.playbookOutcomes(),
      barge: bargeStats.totals(Date.now() - 7 * 24 * 3_600_000),
      watching: pageWatches.list(chatId).length,
    });
  };

  /** Domingo por la tarde, una vez por semana y chat. Solo datos propios de Asistenta. */
  const sendWeeklyIfDue = async (chatId: string): Promise<void> => {
    if (!isWeeklyDue(new Date(), weeklyState.lastSent(chatId))) return;
    weeklyState.markSent(chatId, Date.now());
    await telegram
      .send({
        channel: 'telegram',
        account: telegram.account,
        chatId,
        text: await weeklyText(chatId),
      })
      .catch((err: unknown) => log.warn('weekly summary failed', { err }));
  };

  /**
   * Resumen de la mañana (opt-in PA_BRIEFING=1): agenda de hoy, correo sin leer que
   * importa, tiempo (si hay PA_BRIEFING_LAT/LON), rutinas, recordatorios y
   * seguimientos. Solo al DM del dueño verificado; ritmo en src/briefing-daily.ts.
   */
  const ownerChatKey = (chatId: string): string | undefined =>
    ownerDmKeyFor(
      [...threads.values()].map((t) => t.chatKey),
      chatId,
    );
  const briefingOwner = (): string | null =>
    resolveOwnerDmChatId(
      [...threads.values()].map((t) => t.chatKey),
      vigilanteOwnerId,
    );
  const briefingWeather = weatherConfigFromEnv();
  const briefingDeps: DailyBriefingDeps = {
    enabled: () => envOn(process.env.PA_BRIEFING),
    now: () => new Date(),
    // Si el dueño dijo «no me escribas antes de las 10», el de las 8 sale a las 10.
    get hour() {
      return briefingHourFor(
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
      try {
        await telegram.send({
          channel: 'telegram',
          account: telegram.account,
          chatId,
          text,
          ...(buttons?.length ? { buttons } : {}),
        });
        decision.reserva.confirmar();
        return true;
      } catch (err) {
        decision.reserva.liberar();
        throw err;
      }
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
    // Titulares de la noche sobre sus temas: se marcan vistos para no repetirlos mañana.
    temas: async () => {
      if (!briefingOwner()) return [];
      const cards = await noticiasDeTemas();
      temasStore.markSeen(cards.map((t) => t.url));
      // Con PA_UTILITY_MODEL, una línea por tema hecha por el modelo barato (nunca el principal).
      return resumirTemas(cards, await temasResumidor());
    },
    dates: () => {
      const owner = briefingOwner();
      const key = owner ? ownerChatKey(owner) : undefined;
      const remembered = key
        ? memory
            .allIn(memoryScopesFor(key).read)
            .filter((e) => !e.supersededBy)
            .map((e) => e.text)
        : [];
      return upcomingDates([...snapshot.load().split(ENTRY_SEPARATOR), ...remembered], new Date());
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
      });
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
      await answerBriefingOnDemand(briefingDeps, inbound.chatId, (text) =>
        say(inbound, text, { quote: true }),
      );
      return;
    }
    await say(inbound, await weeklyText(inbound.chatId), { quote: true });
  };

  const PAGE_WATCH_EVERY_MS = 2 * 60 * 60 * 1000;
  const pageWatchTimer = setInterval(
    () => {
      for (const w of pageWatches.due(PAGE_WATCH_EVERY_MS)) void checkPageWatch(w.id);
      for (const userId of allowed) void sendWeeklyIfDue(String(userId));
      const first = [...allowed][0];
      if (first !== undefined) void evolveIfDue(String(first));
      if (first !== undefined) void backupIfDue(String(first));
      if (envSwitchOn('PA_MEMORY_CONSOLIDATE')) void consolidateIfDue();
      retentionTick();
      recallWeeklyIfDue();
    },
    10 * 60 * 1000,
  );
  pageWatchTimer.unref();
  // El resumen diario se comprueba cada minuto (antes, cada 2 h con las vigilancias).
  startDailyBriefingTimer(briefingDeps);
  // 📥 La bandeja (src/bandeja): lo que Nico guarda a secas durante el día se procesa en
  // segundo plano (transcripción real, veredicto 🔴🟡⚪ con nota, Goodreads en libros) y
  // a las 21:30 (PA_BANDEJA_HORA o /bandeja hora) le llega un resumen con botones.
  const bandejaStore = new BandejaStore(join(paths.state, 'bandeja.db'));
  const bandejaComplete = async (): Promise<BandejaComplete | undefined> => {
    const handle = await createProviderHandle(config);
    const model = handle.modelFor('pa-bandeja');
    return async (systemPrompt, user, opts) => {
      const reply = await handle.models.completeSimple(
        model,
        {
          systemPrompt,
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: user }, ...(opts.images ?? [])],
              timestamp: Date.now(),
            },
          ],
        },
        { maxTokens: opts.maxTokens, sessionId: 'pa-bandeja', signal: opts.signal },
      );
      return reply.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('')
        .trim();
    };
  };
  const bandejaFetchRaw = async (
    url: string,
    opts: { userAgent?: string } = {},
  ): Promise<string> => {
    // Otro User-Agent (la ficha de Spotify solo trae título y duración a los lectores de
    // enlaces): mismas comprobaciones que fetchPage y sin seguir redirecciones.
    if (opts.userAgent) {
      if (!(await isFetchableResolved(url)))
        throw new Error(`refusing to fetch ${url}: not a public http(s) URL`);
      if (
        !isHostAllowed(new URL(url).hostname, parseAllowedHosts(process.env.PA_FETCH_ALLOWED_HOSTS))
      )
        throw new Error(`${url}: host fuera de PA_FETCH_ALLOWED_HOSTS`);
      const res = await fetch(url, {
        redirect: 'manual',
        headers: { 'User-Agent': opts.userAgent, 'Accept-Language': 'es-ES,es;q=0.9' },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`${res.status} for ${url}`);
      return (await res.text()).slice(0, 3_000_000);
    }
    return (await fetchPage(url, { format: 'html', maxChars: 3_000_000, timeoutMs: 30_000 })).text;
  };
  const bandejaProcDeps: ProcesarDeps = {
    complete: () => bandejaComplete().catch(() => undefined),
    fetchRaw: bandejaFetchRaw,
    videoText: async (url, opts) => {
      const { getVideoText } = await import('./media/resumen-video.js');
      // La bandeja transcribe en segundo plano y entero (un podcast de 4 h): su propio tope.
      return getVideoText(url, {
        cookiesFromBrowser: config.downloadCookiesBrowser,
        env: { ...process.env, PA_RESUMEN_MAX_MIN: String(bandejaMaxMinutes()) },
        ...(opts?.directAudio ? { directAudio: true } : {}),
        // El tope de la bandeja corta el whisper (antes seguía en segundo plano).
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
    },
    download: (fileId) => telegram.downloadFile(fileId, 20_000_000),
    pdfText: (bytes) => extractDocText(bytes, 'application/pdf'),
    temas: () => temasDeNico(),
    addChild: (parent, child) => bandejaStore.add(parent.chatId, child, new Date(), parent.day),
    // «/bandeja kindle auto on»: lo 🔴 para leer entero se manda solo al Kindle. Y una
    // invitación .ics pregunta «📅 ¿Lo apunto?» al momento.
    onDone: async (item) => {
      await bandejaIcsAviso(item);
      await bandejaAutoKindle(item);
      await bandejaIntenciones(item).catch((err: unknown) =>
        log.warn('bandeja: recordatorio por tema no enviado', { err: String(err) }),
      );
    },
  };
  const bandejaQueue = new BandejaQueue(bandejaStore, bandejaProcDeps, (msg, data) =>
    log.warn(msg, data),
  );
  /** Un PDF por enlace, comprobado (público, ≤ 20 MB, empieza por %PDF-), o null. */
  const bandejaPdfBytes = async (url: string): Promise<Buffer | null> => {
    if (!(await isFetchableResolved(url))) return null;
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    const len = Number(res.headers.get('content-length') ?? '0');
    if (!res.ok || len > 20_000_000) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > 20_000_000 || bytes.subarray(0, 5).toString() !== '%PDF-') return null;
    return bytes;
  };
  /** «📖 Al Kindle» en el chat del dueño (src/bandeja/kindle.ts). */
  const bandejaKindle =
    (chatId: string) =>
    (target: KindleTarget): Promise<string> =>
      deliverToKindle(target, {
        store: bandejaStore,
        chatId,
        fetchRaw: bandejaFetchRaw,
        download: (fileId) => telegram.downloadFile(fileId, 20_000_000),
        fetchPdf: bandejaPdfBytes,
        // Comparte el turno del whisper con la cola (antes iban dos transcripciones a la vez).
        readable: (item) => bandejaQueue.readable(item),
        transcribeBusy: () => bandejaQueue.transcribeBusy(),
        notify: (text) => sendToChat(chatId, text),
        sendFile: (bytes, name, caption) =>
          telegram.sendDocumentBytes(Number(chatId), bytes, name, caption),
        mail: { account: () => loadMailAccount(), send: (account, req) => sendMail(account, req) },
      });
  /**
   * «cuando hable de Indra, recuérdame…»: guardar en la bandeja un artículo o un vídeo de
   * Indra también es hablar de Indra. Al acabar de leerlo (título, por qué importa, temas), el
   * aviso sale con su «🔕», como al escribirlo. Solo en el privado del dueño; los mismos topes.
   */
  const bandejaIntenciones = async (item: BandejaItem): Promise<void> => {
    if (item.status !== 'listo' || item.chatId !== briefingOwner()) return;
    const it = await import('./intenciones.js');
    const texto = it.textoDeGuardado(item);
    if (!texto) return;
    const store = new it.IntencionesStore(join(paths.state, 'intenciones.json'));
    const chat = chatKey({ channel: 'telegram', account: telegram.account, chatId: item.chatId });
    for (const i of store.disparar(chat, texto, Date.now())) {
      const b =
        i.veces < it.INTENCION_MAX_VECES
          ? commandButton(it.OLVIDAR_LABEL, 'intenciones', String(i.id), 'olvidar')
          : undefined;
      await telegram.send({
        channel: 'telegram',
        account: telegram.account,
        chatId: item.chatId,
        text: it.textoAviso(i, { guardado: item.title ?? item.url ?? `#${item.id}` }),
        ...(b ? { buttons: [b] } : {}),
      });
    }
  };
  const bandejaIcsAviso = async (item: BandejaItem): Promise<void> => {
    const reply = await icsAviso(item, {
      store: bandejaStore,
      queue: bandejaQueue,
      chatId: item.chatId,
      now: () => new Date(),
      timeZone: () => localTimeZone(),
    });
    if (!reply) return;
    await telegram.send({
      channel: 'telegram',
      account: telegram.account,
      chatId: item.chatId,
      text: reply.text,
      ...(reply.buttons?.length ? { buttons: reply.buttons } : {}),
    });
  };
  const bandejaAutoKindle = async (item: BandejaItem): Promise<void> => {
    if (!kindleSettings(bandejaStore).auto || !autoKindle(item)) return;
    const mark = `kindle_auto_sent_${item.id}`;
    if (bandejaStore.getMeta(mark)) return;
    bandejaStore.setMeta(mark, new Date().toISOString());
    const text = await bandejaKindle(item.chatId)({ item });
    await telegram.send({
      channel: 'telegram',
      account: telegram.account,
      chatId: item.chatId,
      text: `🔴 #${item.id} es para leerlo entero, así que va directo al Kindle.\n${text}`,
    });
  };
  const bandejaDeps: DigestDeps = {
    store: bandejaStore,
    now: () => new Date(),
    owner: briefingOwner,
    send: (chatId, text, buttons) =>
      telegram
        .send({
          channel: 'telegram',
          account: telegram.account,
          chatId,
          text,
          ...(buttons.length ? { buttons, buttonsPerRow: 3 } : {}),
        })
        .then(() => true),
    // PDF original que ofrece el autor (citation_pdf_url, arXiv, enlace .pdf): se adjunta tal cual.
    sendPdf: async (chatId, url, name) => {
      const bytes = await bandejaPdfBytes(url);
      if (bytes) await telegram.sendDocumentBytes(Number(chatId), bytes, name, `📄 ${name}`);
    },
    speak:
      envOn(process.env.PA_BANDEJA_VOZ) && desktop
        ? briefingSpeaker({
            synth: (text) =>
              speakWithin(tts, trimForSpeech(text), REPLY_TTS_BUDGET_MS, (reason) =>
                log.warn('bandeja: sin voz', { reason }),
              ),
            send: (chatId, spoken) =>
              telegram.send({
                channel: 'telegram',
                account: telegram.account,
                chatId,
                text: '🔊 Tu bandeja de hoy',
                audio: {
                  mimeType: spoken.mimeType,
                  data: spoken.data.toString('base64'),
                  durationSeconds: spoken.durationSeconds,
                },
              }),
          })
        : undefined,
    warn: (msg, data) => log.warn(msg, data),
    // Freno de presupuesto (F2): el resumen de la noche se aplaza (los items
    // siguen en la bandeja) y se cuenta una vez por día para el resumen de mañana.
    paused: budgetBrakeActive,
    onDeferred: (kind) => brakeStore.noteDeferred(localDay(), kind, 1, { oncePerDay: true }),
  };
  startDigestTimer(bandejaDeps);
  {
    const resumed = bandejaQueue.resume();
    if (resumed > 0) log.info('bandeja: retomo lo que quedó sin procesar', { n: resumed });
  }
  const cmdBandeja = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'La bandeja es solo para el dueño, en su chat privado.', { quote: true });
      return;
    }
    // «⚡ Míralo ya» y «📖 Al Kindle» pueden tardar minutos (transcribir, Calibre): aparte,
    // para que Telegram siga atendiendo lo demás (las actualizaciones van de una en una).
    if (bandejaSlowSub(args)) {
      void runBandejaCmd(inbound, args).catch(async (err: unknown) => {
        log.warn('bandeja: orden lenta falló', { err: String(err) });
        const why = err instanceof Error ? err.message : String(err);
        await say(inbound, `⚠️ No pude terminarlo: ${sliceSafe(why, 160)}.`, {
          quote: true,
        }).catch(() => undefined);
      });
      return;
    }
    await runBandejaCmd(inbound, args);
  };
  const runBandejaCmd = async (inbound: Inbound, args: string): Promise<void> => {
    // «/bandeja» como pie de una foto o un PDF: guarda ese archivo.
    const attached = detectCapture({ ...inbound, text: '' }, { auto: true })?.[0] ?? null;
    const reply = await bandejaCommand(args, {
      store: bandejaStore,
      queue: bandejaQueue,
      chatId: inbound.chatId,
      now: () => new Date(),
      attached: inbound.photoFileId || inbound.documentFileId ? attached : null,
      progress: (text) => say(inbound, text, { quote: true }),
      kindle: bandejaKindle(inbound.chatId),
      // «🛒 A la compra» de una receta: como «/compra receta <enlace>», en la lista de este chat.
      compra: (item) =>
        recetaACompra(
          new CompraStore(join(paths.state, 'lista-compra.json'), chatKey(inbound)),
          item.url ?? '',
          (url) =>
            fetchPage(url, { format: 'html', maxChars: 3_000_000, timeoutMs: 30_000 }).then(
              (p) => p.text,
            ),
        ),
      // «📅 Al calendario» de un evento: tras su «✅ Sí, apúntalo», en su Google Calendar.
      calendario: (args) =>
        crearEvento(
          { vault: { get: vaultGet, set: vaultSet, delete: vaultDelete }, timeZone: localTimeZone },
          args,
        ),
      // «🗑️ Sí, quítalo» de una cancelación .ics: lo que se apuntó con «✅ Sí» (bugs-37).
      quitarCalendario: (id) =>
        borrarEvento(
          { vault: { get: vaultGet, set: vaultSet, delete: vaultDelete }, timeZone: localTimeZone },
          { id },
        ),
      // «✅ Sí, cámbialo» de una invitación .ics actualizada: mueve el que se apuntó (bugs-37).
      moverCalendario: (id, a) =>
        moverEvento(
          { vault: { get: vaultGet, set: vaultSet, delete: vaultDelete }, timeZone: localTimeZone },
          { ...a, id },
        ),
      timeZone: () => localTimeZone(),
      // «🔄 Releer la página» (lo guardado antes de 🛒/📅): la misma descarga de la bandeja.
      fetchPagina: (url) => bandejaFetchRaw(url),
    });
    const itemId = reply.itemId;
    await say(inbound, reply.text, {
      quote: true,
      ...(reply.buttons?.length ? { buttons: reply.buttons } : {}),
      ...(reply.perRow ? { buttonsPerRow: reply.perRow } : {}),
      // Contestar «kindle» a esta ficha la manda al Kindle.
      ...(itemId ? { onSent: (mid: string) => bandejaLink(inbound.chatId, mid, itemId) } : {}),
    });
    if (reply.pdf)
      await bandejaDeps
        .sendPdf?.(inbound.chatId, reply.pdf.url, reply.pdf.name)
        .catch((err: unknown) => log.warn('bandeja: PDF no adjuntado', { err: String(err) }));
    // «📲 .ics»: el fichero del evento, detrás.
    if (reply.file)
      await telegram
        .sendDocumentBytes(
          Number(inbound.chatId),
          reply.file.bytes,
          reply.file.name,
          reply.file.caption,
          inbound.threadId,
        )
        .catch((err: unknown) => log.warn('bandeja: .ics no enviado', { err: String(err) }));
  };
  /** Lo que llega a secas (enlace, PDF, captura, «libro: …»): a la bandeja, sin modelo. */
  /** La última respuesta del asistente en este chat (si la conversación acabó en ella). */
  const lastAssistantSaid = (key: string): { text: string; at: number } | null => {
    let best: { text: string; at: number } | null = null;
    for (const t of threads.values()) {
      // Un hilo trabajando no espera a Nico; uno que acabó en error o a medias, tampoco.
      if (t.chatKey !== key || t.active) continue;
      const last = ultimaRespuesta(t.agent.messages);
      if (last && (!best || last.at > best.at)) best = last;
    }
    return best;
  };
  const bandejaByCapture = async (inbound: Inbound): Promise<boolean> => {
    if (inbound.channel !== 'telegram' || !isOwnerDm(inbound, vigilanteOwnerId)) return false;
    // «Mándame una captura del error»: lo que llega es la respuesta, no algo para la bandeja.
    if (pidioAdjunto(lastAssistantSaid(chatKey(inbound)), Date.now())) return false;
    const cands = detectCapture(inbound, { auto: captureOn(bandejaStore) });
    if (!cands?.length) return false;
    const reply = captureAndAck(
      { store: bandejaStore, queue: bandejaQueue, chatId: inbound.chatId, now: () => new Date() },
      cands,
    );
    const itemId = reply.itemId;
    // Contestar «kindle» a tu enlace o al «📥 guardado» manda esa cosa al Kindle.
    if (itemId && inbound.messageId) bandejaLink(inbound.chatId, inbound.messageId, itemId);
    await say(inbound, reply.text, {
      quote: true,
      ...(reply.buttons?.length ? { buttons: reply.buttons } : {}),
      ...(itemId ? { onSent: (mid: string) => bandejaLink(inbound.chatId, mid, itemId) } : {}),
    });
    return true;
  };
  function bandejaLink(chatId: string, messageId: string, itemId: number): void {
    try {
      bandejaStore.linkMessage(chatId, messageId, itemId);
    } catch (err) {
      log.warn('bandeja: no apunté el mensaje', { err: String(err) });
    }
  }
  /** «kindle» (o «📖», «al kindle», «kindle pdf») contestando a una cosa de la bandeja. */
  const bandejaKindleReply = async (inbound: Inbound): Promise<boolean> => {
    if (inbound.channel !== 'telegram' || !inbound.replyToMessageId) return false;
    if (!isOwnerDm(inbound, vigilanteOwnerId)) return false;
    const m = kindleReplyWord(inbound.text ?? '');
    if (!m) return false;
    const item = bandejaStore.itemForMessage(inbound.chatId, inbound.replyToMessageId);
    if (!item) {
      await say(
        inbound,
        'No sé de qué cosa de la bandeja es ese mensaje. Dime «/kindle N» (el número de /bandeja) o «/kindle <enlace>».',
        { quote: true },
      );
      return true;
    }
    await cmdBandeja(inbound, `kindle ${item.id}${m.pdf ? ' pdf' : ''}`);
    return true;
  };
  // Cerrar el círculo: algo con fecha que contaste ya pasó → una pregunta, una vez.
  const closeLoop = new CloseLoop({
    followups: () => ownerDmFollowups(followups, ownerDmFollowupKey()),
    markAsked: (id, at) => followups.safe(() => followups.markPushed(id, at), undefined),
    resolve: (id) => followups.safe(() => followups.resolve(id), undefined),
    send: async (text) => {
      const owner = briefingOwner();
      if (!owner) return false;
      await telegram.send({ channel: 'telegram', account: telegram.account, chatId: owner, text });
      return true;
    },
    now: Date.now,
    quiet: (now) => inQuietHours(now, ownerQuiet(), localTimeZone()),
    enabled: () => briefingOwner() !== null,
  });
  setInterval(() => void closeLoop.tick().catch(() => null), 10 * 60 * 1000).unref();
  // Paquete «en reparto» sin «entregado» por la noche: «¿Te llegó el paquete de…?», una vez.
  const parcelCheckIn = new ParcelCheckIn({
    db: memoryDb,
    send: async (text) => {
      const owner = briefingOwner();
      if (!owner) return false;
      await telegram.send({ channel: 'telegram', account: telegram.account, chatId: owner, text });
      return true;
    },
    now: Date.now,
    quiet: (now) => inQuietHours(now, ownerQuiet(), localTimeZone()),
    enabled: () => briefingOwner() !== null,
    timeZone: localTimeZone,
  });
  setInterval(() => void parcelCheckIn.tick().catch(() => null), 10 * 60 * 1000).unref();
  // Ahorro: lee el correo (solo lectura) y apunta suscripciones y cargos en la base local. Apagado
  // salvo PA_AHORRO_ESCANEO=1; no avisa ni manda nada (src/ahorro/escaneo.ts).
  const ahorroEscaneo = new AhorroEscaneo({
    db: memoryDb,
    source: ahorroFuenteCorreo,
    enabled: () => envSwitchOn('PA_AHORRO_ESCANEO'),
    log: (msg, data) => log.info(msg, data),
  });
  setInterval(() => void ahorroEscaneo.tick().catch(() => null), 6 * 60 * 60 * 1000).unref();
  // Pedido semanal de Mercadona (src/mercadona/pedido.ts): la pestaña de tienda.mercadona.es del
  // Chrome del dueño (perfil compartido «dueno»), su sesión y su tarjeta guardada en la web.
  const mercadonaDeps = (chatKey: string): MercadonaDeps => {
    const owner = chatKey.split(':')[1] ?? '';
    const scope = `telegram:dm:${owner}#mercadona`;
    const browser = browserFor(scope);
    return {
      archivo: join(paths.state, 'mercadona.json'),
      chatKey,
      lista: new CompraStore(join(paths.state, 'lista-compra.json'), chatKey),
      transporte: () => browserTransport(browser, scope),
      buscar: (q, wh) => buscarProductos(q, wh),
      pagar: pagoEnWeb(browser, scope),
    };
  };
  // El día del pedido (viernes salvo que diga otro): «Tienes esto en la lista: … ¿Hago el pedido?».
  setInterval(
    () =>
      void (async () => {
        const owner = briefingOwner();
        if (!owner || inQuietHours(Date.now(), ownerQuiet(), localTimeZone())) return;
        const view = avisoSemanal(mercadonaDeps(`telegram:${owner}`), Date.now(), localTimeZone());
        if (!view) return;
        await telegram.send({
          channel: 'telegram',
          account: telegram.account,
          chatId: owner,
          text: view.text,
          buttons: view.buttons,
        });
      })().catch(() => null),
    10 * 60 * 1000,
  ).unref();
  // Avisos de GitHub (CI en rojo en main, PR/issue/comentario nuevos): apagado salvo
  // PA_GITHUB_AVISOS=dueño/repo o «avísame de dueño/repo» en el chat (herramienta github_avisos).
  // Sin modelo; sondeo con ETag y espera larga (github-avisos.ts). Sin repos no arranca.
  const githubKv = {
    get: (k: string) => store.kvGet(k),
    set: (k: string, v: string) => store.kvSet(k, v),
  };
  const githubAvisos = new GithubAvisos({
    config: githubAvisosConf ?? { repos: [], everyMs: githubAvisosEveryMs() },
    fetch,
    kv: githubKv,
    send: async (text) => {
      const owner = briefingOwner();
      if (!owner) return false;
      await telegram.send({
        channel: 'telegram',
        account: telegram.account,
        chatId: owner,
        text,
      });
      return true;
    },
    now: Date.now,
    quiet: (now) => inQuietHours(now, ownerQuiet(), localTimeZone()),
    token: githubTokenSource(),
    // «/disparador github rojo | revisa-ci»: el aviso también dispara rutinas.
    emit: (notice) => {
      fireScripts('github', notice);
      void triggerEngine
        .emit({ type: 'github', scope: '', text: notice, note: githubTriggerNote(notice) })
        .catch((err) => log.warn('trigger github falló', { err: String(err) }));
    },
    extraRepos: () => chatRepos(githubKv),
  });
  let githubLoop: { stop(): void } | null = null;
  ensureGithubAvisos = () => {
    if (!githubLoop && githubAvisos.repos().length > 0)
      githubLoop = startGithubAvisos(githubAvisos);
  };
  ensureGithubAvisos();

  // Vigilante semántico de turnos (idea «Watchdog» del diseño super-agente), apagado
  // por defecto (PA_WATCHDOG=1). Dos fases: sospecha determinista (sin paso nuevo en
  // 5 min en un turno de 2+ min, nunca mientras espera una aprobación) y SOLO entonces
  // UN juicio del modelo por turno. COSTE: una llamada real por juicio; con un modelo
  // o plan de pago consume cuota. El aviso nunca para nada: el dueño decide (/stop).
  const judgeTurnVerdict = async (prompt: string): Promise<boolean | null> => {
    const kind = endpointKind(config.baseUrl);
    // Mismo orden que el chat (en Go, la env primero): ver providerKeyFor.
    const key = await providerKeyFor(kind, (k) => vaultGet(k).catch(() => undefined), process.env);
    if (!key) return null;
    try {
      const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
          ...(isOpenCodeEndpoint(config.baseUrl) ? goHeaders('daemon') : {}),
        },
        body: JSON.stringify({
          model: config.model,
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 300,
          temperature: 0,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
      const content = data.choices?.[0]?.message?.content;
      return typeof content === 'string' ? parseVerdict(content) : null;
    } catch {
      return null;
    }
  };
  if (envSwitchOn('PA_WATCHDOG')) {
    setInterval(() => {
      void turnWatchdogScan(
        turnWatchdog,
        [...threads.values()]
          .filter((t) => t.active && !t.agent.awaitingApproval)
          .map((t) => t.key),
        {
          judge: judgeTurnVerdict,
          tell: async (key, text) => {
            const target = threadInbound.get(key);
            if (target) await say(target, text, { quote: true });
          },
        },
      )
        .then((judged) => {
          if (judged > 0) log.info('turn watchdog judged', { judged });
        })
        .catch((err) => log.warn('turn watchdog failed', { error: String(err) }));
    }, 60_000).unref();
  }

  // Lo que el dueño cuenta de sí mismo: se apunta al momento en su perfil, «¿qué sabes
  // de mí?» lo enseña y «olvida eso» / «olvida lo de …» lo borra. Solo su chat privado.
  const recentFacts = new RecentFacts();
  // Lo que ChatGPT o Grok saben de Nico (memory/importar.ts): pegado aquí, primero se enseña
  // la lista y solo con su «sí» (o «sí menos 3») se apunta en el perfil.
  const importsPendientes = new ImportsPendientes();
  const showImport = async (inbound: Inbound, text: string): Promise<void> => {
    const profile = snapshot.load();
    const plan = planImport(
      text,
      profile.split(ENTRY_SEPARATOR),
      Math.max(0, snapshot.maxChars - profile.length),
    );
    importsPendientes.set(chatKey(inbound), plan.nuevos);
    await say(inbound, importPreview(plan), { quote: true });
  };
  /**
   * Un .txt/.md/.json adjunto con la memoria de otro asistente. `quiet`: sin «/memoria
   * importar» delante, solo si el archivo empieza por la cabecera (si no, sigue su camino).
   */
  const importFromDocument = async (inbound: Inbound, quiet: boolean): Promise<boolean> => {
    const fileId = inbound.documentFileId;
    if (!fileId || !isImportFile(inbound.documentName, inbound.documentMimeType)) return false;
    const fail = async (why: string): Promise<boolean> => {
      if (quiet) return false;
      await say(inbound, why, { quote: true });
      return true;
    };
    if ((inbound.documentSizeBytes ?? 0) > IMPORT_FILE_MAX_BYTES)
      return fail('Ese archivo es demasiado grande para ser una memoria (más de 1 MB).');
    const bytes = await telegram.downloadFile(fileId, IMPORT_FILE_MAX_BYTES).catch(() => null);
    if (!bytes) return fail('Telegram no me ha dado el archivo; prueba a mandarlo otra vez.');
    const got = importTextFromFile(inbound.documentName, inbound.documentMimeType, bytes);
    if (quiet && !('text' in got && isImportPaste(got.text))) return false;
    if ('error' in got) return fail(got.error);
    await showImport(inbound, got.text);
    return true;
  };
  const answerImport = async (inbound: Inbound): Promise<boolean> => {
    const text = inbound.text;
    if (isImportPaste(text)) {
      await showImport(inbound, text);
      return true;
    }
    // Un archivo sin texto con la memoria de ChatGPT/Grok («MEMORIA PARA ASISTENTA» arriba).
    if (!text.trim() && inbound.documentFileId && (await importFromDocument(inbound, true)))
      return true;
    const pending = importsPendientes.peek(chatKey(inbound));
    if (!pending) return false;
    const keep = importAnswer(text, pending.length);
    if (keep === null) return false;
    importsPendientes.clear(chatKey(inbound));
    let saved = 0;
    for (const i of keep) {
      const fact = pending[i];
      if (fact && snapshot.appendEntry(`${IMPORT_PREFIX} ${fact}`).ok) saved++;
    }
    await say(inbound, importDoneLine(saved), { quote: true });
    return true;
  };
  const cmdImportar = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    if (args.trim()) {
      await showImport(inbound, args);
      return;
    }
    // «/memoria importar» como pie de un .txt o .json (export de ChatGPT/Grok).
    if (inbound.documentFileId) {
      if (await importFromDocument(inbound, false)) return;
      await say(inbound, 'Ese archivo no lo sé leer como memoria: mándame un .txt o un .json.', {
        quote: true,
      });
      return;
    }
    await say(
      inbound,
      'Para traer lo que ChatGPT o Grok saben de ti: copia el mensaje de abajo, pégalo en ese asistente y reenvíame (o pégame) su respuesta tal cual, o mándamela en un .txt. Antes de apuntar nada te enseño la lista.',
      { quote: true },
    );
    await say(inbound, IMPORT_PROMPT);
  };

  const answerOwnerFacts = async (inbound: Inbound): Promise<boolean> => {
    const text = inbound.text;
    if (await answerImport(inbound)) return true;
    if (isAboutMeRequest(text)) {
      const entries = snapshot.load().split(ENTRY_SEPARATOR);
      await say(inbound, aboutMeText(entries.filter((e) => e.trim())), { quote: true });
      return true;
    }
    // «¿qué recuerdas del dentista?»: lo apuntado sobre eso, al momento; si en el perfil no
    // hay nada, lo que haya en el resto de la memoria. Si tampoco, lo lleva el modelo.
    const topic = aboutTopicRequest(text);
    if (topic) {
      const reply = aboutTopicAnywhere(
        snapshot.load().split(ENTRY_SEPARATOR),
        memory.allIn(memoryScopesFor(chatKey(inbound)).read).filter((e) => e.supersededBy === null),
        topic,
      );
      if (reply) {
        await say(inbound, reply, { quote: true });
        return true;
      }
    }
    // «¿quién es mi dentista?», «¿cómo se llama mi hermana?», «¿cuándo es el cumple de mi
    // madre?»: si está apuntado, al momento y sin que el modelo lo invente.
    const direct = answerOwnerQuestion(snapshot.load().split(ENTRY_SEPARATOR), text);
    if (direct) {
      await say(inbound, direct, { quote: true });
      return true;
    }
    // «pregúntame antes de usar el navegador» (Grok Bot, reglas «Ask first»): se apunta al
    // momento. Si no nombra nada que sepa vigilar, lo lleva el modelo como siempre.
    // Hablando siempre es AÑADIR («antes de borrar archivos» no es «/permisos … borrar»).
    const askFirstReply = askFirstFromText(askFirst, text, {
      chat: chatKey(inbound),
      group: false,
      nombreDe: nombreDeChat,
    });
    if (askFirstReply !== null) {
      await say(inbound, askFirstReply, { quote: true });
      return true;
    }
    // «deja de vigilar»: para lo que se vigila en este chat al momento (latido.ts). Si no hay
    // nada vigilándose o no casa con nada, sigue como siempre.
    if (isOwnerDm(inbound, vigilanteOwnerId)) {
      const proposed = latidos.answerProposal(chatKey(inbound), text);
      if (proposed !== null) {
        await say(inbound, proposed, { quote: true });
        return true;
      }
    }
    if (latidoListRequest(text)) {
      const mine = latidos.listInChat(chatKey(inbound));
      await say(
        inbound,
        mine.length === 0
          ? 'Ahora no estoy vigilando nada. Dime «vigila X cada 10 min» y lo hago.'
          : `Estoy vigilando:\n${mine.map((l) => `• ${latidoLine(l)}`).join('\n')}\n\nPara parar: «deja de vigilar».`,
        { quote: true },
      );
      return true;
    }
    const stopNeedle = latidoStopRequest(text);
    if (stopNeedle !== null) {
      const stopped = latidos.stopInChat(chatKey(inbound), stopNeedle);
      if (stopped.length > 0) {
        const lines = stopped.map((l) => `• ${latidoLine(l)}`).join('\n');
        await say(inbound, `Vale, dejo de vigilar:\n${lines}`, { quote: true });
        return true;
      }
    }
    const forget = forgetRequest(text);
    if (forget) {
      // «olvida eso» sin nada recién apuntado puede ser otra cosa: lo lleva el modelo.
      const target = forget.kind === 'last' ? recentFacts.take(chatKey(inbound)) : forget.query;
      if (!target) return false;
      const before = snapshot.load().split(ENTRY_SEPARATOR);
      const removed = snapshot.removeEntries(target);
      if (removed === 0 && forget.kind === 'match') return false;
      const left = new Set(snapshot.load().split(ENTRY_SEPARATOR));
      await say(inbound, forgotLine(removed > 0 ? before.filter((e) => !left.has(e)) : []), {
        quote: true,
      });
      return true;
    }
    const fact = statedFact(text);
    if (fact && !looksLikeCredential(fact)) {
      const entry = `${SAID_PREFIX} ${fact}`;
      const current = snapshot.load().split(ENTRY_SEPARATOR);
      // Dicho otra vez tal cual: no se apunta dos veces (antes el perfil se llenaba de copias).
      if (alreadySaid(current, fact)) {
        recentFacts.remember(chatKey(inbound), entry);
        return false;
      }
      // «Mi dentista es el Dr. López» con el Dr. García ya apuntado: se sustituye, no se suma
      // (antes quedaban los dos y el modelo no sabía cuál valía).
      const old = supersededBy(current, fact);
      for (const e of old) snapshot.removeEntries(e);
      if (snapshot.appendEntry(entry).ok) {
        recentFacts.remember(chatKey(inbound), entry, Date.now(), old);
      }
    }
    // El turno sigue: el modelo contesta con el dato ya en el perfil.
    return false;
  };

  // Carpeta automática de OCR (opt-in): PA_OCR_WATCH_DIR=<carpeta>, PA_OCR_WATCH_MODE=md|pdf|todo.
  // Ver docs/ocr-telegram.md.
  if (process.env.PA_OCR_WATCH_DIR?.trim()) {
    const ocrWatcher = new OcrFolderWatcher({
      dir: resolve(process.env.PA_OCR_WATCH_DIR.trim()),
      mode: watchModeFromEnv(process.env.PA_OCR_WATCH_MODE),
      makeDeps: windowsDeps,
      log: { info: (m, f) => log.info(m, f), warn: (m, f) => log.warn(m, f) },
      progressDir: join(paths.state, 'ocr-progreso'),
    });
    ocrWatcher.start();
  }

  const startedAt = Date.now();

  /** /recordatorios [borrar <n|palabra>]: ver y quitar recordatorios sin pasar por el modelo. */
  // /borrar_chat: borrado irreversible, solo el dueño en privado y con «BORRAR» después.
  const cmdBorrarChat = async (inbound: Inbound): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    eraseConfirm.request(chatKey(inbound));
    await say(inbound, ERASE_PROMPT, { quote: true });
  };
  const cmdBorrarChatConfirmado = async (inbound: Inbound): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) return;
    const ck = chatKey(inbound);
    const live = [...threads.values()].filter((t) => t.chatKey === ck);
    if (live.some((t) => t.active)) {
      eraseAfterStop.set(ck, Date.now());
      await say(inbound, ERASE_BUSY_ASK, { quote: true });
      return;
    }
    const result = eraseChat({
      stateDir: paths.state,
      chatKey: ck,
      liveScopes: live.map((t) => t.key),
      db: memoryDb,
      memory,
      projects: projectContexts,
      models: modelChoices,
      followups,
    });
    for (const t of live) threads.delete(t.key);
    await say(inbound, eraseSummary(result), { quote: true });
  };
  /** «sí» tras ERASE_BUSY_ASK: para la tarea, espera a que suelte el chat y borra. */
  const eraseAfterStop = new Map<string, number>();
  const stopAndEraseByWords = async (inbound: Inbound): Promise<boolean> => {
    const ck = chatKey(inbound);
    const at = eraseAfterStop.get(ck);
    if (at === undefined) return false;
    eraseAfterStop.delete(ck);
    if (Date.now() - at > 2 * 60_000 || !SI_RESPUESTA.test(inbound.text.trim())) return false;
    await cmdStop(inbound);
    const busy = () => [...threads.values()].some((t) => t.chatKey === ck && t.active);
    for (let i = 0; i < 40 && busy(); i++) await new Promise((r) => setTimeout(r, 250));
    await cmdBorrarChatConfirmado(inbound);
    return true;
  };
  // F13: liga una carpeta de proyecto (su ASISTENTA.md/AGENTS.md entra en el contexto).
  const cmdProyecto = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(
        inbound,
        'Solo el dueño, en su chat privado, puede ligar una carpeta de proyecto.',
        {
          quote: true,
        },
      );
      return;
    }
    const thread = await resolveThread(inbound);
    const arg = cleanProjectPath(args);
    const verb = arg.toLowerCase();
    if (verb === 'quitar' || verb === 'off' || verb === 'desligar') {
      const had = projectContexts.unlink(thread.key);
      await say(inbound, had ? 'Carpeta de proyecto desligada.' : 'No había carpeta ligada.', {
        quote: true,
      });
      return;
    }
    if (!arg || verb === 'estado') {
      const dir = projectContexts.get(thread.key);
      const ctx = projectContexts.load(thread.key);
      // «quítala» o una ruta, en texto normal, como /proyecto quitar o /proyecto <carpeta>.
      preguntas.ask(chatKey(inbound), 'proyecto', { answer: projectAnswer });
      await say(inbound, projectStateReply(dir, ctx), { quote: true });
      return;
    }
    const ctx = projectContexts.link(thread.key, arg);
    if (!ctx.ok) {
      await say(inbound, `No la ligo: ${ctx.reason}.`, { quote: true });
      return;
    }
    await say(inbound, projectLinkedReply(ctx), { quote: true });
  };

  // Reintento automático (auto-retry.ts): como /reintentar, pero sin decir «Repito»;
  // la respuesta llega citando el mensaje original cuando vuelve la conexión.
  const autoRetryTurn = (
    thread: Thread,
    inbound: Inbound,
    generation: number,
    attempt: number,
  ): Promise<void> =>
    queueThreadTurn(thread, async () => {
      // /nuevo o un reinicio de la conversación entre medias: ese mensaje ya no toca.
      if (thread.generation !== generation) return;
      const last = lastTurns.get(thread.key);
      if (!last) return;
      rewindLastTurn(last, {
        agent: thread.agent,
        messages: thread.agent.messages,
        compactions: thread.agent.compactions,
      });
      lastTurns.remember(thread.key, {
        ...last,
        agent: thread.agent,
        mark: thread.agent.messages.length,
        compactions: thread.agent.compactions,
      });
      await runTurn(thread, { ...inbound, text: last.text, images: last.images }, last.text, {
        images: last.images,
        autoRetry: attempt,
      });
    });

  /**
   * «🔄 Reintentar» para el último mensaje del dueño en este hilo, si se sabe cuál es. Con
   * tarjeta de error (Hermes), la UNA acción que lo arregla: «🗜️ Resumir y reintentar» si la
   * conversación se hizo demasiado larga (reintentar sin más volvería a fallar) y «🩺 Ver el
   * estado» si es la clave o el saldo.
   */
  const retryButtons = (thread: Thread): Outbound['buttons'] => {
    const id = lastTurns.get(thread.key)?.messageId;
    const action = id ? errorActions.get(id) : undefined;
    if (id) errorActions.delete(id);
    const fix =
      action === 'compactar' && id
        ? commandButton(MODEL_ERROR_ACTION_LABEL.compactar, 'compactar', id, 'reintentar')
        : action === 'estado'
          ? commandButton(MODEL_ERROR_ACTION_LABEL.estado, 'estado', 'ver')
          : undefined;
    if (fix) return [fix];
    const button = id ? commandButton(RETRY_BUTTON_LABEL, 'reintentar', id) : undefined;
    return button ? [button] : undefined;
  };

  // F7: /reintentar repite el último mensaje sin la respuesta anterior en el historial.
  const cmdReintentar = async (inbound: Inbound): Promise<void> => {
    const thread = await resolveThread(inbound);
    const last = lastTurns.get(thread.key);
    // El botón «🔄 Reintentar» lleva el id del mensaje que falló: si después hubo otro,
    // no se repite uno distinto del que el dueño ve encima del botón.
    if (last && !retryMatches(last, retryTarget(inbound.text))) {
      await say(inbound, RETRY_STALE_TEXT, { quote: true });
      return;
    }
    if (!last) {
      await say(inbound, 'No tengo un mensaje tuyo reciente en esta conversación que repetir.', {
        quote: true,
      });
      return;
    }
    const next = queueThreadTurn(thread, async () => {
      const removed = rewindLastTurn(last, {
        agent: thread.agent,
        messages: thread.agent.messages,
        compactions: thread.agent.compactions,
      });
      lastTurns.remember(thread.key, {
        ...last,
        agent: thread.agent,
        mark: thread.agent.messages.length,
        compactions: thread.agent.compactions,
      });
      await say(
        inbound,
        removed > 0
          ? `Repito: «${sliceSafe(last.text, 80)}» (sin la respuesta anterior).`
          : `Repito: «${sliceSafe(last.text, 80)}». El historial cambió desde entonces, así que la respuesta anterior se queda.`,
        { quote: true },
      );
      await runTurn(thread, { ...inbound, text: last.text, images: last.images }, last.text, {
        images: last.images,
      });
    });
    await next;
  };

  // F7: /compactar resume el historial ya, sin esperar al umbral.
  const cmdCompactar = async (inbound: Inbound, args = ''): Promise<void> => {
    const thread = await resolveThread(inbound);
    // «🗜️ Resumir y reintentar» de la tarjeta de error: resume y repite ESE mensaje.
    const retryId = compactarRetryTarget(args);
    const last = retryId ? lastTurns.get(thread.key) : undefined;
    if (retryId && !(last && retryMatches(last, retryId))) {
      await say(inbound, RETRY_STALE_TEXT, { quote: true });
      return;
    }
    const next = queueThreadTurn(thread, async () => {
      let compacted = false;
      try {
        const current = {
          agent: thread.agent,
          messages: thread.agent.messages,
          compactions: thread.agent.compactions,
        };
        // Para repetirlo, el intento fallido sale ANTES de resumir: si no, quedaba dentro
        // del resumen y el mensaje iba dos veces (y el chat decía «la respuesta anterior
        // se queda»).
        const r = last
          ? (await compactForRetry(last, current, () => thread.agent.compactNow())).result
          : await thread.agent.compactNow();
        compacted = r.compacted;
        // Los índices del historial ya no valen: /reintentar no rebobina.
        await say(
          inbound,
          r.compacted
            ? `Historial resumido: ~${formatTokens(r.before)} → ~${formatTokens(r.after)} tokens.`
            : `No lo resumo: ${r.reason ?? 'nada que resumir'} (~${formatTokens(r.before)} tokens).`,
          { quote: true },
        );
      } catch (err) {
        await say(inbound, failedReply('No pude resumir el historial', err), {
          quote: true,
        });
      }
      if (!last || !compacted) return;
      lastTurns.remember(thread.key, {
        ...last,
        agent: thread.agent,
        mark: thread.agent.messages.length,
        compactions: thread.agent.compactions,
      });
      await say(inbound, `Repito: «${sliceSafe(last.text, 80)}».`, { quote: true });
      await runTurn(thread, { ...inbound, text: last.text, images: last.images }, last.text, {
        images: last.images,
      });
    });
    await next;
  };

  // /modelo: avisa si el modelo nuevo tiene mucha menos ventana o no ve imágenes.
  // PA_CONTEXT_WINDOW describe solo PA_MODEL; los demás usan su ficha del catálogo.
  const modeloWarningText = (prevId: string, nextId: string): string => {
    const caps = (id: string) =>
      resolveModelCaps({ ...config, model: id }, { envOverrides: id === config.model });
    const warnings = modelSwitchWarnings(caps(prevId), caps(nextId));
    return warnings.length ? `\n${warnings.join('\n')}` : '';
  };

  // F7: /modelo ve o elige el modelo de esta conversación (solo el dueño, en privado).
  const cmdModelo = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'El modelo solo se cambia desde tu chat privado conmigo.', {
        quote: true,
      });
      return;
    }
    const thread = await resolveThread(inbound);
    const action = parseModelo(args, thread.agent.availableModels);
    if (action.kind === 'show') {
      const available = thread.agent.availableModels;
      // «el 2», «normal» o el nombre: la respuesta suelta elige el modelo.
      if (available.length > 1) {
        preguntas.ask(chatKey(inbound), 'modelo', {
          answer: (t) => {
            const said = t
              .trim()
              .replace(/^(?:el|la)\s+/i, '')
              .replace(/[.!«»"]/g, '');
            return parseModelo(said, available).kind === 'set' && said ? said : null;
          },
        });
      }
      await say(inbound, formatModelos(thread.agent.availableModels, thread.agent.modelId), {
        quote: true,
      });
      return;
    }
    if (action.kind === 'error') {
      await say(inbound, action.text, { quote: true });
      return;
    }
    // En cola: no cambia el modelo a mitad de un turno de esta conversación.
    const next = queueThreadTurn(thread, async () => {
      const prevModel = thread.agent.modelId;
      const r = thread.agent.chooseModel(action.id);
      if (r.ok)
        modelChoices.set(
          thread.key,
          r.model === thread.agent.availableModels[0] ? undefined : r.model,
        );
      await say(
        inbound,
        r.ok
          ? `Listo: esta conversación usa ${r.model}${r.model === thread.agent.availableModels[0] ? ' (el principal)' : ''}.${modeloWarningText(prevModel, r.model)}`
          : `No cambio el modelo: ${r.reason}.`,
        { quote: true },
      );
    });
    await next;
  };

  /** /altavoz [pc|tele|off]: notas de voz que suenan solas al llegar (solo el dueño, en privado). */
  /** /google [conectar]: qué permisos hay y, con conectar, el permiso en el navegador del PC. */
  const cmdGoogle = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const { googleChatCommand } = await import('./tools/google.js');
    const { openInBrowser } = await import('./panel-abrir.js');
    const r = await googleChatCommand(args, {
      vault: { get: vaultGet, set: vaultSet, delete: vaultDelete },
      openBrowser: (url) => openInBrowser(url),
      notify: (text) => void say(inbound, text, { quote: false }),
    });
    await say(inbound, r.text, { quote: true, buttons: r.buttons });
  };
  /** La última lista de /biblioteca de cada chat: «/biblioteca 2» cuenta en ella (bugs-37). */
  const bibliotecaUltimaVista = new Map<string, import('./biblioteca.js').BibliotecaUltimaVista>();
  /** /biblioteca: lo que te he hecho (src/biblioteca.ts), con «📤 N» para que te lo mande. */
  /** «/biblioteca enlaces» y su «📌 N» / «Soltar N» (enlaces-enviados.ts). */
  const cmdBibliotecaEnlaces = async (
    inbound: Inbound,
    orden:
      | { kind: 'enlaces'; busca?: string }
      | { kind: 'enlace-pin'; fijar: boolean; n: number; clave?: string },
  ): Promise<void> => {
    const { commandButton } = await import('./channels/telegram-shared.js');
    const en = await import('./enlaces-enviados.js');
    const key = (await resolveThread(inbound)).key;
    const turnos = sessions.recentAssistantTurns(key, 300);
    const recientes = en.enlacesDe(turnos);
    // 📌 enlaces fijados de este chat (Grok Bot «Pin»): salen arriba aunque pasen los 10 últimos.
    const fijos = new en.EnlacesFijados(join(paths.state, 'enlaces-fijados.json'));
    const chat = chatKey(inbound);
    if (orden.kind === 'enlace-pin') {
      const todos = en.enlacesConFijados(recientes, fijos.lista(chat));
      const e = orden.clave
        ? (todos.find((x) => en.claveEnlace(x.url) === orden.clave) ?? null)
        : (todos[orden.n - 1] ?? null);
      const r = !e
        ? false
        : orden.fijar
          ? fijos.fijar(chat, e)
          : fijos.soltar(chat, en.claveEnlace(e.url)) !== null;
      await say(inbound, en.textoFijarEnlace(orden.fijar, e, r), { quote: true });
      return;
    }
    // «/biblioteca enlaces idealista»: busca más atrás que los 10 últimos (y en los fijados).
    const busca = orden.kind === 'enlaces' ? orden.busca : undefined;
    const v = busca
      ? en.enlacesVista(
          en
            .buscarEnlaces(en.enlacesDe(turnos, en.ENLACES_BUSCA_MAX), busca)
            .slice(0, en.ENLACES_MAX),
          Date.now(),
          localTimeZone(),
          en.buscarEnlaces(fijos.lista(chat), busca),
          busca,
        )
      : en.enlacesVista(recientes, Date.now(), localTimeZone(), fijos.lista(chat));
    // Por fila: «🔗 N» (abre, si es https) y su «📌 N» / «Soltar N».
    const abrir = new Map(v.buttons.map((b) => [b.label.replace(/^🔗 /, ''), b]));
    const buttons = v.pins
      .flatMap((p, i) => [
        abrir.get(String(i + 1)),
        commandButton(p.label, 'biblioteca', p.clave, p.sub),
      ])
      .filter((b): b is { label: string; action: string } => b !== undefined);
    await say(inbound, v.text, {
      quote: true,
      ...(buttons.length ? { buttons, buttonsPerRow: 4 } : {}),
    });
  };
  const cmdBiblioteca = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const bib = await import('./biblioteca.js');
    const { commandButton } = await import('./channels/telegram-shared.js');
    const lista = creados.lista();
    const fijados = creados.fijados();
    // «/biblioteca 2» tras «/biblioteca factura»: el 2 de la lista que tiene delante (bugs-37).
    const orden = bib.bibliotecaConBusqueda(
      lista,
      bib.conVistaAnterior(
        bib.bibliotecaOrden(args),
        bibliotecaUltimaVista.get(inbound.chatId),
        Date.now(),
      ),
      fijados,
    );
    if (orden.kind === 'ayuda') {
      await say(inbound, bib.BIBLIOTECA_AYUDA, { quote: true });
      return;
    }
    // 📌 «/biblioteca fijar N»: no se poda (Grok Bot «Pin»); «soltar N» lo devuelve a la poda.
    if (orden.kind === 'fijar' || orden.kind === 'soltar') {
      const c = bib.bibliotecaElegir(lista, orden, fijados);
      const r = !c ? 'no' : orden.kind === 'fijar' ? creados.fijar(c.id) : creados.soltar(c.id);
      await say(inbound, bib.textoFijar(orden.kind, c, r, CREADOS_MAX_FIJADOS), { quote: true });
      return;
    }
    // «/biblioteca enlaces»: los enlaces que te he mandado en este chat (Grok Bot, Library → Links).
    if (orden.kind === 'enlaces' || orden.kind === 'enlace-pin') {
      await cmdBibliotecaEnlaces(inbound, orden);
      return;
    }
    if (orden.kind === 'lista') {
      const v = bib.bibliotecaVista(lista, orden.filtro, Date.now(), fijados, orden.busca);
      const queda = bib.vistaQueQueda(orden.filtro, orden.busca, v.sends.length, Date.now());
      if (queda) bibliotecaUltimaVista.set(inbound.chatId, queda);
      else bibliotecaUltimaVista.delete(inbound.chatId);
      // Por fila: «📤 N» y su «📌 Fijar N»/«Soltar N» (dos por fila, la misma clave).
      const pinDe = new Map(v.pins.map((p) => [p.clave, p]));
      const buttons = v.sends
        .flatMap((s) => {
          const pin = pinDe.get(s.clave);
          return [
            commandButton(s.label, 'biblioteca', s.clave, 'enviar'),
            pin ? commandButton(pin.label, 'biblioteca', pin.clave, pin.sub) : undefined,
          ];
        })
        .filter((b): b is { label: string; action: string } => b !== undefined);
      await say(inbound, v.text, { quote: true, ...(buttons.length ? { buttons } : {}) });
      return;
    }
    const elegido = bib.bibliotecaElegir(lista, orden, fijados);
    const file = elegido ? creados.leer(elegido.id) : null;
    if (!elegido || !file) {
      await say(
        inbound,
        'Ese archivo ya no lo tengo (guardo los 40 últimos). /biblioteca para ver los que quedan.',
        { quote: true },
      );
      return;
    }
    await telegram.sendDocumentBytes(
      Number(inbound.chatId),
      file.bytes,
      file.nombre,
      `📚 ${file.nombre}`,
    );
  };
  /**
   * Recordatorios por tema con lo que dijo el dueño (escrito o su nota de voz ya transcrita):
   * true si el mensaje ERA uno nuevo (apuntado y contestado: no hace falta turno); si nombra
   * un tema apuntado, el aviso sale con «🔕 No me lo recuerdes más» y sigue la respuesta normal.
   * Lo reenviado no crea nada (no lo dijo él), solo avisa.
   */
  const atenderIntencionesDe = async (
    inbound: Inbound,
    text: string,
    send: typeof say,
  ): Promise<boolean> => {
    const it = await import('./intenciones.js');
    const intenciones = new it.IntencionesStore(join(paths.state, 'intenciones.json'));
    const r = it.atenderIntenciones(intenciones, chatKey(inbound), text, Date.now(), {
      crear: !inbound.forwardedFrom,
    });
    if (r.creada) {
      await send(inbound, it.textoCreada(r.creada), { quote: true });
      return true;
    }
    for (const i of r.avisos) {
      const quedan = i.veces < it.INTENCION_MAX_VECES;
      const b = quedan
        ? commandButton(it.OLVIDAR_LABEL, 'intenciones', String(i.id), 'olvidar')
        : undefined;
      await send(inbound, it.textoAviso(i), { quote: true, ...(b ? { buttons: [b] } : {}) });
    }
    return false;
  };
  /** «✅ Sí, apúntala» que aún están creando su evento (doble toque: uno solo). */
  const invitacionEnCurso = new Set<string>();
  /** /invitacion: los botones de la tarjeta de una invitación por correo, y «off»/«on». */
  const cmdInvitacion = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const iv = await import('./mail/invitacion-aviso.js');
    const store = new iv.InvitacionesCorreo(join(paths.state, 'invitaciones-correo.json'));
    const orden = iv.invitacionOrden(args);
    if (!orden) {
      await say(
        inbound,
        'Las invitaciones de calendario que te llegan al correo traen «✅ Sí, apúntala» y «📲 .ics». «/invitacion off» para no recibir esos avisos; «/invitacion on» para volver.',
        { quote: true },
      );
      return;
    }
    if (orden.kind === 'off' || orden.kind === 'on') {
      store.setApagadas(orden.kind === 'off');
      await say(
        inbound,
        orden.kind === 'off'
          ? '🔕 Vale, ya no te aviso de las invitaciones del correo. «/invitacion on» para volver.'
          : '🔔 Te vuelvo a avisar de las invitaciones que te lleguen al correo.',
        { quote: true },
      );
      return;
    }
    const inv = store.get(orden.clave);
    if (!inv) {
      await say(inbound, 'Ya no tengo esa invitación. Búscala en tu correo.', { quote: true });
      return;
    }
    const tz = localTimeZone();
    const icsBtn = commandButton('📲 .ics (iPhone)', 'invitacion', inv.clave, 'ics');
    if (orden.kind === 'ics') {
      const ics = icsDeEvento(iv.argsDe(inv), tz, {
        uid: inv.uid ?? `${inv.clave}@asistenta.correo`,
      });
      const ok =
        ics && inbound.channel === 'telegram'
          ? await telegram
              .sendDocumentBytes(
                Number(inbound.chatId),
                Buffer.from(ics, 'utf8'),
                icsNombre(inv.titulo),
                `📲 «${inv.titulo}»: ábrelo en el iPhone y toca «Añadir».`,
                inbound.threadId,
              )
              .then(() => true)
              .catch(() => false)
          : false;
      if (!ok) await say(inbound, 'No he podido mandarte el .ics.', { quote: true });
      return;
    }
    const ws = {
      vault: { get: vaultGet, set: vaultSet, delete: vaultDelete },
      timeZone: localTimeZone,
    };
    if (orden.kind === 'quitar' || orden.kind === 'cambiar') {
      const previa = store.previa(inv);
      if (!previa?.gid) {
        await say(
          inbound,
          `📅 Ya no tengo apuntada la reunión de antes de «${inv.titulo}» (¿ya la cambiaste o la quitaste?).`,
          { quote: true },
        );
        return;
      }
      if (orden.kind === 'cambiar' && iv.invitacionPasada(inv, tz, new Date())) {
        await say(inbound, `📅 «${inv.titulo}» ya pasó; no la cambio.`, { quote: true });
        return;
      }
      const busy = `${previa.clave}:${orden.kind}`;
      if (invitacionEnCurso.has(busy)) return;
      invitacionEnCurso.add(busy);
      try {
        const text =
          orden.kind === 'quitar'
            ? await borrarEvento(ws, { id: previa.gid })
            : await moverEvento(ws, { ...iv.argsDe(inv), id: previa.gid });
        // Lo borró él desde el calendario: no queda nada que mover ni quitar.
        const noEsta = /ya no existe|respondido 4(?:04|10)/.test(text);
        const ok = text.startsWith(orden.kind === 'quitar' ? '🗑️' : '📅 Movido');
        if (ok || noEsta) store.olvidarApuntada(previa.clave);
        if (ok && orden.kind === 'cambiar') store.marcarApuntada(inv.clave, previa.gid);
        if (noEsta && orden.kind === 'cambiar') {
          const yes = commandButton('✅ Sí, apúntala', 'invitacion', inv.clave, 'apuntar');
          await say(
            inbound,
            `📅 La de antes ya no está en tu Google Calendar. ¿Apunto «${inv.titulo}», ${iv.cuandoDe(inv)}?`,
            { quote: true, ...(yes ? { buttons: [yes] } : {}) },
          );
          return;
        }
        await say(
          inbound,
          noEsta
            ? `🗑️ «${inv.titulo}» ya no estaba en tu Google Calendar.`
            : ok && orden.kind === 'quitar'
              ? `🗑️ Quitada de tu Google Calendar: «${inv.titulo}».`
              : ok
                ? `📅 Cambiada en tu Google Calendar: «${inv.titulo}», ahora ${iv.cuandoDe(inv)}.`
                : text,
          { quote: true },
        );
      } finally {
        invitacionEnCurso.delete(busy);
      }
      return;
    }
    if (inv.cancela) return;
    if (inv.apuntada) {
      await say(inbound, `📅 «${inv.titulo}» ya está apuntada en tu Google Calendar.`, {
        quote: true,
      });
      return;
    }
    // Tocar «✅» días después no apunta algo que ya pasó.
    if (iv.invitacionPasada(inv, tz, new Date())) {
      await say(inbound, `📅 «${inv.titulo}» ya pasó; no la apunto.`, { quote: true });
      return;
    }
    if (invitacionEnCurso.has(inv.clave)) return;
    invitacionEnCurso.add(inv.clave);
    try {
      const text = await crearEvento(ws, iv.argsDe(inv));
      const ok = text.startsWith('📅 Apuntado');
      if (ok) store.marcarApuntada(inv.clave, iv.idDeGoogle(text));
      await say(
        inbound,
        ok ? text : `${text}\n\nSi quieres, te la mando en un .ics para el iPhone.`,
        {
          quote: true,
          ...(!ok && icsBtn ? { buttons: [icsBtn] } : {}),
        },
      );
    } finally {
      invitacionEnCurso.delete(inv.clave);
    }
  };

  /** /intenciones: los recordatorios por tema («cuando hable de X, recuérdame Y»). */
  const cmdIntenciones = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const it = await import('./intenciones.js');
    const store = new it.IntencionesStore(join(paths.state, 'intenciones.json'));
    const orden = it.intencionesOrden(args);
    const now = Date.now();
    if (!orden) {
      await say(inbound, 'Uso: /intenciones (las ves) o /intenciones quitar N.', { quote: true });
      return;
    }
    if (orden.kind === 'olvidar') {
      const q = store.quitarId(chatKey(inbound), orden.id);
      await say(
        inbound,
        q ? `🔕 Vale, ya no te recuerdo «${q.texto}».` : 'Ese recordatorio ya no estaba.',
        { quote: true },
      );
      return;
    }
    if (orden.kind === 'quitar') {
      const q = store.quitar(chatKey(inbound), orden.n, now);
      await say(
        inbound,
        q
          ? `Quitado: ya no te recuerdo «${q.texto}».`
          : 'No tengo ese número. /intenciones para verlas.',
        { quote: true },
      );
      return;
    }
    await say(inbound, it.intencionesVista(store.lista(chatKey(inbound), now), now), {
      quote: true,
    });
  };
  /** /noticias mas|menos <clave>: los 👍/👎 de «Tus temas» curan qué temas entran en el resumen. */
  const cmdNoticias = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    await say(inbound, noticiasOrden(args, temasStore, temasDeNico()), { quote: true });
  };
  /** /metas: las metas con su avance y botones (activar y cancelar piden un segundo toque). */
  const cmdMetas = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const r = await metasComando(args, chatKey(inbound), {
      list: () => goalStore.list(),
      run: async (goal, action) => {
        // La MISMA herramienta que usa el modelo (sus reglas, su cadena de efectos), fijada
        // al ámbito de esa meta.
        const tool = createGoalTool({
          goals: goalStore,
          scopeOf: () => goal.scope,
          store,
          sync: () => routineRunner.sync(),
          workstreams,
          humanRepliedAfter: () => false,
        });
        try {
          const out = await tool.execute('metas', { action, id: goal.id });
          const text = out.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');
          return { text, error: out.isError === true };
        } catch (err) {
          return { text: err instanceof Error ? err.message : String(err), error: true };
        }
      },
    });
    await say(inbound, r.text, { quote: true, buttons: r.buttons });
  };
  /** /spotify: estado, conectar (permiso en el navegador del PC), desconectar, pausa… */
  const cmdSpotify = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const { spotifyCommand } = await import('./tools/spotify.js');
    const { openInBrowser } = await import('./panel-abrir.js');
    const r = await spotifyCommand(args, {
      env: process.env,
      vault: { get: vaultGet, set: vaultSet, delete: vaultDelete },
      openBrowser: (url) => openInBrowser(url),
      notify: (text) => void say(inbound, text, { quote: false }),
    });
    await say(inbound, r.text, { quote: true, buttons: r.buttons });
  };
  /** /tailscale y /panel: estado de Tailscale y botón de la Mini App (docs/SETUP-INTEGRACIONES.md). */
  const cmdTailscale = async (
    inbound: Inbound,
    kind: 'estado' | 'panel' | 'voz',
  ): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const { defaultTailscaleRun, tailscaleCommand } = await import('./tailscale.js');
    const r = await tailscaleCommand(kind, { env: process.env, run: defaultTailscaleRun() });
    await say(inbound, r.text, { quote: true, buttons: r.buttons });
  };
  /** /obsidian: la carpeta de memoria como bóveda de Obsidian, en el PC y en el iPhone. */
  const cmdObsidian = async (inbound: Inbound): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const { BOVEDA } = await import('./paths.js');
    const { copiasDuplicadas, obsidianActivo, textoObsidian } = await import(
      './memory/obsidian.js'
    );
    await say(
      inbound,
      textoObsidian({
        memoria: paths.memoria,
        pedida: BOVEDA.pedida,
        motivo: BOVEDA.motivo,
        activo: obsidianActivo(),
        duplicados: copiasDuplicadas(paths.memory),
      }),
      { quote: true },
    );
  };
  /** /atajos: cómo montar los atajos del iPhone (docs/atajos-iphone.md), con la URL y el token. */
  const cmdAtajos = async (inbound: Inbound): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    if (panelPlan.kind !== 'start') {
      await say(
        inbound,
        'Los atajos del iPhone van por el panel, y ahora está apagado o con un problema. Escribe /tailscale para ver qué falta.',
        { quote: true },
      );
      return;
    }
    const { defaultTailscaleRun, tailscaleCommand } = await import('./tailscale.js');
    const { ATAJO_TOKEN_BORRAR_MS, atajosInstrucciones, urlPanelDeBotones } = await import(
      './webui/atajo.js'
    );
    const r = await tailscaleCommand('panel', { env: process.env, run: defaultTailscaleRun() });
    const url = urlPanelDeBotones(r.buttons);
    if (!url) {
      await say(
        inbound,
        `Para los atajos del iPhone antes tiene que ir el panel por Tailscale. ${r.text}`,
        {
          quote: true,
        },
      );
      return;
    }
    await say(inbound, atajosInstrucciones(url), { quote: true });
    const { recetasAutomatizaciones, recetasPagoYSinPc } = await import('./iphone/recetas.js');
    await say(inbound, recetasAutomatizaciones(url), { quote: false });
    await say(inbound, recetasPagoYSinPc(), { quote: false });
    // El token solo, para copiarlo con una pulsación larga; se borra solo del chat.
    const id = await telegram.send({
      channel: 'telegram',
      account: telegram.account,
      chatId: inbound.chatId,
      text: `Bearer ${panelPlan.token}`,
    });
    if (id) {
      const borrar = setTimeout(() => {
        void telegram.deleteMessage(inbound.chatId, id).catch(() => {});
      }, ATAJO_TOKEN_BORRAR_MS);
      borrar.unref?.();
    }
    // Órdenes desde Asistenta (src/iphone/ordenes.ts): necesitan el correo de Asistenta.
    const correos = await iphoneCorreos();
    await say(
      inbound,
      correos
        ? recetasOrdenes({
            remitente: correos.remitente,
            clave: iphoneOrdenes.clave(),
            urlResultado: `${url}api/atajo/resultado`,
          })
        : '📨 Para que yo haga cosas en tu iPhone (abrir apps, mandar un WhatsApp…) antes tengo que tener tu correo configurado. Escribe /correo.',
      { quote: false },
    );
  };
  /** /iphone [diagnostico]: si Asistenta puede ver y tocar el iPhone (WebDriverAgent). */
  const cmdIphone = async (inbound: Inbound): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    await say(inbound, await diagnosticoWda(process.env, iphoneWda()), { quote: true });
  };
  /** «/voz diagnostico»: una ida y vuelta de una frase en este PC, con los ms de cada etapa. */
  const cmdVozDiagnostico = async (inbound: Inbound): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    await say(inbound, 'Mido la voz con una frase de prueba; tarda unos segundos…', {
      quote: true,
    });
    const { diagnosticoVoz, textoDiagnostico } = await import('./voice/diagnostico-voz.js');
    const modeloStt = sttModelFromEnv();
    const oido = whisperCached(modeloStt)
      ? (modeloStt.split('/').pop() ?? modeloStt)
      : 'whisper-small (el grande aún no está descargado)';
    let modelo: string | undefined;
    const pensar = async (texto: string): Promise<string> => {
      const handle = await createProviderHandle(config);
      modelo = handle.model.id;
      const reply = await handle.models.completeSimple(
        handle.modelFor('pa-voz-diagnostico'),
        {
          systemPrompt: 'Eres Asistenta. Contesta en una sola frase corta, en castellano.',
          messages: [
            { role: 'user', content: [{ type: 'text', text: texto }], timestamp: Date.now() },
          ],
        },
        { maxTokens: 120, sessionId: 'pa-voz-diagnostico', signal: AbortSignal.timeout(45_000) },
      );
      return reply.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('')
        .trim();
    };
    const etapas = await diagnosticoVoz({
      speak: (t) => speakWithin(tts, trimForSpeech(t), 30_000),
      transcribe: async (audio, mime) =>
        (await transcribeVoiceNote(audio, { mimeType: mime })).text,
      pensar,
      voz: tts.estado(),
      oido,
      get modelo() {
        return modelo;
      },
    });
    const texto = textoDiagnostico(etapas, undefined, fallbackChainIds(config));
    log.info('voz: diagnostico', { etapas });
    await say(inbound, texto, { quote: false });
  };
  const cmdAltavoz = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'El altavoz solo se controla desde tu chat privado conmigo.', {
        quote: true,
      });
      return;
    }
    if (!desktop) {
      await say(inbound, DESKTOP_OFF_MESSAGE, { quote: true });
      return;
    }
    const key = chatKey(inbound);
    const parsed = parseAltavozArgs(args);
    // La respuesta normal («por la tele», «apágalo») completa el /altavoz (Nico, 1 nov).
    const askAltavoz = () =>
      preguntas.ask(key, 'altavoz', { accepts: (t) => parseAltavozArgs(t).kind === 'set' });
    if (parsed.kind === 'error') {
      askAltavoz();
      await say(inbound, ALTAVOZ_USAGE, { quote: true });
      return;
    }
    if (parsed.kind === 'set') {
      if (parsed.mode === 'tele') {
        // Se activa y persiste en caliente (kv): ni .env ni reinicio. La vía de la
        // tele aún no está verificada en su modelo: se avisa sin asustar.
        const primeraVez = !audioTeleOn(store.kvGet(AUDIO_TELE_KV_KEY));
        store.kvSet(AUDIO_TELE_KV_KEY, '1');
        altavoz.set(key, parsed.mode);
        askAltavoz();
        await say(
          inbound,
          altavozStatusText('tele') +
            (primeraVez
              ? ' Queda activado ya, sin reiniciar nada. Si la primera nota no suena, dímelo: en algunas teles el audio así no va y lo dejo como estaba.'
              : ''),
          { quote: true },
        );
        return;
      }
      altavoz.set(key, parsed.mode);
    }
    askAltavoz();
    await say(inbound, altavozStatusText(altavoz.get(key)), { quote: true });
  };

  const cmdRecordatorios = async (inbound: Inbound, args: string): Promise<void> => {
    const thread = await resolveThread(inbound);
    const scope = thread.key;
    const rows = () =>
      reminderRows(
        store.listRoutines(scope),
        liveNextOf(() => routineRunner.status()),
      );
    const b = /^(hecho|pospone|manana) ([0-9a-f]{8})$/.exec(args.trim());
    if (b?.[2]) {
      const reply = reminderButtonCommand(
        {
          fired: firedReminders,
          store,
          sameChat: (s) => chatIdOfScope(s) === inbound.chatId,
        },
        b[1] === 'hecho' ? 'hecho' : b[1] === 'manana' ? 'manana' : 'pospone',
        b[2],
      );
      if (b[1] !== 'hecho') routineRunner.sync();
      await say(inbound, reply, { quote: true });
      return;
    }
    const m = /^(borrar|cancelar|quitar|del)\b\s*(.*)$/i.exec(args.trim());
    if (!m) {
      if (args.trim()) {
        await say(
          inbound,
          'No te he pillado. Si quieres un recordatorio nuevo, dímelo sin más, como «recuérdame mañana a las 9 llamar al taller».',
          { quote: true },
        );
        return;
      }
      await say(inbound, marksWithTitles(formatReminderRows(rows()), isReminderTitle), {
        quote: true,
        format: 'marks',
      });
      return;
    }
    if (!(m[2] ?? '').trim()) {
      preguntas.ask(chatKey(inbound), 'recordatorios', { prefix: 'borrar ' });
    }
    const pick = pickReminder(rows(), m[2] ?? '');
    if (!pick.ok) {
      await say(inbound, pick.error, { quote: true });
      return;
    }
    store.deleteRoutine(scope, pick.routine.name);
    routineRunner.sync();
    await say(inbound, `Borrado: ${reminderText(pick.routine)}.`, { quote: true });
  };

  /** /tv <orden>: orden simple a la tele sin pasar por el modelo (solo el dueño, en privado). */
  let tvChatTool: ReturnType<typeof createTvTool> | undefined;
  // Doble toque en el mando /tv (o Telegram entregando dos veces): misma orden una vez.
  const tvPressGuard = createTvPressGuard();
  const runTvOrder = async (text: string): Promise<string> => {
    tvChatTool ??= createTvTool(tvToolDeps(store, { keepAlive: true }));
    const res = await tvChatTool.execute('tv-chat', { action: 'command', text });
    return res.content
      .map((c) => (c.type === 'text' ? c.text : ''))
      .join(' ')
      .trim();
  };
  /**
   * Orden de tele clara en un mensaje normal (texto o nota de voz del dueño):
   * al momento por la misma vía que /tv, sin vueltas al modelo. Lo que no es
   * claramente de la tele sigue al modelo como siempre (src/tv/fast-path.ts).
   */
  const tvFastPath = async (inbound: Inbound, text: string): Promise<boolean> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId) || inbound.forwardedFrom) return false;
    if (inbound.photoFileId || inbound.documentFileId || inbound.albumAudios?.length) return false;
    const base = { text, now: Date.now(), lastTvOrderAt: tvLastOrderAt() };
    let intent = tvFastPathIntent(base);
    if (!intent && text.length <= 80) {
      // «pon Netflix en el salón»: los nombres de las teles solo se leen si hace falta.
      const { loadKnownTvs } = await import('./tv/known-tvs.js');
      const known = await loadKnownTvs().catch(() => []);
      const tvNames = known.map((t) => t.name ?? '').filter(Boolean);
      // «pon en YouTube X»: con una tele configurada va directo a la tele.
      const hasTv = known.length > 0 || !!(await vaultGet('tv:host').catch(() => undefined));
      intent = tvFastPathIntent({ ...base, tvNames, hasTv });
    }
    if (!intent || staleTvOrderNotice(inbound.sentAt, inbound.receivedAt)) return false;
    log.info('tv: orden al momento sin modelo', { action: intent.action });
    // Directo a la tool (no por tvChatCommand): ella quita el nombre de la tele
    // («en el salón») antes de entender la orden, igual que con el modelo.
    let reply: string;
    try {
      const out = (await runTvOrder(text)).trim();
      const notice = tvIntentNotice(intent);
      reply = out ? (notice ? `${out}\n${notice}` : out) : `Hecho: ${describeTvIntent(intent)}.`;
    } catch (err) {
      reply = `No he podido ${describeTvIntent(intent)}: ${err instanceof Error ? err.message : String(err)}`;
    }
    await say(inbound, reply, { quote: true });
    return true;
  };
  const cmdTv = async (inbound: Inbound, args: string): Promise<void> => {
    const isOwner = isOwnerDm(inbound, vigilanteOwnerId);
    const stale = args.trim() ? staleTvOrderNotice(inbound.sentAt, inbound.receivedAt) : null;
    if (stale) {
      await say(inbound, stale, { quote: true });
      return;
    }
    // /tv a secas, del dueño en privado: el mando con botones.
    if (!args.trim() && isOwner) {
      await say(inbound, TV_BUTTONS_TITLE, { quote: true, buttons: tvButtons() });
      return;
    }
    const reply = await tvChatCommand(args, { isOwner, run: runTvOrder });
    // Si no la entendió, la siguiente orden dicha normal («bájale el volumen») completa el /tv.
    if (isOwner && reply.startsWith('No he entendido «')) {
      preguntas.ask(chatKey(inbound), 'tv', { accepts: isTvOrder });
    }
    await say(inbound, reply, { quote: true });
  };

  /** /ordenador [on|off]: interruptor de Computer Use en caliente (solo el dueño, en privado). */
  const cmdOrdenador = async (inbound: Inbound, args: string): Promise<void> => {
    const reply = computerSwitchCommand(args, {
      isOwner: isOwnerDm(inbound, vigilanteOwnerId),
      enabled: () => config.computerUse !== false,
      set: (on) => {
        config.computerUse = on;
        log.warn(`Computer Use ${on ? 'activado' : 'desactivado'} desde el chat (/ordenador)`);
      },
      save: (on) => saveComputerSwitch(paths.state, on),
      offSaved: () => computerOffSaved(paths.state),
      ask: (opts) => preguntas.ask(chatKey(inbound), 'ordenador', opts),
    });
    await say(inbound, reply, { quote: true });
  };

  /** /consumo [hoy|semana|mes|N]: tokens y coste estimado por día y modelo (solo lectura). */
  const cmdConsumo = async (inbound: Inbound, args: string): Promise<void> => {
    // /uso turnos: los últimos turnos uno a uno, con su composición.
    if (/^turnos?$/i.test(args.trim())) {
      await say(inbound, formatTurnList(recentTurns(5)), { quote: true });
      return;
    }
    const days = parseUsageDays(args);
    if (days === null) {
      preguntas.ask(chatKey(inbound), 'consumo', { accepts: (t) => parseUsageDays(t) !== null });
      await say(inbound, '¿De cuándo quieres ver el consumo? ¿De hoy, de la semana, del mes?', {
        quote: true,
      });
      return;
    }
    const report = usageReport(days);
    const usageText = formatUsageReport(report, {
      budgetEur: config.dailyBudgetEur,
      // Freno de presupuesto (F2): estado del freno, solo lectura como el resto.
      brakeLine: budgetStatusLine({
        mode: config.budgetMode,
        budgetEur: config.dailyBudgetEur,
        todayCostEur: report.today.costEur,
        overrideDay: brakeStore.overrideDay(),
        today: localDay(),
        cheapModel: cheapModelFor(config, config.model),
      }),
    });
    const wakesText = formatWakes(wakesReport(days));
    const text = wakesText ? `${usageText}\n\n${wakesText}` : usageText;
    // Cuota del plan Go (solo endpoints OpenCode): porcentajes, nunca claves.
    const quota = await fetchGoQuota(config.baseUrl, {
      headers: isOpenCodeEndpoint(config.baseUrl) ? goHeaders('daemon') : {},
    });
    const quotaLine = quota ? formatGoQuota(quota) : null;
    await say(inbound, quotaLine ? `${text}\n${quotaLine}` : text, { quote: true });
  };

  /** /estado: salud de Asistenta desde Telegram (herramientas, log de hoy, vigilancias). */
  // ⏸️ «Parar todo en el PC» (pausa-pc.ts): lo que hay en marcha, para el aviso y el informe.
  const pausaConfirm = createPausaConfirm();
  const pausaActivoAhora = (): string[] => {
    const out: string[] = [];
    const busy = openBusyItems();
    if (busy.length > 0) out.push(`lo que estoy haciendo (se cancela): ${describeBusy(busy)}`);
    out.push('rutinas, recordatorios, objetivos y avisos programados');
    if (necesitaIdle(motivosIdle())) out.push('vigilancia del correo');
    if (currentWake()?.isRunning()) out.push(`micrófono (palabra «${wakeWord}»)`);
    if (panelPlan.kind === 'start') out.push('panel web');
    if (currentTvButton()) out.push('botón de la tele');
    const abiertos = [...browsers.values()].length;
    if (abiertos > 0) out.push(`navegador${abiertos === 1 ? '' : `es (${abiertos})`}`);
    if (desktop) out.push('control del escritorio, OCR y voz');
    return out;
  };
  const cmdPausaPc = async (inbound: Inbound, args: string): Promise<void> => {
    const d = pausaConfirm(args, pausaActivoAhora(), {
      isOwnerDm: isOwnerDm(inbound, vigilanteOwnerId),
      platform: process.platform,
      now: Date.now,
      nonce: () => randomUUID().replace(/-/g, '').slice(0, 10),
    });
    if (d.kind === 'reply') {
      await say(inbound, d.text);
      return;
    }
    if (d.kind === 'ask') {
      const yes = commandButton('✅ Sí, parar todo', 'pausa_pc', d.nonce, 'confirmar');
      const no = commandButton('❌ No', 'pausa_pc', d.nonce, 'cancelar');
      await say(inbound, d.text, { buttons: [yes, no].filter((b) => b !== undefined) });
      return;
    }
    writePausa(paths.state, { since: new Date().toISOString(), activo: pausaActivoAhora() });
    try {
      launchPausaHelper('aplicar');
    } catch (err) {
      clearPausa(paths.state);
      log.warn('pausa: no pude lanzar aplicar', { err: String(err) });
      await say(inbound, PAUSA_LAUNCH_FAILED);
      return;
    }
    await say(
      inbound,
      '⏸️ Parando todo… Me cierro un momento y vuelvo en modo pausa (solo este chat) con la lista de lo parado.',
    );
  };
  const cmdEstado = async (inbound: Inbound): Promise<void> => {
    const { localLlmHealthy } = await import('./autostart.js');
    const localLlmOk = await localLlmHealthy();
    const ytdlp = process.env.ASISTENTA_YTDLP || 'yt-dlp';
    const ytdlpOk = await new Promise<boolean>((resolve) => {
      execFile(ytdlp, ['--version'], { timeout: 5000, windowsHide: true }, (err) => resolve(!err));
    });
    const curl = await findCurlImpersonate(config.curlImpersonatePath).catch(() => null);
    let logSummary: ReturnType<typeof summarizeLog> | null = null;
    try {
      const day = localDay();
      // Sin bloquear: el log del día puede pesar megas y el daemon atiende otros chats.
      logSummary = summarizeLog(await readFile(join(paths.log, `${day}.jsonl`), 'utf8'));
    } catch {
      logSummary = null;
    }
    // Proyecto y modelo de esta conversación: solo el dueño en su chat privado.
    let conversation: string[] | undefined;
    if (isOwnerDm(inbound, vigilanteOwnerId)) {
      const thread = await resolveThread(inbound);
      conversation = conversationStatus({
        projectDir: projectContexts.get(thread.key),
        project: projectContexts.load(thread.key),
        model: thread.agent.modelId,
        primaryModel: thread.agent.availableModels[0] ?? config.model,
        // Lo mismo que la tarjeta Contexto del panel: solo el número, nunca el texto.
        sinVerificar: countUnverifiedInSummaries(thread.agent.messages),
      });
      // Sin carpeta: una ruta pegada en texto normal la liga, como /proyecto <carpeta>.
      if (!projectContexts.get(thread.key)) {
        preguntas.ask(chatKey(inbound), 'proyecto', { answer: projectAnswer });
      }
    }
    // Los grupos donde estoy, por su nombre: solo al dueño en privado (en un grupo no se
    // cuentan los demás).
    const grupos = isOwnerDm(inbound, vigilanteOwnerId) ? gruposEstado(chatTitulos.lista()) : [];
    const text = formatStatus({
      conversation,
      ...(grupos.length ? { grupos } : {}),
      version: process.env.npm_package_version ?? 'dev',
      node: process.version,
      uptimeMs: Date.now() - startedAt,
      tools: [
        ...(config.provider === 'opencode-local'
          ? [
              {
                name: 'LLM local (:4096)',
                ok: localLlmOk,
                note: localLlmOk
                  ? undefined
                  : 'modo degradado: Telegram y servicios activos; modelo no disponible',
              },
            ]
          : []),
        {
          name: 'yt-dlp (vídeos)',
          ok: ytdlpOk,
          note: ytdlpOk ? undefined : 'no puedo descargar vídeos',
        },
        {
          name: 'curl-impersonate (PDF protegidos)',
          ok: curl !== null,
          note: curl ? undefined : 'opcional; sin él algunos PDF con antibot fallan',
        },
        { name: 'ffmpeg (/watch)', ok: ffmpegAvailable() },
      ],
      log: logSummary,
      latency: latencyLine(latency.summary()),
      pageWatches: pageWatches.list(inbound.chatId).length,
      droppedReminders: readDroppedReminders(join(paths.state, 'dropped-reminders.jsonl')),
    });
    const { updateButtons } = await import('./autoupdate-boton.js');
    await say(inbound, marksWithTitles(text, isStatusTitle), {
      quote: true,
      format: 'marks',
      buttons: isOwnerDm(inbound, vigilanteOwnerId)
        ? [...updateButtons(), ...pausaPcButtons()]
        : undefined,
    });
  };

  /** What the user said they would do, in the tracker's own Spanish summary. */
  const cmdFollowups = async (inbound: Inbound): Promise<void> => {
    // Solo los de este chat: un grupo no debe ver lo que Nico se apuntó en privado.
    const text = followups.safe(
      () => followups.summarize(Date.now(), { chatKey: chatKey(inbound) }),
      'No he podido leer los pendientes.',
    );
    await say(inbound, text, { quote: true });
  };

  /**
   * Retire a follow-up: the user saying "eso ya está" must actually stop the nudges.
   *
   * `resolve(id)` wants the tracker's opaque id (`date:<asunto>`), which nobody
   * remembers, so the subject is accepted too when it matches exactly one pending
   * note. A command you cannot type is not a command.
   */
  const cmdResolve = async (inbound: Inbound, args: string): Promise<void> => {
    const want = args.trim();
    if (!want) {
      preguntas.ask(chatKey(inbound), 'resolver');
      await say(inbound, '¿Cuál doy por resuelto?', { quote: true });
      return;
    }
    // «resuelto lo de la reunion» también casa con «reunión» (y al revés).
    const needle = foldAccents(want.toLowerCase());
    const matches = followups.safe(() => {
      // Solo los de este chat: el mismo asunto en otro chat es otra nota.
      const here = chatKey(inbound);
      const pending = followups
        .list(undefined, 500)
        .filter((f) => f.status === 'pending' && inChatScope(f.scope, here));
      const byId = pending.filter((f) => f.id === want);
      const found = byId.length
        ? byId
        : pending.filter((f) => foldAccents(f.subject.toLowerCase()).includes(needle));
      if (found.length === 1) {
        const only = found[0];
        if (only) followups.resolve(only.id);
      }
      return found;
    }, []);
    const only = matches[0];
    if (matches.length === 1 && only) {
      await say(inbound, `Resuelto: ${only.subject}`, { quote: true });
      return;
    }
    await say(
      inbound,
      matches.length === 0
        ? `No encuentro ningún pendiente que coincida con "${want}".`
        : `Varios pendientes coinciden, dime cuál por su id:\n${matches
            .map((f) => `- ${f.id}`)
            .join('\n')}`,
      { quote: true },
    );
  };

  /** Search this conversation's past sessions, the way the model finds them. */
  const cmdSearch = async (thread: Thread, inbound: Inbound, args: string): Promise<void> => {
    const query = args.trim();
    if (!query) {
      preguntas.ask(chatKey(inbound), 'buscar');
      await say(inbound, '¿Qué quieres que busque?', {
        quote: true,
      });
      return;
    }
    const hits = followups.safe(() => sessions.search(query, thread.key), []);
    await say(inbound, formatSessionHits(hits, query), { quote: true });
  };

  /**
   * /memoria [listar | buscar <texto> | olvidar <id> | exportar]
   *
   * La memoria es lo que más confianza exige: ver qué recuerda, buscar dentro,
   * borrar una entrada y sacarla fuera (JSON) es lo que la hace auditable. El
   * scope lo pone el hilo, nunca el texto del comando.
   */
  /** Ruta de la carpeta de memoria y qué tiene: lo primero que /memoria debe decir. */
  const carpetaMemoriaTexto = (): string => {
    try {
      return textoCarpetaMemoria(resumenCarpetaMemoria(paths.memoria));
    } catch {
      return `📁 Carpeta de memoria: ${paths.memoria}`;
    }
  };
  const MEMORIA_SUBCOMANDOS = new Set([
    'listar',
    'lista',
    'list',
    'buscar',
    'search',
    'importar',
    'import',
    'revisar',
    'contradicciones',
    'review',
    'olvidar',
    'borrar',
    'forget',
    'exportar',
    'export',
  ]);
  const cmdMemoria = async (thread: Thread, inbound: Inbound, args: string): Promise<void> => {
    const [subRaw, ...rest] = args.trim().split(/\s+/).filter(Boolean);
    const sub = (subRaw ?? '').toLowerCase();
    const restText = rest.join(' ').trim();
    const vigentes = () =>
      memory.allIn(memoryScopesFor(thread.key).read).filter((e) => e.supersededBy === null);
    if (!sub && memory.porTema) {
      // Por temas (memoria/notas/<tema>.md): lo de este chat agrupado por tema.
      const porTemas = textoMemoriaPorTemas(memory, memoryScopesFor(thread.key).read);
      if (porTemas) {
        await say(inbound, `${porTemas}\n\n${carpetaMemoriaTexto()}`, { quote: true });
        return;
      }
    }
    if (sub && memory.porTema && !MEMORIA_SUBCOMANDOS.has(sub)) {
      const scopes = memoryScopesFor(thread.key).read;
      const tema = textoTemaMemoria(memory, scopes, args.trim());
      if (tema) {
        await say(inbound, tema, { quote: true });
        return;
      }
      if (esTemaConocido(memory, args.trim())) {
        await say(inbound, `Este chat no tiene nada guardado en el tema «${args.trim()}».`, {
          quote: true,
        });
        return;
      }
    }
    if (!sub || sub === 'listar' || sub === 'lista' || sub === 'list') {
      const entries = vigentes();
      if (!entries.length) {
        await say(
          inbound,
          `Este chat no tiene memoria guardada todavía.\n\n${carpetaMemoriaTexto()}`,
          { quote: true },
        );
        return;
      }
      await say(
        inbound,
        `Memoria de este chat (${entries.length}):\n${entries
          .map((e) => `- [${e.id}] (${e.date}) ${e.text}`)
          .join('\n')}\n\n${carpetaMemoriaTexto()}`,
        { quote: true },
      );
      return;
    }
    if (sub === 'buscar' || sub === 'search') {
      if (!restText) {
        preguntas.ask(chatKey(inbound), 'memoria', { prefix: 'buscar ' });
        await say(inbound, '¿Qué quieres que busque en lo que recuerdo?', {
          quote: true,
        });
        return;
      }
      const hits = memory
        .recallIn(memoryScopesFor(thread.key).read, restText)
        .filter((e) => e.supersededBy === null);
      await say(
        inbound,
        hits.length
          ? hits.map((e) => `- [${e.id}] (${e.date}) ${e.text}`).join('\n')
          : 'No hay nada guardado que coincida con eso.',
        { quote: true },
      );
      return;
    }
    if (sub === 'importar' || sub === 'import') {
      await cmdImportar(inbound, restText);
      return;
    }
    if (sub === 'revisar' || sub === 'contradicciones' || sub === 'review') {
      await say(inbound, contradictionsReply(vigentes()), { quote: true });
      return;
    }
    if (sub === 'olvidar' || sub === 'borrar' || sub === 'forget') {
      if (!restText) {
        preguntas.ask(chatKey(inbound), 'memoria', { answer: memoriaForgetAnswer });
        await say(inbound, MEMORIA_FORGET_ASK, {
          quote: true,
        });
        return;
      }
      const removed = memory.forgetIn(memoryScopesFor(thread.key).read, restText);
      await say(
        inbound,
        removed ? `Olvidado ${restText}.` : `No había nada con id ${restText} en este chat.`,
        { quote: true },
      );
      return;
    }
    if (sub === 'exportar' || sub === 'export') {
      const entries = memory.allIn(memoryScopesFor(thread.key).read);
      const payload = {
        exportado: new Date().toISOString(),
        chat: thread.key,
        entradas: entries.map((e) => ({
          id: e.id,
          fecha: e.date,
          texto: e.text,
          tags: e.tags,
          sustituidaPor: e.supersededBy,
        })),
      };
      const bytes = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
      try {
        await telegram.sendDocumentBytes(
          Number(inbound.chatId),
          bytes,
          'memoria.json',
          memoryExportCaption(entries.length),
        );
      } catch (err) {
        log.warn('memory export send failed', { err });
        await say(inbound, fileFallbackText(bytes.toString('utf8')), { quote: true });
      }
      return;
    }
    await say(
      inbound,
      'No te he pillado. ¿Quieres ver lo que recuerdo, buscar algo u olvidar algo?',
      {
        quote: true,
      },
    );
  };

  /**
   * /exportar [id]: manda la conversación (turnos incluidos) como JSON.
   * Sin id exporta la última. Solo conversaciones de ESTE chat.
   */
  const cmdExportar = async (thread: Thread, inbound: Inbound, args: string): Promise<void> => {
    const id = args.trim();
    const session = id
      ? (sessions.recent(thread.key, 200).find((s) => s.id === id) ?? null)
      : (sessions.recent(thread.key, 1)[0] ?? null);
    if (!session) {
      await say(
        inbound,
        id
          ? 'No encuentro esa conversación en este chat.'
          : 'Todavía no hay ninguna conversación que exportar.',
        { quote: true },
      );
      return;
    }
    const exported = sessions.exportSession(session.id);
    if (!exported) {
      await say(inbound, 'No he podido leer esa conversación.', { quote: true });
      return;
    }
    const payload = { exportado: new Date().toISOString(), chat: thread.key, ...exported };
    const bytes = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
    try {
      await telegram.sendDocumentBytes(
        Number(inbound.chatId),
        bytes,
        `conversacion-${session.id.slice(0, 8)}.json`,
        `Aquí tienes la conversación «${session.title}».`,
      );
    } catch (err) {
      log.warn('session export send failed', { err });
      await say(inbound, fileFallbackText(bytes.toString('utf8')), { quote: true });
    }
  };
  /** Perfil v2: hechos estructurados y por propietario, con export y borrado. */
  const cmdPerfil = async (inbound: Inbound, args: string): Promise<void> => {
    const [subRaw, ...rest] = args.trim().split(/\s+/).filter(Boolean);
    const sub = (subRaw ?? '').toLowerCase();
    const restText = rest.join(' ').trim();
    // El perfil es del dueño: listar, guardar, olvidar o exportar solo desde su
    // chat privado. Antes cualquier usuario autorizado, o un grupo, lo leía y editaba.
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'El perfil solo está disponible en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const owner = (await vaultGet('telegram:ownerId').catch(() => null)) ?? 'local';
    const profile = new OwnerProfile(join(paths.state, 'profile', `${owner}.json`), {
      espejo: join(paths.memoria, ESPEJO_PERFIL),
    });
    if (!sub || sub === 'listar' || sub === 'lista') {
      const facts = profile.load().filter((f) => !f.supersededBy);
      await say(
        inbound,
        facts.length
          ? `Perfil (${facts.length}):\n${facts
              .map((f) => `- [${f.id}] (${f.updatedAt.slice(0, 10)}) ${f.text}`)
              .join('\n')}`
          : 'Aún no sé nada de ti. Cuéntame lo que quieras que recuerde.',
        { quote: true },
      );
      return;
    }
    if (sub === 'guardar' || sub === 'add') {
      if (!restText) {
        preguntas.ask(chatKey(inbound), 'perfil', { prefix: 'guardar ' });
        await say(inbound, '¿Qué quieres que recuerde de ti?', {
          quote: true,
        });
        return;
      }
      try {
        profile.add(restText, { source: 'user' });
        await say(inbound, 'Guardado en tu perfil.', { quote: true });
      } catch (err) {
        await say(inbound, ownerFailNote('perfil', err), { quote: true });
      }
      return;
    }
    if (sub === 'buscar' || sub === 'search') {
      const hits = profile.search(restText);
      await say(
        inbound,
        hits.length
          ? hits.map((f) => `- [${f.id}] ${f.text}`).join('\n')
          : 'No hay nada en tu perfil que coincida.',
        { quote: true },
      );
      return;
    }
    if (sub === 'olvidar' || sub === 'forget') {
      if (!restText) {
        preguntas.ask(chatKey(inbound), 'perfil', { prefix: 'olvidar ' });
        await say(inbound, '¿Qué quieres que olvide?', { quote: true });
        return;
      }
      const removed = profile.forget(restText);
      await say(inbound, `Borrado del perfil: ${removed}.`, { quote: true });
      return;
    }
    if (sub === 'migrar') {
      const legacy = snapshot ? snapshot.load() : '';
      const migrated = profile.migrateFromLegacy(legacy);
      await say(inbound, profileMigratedText(migrated), { quote: true });
      return;
    }
    if (sub === 'exportar' || sub === 'export') {
      const bytes = Buffer.from(profile.export(), 'utf8');
      try {
        await telegram.sendDocumentBytes(
          Number(inbound.chatId),
          bytes,
          'perfil.json',
          'Perfil estructurado (v2)',
        );
      } catch {
        await say(inbound, fileFallbackText(bytes.toString('utf8')), { quote: true });
      }
      return;
    }
    await say(
      inbound,
      'No te he pillado. ¿Quieres ver lo que sé de ti, guardar algo nuevo u olvidar algo?',
      { quote: true },
    );
  };

  /** Importar una skill desde una URL (SKILL.md) con validación y saneado. */
  /** /calendario add <fecha> | <titulo>: escribe un evento en el ICS local. */
  const cmdCalendario = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    // «📲 .ics (iPhone)» de un evento recién apuntado: ESE evento en un fichero, sin Google.
    const icsArg = /^ics\s+(\S+)$/i.exec(args.trim());
    if (icsArg) {
      const { eventoLocalIcs } = await import('./agenda/ics-iphone.js');
      let cal = '';
      try {
        cal = await readFile(join(paths.state, 'calendar', 'local.ics'), 'utf8');
      } catch {
        cal = '';
      }
      const ev = eventoLocalIcs(cal, icsArg[1] ?? '');
      if (!ev) {
        await say(inbound, 'Ese evento ya no está en tu calendario.', { quote: true });
        return;
      }
      const sent =
        inbound.channel === 'telegram'
          ? await telegram
              .sendDocumentBytes(
                Number(inbound.chatId),
                Buffer.from(ev.ics, 'utf8'),
                ev.nombre,
                `📲 «${ev.titulo}»: ábrelo en el iPhone y toca «Añadir».`,
                inbound.threadId,
              )
              .then(() => true)
              .catch((err: unknown) => {
                log.warn('calendario: .ics no enviado', { err: String(err) });
                return false;
              })
          : false;
      if (!sent)
        await say(inbound, 'No he podido mandarte el .ics. Prueba otra vez en un rato.', {
          quote: true,
        });
      return;
    }
    // «confirmado …»: la respuesta «sí» a apuntar una fecha que ya pasó.
    const confirmed = /^confirmado\s/i.test(args.trim());
    const m = /^(?:add|anadir|añadir|confirmado)\s+(.+?)\s*\|\s*(.+)$/i.exec(args.trim());
    // Dicho normal («mañana a las 18:00 dentista»); el formato con barra sigue valiendo.
    // «mañana de 10 a 12 curso»: un tramo, con hora de acabar.
    const tramo = m ? null : parseTramoCalendario(args);
    const natural = m ? null : (tramo ?? parseFechaCalendarioDicha(args));
    if (!m && !natural) {
      // La respuesta normal completa el /calendario (Nico, 1 nov).
      preguntas.ask(chatKey(inbound), 'calendario', {
        answer: (t) =>
          parseTramoCalendario(t) || parseFechaCalendarioDicha(t) ? `add ${t}` : null,
      });
      await say(
        inbound,
        args.trim()
          ? 'No he pillado la fecha o la hora. Dímelo de otra forma, por ejemplo «el 2 de noviembre a las 18:00 dentista».'
          : '¿Qué apunto y cuándo? Dímelo normal, por ejemplo «mañana a las 18:00 dentista» o «el viernes a las 10 revisión del coche».',
        { quote: true },
      );
      return;
    }
    const start = natural ? natural.start : new Date((m?.[1] ?? '').trim());
    const title = natural ? natural.title : (m?.[2] ?? '').trim();
    if (Number.isNaN(start.getTime()) || !title) {
      await say(
        inbound,
        'No entiendo esa fecha. Dímela de otra forma, por ejemplo «el 2 de noviembre a las 18:00».',
        { quote: true },
      );
      return;
    }
    const pasado = confirmed ? null : preguntaFechaPasada(start, new Date());
    if (pasado) {
      preguntas.ask(chatKey(inbound), 'calendario', {
        answer: (t) => respuestaCalendarioPasado(t, start, title),
      });
      await say(inbound, pasado, { quote: true });
      return;
    }
    const file = join(paths.state, 'calendar', 'local.ics');
    const end = tramo?.end;
    await appendEvent(file, end ? { title, start, end } : { title, start });
    // Este calendario vive en el PC: «📲 .ics (iPhone)» se lo lleva al móvil sin Google.
    const icsBtn = commandButton(
      '📲 .ics (iPhone)',
      'calendario',
      localUidHash(title, start),
      'ics',
    );
    await say(inbound, confirmacionCalendario(title, start, new Date(), undefined, end), {
      quote: true,
      ...(icsBtn ? { buttons: [icsBtn] } : {}),
    });
  };
  const cmdSkillsImport = async (inbound: Inbound, args: string): Promise<void> => {
    const url = args.trim();
    if (!url) {
      await say(inbound, '¿Cuál instalo? Pásame el enlace a su SKILL.md.', { quote: true });
      return;
    }
    try {
      const md = await fetchSkillMarkdown(url);
      const meta = await installSkill(md, async (text, m) => {
        skills.save(importedSkillDraft(text, m, url, skills.read(m.id)));
      });
      await say(inbound, `Hecho, ya tengo la skill «${meta.name}».`, { quote: true });
    } catch (err) {
      await say(inbound, ownerFailNote('skill', err), { quote: true });
    }
  };
  const cmdSkillsSearch = async (inbound: Inbound, args: string): Promise<void> => {
    const pick = (hits: readonly SkillIndexEntry[]) =>
      preguntas.ask(chatKey(inbound), 'skills', { answer: (t) => skillPickAnswer(hits, t) });
    const reply = await skillsSearchReply(args, process.env.PA_SKILLS_INDEX_URL, undefined, pick);
    await say(inbound, reply, { quote: true });
  };
  const cmdSkillsCatalog = async (inbound: Inbound): Promise<void> => {
    const pick = (hits: readonly SkillIndexEntry[]) =>
      preguntas.ask(chatKey(inbound), 'skills', { answer: (t) => skillPickAnswer(hits, t) });
    const reply = await skillsCatalogReply(
      skills.list(),
      process.env.PA_SKILLS_CATALOG_URL,
      undefined,
      pick,
    );
    await say(inbound, reply, { quote: true });
  };
  const cmdVoice = async (inbound: Inbound, args: string): Promise<void> => {
    const want = args.trim().toLowerCase();
    const current = voiceOn.get(inbound.chatId) ?? voiceDefault;
    const next = want === 'on' ? true : want === 'off' ? false : !current;
    voiceOn.set(inbound.chatId, next);
    await say(
      inbound,
      next
        ? 'Te contesto con voz cuando me hables por voz (por defecto, solo texto).'
        : 'Te contesto solo con texto.',
      { quote: true },
    );
  };

  /** /steer <instrucción>: corrige lo que está haciendo ahora mismo sin pararlo. */
  const cmdSteer = async (inbound: Inbound, args: string): Promise<void> => {
    const r = steerChat(threads.values(), chatKey(inbound), args);
    const text = r.error
      ? r.error
      : r.sent === 0
        ? 'No hay nada en marcha ahora mismo. Escríbemelo como un mensaje normal.'
        : 'Anotado: lo leerá si aún le quedan pasos; si ya está terminando, repítemelo como mensaje normal.';
    await say(inbound, text, { quote: true });
  };

  /**
   * /btw <pregunta>: pregunta rápida al margen. Se contesta al momento, sin herramientas,
   * sin esperar ni parar el turno en marcha y sin entrar en su historial (src/btw.ts).
   */
  const cmdBtw = async (inbound: Inbound, args: string): Promise<void> => {
    const question = args.trim();
    if (!question) {
      await say(inbound, BTW_USAGE, { quote: true });
      return;
    }
    const chatKey_ = chatKey(inbound);
    const mine = [...threads.values()].filter((t) => t.chatKey === chatKey_);
    const busy = mine.find((t) => t.active);
    const context = busy ?? mine.find((t) => t.name === 'main') ?? mine[0];
    const reply = await answerBtw(question, {
      llm: await researchLlm(),
      messages: context?.agent.messages ?? [],
      busy: Boolean(busy),
      timeZone: localTimeZone(),
    });
    await say(inbound, reply, { quote: true });
  };

  /** /compra [cosas|limpiar|vaciar]: la lista de la compra con un botón por cosa para tachar. */
  const cmdCompra = async (inbound: Inbound, args: string): Promise<void> => {
    const store = new CompraStore(join(paths.state, 'lista-compra.json'), chatKey(inbound));
    const a = args.trim();
    // «/compra receta <enlace o texto>»: los ingredientes a la lista (idea de Muse).
    const receta = /^receta\b[:\s]*/i.exec(a);
    if (receta) {
      const view = await recetaACompra(store, a.slice(receta[0].length), (url) =>
        fetchPage(url, { format: 'html', maxChars: 3_000_000, timeoutMs: 30_000 }).then(
          (p) => p.text,
        ),
      );
      await say(inbound, view.text, { quote: true, buttons: view.buttons });
      return;
    }
    const intent = !a
      ? ({ kind: 'show' } as const)
      : /^(?:limpiar|limpia|tachados)$/i.test(a)
        ? ({ kind: 'clearDone' } as const)
        : /^(?:texto|copiar|compartir)$/i.test(a)
          ? ({ kind: 'text' } as const)
          : /^(?:vaciar|vacia|vacía|borrar)$/i.test(a)
            ? ({ kind: 'clearAll' } as const)
            : ({ kind: 'add', items: itemsFromText(a) } as const);
    const view = runCompraIntent(store, intent);
    await say(inbound, view.text, { quote: true, buttons: view.buttons });
  };

  /** El botón «⏹ Pararlo» del aviso de cola para la tarea en marcha de este hilo. */
  const busyStopButtons = (thread: Thread) => {
    const token = busyStopToken(thread);
    const button = token ? commandButton(BUSY_STOP_LABEL, 'stop', token) : undefined;
    return button ? [button] : undefined;
  };

  /** «⏹ Pararlo» del aviso de cola: corta solo esa tarea; lo que esperaba va después. */
  const cmdStopBusy = async (inbound: Inbound, token: string): Promise<void> => {
    const thread = busyThreadForToken(threads.values(), chatKey(inbound), token);
    if (!thread) {
      await say(inbound, BUSY_STOP_GONE, { quote: true });
      return;
    }
    thread.busyStopped = thread.activeSince;
    thread.agent.abort('external');
    backgroundDelegates.abortThread(thread.key);
    log.info('busy stop requested', { chatId: inbound.chatId });
    await say(inbound, BUSY_STOPPED, { quote: true });
  };

  const cmdStop = async (inbound: Inbound): Promise<void> => {
    const chatKey_ = chatKey(inbound);
    const mine = [...threads.values()].filter((t) => t.chatKey === chatKey_);
    let wasActive = 0;
    for (const thread of mine) {
      if (thread.active) wasActive++;
      thread.generation++;
      closeMessageBatch(thread);
      thread.agent.abort('external');
      backgroundDelegates.abortThread(thread.key);
    }
    telegram.cancelForChat(inbound.chatId);
    {
      const stopAt = Date.now();
      setTimeout(() => {
        const freed = releaseBusyOpenedBefore(stopAt, chatKey_);
        if (freed > 0) log.warn('/stop: ocupada pegada liberada', { freed });
      }, 5000).unref();
    }
    // Lo que un especialista preguntó en el panel tampoco puede concederse ya.
    denySpecialistAsksForChat(approvals, inbound.chatId);
    // A live view keeps sending frames after the user asked to stop, and its photo
    // would arrive after "Detenido." - exactly the class of ghost output /stop exists
    // to prevent. The same goes for an in-flight recording.
    stopLiveView(inbound.chatId);
    for (const thread of mine) thread.gate.clearSession(thread.key);
    // Notas de voz en el altavoz (/altavoz): la que suena se corta y la cola se vacía.
    // La respuesta que el PC dice en voz alta en la conversación por voz de este chat.
    const notes =
      altavozPlayer.clear(chatKey_) +
      stopSpokenReply({
        chatKey: chatKey_,
        sessionChatKey,
        speech: activeSpeech,
        playback: sessionPlayback,
      }) +
      stopBriefingVoice(inbound.chatId);
    log.info('stop requested', {
      chatId: inbound.chatId,
      wasActive,
      threads: mine.length,
      notes,
    });
    await say(inbound, stopReplyText(wasActive, notes), { quote: true });
  };

  /**
   * A live view: one photo in the chat, refreshed in place every few seconds.
   *
   * Deliberately one editable message rather than a stream of photos. A stream hits
   * Telegram's documented one-message-per-second ceiling at the first frame and then
   * leaves every frame in the chat forever; editing a single message feels more like
   * watching, leaves the conversation readable afterwards, and is well inside the
   * documented limits. This is the closest thing to a live feed the Bot API allows -
   * there is no streaming primitive a bot can use.
   */
  const startLiveView = async (
    inbound: Inbound,
    source: 'screen' | 'camera',
    intervalMs: number,
    maxMs: number,
    opts: { announce?: boolean } = {},
  ): Promise<string> => {
    const chatId = inbound.chatId;
    const announce = opts.announce !== false;
    const caption = liveCaption(source);

    if (liveViews.has(chatId)) {
      // A second request must not silently replace the first view: two loops writing
      // to two different messages both look like a broken feed.
      const note = LIVE_BUSY_TEXT;
      if (announce) await say(inbound, note, { quote: true });
      return note;
    }
    const capture = async (): Promise<Buffer> =>
      source === 'camera'
        ? (await captureCameraFrame({ maxEdge: config.screenshotMaxEdge })).image
        : (await screen.screenshot()).image;

    let first: Buffer;
    try {
      first = await capture();
    } catch (err) {
      const note = ownerFailNote('directo', err);
      if (announce) await say(inbound, note, { quote: true });
      return note;
    }
    const id = await telegram.sendPhotoBytes(Number(chatId), first, inbound.threadId);
    if (!id) {
      const note = 'No he podido abrir la vista en directo.';
      if (announce) await say(inbound, note, { quote: true });
      return note;
    }
    if (announce) await say(inbound, caption, { quote: true });

    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > maxMs) {
        stopLiveView(chatId);
        void say(inbound, 'La vista en directo ha terminado.', { quote: true });
        return;
      }
      void capture()
        .then((bytes) => telegram.editPhoto(chatId, id, bytes))
        .catch((err: unknown) => {
          // One missed frame is not worth stopping for: the next tick retries, and only
          // a sustained failure is worth telling the user about.
          log.debug('live view frame failed', { err });
        });
    }, intervalMs);
    timer.unref();
    liveViews.set(chatId, { timer, messageId: id });
    return caption;
  };

  /** «para» mientras hay una vista en directo en el chat: la para sin pasar por el modelo. */
  const stopLiveByWords = async (inbound: Inbound): Promise<boolean> => {
    if (!liveViews.has(inbound.chatId) || !liveStopAnswer(inbound.text)) return false;
    stopLiveView(inbound.chatId);
    await say(inbound, LIVE_STOPPED_TEXT, { quote: true });
    return true;
  };

  const stopLiveView = (chatId: string): void => {
    const job = liveViews.get(chatId);
    if (!job) return;
    clearInterval(job.timer);
    liveViews.delete(chatId);
    log.info('live view stopped', { chatId });
  };

  /**
   * Live views started from a tool call.
   *
   * `announce: false` because the model is about to tell the user in its own reply;
   * a second Telegram message saying the same thing arrives before the answer and
   * reads as the agent talking over itself.
   */
  const startLiveViewFromThread = async (
    thread: Thread,
    source: 'screen' | 'camera',
    intervalMs: number,
  ): Promise<string> =>
    startLiveView(inboundFor(thread), source, intervalMs, 15 * 60 * 1000, { announce: false });

  const stopLiveViewFromThread = async (thread: Thread): Promise<string> => {
    const chatId = inboundFor(thread).chatId;
    if (!liveViews.has(chatId)) return 'No hay ninguna vista en directo activa.';
    stopLiveView(chatId);
    return 'Vista en directo detenida.';
  };

  const cmdCamera = async (inbound: Inbound, args: string): Promise<void> => {
    const parts = args.trim().split(/\s+/).filter(Boolean);
    const sub = parts[0] ?? '';
    if (sub === 'off' || sub === 'stop') {
      stopLiveView(inbound.chatId);
      await say(inbound, 'Camara apagada.', { quote: true });
      return;
    }
    if (sub === 'on' || sub === 'live') {
      const interval = Math.max(2, Math.min(30, Number(parts[1]) || 5));
      await startLiveView(inbound, 'camera', interval * 1000, 15 * 60 * 1000);
      return;
    }
    if (sub === 'clip' || sub === 'video') {
      const seconds = Math.max(1, Math.min(60, Number(parts[1]) || 10));
      await say(inbound, `Grabando ${seconds}s de cámara...`, { quote: true });
      const rec = await recordCamera({ seconds, fps: 10, maxEdge: config.screenshotMaxEdge });
      const bytes = consumeRecording(rec.file);
      await telegram.sendVideo(Number(inbound.chatId), bytes, seconds, 'Camara', inbound.threadId);
      return;
    }
    // Camera with the microphone attached. One ffmpeg with two inputs, because two
    // recordings stitched afterwards put the audio behind the video by however long
    // the second spawn took, and the drift is instantly visible on anything with a
    // voice in it.
    if (sub === 'av' || sub === 'voz' || sub === 'convoz') {
      const seconds = Math.max(1, Math.min(60, Number(parts[1]) || 10));
      await say(inbound, `Grabando ${seconds}s de cámara con tu voz...`, { quote: true });
      try {
        const rec = await recordCameraWithMic({
          seconds,
          fps: 10,
          maxEdge: config.screenshotMaxEdge,
        });
        const bytes = consumeRecording(rec.file);
        await telegram.sendVideo(
          Number(inbound.chatId),
          bytes,
          seconds,
          'Camara y voz',
          inbound.threadId,
        );
      } catch (err) {
        await say(inbound, ownerFailNote('camaraMicro', err), { quote: true });
      }
      return;
    }
    await telegram.action(inbound.chatId, 'upload_photo');
    try {
      const shot = await captureCameraFrame({ maxEdge: config.screenshotMaxEdge });
      const ok = await telegram
        .sendPhotoBytes(Number(inbound.chatId), shot.image, inbound.threadId, {
          width: shot.width,
          height: shot.height,
        })
        .then(() => true)
        .catch((err: unknown) => {
          log.warn('camera frame send failed', { err });
          return false;
        });
      await say(
        inbound,
        ok ? 'Esto veo por la cámara ahora mismo.' : 'No he podido enviar la foto.',
        {
          quote: true,
        },
      );
    } catch (err) {
      await say(inbound, failedReply('No he podido usar la cámara', err), { quote: true });
    }
  };

  const cmdMic = async (inbound: Inbound, args: string): Promise<void> => {
    const seconds = Math.max(1, Math.min(60, Number(args.trim().split(/\s+/)[0]) || 10));
    await say(inbound, `Escuchando ${seconds}s por el micrófono...`, { quote: true });
    try {
      // Through withMicrophone: the wake listener holds the capture device open, and
      // two recorders fighting over one microphone is a failure that looks like
      // "your microphone is broken".
      await withMicrophone(async () => {
        const rec = await recordMicrophone({ seconds });
        const bytes = consumeRecording(rec.file);
        await telegram.action(inbound.chatId, 'upload_voice');
        await telegram.sendVoiceBytes(Number(inbound.chatId), bytes, inbound.threadId, rec.seconds);
      });
    } catch (err) {
      await say(inbound, failedReply('No he podido grabar el micrófono', err), { quote: true });
    }
  };

  /**
   * Play an audio the user sent us, out of the PC speakers.
   *
   * The volume is a parameter because "let me hear it" and "let me hear it at full
   * blast" are different requests and the difference is one number. The default is
   * full volume: when someone sends an audio to their own PC from their phone, the
   * reason is usually that they are not at the keyboard and want it loud enough to
   * hear from wherever they are.
   */
  const cmdPlay = async (inbound: Inbound, args: string): Promise<void> => {
    const first = args.trim().split(/\s+/)[0] ?? '';
    const volume = first ? Math.max(0, Math.min(100, Number(first) || 100)) : 100;
    const key = chatKey(inbound);

    // The audio on this message if there is one, then the audio on the message the
    // user replied to, then the last audio they sent in this chat. That order is the
    // whole fix for "I send an audio, then type /play": the handle has to survive the
    // turn, and Telegram's file_id does, as long as something remembers it.
    const target = recall.resolve(key, {
      own: inbound.audioFileId ? inbound.messageId : undefined,
      replyTo: inbound.replyToMessageId,
    });

    if (!target) {
      await say(
        inbound,
        'No tengo ningún audio tuyo guardado. Mandame uno y te lo suelto; también puedo ' +
          'usar el último que me mandaste en cuanto llegue.',
        { quote: true },
      );
      return;
    }

    await say(inbound, `Descargando y preparando el audio (volumen ${volume})...`, { quote: true });
    let playable: string | null = null;
    try {
      const bytes =
        recall.read(key, target.messageId) ??
        (await telegram.downloadFile(target.fileId, 25_000_000));
      if (!bytes) throw new Error('no he podido descargar el audio de Telegram');
      recall.retain(key, target.messageId, bytes);
      playable = await toPlayableAudio(bytes, target.mimeType);
      // The speakers are the wake microphone's other half.
      currentWake()?.suppress(PLAYBACK_SUPPRESS_MS);
      const res = await playAudioFile(playable, { volume });
      currentWake()?.suppress(WAKE_TAIL_MS);
      await say(
        inbound,
        res.ok
          ? `El reproductor completó ${res.seconds}s al volumen ${res.volumeSet}%. No puedo confirmar que se haya oído en la habitación. ` +
              playbackRestoreText(res)
          : `No he podido reproducirlo: ${res.detail}. ${playbackRestoreText(res)}`,
        { quote: true },
      );
    } catch (err) {
      await say(inbound, failedReply('No he podido reproducir el audio', err), { quote: true });
    } finally {
      if (playable) rmSync(playable, { force: true });
      currentWake()?.suppress(WAKE_TAIL_MS);
    }
  };

  const cmdStatus = async (inbound: Inbound, args: string): Promise<void> => {
    const want = args.trim().toLowerCase();
    const current = statusOn.get(inbound.chatId) !== false;
    const next = want === 'on' ? true : want === 'off' ? false : !current;
    statusOn.set(inbound.chatId, next);
    await say(
      inbound,
      next
        ? 'Te voy contando como voy mientras trabajo.'
        : 'Te aviso solo al final, sin avisos por el camino.',
      { quote: true },
    );
  };

  /** /help [2|más|palabra]: la ayuda por páginas, o los comandos que hablan de algo. */
  const cmdHelp = async (inbound: Inbound, args = ''): Promise<void> => {
    await say(inbound, helpReply(args, { bold: true }), { quote: true, format: 'marks' });
  };

  /** /conexiones (panel y botones): cmdConexiones usa este mismo registro, que ya se creó arriba. */
  const cmdConexiones = async (inbound: Inbound, args = ''): Promise<void> => {
    const view = await atenderConexiones({
      owner: isOwnerDm(inbound, vigilanteOwnerId),
      registro: conexiones,
      data: foldAccents(args.trim().toLowerCase()) === 'historial' ? CB_HISTORIAL : undefined,
    });
    await say(inbound, view.text, { quote: true, buttons: view.buttons });
  };

  /** /funciones [área]: lo que sé hacer por áreas; el dueño en privado lo ve todo. */
  const cmdFunciones = async (inbound: Inbound, args: string): Promise<void> => {
    const view = { owner: isOwnerDm(inbound, vigilanteOwnerId) };
    // «/funciones uso» y «/funciones archivar [sí]»: lo que más usas y lo que no (dueño).
    const [sub = '', ...restWords] = args.trim().split(/\s+/);
    const subFold = foldAccents(sub.toLowerCase());
    // «/funciones fijar <nombre>» / «/funciones soltar <nombre>»: nunca se archiva (Hermes lock).
    const pin = view.owner ? pinSubcommand(subFold) : null;
    if (pin !== null) {
      const text = fijarText(skills.list(), restWords.join(' '), pin, (id, p) =>
        skills.setPinned(id, p),
      );
      await say(inbound, text, { quote: true });
      return;
    }
    if (view.owner && (subFold === 'uso' || subFold === 'usos' || subFold === 'archivar')) {
      const now = Date.now();
      if (subFold === 'archivar') {
        const text = archivarText(
          skills.list(),
          skillUsage.all(),
          now,
          isArchiveConfirm(restWords.join(' ')),
          (id) => skills.setDisabled(id, true),
        );
        await say(inbound, text, { quote: true });
        return;
      }
      let lines: Parameters<typeof toolUseCounts>[0] = [];
      try {
        const { readCallAudit } = await import('./audit/query.js');
        lines = readCallAudit();
      } catch (err) {
        log.warn('funciones uso: auditoría ilegible', { err: String(err) });
      }
      const text = usoText({
        tools: toolUseCounts(lines, now - USO_VENTANA_MS),
        toolText: (tool) => TOOL_ABILITIES[tool]?.text ?? null,
        skills: skills.list(),
        skillUse: skillUsage.all(),
        now,
      });
      await say(inbound, text, { quote: true });
      return;
    }
    const area = findArea(args);
    await say(inbound, funcionesText(view, args), {
      quote: true,
      buttons: funcionesButtons(view, args.trim() ? area?.id : undefined),
    });
  };

  /** /expertos [tema]: tus temas de apuntes con sus archivos, y cómo usarlos. Solo el dueño. */
  const cmdExpertos = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Los apuntes por tema solo se ven en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    await baseExpertos.reindexar(true).catch((err: unknown) => {
      log.warn('expertos: reindexado fallido', { err: String(err) });
    });
    const tema = args.trim() ? baseExpertos.resolver(args) : null;
    if (tema) {
      const files = baseExpertos.archivos(tema);
      const ins = baseExpertos.instrucciones(tema);
      await say(
        inbound,
        [
          `📚 ${tema}: ${files.length} ${files.length === 1 ? 'archivo' : 'archivos'}`,
          ...files.map(
            (f) =>
              `• ${f.archivo}${f.motivo ? ` — sin leer: ${f.motivo}` : ` (${f.trozos} fragmentos)`}`,
          ),
          ins ? `Instrucciones: ${ins}` : '',
          `Carpeta: ${baseExpertos.carpeta(tema)}`,
        ]
          .filter(Boolean)
          .join('\n'),
        { quote: true },
      );
      return;
    }
    await say(
      inbound,
      [
        '📚 Tus apuntes por tema',
        textoTemas(baseExpertos),
        '',
        'Cómo se usa:',
        '• Manda un PDF, Word o foto con el pie «añade esto a derecho» (crea el tema si no existe).',
        '• O suelta los archivos en la carpeta del tema.',
        '• Pregunta normal, «según mis apuntes de derecho…» o «/experto derecho ¿…?»: respondo con tus apuntes y cito archivo y página.',
        '• «Para derecho, cita artículos del derecho español»: instrucciones del tema.',
      ].join('\n'),
      { quote: true },
    );
  };

  const cmdStart = async (inbound: Inbound): Promise<void> => {
    const chatKey = `${inbound.channel}:${inbound.chatId}:${inbound.threadId ?? ''}`;
    if (!startWelcomeDue(chatKey, Date.now(), inbound.sentAt)) return;
    await say(inbound, startText(inbound.displayName), { quote: true });
  };

  /**
   * One turn: prepare inputs (photo, voice), run, answer.
   *
   * Voice is transcribed here rather than in the adapter because the first
   * transcription has to load the model from disk, which takes seconds. Doing it in
   * the message handler would block every other conversation behind that load.
   */
  /**
   * Run any thread work through the thread's tail.
   *
   * A `PersonalAgent` cannot run two turns at once (pi rejects "already
   * processing"), and the fields a run owns (`#externalAbort`,
   * `#runToolCallCeiling`, the tool-call memo) are shared. Messages already queue
   * here; routines, wake-word turns and `/learn end` used to call the agent
   * directly, so a routine firing during a live turn could collide. Everything
   * that touches the thread's agent goes through this now.
   */
  const enqueue = <T>(thread: Thread, task: () => Promise<T>): Promise<T> => {
    const next = thread.tail.then(task);
    thread.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const runTurnInner = async (
    thread: Thread,
    inbound: Inbound,
    text: string,
    opts: {
      images?: Inbound['images'];
      spoken?: (text: string) => Promise<void>;
      /** Otro destino (el panel): nada del turno sale por Telegram, todo va aquí. */
      out?: TurnOutput;
      /** Turno del chat del panel (loopback + token): lo escribe el dueño, puede enseñar reglas. */
      panel?: boolean;
      /**
       * El texto NO es del dueño (p. ej. el resultado de un `delegate` en segundo plano):
       * el turno va marcado como contenido de fuera y no enseña reglas.
       */
      external?: string;
      /** Reintento automático número N (0 = el primero) del último mensaje que falló por la red. */
      autoRetry?: number;
    },
  ): Promise<void> => {
    const generation = thread.generation;
    const out = opts.out;
    // Un mensaje nuevo del dueño (o /reintentar) manda: el reintento pendiente sobra.
    if (opts.autoRetry === undefined && !opts.external) autoRetries.cancel(thread.key);
    /** Lo que el turno diría aparte: por Telegram, o al panel si el turno es suyo. */
    const tell: typeof say = async (to, text, o) => {
      if (!out) return say(to, text, o);
      out.note(text);
      return null;
    };
    thread.active = true;
    thread.activeSince = Date.now();
    const turnSince = thread.activeSince;
    turnWatchdog.begin(thread.key, Date.now());
    // Which message this turn is answering, so a tool that sends something back can
    // quote it. Replaced per turn, because one thread serves many messages.
    threadInbound.set(thread.key, inbound);
    threadOutputs.bind(thread.key, out);
    // Taint gate (F2): a new message from the owner starts clean; what the
    // previous turn read from outside no longer blocks standing approvals.
    thread.gate.clearTaint(thread.key);
    // F10: un turno que entra por correo es contenido externo: lo que no sea lectura pregunta.
    // También privado: el cuerpo del correo es de tu buzón y entra sin herramienta.
    if (inbound.channel === EMAIL_CHANNEL) taintEmailTurn(thread.gate, thread.key, inbound.text);
    if (opts.external) {
      thread.gate.markTainted(thread.key, opts.external);
      thread.gate.recordExternalText(thread.key, text);
    }
    let lastSummary: string | null = null;
    // One episodic session per turn, closed in the finally below even when the
    // turn was cancelled or failed: a turn that produced no answer still
    // happened, and /buscar must be able to find it.
    let sessionId = '';
    safeRemember(() => {
      sessionId = sessions.begin(thread.key, sliceSafe(inbound.text, 80));
      // Las palabras del usuario también se guardan (acotadas): sin ellas /buscar
      // y la acción `history` no pueden recordar lo que se PIDIÓ, solo la respuesta.
      if (sessionId) sessions.addTurn(sessionId, 'user', sliceSafe(inbound.text, 4000));
    });
    /** Kept for the session summary the finally writes. */
    let result: AgentRunResult | null = null;
    /** Tool names in call order; two or more in a row is an observed sequence. */
    const toolNames: string[] = [];
    const startedAt = Date.now();
    const milestones = new ProgressMilestones();
    let finished = false;
    /** The progress notes this turn sent, so they can be taken out of the chat at the end. */
    const progressIds: string[] = [];
    /** La nota de progreso del turno: se publica una vez y después se edita. */
    const liveProgress = new LiveNote({
      send: (text) =>
        telegram.send({
          channel: 'telegram',
          account: telegram.account,
          chatId: inbound.chatId,
          text,
        }),
      edit: (id, text) => telegram.editMessageText(inbound.chatId, id, text),
    });

    /**
     * A capture the user asked for is sent by the channel, not by the model.
     *
     * This used to be a rule in the system prompt, and it failed the same way every
     * time: the model read "pass me a screenshot when you have it", decided it had
     * something to do first, and the reply arrived with no picture and an excuse. A
     * prompt rule is a request; this is the thing itself happening.
     *
     * So the daemon takes the picture and puts it in the chat before the turn even
     * starts. The model can also send another one later (there is a `send` flag on the
     * screenshot actions) but it can no longer forget the first one, and the user gets
     * to see the machine while the agent is still working on it.
     */
    if (!out && wantsScreenshot(inbound.text)) {
      if (wantsTvScreenshot(inbound.text)) {
        // «enséñame la pantalla de la tele» (o «ponme un vídeo»): la captura es de la
        // TELE por SSAP, no del escritorio del PC.
        void cmdScreenTv(inbound).catch((err: unknown) => {
          log.warn('auto tv screenshot failed', { err });
        });
      } else {
        void sendScreenShot(inbound, 'Así está el PC ahora mismo.', thread.key).catch(
          (err: unknown) => {
            log.warn('auto screenshot failed', { err });
          },
        );
      }
    }

    // Telegram expires the typing indicator after ~5s, so it is refreshed while a run
    // is alive. It says "working" without inventing a progress report.
    // Al momento, no a los 4 s: el primer tic del intervalo llegaba tarde.
    if (!out) void telegram.action(inbound.chatId, 'typing');
    const typing = setInterval(() => {
      if (finished || out) return;
      void telegram.action(inbound.chatId, 'typing');
    }, 4000);
    typing.unref();
    // Acuse con la tarea («Miro tu correo, dame un momento») si el turno tarda; es
    // la primera versión de la nota de progreso, que se edita y se borra al final.
    const turnAck = new TurnAck({
      show: (text) =>
        liveProgress.show(text).then(() => {
          if (liveProgress.id && !progressIds.includes(liveProgress.id))
            progressIds.push(liveProgress.id);
        }),
      enabled: () =>
        !finished && !out && statusOn.get(inbound.chatId) !== false && receipt.id === null,
    });
    // Si algo falla a mitad, una línea honesta en la misma nota: qué y qué prueba ahora.
    const setbacks = new TurnSetbacks({
      show: (text) =>
        liveProgress.show(text).then(() => {
          if (liveProgress.id && !progressIds.includes(liveProgress.id))
            progressIds.push(liveProgress.id);
        }),
      enabled: () => !finished && !out && statusOn.get(inbound.chatId) !== false,
    });

    const status = setInterval(() => {
      if (finished || out) return;
      turnAck.tick(Date.now() - startedAt, toolNames);
      // The progress note is opt-out per chat: some people want to be told how it is
      // going while it works, others want one message at the end and nothing between.
      if (statusOn.get(inbound.chatId) === false) return;
      const now = Date.now();
      // Solo en hitos: a partir del minuto y cuando cambia el paso (o cada 3 min).
      if (milestones.due(now - startedAt, now, lastSummary)) {
        milestones.shown(now, lastSummary);
        // Varied and short. A progress note that says the same three words every
        // time reads as an automated nag; this is the same information in the
        // voice of someone checking in. UNA sola nota por turno, editada: antes cada
        // 45 s salía un mensaje nuevo (y una notificación en el móvil).
        const hadNote = liveProgress.id !== null;
        void liveProgress
          .show(
            progressNote({
              elapsedMs: now - startedAt,
              summary: lastSummary,
              toolCalls: toolNames.length,
            }),
          )
          .then(() => {
            if (!hadNote && liveProgress.id) progressIds.push(liveProgress.id);
          });
      }
    }, 5000);
    status.unref();

    // Acuse inmediato de voz/foto/documento («🎙️ Transcribiendo…»), editado al
    // terminar. Respeta /estado off: quien no quiere notas de progreso tampoco este.
    const receipt = new InboundReceipt({
      send: (text) =>
        telegram.send({
          channel: 'telegram',
          account: telegram.account,
          chatId: inbound.chatId,
          threadId: inbound.threadId,
          replyToMessageId: inbound.messageId,
          text,
        }),
      edit: (id, text) => telegram.editMessageText(inbound.chatId, id, text),
    });
    const kind = receiptKind(inbound);
    if (kind && receiptStartsFor(kind) && statusOn.get(inbound.chatId) !== false) {
      await receipt.start(receiptStartText(kind, inbound));
    }
    /** Acuse de foto/documento: ya leído, y se borra con las notas de progreso. */
    const settleFileReceipt = async (): Promise<void> => {
      if (!receipt.id || kind === 'voice') return;
      await receipt.update(RECEIPT_READ_TEXT);
      progressIds.push(receipt.id);
    };

    // Borrador en flujo del turno (se crea dentro, junto al agente); el
    // catch lo descarta si el turno lanza con la burbuja ya publicada.
    let draftStream: DraftStream | null = null;
    let discardDraft: () => Promise<void> = async () => {};
    try {
      let images = opts.images;
      let photoDownloadNote = '';
      if (!images?.length && inbound.photoFileId) {
        try {
          const data = await telegram.downloadPhoto(inbound.photoFileId);
          if (data) {
            images = [{ type: 'image', mimeType: 'image/jpeg', data: data.toString('base64') }];
          } else {
            photoDownloadNote = '[Foto: Telegram no devolvió la imagen; no se vio ni se indexó.]';
          }
        } catch (err) {
          log.warn('photo download failed', { err });
          photoDownloadNote = '[Foto: no pude descargarla; no se vio ni se indexó.]';
        }
      }

      // Fotos e imágenes: se lee el texto visible con el OCR local de Windows y se indexa
      // bajo el mismo hilo (la memoria documental nunca cruza chats). La imagen no se guarda.
      const indexImage = async (
        bytes: Buffer,
        mime: string,
        ref: string,
        caption: string | undefined,
        label: string,
      ): Promise<string> => {
        try {
          const out = await ocrImageBytes(bytes, mime, { ocrAvailable, ocrImage });
          const indexed =
            out.status === 'ok'
              ? docMemory.indexOcr(memoryScopesFor(thread.key).write, ref, out.text, caption)
              : null;
          return imageNote(label, out, indexed);
        } catch (err) {
          log.warn('image index failed', { err: String(err) });
          return `[${label}: no se indexó: falló la lectura de la imagen.]`;
        }
      };

      // «añade esto a derecho» como pie de un archivo o una foto: va a sus apuntes de ese
      // tema (carpeta + índice) en vez de a la memoria del chat. Solo el dueño, en privado.
      const temaAnadir =
        !opts.external && isOwnerDm(inbound, vigilanteOwnerId)
          ? temaParaAnadir(inbound.text, baseExpertos.nombres())
          : null;
      const alTema = async (
        tema: string,
        nombre: string,
        bytes: Buffer | null,
      ): Promise<string> => {
        if (!bytes) return `[Apuntes: no pude descargar «${nombre}»; no se añadió a ${tema}.]`;
        if (!sePuedeLeer(nombre))
          return `[Apuntes: «${nombre}» no se añadió a ${tema}: leo PDF, Word/Excel/PowerPoint, LibreOffice, txt/md/csv y fotos.]`;
        try {
          const r = await baseExpertos.anadir(tema, nombre, bytes);
          if (!r) return `[Apuntes: «${tema}» no vale como nombre de tema; no se añadió nada.]`;
          return r.motivo
            ? `[Apuntes: «${r.archivo}» guardado en el tema ${r.tema}, pero no se pudo leer: ${r.motivo}. Díselo.]`
            : `[Apuntes: «${r.archivo}» añadido al tema ${r.tema} (${r.trozos} fragmentos). Confírmaselo en una línea: desde ahora sus preguntas de ${r.tema} se responden con estos apuntes.]`;
        } catch (err) {
          log.warn('expertos: no se pudo añadir', { err: String(err) });
          return `[Apuntes: falló al añadir «${nombre}» a ${tema}.]`;
        }
      };
      let documentNote = photoDownloadNote;
      if (inbound.photoFileId && images?.[0]?.data) {
        documentNote = temaAnadir
          ? await alTema(
              temaAnadir,
              `foto-${Date.now()}.jpg`,
              Buffer.from(images[0].data, 'base64'),
            )
          : await indexImage(
              Buffer.from(images[0].data, 'base64'),
              'image/jpeg',
              inbound.photoFileId,
              inbound.text,
              'Foto',
            );
      }
      // Resto de un álbum: cada foto entra en el mismo turno (vista e indexada igual).
      if (inbound.photoFileId && inbound.albumPhotoFileIds?.length) {
        const album = await downloadAlbumPhotos(inbound.albumPhotoFileIds, (id) =>
          telegram.downloadPhoto(id),
        );
        const notes = [documentNote];
        for (const [i, photo] of album.photos.entries()) {
          images = [
            ...(images ?? []),
            { type: 'image', mimeType: 'image/jpeg', data: photo.data.toString('base64') },
          ];
          notes.push(
            temaAnadir
              ? await alTema(temaAnadir, `foto-${Date.now()}-${i + 2}.jpg`, photo.data)
              : await indexImage(photo.data, 'image/jpeg', photo.id, inbound.text, `Foto ${i + 2}`),
          );
        }
        if (album.missing)
          notes.push(
            `[Álbum: ${album.missing} de sus fotos no se pudieron descargar; no se vieron.]`,
          );
        documentNote = notes.filter(Boolean).join('\n');
      }
      // Los vídeos del álbum no se ven: el modelo lo sabe y no habla de ellos como vistos.
      if (inbound.albumVideos) {
        documentNote = [documentNote, albumVideosNote(inbound.albumVideos)]
          .filter(Boolean)
          .join('\n');
      }
      // Un documento (y cada uno más de un álbum: varios ficheros enviados de una vez)
      // se lee e indexa igual; antes cada fichero del álbum era un turno suelto.
      const indexDocument = async (doc: InboundDocument): Promise<string> => {
        let note = '';
        const label = doc.name ?? doc.mimeType ?? 'documento';
        if (temaAnadir)
          return alTema(
            temaAnadir,
            doc.name ?? `archivo-${Date.now()}`,
            await telegram.downloadFile(doc.fileId).catch(() => null),
          );
        const docMime = doc.mimeType?.toLowerCase() ?? '';
        if (imageExtension(docMime)) {
          const bytes = await telegram.downloadFile(doc.fileId).catch(() => null);
          note = bytes
            ? await indexImage(
                bytes,
                docMime,
                doc.fileId,
                doc.name ?? inbound.text,
                `Imagen reenviada "${label}"`,
              )
            : `[Imagen reenviada: ${label}. ${tooBigForBotDownload(doc.sizeBytes) ?? 'Telegram no devolvió el archivo.'}]`;
        } else if (docMime.startsWith('audio/')) {
          const bytes = await telegram.downloadFile(doc.fileId).catch(() => null);
          if (!bytes) {
            note = `[Audio reenviado: ${label}. ${tooBigForBotDownload(doc.sizeBytes) ?? 'Telegram no devolvió el archivo.'}]`;
          } else {
            try {
              const heard = await transcribeVoiceNote(bytes, { mimeType: docMime });
              const indexed = docMemory.indexTranscript(
                memoryScopesFor(thread.key).write,
                doc.ref,
                heard.text,
                doc.name ?? inbound.text,
              );
              note = indexed
                ? `[Audio reenviado: "${label}", transcrito e indexado${indexed.truncated ? ' PARCIALMENTE (la transcripción era demasiado larga)' : ''} en la memoria documental (${indexed.chars} caracteres)${heard.truncated ? ', leyendo solo los primeros 15 minutos del audio' : ''}. La transcripción puede tener errores. Úsalo con la herramienta documents cuando pregunte por él.]`
                : `[Audio reenviado: ${label}. No se entendió ninguna palabra; no se indexó nada.]`;
            } catch (err) {
              log.warn('audio document index failed', { err: String(err) });
              note = forwardedAudioFailNote(label, err);
            }
          }
        } else if (!canExtract(doc.mimeType, doc.name)) {
          note = `[Documento reenviado: ${label}. No se indexó: por ahora leo PDF con texto, archivos de texto, Word/Excel/PowerPoint modernos (docx, xlsx, pptx), LibreOffice (odt, ods, odp), libros EPUB, imágenes con texto y audios (notas de voz, mp3, m4a, wav). Los formatos antiguos (doc, xls, ppt) no.]`;
        } else {
          try {
            const bytes = await telegram.downloadFile(doc.fileId);
            if (!bytes) {
              note = `[Documento reenviado: ${label}. ${tooBigForBotDownload(doc.sizeBytes) ?? 'Telegram no devolvió el archivo.'}]`;
            } else {
              // The thread key is the memory scope everywhere: the documents
              // tool reads with () => thread.key, so indexing MUST use the
              // same string or nothing is findable even in the same chat.
              const indexed = await docMemory.index(
                memoryScopesFor(thread.key).write,
                {
                  fileId: doc.fileId,
                  name: doc.name,
                  mimeType: doc.mimeType,
                },
                bytes,
              );
              // «resume este PDF» escaneado: primero el OCR local (como «/ocr md»), luego el modelo.
              const scanned =
                !indexed &&
                !ocrBusy &&
                isOwnerDm(inbound, vigilanteOwnerId) &&
                pdfSummaryIntent(inbound)
                  ? await ocrScannedForModel(bytes, label, {
                      available: async () => ocrAvailability,
                      run: async (b, meta, mode) => {
                        ocrBusy = true;
                        try {
                          const progressDir = join(paths.state, 'ocr-progreso');
                          return await runOcrJob(b, { ...meta, progressDir }, mode, windowsDeps);
                        } finally {
                          ocrBusy = false;
                        }
                      },
                      index: (md) =>
                        docMemory.indexOcr(
                          memoryScopesFor(thread.key).write,
                          doc.fileId,
                          md,
                          inbound.text,
                        ),
                    })
                  : null;
              note = indexed
                ? indexed.truncated
                  ? `[Documento reenviado: "${indexed.title}", indexado PARCIALMENTE en la memoria documental (${indexed.chars} primeros caracteres indexados; el resto no cabe). Úsalo con la herramienta documents cuando pregunte por él.]`
                  : `[Documento reenviado: "${indexed.title}", indexado en la memoria documental (${indexed.chunks} fragmentos, ${indexed.chars} caracteres). Úsalo con la herramienta documents cuando pregunte por él.]`
                : (scanned ??
                  `[Documento reenviado: ${label}. No tenía texto extraíble (un PDF escaneado son imágenes, no texto: por ahora no leo imágenes dentro de un PDF; si quieres, mándame las páginas como fotos).]`);
            }
          } catch (err) {
            log.warn('document index failed', { err });
            note = `[Documento reenviado: ${label}. Falló la indexación: ${err instanceof Error ? err.message : String(err)}]`;
          }
        }
        return note;
      };
      if (inbound.documentFileId) {
        const notes: string[] = [];
        for (const doc of inboundDocuments(inbound)) notes.push(await indexDocument(doc));
        documentNote = notes.join('\n');
      }

      await settleFileReceipt();

      let prompt = text;
      /** Lo que dijo el dueño (texto o lo oído en la nota de voz), para buscar en sus apuntes. */
      let apuntesQuery = text;
      if (inbound.audioFileId) {
        const bytes = await telegram.downloadFile(inbound.audioFileId);
        if (!bytes) {
          if (receipt.id) progressIds.push(receipt.id);
          const tooBig = tooBigForBotDownload(inbound.audioSizeBytes);
          // Un vídeo que se oye va por este camino: el aviso dice «vídeo», no «audio».
          const what = inbound.audioIsVideo ? 'el vídeo' : 'el audio';
          await tell(
            inbound,
            tooBig
              ? `No he podido descargar ${what}. ${tooBig}`
              : `No he podido descargar ${what}.`,
            { quote: true },
          );
          return;
        }
        recall.retain(chatKey(inbound), inbound.messageId, bytes);
        await telegram.action(inbound.chatId, 'typing');
        try {
          let heard = await transcribeVoiceNote(bytes, { mimeType: inbound.audioMimeType });
          const firstHeard = heard.text;
          // Varios audios enviados de una vez: todos en este turno, numerados. Antes cada
          // uno era su propio turno y «¿de qué hablan?» se contestaba oyendo solo uno.
          if (inbound.albumAudios?.length) {
            const rest = await transcribeAlbumAudios(
              inbound.albumAudios,
              (id) => telegram.downloadFile(id),
              (b, mimeType) => transcribeVoiceNote(b, { mimeType }),
            );
            keepAlbumTranscripts(rest, {
              recall: (messageId, said) => recall.setTranscript(chatKey(inbound), messageId, said),
              index: (id, said) =>
                docMemory.indexTranscript(
                  memoryScopesFor(thread.key).write,
                  id,
                  said,
                  inbound.text,
                ),
              warn: (err) => log.warn('transcript index failed', { err }),
            });
            heard = albumHeard(heard, rest, inbound.audioIsVideo);
          }
          // Marked as a transcription so the model does not treat a misheard word as
          // something the user typed, and so the reply can be spoken back.
          prompt = voiceNotePrompt(heard, inbound.forwardedFrom, text);
          apuntesQuery = heard.text;
          // El acuse queda con lo entendido: si oyó mal, se ve antes de la respuesta.
          // Sin acuse con lo entendido (Nico: que haga la acción sin decirme «transcribiendo»).
          // Solo si no se oyó nada, para que el silencio no parezca que se ignoró el audio.
          if (!heard.text.trim()) await receipt.show(voiceHeardText('', inbound.audioIsVideo));
          else await receipt.update(voiceHeardText(heard.text));
          // Una sola vez: el modelo grande se está bajando y esta nota fue con el pequeño.
          if (heard.notice) await tell(inbound, heard.notice);
          log.info('voice transcribed', {
            seconds: heard.durationSeconds,
            chars: heard.text.length,
          });
          // Remembered with the handle, so "suéltame ese audio" two messages later
          // has something to act on.
          recall.setTranscript(chatKey(inbound), inbound.messageId, firstHeard);
          try {
            docMemory.indexTranscript(
              memoryScopesFor(thread.key).write,
              inbound.messageId,
              firstHeard,
              inbound.text,
            );
          } catch (err) {
            // The transcript is already in the turn and in the short-term recall;
            // losing only its long-term index must not kill the turn.
            log.warn('transcript index failed', { err });
          }
          // «cuando hable de Indra, recuérdame…» dicho en una nota de voz: se apunta igual que
          // escrito (sin turno); y si la nota nombra un tema apuntado, el aviso sale antes.
          if (
            !opts.external &&
            !out &&
            !inbound.albumAudios?.length &&
            heard.text.trim() &&
            isOwnerDm(inbound, vigilanteOwnerId)
          ) {
            if (await atenderIntencionesDe(inbound, heard.text, tell)) return;
          }
          // Nota de voz con una orden clara de tele: al momento, sin modelo.
          if (!opts.external && !inbound.albumAudios?.length) {
            try {
              if (await tvFastPath(inbound, heard.text)) return;
            } catch (err) {
              log.warn('tv: atajo de voz fallido; sigue el modelo', { err: String(err) });
            }
          }
        } catch (err) {
          if (receipt.id) progressIds.push(receipt.id);
          await tell(
            inbound,
            failedReply(
              inbound.audioIsVideo ? 'No he podido oír el vídeo' : 'No he entendido la nota de voz',
              err,
            ),
            { quote: true },
          );
          return;
        }
      }

      if (!opts.external) rememberUserRequest(thread, prompt);
      if (!opts.external && pideVoz(prompt)) voiceAsked.add(inbound.messageId);
      if (documentNote) prompt = prompt.trim() ? `${documentNote}\n${prompt}` : documentNote;

      if (!prompt.trim() && !images?.length) {
        await tell(inbound, 'No he visto texto ni imagen en ese mensaje.', { quote: true });
        return;
      }
      // Respuesta a un mensaje que esta conversación no tiene (de antes de un reinicio, de
      // otra persona, un reenvío viejo): sin la cita, «¿qué significa esto?» no sabía a qué.
      prompt = withReplyQuote(
        prompt,
        inbound.replyQuote,
        messageThread.get(`${chatKey(inbound)}:${inbound.replyToMessageId}`) === thread.key,
        inbound.replyQuotePart,
      );

      // Memory and routines are injected as a system message, so they read as
      // standing context rather than as something the user just said.
      // Aprender de correcciones (PA_LEARN_CORRECTIONS): solo el texto del dueño, en
      // su chat privado, activa la instrucción; nunca una web, un correo o una herramienta.
      const learnHint = correctionHint({
        enabled: learnCorrectionsEnabled(),
        ownerDm: isOwnerDm(inbound, vigilanteOwnerId),
        // El panel solo lo usa el dueño (loopback + token) y siempre en su hilo principal.
        panelOwner: opts.panel === true && opts.out !== undefined && thread.name === 'main',
        ownerText: opts.external ? '' : text,
      });
      const contextNote = [
        buildContextNote(
          thread,
          store,
          memory,
          snapshot,
          workstreams,
          skills,
          sessions,
          ownerProfile,
          prompt,
          isOwnerDm(inboundFor(thread), vigilanteOwnerId),
          projectContexts,
          {
            consumeInterrupted: !opts.external,
            ownerId: vigilanteOwnerId,
            onMemoryContext: (info) =>
              recallTelemetry.record({
                source: 'context',
                mode: 'lexical',
                fallback: false,
                ...info,
              }),
          },
        ),
        // Memoria episódica: lo último que pasó en este chat (diario local de hoy y ayer).
        episodiosDelTurno(thread.key),
      ]
        .filter(Boolean)
        .join('\n\n');
      // Primer turno de un hilo: qué otras conversaciones de este chat siguen vivas, en
      // pocas líneas (va en la nota del turno, nunca en el system prompt).
      const othersNote = otherThreadsForTurn(
        {
          key: thread.key,
          chatKey: thread.chatKey,
          transcriptLength: thread.agent.messages.length,
        },
        threads.values(),
        Date.now(),
      );
      // Apuntes por tema: si su mensaje va de uno de sus temas («según mis apuntes de
      // derecho…», o una pregunta que sale en ellos), el turno llega con los pasajes delante.
      const apuntesNote =
        !opts.external && !temaAnadir && isOwnerDm(inboundFor(thread), vigilanteOwnerId)
          ? await notaApuntes(baseExpertos, apuntesQuery).catch((err: unknown) => {
              log.warn('expertos: nota de apuntes fallida', { err: String(err) });
              return '';
            })
          : '';
      // Instintos maduros de este chat: lo observado bastantes veces por fin
      // llega al agente (rules/suggest solo los leían los tests). Nunca rompe
      // el turno: una lectura fallida deja la nota vacía.
      // Instintos del dueño fundidos entre superficies (voz, Telegram, panel,
      // consola): un hábito suma igual lo veas donde lo veas.
      const instinctScopes = ownerInstinctScopes(thread.key, instincts.scopes(), vigilanteOwnerId);
      const instinctWriteScope = ownerInstinctWriteScope(thread.key, vigilanteOwnerId);
      let instinctsNote = '';
      try {
        instinctsNote = formatInstinctsNote(
          instincts.rulesIn(instinctScopes),
          instincts.suggestIn(instinctScopes),
        );
      } catch (err) {
        log.warn('instincts note failed', { err: String(err) });
      }
      thread.agent.attachContext(
        [contextNote, othersNote, learnHint, apuntesNote, instinctsNote]
          .filter((part) => Boolean(part))
          .join('\n\n'),
      );

      // Streaming en Telegram: los deltas del agente alimentan un borrador
      // vivo (streamDraft) solo en el DM del dueño; la final se aplica sobre
      // ese mensaje en answer(). Turnos cortos no enseñan borrador.
      draftStream =
        !out && !opts.external && isOwnerDm(inbound, vigilanteOwnerId)
          ? new DraftStream({
              stream: (text) =>
                telegram.streamDraft(Number(inbound.chatId), inbound.threadId, text, {
                  session: inbound.messageId,
                }),
              clean: (text) => cleanForTelegram(stripVoicePrefix(text)),
              onError: (err) =>
                log.warn('telegram draft stream failed, final will send normally', {
                  err: String(err),
                }),
            })
          : null;
      /** Borra el borrador si el turno no llega a responder (stop, reintento). */
      discardDraft = async (): Promise<void> => {
        const draftId = await draftStream?.settle().catch(() => null);
        if (draftId) await telegram.deleteMessage(inbound.chatId, draftId).catch(() => {});
      };
      /** Especialistas que hicieron algo en este turno (Telegram los dice al final). */
      const specialistsUsed: string[] = [];
      const specialistsDenied: string[] = [];
      // Ruta aprendida: solo el dueño, solo texto escrito tal cual (sin voz, fotos ni citas).
      const routeAsked =
        routesOn() &&
        !opts.external &&
        prompt === text &&
        !images?.length &&
        isOwnerDm(inboundFor(thread), vigilanteOwnerId)
          ? text
          : '';
      const routeMatch = routeAsked ? learnedRoutes.match(routeAsked) : null;
      result = await thread.agent.run(prompt, images, {
        ...(routeMatch ? { route: routeMatch } : {}),
        // /voz: el texto según llega, para empezar a hablar con la primera
        // frase. En Telegram, el mismo delta alimenta el borrador en flujo.
        ...(out?.delta || draftStream
          ? {
              onTextDelta: (delta: string) => {
                out?.delta?.(delta);
                draftStream?.delta(delta);
              },
            }
          : {}),
        onToolCall: (info) => {
          lastSummary = info.summary;
          toolNames.push(info.tool);
          turnWatchdog.note(thread.key, info.summary, Date.now());
          turnAck.tick(Date.now() - startedAt, toolNames);
          // Mid-turn trail: a session that only holds the final answer cannot
          // answer "what did you do first?" two days later.
          safeRemember(() => sessions.addTurn(sessionId, 'assistant', info.summary));
        },
        onToolEnd: (info) => {
          setbacks.toolEnded(info);
          // «🧩 Lo hizo el especialista Tele.»: el panel lo añade él solo; en Telegram, abajo.
          if (info.specialist) {
            if (out) out.specialist?.(info.specialist);
            else specialistsUsed.push(info.specialist);
          }
          // Pidió permiso y no se le dio ninguno: una línea que dice que no hizo nada.
          if (info.specialistDenied) {
            if (out) out.specialistDenied?.(info.specialistDenied);
            else specialistsDenied.push(info.specialistDenied);
          }
        },
      });

      if (thread.generation !== generation) {
        await discardDraft();
        return;
      }
      // Cortado con «⏹ Pararlo» del aviso de cola: no sale su respuesta a medias; lo que
      // esperaba en la cola va ahora (daemon/busy-note.ts).
      if (thread.busyStopped === turnSince) {
        await discardDraft();
        return;
      }

      // Revisor del «hecho» (core/hecho.ts, idea de POKI): si dice que está hecho pero la
      // última acción falló o dejó un aviso que nadie miró, la respuesta lo dice.
      const doneNote = doneCheckLine(result);
      if (doneNote) {
        log.info('done claim not verified', { thread: thread.name });
        result = { ...result, text: `${result.text}\n\n${doneNote}`.trim() };
      }
      if (routeAsked) {
        const routeLine = routeAfterTurn(learnedRoutes, routeAsked, result, doneNote);
        if (result.route) log.info('learned route outcome', { ...result.route });
        if (routeLine) result = { ...result, text: `${result.text}\n\n${routeLine}`.trim() };
      }

      // Lo que contó de sí mismo ya está en su perfil (se apuntó al llegar): que lo sepa.
      const saidNow = recentFacts.peek(chatKey(inbound));
      const factSaved =
        saidNow !== null && saidNow === `${SAID_PREFIX} ${statedFact(inbound.text) ?? ''}`;
      if (factSaved && !/apunt|guard|anot|record/i.test(result.text)) {
        const replaced = recentFacts.replacedOf(chatKey(inbound));
        result = {
          ...result,
          text: `${result.text}\n\n${factSavedLine(saidNow, replaced)}`.trim(),
        };
      }

      // La marca [[aprendido: …]] nunca llega al dueño; si vale, se guarda la regla en la
      // memoria del chat y la respuesta lleva una línea «📝 Aprendido: …» (sin aprobación).
      const learnt = learnFromTurn({
        memory,
        scope: memoryScopesFor(thread.key).write,
        reply: result.text,
        hinted: learnHint !== null,
        tainted: thread.gate.taintOf(thread.key) !== null,
        // «(si no la quieres, dime «olvida la regla N»)» solo donde eso funciona (Telegram y el panel).
        forgetScopes:
          opts.out && opts.panel !== true
            ? undefined
            : ownerReadScopes(thread.key, memory.scopes(), vigilanteOwnerId),
      });
      if (learnt.outcome) {
        log.info('correction learned', { thread: thread.name, status: learnt.outcome.status });
        if (learnt.outcome.status === 'saved' || learnt.outcome.status === 'updated') {
          safeRemember(() =>
            instincts.penalizeMatchingIn(instinctScopes, inbound.text, { amount: 2 }),
          );
        }
      }
      if (learnt.text !== result.text || learnt.line) {
        result = {
          ...result,
          text: learnt.line ? `${learnt.text}\n\n${learnt.line}`.trim() : learnt.text,
        };
      }

      // Como en el panel: una línea al final con el especialista que hizo la tarea.
      if (!out && inbound.channel === 'telegram' && result.error === null)
        result = {
          ...result,
          text: withSpecialistNote(result.text, specialistsUsed, specialistsDenied),
        };

      // Learn from this run's problems: a tool failed and another way then worked.
      // Built from the structured trail only, saved straight into `lecciones`.
      const learnDay = localDay();
      // Mismo post-turno que rutinas/objetivos (daemon/learn-from-run.ts):
      // recordLessons + refineFromLessons, y nada si el turno acabo en error.
      const { learned, refined } = learnFromRun(skills, result, learnDay);
      if (learned.length) log.info('lessons saved', { thread: thread.name, ids: learned });
      if (refined.length) log.info('skills refined in use', { thread: thread.name, ids: refined });
      // Receta repetida: solo al dueño, una línea al final; dice sí con skills accept.
      if (result.error === null && isOwnerDm(inboundFor(thread), vigilanteOwnerId)) {
        const offer = skillRepeats.observe(result.steps, skills.list());
        if (offer) result = { ...result, text: `${result.text}\n\n${offer.line}`.trim() };
      }

      // Velocidad para /estado: desde que llegó el mensaje hasta la respuesta.
      const doneAt = Date.now();
      const receivedMs = Date.parse(inbound.receivedAt);
      const sinceReceived = Number.isFinite(receivedMs) ? doneAt - receivedMs : doneAt - startedAt;
      // Un reintento automático (sin red) no cuenta: mediría los minutos sin conexión.
      if (
        !out &&
        !opts.external &&
        opts.autoRetry === undefined &&
        inbound.channel === 'telegram' &&
        result.error === null
      ) {
        latency.record(sinceReceived, Number.isFinite(receivedMs) ? startedAt - receivedMs : 0);
      }
      log.info('task done', {
        thread: thread.name,
        ms: sinceReceived,
        toolCalls: result.toolCalls,
        blocked: result.blocked,
        toolErrors: result.toolErrors,
        stopReason: result.stopReason,
        failed: result.error !== null,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
      });

      // Coste y continuidad del turno: tokens reales en el libro diario, la
      // respuesta completa cacheada para "Dime más", y aviso si el presupuesto
      // diario (PA_DAILY_BUDGET_EUR) está agotado.
      // El modelo real de esta conversación (/modelo) y sus precios: PA_PRICE_*
      // solo valen para PA_MODEL.
      const usedModel = result.usedModel ?? thread.agent.modelId;
      recordUsage({
        sessionId: thread.key,
        model: usedModel,
        priceOverrides: usedModel === config.model,
        inputTokens: result.inputTokens ?? 0,
        outputTokens: result.outputTokens ?? 0,
        cacheReadTokens: result.cacheReadTokens ?? 0,
        kind: 'turn',
        context: thread.agent.contextEstimate(),
      });
      if (config.dailyBudgetEur > 0 && dailyBudgetExceeded(config.dailyBudgetEur)) {
        const budgetDay = localDay();
        if (budgetWarnedDay !== budgetDay) {
          const isOwnerPrivateTurn =
            gateOwnerId !== null && !inbound.isGroup && inbound.chatId === String(gateOwnerId);
          if (gateOwnerId !== null) {
            budgetWarnedDay = budgetDay;
            // Freno de presupuesto (F2): el aviso de gasto y sus botones van SOLO al DM del dueño.
            const warning = budgetWarningText({
              mode: config.budgetMode,
              budgetEur: config.dailyBudgetEur,
              todayCostEur: usageToday().costEur,
              cheapModel: cheapModelFor(config, config.model),
            });
            const ownerTarget: Inbound = isOwnerPrivateTurn
              ? inbound
              : {
                  channel: 'telegram',
                  account: telegram.account,
                  chatId: String(gateOwnerId),
                  userId: String(gateOwnerId),
                  displayName: 'dueño',
                  text: '',
                  authorised: true,
                  messageId: '',
                  receivedAt: '',
                };
            void (isOwnerPrivateTurn ? tell : say)(ownerTarget, warning.text, {
              quote: isOwnerPrivateTurn,
              ...(warning.buttons ? { buttons: warning.buttons } : {}),
            }).catch(() => {});
          }
        }
      }

      // El error crudo («fetch failed») se queda en el log; el chat lo oye en claro.
      // Tarjeta de error (Hermes): «⛔» si esperar no lo arregla, «⚠️» si es pasajero.
      let text2 =
        modelErrorMark(result) + chatReplyText(result) + modelErrorAsk(inbound, result, !out);
      // Sin red o con el servicio del modelo caído: se reintenta solo, sin que el dueño
      // vuelva a escribirlo. Los reintentos que fallan otra vez no escriben nada.
      const retrying = opts.autoRetry !== undefined;
      let autoRetryLater = false;
      if (
        autoRetryOn &&
        !out &&
        !opts.external &&
        inbound.channel === 'telegram' &&
        !result.text.trim() &&
        isOutageError(result.error) &&
        lastTurns.get(thread.key)
      ) {
        const attempt = retrying ? (opts.autoRetry ?? 0) + 1 : 0;
        const delay = autoRetries.schedule(thread.key, attempt, () =>
          autoRetryTurn(thread, inbound, generation, attempt),
        );
        log.info('auto retry', { thread: thread.name, attempt, delayMs: delay });
        if (retrying) text2 = delay === null ? AUTO_RETRY_GAVE_UP : '';
        else if (delay !== null) text2 = `${text2} ${autoRetryNote(delay)}`;
        autoRetryLater = delay !== null;
      }
      // El panel no tiene la cola de reintentos de Telegram: se le dice que fue la red
      // y la página lo reintenta sola (src/webui/page.ts, programarReintento).
      if (out && autoRetryOn && !result.text.trim() && isOutageError(result.error)) out.outage?.();
      // Falló y no se reintenta solo: un toque lo repite (antes había que escribir
      // /reintentar o copiar el mensaje otra vez).
      if (!out && result.error !== null && !autoRetryLater && !opts.external)
        retryOffered.add(inbound.messageId);
      // Tarjeta de error (Hermes): la UNA acción que lo arregla, no siempre «Reintentar».
      const card = retryOffered.has(inbound.messageId) ? modelErrorCard(result.error) : null;
      if (card) errorActions.set(inbound.messageId, card.action);
      else errorActions.delete(inbound.messageId);
      if (out) out.answer(text2);
      else if (text2) await answer(thread, inbound, text2, await draftStream?.settle());
      else await discardDraft();
      // Spoken sessions (capability 6) read the answer out loud on this machine. After
      // the chat copy, so a TTS failure never costs the text.
      if (opts.spoken && text2.trim()) {
        await opts.spoken(text2).catch((err: unknown) => log.warn('spoken answer failed', { err }));
      }
      // The answer itself joins the session record: it is what /buscar reads back
      // when the user asks "what did you tell me about that?".
      const finalText = result.text;
      safeRemember(() => sessions.addTurn(sessionId, 'assistant', finalText));
      // Y una línea en el diario del día (memoria/episodios/AAAA-MM-DD.md), al momento.
      // Solo el chat privado del dueño, salvo PA_MEMORY_EPISODIOS_GRUPOS=1 (src/memory/carpeta.ts).
      safeRemember(() => {
        if (!episodioPermitido(inbound, vigilanteOwnerId)) return;
        registrarEpisodio(paths.memoria, {
          fecha: new Date(),
          chat: thread.key,
          pedido: inbound.text,
          respuesta: finalText,
        });
      });

      // What happened, kept where the user can ask about it later: "¿qué enviaste
      // anoche?" is a question about a past action, and without a record the honest
      // answer is "no sé".
      //
      // One line per action, not one per turn. A log of "turn, turn, turn" answers
      // nothing: the whole point is that the user can read back what was actually
      // done, which tool touched what, and whether it worked.
      // One line per tool used, not one per call: ten clicks on one button are one
      // fact ("clicked"), not ten lines of noise.
      const used = [...new Set(toolNames)];
      for (const name of used) {
        actions.record({
          actor: 'asistenta',
          action: name,
          target: thread.name,
          result: result.error ? 'error' : 'ok',
          // Summarised by a human, not a dump of arguments: an argument list can hold
          // a password, a card number or a whole file, and this file lives on disk.
          detail: summarizeToolUse(lastSummary ?? 'recibido'),
        });
      }
      // The reply itself, so "what did you tell me?" is answerable too.
      actions.record({
        actor: 'asistenta',
        action: 'reply',
        target: thread.name,
        result: result.error ? 'error' : 'ok',
        detail: sliceSafe(text2, 80).replace(/\s+/g, ' '),
      });
      // Disparador (a) del multi-agente (ROADMAP.md): builds grandes
      // multi-archivo de forma habitual. Un "build" es una peticion que acaba
      // con 2+ RUTAS distintas escritas OK con la tool write (FileWriteTracker
      // las resuelve contra el cwd del tool y en minusculas en Windows, sobre
      // tool_execution_end; reintentos y fallos no cuentan). Alcance declarado:
      // dedup por RUTA, no por archivo (symlinks/hardlinks al mismo archivo
      // cuentan como dos), y escrituras via shell no cuentan (no hay forma
      // honesta de atribuirlas).
      const filesWritten = result.filesWritten;
      if (filesWritten >= 2) {
        actions.record({
          actor: 'asistenta',
          action: 'build_multi',
          target: thread.name,
          result: result.error ? 'error' : 'ok',
          detail: `${filesWritten} archivos`,
        });
      }
      // A turn-level line, for counting. Never the only record of a turn.
      actions.record({
        actor: 'asistenta',
        action: 'turn',
        target: thread.name,
        result: result.error ? 'error' : 'ok',
        detail: `${result.toolCalls} tools, ${Math.round((Date.now() - startedAt) / 1000)}s`,
      });

      // What this turn taught: a stated preference, and the tool sequence that
      // actually happened. Successful turns only - a failed one is not a pattern
      // worth repeating.
      if (!result.error) {
        for (const { pattern, category } of instinctsFromTurn(inbound.text, toolNames)) {
          safeRemember(() => instincts.observe(pattern, category, instinctWriteScope));
        }
      }

      // A durable fact said out loud is worth offering to keep. The user should not
      // have to remember to ask: the moment they say "prefiero X" is the moment it
      // costs least to write it down.
      const nudge = detectMemoryWorthy(inbound.text);
      // «No lo guardes»: rechazo explicito, no repreguntar ni autoguardar.
      const nudgeRejected =
        nudge.worth && /\bno\s+(lo\s+)?(guardes|apuntes|recuerdes|anotes)\b/i.test(inbound.text);
      if (nudgeRejected) {
        try {
          nudgeTracker.reject(nudge.suggestion);
        } catch (err) {
          log.warn('nudge reject failed', { err: String(err) });
        }
      }
      // Ya apuntado al llegar («mi dentista es…»): sin pregunta «¿lo guardo?».
      if (nudge.worth && !factSaved && !nudgeRejected) {
        // Modelo de usuario auto-enriquecido: el mismo hecho visto en
        // AUTOSAVE_DAYS días distintos deja de ser pregunta y se guarda solo,
        // marcado [auto], visible con action=profile y borrable con
        // action=forget_profile. Antes del umbral se pregunta como siempre.
        // Solo mensajes del dueno en su DM cuentan: un grupo u otro usuario
        // no alimenta (ni consume) el umbral del perfil de Nico. El umbral
        // solo se marca consumido (markSaved) tras escribir con exito.
        let autosaved = false;
        let nudgeOutcome: 'ask' | 'due' | 'saved' | 'rejected' = 'ask';
        try {
          if (isOwnerDm(inbound, vigilanteOwnerId)) {
            nudgeOutcome = nudgeTracker.observe(nudge.suggestion, localDay());
            if (nudgeOutcome === 'due') {
              const first = nudge.suggestion.indexOf('"');
              const last = nudge.suggestion.lastIndexOf('"');
              const clause =
                first >= 0 && last > first ? nudge.suggestion.slice(first + 1, last) : '';
              if (clause && !looksLikeCredential(clause)) {
                const saved = snapshot.appendEntry(`[auto] ${clause}`);
                if (saved.ok) {
                  nudgeTracker.markSaved(nudge.suggestion, localDay());
                  autosaved = true;
                }
              }
            }
          }
        } catch (err) {
          log.warn('profile autosave failed', { err: String(err) });
        }
        if (nudgeOutcome === 'rejected' || nudgeOutcome === 'saved') {
          // Ya rechazado o ya autoguardado: ni pregunta ni aviso.
        } else if (autosaved) {
          log.info('profile autosaved', { thread: thread.name });
          await tell(
            inbound,
            'Lo he apuntado en tu perfil (lo repites a menudo). Si no quieres que lo recuerde, dímelo y lo borro.',
            { quote: true },
          ).catch(() => {});
        } else {
          await tell(inbound, nudge.suggestion, { quote: true }).catch(() => {});
        }
      }

      // A promise with a date attached is a follow-up, not just a fact: "voy a
      // pagar el seguro el viernes" is something to mention on Friday.
      // Hablar otra vez de algo pendiente reinicia su reloj de «llevas N d sin tocar».
      safeRemember(() => followups.touchMentioned(chatKey(inbound), inbound.text));
      const promised = followupFromMessage(inbound.text);
      if (promised) {
        safeRemember(() => followups.track(thread.key, 'date', promised.subject, promised.dueAt));
      }
    } catch (err) {
      log.error('turn threw', { thread: thread.name, err });
      await discardDraft();
      await tell(inbound, friendlyError(err, 'Algo falló: '), {
        quote: true,
        buttons: opts.external ? undefined : retryButtons(thread),
      });
    } finally {
      finished = true;
      thread.active = false;
      turnWatchdog.end(thread.key);
      clearInterval(typing);
      clearInterval(status);
      // The closing summary is what later searches read, so the session is closed
      // even when the turn was cancelled or produced no answer at all.
      const summary = result?.text ? sliceSafe(result.text, 200) : '';
      safeRemember(() => sessions.end(sessionId, summary));
      // The progress notes are scaffolding, not part of the conversation. Leaving
      // them turns a chat into a log of what the agent did instead of a dialogue, so
      // they go once the real answer has arrived. Best effort: a note Telegram will
      // not delete stays, and that is fine.
      for (const id of progressIds) {
        await telegram.deleteMessage(inbound.chatId, id).catch(() => {});
      }
      // Approval scope is one task: a memo or grant must never leak into the next
      // turn, where the user has new context that the approval did not cover.
      thread.gate.clearSession(thread.key);
      purchaseApprovals.forgetThread(thread.key);
      threadOutputs.release(thread.key, out);
    }
  };

  /** Cada turno es un punto de control: lo que `write` toque en él se puede deshacer junto (`/deshacer turno`). */
  const runTurn: typeof runTurnInner = (thread, inbound, text, opts) =>
    withCheckpoint(text, () => runTurnInner(thread, inbound, text, opts));

  // ---- wake word -----------------------------------------------------------

  /** Monotonic id so every wake turn is traceable in the log and in /topics. */
  let wakeCount = 0;

  /**
   * Answer a wake word.
   *
   * It runs through `runTurn` like any other message, with three deliberate
   * differences: it goes to the main conversation of whoever talked last, it is
   * marked as spoken rather than typed, and it forces a spoken answer. Everything
   * else - the gate, the mutex, the threading, the machine lock - is the same code
   * path, because a second way into the agent is a second thing that can skip the
   * safety checks.
   */
  const handleWake = async (heard: string): Promise<void> => {
    const chat = lastChat;
    if (!chat) {
      log.warn('wake word heard but nobody has talked yet', { heard });
      return;
    }
    const request = stripWakeWord(heard, wakeWord);
    // Motor oww: el detector solo sabe QUE sono la palabra, no lo que vino
    // detras, asi que `heard` es siempre la palabra sola y request queda
    // vacio. Sin abrir sesion aqui, cada wake seria un no-op silencioso.
    if ((conversationOn || loadConfig().voiceWake.engine === 'oww') && !session) {
      // Capability 6: the wake word opens a spoken session; the request that came with
      // it is its first turn. The chat is fixed for the whole session.
      const opened = openSession(chat);
      if (opened) {
        if (request) await opened.submit(request);
        else await speakAloud('Dime.', opened);
        return;
      }
    }
    if (!request) {
      // "Asistenta" on its own is a check that it is listening, not a task. Saying so
      // would answer every cough that sounded like the word.
      log.info('wake word heard with no request', { heard });
      return;
    }
    const inbound: Inbound = {
      channel: 'telegram',
      account: telegram.account,
      chatId: chat.chatId,
      threadId: chat.threadId,
      userId: String(chat.chatId),
      displayName: 'palabra de activacion',
      text: `[dicho en voz alta ante el microfono] ${request}`,
      authorised: true,
      messageId: `wake-${++wakeCount}`,
      receivedAt: new Date().toISOString(),
    };
    log.info('wake word fired', { request, chatId: chat.chatId });
    const thread = await getOrCreateThread(chat.key, 'main', 'principal');
    messageThread.set(`${chat.key}:${inbound.messageId}`, thread.key);
    // Spoken in, spoken out: nobody is looking at the chat to read a reply to a
    // word they said to an empty room.
    const wasVoice = voiceOn.get(chat.chatId);
    voiceOn.set(chat.chatId, true);
    try {
      await enqueue(thread, () => runTurn(thread, inbound, inbound.text, {}));
    } finally {
      if (wasVoice === undefined) voiceOn.delete(chat.chatId);
      else voiceOn.set(chat.chatId, wasVoice);
    }
  };

  /**
   * Tell the last chat something about the wake word, with no message to quote.
   *
   * Separate from `say` because the wake word arrives with no inbound message: there is
   * nothing to attach this to, and a fabricated id would make it look like a reply to
   * something the user never wrote.
   */
  /** Con `ask`, la respuesta «sí» en ese chat lanza el comando (sin escribirlo). */
  const notifyLastChat = async (
    text: string,
    ask?: { command: string; args: string },
  ): Promise<void> => {
    const chat = lastChat;
    if (!chat) return;
    const to: Inbound = {
      channel: 'telegram',
      account: telegram.account,
      chatId: chat.chatId,
      threadId: chat.threadId,
      userId: String(chat.chatId),
      text: '',
      authorised: true,
      messageId: 'wake-notice',
      receivedAt: new Date().toISOString(),
    };
    if (ask) {
      preguntas.ask(chatKey(to), ask.command, {
        answer: (t) => (SI_RESPUESTA.test(t) ? ask.args : null),
      });
    }
    await say(to, text, { quote: false });
  };
  // Google/Spotify retiran el permiso (invalid_grant): un aviso al chat en vez de fallar en
  // silencio dentro de una rutina (src/conexion-caida.ts).
  // Al chat privado del dueño si se sabe; si no, al último chat. Sin ninguno (recién
  // arrancado), se guarda y sale con el siguiente mensaje (entregarAvisosPendientes).
  alCaerConexion((_servicio, texto) => {
    const owner = briefingOwner();
    // Se devuelve el envío: si Telegram falla, el aviso queda pendiente (no se pierde).
    if (owner)
      return telegram
        .send({ channel: 'telegram', account: telegram.account, chatId: owner, text: texto })
        .then(
          () => true,
          () => false,
        );
    if (!lastChat) return false;
    return notifyLastChat(texto).then(
      () => true,
      () => false,
    );
  });
  /** «sí» tras un aviso del micrófono: vuelve a encender la escucha. */
  const WAKE_ON_ASK = { command: 'wake', args: 'on' };

  // ---- spoken conversation (capability 6, V1) --------------------------------

  /** Opt-in and off at every boot: it is the switch that lets the wake word open a session. */
  let conversationOn = false;
  let session: ConversationSession | null = null;
  let sessionPlayback: Playback | null = null;
  let activeSpeech: { abort(): void } | null = null;
  /** Chat dueño de la conversación por voz abierta (para que /stop solo corte la suya). */
  let sessionChatKey: string | null = null;
  /** How easily talking over the agent cuts it off. Not persisted. */
  let bargeLevel: BargeInLevel = 'altavoces';
  let conversationCount = 0;
  let lastConversationEnd = '';
  const speaker = pcSpeaker;
  // Confirmación por forma (Silero VAD) de los cortes: perezoso, se descarga y
  // carga en el primer candidato ruidoso, y se comparte entre sesiones. Con el
  // corte apagado nunca llega a usarse.
  const bargeVadScorer = createBargeVadScorer({ modelDir: paths.models });

  // Verificación de hablante (brecha 3b): SOLO con PA_SPEAKER_VERIFY=1 y con al
  // menos una voz enrolada (`pa voice enroll`). Sin perfiles la puerta queda
  // desactivada (avisado): una puerta que rechaza todo dejaría la voz muerta.
  let speakerGate: ((samples: Float32Array) => Promise<boolean>) | undefined;
  let speakerRejected = 0;
  if (process.env.PA_SPEAKER_VERIFY === '1') {
    const verifier = await SpeakerVerifier.load(speakerProfilesFile(), speakerGateConfigFromEnv());
    if (verifier.list().length === 0) {
      log.warn('PA_SPEAKER_VERIFY=1 pero no hay voces enroladas; la puerta queda desactivada');
    } else {
      speakerGate = async (samples) => (await verifier.verify(samples)).accepted;
    }
  }

  /**
   * Read an answer out loud on this machine's speakers, phrase by phrase, interruptible.
   * Never touches the system volume. Runs inside the session's `speak`, so the agent's
   * own voice is not taken for a request and the user talking over it stops the sound.
   */
  const speakAloud = async (text: string, owner: ConversationSession): Promise<void> => {
    const phrases = splitPhrases(trimForSpeech(text));
    if (phrases.length === 0 || session !== owner) return;
    const aloud = createAloudSpeaker(phrases, {
      tts,
      speaker,
      directory: paths.voice,
      isOwnerCurrent: () => session === owner,
      setPlayback: (playback) => {
        sessionPlayback = playback;
      },
    });
    activeSpeech = aloud;
    try {
      await owner.speak((ctl) => aloud.run(ctl), {
        stop: () => aloud.abort(),
        text: phrases.join(' '),
      });
    } finally {
      activeSpeech = null;
    }
  };

  const closeSessionText = (reason: string, detail?: string): string =>
    reason === 'inactividad'
      ? 'Conversación por voz cerrada por inactividad. Di "asistenta" para abrir otra.'
      : reason === 'cierre'
        ? 'Conversación por voz cerrada. Di "asistenta" para abrir otra.'
        : reason === 'apagado'
          ? 'Conversación por voz cerrada.'
          : `Conversación por voz cerrada por un fallo${detail ? `: ${detail}` : ''}.`;

  const endSession = (
    reason: 'apagado' | 'fallo' | 'cierre' | 'inactividad',
    detail?: string,
  ): void => {
    const current = session;
    if (!current) return;
    current.close(reason, detail);
    // The close hook (below) does the rest; this keeps /off and shutdown synchronous.
  };

  const openSession = (
    chat: {
      key: string;
      chatId: string;
      threadId?: string;
    },
    opts: { force?: boolean } = {},
  ): ConversationSession | null => {
    const listener = currentWake();
    // force: the TV remote button is an activation of its own — pressing a
    // physical button IS the intent — so it opens a session even with
    // conversation mode off (it resets at every boot, which used to make the
    // button a silent no-op; audit, "botón TV").
    if ((!conversationOn && !opts.force) || !listener || session) return session;
    const levelAtOpen = bargeLevel;
    const created = new ConversationSession({
      bargeIn: levelAtOpen,
      bargeVad: levelAtOpen === 'off' ? undefined : bargeVadScorer,
      speakerGate,
      onSpeakerRejected: () => {
        speakerRejected++;
        log.info('voz no enrolada rechazada en la conversación', { total: speakerRejected });
      },
      transcriber: (samples) => defaultTranscriber(samples),
      // Hablar mientras piensa: corrige el turno en curso (como /steer) o, con una
      // orden exacta de parar, lo aborta (como /stop). Nada en marcha: se descarta.
      onSteer: (heard): boolean => {
        const side = voiceSideInbound(telegram.account, chat, heard);
        return steerChat(threads.values(), side.chatKey, side.text).sent > 0;
      },
      onStop: (): Promise<void> =>
        cmdStop(voiceSideInbound(telegram.account, chat, '/stop').inbound),
      onUtterance: (heard): Promise<void> =>
        voiceUtteranceTurn(chat, heard, {
          account: telegram.account,
          nextN: () => ++wakeCount,
          getThread: (key) => getOrCreateThread(key, 'main', 'principal'),
          linkMessage: (dedupKey, threadKey) => messageThread.set(dedupKey, threadKey),
          logUtterance: (fields) => log.info('voice session utterance', fields),
          enqueue,
          runTurn,
          speak: (answer: string): Promise<void> => speakAloud(answer, created),
        }),
      onClose: (reason, detail) => {
        if (session === created) {
          session = null;
          sessionChatKey = null;
        }
        sessionPlayback?.stop();
        activeSpeech?.abort();
        currentWake()?.hold(false);
        lastConversationEnd =
          reason === 'inactividad'
            ? 'porque dejaste de hablar'
            : reason === 'fallo'
              ? 'porque no conseguía entenderte'
              : reason === 'apagado'
                ? 'al apagar la voz'
                : 'porque la cerraste';
        const closeStats = created.stats();
        bargeStats.record({
          endedAt: Date.now(),
          level: levelAtOpen,
          bargeIns: closeStats.bargeIns,
          trueIns: closeStats.bargeTrue,
          falseNoise: closeStats.bargeFalseNoise,
          falseEcho: closeStats.bargeFalseEcho,
          unclassified: closeStats.bargeUnclassified,
          utterances: closeStats.utterances,
        });
        log.info('voice session closed', { reason, detail });
        void notifyLastChat(closeSessionText(reason, detail)).catch(() => {});
      },
    });
    session = created;
    sessionChatKey = chat.key;
    conversationCount++;
    void pcSpeaker.warmUp().catch(() => {});
    listener.hold(true);
    log.info('voice session opened', { chatId: chat.chatId, n: conversationCount });
    return created;
  };

  const startWake = async (): Promise<void> => {
    if (!desktop) throw new Error('sin micrófono en modo servidor');
    let told = false;
    const wakeCfg = loadConfig().voiceWake;
    const listener = new WakeWordListener({
      word: wakeWord,
      engine: wakeCfg.engine,
      ...(wakeCfg.engine === 'oww'
        ? {
            oww: {
              modelDir: join(paths.models, 'oww'),
              wordModelFile: wakeCfg.owwModel,
              threshold: wakeCfg.owwThreshold,
            },
          }
        : {}),
      // Whisper has no vocabulary for a custom word: "Chochi" came back as
      // "Choci", "Chuchis", "Chocchi" or dropped entirely. The initial prompt
      // gives it a spelling to copy instead of one to invent.
      initialPrompt: wakeWord,
      // Consumo: la música sin voz y los ventiladores ya no llegan a whisper (PA_WAKE_VAD=0 lo quita).
      ...(wakeVadEnabled() ? { speechScore: bargeVadScorer } : {}),
      onAudio: (pcm) => session?.feed(pcm),
      onWake: (heard) => {
        // Deliberately not awaited: a wake starts a whole turn, and the listener's
        // job is done the moment it has handed the text over.
        void handleWake(heard).catch((err: unknown) => log.error('wake turn failed', { err }));
      },
      onError: (err) => {
        log.warn('wake listener error', { err });
        // Capture failure ends any spoken session too: its audio is gone.
        endSession('fallo', plainVoiceError(err));
        // The listener stops itself when capture or transcription fails, and from the
        // user's side a listener that stopped listening is indistinguishable from one
        // that never started. Said once: the failure repeats until it is fixed.
        if (told) return;
        told = true;
        void notifyLastChat(
          `${failedReply(`He dejado de escuchar "${wakeWord}"`, err).replace(/\.?$/, '.')} ${WAKE_AGAIN_ASK}`,
          WAKE_ON_ASK,
        ).catch(() => {});
      },
    });
    await listener.start();
    wake = listener;
    log.info('wake word listening', {
      word: wakeWord,
      engine: wakeCfg.engine,
      ...listener.stats(),
    });
  };

  const stopWake = async (): Promise<void> => {
    const listener = wake;
    if (!listener) return;
    wake = null;
    endSession('apagado');
    await listener.stop();
    log.info('wake word stopped', listener.stats());
  };

  /**
   * El boton del mando: una via de activacion propia, no un alias de la
   * palabra de activacion. handleWake('') con la conversacion apagada (cada
   * reinicio la apaga) caia en el log "wake word heard with no request" y no
   * hacia NADA — el no-op silencioso de la auditoria, contradiciendo el
   * comentario de abajo. La decision vive en tvButtonAction (exportada, pura)
   * para que el canario la corra sin daemon.
   */
  const handleButton = async (source: string): Promise<void> => {
    const chat = lastChat;
    const action = tvButtonAction({
      hasChat: Boolean(chat),
      hasListener: Boolean(currentWake()),
      sessionOpen: Boolean(session),
    });
    if (action === 'no-chat') {
      log.warn('tv button pressed but nobody has talked yet', { source });
      return;
    }
    if (action === 'need-mic') {
      // Sin listener no hay audio que darle a la sesion: se dice, no se calla.
      log.info('tv button pressed with the mic off', { source });
      void notifyLastChat(MIC_OFF_TEXT, WAKE_ON_ASK).catch(() => {});
      return;
    }
    if (action === 'already-open') {
      log.info('tv button pressed with a session already open', { source });
      return;
    }
    const opened = openSession(chat as NonNullable<typeof chat>, { force: true });
    if (opened) {
      log.info('tv button opened a voice session', {
        source,
        chatId: (chat as { chatId: string }).chatId,
      });
      // speakAloud directo: envolverlo en opened.speak() anidaria dos speak y
      // el interior volveria 'fin' sin sonar (conversation.ts: guarda de estado).
      await speakAloud('Dime.', opened);
    }
  };

  /**
   * Listener HTTP del boton del mando (:8765).
   *
   * Vive fuera de `wake` a proposito: el boton es una via de activacion mas,
   * no una variante del microfono. Con la palabra de activacion apagada el
   * boton sigue teniendo que funcionar, asi que arrancarlo y apagarlo aqui
   * (y no dentro de startWake/stopWake) lo mantiene independiente del micro.
   *
   * Null hasta que arranca, otra vez tras un fallo de listen: un daemon al que
   * le ocupa el puerto 8765 no es un daemon roto, y las tres referencias lo
   * tratan como opcional.
   */
  let tvButton: TvButtonListener | null = null;

  /**
   * El listener vivo, o null.
   *
   * Mismo motivo que `currentWake`: solo se asigna desde dentro de closures y
   * el analisis de flujo lo reduce a `null` en todos los puntos de
   * `serveCommand` que se ejecutan antes de que existan.
   */
  const currentTvButton = (): TvButtonListener | null => tvButton;

  const startTvButton = async (): Promise<void> => {
    if (tvButton) return;
    const listener = startTvButtonListener({
      token: await vaultGet('tv:buttonToken'),
      onButton: (source) => handleButton(source).then(() => log.info('tv button wake', { source })),
    });
    tvButton = listener;
    try {
      await listener.ready;
      log.info('tv button listener ready', { port: listener.port });
    } catch (err) {
      // Puerto ocupado o bind imposible: el boton no funcionara, pero el resto
      // del daemon sigue. Se dice claro en el log en vez de caer en silencio.
      tvButton = null;
      log.warn('tv button listener no arranco; el boton del mando no funcionara', { err });
    }
  };

  /**
   * Canal de entrada de alertas (CavaAI -> dueno). Sin `alerts:token` en el vault no
   * arranca. Entrega solo texto plano al DM del dueno; nunca pasa por el agente.
   * Ver docs/alerts-inbox.md.
   */
  let alertInbox: AlertInbox | null = null;
  const startAlerts = async (): Promise<void> => {
    if (alertInbox) return;
    const token = await vaultGet('alerts:token');
    const portRaw = Number((await vaultGet('alerts:port'))?.trim());
    const listener = startAlertInbox({
      token,
      dedupeFile: join(paths.state, 'alerts-seen.json'),
      host: (await vaultGet('alerts:host'))?.trim() || undefined,
      port: Number.isInteger(portRaw) && portRaw > 0 && portRaw < 65536 ? portRaw : undefined,
      send: async (text) => {
        const chatId = resolveOwnerDmChatId(
          [...threads.values()].map((t) => t.chatKey),
          vigilanteOwnerId,
        );
        if (!chatId) return false;
        const id = await telegram.send({
          channel: 'telegram',
          account: telegram.account,
          chatId,
          text,
        });
        return Boolean(id);
      },
      // Alerta entregada: además de reenviarla, queda apuntada en memoria
      // (tema gerarai) y, si es crítica, en el frente de trabajo. Sin dueño
      // resuelto no hay ámbito al que apuntarla: solo se reenvía.
      onDelivered:
        vigilanteOwnerId === null
          ? undefined
          : (alert) => {
              recordIncomingAlert(
                { memory, workstreams, scope: panelMemoryScopeDefault(vigilanteOwnerId) },
                {
                  id: alert.id,
                  titulo: alert.title,
                  severidad: alert.severity,
                  texto: alert.text,
                  url: alert.url,
                },
              );
            },
    });
    if (!listener) return;
    alertInbox = listener;
    try {
      await listener.ready;
      log.info('alert inbox ready', { port: listener.port });
    } catch (err) {
      alertInbox = null;
      log.warn('alert inbox no arranco; las alertas de CavaAI no llegaran', { err });
    }
  };
  const stopAlerts = async (): Promise<void> => {
    const listener = alertInbox;
    alertInbox = null;
    await listener?.close().catch(() => undefined);
  };

  const stopTvButton = async (strict = false): Promise<void> => {
    const listener = tvButton;
    if (!listener) return;
    tvButton = null;
    await listener.close().catch((error: unknown) => {
      if (strict) throw error;
    });
    log.info('tv button listener stopped');
  };

  /**
   * `/permisos [revocar <herramienta>|todo]`: los permisos "siempre" viven en
   * approvals.db y los cachea cada gate en memoria; revocar limpia AMBOS (la
   * lógica y sus límites en runPermisosCommand). Solo el dueño: cambia la
   * postura de seguridad del daemon entero.
   */
  const cmdPermisos = async (inbound: Inbound, args: string): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const gates = [...threads.values()].map((thread) => thread.gate);
    // «/permisos preguntar …»: reglas «pregúntame antes de …» (Grok Bot, solo más estrictas).
    const permisosSub = (args.trim().split(/\s+/)[0] ?? '').toLowerCase();
    if (permisosSub === 'preguntar') {
      const rest = args.trim().slice(permisosSub.length).trim();
      await say(
        inbound,
        runAskFirstCommand(askFirst, rest, {
          chat: chatKey(inbound),
          group: false,
          nombreDe: nombreDeChat,
        }),
        { quote: true },
      );
      return;
    }
    if ((args.trim().split(/\s+/)[0] ?? '').toLowerCase() === 'lista') {
      // Solo lectura: herramienta, dónde vale y desde cuándo; sin botones.
      await say(inbound, permisosListaReply(gates, approvalsDb, chatKey(inbound)), { quote: true });
      return;
    }
    await say(inbound, runPermisosCommand(gates, approvalsDb, args, chatKey(inbound)), {
      quote: true,
    });
  };

  /** Tras una pregunta de /conversacion, la respuesta normal completa el comando. */
  const askConversacion = (inbound: Inbound, answer: (t: string) => string | null): void =>
    preguntas.ask(chatKey(inbound), 'conversacion', { answer });
  const micOpenAnswer = (t: string): string | null => (SI_RESPUESTA.test(t) ? 'on' : null);

  const cmdConversacion = async (inbound: Inbound, args: string): Promise<void> => {
    const want = args.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (want === 'estado' || want === '') {
      if (!currentWake()?.isRunning()) askConversacion(inbound, micOpenAnswer);
      const st = session?.stats();
      const bargeHist = bargeStats.totals();
      const bargeRate = bargeFalseRate(bargeHist);
      await say(
        inbound,
        `Conversación por voz: ${conversationOn ? 'activada' : 'apagada'}. ` +
          (st
            ? `Ahora estamos hablando: ${st.utterances} ${st.utterances === 1 ? 'frase' : 'frases'}${
                st.bargeIns > 0
                  ? `; me has cortado ${st.bargeIns} ${st.bargeIns === 1 ? 'vez' : 'veces'}${
                      st.bargeFalseNoise + st.bargeFalseEcho > 0
                        ? `, ${st.bargeFalseNoise + st.bargeFalseEcho} sin querer (ruido o eco)`
                        : ''
                    }`
                  : ''
              }.${st.lastHeard ? ` Lo último que te oí: «${st.lastHeard}».` : ''}${
                st.lastError ? ' La última vez algo falló al oírte.' : ''
              }`
            : `Ahora no estamos hablando${lastConversationEnd ? ` (la última conversación acabó ${lastConversationEnd})` : ''}.`) +
          (currentWake()?.isRunning() ? '' : MIC_CLOSED_ASK) +
          (bargeHist.bargeIns > 0
            ? ` En total me has cortado ${bargeHist.bargeIns} ${bargeHist.bargeIns === 1 ? 'vez' : 'veces'}${
                bargeRate !== null
                  ? `; calculo que un ${Math.round(bargeRate * 100)}% sin querer`
                  : ''
              }.`
            : ''),
        { quote: true },
      );
      return;
    }
    if (want === 'corte') {
      const level = args.trim().split(/\s+/)[1]?.toLowerCase() ?? '';
      if (level !== 'off' && level !== 'altavoces' && level !== 'auriculares') {
        askConversacion(inbound, corteAnswer);
        await say(inbound, corteAsk(bargeLevel), { quote: true });
        return;
      }
      bargeLevel = level;
      const hist = bargeStats.totals();
      const histRate = bargeFalseRate(hist);
      const histLine =
        hist.bargeIns >= 20
          ? ` Hasta ahora me has cortado ${hist.bargeIns} veces${
              histRate !== null ? `; calculo que un ${Math.round(histRate * 100)}% sin querer` : ''
            }.`
          : '';
      await say(
        inbound,
        (level === 'off'
          ? 'No me cortaré si hablas encima: te escucho cuando termine. Vale desde la próxima sesión.'
          : `Si hablas encima me callo (${level}). Con altavoces es aproximado y puede cortar de más o de menos; con auriculares es fiable. Vale desde la próxima sesión.`) +
          histLine,
        { quote: true },
      );
      return;
    }
    if (want !== 'on' && want !== 'off') {
      await say(
        inbound,
        'No te he pillado. ¿Activo la conversación por voz, la apago o te digo cómo está?',
        { quote: true },
      );
      return;
    }
    if (want === 'off') {
      conversationOn = false;
      endSession('apagado');
      await say(
        inbound,
        'Conversación por voz apagada. La palabra de activación sigue como estaba.',
        { quote: true },
      );
      return;
    }
    if (!desktop) {
      await say(inbound, 'Sin micrófono en modo servidor.', { quote: true });
      return;
    }
    try {
      if (!currentWake()?.isRunning()) await startWake();
    } catch (err) {
      await say(inbound, failedReply('No he podido abrir el micrófono', err), { quote: true });
      return;
    }
    conversationOn = true;
    preguntas.ask(chatKey(inbound), 'conversacion', { answer: conversacionOffAnswer });
    await say(
      inbound,
      `Conversación por voz activada hasta el próximo reinicio. Di "${wakeWord}" y habla; se cierra tras 45 s en silencio o con "adiós"/"nada más". ${CONVERSACION_OFF_HINT} Las confirmaciones y compras siguen pidiéndose aquí, nunca por voz.`,
      { quote: true },
    );
  };

  const cmdWake = async (inbound: Inbound, args: string): Promise<void> => {
    const want = args.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    const listening = currentWake()?.isRunning() ?? false;
    const next = want === 'on' ? true : want === 'off' ? false : !listening;
    try {
      if (next) await startWake();
      else await stopWake();
    } catch (err) {
      await say(
        inbound,
        failedReply(`No he podido ${next ? 'activar' : 'desactivar'} la palabra`, err),
        { quote: true },
      );
      return;
    }
    wakeWanted = next;
    // Persisted, so "stop listening" survives a restart. Without this the daemon would
    // grab the microphone again on the next boot and the user would have to remember
    // to switch it off a second time.
    await vaultSet('agent:wake', next ? 'on' : 'off').catch((err: unknown) => {
      log.warn('wake preference not saved', { err });
    });
    const stats = currentWake()?.stats();
    await say(
      inbound,
      next
        ? `Escuchando "${wakeWord}" en el micrófono. Dime "${wakeWord}, ..." y te hago caso.` +
            (stats
              ? ` (ventanas oidas: ${stats.checks}, avisos: ${stats.wakeCount}` +
                `${stats.lastHeard ? `, lo ultimo que he oido: "${stats.lastHeard}"` : ''})`
              : '')
        : `Dejo de escuchar "${wakeWord}".`,
      { quote: true },
    );
  };

  // Comandos de Telegram: cada uno es una entrada (nombre y alias → handler).
  // Un comando nuevo se añade aquí con una línea; un nombre repetido hace fallar
  // test/daemon-commands.test.ts (y el arranque), en vez de quedar tapado.
  const commandTable = buildCommandTable<Inbound>([
    {
      names: ['stop'],
      run: (inbound, args) =>
        isBusyStopToken(args.trim()) ? cmdStopBusy(inbound, args.trim()) : cmdStop(inbound),
    },
    { names: ['screen'], run: (inbound, args) => cmdScreen(inbound, args) },
    {
      names: ['camera', 'play', 'suena', 'toca', 'escucha', 'mic', 'micro', 'watch'],
      run: async (inbound, args, name) => {
        if (!desktop) return say(inbound, DESKTOP_OFF_MESSAGE, { quote: true }).then(() => {});
        if (name === 'camera') return cmdCamera(inbound, args);
        if (name === 'mic' || name === 'micro') return cmdMic(inbound, args);
        if (name === 'watch') return cmdWatch(inbound, args);
        return cmdPlay(inbound, args);
      },
    },
    { names: ['topic'], run: (inbound, args) => cmdTopic(inbound, args) },
    { names: ['topics'], run: (inbound) => cmdTopics(inbound) },
    { names: ['routines'], run: (inbound) => cmdRoutines(inbound) },
    { names: ['previsto', 'planes'], run: (inbound, args) => cmdPrevisto(inbound, args) },
    { names: ['intenciones', 'temas'], run: (inbound, args) => cmdIntenciones(inbound, args) },
    { names: ['noticias'], run: (inbound, args) => cmdNoticias(inbound, args) },
    { names: ['metas'], run: (inbound, args) => cmdMetas(inbound, args) },
    { names: ['invitacion', 'invitaciones'], run: (inbound, args) => cmdInvitacion(inbound, args) },
    {
      names: ['routine'],
      run: async (inbound, args) => cmdRoutine(await resolveThread(inbound), inbound, args),
    },
    {
      names: ['cron'],
      run: async (inbound, args) => cmdCron(await resolveThread(inbound), inbound, args),
    },
    {
      names: ['disparador', 'trigger'],
      run: async (inbound, args) => cmdTrigger(await resolveThread(inbound), inbound, args),
    },
    {
      names: ['scripts'],
      run: async (inbound, args) => {
        // Aprobar o lanzar programas del PC: solo el dueño, en su chat privado.
        const text = isOwnerDm(inbound, vigilanteOwnerId)
          ? await scriptsCommand(userScripts, args)
          : 'Los scripts solo se gestionan desde el chat privado del dueño.';
        await say(inbound, text, { quote: true });
      },
    },
    {
      names: ['disparadores', 'triggers'],
      run: (inbound) => {
        const chatKey_ = chatKey(inbound);
        return say(
          inbound,
          formatTriggerList(store.listTriggers().filter((t) => inChatScope(t.scope, chatKey_))),
          { quote: true },
        );
      },
    },
    {
      names: ['learn'],
      run: async (inbound, args) => cmdLearn(await resolveThread(inbound), inbound, args),
    },
    { names: ['memory'], run: (inbound) => cmdMemory(inbound) },
    {
      names: ['deshacer', 'undo'],
      run: (inbound, args) => say(inbound, undoCommand(args), { quote: true }).then(() => {}),
    },
    { names: ['steer', 'corrige'], run: (inbound, args) => cmdSteer(inbound, args) },
    { names: ['btw', 'almargen'], run: (inbound, args) => cmdBtw(inbound, args) },
    { names: ['compra', 'lista'], run: (inbound, args) => cmdCompra(inbound, args) },
    { names: ['pendientes', 'followups'], run: (inbound) => cmdFollowups(inbound) },
    { names: ['entreno_hoy'], run: (inbound) => cmdGym(inbound, 'hoy') },
    { names: ['ultimo'], run: (inbound) => cmdGym(inbound, 'ultimo') },
    { names: ['peso'], run: (inbound) => cmdGym(inbound, 'peso') },
    { names: ['resumen'], run: (inbound, args) => cmdResumen(inbound, args) },
    { names: ['evolucion'], run: (inbound, args) => cmdEvolucion(inbound, args) },
    { names: ['estado'], run: (inbound) => cmdEstado(inbound) },
    {
      names: ['actualizacion'],
      run: async (inbound) => {
        const { autoupdateStatusLine } = await import('./autoupdate-cli.js');
        const { updateButtons } = await import('./autoupdate-boton.js');
        await say(inbound, autoupdateStatusLine(paths.state), {
          buttons: isOwnerDm(inbound, vigilanteOwnerId)
            ? [...updateButtons(), ...pausaPcButtons()]
            : undefined,
        });
      },
    },
    // 📥 La bandeja: lo de hoy, guardar a mano, ficha, ✅ ⏭️ 🗑️, resumen, hora, captura.
    { names: ['bandeja', 'guardar'], run: (inbound, args) => cmdBandeja(inbound, args) },
    // 📖 «/kindle 12», «/kindle <enlace> [pdf]»: el texto entero en EPUB/AZW3 (y su correo).
    { names: ['kindle'], run: (inbound, args) => cmdBandeja(inbound, `kindle ${args}`.trim()) },
    // «⏸️ Parar todo en el PC»: pide confirmación con botón y lo para todo menos este chat.
    { names: ['pausa_pc', 'pausa'], run: (inbound, args) => cmdPausaPc(inbound, args) },
    {
      // Sin pausa no hay nada que levantar (en pausa contesta el modo pausa, pausa-cli.ts).
      names: ['levantar'],
      run: (inbound) =>
        say(inbound, 'No estoy en pausa: todo funciona normal. Para pararlo todo: /pausa_pc.').then(
          () => {},
        ),
    },
    {
      // Lo mismo que el botón «🔄 Buscar actualización ahora», escrito.
      names: ['actualizar'],
      run: async (inbound) => {
        const { UPDATE_CALLBACK, UPDATE_SEARCHING } = await import('./autoupdate-boton.js');
        const r = await pressUpdateButton(UPDATE_CALLBACK, isOwnerDm(inbound, vigilanteOwnerId));
        await say(
          inbound,
          r.reply ??
            (r.notice === UPDATE_SEARCHING
              ? `${UPDATE_SEARCHING} Si hay versión nueva me cierro un momento, la instalo y te aviso aquí al volver (si falla, vuelvo a la de antes).`
              : r.notice),
        );
      },
    },
    { names: ['reintentar'], run: (inbound) => cmdReintentar(inbound) },
    { names: ['compactar'], run: (inbound, args) => cmdCompactar(inbound, args) },
    { names: ['modelo'], run: (inbound, args) => cmdModelo(inbound, args) },
    { names: ['proyecto'], run: (inbound, args) => cmdProyecto(inbound, args) },
    { names: ['altavoz'], run: (inbound, args) => cmdAltavoz(inbound, args) },
    { names: ['tailscale'], run: (inbound) => cmdTailscale(inbound, 'estado') },
    { names: ['panel'], run: (inbound) => cmdTailscale(inbound, 'panel') },
    { names: ['atajos', 'atajo', 'siri'], run: (inbound) => cmdAtajos(inbound) },
    { names: ['obsidian', 'boveda'], run: (inbound) => cmdObsidian(inbound) },
    { names: ['iphone'], run: (inbound) => cmdIphone(inbound) },
    {
      names: ['voz'],
      run: (inbound, args) =>
        /^diagn/i.test(args.trim()) ? cmdVozDiagnostico(inbound) : cmdTailscale(inbound, 'voz'),
    },
    { names: ['spotify'], run: (inbound, args) => cmdSpotify(inbound, args) },
    { names: ['google'], run: (inbound, args) => cmdGoogle(inbound, args) },
    { names: ['biblioteca'], run: (inbound, args) => cmdBiblioteca(inbound, args) },
    { names: ['borrar_chat'], run: (inbound) => cmdBorrarChat(inbound) },
    {
      names: ['recordatorios', 'reminders'],
      run: (inbound, args) => cmdRecordatorios(inbound, args),
    },
    { names: ['tv'], run: (inbound, args) => cmdTv(inbound, args) },
    { names: ['ordenador'], run: (inbound, args) => cmdOrdenador(inbound, args) },
    { names: ['consumo', 'uso'], run: (inbound, args) => cmdConsumo(inbound, args) },
    {
      names: ['servicios'],
      run: (inbound) => say(inbound, formatServicesList(adoptedServices.list()), { quote: true }),
    },
    {
      // /mcp recursos|prompts: solo lectura y solo el dueño en privado.
      names: ['mcp'],
      run: async (inbound, args) => {
        if (!isOwnerDm(inbound, vigilanteOwnerId)) {
          await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
            quote: true,
          });
          return;
        }
        await say(inbound, await mcpCommandText(args), { quote: true });
      },
    },
    { names: ['vigila'], run: (inbound, args) => cmdVigila(inbound, args) },
    { names: ['vigilando'], run: (inbound) => cmdVigilando(inbound) },
    { names: ['vigilancias'], run: (inbound) => cmdVigilancias(inbound) },
    { names: ['dejar_de_vigilar'], run: (inbound, args) => cmdDejarDeVigilar(inbound, args) },
    { names: ['precio'], run: (inbound, args) => cmdPrecio(inbound, args) },
    { names: ['compara'], run: (inbound, args) => cmdCompara(inbound, args) },
    { names: ['investiga'], run: (inbound, args) => cmdInvestiga(inbound, args) },
    { names: ['resolver', 'resolve'], run: (inbound, args) => cmdResolve(inbound, args) },
    {
      names: ['buscar', 'search'],
      run: async (inbound, args) => cmdSearch(await resolveThread(inbound), inbound, args),
    },
    {
      names: ['memoria'],
      run: async (inbound, args) => cmdMemoria(await resolveThread(inbound), inbound, args),
    },
    {
      // Reglas aprendidas de tus correcciones (PA_LEARN_CORRECTIONS): ver y borrar.
      // /olvida es un comando escrito, nunca un botón de un toque.
      names: ['aprendido', 'aprendidas'],
      run: async (inbound) => {
        const thread = await resolveThread(inbound);
        const rules = learnedRules(
          memory,
          ownerReadScopes(thread.key, memory.scopes(), vigilanteOwnerId),
        );
        const summary = isOwnerDm(inbound, vigilanteOwnerId)
          ? instinctsSummaryLine(
              instincts.listIn(
                ownerInstinctScopes(thread.key, instincts.scopes(), vigilanteOwnerId),
              ),
            )
          : '';
        await say(inbound, [formatLearnedRules(rules), summary].filter(Boolean).join('\n\n'), {
          quote: true,
        });
      },
    },
    {
      names: ['olvida'],
      run: async (inbound, args) => {
        const thread = await resolveThread(inbound);
        const reply = forgetLearnedRule(
          memory,
          ownerReadScopes(thread.key, memory.scopes(), vigilanteOwnerId),
          args,
        );
        if (reply.startsWith('¿Cuál')) preguntas.ask(chatKey(inbound), 'olvida');
        await say(inbound, reply, { quote: true });
      },
    },
    {
      // Patrones aprendidos del dueño: verlos, confirmarlos como regla u olvidarlos.
      names: ['instintos'],
      run: async (inbound, args) => {
        if (!isOwnerDm(inbound, vigilanteOwnerId)) {
          await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
            quote: true,
          });
          return;
        }
        const thread = await resolveThread(inbound);
        await say(
          inbound,
          instinctsCommand(
            instincts,
            ownerInstinctScopes(thread.key, instincts.scopes(), vigilanteOwnerId),
            args,
          ),
          { quote: true },
        );
      },
    },
    {
      names: ['exportar'],
      run: async (inbound, args) => cmdExportar(await resolveThread(inbound), inbound, args),
    },
    { names: ['calendario'], run: (inbound, args) => cmdCalendario(inbound, args) },
    { names: ['perfil'], run: (inbound, args) => cmdPerfil(inbound, args) },
    {
      names: ['skills'],
      run: (inbound, args) => {
        const sub = args.trim().split(/\s+/)[0]?.toLowerCase();
        if (sub === 'instalar' || sub === 'importar' || sub === 'install') {
          return cmdSkillsImport(inbound, args.trim().split(/\s+/).slice(1).join(' '));
        }
        if (sub === 'buscar' || sub === 'search') {
          return cmdSkillsSearch(inbound, args.trim().split(/\s+/).slice(1).join(' '));
        }
        if (sub === 'catalogo' || sub === 'catálogo' || sub === 'catalog') {
          return cmdSkillsCatalog(inbound);
        }
        return say(
          inbound,
          'No te he pillado. Puedo buscar habilidades, enseñarte el catálogo o instalar una si me pasas el enlace.',
          { quote: true },
        );
      },
    },
    { names: ['agenda'], run: (inbound, args) => cmdAgenda(inbound, args) },
    { names: ['viaje'], run: (inbound, args) => cmdViaje(inbound, args) },
    { names: ['correo'], run: (inbound, args) => cmdCorreo(inbound, args) },
    { names: ['ocr'], run: (inbound, args) => cmdOcr(inbound, args) },
    { names: ['ojo'], run: (inbound, args) => cmdOjo(inbound, args) },
    { names: ['link'], run: (inbound, args) => cmdLink(inbound, args) },
    { names: ['permisos'], run: (inbound, args) => cmdPermisos(inbound, args) },
    { names: ['ignora'], run: (inbound, args) => cmdIgnora(inbound, args) },
    { names: ['ignorados'], run: (inbound, args) => cmdIgnorados(inbound, args) },
    { names: ['avisos'], run: (inbound, args) => cmdAvisos(inbound, args) },
    { names: ['voice'], run: (inbound, args) => cmdVoice(inbound, args) },
    { names: ['conversacion'], run: (inbound, args) => cmdConversacion(inbound, args) },
    { names: ['wake', 'asistenta'], run: (inbound, args) => cmdWake(inbound, args) },
    { names: ['status'], run: (inbound, args) => cmdStatus(inbound, args) },
    { names: ['start'], run: (inbound) => cmdStart(inbound) },
    { names: ['funciones'], run: (inbound, args) => cmdFunciones(inbound, args) },
    { names: ['conexiones'], run: (inbound, args) => cmdConexiones(inbound, args) },
    {
      names: ['expertos', 'experto', 'apuntes'],
      run: (inbound, args) => cmdExpertos(inbound, args),
    },
    { names: ['help'], run: (inbound, args) => cmdHelp(inbound, args) },
  ]);

  const strangerHint = makeStrangerHint();
  await registry.startAll({
    // Un canal caido avisa una vez por caida y reintenta solo (antes: una linea
    // de log y canal muerto hasta reinicio, sin aviso — auditoria, linea 120).
    // El aviso va por el propio Telegram: si el fallo es de polling (conflicto
    // de getUpdates, el caso tipico) sendMessage sigue funcionando; si la red
    // esta caida, el catch lo traga y queda el log.
    onPollingLost: (_channel, message) => {
      void notifyLastChat(
        `He perdido la conexión con Telegram: ${message}. Reintento solo cada poco y te aviso al volver.`,
      ).catch(() => {});
    },
    onPollingRecovered: () => {
      void notifyLastChat('Telegram reconectado.').catch(() => {});
    },
    onFuncionesButton: async (press) => {
      const view = { owner: isOwnerDm(press, vigilanteOwnerId) };
      return {
        text: funcionesButtonText(press.data, view),
        buttons: funcionesButtons(
          view,
          findArea(press.data.slice(FUNCIONES_CALLBACK_PREFIX.length))?.id,
        ),
      };
    },
    onConexionesButton: crearBotonConexiones(conexiones, (press) =>
      isOwnerDm(press, vigilanteOwnerId),
    ),
    onLocationUpdate: async (u) => {
      if (!isOwnerDm(u, vigilanteOwnerId)) return;
      // Un punto compartido no es «estar ahí»: solo para «guarda esto como…».
      if (u.live === false) return llegadaDeps().store.puntoCompartido(u.chatId, u);
      for (const aviso of llegadaDeps().store.position(u.chatId, u)) {
        await sendToChat(u.chatId, llegadaFiredText(aviso));
      }
    },
    onCompraButton: async (press) =>
      press.data.startsWith(MERCA_PREFIX)
        ? isOwnerDm(press, vigilanteOwnerId)
          ? mercadonaPress(mercadonaDeps(`${press.channel}:${press.chatId}`), press.data)
          : { text: 'El pedido de Mercadona es solo del dueño.', buttons: [] }
        : compraPress(
            new CompraStore(
              join(paths.state, 'lista-compra.json'),
              `${press.channel}:${press.chatId}`,
            ),
            press.data,
          ),
    onUpdateButton: (press) => pressUpdateButton(press.data, isOwnerDm(press, vigilanteOwnerId)),
    onTvButton: (press) =>
      tvButtonCommand(press.data, {
        isOwner: isOwnerDm(press, vigilanteOwnerId),
        run: runTvOrder,
        guard: tvPressGuard,
        chatId: press.chatId,
      }),
    onMessage: async (inbound) => {
      if (!inbound.authorised) return;
      // Un token pegado en el chat (C2b): se borra, se avisa con texto fijo y NO sigue: ni logs,
      // ni historial, ni disparadores, ni modelo. Va el primero, antes de tocar el texto.
      if (
        await manejarTokenPegado({
          texto: inbound.text,
          borrar: async () => {
            if (inbound.channel === 'telegram' && inbound.messageId)
              await telegram.deleteMessage(inbound.chatId, inbound.messageId);
          },
          avisar: async (t) => {
            await say(inbound, t, { quote: false });
          },
        })
      )
        return;
      // En un grupo la mención llega en el texto («@asistenta_bot deja de vigilar»): fuera,
      // o ningún atajo sin modelo la reconocía (bugs-36). Ver sinMencionDelBot.
      if (inbound.isGroup) inbound.text = sinMencionDelBot(inbound.text);
      // «/experto derecho ¿qué es la usucapión?»: pregunta normal al modelo con sus apuntes
      // («según mis apuntes de derecho: …»); «/expertos» a secas es el comando de la lista.
      if (inbound.text.startsWith('/expert') && isOwnerDm(inbound, vigilanteOwnerId)) {
        const pregunta = textoComandoExperto(inbound.text, baseExpertos.nombres());
        if (pregunta) inbound.text = pregunta;
      }
      // Journal: la clave de este update y si su turno quedó en cola (el
      // «hecho» lo pone el fin del turno, no el fin de este manejador).
      let journalKey: string | null = null;
      let turnQueued = false;
      await withInboundFailureReply(
        async () => {
          const chatKey_ = chatKey(inbound);
          // El nombre del grupo, para decir cuál en las reglas «… en este grupo».
          if (inbound.isGroup && inbound.chatTitle)
            chatTitulos.recordar(chatKey_, inbound.chatTitle);
          const started = beginInbound(inbound, chatKey_, {
            seen: seenMessages,
            journal: updateJournal,
            log,
            emitMessageTrigger: (scope, text) => {
              // mensaje-<palabras>.ps1: solo con mensajes del dueño en su chat privado.
              if (isOwnerDm(inbound, vigilanteOwnerId)) fireScripts('mensaje', text);
              return triggerEngine.emit({ type: 'mensaje', scope, text });
            },
            setLastChat: (chat) => {
              lastChat = chat;
              // Un «Google se ha desconectado» que cayó sin chat al que decirlo.
              entregarAvisosPendientes();
            },
            recordAudio: (key, audio) => {
              recall.record(key, audio);
            },
          });
          if (!started) return;
          const { dedupKey } = started;
          journalKey = dedupKey;
          if (started.interrupted) {
            // Quedó a medias en un proceso anterior: no se reprocesa a
            // ciegas (sus herramientas pudieron correr); se avisa citando
            // el mensaje y el dueño decide si sigue.
            await say(
              inbound,
              'Me reinicié mientras atendía este mensaje y quedó a medias. No lo he repetido por si ya había hecho algo: dime «sigue» o repítemelo y lo retomo.',
              { quote: true },
            );
            return;
          }

          // Altavoz: la nota suena sola en el PC/la tele, sin esperar al modelo.
          // El «Sonando…» se edita con el resultado («✅ Sonó en el PC (0:17)» o por qué
          // no sonó); si no se puede editar (o ya se editó, álbum), va como respuesta.
          let sonandoReady: (id: string | null) => void = () => {};
          const sonandoId = new Promise<string | null>((resolve) => {
            sonandoReady = resolve;
          });
          let sonandoEdited = false;
          const altavozRes = routeInboundToAltavoz(inbound, {
            mode: altavoz.get(chatKey_),
            desktop,
            ownerUserId: vigilanteOwnerId,
            player: altavozPlayer,
            download: (fileId) => telegram.downloadFile(fileId, 25_000_000),
            reply: (text) => {
              void say(inbound, text, { quote: true });
            },
            done: (text) => {
              void (async () => {
                const id = await sonandoId;
                if (id && !sonandoEdited && inbound.channel === 'telegram') {
                  sonandoEdited = true;
                  const ok = await telegram.editMessageText(inbound.chatId, id, text).then(
                    () => true,
                    () => false,
                  );
                  if (ok) return;
                }
                await say(inbound, text, { quote: true });
              })().catch(() => {});
            },
            key: chatKey_,
          });
          // Modo megáfono (Nico, 2 nov): con el altavoz encendido su nota SOLO suena;
          // no se transcribe ni se contesta. Para hablarle: /altavoz off o escribir.
          if (altavozRes === 'queued') {
            // «queued» implica modo pc/tele (altavozTarget ya filtró off/no dueño).
            const modoAltavoz = altavoz.get(chatKey_);
            if (modoAltavoz !== 'off') {
              sonandoReady(
                await say(inbound, altavozConfirmText(modoAltavoz), { quote: true }).catch(
                  () => null,
                ),
              );
            }
            sonandoReady(null);
            return;
          }
          // Cola llena: ya avisó el altavoz; tampoco va al modelo.
          if (altavozRes === 'full') return;

          // Correo, confirmación de /borrar_chat y comandos: antes de cualquier hilo.
          const control = await routeInboundControl(inbound, chatKey_, {
            mailReply: (m) => cmdCorreo(m, m.text),
            consumeErase: (key, text) => eraseConfirm.consume(key, text),
            eraseConfirmed: (m) => cmdBorrarChatConfirmado(m),
            eraseCancelled: (m) => say(m, 'Cancelado: no he borrado nada.', { quote: true }),
            parseCommand,
            consumeAnswer: (key, text) => preguntas.consume(key, text),
            clearAnswer: (key) => preguntas.clear(key),
            // Commands bypass the agent entirely: they are the user's hands on the
            // machine, not a task to delegate, and they must work even when every thread
            // is busy or the provider is down.
            runCommand: (m, command) =>
              dispatchCommand(commandTable, m, command, async (name) => {
                // Unknown slash command: say so instead of silently running it as a task.
                await say(m, unknownCommandText(name), {
                  quote: true,
                });
              }),
          });
          if (control === 'handled') return;
          // «pásame este PDF a texto» con un PDF: el mismo trabajo que el pie «/ocr md».
          if (isOwnerDm(inbound, vigilanteOwnerId) && pdfToTextIntent(inbound)) {
            await cmdOcr(inbound, 'md');
            return;
          }
          // «hazlo buscable» con un PDF o una foto, o el archivo tras «/ocr» sin archivo.
          const ocrMode = ocrByWords(inbound);
          if (ocrMode) {
            await cmdOcr(inbound, ocrMode);
            return;
          }
          // «para» con una vista en directo abierta en este chat: la para como /screen off.
          if (await stopLiveByWords(inbound)) return;
          // «descarta el 3»: descarta el aviso [#3] como /ignora 3.
          if (await ignoraByWords(inbound)) return;
          // «vuelve a la principal» con otra conversación activa: como /topic main.
          if (await backToMainByWords(inbound)) return;
          // «sí» tras «¿La paro y lo borro todo?»: para la tarea y borra el chat.
          if (await stopAndEraseByWords(inbound)) return;
          // «olvida la regla 2» tras «📝 Aprendido: …»: la borra como /olvida 2.
          if (await forgetRuleByWords(inbound)) return;
          // «deja de vigilar (la tele)» con vigilancias en este chat: como /dejar_de_vigilar.
          if (await stopWatchingByWords(inbound)) return;
          // «pon el modo altavoz (en la tele)» / «quita el modo altavoz»: como /altavoz.
          const altavozMode = altavozWords(inbound.text);
          if (altavozMode) {
            await cmdAltavoz(inbound, altavozMode);
            return;
          }
          // «ya está» con una grabación de /learn en curso: la cierra como /learn end.
          if (LEARN_END_RESPUESTA.test(inbound.text.trim())) {
            const learnThread = await resolveThread(inbound);
            if (learning.isRecording(inbound.chatId) || webDemo.isRecording(learnThread.key)) {
              await cmdLearn(learnThread, inbound, 'end');
              return;
            }
          }
          // «ya está» justo después de una pregunta de seguimiento: se cierra sin gastar un turno.
          const closed =
            inbound.chatId === briefingOwner() ? closeLoop.answered(inbound.text) : null;
          if (closed) {
            await say(inbound, closedLine(closed.subject), { quote: true });
            return;
          }
          const parcelAnswer =
            inbound.chatId === briefingOwner() ? parcelCheckIn.answered(inbound.text) : null;
          if (parcelAnswer) {
            await say(inbound, parcelAnswerReply(parcelAnswer), { quote: true });
            return;
          }
          // «sí» tras «Hay otros N cambios. ¿Quieres verlos?» del aviso de actualización.
          const novedadesReply =
            inbound.chatId === briefingOwner()
              ? answerPendingNovedades(paths.state, inbound.text)
              : null;
          if (novedadesReply) {
            for (const [i, part] of novedadesReply.entries())
              await say(inbound, part, { quote: i === 0 });
            return;
          }
          // «recuérdamelo en 10 minutos», «mañana» justo después de un aviso: se pospone ese aviso.
          if (inbound.text && isOwnerDm(inbound, vigilanteOwnerId)) {
            const sameChat = (s: string): boolean => chatIdOfScope(s) === inbound.chatId;
            const fired = firedReminders.justFired(sameChat);
            const when = fired ? snoozeWhen(inbound.text, new Date()) : null;
            if (fired && when) {
              firedReminders.justFired(sameChat, { take: true });
              const reply = snoozeReminder(store, fired, when, new Date());
              routineRunner.sync();
              await say(inbound, reply, { quote: true });
              return;
            }
          }
          // «cuando hable de Indra, recuérdame mirar el dividendo»: recordatorio por tema
          // (OpenClaw «standing intents»), sin modelo. Y si este mensaje nombra un tema
          // apuntado, el aviso sale antes de la respuesta normal (que sigue su curso).
          if (inbound.text && isOwnerDm(inbound, vigilanteOwnerId)) {
            if (await atenderIntencionesDe(inbound, inbound.text, say)) return;
          }
          // Freno de presupuesto (F2): «seguir igual hoy» (o el botón del aviso)
          // lo levanta para hoy, sin modelo. Solo el DM del dueño.
          if (inbound.text && isOwnerDm(inbound, vigilanteOwnerId)) {
            const brakeIntent = parseBudgetOwnerIntent(inbound.text);
            if (brakeIntent === 'override') {
              const today = localDay();
              const exceeded =
                config.dailyBudgetEur > 0 && usageToday().costEur > config.dailyBudgetEur;
              brakeStore.setOverride(today);
              await say(
                inbound,
                exceeded
                  ? 'Vale, hoy sigo con el modelo normal aunque se haya superado el presupuesto diario. El trabajo de fondo aplazado se retoma. Mañana el freno vuelve solo.'
                  : 'Vale, pero hoy no hay freno activo: el presupuesto diario no está superado.',
                { quote: true },
              );
              return;
            }
            if (brakeIntent === 'keep-brake') {
              await say(
                inbound,
                'Vale, sigo con el freno hoy: turnos nuevos con el modelo barato y trabajo de fondo aplazado hasta mañana.',
                { quote: true },
              );
              return;
            }
          }
          // «cuando llegue a casa recuérdame sacar la basura» / «cuando salga de casa…»:
          // aviso por ubicación, sin modelo. «guarda esto como el gimnasio» guarda la
          // última ubicación que mandó como sitio con nombre.
          {
            const owner = isOwnerDm(inbound, vigilanteOwnerId);
            const sitio = owner ? guardarSitioIntent(inbound.text) : null;
            const sitioReply = sitio
              ? guardarSitio(llegadaDeps().store, inbound.chatId, sitio)
              : null;
            if (sitioReply) {
              await say(inbound, sitioReply, { quote: true });
              return;
            }
            const llegada = owner ? llegadaIntent(inbound.text) : null;
            if (llegada) {
              const reply = await crearLlegada(
                llegadaDeps(),
                inbound.chatId,
                llegada.place,
                llegada.text,
                llegada.modo ?? 'llegar',
              );
              await say(inbound, reply, { quote: true });
              return;
            }
          }
          // «haz el pedido de Mercadona», «el pedido de Mercadona los lunes»: botones, sin modelo.
          {
            const mi = isOwnerDm(inbound, vigilanteOwnerId) ? mercadonaIntent(inbound.text) : null;
            if (mi) {
              const view =
                mi.kind === 'dia'
                  ? {
                      text: textoAjustes(
                        fijarDia(join(paths.state, 'mercadona.json'), mi.dia, mi.hora),
                      ),
                      buttons: [],
                    }
                  : await mercadonaPress(mercadonaDeps(chatKey_), `${MERCA_PREFIX}si`);
              await say(inbound, view.text, { quote: true, buttons: view.buttons });
              return;
            }
          }
          // «añade leche y pan a la lista», «¿qué falta en la lista?»: al momento, con botones.
          {
            const intent = isOwnerDm(inbound, vigilanteOwnerId) ? compraIntent(inbound.text) : null;
            if (intent) {
              const store = new CompraStore(join(paths.state, 'lista-compra.json'), chatKey_);
              const view = runCompraIntent(store, intent);
              await say(inbound, view.text, { quote: true, buttons: view.buttons });
              return;
            }
          }
          // «btw ¿qué hora es en Tokio?» con algo en marcha en este chat: al margen, como /btw.
          {
            const aside = isOwnerDm(inbound, vigilanteOwnerId) ? btwFromText(inbound.text) : null;
            if (aside && [...threads.values()].some((t) => t.chatKey === chatKey_ && t.active)) {
              await cmdBtw(inbound, aside);
              return;
            }
          }
          if (isOwnerDm(inbound, vigilanteOwnerId) && (await answerOwnerFacts(inbound))) return;
          // «pregúntame antes de tocar la tele» dicho por el dueño en un grupo: vale solo en ese
          // grupo (o en todos con «… en todos los chats»). Solo más estricto; nadie más lo pone.
          if (
            inbound.isGroup &&
            vigilanteOwnerId != null &&
            inbound.channel === 'telegram' &&
            inbound.userId === String(vigilanteOwnerId)
          ) {
            const reply = askFirstFromText(askFirst, inbound.text, {
              chat: chatKey_,
              group: true,
              nombreDe: nombreDeChat,
            });
            if (reply !== null) {
              await say(inbound, reply, { quote: true });
              return;
            }
          }
          // «baja el volumen de la tele», y navegando «abajo», «atrás»: al momento, sin modelo.
          if (inbound.text && (await tvFastPath(inbound, inbound.text))) return;
          // 📖 «kindle» contestando a una cosa de la bandeja: al Kindle (src/bandeja/kindle.ts).
          if (await bandejaKindleReply(inbound)) return;
          // 📥 Un enlace, PDF o captura a secas, o «libro: …»: a la bandeja (src/bandeja/captura.ts).
          if (await bandejaByCapture(inbound)) return;

          // «Aprende a…», «añádete que…»: el dueño pide una función hablando (solo texto suyo).
          const plainText =
            !inbound.documentFileId && !inbound.audioFileId && !inbound.images?.length;
          // Lo grande o abierto: 3–5 preguntas y un resumen antes de empezar (skill grill-me).
          const grill =
            plainText && isOwnerDm(inbound, vigilanteOwnerId)
              ? await grillMe.handle(chatKey_, inbound.text, {
                  // El modelo solo se prepara si de verdad toca preguntar.
                  llm: async (system, user, max) => {
                    const llm = await researchLlm();
                    if (!llm) throw new Error('sin modelo');
                    return llm(system, user, max);
                  },
                  reply: (text) => say(inbound, text, { quote: true }).then(() => undefined),
                })
              : ({ kind: 'pass' } as const);
          if (grill.kind === 'handled') return;
          if (grill.kind === 'go' && grill.feature) {
            const busy = evolving;
            addHypothesis(paths.state, `Petición del dueño: ${grill.request} — ${grill.spec}`);
            await say(inbound, busy ? ASK_QUEUED_BUSY : ASK_QUEUED, { quote: true });
            void runEvolveCycle(inbound.chatId);
            return;
          }
          if (grill.kind === 'go') inbound.text = grill.text;
          if (
            plainText &&
            (await handleFeatureAsk(chatKey_, inbound.text, {
              isOwner: isOwnerDm(inbound, vigilanteOwnerId),
              addHypothesis: (idea) => addHypothesis(paths.state, idea),
              busy: () => evolving,
              start: () => void runEvolveCycle(inbound.chatId),
              reply: (text) => say(inbound, text, { quote: true }).then(() => undefined),
              pending: featureAsks,
            }))
          )
            return;

          const thread = await resolveThread(inbound);
          messageThread.set(dedupKey, thread.key);
          linkAlbumPieces(messageThread, chatKey_, inbound, thread.key);
          // «no te entiendo», «¿cómo?» tras una respuesta: re-explicarlo en llano (skill wait-what).
          if (thread.agent.messages.length > 0 && wantsRepitch(inbound.text)) {
            inbound.text = repitchText(inbound.text);
          }
          // "Dime más"/"sigue": sirve la respuesta completa cacheada sin gastar un turno.
          const full = cachedFullReply(inbound, thread.key, { isMoreRequest, takeFullReply });
          if (full) {
            // Antes salía el markdown crudo del modelo (### y tablas con |).
            // Cada trozo apunta al hilo: responder al texto completo sigue esta conversación.
            await say(inbound, cleanForTelegram(stripVoicePrefix(full), { keepMarks: true }), {
              format: 'marks',
              onSent: threadForSentIds(messageThread, chatKey(inbound), thread.key),
            });
            return;
          }
          // Con una tarea larga en marcha en este hilo, el mensaje queda en cola: se dice
          // una vez por tarea, con la pista de /btw para lo rápido (daemon/busy-note.ts).
          {
            const note = busyNoteFor(thread, Date.now());
            const buttons = note ? busyStopButtons(thread) : undefined;
            if (note) void say(inbound, note, { quote: true, buttons }).catch(() => {});
          }
          // Serialise inside the thread only. Different threads run concurrently; the
          // machine mutex inside the tools is what keeps them from colliding.
          // Batching: varios mensajes seguidos mientras corre otro turno se funden
          // en UN turno (una llamada al modelo), no en un turno por mensaje.
          // Solo se funde texto de la misma persona; cada mensaje va separado, con su
          // hora, su cita y su marca de reenviado (mergeBatchedInbounds).
          turnQueued = true;
          void queueMessageTurn(
            thread,
            inbound,
            async (merged) => {
              const turnInbound = mergeBatchedInbounds(merged.length ? merged : [inbound], {
                linked: (m) =>
                  m.replyToMessageId !== undefined &&
                  messageThread.get(`${chatKey(m)}:${m.replyToMessageId}`) === thread.key,
                time: (iso) => wallHourMinute(new Date(iso)),
              });
              lastTurns.remember(thread.key, {
                text: turnInbound.text,
                images: turnInbound.images,
                messageId: turnInbound.messageId,
                agent: thread.agent,
                mark: thread.agent.messages.length,
                compactions: thread.agent.compactions,
              });
              await runTurn(thread, turnInbound, turnInbound.text, {});
            },
            canJoinMessageBatch,
          ).then(
            () => updateJournal.done(dedupKey),
            () => updateJournal.done(dedupKey),
          );
        },
        (message) => say(inbound, message, { quote: true }),
        (error) => log.error('inbound message failed', { error: startupFailureMessage(error) }),
      ).finally(() => {
        // Caminos de control/atajo: atendido aquí. Turno en cola: su fin
        // marca el hecho (arriba), también si /stop lo salta.
        if (journalKey && !turnQueued) updateJournal.done(journalKey);
      });
    },
    log: (level, msg, fields) => {
      log[level](msg, fields ?? {});
      // ¿Un ID mal guardado al instalar? Que se vea en el PC, en castellano.
      const hint = strangerHint(msg, fields);
      if (hint) process.stderr.write(`${hint}\n`);
    },
  });
  // Para `pa status --json` y el icono de la bandeja: si Telegram está conectada.
  startTelegramEstado(paths.state, () => telegram.isReady());

  // F3: webhook local para lanzar una rutina (apagado por defecto; docs/webhook.md).
  const hookCfg = webhookConfig();
  if (hookCfg && 'error' in hookCfg) {
    log.warn('webhook not started', { reason: hookCfg.error });
  } else if (hookCfg) {
    try {
      const hook = await startWebhookServer({
        ...hookCfg,
        trigger: async (name) => {
          const matches = routineRunner.status().filter((st) => st.name === name);
          const st = matches[0];
          if (!st)
            return { status: 404, message: `no hay ninguna rutina programada llamada "${name}"` };
          if (matches.length > 1) {
            return { status: 409, message: `hay varias rutinas "${name}" en chats distintos` };
          }
          const routine = store.getRoutine(st.scope, st.name);
          if (!routine?.enabled)
            return { status: 409, message: `la rutina "${name}" está en pausa` };
          if (routineRunner.isRunning(st.scope, st.name)) {
            return { status: 409, message: `la rutina "${name}" ya se está ejecutando` };
          }
          void routineRunner.fire(st.scope, st.name);
          return { status: 202, message: `lanzada "${name}"` };
        },
        log: (msg, fields) => log.info(msg, fields ?? {}),
      });
      log.info('webhook listening', { host: '127.0.0.1', port: hook.port });
    } catch (err) {
      log.warn('webhook not started', { err: String(err) });
    }
  }

  // Fase 2: señuelo aislado (apagado salvo PA_SENUELO=1; docs en .env.example).
  await arrancaSenuelo({
    env: process.env,
    marcaPath: join(paths.state, SENUELO_AVISO_FILE),
    ownerChatId: vigilanteOwnerId,
    enviar: (chatId, text) =>
      say(
        {
          channel: 'telegram',
          account: telegram.account,
          chatId,
          userId: chatId,
          text: '',
          authorised: true,
          messageId: 'senuelo-aviso',
          receivedAt: new Date().toISOString(),
        },
        text,
        { quote: false },
      ),
    log: (nivel, msg, campos) => log[nivel](msg, campos ?? {}),
  });

  log.info('daemon ready', { allowed, threads: threads.size });

  // Arranque: una sola línea clara en la consola. A Telegram no va nada si todo está
  // bien (se da por hecho); maybeSendBootNotice solo avisa de problemas, uno por vez.
  void (async () => {
    const panel = await panelBootFacts(panelPlan, panelStarted);
    const facts = {
      model: config.model,
      tv: Boolean(await vaultGet('tv:host').catch(() => undefined)),
      computerUse: desktop && config.computerUse !== false,
      mail: await mailStatus()
        .then((m) => m.read === 'ok')
        .catch(() => false),
      threads: threads.size,
      // El panel: su dirección en la consola si escucha; si no arranca, se avisa
      // también por Telegram (una vez, ver boot-notice).
      panelUrl: panel.url,
      // PA_TIMEZONE mal escrita: antes solo una línea en inglés en la consola.
      problems: withTimeZoneProblem(panel.problems),
    };
    process.stdout.write(`${bootBanner(facts)}\n`);
    const result = await maybeSendBootNotice({
      statePath: join(paths.state, BOOT_NOTICE_FILE),
      ownerChatId: vigilanteOwnerId,
      facts,
      send: (chatId, text) =>
        say(
          {
            channel: 'telegram',
            account: telegram.account,
            chatId,
            userId: chatId,
            text: '',
            authorised: true,
            messageId: 'boot-notice',
            receivedAt: new Date().toISOString(),
          },
          text,
          { quote: false },
        ),
    });
    if (result !== 'off') log.info('boot notice', { result });
  })().catch(() => {});

  // Dictado por voz (PA_DICTADO=1, Windows): tecla mantenida → texto en la app con el foco.
  void import('./dictado/arranque.js')
    .then((m) => m.arrancarDictado({ log: (l) => log.info(l), escritorio: desktopEnabled() }))
    .then((d) => d && process.once('exit', () => void d.stop()))
    .catch((err: unknown) => log.error('dictado could not start', { err }));

  // Started last, and off the critical path: a machine with no microphone, or one
  // where the device is already held by Teams, must still end up with a working
  // Telegram daemon. A failure here is logged and reported in /wake, never thrown.
  if (wakeWanted) {
    await startWake().catch(async (err: unknown) => {
      wakeWanted = false;
      log.error('wake word could not start', { err });
      if (lastChat) {
        await say(
          {
            channel: 'telegram',
            account: telegram.account,
            chatId: lastChat.chatId,
            threadId: lastChat.threadId,
            userId: String(lastChat.chatId),
            text: '',
            authorised: true,
            messageId: 'wake-start-failed',
            receivedAt: new Date().toISOString(),
          },
          failedReply(`No he podido escuchar la palabra "${wakeWord}"`, err),
          { quote: true },
        );
      }
    });
  }

  // El boton del mando tampoco es el camino critico: mismo trato que el
  // microfono. Si el 8765 esta ocupado, el daemon sigue sirviendo Telegram y
  // el boton simplemente no despertara a nadie hasta que se libere el puerto.
  await startTvButton();
  await startAlerts();

  control?.ready();
  // Viene de «▶️ Levantar todo» (pausa-pc.ts): comprueba cada pieza y manda su estado.
  setTimeout(() => {
    const owner = briefingOwner();
    if (!owner) return;
    const checks: Comprobacion[] = [
      { nombre: 'Telegram', comprobar: async () => ({ ok: true }) },
      {
        nombre: 'Modelo',
        comprobar: async () => ({ ok: true, detalle: 'clave cargada (sin gastar una llamada)' }),
      },
      {
        nombre: 'Rutinas y recordatorios',
        comprobar: async () => ({ ok: true, detalle: 'programador en marcha' }),
      },
    ];
    if (panelPlan.kind !== 'off')
      checks.push({
        nombre: 'Panel web',
        comprobar: async () => {
          const r = panelStarted ? await panelStarted : undefined;
          if (typeof r !== 'string')
            return {
              ok: false,
              detalle: panelPlan.kind === 'problem' ? panelPlan.message : 'no arrancó',
            };
          const res = await fetch(r, { signal: AbortSignal.timeout(5000) }).catch(() => null);
          return res ? { ok: true } : { ok: false, detalle: 'no contesta' };
        },
      });
    if (wakeWanted)
      checks.push({
        nombre: `Micrófono (palabra «${wakeWord}»)`,
        comprobar: async () =>
          currentWake()?.isRunning() ? { ok: true } : { ok: false, detalle: 'no está escuchando' },
      });
    if (desktop)
      checks.push({
        nombre: 'OCR de Windows',
        comprobar: async () =>
          (await ocrAvailable().catch(() => false))
            ? { ok: true }
            : { ok: false, detalle: 'no disponible' },
      });
    if (necesitaIdle(motivosIdle()))
      checks.push({ nombre: 'Vigilancia del correo', comprobar: async () => ({ ok: true }) });
    void informarLevantado(paths.state, checks, (text) =>
      telegram.send({ channel: 'telegram', account: telegram.account, chatId: owner, text }),
    ).catch((err: unknown) =>
      log.warn('pausa: informe de levantar no enviado', { err: String(err) }),
    );
  }, 15_000).unref();
  log.info('daemon running', {
    wake: currentWake()?.isRunning() ?? false,
    wakeWord,
    tvButton: currentTvButton()?.port ?? null,
    rememberedAudio: recall.size,
  });
  await lifecycle.done;
  return 0;
}

/**
 * Best-effort write to the episodic memory.
 *
 * Memory bookkeeping must never be what fails a turn: a broken table is a log
 * line, not an "Algo falló" in the middle of something the user asked for.
 */
function safeRemember(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    log.warn('memory bookkeeping failed', { err });
  }
}

/**
 * Lowercase and strip accents, so "mañana" and "manana" match the same pattern.
 * Only used for matching; stored text keeps the user's own spelling.
 */

/**
 * The four preference words the instinct category was designed for. Broader
 * matching would record noise as instinct and dilute the confidence counts.
 */
const PREFERENCE_MARKERS = /\b(prefiero|me gusta\w*|siempre|nunca)\b/iu;

/** Ventana de la agenda del vigilante: las caducidades avisan a 30 días. */
const VIGILANTE_AGENDA_DAYS = 35;

/**
 * What this turn teaches the instinct store: a stated preference in the user's
 * own words, and the tool sequence that actually happened. The raw text, not a
 * paraphrase, so a repeated pattern raises its own confidence instead of forking
 * into a near-duplicate.
 */
export function instinctsFromTurn(
  userText: string,
  toolNames: readonly string[],
): Array<{ pattern: string; category: 'pref' | 'seq' }> {
  const out: Array<{ pattern: string; category: 'pref' | 'seq' }> = [];
  const said = userText.trim();
  if (said && PREFERENCE_MARKERS.test(said)) {
    // Solo la frase con el marcador, no el mensaje entero: «haz X. Prefiero
    // respuestas cortas. Gracias» y «prefiero respuestas cortas» deben
    // reforzar el mismo instinto, no crear dos que nunca maduran.
    const clause =
      said
        .split(/(?<=[.!?;])\s+|\n+/)
        .map((s) => s.trim().replace(/[.!?]+$/, ''))
        .find((s) => PREFERENCE_MARKERS.test(s)) ?? said;
    out.push({ pattern: sliceSafe(clause, 200), category: 'pref' });
  }
  // One tool call is an action; two or more in a row is a way of working.
  // Duplicados consecutivos fuera: browser,browser,shell = browser,shell.
  const seq = toolNames.filter((name, i) => i === 0 || name !== toolNames[i - 1]);
  if (seq.length >= 2) {
    out.push({ pattern: seq.join(' -> '), category: 'seq' });
  }
  return out;
}

/**
 * A promise with a date in it, shaped for the follow-up tracker.
 *
 * Detection reuses `detectMemoryWorthy` on purpose: the sentence worth keeping
 * ("voy a pagar el seguro el viernes") is the sentence carrying the promise, and
 * one detector keeps memory and follow-ups in step. A durable statement with no
 * date at all is memory, not a follow-up, and comes back as null.
 */
export function followupFromMessage(
  text: string,
  now = Date.now(),
): { subject: string; dueAt: number } | null {
  const nudge = detectMemoryWorthy(text);
  if (!nudge.worth || !hasDateSignal(text)) return null;
  // The clause the nudge already quoted is the best subject: it is what the user
  // will recognise in /pendientes.
  const first = nudge.suggestion.indexOf('"');
  const last = nudge.suggestion.lastIndexOf('"');
  const quoted = first >= 0 && last > first ? nudge.suggestion.slice(first + 1, last) : '';
  const subject = sliceSafe((quoted || text.trim()).replace(/\s+/g, ' '), 160);
  return { subject, dueAt: estimateDueAt(text, now) };
}

/**
 * The whole /memory reply, free of I/O so its canary runs against a real
 * MemoryStore without a daemon. The scope is thread.key — the same one the
 * turn context and the memory tool use (chatKey#thread). Any other scope
 * answers "No recuerdo nada" with a full memory, which is exactly the bug
 * the audit flagged.
 */
export function runMemoryCommand(memory: MemoryStore, scope: string): string {
  const entries = memory.allIn(memoryScopesFor(scope).read);
  const scopes = memory.scopes();
  return entries.length
    ? [
        `Recuerdo ${entries.length} ${entries.length === 1 ? 'cosa' : 'cosas'}:`,
        ...entries.map((e) => `- [${e.id}] ${e.text}`),
      ].join('\n')
    : `No recuerdo nada todavía. Lo aprenderé sobre la marcha. (${scopes.length} ${scopes.length === 1 ? 'conversación' : 'conversaciones'} con memoria)`;
}

/**
 * /vigilando: las páginas vigiladas del chat, con cabecera «Páginas vigiladas: N»
 * (en negrita en Telegram vía isWatchListTitle; el resto es texto del usuario).
 */
/**
 * /vigilando: un botón «🗑 Dejar de vigilar …» por página (hasta 8), que equivale a
 * escribir /dejar_de_vigilar <id>. Sin páginas, sin botones.
 */
/**
 * /cron (lista): un botón por rutina programada (hasta 8), «⏸ Pausar …» si está
 * activa y «▶️ Reanudar …» si está en pausa; equivalen a escribir /cron pausa|reanudar
 * <nombre>. Borrar no tiene botón: sigue pidiendo escribirlo.
 */
/**
 * Aviso de un recordatorio: «✅ Hecho» (lo da por visto), «⏰ +1h» (otro igual dentro
 * de una hora) y «🌅 Mañana 9:00» (otro igual mañana a las 9). Ninguno borra nada. `id` es el de FiredReminders.
 */
export function reminderButtons(id: string): Array<{ label: string; action: string }> | undefined {
  const buttons = [
    commandButton('✅ Hecho', 'recordatorios', id, 'hecho'),
    commandButton('⏰ +1h', 'recordatorios', id, 'pospone'),
    commandButton('🌅 Mañana 9:00', 'recordatorios', id, 'manana'),
  ].filter((x): x is { label: string; action: string } => x !== undefined);
  return buttons.length ? buttons : undefined;
}

/**
 * /compara: «👀 Vigilar» equivale a /vigila <ese enlace>. El botón lleva el id corto de
 * CompareWatchLinks, nunca el enlace.
 */
export function compareWatchButtons(
  id: string,
  target?: { id: string; cents: number },
): Array<{ label: string; action: string }> | undefined {
  const b = [
    commandButton('👀 Vigilar', 'vigila', id, 'enlace'),
    target
      ? commandButton(`🎯 Avisar si baja a ${eur(target.cents)}`, 'vigila', target.id, 'enlace')
      : undefined,
  ].filter((x): x is { label: string; action: string } => x !== undefined);
  return b.length ? b : undefined;
}

/**
 * Segundo botón de /compara: vigilar la ficha con objetivo = el mejor precio hallado en
 * otra tienda (suggestedTargetCents). Devuelve [] si no hay objetivo que proponer.
 */
export function compareTargetButton(
  report: CompareReport,
  remember: (targetCents: number) => string,
): [] | [{ id: string; cents: number }] {
  const cents = suggestedTargetCents(report);
  return cents === undefined ? [] : [{ id: remember(cents), cents }];
}

/** Hora corta de Madrid para «no te aviso hasta …». */
function fmtMuteUntil(ms: number): string {
  return new Intl.DateTimeFormat('es-ES', {
    timeZone: 'Europe/Madrid',
    weekday: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(ms);
}

/** `/vigila silenciar <id>` (botón «🔕 Silenciar 1 día») y `/vigila avisar <id>`. */
export function vigilaSilenceArgs(
  raw: string,
): { action: 'silenciar' | 'avisar'; id: string } | null {
  const m = /^(silenciar|avisar) ([A-Za-z0-9_-]{1,40})$/.exec(raw.trim());
  if (!m?.[1] || !m[2]) return null;
  return { action: m[1] as 'silenciar' | 'avisar', id: m[2] };
}

/**
 * Respuesta a `/vigila silenciar|avisar <id>`. Tras silenciar lleva «🔔 Avisar otra vez»
 * (= `/vigila avisar <id>`) y tras avisar otra vez «🔕 Silenciar 1 día»: ninguno borra nada.
 */
export function vigilaSilenceReply(
  action: 'silenciar' | 'avisar',
  w: { id: string; label: string; url: string; mutedUntil: number } | null | undefined,
): { text: string; buttons: Array<{ label: string; action: string }> } {
  if (!w) return { text: 'No encuentro esa vigilancia en este chat.', buttons: [] };
  const name = w.label || w.url;
  if (action === 'avisar') {
    const mute = commandButton('🔕 Silenciar 1 día', 'vigila', w.id, 'silenciar');
    return { text: `🔔 Vuelvo a avisarte de ${name}.`, buttons: mute ? [mute] : [] };
  }
  const again = commandButton('🔔 Avisar otra vez', 'vigila', w.id, 'avisar');
  return {
    text: `🔕 Silenciada 1 día: ${name}. Sigo leyendo el precio, pero no te aviso hasta ${fmtMuteUntil(w.mutedUntil)}.${again ? ' Si quieres que vuelva a avisarte antes, pulsa «🔔 Avisar otra vez».' : ''}`,
    buttons: again ? [again] : [],
  };
}

/**
 * `/precio silenciar|avisar <clave>`: botones de avisos del vigilante automático de precios
 * (barrido de tiendas), que se quitó el 31-oct-2026. Solo se reconocen para contestar claro.
 */
export function precioMuteArgs(
  raw: string,
): { action: 'silenciar' | 'avisar'; key: string } | null {
  const m = /^(silenciar|avisar) ([0-9a-f]{8})$/.exec(raw.trim());
  if (!m?.[1] || !m[2]) return null;
  return { action: m[1] as 'silenciar' | 'avisar', key: m[2] };
}

/** Respuesta a un botón o una orden del vigilante automático de precios, que ya no existe. */
export const PRICE_SWEEP_REMOVED_TEXT =
  'El vigilante de precios automático se ha quitado; puedo vigilar un enlace concreto si me lo pasas.';

/**
 * Respuesta de «no he podido …» para el chat: conserva un error ya en castellano, dice claro
 * si falta un programa en el PC y nunca pega salida técnica (ffmpeg, rutas, JSON, pilas).
 */
/** Qué no se pudo hacer, por sitio de cli.ts que antes pegaba err.message crudo. */
export const OWNER_FAIL_WHAT = {
  clip: 'No he podido grabar el clip',
  perfil: 'No lo he guardado',
  skill: 'No he podido instalarla',
  directo: 'No he podido abrir la vista en directo',
  camaraMicro: 'No he podido grabar cámara y micrófono',
} as const;

/** Aviso al dueño en castellano: conserva motivos en castellano, oculta texto técnico. */
export function ownerFailNote(kind: keyof typeof OWNER_FAIL_WHAT, err: unknown): string {
  return failedReply(OWNER_FAIL_WHAT[kind], err);
}

/**
 * Errores de archivo de Node (ENOENT, EACCES…) en castellano y sin la ruta entera:
 * antes la respuesta al dueño era «ENOENT: no such file or directory, open 'C:\\…'».
 */
function fileErrorReason(raw: string): string | null {
  const m = /\b(ENOENT|EACCES|EPERM|EBUSY)\b[^']*'([^']+)'/.exec(raw);
  if (!m) return null;
  const name = (m[2] ?? '').split(/[\\/]/).pop() || 'un archivo';
  if (m[1] === 'ENOENT') return `falta el archivo «${name}» en el PC.`;
  if (m[1] === 'EBUSY')
    return `«${name}» está en uso por otro programa; ciérralo y prueba otra vez.`;
  return `Windows no me deja abrir «${name}» (permiso denegado o lo tiene otro programa).`;
}

/**
 * Lo que llega al modelo de una nota de voz: marcada como transcrita (una palabra mal
 * oída no es algo que el dueño escribió) y, si es un reenvío, marcada como de otra
 * persona; sin esa marca, el audio reenviado de un amigo parecía una orden del dueño.
 */
export function voiceNotePrompt(
  heard: { text: string; truncated?: boolean; count?: number },
  forwardedFrom?: string,
  caption?: string,
): string {
  const what =
    heard.count && heard.count > 1 ? `${heard.count} audios transcritos` : 'Nota de voz transcrita';
  const voice = `[${what}${heard.truncated ? ' (audio largo: solo los primeros 15 minutos)' : ''}] ${heard.text}`;
  // El texto que acompañaba al audio se perdía. Si es tuyo va delante, como tus palabras;
  // si el audio es reenviado, va dentro de la marca del reenvío, como lo demás del otro.
  const said = caption?.trim() ?? '';
  if (forwardedFrom) {
    const theirs = said.startsWith(forwardedFrom) ? said.slice(forwardedFrom.length).trim() : said;
    return [forwardedFrom, theirs, voice].filter(Boolean).join('\n');
  }
  return said ? `${said}\n${voice}` : voice;
}

/**
 * Añade la cita del mensaje respondido delante del texto, salvo que ese mensaje ya esté en
 * la conversación (`linked`). Va marcada como cita: los comandos y las respuestas «sí»
 * se siguen leyendo solo del texto del dueño, que no cambia.
 */
export function withReplyQuote(
  prompt: string,
  quote: string | undefined,
  linked: boolean,
  part?: string,
): string {
  const head = [quote && !linked ? quote : '', part ?? ''].filter(Boolean).join('\n');
  return head ? `${head}\n${prompt}` : prompt;
}

/** Un documento del mensaje, con la referencia con la que se indexa su transcripción. */
export interface InboundDocument extends AlbumDocument {
  ref: string;
}

/**
 * El documento del mensaje y, si llegó en un álbum (varios ficheros a la vez), el resto,
 * en orden: se leen todos en el mismo turno.
 */
export function inboundDocuments(inbound: Inbound): InboundDocument[] {
  if (!inbound.documentFileId) return [];
  return [
    {
      fileId: inbound.documentFileId,
      mimeType: inbound.documentMimeType,
      name: inbound.documentName,
      sizeBytes: inbound.documentSizeBytes,
      ref: inbound.messageId,
    },
    ...(inbound.albumDocuments ?? []).map((d) => ({ ...d, ref: d.fileId })),
  ];
}

/** Nota para el modelo: el álbum traía vídeos o GIF que no se ven. */
export function albumVideosNote(count: number): string {
  const what = count === 1 ? 'un vídeo o GIF' : `${count} vídeos o GIF`;
  return `[Álbum: traía también ${what} que no puedo ver; solo vi las fotos y el texto.]`;
}

/** Los ficheros que lee «/ocr»: el documento o la foto, y el resto si llegó en un álbum. */
export function ocrFiles(inbound: Inbound): Array<{ fileId: string; name?: string }> {
  const docs = inboundDocuments(inbound);
  if (docs.length) return docs.map((d) => ({ fileId: d.fileId, name: d.name }));
  if (!inbound.photoFileId) return [];
  return [inbound.photoFileId, ...(inbound.albumPhotoFileIds ?? [])].map((fileId) => ({ fileId }));
}

/**
 * Pasa el OCR a cada fichero, uno detrás de otro. Con uno solo, lo de siempre; con un
 * álbum, cada resultado va numerado («(2/3) …») y uno que no baja no para los demás.
 */
export async function ocrEachFile(
  files: ReadonlyArray<{ fileId: string; name?: string }>,
  deps: {
    download: (id: string) => Promise<Buffer | Uint8Array | null>;
    run: (
      bytes: Buffer,
      name: string | undefined,
    ) => Promise<{ message: string; files: ReadonlyArray<{ bytes: Buffer; filename: string }> }>;
    sendFile: (f: { bytes: Buffer; filename: string }) => Promise<unknown>;
    say: (text: string) => Promise<unknown>;
  },
): Promise<void> {
  const many = files.length > 1;
  let announced = false;
  let missing = 0;
  for (const [i, f] of files.entries()) {
    const bytes = await deps.download(f.fileId).catch(() => null);
    if (!bytes) {
      missing += 1;
      continue;
    }
    if (!announced) {
      announced = true;
      await deps.say(
        many
          ? `Recibidos ${files.length}, los estoy procesando uno a uno. Si tienen muchas páginas tarda unos minutos.`
          : 'Recibido, lo estoy procesando. Si tiene muchas páginas tarda unos minutos.',
      );
    }
    const result = await deps.run(Buffer.from(bytes), f.name);
    for (const out of result.files) await deps.sendFile(out);
    await deps.say(many ? `(${i + 1}/${files.length}) ${result.message}` : result.message);
  }
  if (missing) {
    await deps.say(
      many
        ? `${missing} de ${files.length} no los he podido bajar (Telegram solo me deja hasta 20 MB). Si alguno es más grande, pártelo.`
        : 'No he podido bajar el archivo (Telegram solo me deja hasta 20 MB). Si es más grande, pártelo.',
    );
  }
}

/**
 * Descarga el resto de fotos de un álbum. Una que falla no tumba las demás: se cuenta,
 * para decir al modelo cuántas no vio.
 */
/** Un audio más de un álbum, ya transcrito (o por qué no). */
export interface AlbumAudioHeard {
  audio: AlbumAudio;
  heard?: { text: string; truncated?: boolean };
  failed?: 'download' | 'transcribe';
}

/** Transcribe el resto de audios de un álbum; uno que falla se cuenta y no tumba los demás. */
export async function transcribeAlbumAudios(
  audios: readonly AlbumAudio[],
  download: (fileId: string) => Promise<Buffer | null>,
  transcribe: (bytes: Buffer, mimeType?: string) => Promise<{ text: string; truncated?: boolean }>,
): Promise<AlbumAudioHeard[]> {
  const out: AlbumAudioHeard[] = [];
  for (const audio of audios) {
    const bytes = await download(audio.fileId).catch(() => null);
    if (!bytes) {
      out.push({ audio, failed: 'download' });
      continue;
    }
    try {
      out.push({ audio, heard: await transcribe(bytes, audio.mimeType) });
    } catch {
      out.push({ audio, failed: 'transcribe' });
    }
  }
  return out;
}

/**
 * Lo oído de cada audio de un álbum queda con el suyo: en la lista de audios recientes
 * (para «suéltame el que hablaba de…») y en la memoria, por su message_id. Antes solo el
 * primero quedaba con su texto y el resto se indexaba con el file_id de Telegram. Un
 * fallo al indexar uno no tumba los demás.
 */
export function keepAlbumTranscripts(
  rest: readonly AlbumAudioHeard[],
  deps: {
    recall: (messageId: string, text: string) => void;
    index: (id: string, text: string) => void;
    warn: (err: unknown) => void;
  },
): void {
  for (const r of rest) {
    if (!r.heard) continue;
    const id = r.audio.messageId ?? r.audio.fileId;
    if (r.audio.messageId) deps.recall(r.audio.messageId, r.heard.text);
    try {
      deps.index(id, r.heard.text);
    } catch (err) {
      deps.warn(err);
    }
  }
}

/** Junta lo oído del primer audio y del resto del álbum, numerado («(2/3) …»). */
export function albumHeard<T extends { text: string; truncated?: boolean }>(
  first: T,
  rest: readonly AlbumAudioHeard[],
  firstIsVideo?: boolean,
): T & { count: number } {
  const n = rest.length + 1;
  // El sonido de un vídeo lo dice en su línea: el modelo no lo toma por una nota de voz.
  const tag = (i: number, video?: boolean) => `(${i}/${n}${video ? ', sonido de un vídeo' : ''})`;
  const lines = [`${tag(1, firstIsVideo)} ${first.text}`];
  for (const [i, r] of rest.entries()) {
    const said = r.heard
      ? r.heard.text
      : r.failed === 'download'
        ? '[no se pudo descargar]'
        : '[no se pudo transcribir]';
    lines.push(`${tag(i + 2, r.audio.video)} ${said}`);
  }
  return {
    ...first,
    text: lines.join('\n'),
    truncated: first.truncated || rest.some((r) => r.heard?.truncated) || undefined,
    count: n,
  };
}

export async function downloadAlbumPhotos(
  ids: readonly string[],
  download: (id: string) => Promise<Buffer | null>,
): Promise<{ photos: Array<{ id: string; data: Buffer }>; missing: number }> {
  const photos: Array<{ id: string; data: Buffer }> = [];
  for (const id of ids) {
    const data = await download(id).catch(() => null);
    if (data) photos.push({ id, data });
  }
  return { photos, missing: ids.length - photos.length };
}

/**
 * Nota para el modelo cuando un audio enviado como archivo no se transcribe: antes
 * llevaba el `err.message` crudo (inglés, rutas) y el modelo lo repetía al dueño.
 */
export function forwardedAudioFailNote(label: string, err: unknown): string {
  return `[Audio reenviado: ${label}. ${failedReply('No se pudo transcribir', err)}]`;
}

export function failedReply(what: string, err: unknown): string {
  // Los fallos de la voz ya vienen en castellano: sin el «SttError:» que añadía friendlyError.
  if (err instanceof SttError) return `${what}: ${err.message}`;
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const missing = /\bspawn (\S+) ENOENT\b/.exec(raw)?.[1];
  if (missing) return `${what}: no encuentro «${missing.split(/[\\/]/).pop()}» instalado en el PC.`;
  const fsReason = fileErrorReason(raw);
  if (fsReason) return `${what}: ${fsReason}`;
  const friendly = friendlyError(err, `${what}: `);
  if (friendly.startsWith(`${what}: `)) return friendly;
  if (/^(?:Algo ha fallado|Se me ha roto algo)/.test(friendly)) {
    return `${what}. Algo ha fallado por mi parte; vuelve a intentarlo en un momento.`;
  }
  return `${what}. ${friendly}`;
}

/** Aviso al dueño cuando falla la copia de seguridad diaria: motivo en castellano, sin texto técnico. */
export function backupFailedNotice(err: unknown): string {
  if (err instanceof BackupMirrorError) return backupMirrorNotice(err);
  const base = 'No he podido hacer la copia de seguridad de hoy';
  const retry = 'Lo reintento en unos minutos.';
  const code = (err as { code?: unknown } | null)?.code;
  const probe = `${err instanceof Error ? err.message : String(err ?? '')} ${typeof code === 'string' ? code : ''}`;
  if (/\bENOSPC\b/.test(probe))
    return `${base}: el disco está lleno. Libera espacio; lo reintento en unos minutos.`;
  if (/\b(?:EACCES|EPERM)\b/.test(probe)) {
    return `${base}: no tengo permiso para escribir en la carpeta de copias. ${retry}`;
  }
  if (/\bEBUSY\b/.test(probe)) return `${base}: había un archivo en uso. ${retry}`;
  const friendly = failedReply(base, err);
  if (friendly.startsWith(`${base}: `)) return `${friendly.replace(/\.?$/, '.')} ${retry}`;
  return `${base}: algo ha fallado por mi parte. ${retry}`;
}

const PAGE_ALERT_KINDS: ReadonlySet<CheckOutcome['kind']> = new Set([
  'changed',
  'target',
  'drop',
  'restock',
  'soldout',
]);

/**
 * Aviso de una página vigilada, o null si no hay nada que decir o está silenciada
 * («🔕 Silenciar 1 día»). Los avisos de precio llevan ese botón: no borra nada, solo
 * calla esta página 24 h (y /vigila avisar <id> lo deshace).
 */
export function pageNotice(
  w: PageWatch,
  outcome: CheckOutcome,
  now: number,
): { text: string; buttons: Array<{ label: string; action: string }> } | null {
  const text = describeChange(w, outcome);
  if (!text || w.mutedUntil > now) return null;
  const mute = PAGE_ALERT_KINDS.has(outcome.kind)
    ? commandButton('🔕 Silenciar 1 día', 'vigila', w.id, 'silenciar')
    : undefined;
  return { text, buttons: mute ? [mute] : [] };
}

/** Lo que equivale a escribir: «/vigila <enlace>» o «/vigila <enlace> objetivo=12,34€». */
export function vigilaArgsFromCompare(hit: { url: string; targetCents?: number }): string {
  if (hit.targetCents === undefined) return hit.url;
  const euros = Math.floor(hit.targetCents / 100);
  const cents = String(hit.targetCents % 100).padStart(2, '0');
  return `${hit.url} objetivo=${euros},${cents}€`;
}

export function cronListButtons(
  list: ReadonlyArray<{ name: string; kind: string; schedule?: string | null; enabled: boolean }>,
): Array<{ label: string; action: string }> | undefined {
  const buttons = list
    .filter((r) => r.kind === 'schedule' && r.schedule)
    .slice(0, 8)
    .map((r) =>
      r.enabled
        ? commandButton(`⏸ Pausar ${r.name}`, 'cron', r.name, 'pausa')
        : commandButton(`▶️ Reanudar ${r.name}`, 'cron', r.name, 'reanudar'),
    )
    .filter((b): b is { label: string; action: string } => b !== undefined);
  return buttons.length ? buttons : undefined;
}

export function watchStopButtons(
  list: ReadonlyArray<{ id: string; label: string; url: string }>,
): Array<{ label: string; action: string }> | undefined {
  const buttons = list
    .slice(0, 8)
    .map((w) => commandButton(`🗑 Dejar de vigilar ${w.label || w.url}`, 'dejar_de_vigilar', w.id))
    .filter((b): b is { label: string; action: string } => b !== undefined);
  return buttons.length ? buttons : undefined;
}

/**
 * /vigilando: por página, «📈 Precio …» (enseña su ficha, como /precio <id>) y al lado
 * «🗑 Dejar de vigilar …»; cada pareja va en su propia fila del teclado.
 */
export function watchListButtons(
  list: ReadonlyArray<{ id: string; label: string; url: string }>,
): Array<{ label: string; action: string }> | undefined {
  const buttons = (watchStopButtons(list) ?? []).flatMap((stop) => {
    const id = stop.action.slice(stop.action.lastIndexOf(' ') + 1);
    const w = list.find((x) => x.id === id);
    const price = w ? commandButton(`📈 Precio ${w.label || w.url}`, 'precio', w.id) : undefined;
    return price ? [price, stop] : [stop];
  });
  return buttons.length ? buttons : undefined;
}

/**
 * /vigilancias en Telegram: la vista única de `pa vigilancias` limitada a este chat (y
 * lo global), con cabeceras en negrita y un «📈 Precio …» de solo lectura por página
 * vigilada (hasta 8; equivale a /precio <id>). Nada de borrar con un toque.
 */
/** Nombre legible de cada lista de collectWatches (sus errores empiezan por «<lista>: »). */
const OVERVIEW_SOURCE_NAMES: Record<string, string> = {
  páginas: 'páginas vigiladas',
  ojo: 'ojo de águila',
  rutinas: 'rutinas',
};

/**
 * Nota de /vigilancias cuando alguna lista no se pudo leer: dice cuáles (sin el detalle
 * del error, que puede llevar rutas del PC) para que se sepa qué falta en la vista.
 */
export function vigilanciasErrorNote(errors: readonly string[]): string {
  if (!errors.length) return '';
  const names = [
    ...new Set(
      errors.map((e) => {
        const key = e.split(':')[0]?.trim() ?? '';
        return OVERVIEW_SOURCE_NAMES[key] ?? (key || 'otra lista');
      }),
    ),
  ];
  return `\n\n⚠️ No he podido leer: ${names.join(', ')}. Lo que sale arriba puede estar incompleto; \`pa vigilancias\` en el PC da el detalle.`;
}

export function vigilanciasReply(
  entries: readonly OverviewEntry[],
  chatId: string,
  now: number = Date.now(),
): { text: string; buttons: Array<{ label: string; action: string }> | undefined } {
  const shown = forChat(entries, chatId, 'telegram');
  const buttons = shown
    .filter((e) => e.kind === 'pagina')
    .slice(0, 8)
    .map((e) => commandButton(`📈 Precio ${e.label || e.target}`, 'precio', e.id))
    .filter((b): b is { label: string; action: string } => b !== undefined);
  // ⏸/▶️ de las rutinas de ESTE chat (las globales no: /cron solo ve las del chat). Lo
  // mismo que los botones de /cron: pausar no borra nada y se deshace con «Reanudar».
  const routines =
    cronListButtons(
      shown
        .filter((e) => e.kind === 'rutina' && e.scope.startsWith('telegram:'))
        .map((e) => ({ name: e.label, kind: 'schedule', schedule: e.target, enabled: e.enabled })),
    ) ?? [];
  buttons.push(...routines);
  return {
    text: marksWithTitles(formatOverview(shown, now), isOverviewTitle),
    buttons: buttons.length ? buttons : undefined,
  };
}

export function formatWatchList(list: readonly PageWatch[]): string {
  if (!list.length)
    return 'No estoy vigilando ninguna página. Pásame un enlace y te aviso si cambia el precio.';
  return [
    `Páginas vigiladas: ${list.length}`,
    ...list.map(
      (w) =>
        `${w.id} - ${w.label || w.url} - último valor: ${watchValueText(w.lastValue)}` +
        `${w.targetCents !== null ? ` - objetivo ${eur(w.targetCents)}` : ''}` +
        `${w.dropPct !== null ? ` - aviso si baja un ${w.dropPct} %` : ''}`,
    ),
  ].join('\n');
}

/**
 * F15 `/skills buscar <texto>`: busca en el índice JSON de PA_SKILLS_INDEX_URL.
 * Lista nombre + URL; «la 2» o el enlace como respuesta la instala (con su revisión).
 */
export async function skillsSearchReply(
  query: string,
  indexUrl: string | undefined,
  fetchImpl?: typeof fetch,
  /** Con resultados: «¿Instalo alguna?» espera el número como respuesta. */
  onHits?: (hits: readonly SkillIndexEntry[]) => void,
): Promise<string> {
  const q = query.trim();
  if (!q) return '¿Qué habilidad busco?';
  if (!indexUrl?.trim()) {
    return 'No hay índice de skills configurado. Pon PA_SKILLS_INDEX_URL=https://… (un JSON con [{ "name", "url", "description" }]) en .env.';
  }
  try {
    const entries = await fetchSkillIndex(indexUrl.trim(), { fetchImpl });
    const hits = searchSkillIndex(entries, q);
    if (hits.length) onHits?.(hits);
    return formatSkillSearch(q, hits);
  } catch (err) {
    return failedReply('No he podido leer el índice de skills', err);
  }
}

/**
 * A short, human-readable description of one tool call, for the action log.
 *
 * Deliberately coarse. The log is a record of *what happened*, and the argument list
 * of a tool call is the single most dangerous thing to write into a plaintext file:
 * a shell command can carry a token, `mail send` carries a recipient, `fill` carries
 * whatever the user is typing into a password box. Everything that reaches this log
 * goes through `redact`, and the summary is capped, so a line in the log can be read
 * aloud over Telegram without thinking about it first.
 *
 * The tool name alone is not enough ("browser, browser, browser"), so the last
 * summary the agent reported is used as the detail when there is one.
 */
function summarizeToolUse(summary: string): string {
  const detail = sliceSafe(summary.replace(/\s+/g, ' '), 120).trim();
  // `redact` blanks any value that looks like a secret whatever the key is called,
  // so passing the summary under a neutral key still gets it scrubbed.
  return redact({ detail }).detail as string;
}

/**
 * True only when node was asked to run THIS file. Tests import helpers from this
 * module (see test/newfeatures.test.ts) and must not boot anything: the old
 * unconditional call ran `main` on import, which walked into `assertNotRunning`
 * and printed "another agent is already running" into every test run.
 *
 * Las rutas se comparan RESUELTAS (realpath): con `npm link`, `pnpm link` o
 * cualquier instalacion por symlink/junction, argv[1] trae la ruta del link
 * (node_modules\personal-agent\...) mientras que import.meta.url trae la ruta
 * real del repo. Sin realpath la comparacion falla, isEntrypoint devuelve false
 * y el CLI sale con codigo 0 sin hacer NADA (silencioso). Ver tests/entrypoint.
 */
function isEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const resolveReal = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const entryUrl = pathToFileURL(resolveReal(entry)).href;
  const selfUrl = pathToFileURL(resolveReal(fileURLToPath(import.meta.url))).href;
  // Windows paths are case-insensitive and the drive letter's case depends on how
  // the process was launched, so an exact URL match alone would miss its own entry.
  return selfUrl === entryUrl || selfUrl.toLowerCase() === entryUrl.toLowerCase();
}

/**
 * Ejecuta el CLI con estos argumentos. La llaman `node dist/cli.js` (abajo) y la
 * entrada mínima dist/pa.js (src/pa.ts), que antes activa la caché de compilación.
 */
export function runCli(argv: string[]): void {
  // Set exitCode and let Node drain on its own. Calling process.exit() here trips a
  // libuv assertion on Windows ("!(handle->flags & UV_HANDLE_CLOSING)") because the
  // provider stream may still be tearing down its socket at that instant.
  main(argv)
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      // Al registro, no a la consola: en la terminal solo la frase de cliFatalMessage.
      logFile.error('fatal', { err });
      process.stderr.write(`${cliFatalMessage(err)}\n`);
      process.exitCode = 1;
    });
}

if (isEntrypoint()) runCli(process.argv.slice(2));
