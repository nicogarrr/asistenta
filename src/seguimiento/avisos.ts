/**
 * Envío de avisos de compromisos vencidos/próximos. Tres candados, en orden:
 * 1. Flag PA_COMPROMISOS_AVISOS (apagado por defecto): sin él no sale nada
 *    fuera; los candidatos se pueden consultar con la herramienta.
 * 2. Árbitro global de avisos (interfaz `puedeAvisar`): el presupuesto diario
 *    agregado y el cooldown compartido los decide el árbitro, no este carril.
 *    Sin árbitro inyectado no se envía (fail-closed), para no estrenar un
 *    carril de proactividad sin gobierno.
 * 3. La huella del intento se conserva aunque se caiga el proceso. Solo un
 *    acuse se marca enviado; un fallo cierto se reintenta y una duda espera.
 * Un solo mensaje por pasada con todos los candidatos (digest), no uno por
 * compromiso.
 */
import type { ArbitroAvisos } from '../arbitro-avisos.js';
import { envioProactivoTelegram } from '../daemon/proactividad-wiring.js';
import { localDay } from '../datecontext.js';
import { envSwitchOn } from '../env-flags.js';
import { type Compromiso, CompromisoStore } from './compromisos.js';

export { CompromisoStore };

export const CARRIL_COMPROMISOS = 'compromisos';

export function textoAvisos(candidatos: Compromiso[], now: Date = new Date()): string {
  const lineas = candidatos.map((c) => {
    const vence = c.venceAt ? Date.parse(c.venceAt) : Number.NaN;
    const cuando = Number.isNaN(vence)
      ? ''
      : vence < now.getTime()
        ? ` (venció el ${localDay(vence)})`
        : ` (vence el ${localDay(vence)})`;
    return `- ${c.titulo}${cuando}`;
  });
  return ['Compromisos que piden ojo:', ...lineas].join('\n');
}

export async function enviarAvisosCompromisos(deps: {
  store: CompromisoStore;
  scope: string;
  send: (texto: string) => Promise<boolean | null>;
  arbitro?: Pick<ArbitroAvisos, 'intentar'>;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Promise<{ enviados: number; motivo: string }> {
  if (!envSwitchOn('PA_COMPROMISOS_AVISOS', deps.env ?? process.env)) {
    return { enviados: 0, motivo: 'flag-apagado' };
  }
  if (!deps.arbitro) return { enviados: 0, motivo: 'sin-arbitro' };
  const now = deps.now ?? new Date();
  const propuestas = deps.store.propuestasAviso(deps.scope, now);
  if (propuestas.length === 0) return { enviados: 0, motivo: 'nada-debido' };
  const candidatos = propuestas.map(({ compromiso }) => compromiso);
  const vencido = candidatos.some((c) => c.venceAt && Date.parse(c.venceAt) < now.getTime());
  const decision = deps.arbitro.intentar({
    carril: CARRIL_COMPROMISOS,
    prioridad: vencido ? 'alta' : 'normal',
    clave: `compromisos:${propuestas
      .map(({ compromiso: c, nivel }) => `${c.id}:${c.updatedAt}:${nivel}`)
      .sort()
      .join(',')}`,
  });
  if (!decision.permitido) return { enviados: 0, motivo: `arbitro-${decision.motivo}` };
  let token: string | null;
  try {
    token = deps.store.iniciarAviso(deps.scope, propuestas, now);
  } catch (err) {
    decision.reserva.liberar();
    throw err;
  }
  if (!token) {
    decision.reserva.liberar();
    return { enviados: 0, motivo: 'ya-no-debido' };
  }
  let ok: boolean | null;
  try {
    ok = await deps.send(textoAvisos(candidatos, now));
  } catch {
    ok = null;
  }
  if (ok === false) {
    try {
      deps.store.resolverAviso(token, false, now);
    } finally {
      decision.reserva.liberar();
    }
    return { enviados: 0, motivo: 'envio-fallido' };
  }
  decision.reserva.confirmar();
  if (ok !== true) return { enviados: 0, motivo: 'envio-incierto' };
  deps.store.resolverAviso(token, true, now);
  return { enviados: candidatos.length, motivo: 'enviado' };
}

/** Destino de un aviso de compromiso (chat e hilo dueño del ámbito). */
export interface CompromisoTarget {
  chatKey: string;
  chatId: string;
  threadId?: string;
  replyToMessageId?: string;
}

/**
 * Temporizador de avisos de compromisos (cada 30 min): recorre los ámbitos
 * con compromisos abiertos y envía el digest de cada uno a su chat dueño,
 * con el árbitro global aprobando el carril. Sin PA_COMPROMISOS_AVISOS no
 * sale nada (lo decide enviarAvisosCompromisos en cada pasada).
 */
export function startCompromisosTimer(deps: {
  store: CompromisoStore;
  arbitro: Pick<ArbitroAvisos, 'intentar'>;
  targetOf: (scopeKey: string) => CompromisoTarget | null;
  send: (target: CompromisoTarget, scopeKey: string, text: string) => Promise<boolean | null>;
  onError?: (err: unknown) => void;
  intervalMs?: number;
}): ReturnType<typeof setInterval> {
  const timer = setInterval(
    () => {
      void (async () => {
        for (const scopeKey of deps.store.scopesConAbiertos()) {
          const target = deps.targetOf(scopeKey);
          if (!target) continue;
          await enviarAvisosCompromisos({
            store: deps.store,
            scope: scopeKey,
            arbitro: deps.arbitro,
            send: (text) => deps.send(target, scopeKey, text),
          }).catch((err: unknown) => deps.onError?.(err));
        }
      })();
    },
    deps.intervalMs ?? 30 * 60_000,
  );
  timer.unref();
  return timer;
}

/** Cableado del daemon: avisos de compromisos por Telegram (fuera de cli.ts). */
export function arrancaAvisosCompromisos(deps: {
  store: CompromisoStore;
  arbitro: Pick<ArbitroAvisos, 'intentar'>;
  targetOf: (scopeKey: string) => CompromisoTarget | null;
  telegram: {
    account: string;
    send(
      msg: {
        channel: 'telegram';
        account: string;
        chatId: string;
        text: string;
        threadId?: string;
        replyToMessageId?: string;
      },
      onSent?: (messageId: string) => void,
    ): Promise<string | number | null | undefined>;
  };
  messageThread: { set(key: string, value: string): unknown };
  onError: (err: unknown) => void;
}): ReturnType<typeof setInterval> {
  return startCompromisosTimer({
    store: deps.store,
    arbitro: deps.arbitro,
    targetOf: deps.targetOf,
    send: (target, scopeKey, text) =>
      envioProactivoTelegram(async (onSent) => {
        const sentId = await deps.telegram.send(
          {
            channel: 'telegram',
            account: deps.telegram.account,
            chatId: target.chatId,
            text,
            threadId: target.threadId,
            replyToMessageId: target.replyToMessageId,
          },
          onSent,
        );
        if (!sentId) return null;
        const id = String(sentId);
        onSent(id);
        try {
          deps.messageThread.set(`${target.chatKey}:${id}`, scopeKey);
        } catch (err) {
          // Un fallo local al indexar el hilo no revoca el acuse del canal.
          try {
            deps.onError(err);
          } catch {
            // El aviso ya salió: no se reintenta por un fallo de diagnóstico.
          }
        }
        return id;
      }),
    onError: deps.onError,
  });
}
