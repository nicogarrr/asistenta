import { randomBytes } from 'node:crypto';
import type { PanelChatReply } from './panel-chat.js';

export function esReciboPanel(valor: unknown): valor is string {
  return typeof valor === 'string' && /^[a-f0-9]{32}$/.test(valor);
}

/** Un solo intento por panel, no por pestaña: todas usan el mismo LastTurns.
 * El recibo no autentica, no contiene texto y solo existe durante un fallo
 * recuperable. La espera mayor del navegador es de 15 minutos. */
export class ReintentosPanel {
  #actual?: symbol;
  #recibo?: { id: string; hasta: number };

  cancelar(): void {
    this.#actual = undefined;
    this.#recibo = undefined;
  }

  /** Antes del primer await: un mensaje pendiente también invalida el anterior. */
  iniciar(): symbol {
    this.cancelar();
    this.#actual = Symbol();
    return this.#actual;
  }

  vigente(intento: symbol): boolean {
    return this.#actual === intento;
  }

  /** Solo outageRecovery === 'retry'. No emitir tras efectos ni al cambiar de turno. */
  terminar(intento: symbol, respuesta: PanelChatReply): PanelChatReply & { recibo?: string } {
    if (!respuesta.outage) return respuesta;
    if (!this.vigente(intento) || respuesta.images?.length || respuesta.files?.length) {
      const { outage: _, ...sinReintento } = respuesta;
      return sinReintento;
    }
    const id = randomBytes(16).toString('hex');
    this.#recibo = { id, hasta: Date.now() + 30 * 60_000 };
    return { ...respuesta, recibo: id };
  }

  /** Comprobar y consumir sin ceder el turno. Una segunda petición no rebobina. */
  tomar(anterior: symbol | undefined, recibo: string): symbol | undefined {
    if (!anterior || !this.vigente(anterior) || !this.#recibo || this.#recibo.id !== recibo) {
      return undefined;
    }
    if (Date.now() >= this.#recibo.hasta) {
      this.cancelar();
      return undefined;
    }
    return this.iniciar();
  }
}
