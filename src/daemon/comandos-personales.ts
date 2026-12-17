/**
 * Comandos personales fuera de cli.ts (troceo fase 7): /memoria,
 * /exportar, /perfil, /calendario, /skills, /voice, /steer, /btw y
 * /compra. Misma lógica y mismos textos; los subsistemas del daemon
 * entran inyectados (/importar sigue en cli.ts y entra como dependencia).
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { confirmacionCalendario, preguntaFechaPasada } from '../agenda/calendario-pasado.js';
import { respuestaCalendarioPasado } from '../agenda/calendario-respuesta.js';
import { parseFechaCalendarioDicha, parseTramoCalendario } from '../agenda/fecha-natural.js';
import { appendEvent, localUidHash } from '../agenda/write.js';
import { answerBtw, BTW_USAGE } from '../btw.js';
import type { TelegramChannel } from '../channels/telegram.js';
import { commandButton } from '../channels/telegram-shared.js';
import { chatKey, type Inbound } from '../channels/types.js';
import { memoryExportCaption, profileMigratedText } from '../cli-messages.js';
import { CompraStore, itemsFromText, recetaACompra, runCompraIntent } from '../compra.js';
import { localTimeZone } from '../datecontext.js';
import { log } from '../log.js';
import { resumenCarpetaMemoria, textoCarpetaMemoria } from '../memory/carpeta.js';
import {
  aprenderHecho,
  ConsentimientosPerfil,
  comandoPerfilVivo,
  RegistroAplicaciones,
  textoListarPerfil,
} from '../memory/perfil-vivo.js';
import { ESPEJO_PERFIL, OwnerProfile } from '../memory/profile.js';
import { contradictionsReply } from '../memory/review.js';
import type { SessionStore } from '../memory/sessions.js';
import type { MemorySnapshot } from '../memory/snapshot.js';
import {
  esTemaConocido,
  SOLO_HISTORIAL,
  textoMemoriaPorTemas,
  textoTemaMemoria,
  vigentesEnComandos,
} from '../memory/temas-comando.js';
import { type abrirMemoriaPrincipal, memoryScopesFor } from '../memory.js';
import { MEMORIA_FORGET_ASK, memoriaForgetAnswer } from '../ojo-respuestas.js';
import { paths } from '../paths.js';
import { skillsCatalogReply } from '../skills/catalog.js';
import { fetchSkillMarkdown, importedSkillDraft, installSkill } from '../skills/import.js';
import { type SkillIndexEntry, skillPickAnswer } from '../skills/search.js';
import type { SkillStore } from '../skills/store.js';
import { steerChat } from '../steer.js';
import { fileFallbackText } from '../text.js';
import { fetchPage } from '../tools/fetch.js';
import { vaultGet } from '../vault.js';
import { isOwnerDm } from '../vigilante.js';
import type { SayFn } from './comandos-correo-ojo.js';
import { ownerFailNote } from './owner-notices.js';
import type { PreguntasPendientes } from './pregunta-pendiente.js';
import type { Thread } from './thread-tools.js';
import { skillsSearchReply } from './watch-replies.js';

export interface ComandosPersonalesDeps {
  say: SayFn;
  telegram: TelegramChannel;
  vigilanteOwnerId: number | null;
  preguntas: PreguntasPendientes;
  sessions: SessionStore;
  threads: Map<string, Thread>;
  voiceOn: Map<string, boolean>;
  voiceDefault: boolean;
  memory: ReturnType<typeof abrirMemoriaPrincipal>;
  snapshot: MemorySnapshot;
  skills: SkillStore;
  cmdImportar: (inbound: Inbound, args: string) => Promise<void>;
  researchLlm: () => Promise<
    ((systemPrompt: string, userPrompt: string, maxTokens: number) => Promise<string>) | undefined
  >;
}

export function createComandosPersonales(deps: ComandosPersonalesDeps) {
  const {
    say,
    telegram,
    vigilanteOwnerId,
    preguntas,
    sessions,
    threads,
    voiceOn,
    voiceDefault,
    memory,
    snapshot,
    skills,
    cmdImportar,
    researchLlm,
  } = deps;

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
    const delChat = () => memory.allIn(memoryScopesFor(thread.key).read);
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
      const all = delChat();
      const entries = vigentesEnComandos(all);
      if (!entries.length) {
        const empty = all.length ? SOLO_HISTORIAL : 'Este chat no tiene memoria guardada todavía.';
        await say(inbound, `${empty}\n\n${carpetaMemoriaTexto()}`, { quote: true });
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
      await say(inbound, contradictionsReply(vigentesEnComandos(delChat())), { quote: true });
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
      await say(inbound, textoListarPerfil(profile), { quote: true });
      return;
    }
    // Perfil vivo: consentimiento por categoría, corregir, relaciones
    // declaradas y aplicaciones de preferencias (perfil-vivo.ts).
    const perfilVivo = comandoPerfilVivo(args, {
      perfil: profile,
      consentimientos: ConsentimientosPerfil.juntoA(profile),
      aplicaciones: RegistroAplicaciones.juntoA(profile),
    });
    if (perfilVivo !== null) {
      await say(inbound, perfilVivo, { quote: true });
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
        const guardado = aprenderHecho(profile, ConsentimientosPerfil.juntoA(profile), {
          texto: restText,
          source: 'user',
          detalleProcedencia: 'declarado con /perfil guardar',
        });
        await say(
          inbound,
          guardado.ok
            ? `Guardado en tu perfil (${guardado.hecho.categoria}, declarado por ti).`
            : 'No lo he guardado.',
          { quote: true },
        );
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
      'No te he pillado. Prueba /perfil listar, guardar <texto>, corregir <id> <texto>, olvidar <texto>, consentimiento, relaciones o aplicaciones.',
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
      const { eventoLocalIcs } = await import('../agenda/ics-iphone.js');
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

  return {
    cmdMemoria,
    cmdExportar,
    cmdPerfil,
    cmdCalendario,
    cmdSkillsImport,
    cmdSkillsSearch,
    cmdSkillsCatalog,
    cmdVoice,
    cmdSteer,
    cmdBtw,
    cmdCompra,
  };
}
