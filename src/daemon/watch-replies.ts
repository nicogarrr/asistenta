/**
 * Respuestas de vigilancias (páginas, precios, listas) y búsqueda de
 * skills: texto puro a partir de datos ya leídos. Movido tal cual desde
 * la cola de cli.ts (fase 1).
 */

import { marksWithTitles } from '../channels/formatters.js';
import { commandButton } from '../channels/telegram-shared.js';
import {
  fetchSkillIndex,
  formatSkillSearch,
  type SkillIndexEntry,
  searchSkillIndex,
} from '../skills/search.js';
import { forChat, formatOverview, isOverviewTitle, type OverviewEntry } from '../watch/overview.js';
import {
  type CheckOutcome,
  describeChange,
  eur,
  type PageWatch,
  watchValueText,
} from '../watch/pages.js';
import { failedReply } from './owner-notices.js';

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
