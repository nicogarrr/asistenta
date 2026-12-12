/**
 * Árbitro global de avisos proactivos.
 *
 * Hasta aquí cada carril (vigilante, ojo de eventos, briefing, latidos, watch de
 * páginas, metas…) tenía su propio tope y ninguno veía el total: un día malo
 * podía sumar muchos avisos «correctos» seguidos. Este módulo es el único
 * sitio que ve todos los carriles y decide, con las mismas reglas para todos:
 *
 * - PRIORIDAD: `critica` (pago/plazo que vence ya) nunca espera: ni silencio,
 *   ni presupuesto, ni cooldown. `alta` (briefing, metas, recordatorios) se
 *   salta el cooldown y puede usar la reserva del presupuesto. `normal` y
 *   `baja` (ahorro, descargas…) son las primeras en esperar.
 * - PRESUPUESTO agregado de 24 h (ventana rodante) según el ritmo que fijó el
 *   dueño con `/avisos`: normal 12, menos 6, minimo 3. El último cuarto queda
 *   reservado para avisos `alta`: lo normal no puede dejar sin sitio a lo
 *   importante que llegue después.
 * - COOLDOWN global entre avisos normal/baja de CUALQUIER carril (normal
 *   10 min, menos 30 min, minimo 2 h): dos carriles no pueden escribir a la
 *   vez aunque cada uno respete su propio ritmo.
 * - SILENCIO: en horas de silencio lo no crítico espera (no se pierde: el
 *   carril reintenta, igual que ya hacía con su propio silencio).
 * - DEDUP entre carriles: la misma clave no sale dos veces en 7 días, la
 *   mande quien la mande. La clave se guarda hasheada; nunca se guarda el
 *   texto del aviso.
 *
 * Uso: `intentar()` reserva sitio ANTES de enviar; el carril confirma tras la
 * entrega o libera si el envío falló (así un fallo no gasta presupuesto ni
 * bloquea el reintento por dedup). Las reservas caducan a los 10 min por si
 * el proceso muere a mitad. Los carriles pedidos por el dueño que no pueden
 * esperar sin perder el aviso (latido, watch) usan `registrar()`: no se les
 * bloquea, pero cuentan para el presupuesto de los demás y el dedup les
 * sigue aplicando.
 */
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Pace } from './notice-pace.js';
import { inQuietHours, type QuietHours } from './ojo.js';

export type PrioridadAviso = 'critica' | 'alta' | 'normal' | 'baja';
export type MotivoRechazoAviso = 'duplicado' | 'silencio' | 'presupuesto' | 'cooldown';

export interface ReservaAviso {
  /** La entrega salió (o es ambigua y no se va a reintentar): el aviso cuenta. */
  confirmar(): void;
  /** No salió: se devuelve el sitio y la clave, el reintento no queda bloqueado. */
  liberar(): void;
}

export type DecisionAviso =
  | { permitido: true; reserva: ReservaAviso }
  | { permitido: false; motivo: MotivoRechazoAviso };

export interface IntentoAviso {
  /** Carril que quiere avisar: 'vigilante', 'ojo', 'briefing', 'latido'… */
  carril: string;
  prioridad: PrioridadAviso;
  /** Identidad del aviso para dedup entre carriles. Sin clave no hay dedup. */
  clave?: string;
  /**
   * Falso cuando el carril ya aplicó su propio silencio con más información
   * (el vigilante: de noche solo deja pasar lo crítico, y lo marca como tal).
   */
  respetarSilencio?: boolean;
}

export interface ArbitroAvisosDeps {
  db: DatabaseSync;
  now?: () => number;
  /** Ritmo del dueño (`/avisos`): manda sobre presupuesto y cooldown globales. */
  pace: () => Pace;
  quiet: () => QuietHours;
  timeZone: () => string;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DEDUP_MS = 7 * DAY;
const RESERVA_MS = 10 * 60_000;

/** Presupuesto agregado de avisos no críticos por 24 h, según ritmo. */
export const PRESUPUESTO_AVISOS: Record<Pace, number> = { normal: 12, menos: 6, minimo: 3 };
/** Separación mínima entre avisos normal/baja de cualquier carril, según ritmo. */
export const COOLDOWN_GLOBAL_MS: Record<Pace, number> = {
  normal: 10 * 60_000,
  menos: 30 * 60_000,
  minimo: 2 * HOUR,
};

function hashClave(clave: string): string {
  return createHash('sha256').update(clave).digest('hex').slice(0, 32);
}

export class ArbitroAvisos {
  private deps: ArbitroAvisosDeps;

