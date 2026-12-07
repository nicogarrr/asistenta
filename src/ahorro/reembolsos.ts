/**
 * Ahorro, pieza C1: cargos duplicados y el borrador de la reclamación. Puro y SIN envío.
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
