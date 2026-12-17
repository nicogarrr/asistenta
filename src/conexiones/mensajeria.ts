/**
 * Conector de mensajería, solo lectura y solo metadatos, tras el flag
 * PA_CONECTORES_REALES (apagado por defecto: ver reales.ts). Devuelve canal,
 * chat y fecha; nunca el texto del mensaje ni adjuntos.
 *
 * La fuente real es un bot de Telegram DEDICADO (segundo bot de BotFather,
 * 0 €), nunca el del canal principal: se lee con `getUpdates` sin `offset`,
 * que en la Bot API no confirma (no consume) las actualizaciones, y solo se
 * extraen chat y fecha. Si ese bot ya lo está sondeando otro proceso o tiene
 * webhook, Telegram responde 409 y se dice tal cual, sin reintentar.
 * Los canales no se listan aquí: la tabla única es
 * `src/channels/capabilities.ts` (gateway), y esta ficha solo acepta
 * metadatos de canales de esa tabla.
 */
import { esCanalConocido } from '../channels/capabilities.js';
import { ConexionDenegada, type RegistroConexiones } from './ficha.js';
import { exigirConectoresReales } from './flag.js';

export const MENSAJERIA_MAX = 20;
const CHAT_MAX = 80;
const PLAZO_MS = 20_000;
/** Host fijo de la Bot API: la URL nunca la da el modelo ni el usuario. */
export const TELEGRAM_API = 'https://api.telegram.org';
/** Formato de token de BotFather: `<id numérico>:<secreto>`. */
const TOKEN_BOT = /^\d{5,}:[A-Za-z0-9_-]{20,}$/;

/** Canal de la tabla única del gateway (telegram/correo/whatsapp/signal). */
export type CanalMensajeria = string;

export interface MensajeResumen {
  canal: CanalMensajeria;
  /** Nombre del chat o remitente, recortado. Nunca el texto del mensaje. */
  chat: string;
  fecha: string | null;
}

/**
 * Fuente de metadatos de mensajería. Recibe el token de la ficha (p. ej. el
 * del bot) dentro de `conToken`; debe devolver solo metadatos, sin cuerpos.
 */
export type FuenteMensajeria = (token: string) => Promise<MensajeResumen[]>;

export interface MensajeriaDeps {
  fuente?: FuenteMensajeria;
  env?: Record<string, string | undefined>;
}

/** Recorta y sanea lo que devuelva una fuente: solo metadatos conocidos, con tope. */
export function resumirMensajes(mensajes: readonly MensajeResumen[]): MensajeResumen[] {
  return mensajes
    .filter((m) => esCanalConocido(m.canal))
    .slice(0, MENSAJERIA_MAX)
    .map((m) => ({
      canal: m.canal,
      chat: String(m.chat ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, CHAT_MAX),
      fecha: typeof m.fecha === 'string' && Number.isFinite(Date.parse(m.fecha)) ? m.fecha : null,
    }));
}

export async function leerMensajeria(
  registro: RegistroConexiones,
  fichaId: string,
  deps: MensajeriaDeps = {},
): Promise<MensajeResumen[]> {
  exigirConectoresReales(deps.env);
  if (registro.ver(fichaId)?.conector !== 'mensajeria') {
    throw new ConexionDenegada('Esa ficha no es de mensajería.');
  }
  if (!deps.fuente) {
    throw new ConexionDenegada('La mensajería no está activada: no hay fuente conectada.');
  }
  const fuente = deps.fuente;
  return registro.conToken(
    fichaId,
    { accion: 'leer', motivo: 'Metadatos de mensajería (sin texto)' },
    async (token) => resumirMensajes(await fuente(token)),
  );
}

interface RespuestaBot {
  ok?: unknown;
  result?: unknown;
}

