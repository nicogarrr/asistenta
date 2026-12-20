/**
 * Comandos de directo y catálogo fuera de cli.ts (troceo fase 8): vista
 * en directo, /camera, /mic, /play, /status, /help, /conexiones,
 * /funciones, /expertos y /start. Misma lógica y mismos textos; los
 * subsistemas del daemon entran inyectados y los mapas compartidos
 * (liveViews, statusOn) son los mismos objetos que usa cli.ts.
 */

import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { TelegramChannel } from '../channels/telegram.js';
import { helpReply, startText, startWelcomeDue } from '../channels/telegram-help.js';
import { chatKey, type Inbound } from '../channels/types.js';
import type { RegistroConexiones } from '../conexiones/ficha.js';
import { atenderConexiones, CB_HISTORIAL } from '../conexiones/panel.js';
import type { Config } from '../config.js';
import type { BaseExpertos } from '../expertos/base.js';
import { findArea, funcionesButtons, funcionesText, TOOL_ABILITIES } from '../funciones.js';
import { log } from '../log.js';
import type { AudioRecall } from '../media/recall.js';
import { paths } from '../paths.js';
import {
  captureCameraFrame,
  consumeRecording,
  recordCamera,
  recordCameraWithMic,
  recordMicrophone,
  toPlayableAudio,
} from '../screen/media.js';
import type { WindowsScreen } from '../screen/windows.js';
import type { SkillStore } from '../skills/store.js';
import { VIDEO_EDITING_PACK } from '../skills/tutorial-video.js';
import { TutorialSkills } from '../skills/tutorials.js';
import { foldAccents } from '../text.js';
import { textoTemas } from '../tools/expertos.js';
import { playAudioFile, playbackRestoreText } from '../tools/system.js';
import {
  archivarText,
  fijarText,
  isArchiveConfirm,
  pinSubcommand,
  type SkillUsage,
  toolUseCounts,
  USO_VENTANA_MS,
  usoText,
} from '../uso-funciones.js';
import { isOwnerDm } from '../vigilante.js';
import {
  LIVE_BUSY_TEXT,
  LIVE_STOPPED_TEXT,
  liveCaption,
  liveStopAnswer,
} from '../vista-directo.js';
import type { WakeWordListener } from '../voice/wake.js';
import type { SayFn } from './comandos-correo-ojo.js';
import { failedReply, ownerFailNote } from './owner-notices.js';
import type { Thread } from './thread-tools.js';

export async function tutorialCommand(
  inbound: Inbound,
  ownerId: number | null,
  action: string,
  args: string[],
  tutorials: Pick<TutorialSkills, 'study' | 'activate' | 'discard'>,
): Promise<string | null> {
  if (!['estudiar', 'activar-tutorial', 'descartar-tutorial'].includes(action)) return null;
  if (
    !inbound.authorised ||
    inbound.isGroup ||
    inbound.forwardedFrom ||
    inbound.replyToMessageId ||
    inbound.replyQuote ||
    inbound.replyQuotePart ||
    !isOwnerDm(inbound, ownerId)
  )
    return 'Estudia o activa tutoriales desde un mensaje propio en el chat privado del dueño.';
  const [first, ...rest] = args;
  try {
    if (action === 'estudiar')
      return first
        ? await tutorials.study(first, rest)
        : 'Usa /funciones estudiar video <enlace de YouTube> [otros enlaces].';
    if (!first || rest.length) return 'Indica solo el código exacto de la vista previa.';
    return action === 'activar-tutorial' ? tutorials.activate(first) : tutorials.discard(first);
  } catch {
    return 'No pude completar la operación de tutorial. No he activado contenido nuevo por esta vía.';
  }
}

export interface ComandosDirectoDeps {
  say: SayFn;
  telegram: TelegramChannel;
  config: Config;
  screen: WindowsScreen;
  recall: AudioRecall;
  liveViews: Map<string, { timer: NodeJS.Timeout; messageId: string }>;
  statusOn: Map<string, boolean>;
  currentWake: () => WakeWordListener | null;
  withMicrophone: <T>(fn: () => Promise<T>) => Promise<T>;
  inboundFor: (thread: Thread) => Inbound;
  vigilanteOwnerId: number | null;
  conexiones: RegistroConexiones;
  skills: SkillStore;
  skillUsage: SkillUsage;
  baseExpertos: BaseExpertos;
  playbackSuppressMs: number;
  wakeTailMs: number;
}

export function createComandosDirecto(deps: ComandosDirectoDeps) {
  const {
    say,
    telegram,
    config,
    screen,
    recall,
    liveViews,
    statusOn,
    currentWake,
    withMicrophone,
    inboundFor,
    vigilanteOwnerId,
    conexiones,
    skills,
    skillUsage,
    baseExpertos,
    playbackSuppressMs,
    wakeTailMs,
  } = deps;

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
      currentWake()?.suppress(playbackSuppressMs);
      const res = await playAudioFile(playable, { volume });
      currentWake()?.suppress(wakeTailMs);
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
      currentWake()?.suppress(wakeTailMs);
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

  const tutorials = new TutorialSkills({
    directory: join(paths.state, '.tutoriales-habilidades'),
    store: skills,
    packs: [VIDEO_EDITING_PACK],
  });
  /** /funciones [área]: lo que sé hacer por áreas; el dueño en privado lo ve todo. */
  const cmdFunciones = async (inbound: Inbound, args: string): Promise<void> => {
    const view = { owner: isOwnerDm(inbound, vigilanteOwnerId) };
    // «/funciones uso» y «/funciones archivar [sí]»: lo que más usas y lo que no (dueño).
    const [sub = '', ...restWords] = args.trim().split(/\s+/);
    const subFold = foldAccents(sub.toLowerCase());
    const tutorial = await tutorialCommand(
      inbound,
      vigilanteOwnerId,
      subFold,
      restWords,
      tutorials,
    );
    if (tutorial !== null) {
      await say(inbound, tutorial, { quote: true });
      return;
    }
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
        const { readCallAudit } = await import('../audit/query.js');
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

  return {
    startLiveView,
    stopLiveByWords,
    stopLiveView,
    startLiveViewFromThread,
    stopLiveViewFromThread,
    cmdCamera,
    cmdMic,
    cmdPlay,
    cmdStatus,
    cmdHelp,
    cmdConexiones,
    cmdFunciones,
    cmdExpertos,
    cmdStart,
  };
}
