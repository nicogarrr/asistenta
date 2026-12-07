/**
 * Ahorro, pieza E1: el escaneo periódico del correo, de SOLO LECTURA.
 *
 * `AhorroEscaneo.tick()` repite `scanMail` (tope de pasadas por tick) hasta llegar al final del
 * correo pendiente y guarda las señales en la base local. No avisa, no propone, no escribe en el
 * correo ni manda nada: ver las suscripciones y los reembolsos es cosa de la herramienta `ahorro`.
 * Nunca se solapan dos escaneos, y un error no tumba el daemon (se anota con un texto fijo).
 */
import type { DatabaseSync } from 'node:sqlite';
import { type MailSource, scanMail } from './escaner.js';

export const MAX_PASADAS_POR_TICK = 5;

export interface EscaneoResultado {
  ok: boolean;
  pasadas: number;
  escaneados: number;
  nuevasSenales: number;
  /** `true` si quedaba correo pendiente al llegar al tope de pasadas (sigue en el próximo tick). */
  pendiente: boolean;
  error?: string;
}

export class AhorroEscaneo {
  private corriendo = false;

  private readonly deps: {
    db: DatabaseSync;
    source: MailSource;
    enabled: () => boolean;
    now?: () => number;
    log?: (msg: string, data: Record<string, unknown>) => void;
  };

  constructor(deps: AhorroEscaneo['deps']) {
    this.deps = deps;
  }

  async tick(): Promise<EscaneoResultado | null> {
    if (this.corriendo || !this.deps.enabled()) return null;
    this.corriendo = true;
    try {
      const total: EscaneoResultado = {
        ok: true,
        pasadas: 0,
        escaneados: 0,
        nuevasSenales: 0,
        pendiente: false,
      };
      for (let i = 0; i < MAX_PASADAS_POR_TICK; i++) {
        const r = await scanMail(this.deps.db, this.deps.source, (this.deps.now ?? Date.now)());
        if (!r.ok) {
          total.ok = false;
          total.error = r.error;
          break;
        }
        total.pasadas++;
        total.escaneados += r.scanned;
        total.nuevasSenales += r.newSignals;
        total.pendiente = r.hasMore;
        if (!r.hasMore) break;
      }
      this.deps.log?.('ahorro escaneo', { ...total });
      return total;
    } catch {
      return {
        ok: false,
        pasadas: 0,
        escaneados: 0,
        nuevasSenales: 0,
        pendiente: false,
        error: 'fallo inesperado en el escaneo',
      };
    } finally {
      this.corriendo = false;
    }
  }
}
