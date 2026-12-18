/**
 * Comandos de servicios y del dueño fuera de cli.ts (troceo fase 7):
 * /modelo, /google, /biblioteca, intenciones e invitación de correo,
 * /noticias, /metas, /spotify, /tailscale, /obsidian, /atajos, /iphone,
 * /voz (diagnóstico), /altavoz y /recordatorios. Misma lógica y mismos
 * textos; los subsistemas del daemon entran inyectados.
 */

import { join } from 'node:path';
import {
  ALTAVOZ_USAGE,
  type AltavozStore,
  altavozStatusText,
  parseAltavozArgs,
} from '../audio/altavoz.js';
import { AUDIO_TELE_KV_KEY, audioTeleOn } from '../audio/tv-cast.js';
import { isReminderTitle, marksWithTitles } from '../channels/formatters.js';
import type { TelegramChannel } from '../channels/telegram.js';
import { commandButton } from '../channels/telegram-shared.js';
import { chatKey, type Inbound } from '../channels/types.js';
import type { Config } from '../config.js';
import { resolveModelCaps } from '../core/models.js';
import { createProviderHandle, fallbackChainIds } from '../core/provider.js';
import { CREADOS_MAX_FIJADOS, type CreadosStore } from '../creados.js';
import { localTimeZone } from '../datecontext.js';
import type { Store } from '../db.js';
import { metasComando } from '../goals/metas.js';
import type { GoalStore } from '../goals/store.js';
import { borrarEvento, crearEvento, moverEvento } from '../google/workspace.js';
import { icsDeEvento, icsNombre } from '../ics.js';
import { type OrdenesStore, recetasOrdenes } from '../iphone/ordenes.js';
import { diagnosticoWda, type WdaClient } from '../iphone/wda.js';
import { log } from '../log.js';
import type { SessionStore } from '../memory/sessions.js';
import type { WorkstreamStore } from '../memory/workstreams.js';
import {
  formatModelos,
  type ModelChoiceStore,
  modelSwitchWarnings,
  parseModelo,
} from '../model-choice.js';
import { noticiasOrden, type TemasStore } from '../noticias-temas.js';
import type { panelStartPlan } from '../panel-doctor.js';
import { paths } from '../paths.js';
import { DESKTOP_OFF_MESSAGE } from '../platform.js';
import type { RoutineRunner } from '../routines.js';
import type { TailscaleKind } from '../tailscale.js';
import { createGoalTool } from '../tools/goal.js';
import {
  type FiredReminders,
  formatReminderRows,
  liveNextOf,
  pickReminder,
  reminderButtonCommand,
  reminderRows,
  reminderText,
} from '../tools/reminder.js';
import { vaultDelete, vaultGet, vaultSet } from '../vault.js';
import { isOwnerDm } from '../vigilante.js';
import { sttModelFromEnv, transcribeVoiceNote, whisperCached } from '../voice/stt.js';
import { speakWithin } from '../voice/tts.js';
import type { createTtsConVozLocal } from '../voice/voz-local.js';
import type { SayFn } from './comandos-correo-ojo.js';
import { queueThreadTurn } from './inbound.js';
import type { PreguntasPendientes } from './pregunta-pendiente.js';
import { chatIdOfScope } from './routine-fire.js';
import { trimForSpeech } from './speech-text.js';
import type { Thread } from './thread-tools.js';

export interface ComandosVariosDeps {
  say: SayFn;
  config: Config;
  desktop: boolean;
  telegram: TelegramChannel;
  vigilanteOwnerId: number | null;
  preguntas: PreguntasPendientes;
  resolveThread: (inbound: Inbound) => Promise<Thread>;
  store: Store;
  sessions: SessionStore;
  workstreams: WorkstreamStore;
  creados: CreadosStore;
  temasStore: TemasStore;
  temasDeNico: () => string[];
  altavoz: AltavozStore;
  modelChoices: ModelChoiceStore;
  iphoneWda: () => WdaClient;
  iphoneOrdenes: OrdenesStore;
  iphoneCorreos: () => Promise<{ iphone: string; remitente: string } | null>;
  panelPlan: ReturnType<typeof panelStartPlan>;
  tts: ReturnType<typeof createTtsConVozLocal>;
  goalStore: GoalStore;
  firedReminders: FiredReminders;
  routineRunner: RoutineRunner;
}

