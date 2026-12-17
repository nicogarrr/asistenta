/**
 * Comandos de pantalla, temas y aprendizaje fuera de cli.ts (troceo
 * fase 9): captura del PC/página/tele (sendScreenShot, /screen),
 * /watch, /topic, /topics (y sus atajos por palabras) y /learn.
 * Misma lógica y mismos textos; los subsistemas del daemon entran
 * inyectados y los mapas compartidos (watching, threads, activeTopic)
 * son los mismos objetos que usa cli.ts. startLiveView/stopLiveView
 * (comandos-directo) y enqueue nacen después en serveCommand: entran
 * como getters y se leen en cada uso, sin TDZ.
 */

import { readFileSync, rmSync } from 'node:fs';
import type { BrowserService } from '../browser/service.js';
import type { TelegramChannel } from '../channels/telegram.js';
import { chatKey, type Inbound } from '../channels/types.js';
import type { Config } from '../config.js';
import type { Store } from '../db.js';
import type { PlaybookStore } from '../gestor/playbooks.js';
import type { LearnRecorder } from '../learn.js';
import { log } from '../log.js';
import { forgetLearnedRule, forgetRuleWords } from '../memory/learned-rules.js';
import { type abrirMemoriaPrincipal, memoryScopesFor } from '../memory.js';
import { DESKTOP_OFF_MESSAGE } from '../platform.js';
import { tvToolDeps } from '../plugins/tv.js';
import { canonicalMacroName, detectMacroParams, isMacroName } from '../routines.js';
import { recordScreen } from '../screen/recorder.js';
import type { WindowsScreen } from '../screen/windows.js';
import { type WebDemoRecorder, webDemoFollowUp } from '../teach-demo-web.js';
import { backToMainAnswer, topicReadyText } from '../temas.js';
import { explainTvError } from '../tools/tv.js';
import { screenTvCapture } from '../tv/screen-tv.js';
import { vaultSnapshotValues } from '../vault.js';
import { capturaDeLaPagina } from './captura-tarea.js';
import type { SayFn } from './comandos-correo-ojo.js';
import { capturePageIfOpen } from './command-parse.js';
import { ownerFailNote } from './owner-notices.js';
import { learnNameAnswer, type PreguntasPendientes, SI_RESPUESTA } from './pregunta-pendiente.js';
import type { DurableMessageThread } from './reply-threads.js';
import type { Thread } from './thread-tools.js';
import { summarizeTranscript } from './transcript-summary.js';

export interface ComandosPantallaTemasDeps {
  say: SayFn;
  telegram: TelegramChannel;
  config: Config;
  store: Store;
  screen: WindowsScreen;
  desktop: boolean;
  browsers: Map<string, BrowserService>;
  browserFor: (threadKey: string) => BrowserService;
  watching: Map<string, Promise<void>>;
  threads: Map<string, Thread>;
  activeTopic: Map<string, string>;
  messageThread: DurableMessageThread;
  getOrCreateThread: (chatKey: string, name: string, label: string) => Promise<Thread>;
  resolveThread: (inbound: Inbound) => Promise<Thread>;
  memory: ReturnType<typeof abrirMemoriaPrincipal>;
  preguntas: PreguntasPendientes;
  learning: LearnRecorder;
  webDemo: WebDemoRecorder;
  playbooks: PlaybookStore;
  /** Tardías: getters en el cableado, se leen en cada uso. */
  startLiveView: (
    inbound: Inbound,
    source: 'screen' | 'camera',
    intervalMs: number,
    maxMs: number,
    opts?: { announce?: boolean },
  ) => Promise<string>;
  stopLiveView: (chatId: string) => void;
  enqueue: <T>(thread: Thread, task: () => Promise<T>) => Promise<T>;
}

export function createComandosPantallaTemas(deps: ComandosPantallaTemasDeps) {
  const {
    say,
    telegram,
    config,
    store,
    screen,
    desktop,
    browsers,
    browserFor,
    watching,
    threads,
    activeTopic,
    messageThread,
    getOrCreateThread,
    resolveThread,
    memory,
    preguntas,
    learning,
    webDemo,
    playbooks,
  } = deps;
  // Tardías vía deps: desestructurarlas aquí leería el getter antes de
  // que existan en serveCommand (TDZ); el envoltorio lee en cada uso.
  const startLiveView: ComandosPantallaTemasDeps['startLiveView'] = (...args) =>
    deps.startLiveView(...args);
  const stopLiveView = (chatId: string): void => deps.stopLiveView(chatId);
  const enqueue = <T>(thread: Thread, task: () => Promise<T>): Promise<T> =>
    deps.enqueue(thread, task);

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

  return {
    sendScreenShot,
    cmdScreenTv,
    cmdScreen,
    cmdWatch,
    cmdTopic,
    backToMainByWords,
    forgetRuleByWords,
    cmdTopics,
    askLearnName,
    cmdLearn,
  };
}
