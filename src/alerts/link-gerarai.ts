/**
 * Vinculación del chat privado con GerarAI/CavaAI: `/link <código>`.
 *
 * GerarAI genera un código de un solo uso en su panel. El dueño lo manda aquí, en su
 * chat privado, y Asistenta lo reenvía firmado (HMAC-SHA256) junto con el chat_id y el
 * user id REALES del update de Telegram. Así GerarAI sabe que ese chat es el del dueño
 * sin fiarse de ningún chat_id escrito a mano.
 *
 * Contrato (GerarAI docs/telegram-outbound-alerts.md, «Vinculación verificada»):
 *   POST {url}/api/telegram/link-proof
 *   cuerpo JSON {token, chat_id, telegram_user_id, chat_type:"private"} (ids como texto)
 *   X-Asistenta-Timestamp: segundos Unix
 *   X-Asistenta-Signature: hex HMAC-SHA256(secreto, `${timestamp}.${bytes_del_cuerpo}`)
 *
 * Reglas: solo chat privado con chat.id == from.id; el código sale solo del comando
 * recibido; el código y el secreto no se registran ni se devuelven en ningún texto;
 * secreto >= 32 caracteres; HTTPS (http solo a loopback); sin redirecciones.
 */

import { createHmac } from 'node:crypto';

export const LINK_PROOF_PATH = '/api/telegram/link-proof';
export const LINK_SECRET_MIN_LENGTH = 32;
/** Clave del vault con el secreto de LECTURA (distinto del de /link y del resumen). */
export const GERARAI_LECTURA_SECRET_KEY = 'gerarai:lectura-secret';

/**
 * Firma v2 de lectura y resumen: PA_GERARAI_LECTURA_V2=1 la enciende.
 * APAGADA por defecto: sin ella se firma como hasta hoy (`timestamp.`) con el
 * secreto de /link, y nada cambia. Encenderla exige además el secreto de
 * lectura en el vault y el flag equivalente en GerarAI; la activación la
 * ordena el dueño, no este código.
 */
export function geraraiLecturaV2Enabled(env: NodeJS.ProcessEnv = process.env): boolean {
  // Flag exacto, como el resto de superficies sensibles: solo «1» enciende.
  // «true»/«on»/«sí» NO valen: un valor copiado de otro sitio no debe
  // cambiar en silencio qué secreto firma la lectura del patrimonio.
  return (env.PA_GERARAI_LECTURA_V2 ?? '').trim() === '1';
}
const LINK_TIMEOUT_MS = 10_000;
const CODE_RE = /^[A-Za-z0-9_-]{40,64}$/;

/** Código de `/link <código>`: un único token con la forma que emite GerarAI. */
export function parseLinkCode(args: string): string | null {
  const t = args.trim();
  return CODE_RE.test(t) ? t : null;
}

/** HMAC-SHA256 hex de `timestamp + "." + cuerpo`. */
export function signLinkProof(secret: string, timestamp: string, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(body, 'utf8').digest('hex');
}

/** HMAC-SHA256 hex de `timestamp.MÉTODO.ruta.` — una firma no vale para otra ruta. */
export function signGerarAiReadProof(
  secret: string,
  timestamp: string,
  method: string,
  path: string,
): string {
  return createHmac('sha256', secret)
    .update(`${timestamp}.${method.toUpperCase()}.${path}.`)
    .digest('hex');
}

export interface LinkProofInput {
  token: string;
  chatId: string;
  userId: string;
}

export function buildLinkProofBody(input: LinkProofInput): string {
  return JSON.stringify({
    token: input.token,
    chat_id: input.chatId,
    telegram_user_id: input.userId,
    chat_type: 'private',
  });
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/**
 * URL base de GerarAI ya validada y sin barra final, o null. HTTPS siempre; HTTP solo si
 * el destino es el propio equipo (túnel o docker en local). Sin usuario/clave en la URL.
 */
export function normalizeGerarAiUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.protocol === 'http:' && !isLoopback(u.hostname)) return null;
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

export type LinkFetch = (
  url: string,
  init: {
    method: 'POST';
    headers: Record<string, string>;
    body: string;
    redirect: 'error';
    signal: AbortSignal;
  },
) => Promise<{ status: number }>;

