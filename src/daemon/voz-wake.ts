/**
 * Subsistema de voz, palabra de activación, botón de la tele, alertas y
 * /permisos fuera de cli.ts (troceo fase 10): handleWake, conversación por
 * voz (openSession, endSession, speakAloud), startWake/stopWake,
 * withMicrophone, handleButton/startTvButton/stopTvButton, startAlerts/stopAlerts,
 * notifyLastChat, alCaerConexion, cmdPermisos, cmdConversacion y cmdWake.
 * Misma lógica y mismos textos; los subsistemas del daemon entran inyectados.
 */

import { join } from 'node:path';
import { type AlertInbox, startAlertInbox } from '../alerts/inbox.js';
import { permisosListaReply } from '../channels/permisos-lista.js';
import type { TelegramChannel } from '../channels/telegram.js';
import { chatKey, type Inbound } from '../channels/types.js';
import { alCaerConexion } from '../conexion-caida.js';
import { loadConfig } from '../config.js';
import { recordIncomingAlert } from '../gerarai/ingest.js';
import { log } from '../log.js';
import type { WorkstreamStore } from '../memory/workstreams.js';
import { type abrirMemoriaPrincipal, panelMemoryScopeDefault } from '../memory.js';
import { paths } from '../paths.js';
import { runPermisosCommand } from '../permissions.js';
import { type AskFirstStore, runAskFirstCommand } from '../preguntar-antes.js';
import { steerChat } from '../steer.js';
import { startTvButtonListener, type TvButtonListener } from '../tv/button-listener.js';
import { vaultGet, vaultSet } from '../vault.js';
import { isOwnerDm, resolveOwnerDmChatId } from '../vigilante.js';
import { createAloudSpeaker } from '../voice/aloud.js';
import { type BargeStats, bargeFalseRate } from '../voice/barge-stats.js';
import { createBargeVadScorer } from '../voice/barge-vad.js';
import { type BargeInLevel, ConversationSession } from '../voice/conversation.js';
import { splitPhrases } from '../voice/phrases.js';
import { plainVoiceError } from '../voice/plain-error.js';
import type { createPersistentMciSpeaker, Playback } from '../voice/speaker.js';
import { SpeakerVerifier, speakerGateConfigFromEnv } from '../voice/speaker-verify.js';
import { speakerProfilesFile } from '../voice/voice-cli.js';
import type { createTtsConVozLocal } from '../voice/voz-local.js';
import {
  defaultTranscriber,
  prepareConversationTranscriber,
  stripWakeWord,
  WakeWordListener,
  wakeVadEnabled,
} from '../voice/wake.js';
import {
  CONVERSACION_OFF_HINT,
  conversacionOffAnswer,
  corteAnswer,
  corteAsk,
  MIC_CLOSED_ASK,
  MIC_OFF_TEXT,
  WAKE_AGAIN_ASK,
} from '../wake-texts.js';
import type { SayFn } from './comandos-correo-ojo.js';
import { failedReply } from './owner-notices.js';
import { type PreguntasPendientes, SI_RESPUESTA } from './pregunta-pendiente.js';
import type { DurableMessageThread } from './reply-threads.js';
import type { createRunTurn } from './run-turn.js';
import { trimForSpeech } from './speech-text.js';
import type { Thread } from './thread-tools.js';
import { tvButtonAction } from './tv-button.js';
import { voiceSideInbound, voiceUtteranceTurn } from './voice-turn.js';

export interface VozWakeChat {
  key: string;
  chatId: string;
  threadId?: string;
}

export interface VozWakeDeps {
  say: SayFn;
  telegram: TelegramChannel;
  desktop: boolean;
  wakeWord: string;
  getLastChat: () => VozWakeChat | null;
  setWakeWanted: (next: boolean) => void;
  getOrCreateThread: (chatKey: string, name: string, label: string) => Promise<Thread>;
  messageThread: DurableMessageThread;
  voiceOn: Map<string, boolean>;
  enqueue: <T>(thread: Thread, task: () => Promise<T>) => Promise<T>;
  runTurn: ReturnType<typeof createRunTurn>;
  preguntas: PreguntasPendientes;
  briefingOwner: () => string | null | undefined;
  pcSpeaker: ReturnType<typeof createPersistentMciSpeaker>;
  tts: ReturnType<typeof createTtsConVozLocal>;
  threads: Map<string, Thread>;
  cmdStop: (inbound: Inbound, panel?: number) => Promise<void>;
  bargeStats: BargeStats;
  vigilanteOwnerId: number | null;
  memory: ReturnType<typeof abrirMemoriaPrincipal>;
  workstreams: WorkstreamStore;
  approvalsDb: string;
  askFirst: AskFirstStore;
  nombreDeChat: (chat: string) => string | undefined;
}

export async function createVozWake(deps: VozWakeDeps) {
  const {
    say,
    telegram,
    desktop,
    wakeWord,
    getLastChat,
    setWakeWanted,
    getOrCreateThread,
    messageThread,
    voiceOn,
    enqueue,
    runTurn,
    preguntas,
    briefingOwner,
    pcSpeaker,
    tts,
    threads,
    cmdStop,
    bargeStats,
    vigilanteOwnerId,
    memory,
    workstreams,
    approvalsDb,
    askFirst,
    nombreDeChat,
  } = deps;

  /**
   * Wake word listener. Null until it is built (it is created after the turn
   * machinery it calls exists) and again after `/wake off`.
   */
  let wake: WakeWordListener | null = null;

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
    const chat = getLastChat();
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
    const chat = getLastChat();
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
    if (!getLastChat()) return false;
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

  const stopConversation = (): void => {
    conversationOn = false;
    endSession('apagado');
  };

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

  const openSession = (
    chat: VozWakeChat,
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
      prepareTranscriber: prepareConversationTranscriber,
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
    const chat = getLastChat();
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
    setWakeWanted(next);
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

  return {
    currentWake,
    withMicrophone,
    currentTvButton,
    sessionChatKey: () => sessionChatKey,
    activeSpeech: () => activeSpeech,
    sessionPlayback: () => sessionPlayback,
    notifyLastChat,
    startWake,
    stopWake,
    stopConversation,
    startTvButton,
    stopTvButton,
    startAlerts,
    stopAlerts,
    endSession,
    cmdPermisos,
    cmdConversacion,
    cmdWake,
  };
}
