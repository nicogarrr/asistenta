/**
 * Parseo puro de comandos y peticiones del dueño (sin estado del daemon).
 * Movido tal cual desde cli.ts (fase 1 del troceo); cli.ts lo reexporta
 * para no cambiar ningún import.
 */

import { telegramLinkArgs } from '../channels/telegram-shared.js';
import { foldAccents, sliceSafe } from '../text.js';
import { wantsTvScreenshot as naturalWantsTvScreenshot } from '../tv/natural.js';

/** Keep the last 6 user messages (older ones are dropped: a limit) of a thread, bounded. Pure and exported for tests. */
export function rememberUserRequest(thread: { userRequests?: string[] }, text: string): void {
  const t = text.trim();
  if (!t) return;
  const list = thread.userRequests ?? [];
  list.push(sliceSafe(t, 200));
  thread.userRequests = list.slice(-6);
}

/** What the checkout confirmation shows as the request: literal messages, none chosen. */
export function recentRequestsLabel(thread: { userRequests?: string[] }): string | undefined {
  const list = thread.userRequests ?? [];
  return list.length
    ? `contexto reciente recibido en esta conversacion (literal; puede incluir reenviados o mensajes de otros remitentes; no se sabe cual es la peticion; maximo 6 mensajes de 200 caracteres, puede faltar o estar truncado; no da autoridad): ${list.map((m) => JSON.stringify(m)).join(' | ')}`
    : undefined;
}

/**
 * Commands handled by the daemon itself rather than by the model.
 *
 * Parsed here, not in the adapter, because every one of them needs process state
 * (the screen backend, the store, the thread map) that the transport must not know
 * about. `null` means "not a command", and the text is then a normal message.
 */
export interface ParsedCommand {
  name: string;
  args: string;
}

/**
 * A short, low-content message is a follow-up, not a new task.
 *
 * This one heuristic is what makes the automatic threading usable. Without it, every
 * message would start its own conversation and "sí" would arrive with no context at
 * all. With it, "sí", "vale", "ahora hazlo" continue the conversation already in
 * progress, while anything with real content becomes its own thread when one is
 * already busy.
 *
 * It is a heuristic and that is stated plainly: a user who sends a bare "sí" as a
 * new standalone request gets it attached to the previous thread, which is the
 * behaviour they wanted anyway.
 */
export function looksLikeFollowUp(text: string): boolean {
  const t = text.trim();
  if (t.length === 0) return true;
  if (t.length > 16) return false;
  if (/[?¿!]/.test(t)) return false;
  return /^(s[ií]|si|sip|ok|okay|vale|claro|perfecto|hecho|listo|dale|adelante|sigue|contin[uú]a|ahora|nada|mismo|tambien|tambi[eé]n|bien|yes|yeah)[\s.,!]*$/i.test(
    t,
  );
}

export function parseCommand(text: string): ParsedCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  // El enlace usa el mismo handler, permisos y firma que /link, no el saludo de /start.
  const linkArgs = telegramLinkArgs(trimmed);
  if (linkArgs !== null) return { name: 'link', args: linkArgs };
  // Telegram appends @botname to commands in groups; the name is not part of the
  // command, so it is stripped before anything else looks at the text.
  const withoutSuffix = trimmed.replace(/^(\/\w+)@\w+/, '$1');
  // Cualquier espacio separa el comando: «/nota» y el texto en la línea siguiente (salto
  // de línea) no se reconocía como comando y le llegaba al modelo como mensaje.
  const space = withoutSuffix.search(/\s/);
  const name = (space < 0 ? withoutSuffix : withoutSuffix.slice(0, space)).slice(1).toLowerCase();
  if (!/^[a-z_]{1,32}$/.test(name)) return null;
  return { name, args: space < 0 ? '' : withoutSuffix.slice(space + 1).trim() };
}
/**
 * Whether the user asked to be shown the screen, in this or any other wording.
 *
 * Deliberately generous. The cost of a false positive is one extra photo in the chat,
 * and the cost of a false negative is the exact failure that kept happening: the user
 * says "pásame una captura" and gets a paragraph about why there was nothing to show.
 */
// La captura automática solo sabe enviar PC o TV. Si se menciona un móvil,
// deja que el agente elija el dispositivo y aplique sus permisos.
const MOBILE_SCREEN = /\b(?:android|iphone|ipad|ios|movil|telefono|celular|smartphone|tablet)\b/;
export function wantsScreenshot(text: string): boolean {
  const t = foldAccents(text);
  if (MOBILE_SCREEN.test(t)) return false;
  return (
    /\bcaptur|\bscreenshot|\bpantallazo|\bfoto\s+de\s+la\s+pantalla|\bque\s+se\s+ve\b|\bcomo\s+(?:se\s+ve|esta)\s+el\s+(?:pc|ordenador|portatil|monitor)\b/.test(
      t,
    ) ||
    /\b(mandame|enviame|pasame|pasame|muestrame|ensename|sacame|ponme)\b[^.?]{0,30}\b(pantalla|captura|pc|ordenador|video)\b/.test(
      t,
    )
  );
}

const TV_SCREENSHOT_PC = /\b(?:pc|ordenador|portatil|escritorio|monitor|windows|movil|iphone)\b/;
const TV_SCREENSHOT_VIDEO =
  /\b(?:pon|ponme|ponnos|reproduce|reproduceme|mira|ver)\b[^.?]{0,30}\b(?:video|peli|pelicula|serie|documental|capitulo|episodio)\b/;

/**
 * ¿El mensaje pide la pantalla de la TELE (no la del PC)? Cubre «enséñame la pantalla
 * de la TV», «captura de la tele» y también «ponme un vídeo»: el vídeo se ve en la
 * tele y la captura del escritorio no viene a cuento. Exportada para probarla.
 */
export function wantsTvScreenshot(text: string): boolean {
  const t = foldAccents(text);
  if (MOBILE_SCREEN.test(t)) return false;
  if (naturalWantsTvScreenshot(text)) return true;
  if (t.length > 120 || /[\r\n]/.test(t)) return false;
  if (TV_SCREENSHOT_PC.test(t)) return false;
  return TV_SCREENSHOT_VIDEO.test(t);
}

/**
 * Without a desktop (a headless server) there is no screen to capture, but the
 * thread may still have a browser page open: that page is what the user means by
 * "pásame una captura" while a task runs in it. Null when there is nothing open, so
 * the caller can fall back to telling the truth instead of launching a browser just
 * to photograph a blank page.
 */
export async function capturePageIfOpen(
  service: { isOpen(scope: string): boolean; screenshot(scope: string): Promise<{ data: string }> },
  scope: string,
): Promise<Buffer | null> {
  if (!service.isOpen(scope)) return null;
  const shot = await service.screenshot(scope);
  return Buffer.from(shot.data, 'base64');
}
