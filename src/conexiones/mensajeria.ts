/**
 * Conector de mensajería, solo lectura y solo metadatos, tras el flag
 * PA_CONECTORES_REALES (apagado por defecto: ver reales.ts). Devuelve canal,
 * chat y fecha; nunca el texto del mensaje ni adjuntos.
 *
 * Sin fuente inyectada NO lee nada: por defecto la mensajería no está activada.
 * Los canales no se listan aquí: la tabla única es
 * `src/channels/capabilities.ts` (gateway), y esta ficha solo acepta
 * metadatos de canales de esa tabla. Telegram solo entraría con un bot
 * propio (0 €) y una fuente que no consuma las actualizaciones del canal
 * principal; esa fuente aún no existe, así que hoy este módulo es la
 * ficha, el contrato y los mocks de test.
 */
import { esCanalConocido } from '../channels/capabilities.js';
import { ConexionDenegada, type RegistroConexiones } from './ficha.js';
import { exigirConectoresReales } from './flag.js';

export const MENSAJERIA_MAX = 20;
const CHAT_MAX = 80;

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
