import type { AgentTool } from '@earendil-works/pi-agent-core';
import { type Inbound, parseChatKey } from '../channels/types.js';
import { PuenteMovil, puenteActivo } from '../movil/puente.js';
import type { RecibosFinalesMovil } from '../movil/recibos.js';
import { createMovilControlTool } from '../tools/movil-control.js';
import { isOwnerDm } from '../vigilante.js';

export function stardiveParaTurno(opts: {
  chatKey: string;
  cuenta: string;
  ownerId: number | null;
  inbound: Inbound;
  sigueActivo: () => boolean;
  plataforma?: 'iphone' | 'android';
  recibos: () => RecibosFinalesMovil;
  env?: NodeJS.ProcessEnv;
  puente?: () => PuenteMovil;
}): AgentTool | undefined {
  const env = opts.env ?? process.env;
  const chat = parseChatKey(opts.chatKey);
  const autorizada = () =>
    opts.inbound.authorised &&
    !opts.inbound.isGroup &&
    !opts.inbound.agenteId &&
    chat.channel === 'telegram' &&
    chat.account === opts.cuenta &&
    opts.inbound.account === opts.cuenta &&
    chat.chatId === opts.inbound.chatId &&
    isOwnerDm(opts.inbound, opts.ownerId) &&
    opts.sigueActivo();
  if (!puenteActivo(env) || !autorizada()) return undefined;
  const tool = createMovilControlTool(opts.puente ?? (() => PuenteMovil.desdeEnv(env)), {
    recibos: opts.recibos(),
  });
  const execute = tool.execute.bind(tool);
  return {
    ...tool,
    async execute(id, params, signal, onUpdate) {
      if (!autorizada()) {
        return {
          content: [{ type: 'text' as const, text: 'El turno de Stardive ya no está autorizado.' }],
          details: {},
        };
      }
      const pedido = params as Parameters<typeof execute>[1];
      if (opts.plataforma && pedido?.plataforma !== opts.plataforma) {
        return {
          content: [
            { type: 'text' as const, text: 'Ese no es el dispositivo indicado en este turno.' },
          ],
          details: {},
        };
      }
      return execute(id, pedido, signal, onUpdate);
    },
  };
}

export function tipoTurnoStardive(inbound: Inbound, ownerId: number | null) {
  if (
    !inbound.authorised ||
    inbound.isGroup ||
    !isOwnerDm(inbound, ownerId) ||
    inbound.forwardedFrom ||
    inbound.replyToMessageId ||
    inbound.replyQuote ||
    inbound.replyQuotePart ||
    inbound.audioFileId ||
    inbound.photoFileId ||
    inbound.documentFileId ||
    inbound.images?.length
  )
    return null;
  const text = inbound.text.trim();
  if (
    /^¿?\s*(?:(?:est[aá]s\s+conectad[ao]\s+a\s+(?:mi|el)|(?:est[aá]|sigue)\s+conectado\s+(?:mi|el))\s+iPhone|(?:comprueba|consulta|mira)\s+(?:si\s+est[aá]\s+conectado\s+(?:mi|el)|el\s+estado\s+(?:de\s+mi|del))\s+iPhone)[?.!\s]*$/iu.test(
      text,
    )
  )
    return 'estado';
  if (
    /^(?:usa|utiliza)\s+(?:solo\s+)?`?movil_control`?\s*,\s*iPhone\s*,\s*acci[oó]n\s+estado[.!?\s]*(?:No uses (?:el )?navegador ni (?:la )?consola[.!?\s]*)?$/iu.test(
      text,
    )
  )
    return 'estado';
  if (
    text.length <= 800 &&
    !/[`"'«»\r\n]/u.test(text) &&
    !/\b(?:no|sin|evita)\s+(?:uses?|utilices?|usar|utilizar)?\s*(?:stardive|ictrl|movil_control)\b/iu.test(
      text,
    ) &&
    !/\b(?:en|desde|con)\s+(?:mi|el|la)\s+(?:pc|ordenador|escritorio|tele|android)\b/iu.test(
      text,
    ) &&
    (/^(?:usa|utiliza)\s+(?:solo\s+)?(?:stardive|ictrl|movil_control)\b/iu.test(text) ||
      /\b(?:con|por|mediante|usando)\s+(?:stardive|ictrl|movil_control)\b/iu.test(text))
  )
    return 'control';
  return null;
}

export const HERRAMIENTAS_STARDIVE = new Set(['movil_control', 'done', 'preguntar']);

export async function estadoStardive(
  env: NodeJS.ProcessEnv = process.env,
  puente: () => PuenteMovil = () => PuenteMovil.desdeEnv(env),
) {
  if (!puenteActivo(env))
    return 'Stardive no está configurado en Asistenta. No he probado otro dispositivo.';
  const result = await puente().llamar(
    { plataforma: 'iphone', accion: 'estado' },
    AbortSignal.timeout(6_000),
  );
  return result.ok
    ? 'Tu iPhone está conectado por Stardive.'
    : 'No he podido conectar con el iPhone por Stardive. No he probado otro dispositivo.';
}
