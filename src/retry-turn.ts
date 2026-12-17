/**
 * F7 — /reintentar y /compactar.
 *
 * `/reintentar` vuelve a lanzar el último mensaje del dueño en esta
 * conversación quitando antes del historial la respuesta anterior (y lo que
 * el turno añadió), para no arrastrar una respuesta mala. Solo se rebobina si
 * el historial es el mismo de entonces: si se resumió o se reinició entre
 * medias, se reenvía sin tocar nada.
 */

export interface RetryableTurn<A = unknown, I = unknown> {
  text: string;
  /** Solo para peticiones del panel: no repetir un turno ya interrumpido. */
  panelVigente?: () => boolean;
  /** Identidad efímera del intento del panel. No se serializa ni se comparte entre turnos. */
  intentoPanel?: symbol;
  images?: I[];
  /** Agente que tenía la conversación al empezar el turno. */
  agent: A;
  /** Mensajes en el historial justo antes del turno. */
  mark: number;
  /** Resúmenes hechos hasta entonces: si cambian, el índice ya no vale. */
  compactions: number;
  /** message_id del mensaje del dueño: el botón «🔄 Reintentar» solo repite ESE mensaje. */
  messageId?: string;
  /** El texto oído en /voz, antes de añadir la pauta de locución al prompt. */
  panelTranscript?: string;
}

export class LastTurns<A = unknown, I = unknown> {
  readonly #byThread = new Map<string, RetryableTurn<A, I>>();

  remember(threadKey: string, turn: RetryableTurn<A, I>): void {
    this.#byThread.set(threadKey, turn);
  }

  get(threadKey: string): RetryableTurn<A, I> | undefined {
    return this.#byThread.get(threadKey);
  }

  forget(threadKey: string): void {
    this.#byThread.delete(threadKey);
  }
}

/**
 * Quita del historial lo que añadió el último turno. Devuelve cuántos mensajes
 * quitó (0 si no era seguro: otro agente, otro resumen o un historial más corto).
 */
export function rewindLastTurn<A>(
  turn: Pick<RetryableTurn<A>, 'agent' | 'mark' | 'compactions'>,
  current: { agent: A; messages: unknown[]; compactions: number },
): number {
  if (current.agent !== turn.agent) return 0;
  if (current.compactions !== turn.compactions) return 0;
  if (turn.mark < 0 || turn.mark > current.messages.length) return 0;
  return current.messages.splice(turn.mark).length;
}

/**
 * «🗜️ Resumir y reintentar»: quita primero el intento fallido y LUEGO resume, para que
 * el mensaje que se va a repetir no quede dos veces (una dentro del resumen o de la cola
 * que se conserva, y otra al repetirlo). Antes se resumía con el intento fallido dentro:
 * `rewindLastTurn` ya no podía quitarlo (el resumen cambia los índices) y el chat decía
 * «El historial cambió desde entonces, así que la respuesta anterior se queda».
 * Si no se llega a resumir, el intento vuelve a su sitio tal cual.
 */
export async function compactForRetry<A, R extends { compacted: boolean }>(
  turn: Pick<RetryableTurn<A>, 'agent' | 'mark' | 'compactions'>,
  current: { agent: A; messages: unknown[]; compactions: number },
  compact: () => Promise<R>,
): Promise<{ result: R; removed: number }> {
  const safe =
    current.agent === turn.agent &&
    current.compactions === turn.compactions &&
    turn.mark >= 0 &&
    turn.mark <= current.messages.length;
  const cut = safe ? current.messages.splice(turn.mark) : [];
  let result: R;
  try {
    result = await compact();
  } catch (err) {
    current.messages.push(...cut);
    throw err;
  }
  if (!result.compacted) {
    current.messages.push(...cut);
    return { result, removed: 0 };
  }
  return { result, removed: cut.length };
}

/** Etiqueta del botón que sale bajo una respuesta que falló. */
export const RETRY_BUTTON_LABEL = '🔄 Reintentar';

/** Aviso si el botón «🔄 Reintentar» es de un mensaje que ya no es el último. */
export const RETRY_STALE_TEXT =
  'Ese botón es de un mensaje anterior y ya me has escrito después. Si aún lo quieres, mándamelo otra vez.';

/**
 * El message_id que lleva «/reintentar <id>» (el botón), o undefined si se escribió a
 * mano sin id (entonces repite el último, como siempre).
 */
export function retryTarget(text: string): string | undefined {
  return /^\/reintentar(?:@\w+)?\s+(\d{1,20})\s*$/i.exec(text.trim())?.[1];
}

/**
 * «/compactar reintentar <id>» (botón «🗜️ Resumir y reintentar» de la tarjeta de error): el
 * id del mensaje que repetir tras resumir; undefined si es un /compactar normal.
 */
export function compactarRetryTarget(args: string): string | undefined {
  return /^reintentar\s+(\d{1,20})\s*$/i.exec(args.trim())?.[1];
}

/**
 * ¿Repite el botón el último mensaje? Un botón viejo (ya se escribió otra cosa después)
 * no debe repetir un mensaje distinto del que falló.
 */
export function retryMatches(last: { messageId?: string } | undefined, target?: string): boolean {
  if (target === undefined) return true;
  return last?.messageId === target;
}

/** «~12,3 mil» para un número de tokens. */
export function formatTokens(n: number): string {
  if (n < 1000) return `${n}`;
  return `${(n / 1000).toLocaleString('es-ES', { maximumFractionDigits: 1 })} mil`;
}
