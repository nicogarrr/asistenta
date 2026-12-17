/**
 * Comandos /vigila, /vigilando, /vigilancias, /precio, /compara e
 * /investiga (y el resumen semanal y el aviso de fallo del modelo que
 * vivían entre ellos) fuera de cli.ts (troceo fase 5): misma lógica, con
 * los subsistemas del daemon inyectados.
 */

import { join } from 'node:path';
import type { FollowupTracker } from '../alerts/followups.js';
import type { ArbitroAvisos } from '../arbitro-avisos.js';
import type { ActionLog } from '../audit/log.js';
import {
  friendlyError,
  isWatchListTitle,
  marksCardTitle,
  marksWithTitles,
} from '../channels/formatters.js';
import type { TelegramChannel } from '../channels/telegram.js';
import { chatKey, type Inbound } from '../channels/types.js';
import type { Config } from '../config.js';
import { MODEL_ERROR_QUESTION, modelErrorFollowUp } from '../core/friendly-error.js';
import { createProviderHandle } from '../core/provider.js';
import type { GestorStore } from '../gestor/store.js';
import { log } from '../log.js';
import { WIDE_EXAMPLE } from '../ojo-respuestas.js';
import { makeOpenGymClient } from '../opengym/setup.js';
import { stopWatchingWords } from '../palabras-vigilancia.js';
import { paths } from '../paths.js';
import { deepResearch, renderReport } from '../research/deep-research.js';
import {
  parseWideArgs,
  renderWideReport,
  WIDE_MAX_ITEMS,
  wideCsvAttachment,
  wideResearch,
  wideResearchEnabled,
} from '../research/wide-research.js';
import { createFetchTool, fetchPage, isFetchableResolved } from '../tools/fetch.js';
import { gymAnswer, type OpenGymDeps } from '../tools/opengym.js';
import { buildWebBackends } from '../tools/web.js';
import type { BargeStats } from '../voice/barge-stats.js';
import {
  COMPARE_WATCH_STALE,
  CompareWatchLinks,
  compareProduct,
  describeCompare,
} from '../watch/compare.js';
import {
  AVISAR_OTRA_VEZ,
  describeWatch,
  eur,
  PAGE_MUTE_MS,
  type PageWatchStore,
  parseVigilaArgs,
  watchFromAnswer,
  watchNamed,
  watchNotFound,
} from '../watch/pages.js';
import { WebRouter } from '../web/router.js';
import { panelScopeVisible } from '../webui/next-up.js';
import { buildWeeklySummary, isWeeklyDue, type WeeklyState } from '../weekly.js';
import type { SayFn } from './comandos-correo-ojo.js';
import { type PreguntasPendientes, SI_RESPUESTA } from './pregunta-pendiente.js';
import {
  compareTargetButton,
  compareWatchButtons,
  PRICE_SWEEP_REMOVED_TEXT,
  precioMuteArgs,
  vigilaSilenceArgs,
  vigilaSilenceReply,
} from './watch-buttons.js';
import {
  formatWatchList,
  pageNotice,
  vigilaArgsFromCompare,
  vigilanciasErrorNote,
  vigilanciasReply,
  watchListButtons,
} from './watch-replies.js';

export interface ComandosVigilaDeps {
  say: SayFn;
  config: Config;
  telegram: TelegramChannel;
  vigilanteOwnerId: number | null;
  preguntas: PreguntasPendientes;
  askWideArgs: (inbound: Inbound) => void;
  pageWatches: PageWatchStore;
  arbitroAvisos: ArbitroAvisos;
  actions: ActionLog;
  followups: FollowupTracker;
  gestorStore: GestorStore;
  bargeStats: BargeStats;
  weeklyState: WeeklyState;
  gymDeps: OpenGymDeps;
}

export function createComandosVigila(deps: ComandosVigilaDeps) {
  const {
    say,
    config,
    telegram,
    vigilanteOwnerId,
    preguntas,
    askWideArgs,
    pageWatches,
    arbitroAvisos,
    actions,
    followups,
    gestorStore,
    bargeStats,
    weeklyState,
    gymDeps,
  } = deps;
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
    const { collectWatches, defaultSources } = await import('../watch/overview-cli.js');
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

  return {
    cmdVigila,
    cmdVigilando,
    cmdVigilancias,
    modelErrorAsk,
    cmdPrecio,
    cmdCompara,
    researchLlm,
    cmdInvestiga,
    stopWatchingByWords,
    cmdDejarDeVigilar,
    checkPageWatch,
    weeklyText,
    sendWeeklyIfDue,
  };
}