  constructor(deps: ArbitroAvisosDeps) {
    this.deps = deps;
    deps.db.exec(`CREATE TABLE IF NOT EXISTS arbitro_avisos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      clave TEXT,
      carril TEXT NOT NULL,
      prioridad TEXT NOT NULL,
      estado TEXT NOT NULL,
      at INTEGER NOT NULL,
      expira INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS arbitro_avisos_clave ON arbitro_avisos(clave);
    CREATE INDEX IF NOT EXISTS arbitro_avisos_at ON arbitro_avisos(at);`);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Limpia reservas caducadas y filas fuera de la ventana de dedup. */
  private limpiar(now: number): void {
    const { db } = this.deps;
    db.prepare("DELETE FROM arbitro_avisos WHERE estado='reservado' AND expira < ?").run(now);
    db.prepare('DELETE FROM arbitro_avisos WHERE at < ?').run(now - DEDUP_MS);
  }

  private esDuplicado(claveHash: string, now: number): boolean {
    const row = this.deps.db
      .prepare(
        "SELECT id FROM arbitro_avisos WHERE clave=? AND at>=? AND (estado='confirmado' OR expira>=?) LIMIT 1",
      )
      .get(claveHash, now - DEDUP_MS, now);
    return row !== undefined;
  }

  /** Avisos que cuentan para el presupuesto en la ventana de 24 h. */
  private cuentaPresupuesto(now: number): number {
    const row = this.deps.db
      .prepare(
        "SELECT count(*) AS n FROM arbitro_avisos WHERE at>=? AND prioridad<>'critica' AND (estado='confirmado' OR expira>=?)",
      )
      .get(now - DAY, now) as { n: number };
    return row.n;
  }

  private ultimoAviso(now: number): number | null {
    const row = this.deps.db
      .prepare(
        "SELECT max(at) AS at FROM arbitro_avisos WHERE prioridad<>'critica' AND (estado='confirmado' OR expira>=?)",
      )
      .get(now) as { at: number | null };
    return row.at;
  }

  intentar(intento: IntentoAviso): DecisionAviso {
    const now = this.now();
    this.limpiar(now);
    const claveHash = intento.clave ? hashClave(intento.clave) : null;
    if (claveHash && this.esDuplicado(claveHash, now)) {
      return { permitido: false, motivo: 'duplicado' };
    }
    if (intento.prioridad !== 'critica') {
      if (
        intento.respetarSilencio !== false &&
        inQuietHours(now, this.deps.quiet(), this.deps.timeZone())
      ) {
        return { permitido: false, motivo: 'silencio' };
      }
      const pace = this.deps.pace();
      const presupuesto = PRESUPUESTO_AVISOS[pace];
      // El último cuarto del presupuesto es reserva para avisos alta.
      const tope =
        intento.prioridad === 'alta' ? presupuesto : presupuesto - Math.ceil(presupuesto / 4);
      if (this.cuentaPresupuesto(now) >= tope) {
        return { permitido: false, motivo: 'presupuesto' };
      }
      if (intento.prioridad !== 'alta') {
        const ultimo = this.ultimoAviso(now);
        if (ultimo !== null && now - ultimo < COOLDOWN_GLOBAL_MS[pace]) {
          return { permitido: false, motivo: 'cooldown' };
        }
      }
    }
    const info = this.deps.db
      .prepare(
        "INSERT INTO arbitro_avisos(clave,carril,prioridad,estado,at,expira) VALUES (?,?,?,'reservado',?,?)",
      )
      .run(claveHash, intento.carril, intento.prioridad, now, now + RESERVA_MS);
    const id = Number(info.lastInsertRowid);
    let cerrada = false;
    return {
      permitido: true,
      reserva: {
        confirmar: () => {
          if (cerrada) return;
          cerrada = true;
          this.deps.db.prepare("UPDATE arbitro_avisos SET estado='confirmado' WHERE id=?").run(id);
        },
        liberar: () => {
          if (cerrada) return;
          cerrada = true;
          this.deps.db.prepare('DELETE FROM arbitro_avisos WHERE id=?').run(id);
        },
      },
    };
  }

  /**
   * Carriles que no pueden esperar sin perder el aviso (pedidos por el dueño:
   * latido, watch de páginas). No bloquea por presupuesto/cooldown/silencio,
   * pero el aviso cuenta para los demás. Devuelve false solo si es duplicado:
   * en ese caso el carril no debe enviarlo otra vez.
   */
  registrar(intento: IntentoAviso): boolean {
    const now = this.now();
    this.limpiar(now);
    const claveHash = intento.clave ? hashClave(intento.clave) : null;
    if (claveHash && this.esDuplicado(claveHash, now)) return false;
    this.deps.db
      .prepare(
        "INSERT INTO arbitro_avisos(clave,carril,prioridad,estado,at,expira) VALUES (?,?,?,'confirmado',?,?)",
      )
      .run(claveHash, intento.carril, intento.prioridad, now, now);
    return true;
  }

  /** Foto de las últimas 24 h para estado/diagnóstico, sin contenido de avisos. */
  resumen24h(): {
    pace: Pace;
    presupuesto: number;
    usados: number;
    porCarril: Record<string, number>;
  } {
    const now = this.now();
    this.limpiar(now);
    const rows = this.deps.db
      .prepare(
        "SELECT carril, count(*) AS n FROM arbitro_avisos WHERE at>=? AND estado='confirmado' GROUP BY carril",
      )
      .all(now - DAY) as Array<{ carril: string; n: number }>;
    const pace = this.deps.pace();
    return {
      pace,
      presupuesto: PRESUPUESTO_AVISOS[pace],
      usados: this.cuentaPresupuesto(now),
      porCarril: Object.fromEntries(rows.map((r) => [r.carril, r.n])),
    };
  }
}
