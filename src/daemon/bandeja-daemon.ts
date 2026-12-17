/**
 * La bandeja del daemon fuera de cli.ts (troceo fase 6): store, cola de
 * procesado, resumen de la noche (digest), comando /bandeja y captura de lo
 * que llega a secas. Misma lógica y mismo orden de arranque (timer y
 * resume al crear), con los subsistemas del daemon inyectados. El store se
 * crea en cli.ts porque /previsto lo lee antes de este punto.
 */

import { join } from 'node:path';
import { detectCapture, pidioAdjunto, ultimaRespuesta } from '../bandeja/captura.js';
import {
  bandejaCommand,
  bandejaSlowSub,
  captureAndAck,
  captureOn,
  icsAviso,
} from '../bandeja/comando.js';
import {
  autoKindle,
  deliverToKindle,
  type KindleTarget,
  kindleReplyWord,
  kindleSettings,
} from '../bandeja/kindle.js';
import { type BandejaComplete, BandejaQueue, type ProcesarDeps } from '../bandeja/procesar.js';
import { bandejaMaxMinutes, type DigestDeps, startDigestTimer } from '../bandeja/resumen.js';
import { type BandejaItem, BandejaStore } from '../bandeja/store.js';
import { briefingSpeaker } from '../briefing-daily.js';
import { envOn } from '../briefing-env.js';
import type { TelegramChannel } from '../channels/telegram.js';
import { commandButton } from '../channels/telegram-shared.js';
import { chatKey, type Inbound } from '../channels/types.js';
import { CompraStore, recetaACompra } from '../compra.js';
import { createProviderHandle } from '../core/provider.js';
import { localDay, localTimeZone } from '../datecontext.js';
import { borrarEvento, crearEvento, moverEvento } from '../google/workspace.js';
import { log } from '../log.js';
import { loadAccount as loadMailAccount, sendMail } from '../mail/client.js';
import { extractText as extractDocText } from '../memory/docs.js';
import { paths } from '../paths.js';
import { sliceSafe } from '../text.js';
import {
  fetchPage,
  isFetchableResolved,
  isHostAllowed,
  parseAllowedHosts,
} from '../tools/fetch.js';
import { vaultDelete, vaultGet, vaultSet } from '../vault.js';
import { isOwnerDm } from '../vigilante.js';
import { REPLY_TTS_BUDGET_MS, speakWithin } from '../voice/tts.js';
import type { SayFn } from './comandos-correo-ojo.js';
import { trimForSpeech } from './speech-text.js';
import type { Thread } from './thread-tools.js';

export interface BandejaDaemonDeps {
  say: SayFn;
  telegram: TelegramChannel;
  vigilanteOwnerId: number | null;
  config: Parameters<typeof createProviderHandle>[0] & { downloadCookiesBrowser: string };
  desktop: boolean;
  tts: Parameters<typeof speakWithin>[0];
  threads: Map<string, Thread>;
  briefingOwner: () => string | null;
  temasDeNico: () => string[];
  sendToChat: (chatId: string, text: string) => Promise<unknown>;
  budgetBrakeActive: () => boolean;
  brakeStore: {
    noteDeferred: (
      day: string,
      kind: string,
      count?: number,
      opts?: { oncePerDay?: boolean },
    ) => void;
  };
}

export function createBandejaDaemon(deps: BandejaDaemonDeps): {
  bandejaStore: BandejaStore;
  cmdBandeja: (inbound: Inbound, args: string) => Promise<void>;
  bandejaByCapture: (inbound: Inbound) => Promise<boolean>;
  bandejaKindleReply: (inbound: Inbound) => Promise<boolean>;
} {
  const {
    say,
    telegram,
    vigilanteOwnerId,
    config,
    desktop,
    tts,
    threads,
    briefingOwner,
    temasDeNico,
    sendToChat,
    budgetBrakeActive,
    brakeStore,
  } = deps;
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
      const { getVideoText } = await import('../media/resumen-video.js');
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
    const it = await import('../intenciones.js');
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
  return { bandejaStore, cmdBandeja, bandejaByCapture, bandejaKindleReply };
}
