/** Topes del tarpit: lo que impide que el señuelo gaste sockets, memoria o tiempo sin límite. */

export const MAX_RETARDO_MS = 2000;
export const TIEMPO_CONEXION_MS = 10_000;

export interface LimitesOpts {
  /** Conexiones simultáneas en total. */
  global: number;
  /** Conexiones simultáneas por dirección. */
  porIp: number;
}

export const LIMITES_POR_DEFECTO: LimitesOpts = { global: 32, porIp: 8 };

/** Retraso por respuesta: nunca negativo, nunca NaN, nunca más del tope. */
export function clampRetardo(ms: number): number {
  if (!Number.isFinite(ms) || ms < 0) return 0;
  return Math.min(Math.floor(ms), MAX_RETARDO_MS);
}

/** Cuenta conexiones activas. Al llegar al tope devuelve null: se cierra, no se encola. */
export class Limites {
  readonly #opts: LimitesOpts;
  readonly #porIp = new Map<string, number>();
  #total = 0;

  constructor(opts: LimitesOpts = LIMITES_POR_DEFECTO) {
    this.#opts = opts;
  }

  /** Devuelve la función que libera el hueco (idempotente), o null si no hay sitio. */
  entrar(ip: string): (() => void) | null {
    const n = this.#porIp.get(ip) ?? 0;
    if (this.#total >= this.#opts.global || n >= this.#opts.porIp) return null;
    this.#total++;
    this.#porIp.set(ip, n + 1);
    let liberada = false;
    return () => {
      if (liberada) return;
      liberada = true;
      this.#total--;
      const m = (this.#porIp.get(ip) ?? 1) - 1;
      if (m <= 0) this.#porIp.delete(ip);
      else this.#porIp.set(ip, m);
    };
  }

  activas(): number {
    return this.#total;
  }

  /** Direcciones con alguna conexión abierta (para comprobar que no queda rastro al liberar). */
  ips(): number {
    return this.#porIp.size;
  }
}