export function createComandosVarios(deps: ComandosVariosDeps) {
  const {
    say,
    config,
    desktop,
    telegram,
    vigilanteOwnerId,
    preguntas,
    resolveThread,
    store,
    sessions,
    workstreams,
    creados,
    temasStore,
    temasDeNico,
    altavoz,
    modelChoices,
    iphoneWda,
    iphoneOrdenes,
    iphoneCorreos,
    panelPlan,
    tts,
    goalStore,
    firedReminders,
    routineRunner,
  } = deps;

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
    const { googleChatCommand } = await import('../tools/google.js');
    const { openInBrowser } = await import('../panel-abrir.js');
    const r = await googleChatCommand(args, {
      vault: { get: vaultGet, set: vaultSet, delete: vaultDelete },
      openBrowser: (url) => openInBrowser(url),
      notify: (text) => void say(inbound, text, { quote: false }),
    });
    await say(inbound, r.text, { quote: true, buttons: r.buttons });
  };
  /** La última lista de /biblioteca de cada chat: «/biblioteca 2» cuenta en ella (bugs-37). */
  const bibliotecaUltimaVista = new Map<string, import('../biblioteca.js').BibliotecaUltimaVista>();
  /** /biblioteca: lo que te he hecho (src/biblioteca.ts), con «📤 N» para que te lo mande. */
  /** «/biblioteca enlaces» y su «📌 N» / «Soltar N» (enlaces-enviados.ts). */
  const cmdBibliotecaEnlaces = async (
    inbound: Inbound,
    orden:
      | { kind: 'enlaces'; busca?: string }
      | { kind: 'enlace-pin'; fijar: boolean; n: number; clave?: string },
  ): Promise<void> => {
    const { commandButton } = await import('../channels/telegram-shared.js');
    const en = await import('../enlaces-enviados.js');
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
    const bib = await import('../biblioteca.js');
    const { commandButton } = await import('../channels/telegram-shared.js');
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
    const it = await import('../intenciones.js');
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
    const iv = await import('../mail/invitacion-aviso.js');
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
    const it = await import('../intenciones.js');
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
    const { spotifyCommand } = await import('../tools/spotify.js');
    const { openInBrowser } = await import('../panel-abrir.js');
    const r = await spotifyCommand(args, {
      env: process.env,
      vault: { get: vaultGet, set: vaultSet, delete: vaultDelete },
      openBrowser: (url) => openInBrowser(url),
      notify: (text) => void say(inbound, text, { quote: false }),
    });
    await say(inbound, r.text, { quote: true, buttons: r.buttons });
  };
  /** /tailscale, /panel, /voz y /llamar: estado de Tailscale y botón de la Mini App (docs/SETUP-INTEGRACIONES.md). */
  const cmdTailscale = async (inbound: Inbound, kind: TailscaleKind): Promise<void> => {
    if (!isOwnerDm(inbound, vigilanteOwnerId)) {
      await say(inbound, 'Este comando solo funciona en el chat privado del dueño.', {
        quote: true,
      });
      return;
    }
    const { defaultTailscaleRun, tailscaleCommand } = await import('../tailscale.js');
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
    const { BOVEDA } = await import('../paths.js');
    const { copiasDuplicadas, obsidianActivo, textoObsidian } = await import(
      '../memory/obsidian.js'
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
    const { defaultTailscaleRun, tailscaleCommand } = await import('../tailscale.js');
    const { ATAJO_TOKEN_BORRAR_MS, atajosInstrucciones, urlPanelDeBotones } = await import(
      '../webui/atajo.js'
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
    const { recetasAutomatizaciones, recetasPagoYSinPc } = await import('../iphone/recetas.js');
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
            urlOrdenes: `${url}api/atajo/ordenes`,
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
    const { diagnosticoVoz, textoDiagnostico } = await import('../voice/diagnostico-voz.js');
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

  return {
    cmdModelo,
    cmdGoogle,
    cmdBiblioteca,
    atenderIntencionesDe,
    cmdInvitacion,
    cmdIntenciones,
    cmdNoticias,
    cmdMetas,
    cmdSpotify,
    cmdTailscale,
    cmdObsidian,
    cmdAtajos,
    cmdIphone,
    cmdVozDiagnostico,
    cmdAltavoz,
    cmdRecordatorios,
  };
}
