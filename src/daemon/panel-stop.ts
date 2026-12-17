import { isQaInbox } from '../channels/qa-origin.js';
import type { Inbound } from '../channels/types.js';
import { isOwnerDm } from '../vigilante.js';
import { ReintentosPanel } from './reintento-panel.js';

/**
 * Un registro por daemon, no por chatKey: el panel usa telegram:dm y el DM usa
 * telegram:main. Igualarlos también uniría colas, permisos y tareas de fondo.
 * El panel solo registra peticiones ya autorizadas, nunca recibe parar().
 */
export class PanelStop {
  readonly #owner: number | null;
  readonly #turnos = new Set<AbortController>();
  #generacion = 0;
  readonly reintentos = new ReintentosPanel();
  alRevocar?: () => void;

  constructor(owner: number | null) {
    this.#owner = owner;
  }

  registrar(corte: AbortController): () => void {
    const soltar = () => {
      this.#turnos.delete(corte);
      corte.signal.removeEventListener('abort', soltar);
    };
    if (!corte.signal.aborted) {
      this.#turnos.add(corte);
      corte.signal.addEventListener('abort', soltar, { once: true });
    }
    return soltar;
  }

  /** También caduca un reintento automático que el navegador aún no ha enviado. */
  vigente(signal?: AbortSignal): (() => boolean) | undefined {
    if (!signal) return undefined;
    const marca = this.#generacion;
    return () => !signal.aborted && marca === this.#generacion;
  }

  parar(m: Inbound, owner: number | null): number {
    if (
      owner === null ||
      !Number.isSafeInteger(owner) ||
      owner <= 0 ||
      owner !== this.#owner ||
      !isOwnerDm(m, owner) ||
      m.account !== 'main' ||
      m.authorised !== true ||
      m.isGroup !== false ||
      m.threadId !== undefined ||
      m.replyToMessageId !== undefined ||
      m.forwardedFrom !== undefined ||
      isQaInbox(m) ||
      m.text.trim().toLowerCase() !== '/stop'
    )
      return 0;
    this.#generacion++;
    this.reintentos.cancelar();
    // Copia antes de notificar: abort() puede arrancar trabajo nuevo en el acto.
    const anteriores = [...this.#turnos];
    for (const corte of anteriores) corte.abort();
    this.alRevocar?.();
    return anteriores.length;
  }
}
