import { randomUUID } from 'node:crypto';
import { DOMAIN_GRANT_TTL_MS, DOMAIN_SESSION_MS, normalizeGrantHost } from '../browser/grants.js';
import type { TelegramChannel } from '../channels/telegram.js';

/** La respuesta entera: un sí sin modalidad nunca equivale a «Siempre». */
export function askDomain(
  channel: Pick<TelegramChannel, 'offerApproval'>,
  chatId: string,
  domain: string,
  reason: string,
  origin: string,
) {
  const askScope = normalizeGrantHost(domain) !== null;
  const note = askScope
    ? `Solo navegación en ${origin}, en este hilo. Por ahora: hasta ${DOMAIN_SESSION_MS / 1000} s con el navegador abierto. Siempre: ${DOMAIN_GRANT_TTL_MS / 86_400_000} días. No incluye subdominios. En el chat privado del dueño: /permisos sitios.`
    : 'Solo esta navegación. No se puede guardar este destino.';
  return channel.offerApproval(randomUUID(), chatId, `¿Abro ${origin}?\n${reason}\n${note}`, {
    askScope,
    thumbOk: askScope,
  });
}
