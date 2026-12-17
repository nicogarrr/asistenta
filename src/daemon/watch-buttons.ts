/**
 * Botones y silencios de vigilancias/recordatorios/precio: texto y
 * acciones puras. Movido tal cual desde la cola de cli.ts (fase 1).
 */

import { commandButton } from '../channels/telegram-shared.js';
import { type CompareReport, suggestedTargetCents } from '../watch/compare.js';
import { eur } from '../watch/pages.js';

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
