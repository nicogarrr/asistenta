import { isGrantOrigin } from '../browser/grants.js';
import type { BrowserService } from '../browser/service.js';
import { chatKey, type Inbound } from '../channels/types.js';
import { isOwnerDm } from '../vigilante.js';
import { inspectionThreadKey } from './inspection-thread.js';

interface SiteCommandDeps {
  ownerId: number | null;
  account: string;
  activeTopic(chat: string): string | undefined;
  replyThread(chat: string, id: string): string | undefined;
  browserFor(
    scope: string,
  ): Pick<BrowserService, 'sitePermissions' | 'revokeOrigin' | 'automaticNavigation'>;
}

const how =
  'Para retirar solo un origen, copia el protocolo, el nombre y el puerto tal como aparecen, sin ruta ni parámetros: `/permisos sitios revocar https://ejemplo.test`.';
const ambiguous =
  'No puedo identificar ese hilo con seguridad. Usa /permisos sitios sin responder a otro mensaje, o selecciona antes el tema.';
const date = new Intl.DateTimeFormat('es-ES', {
  dateStyle: 'short',
  timeStyle: 'medium',
  timeZone: 'Europe/Madrid',
});
const pageSize = 8;

/** Comando explícito del dueño. No abre un hilo, no navega y nunca recibe un ámbito escrito. */
export function browserSitesReply(
  inbound: Inbound,
  args: string,
  deps: SiteCommandDeps,
): { text: string; scope?: string } {
  if (
    !inbound.authorised ||
    inbound.isGroup ||
    inbound.forwardedFrom !== undefined ||
    !isOwnerDm(inbound, deps.ownerId) ||
    !deps.account ||
    inbound.account !== deps.account ||
    /[:#]/.test(inbound.account) ||
    (inbound.threadId !== undefined && !/^\d+$/.test(inbound.threadId))
  ) {
    return { text: 'Escríbeme el comando directamente en el chat privado del dueño.' };
  }
  const revoke = /^revocar[ \t]+(\S+)$/i.exec(args)?.[1];
  if (revoke ? !isGrantOrigin(revoke) : args !== '' && !/^[1-9]\d{0,6}$/.test(args))
    return { text: how };
  try {
    const chat = chatKey(inbound);
    const activeTopic = deps.activeTopic(chat);
    const replyThreadKey = inbound.replyToMessageId
      ? deps.replyThread(chat, inbound.replyToMessageId)
      : undefined;
    const scope = inspectionThreadKey({
      chatKey: chat,
      activeTopic,
      replyThreadKey,
      threadId: inbound.threadId,
    });
    // En una respuesta sin resolver o con dos destinos posibles nunca usar main por defecto.
    if (
      !scope.startsWith(`${chat}#`) ||
      !scope.slice(chat.length + 1) ||
      scope.slice(chat.length + 1).includes('#') ||
      (inbound.replyToMessageId && replyThreadKey !== scope)
    )
      return { text: ambiguous };
    const browser = deps.browserFor(scope);
    const notice = browser.automaticNavigation ? ' El control automático permanece activo.' : '';
    if (revoke) {
      const removed = browser.revokeOrigin(scope, revoke);
      return {
        scope,
        text:
          (removed
            ? `He retirado el permiso de navegación para \`${revoke}\` solo en este hilo.`
            : 'No había ningún permiso para ese origen en este hilo.') + notice,
      };
    }

    const sites = browser.sitePermissions(scope);
    if (!sites.length)
      return { scope, text: `En este hilo no hay permisos de navegación activos.${notice}` };
    const page = Number(args || '1');
    const pages = Math.ceil(sites.length / pageSize);
    if (page > pages) return { scope, text: 'Página no disponible. Vuelve a /permisos sitios.' };
    const rows = sites
      .slice((page - 1) * pageSize, page * pageSize)
      .map(
        (site) =>
          `• \`${site.origin}\` · ${site.scope === 'session' ? 'Por ahora' : 'Siempre'} hasta ${date.format(site.expiresAt)}`,
      );
    if (page < pages) rows.push(`Siguiente: /permisos sitios ${page + 1}`);
    return {
      scope,
      text: [
        `Navegación en este hilo · ${page}/${pages} · hora peninsular.${notice}`,
        ...rows,
        how,
      ].join('\n'),
    };
  } catch {
    return {
      text: 'No he podido comprobar los permisos de navegación. Vuelve a intentarlo con /permisos sitios.',
    };
  }
}
