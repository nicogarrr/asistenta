/**
 * Comandos /correo, /ocr, /link, /ojo, /ignora, /avisos e /ignorados fuera
 * de cli.ts (troceo fase 2): misma lógica, con los subsistemas del daemon
 * inyectados. Solo responden en el DM del dueño verificado.
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { handleLinkCommand, parseLinkCode } from '../alerts/link-gerarai.js';
import type { TelegramChannel } from '../channels/telegram.js';
import { type ChannelAudio, chatKey, type Inbound, type Outbound } from '../channels/types.js';
import { log, redact } from '../log.js';
import { loadReadMailAccount, type MailIdleTransport } from '../mail/idle.js';
import { listReplyInbox, resolveReplyCard } from '../mail/reader.js';
import { loadSendMailAccount, replyOnOwnerRequest } from '../mail/reply.js';
import { mailStatus } from '../mail/status.js';
import {
  necesitaIdle,
  setVigilarLigero,
  textoVigilar,
  vigilarOrden,
} from '../mail/vigilar-ligero.js';
import {
  getPace,
  paceAnswer,
  paceText,
  parsePace,
  recordDismissal,
  setPace,
} from '../notice-pace.js';
import { type OcrMode, parseOcrMode, runOcrJob } from '../ocrdoc/job.js';
import { createOcrEspera, OCR_SIN_ARCHIVO, ocrWordsMode } from '../ocrdoc/palabras.js';
import { windowsDeps } from '../ocrdoc/windows.js';
import type { QuietHours } from '../ojo.js';
import {
  type createDownloadsController,
  getDownloadsEnabled,
  resolveDownloadsDir,
  setDownloadsEnabled,
} from '../ojo-downloads.js';
import {
  activateRule,
  deleteRule,
  dismissNotice,
  formatRules,
  ignoraAnswer,
  listRules,
  rulesAnswer,
} from '../ojo-ignore.js';
import {
  DOWNLOADS_DIR_ASK,
  DOWNLOADS_OFF_TEXT,
  downloadsDirAnswer,
  downloadsDirMissingText,
  downloadsDirSavedText,
  OJO_OFF_HINT,
  ojoOffAnswer,
  ojoOnAnswer,
  SCREEN_OFF_TEXT,
} from '../ojo-respuestas.js';
import {
  getScreenEnabled,
  type ScanOutcome,
  screenStatusText,
  setScreenEnabled,
} from '../ojo-screen.js';
import { paths } from '../paths.js';
import { PERSONA_DEFECTO, RutinaPersonal } from '../personal/rutina.js';
import { sliceSafe } from '../text.js';
import { vaultGet, vaultSet } from '../vault.js';
import { getOjoEnabled, isOwnerDm, setOjoEnabled } from '../vigilante.js';
import { ocrEachFile, ocrFiles } from './album.js';
import { type PreguntasPendientes, SI_RESPUESTA } from './pregunta-pendiente.js';

/** `say` del daemon: responde en el chat del inbound. */
export type SayFn = (
  inbound: Inbound,
  text: string,
  opts?: {
    audio?: ChannelAudio;
    images?: Inbound['images'];
    quote?: boolean;
    format?: Outbound['format'];
    buttons?: Outbound['buttons'];
    buttonsPerRow?: number;
    onSent?: (messageId: string) => void;
  },
) => Promise<string | null>;

export interface ComandosCorreoOjoDeps {
  say: SayFn;
  telegram: TelegramChannel;
  vigilanteOwnerId: number | null;
  preguntas: PreguntasPendientes;
  memoryDb: DatabaseSync;
  mailIdle: MailIdleTransport;
  mailKv: { get: (k: string) => string | null; set: (k: string, v: string) => void };
  motivosIdle: () => { ojo: boolean; disparador: boolean; ligero: boolean };
  downloadsCtl: ReturnType<typeof createDownloadsController>;
  /** Último barrido de pantalla del vigilante (se lee al responder /ojo). */
  lastScreenScan: () => ScanOutcome | null;
  ownerQuiet: () => QuietHours;
}

