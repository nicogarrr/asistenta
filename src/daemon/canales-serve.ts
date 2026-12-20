// Registro de canales del daemon, extraído de serveCommand (troceo PR5):
// mismo orden y mismos flags; devuelve lo que el resto del daemon usa.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ActionLog } from '../audit/log.js';
import { emailAuditRecord } from '../channels/email.js';
import { setupEmailChannel } from '../channels/email-setup.js';
import { registrarCanalesExternos } from '../channels/externos.js';
import { MessageJournal } from '../channels/message-journal.js';
import { ChannelRegistry } from '../channels/registry.js';
import { setupSignalChannel } from '../channels/signal.js';
import { setupWhatsAppChannel } from '../channels/whatsapp.js';
import { arrancarNodosDaemon } from '../daemon/nodos-wiring.js';
import { log } from '../log.js';
import { sendMail } from '../mail/client.js';
import { pollGmailCommandMail } from '../mail/command-inbox.js';
import { loadReadMailAccount } from '../mail/idle.js';
import { loadSendMailAccount } from '../mail/reply.js';
import { OpenGymError } from '../opengym/client.js';
import { makeOpenGymClient, NOT_CONFIGURED } from '../opengym/setup.js';
import { paths } from '../paths.js';
import { vaultGet } from '../vault.js';
import { resolveOwnerUserId } from '../vigilante.js';

export async function registrarCanalesServe(deps: {
  allowed: number[];
  token: string;
  actions: ActionLog;
}) {
  const { allowed, token, actions } = deps;
  // El dueño, como en el vigilante: allowlist de un solo usuario o `vigilante:ownerUserId`.
  const gateOwnerConfigured = Number((await vaultGet('vigilante:ownerUserId'))?.trim());
  const gateOwnerId = resolveOwnerUserId(
    allowed,
    Number.isSafeInteger(gateOwnerConfigured) && gateOwnerConfigured > 0
      ? gateOwnerConfigured
      : null,
  );

  // Canal de QA solo en la sandbox (PA_QA_CHANNEL=1): mismo pipeline, entrada y salida por ficheros.
  // grammY (~35 módulos) solo se carga aquí, al arrancar el canal: `pa ayuda` y las
  // demás órdenes que no abren Telegram no lo pagan (ver channels/telegram-shared.ts).
  const { TelegramChannel, sendDefinitelyFailed } = await import('../channels/telegram.js');
  const telegram =
    process.env.PA_QA_CHANNEL === '1'
      ? new (await import('../channels/qa.js')).QaChannel({
          token,
          allowedUserIds: allowed,
          dir: join(paths.state, 'qa'),
        })
      : new TelegramChannel({
          token,
          allowedUserIds: allowed,
          ...(gateOwnerId !== null ? { ownerUserId: gateOwnerId } : {}),
          // Reacciones (👎/🤔) a respuestas de antes de un reinicio: telegram-enviados.ts.
          sentTextsFile: join(paths.state, 'telegram-respuestas-recientes.json'),
        });

  /** Estado de openGym (solo lectura). Lanza OpenGymError con el motivo si no se puede. */
  const gymDeps = {
    load: async () => {
      const client = await makeOpenGymClient();
      if (!client) throw new OpenGymError('config', NOT_CONFIGURED);
      return (await client.getState()).state;
    },
  };
  // Journal multicanal: dedup de entrantes que reentregan (correo/WhatsApp/
  // Signal) y registro de mensajes sin guardar el texto. Ver docs/mensajeria.md.
  const registry = new ChannelRegistry({
    journal: new MessageJournal(join(paths.state, 'mensajes-journal.jsonl')),
  });
  registry.register(telegram);
  // F10: correo como canal (apagado salvo PA_CORREO_CANAL=1; solo remitentes de la lista con dkim=pass).
  const emailSetup = await setupEmailChannel({
    stateDir: paths.state,
    loadRead: () => loadReadMailAccount(),
    loadSend: () => loadSendMailAccount(),
    send: (account, req) => sendMail(account, req),
    poll: (account, cursorFile) => pollGmailCommandMail(account, cursorFile),
    audit: (e) => {
      if (e.accepted) {
        log.info('correo canal: aceptado', e);
        return;
      }
      log.warn('correo canal: ignorado', e);
      actions.record(emailAuditRecord(e));
    },
  });
  if (emailSetup.channel) registry.register(emailSetup.channel);
  else if (process.env.PA_CORREO_CANAL === '1')
    log.warn('correo canal sin arrancar', { reason: emailSetup.reason });
  // WhatsApp/Signal: adaptadores completos tras flag apagado; sin flag no se
  // registra nada ni se toca ninguna cuenta (docs/mensajeria.md).
  const whatsAppSetup = setupWhatsAppChannel();
  if (whatsAppSetup.channel) registry.register(whatsAppSetup.channel);
  else if (process.env.PA_WHATSAPP_CANAL === '1')
    log.warn('whatsapp canal sin arrancar', { reason: whatsAppSetup.reason });
  const signalSetup = setupSignalChannel();
  if (signalSetup.channel) registry.register(signalSetup.channel);
  else if (process.env.PA_SIGNAL_CANAL === '1')
    log.warn('signal canal sin arrancar', { reason: signalSetup.reason });
  // Slack/Discord/Matrix/WebChat: API oficial o protocolo estándar, cada
  // uno tras su flag apagado y por la puerta del manifiesto. Con flag y
  // sin cuenta del dueño, el motivo queda en el log (docs/mensajeria.md).
  for (const estado of await registrarCanalesExternos(registry)) {
    if (estado.registrado) log.info('canal externo registrado', { canal: estado.canal });
    else if (estado.reason)
      log.warn('canal externo sin arrancar', { canal: estado.canal, reason: estado.reason });
  }
  // Nodos emparejados por WebSocket loopback/Tailscale (PA_NODOS_WS=1):
  // identidad unificada con el registro de dispositivos y Gate al dueño
  // en cada comando sensible, sin alcance reutilizable.
  const nodosDaemon = await arrancarNodosDaemon({
    stateDir: paths.state,
    preguntar:
      gateOwnerId !== null
        ? async (pregunta) => {
            const choice = await telegram.offerApproval(
              randomUUID(),
              String(gateOwnerId),
              pregunta,
              { askScope: false, thumbOk: false },
            );
            return choice.approved;
          }
        : undefined,
  });
  if (!nodosDaemon.nodos && process.env.PA_NODOS_WS === '1')
    log.warn('nodos sin arrancar', { reason: nodosDaemon.reason });
  return {
    gateOwnerId,
    telegram,
    TelegramChannel,
    sendDefinitelyFailed,
    gymDeps,
    registry,
    whatsAppSetup,
    nodosDaemon,
  };
}
