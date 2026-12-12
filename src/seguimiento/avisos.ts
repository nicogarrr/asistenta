/**
 * Envío de avisos de compromisos vencidos/próximos. Tres candados, en orden:
 * 1. Flag PA_COMPROMISOS_AVISOS (apagado por defecto): sin él no sale nada
 *    fuera; los candidatos se pueden consultar con la herramienta.
 * 2. Árbitro global de avisos (interfaz `puedeAvisar`): el presupuesto diario
 *    agregado y el cooldown compartido los decide el árbitro, no este carril.
 *    Sin árbitro inyectado no se envía (fail-closed), para no estrenar un
 *    carril de proactividad sin gobierno.
 * 3. Solo se marca avisado lo que el envío confirmó; un fallo se reintenta
 *    en la siguiente pasada sin consumir escalado.
 * Un solo mensaje por pasada con todos los candidatos (digest), no uno por
 * compromiso.
 */
import type { ArbitroAvisos } from '../arbitro-avisos.js';
import { envSwitchOn } from '../env-flags.js';
import type { Compromiso, CompromisoStore } from './compromisos.js';

export const CARRIL_COMPROMISOS = 'compromisos';

export function textoAvisos(candidatos: Compromiso[], now: Date = new Date()): string {
  const lineas = candidatos.map((c) => {
    const vence = c.venceAt ? Date.parse(c.venceAt) : Number.NaN;
    const cuando = Number.isNaN(vence)
      ? ''
      : vence < now.getTime()
        ? ` (venció el ${new Date(vence).toISOString().slice(0, 10)})`
        : ` (vence el ${new Date(vence).toISOString().slice(0, 10)})`;
    return `- ${c.titulo}${cuando}`;
  });
  return ['Compromisos que piden ojo:', ...lineas].join('\n');
}

export async function enviarAvisosCompromisos(deps: {
  store: CompromisoStore;
  scope: string;
  send: (texto: string) => Promise<boolean>;
  arbitro?: Pick<ArbitroAvisos, 'intentar'>;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Promise<{ enviados: number; motivo: string }> {
  if (!envSwitchOn('PA_COMPROMISOS_AVISOS', deps.env ?? process.env)) {
    return { enviados: 0, motivo: 'flag-apagado' };
  }
  if (!deps.arbitro) return { enviados: 0, motivo: 'sin-arbitro' };
  const now = deps.now ?? new Date();
  const candidatos = deps.store.avisosDebidos(deps.scope, now);
  if (candidatos.length === 0) return { enviados: 0, motivo: 'nada-debido' };
  const vencido = candidatos.some((c) => c.venceAt && Date.parse(c.venceAt) < now.getTime());
  const decision = deps.arbitro.intentar({
    carril: CARRIL_COMPROMISOS,
    prioridad: vencido ? 'alta' : 'normal',
    clave: `compromisos:${candidatos
      .map((c) => c.id)
      .sort()
      .join(',')}`,
  });
  if (!decision.permitido) return { enviados: 0, motivo: `arbitro-${decision.motivo}` };
  const ok = await deps.send(textoAvisos(candidatos, now)).catch(() => false);
  if (!ok) {
    decision.reserva.liberar();
    return { enviados: 0, motivo: 'envio-fallido' };
  }
  decision.reserva.confirmar();
  for (const c of candidatos) deps.store.marcarAvisado(c.id, now);
  return { enviados: candidatos.length, motivo: 'enviado' };
}