export function createComandosCorreoOjo(deps: ComandosCorreoOjoDeps): {
  cmdCorreo: (inbound: Inbound, args: string) => Promise<void>;
  cmdOcr: (inbound: Inbound, args: string) => Promise<void>;
  ocrByWords: (inbound: Inbound) => OcrMode | null;
  askWideArgs: (inbound: Inbound) => void;
  cmdLink: (inbound: Inbound, args: string) => Promise<void>;
  cmdOjo: (inbound: Inbound, args: string) => Promise<void>;
  cmdIgnora: (inbound: Inbound, args: string) => Promise<void>;
  cmdAvisos: (inbound: Inbound, args: string) => Promise<void>;
  cmdIgnorados: (inbound: Inbound, args: string) => Promise<void>;
  ignoraByWords: (inbound: Inbound) => Promise<boolean>;
  /** OCR en marcha (lo comparte el escaneo de PDF del turno). */
  ocrOcupado: () => boolean;
  setOcrOcupado: (v: boolean) => void;
} {
  const {
    say,
    telegram,
    vigilanteOwnerId,
    preguntas,
    memoryDb,
    mailIdle,
    mailKv,
    motivosIdle,
    downloadsCtl,
    lastScreenScan,
    ownerQuiet,
  } = deps;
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
    if (!inbound.authorised || inbound.channel !== 'telegram' || inbound.forwardedFrom) return;
    const owner = isOwnerDm(inbound, vigilanteOwnerId);
    const canSign = owner && !inbound.isGroup && parseLinkCode(args) !== null;
    const res = await handleLinkCommand({
      args,
      chatId: inbound.chatId,
      userId: inbound.userId,
      isGroup: inbound.isGroup,
      isOwnerDm: owner,
      secret: canSign ? await vaultGet('gerarai:link-secret') : undefined,
      baseUrl: canSign ? await vaultGet('gerarai:url') : undefined,
      fetch: (url, init) => fetch(url, init),
    });
    try {
      await say(inbound, res.reply, { quote: false });
    } finally {
      if (res.deleteOriginal) {
        await telegram.deleteMessage(inbound.chatId, inbound.messageId).catch(() => {});
      }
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
          ? `Pantalla: encendido. En cada barrido (cada 30 min, fuera de las horas de silencio) miro la pantalla un instante con el OCR de Windows y te aviso de plazos, pagos o importes que vea. No guardo la captura ni el texto bruto (solo aviso con lo que vi, ocultando IBAN, emails, números largos y claves; nombres propios no los reconoce, pueden salir); no miro si hay abierto un banco, un gestor de contraseñas, una ventana privada o algo de salud. Es una lectura que puede fallar. ${screenStatusText(lastScreenScan())} ${OJO_OFF_HINT}`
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
        ? `Pantalla: encendido. ${screenStatusText(lastScreenScan())}`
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
    // El descarte también enseña al anti-spam personal del árbitro: estrecha
    // el presupuesto de la persona y, repetido, pausa el carril ojo.
    const personal = new RutinaPersonal(memoryDb);
    personal.registrarDescarte(PERSONA_DEFECTO, 'ojo');
    if (personal.carrilPausado(PERSONA_DEFECTO, 'ojo')) {
      lines.push(
        'Has descartado varios avisos del ojo seguidos: pauso ese carril una semana para ti (lo urgente de plazos/pagos sigue llegando).',
      );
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
  return {
    cmdCorreo,
    cmdOcr,
    ocrByWords,
    askWideArgs,
    cmdLink,
    cmdOjo,
    cmdIgnora,
    cmdAvisos,
    cmdIgnorados,
    ignoraByWords,
    ocrOcupado: () => ocrBusy,
    setOcrOcupado: (v) => {
      ocrBusy = v;
    },
  };
}