/** Llamada GET a la Bot API sin redirecciones; el token nunca sale en errores. */
async function llamarBot(
  token: string,
  metodo: string,
  params: Record<string, string>,
  f: typeof fetch,
): Promise<unknown> {
  if (!TOKEN_BOT.test(token)) {
    throw new ConexionDenegada(
      'Ese token no tiene formato de bot de Telegram (lo da BotFather). No he guardado ni leído nada.',
    );
  }
  const query = new URLSearchParams(params).toString();
  let res: Response;
  try {
    res = await f(`${TELEGRAM_API}/bot${token}/${metodo}${query ? `?${query}` : ''}`, {
      method: 'GET',
      headers: { accept: 'application/json', 'user-agent': 'asistenta' },
      redirect: 'error',
      signal: AbortSignal.timeout(PLAZO_MS),
    });
  } catch {
    throw new ConexionDenegada('No he podido hablar con Telegram: no hay conexión o no responde.');
  }
  if (res.status === 401 || res.status === 404) {
    throw new ConexionDenegada('Telegram rechaza ese token de bot. No he guardado ni leído nada.');
  }
  if (res.status === 409) {
    throw new ConexionDenegada(
      'Ese bot ya está en uso (otro proceso lo sondea o tiene webhook): la mensajería necesita un bot dedicado, distinto del canal principal.',
    );
  }
  if (!res.ok) throw new ConexionDenegada(`Telegram respondió ${res.status}.`);
  const json = (await res.json().catch(() => ({}))) as RespuestaBot;
  if (json.ok !== true) throw new ConexionDenegada('Telegram no confirmó la lectura.');
  return json.result;
}

/** Prueba el token con `getMe` y devuelve el @usuario del bot (sin guardar nada). */
export async function probarBotTelegram(
  token: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const result = (await llamarBot(token.trim(), 'getMe', {}, fetchFn)) as {
    username?: unknown;
    first_name?: unknown;
  };
  const usuario =
    typeof result?.username === 'string' && result.username
      ? `@${result.username}`
      : typeof result?.first_name === 'string' && result.first_name
        ? result.first_name
        : '';
  if (!usuario) throw new ConexionDenegada('Telegram no devolvió el nombre del bot.');
  return usuario.slice(0, CHAT_MAX);
}

interface UpdateBot {
  message?: unknown;
  edited_message?: unknown;
  channel_post?: unknown;
}

function metadatosDe(update: UpdateBot): MensajeResumen | null {
  const msg = (update.message ?? update.edited_message ?? update.channel_post) as
    | {
        date?: unknown;
        chat?: { title?: unknown; first_name?: unknown; username?: unknown };
        from?: { first_name?: unknown; username?: unknown };
      }
    | undefined;
  if (!msg || typeof msg !== 'object') return null;
  const nombre = [
    msg.chat?.title,
    msg.chat?.first_name,
    msg.from?.first_name,
    msg.chat?.username,
  ].find((v): v is string => typeof v === 'string' && v.trim() !== '');
  if (!nombre) return null;
  const fecha =
    typeof msg.date === 'number' && Number.isFinite(msg.date)
      ? new Date(msg.date * 1000).toISOString()
      : null;
  // Solo canal/chat/fecha: el texto y los adjuntos ni se miran.
  return { canal: 'telegram', chat: nombre, fecha };
}

/**
 * Fuente real: metadatos del bot dedicado vía `getUpdates` SIN `offset`
 * (mirar sin confirmar: las actualizaciones no se consumen y el canal
 * principal, que usa otro bot, ni se entera). Tope MENSAJERIA_MAX.
 */
export function fuenteTelegramMensajeria(fetchFn: typeof fetch = fetch): FuenteMensajeria {
  return async (token) => {
    const result = await llamarBot(
      token.trim(),
      'getUpdates',
      {
        timeout: '0',
        limit: String(MENSAJERIA_MAX),
        allowed_updates: JSON.stringify(['message', 'edited_message', 'channel_post']),
      },
      fetchFn,
    );
    if (!Array.isArray(result)) return [];
    return result
      .map((u) => metadatosDe(u as UpdateBot))
      .filter((m): m is MensajeResumen => m !== null);
  };
}