export interface LinkCommandInput {
  /** El dueño en su DM (vigilante:ownerUserId). Obligatorio: sin él no se firma nada. */
  isOwnerDm: boolean;
  /** Texto tras `/link`. */
  args: string;
  chatId: string;
  userId: string;
  isGroup?: boolean;
  /** Secreto compartido (vault), nunca del chat. */
  secret: string | undefined;
  /** URL base de GerarAI (vault). */
  baseUrl: string | undefined;
  fetch: LinkFetch;
  nowMs?: () => number;
}

export interface LinkCommandResult {
  reply: string;
  /** El mensaje con el código se borra del chat cuando se llegó a usar o ya no sirve. */
  deleteOriginal: boolean;
}

export async function handleLinkCommand(input: LinkCommandInput): Promise<LinkCommandResult> {
  if (input.isOwnerDm !== true) {
    // Con varios usuarios permitidos, solo el dueño puede vincular su chat: cualquier
    // otro generaría una prueba firmada por Asistenta para su propio DM.
    return {
      reply: 'Solo el dueño de Asistenta puede vincular alertas de GerarAI.',
      deleteOriginal: true,
    };
  }
  if (input.isGroup || input.chatId !== input.userId) {
    return {
      reply:
        'La vinculación solo vale desde nuestro chat privado. Genera otro código en GerarAI y mándamelo aquí, sin grupos.',
      deleteOriginal: true,
    };
  }
  const code = parseLinkCode(input.args);
  if (!code) {
    return {
      reply:
        'Uso: /link seguido del código que te da GerarAI en Ajustes > Telegram. Cópialo entero, sin espacios.',
      deleteOriginal: false,
    };
  }
  const base = normalizeGerarAiUrl(input.baseUrl);
  const secret = input.secret?.trim();
  if (!base || !secret || secret.length < LINK_SECRET_MIN_LENGTH) {
    return {
      reply:
        'Aún no puedo vincular con GerarAI: falta configurar en la bóveda la URL (gerarai:url, HTTPS) y el secreto compartido (gerarai:link-secret, 32+ caracteres). El código sigue valiendo 10 minutos.',
      deleteOriginal: false,
    };
  }
  const body = buildLinkProofBody({ token: code, chatId: input.chatId, userId: input.userId });
  const ts = String(Math.floor((input.nowMs ?? Date.now)() / 1000));
  let status: number;
  try {
    const res = await input.fetch(`${base}${LINK_PROOF_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-asistenta-timestamp': ts,
        'x-asistenta-signature': signLinkProof(secret, ts, body),
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(LINK_TIMEOUT_MS),
    });
    status = res.status;
  } catch {
    // Sin detalle del error: la URL o el cuerpo no deben acabar en el chat ni en el log.
    return {
      reply:
        'No he podido llegar a GerarAI. Revisa que esté en marcha y vuelve a mandar el mismo código (vale 10 minutos).',
      deleteOriginal: false,
    };
  }
  if (status >= 200 && status < 300) {
    return {
      reply:
        'Prueba enviada a GerarAI. Entra en Ajustes > Telegram, comprueba que el chat candidato es este y confírmalo. Hasta entonces no se enviará ninguna alerta.',
      deleteOriginal: true,
    };
  }
  if (status === 401 || status === 403) {
    return {
      reply:
        'GerarAI ha rechazado la prueba (firma, reloj o código no válido). Comprueba que el secreto compartido es el mismo en los dos lados y genera un código nuevo.',
      deleteOriginal: true,
    };
  }
  // El relé de GerarAI devuelve 409 si la prueba ya se usó o caducó.
  if (status === 404 || status === 409 || status === 410 || status === 422) {
    return {
      reply:
        'GerarAI no reconoce ese código: caducó, ya se usó o se generó otro después. Genera uno nuevo en Ajustes > Telegram.',
      deleteOriginal: true,
    };
  }
  return {
    reply: `GerarAI respondió con un error (${status}). Prueba de nuevo en un rato con el mismo código si no han pasado 10 minutos.`,
    deleteOriginal: false,
  };
}
