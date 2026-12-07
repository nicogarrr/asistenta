/**
 * Ahorro, pieza C: cargos duplicados (C1), cargos tras una baja confirmada (C2a) y los borradores
 * de la reclamación. Puro y SIN envío.
 *
 * Regla (a) del diseño: mismo comercio, mismo importe y mismo asunto en 48 h (`REPEAT_WINDOW_MS`,
 * la misma ventana del vigilante de cargos). Solo con prueba positiva: importe ilegible o sin
 * descriptor no cuenta. Si el mismo comercio ya mandó un abono/reembolso posterior al segundo
 * cargo (con ese importe o sin importe legible), el caso se da por atendido y no se propone.
 *
 * El resultado es un caso y un TEXTO. No hay destinatario, ni envío, ni acción: mandar la
 * reclamación exige la aprobación del texto exacto y del destinatario (docs/ahorro.md, punto 6).
 * Todo es lectura heurística del correo, no un hecho bancario.
 */
import { REPEAT_WINDOW_MS } from '../ojo-charges.js';
import type { Signal } from './detector.js';
import { formatCents, formatDate, safeMerchant } from './propuesta.js';

export interface CasoReembolso {
  regla: 'cargo_duplicado';
  merchant: string;
  cents: number;
  /** El cargo que se considera legítimo. */
  original: Signal;
  /** El cargo que parece repetido y se reclamaría. */
  repetido: Signal;
}

const esCargo = (s: Signal): boolean => s.kind === 'charge' && s.cents !== null && !!s.descriptor;

export function cazarCargosDuplicados(signals: readonly Signal[]): CasoReembolso[] {
  const cargos = signals.filter(esCargo).sort((a, b) => a.at - b.at);
  const abonos = signals.filter((s) => s.kind === 'refund');
  const casos: CasoReembolso[] = [];
  for (let i = 0; i < cargos.length; i++) {
    const rep = cargos[i] as Signal;
    let original: Signal | undefined;
    for (let j = i - 1; j >= 0; j--) {
      const c = cargos[j] as Signal;
      if (rep.at - c.at > REPEAT_WINDOW_MS) break;
      if (
        c.msgId !== rep.msgId &&
        c.merchant === rep.merchant &&
        c.cents === rep.cents &&
        c.descriptor === rep.descriptor
      ) {
        original = c;
        break;
      }
    }
    if (!original) continue;
    const atendido = abonos.some(
      (a) =>
        a.merchant === rep.merchant &&
        a.at >= rep.at &&
        (a.cents === null || a.cents === rep.cents),
    );
    if (atendido) continue;
    casos.push({
      regla: 'cargo_duplicado',
      merchant: rep.merchant,
      cents: rep.cents as number,
      original,
      repetido: rep,
    });
  }
  return casos;
}

/** Borrador de la reclamación. Sin destinatario y sin envío: solo texto para que Nico lo revise. */
export function redactarReclamacion(caso: CasoReembolso): string {
  const comercio = safeMerchant(caso.merchant);
  const importe = formatCents(caso.cents);
  return [
    `✉️ BORRADOR (no enviado) · reclamación a ${comercio}`,
    'Destinatario: sin elegir. Hay que indicar la dirección de soporte del comercio; no la adivino.',
    '',
    `Asunto: Cargo duplicado de ${importe}`,
    '',
    'Hola:',
    `Veo en mi correo dos cobros iguales de ${importe}, el ${formatDate(caso.original.at)} y el ${formatDate(caso.repetido.at)}, con el mismo concepto. Creo que el segundo es un cargo duplicado.`,
    `Os pido que lo revisen y, si es así, me devuelvan los ${importe} del segundo cobro por el mismo medio de pago.`,
    'Gracias.',
    '',
    'Inferido del correo, no de mi banco. No se envía nada sin que Nico apruebe el texto exacto y el destinatario.',
  ].join('\n');
}

/** Un cobro tras una baja necesita al menos un día de margen: el recibo final de la baja no cuenta. */
export const MARGEN_BAJA_MS = 86_400_000;
/** Pasado este plazo desde la baja, un cobro es más probable que sea una alta nueva que un error. */
export const PLAZO_BAJA_MS = 120 * 86_400_000;

export interface CasoBaja {
  regla: 'cargo_tras_baja';
  merchant: string;
  cents: number;
  /** El correo de baja confirmada. */
  baja: Signal;
  /** El cobro posterior. */
  cargo: Signal;
}

/**
 * Regla (b): un cobro de suscripción (no un cargo suelto) con importe legible, del mismo comercio,
 * entre 1 día y 120 días después de un correo de baja confirmada. Se da por atendido si el comercio
 * mandó después un abono (con ese importe o sin importe legible). No sabe si Nico volvió a darse de
 * alta: por eso se llama «posible» y solo sale como borrador.
 */
export function cazarCargosTrasBaja(signals: readonly Signal[]): CasoBaja[] {
  const bajas = signals.filter((s) => s.kind === 'cancellation');
  const abonos = signals.filter((s) => s.kind === 'refund');
  const casos: CasoBaja[] = [];
  const cargos = signals
    .filter((s) => s.kind === 'charge' && s.cents !== null && s.neutral !== true)
    .sort((a, b) => a.at - b.at);
  for (const cargo of cargos) {
    // La baja más reciente anterior al cobro: si hay una alta nueva entre medias, no se sabe.
    const baja = bajas
      .filter((b) => b.merchant === cargo.merchant && b.at < cargo.at)
      .sort((a, b) => b.at - a.at)[0];
    if (!baja) continue;
    if (cargo.at - baja.at < MARGEN_BAJA_MS || cargo.at - baja.at > PLAZO_BAJA_MS) continue;
    const atendido = abonos.some(
      (a) =>
        a.merchant === cargo.merchant &&
        a.at >= cargo.at &&
        (a.cents === null || a.cents === cargo.cents),
    );
    if (atendido) continue;
    casos.push({
      regla: 'cargo_tras_baja',
      merchant: cargo.merchant,
      cents: cargo.cents as number,
      baja,
      cargo,
    });
  }
  return casos;
}

export function redactarReclamacionBaja(caso: CasoBaja): string {
  const comercio = safeMerchant(caso.merchant);
  const importe = formatCents(caso.cents);
  return [
    `✉️ BORRADOR (no enviado) · reclamación a ${comercio}`,
    'Destinatario: sin elegir. Hay que indicar la dirección de soporte del comercio; no la adivino.',
    '',
    `Asunto: Cobro de ${importe} después de la baja`,
    '',
    'Hola:',
    `Recibí vuestra confirmación de baja el ${formatDate(caso.baja.at)} y, aun así, veo un cobro de ${importe} el ${formatDate(caso.cargo.at)}.`,
    `Os pido que lo revisen y, si la baja estaba confirmada, me devuelvan los ${importe} por el mismo medio de pago.`,
    'Gracias.',
    '',
    'Inferido del correo, no de mi banco. No se envía nada sin que Nico apruebe el texto exacto y el destinatario.',
  ].join('\n');
}
