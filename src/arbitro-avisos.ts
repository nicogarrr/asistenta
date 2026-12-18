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
 * - PERSONA: presupuesto, cooldown, dedup, rutina (sueño/trabajo/foco
 *   declarado o sueño aprendido) y pausa por descartes son de cada persona
 *   destinataria (`personal/rutina.ts`); sin franjas ni descartes se comporta
 *   como antes.
 * - ENTREVISTA: la política de proactividad consentida en el onboarding
 *   (mínima/solo-urgente/sin-resúmenes/silencio declarado) estrecha lo
 *   anterior para el dueño; nunca lo afloja ni silencia lo crítico.
 * - DEDUP entre carriles: la misma clave no sale dos veces en 7 días, la
 *   salvedad es una escalada a crítica. La clave se guarda hasheada; nunca se guarda el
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
import { wallClock } from './datecontext.js';
import { inQuietHours, type QuietHours } from './ojo.js';
import {
  enSilencioPolitica,
  POLITICA_VACIA,
  type PoliticaProactividad,
} from './personal/proactividad.js';
import type { AjusteCarril } from './personal/proactividad-adaptativa.js';
import { PERSONA_DEFECTO, RutinaPersonal } from './personal/rutina.js';

export type Pace = 'normal' | 'menos' | 'minimo';
export type PrioridadAviso = 'critica' | 'alta' | 'normal' | 'baja';
export type MotivoRechazoAviso =
  | 'duplicado'
  | 'silencio'
  | 'foco'
  | 'descartes'
  | 'presupuesto'
  | 'cooldown'
  | 'proactividad';

export interface ReservaAviso {
  /** La entrega salió (o es ambigua y no se va a reintentar): el aviso cuenta. */
  confirmar(): void;
  /** No salió: se devuelve el sitio y la clave, el reintento no queda bloqueado. */
  liberar(): void;
}

export type DecisionAviso =
  | { permitido: true; reserva: ReservaAviso }
  | { permitido: false; motivo: MotivoRechazoAviso; enCurso?: true };

export interface IntentoAviso {
  /** Carril que quiere avisar: 'vigilante', 'ojo', 'briefing', 'latido'… */
  carril: string;
  prioridad: PrioridadAviso;
  /** Persona destinataria: presupuesto, cooldown, dedup y rutina son suyos. */
  persona?: string;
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
  /** Solo las sesiones privadas de este dueño aportan actividad a su rutina. */
  ownerId?: () => number | null | undefined;
  /**
   * Política de proactividad de la entrevista consentida del dueño
   * (personal/proactividad.ts). Solo estrecha: techo de presupuesto,
   * suelo de cooldown, solo-urgente, sin resúmenes y silencio declarado.
   * Sin ella (o vacía) el árbitro se comporta como antes.
   */
  politica?: () => PoliticaProactividad;
  /**
   * Ajuste adaptativo por carril desde el feedback útil/no-útil
   * (personal/proactividad-adaptativa.ts), tras PA_PROACTIVIDAD_ADAPTATIVA.
   * Solo estrecha: pausa normal/baja de un carril mal valorado, recorta
   * su presupuesto y alarga su cooldown. Sin él, como antes.
   */
  adaptativa?: () => ReadonlyMap<string, AjusteCarril>;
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
  /** Rutina y anti-spam personal que este árbitro hace cumplir en cada carril. */
  readonly personal: RutinaPersonal;

  constructor(deps: ArbitroAvisosDeps) {
    this.deps = deps;
    this.personal = new RutinaPersonal(deps.db, { timeZone: deps.timeZone, ownerId: deps.ownerId });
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
    // Persona destinataria (rutina/presupuesto por persona). Las filas viejas
    // sin persona son del dueño: se leen con COALESCE en cada consulta.
    const cols = deps.db.prepare('PRAGMA table_info(arbitro_avisos)').all() as Array<{
      name: string;
    }>;
    if (!cols.some((c) => c.name === 'persona')) {
      deps.db.exec('ALTER TABLE arbitro_avisos ADD COLUMN persona TEXT');
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Limpia reservas caducadas y filas fuera de la ventana de dedup. */
  private limpiar(now: number): void {
    const { db } = this.deps;
    db.prepare("DELETE FROM arbitro_avisos WHERE estado='reservado' AND expira <= ?").run(now);
    db.prepare('DELETE FROM arbitro_avisos WHERE at <= ?').run(now - DEDUP_MS);
  }

  private estadoDuplicado(
    claveHash: string,
    persona: string,
    now: number,
    prioridad: IntentoAviso['prioridad'],
  ): 'reservado' | 'confirmado' | undefined {
    const row = this.deps.db
      .prepare(
        `SELECT estado FROM arbitro_avisos WHERE clave=? AND COALESCE(persona,'${PERSONA_DEFECTO}')=?
         AND at>? AND (estado='confirmado' OR expira>?) AND (? <> 'critica' OR prioridad='critica')
         ORDER BY estado='confirmado' DESC LIMIT 1`,
      )
      .get(claveHash, persona, now - DEDUP_MS, now, prioridad) as
      | { estado: 'reservado' | 'confirmado' }
      | undefined;
    return row?.estado;
  }

  /** Avisos que cuentan para el presupuesto en la ventana de 24 h. */
  private cuentaPresupuesto(now: number, persona: string = PERSONA_DEFECTO): number {
    const row = this.deps.db
      .prepare(
        `SELECT count(*) AS n FROM arbitro_avisos WHERE at>? AND prioridad<>'critica'
         AND COALESCE(persona,'${PERSONA_DEFECTO}')=? AND (estado='confirmado' OR expira>?)`,
      )
      .get(now - DAY, persona, now) as { n: number };
    return row.n;
  }

  private ultimoAviso(now: number, persona: string = PERSONA_DEFECTO): number | null {
    const row = this.deps.db
      .prepare(
        `SELECT max(at) AS at FROM arbitro_avisos WHERE prioridad<>'critica'
         AND COALESCE(persona,'${PERSONA_DEFECTO}')=? AND (estado='confirmado' OR expira>?)`,
      )
      .get(persona, now) as { at: number | null };
    return row.at;
  }

  /** Antes de consultar fuentes de la mañana; intentar() vuelve a comprobar al enviar. */
  admiteResumenes(): boolean {
    return !this.deps.politica?.().sinResumenes;
  }

  intentar(intento: IntentoAviso): DecisionAviso {
    const now = this.now();
    this.limpiar(now);
    const persona = intento.persona?.trim() || PERSONA_DEFECTO;
    const claveHash = intento.clave ? hashClave(intento.clave) : null;
    const previo = claveHash && this.estadoDuplicado(claveHash, persona, now, intento.prioridad);
    if (previo) {
      return previo === 'reservado'
        ? { permitido: false, motivo: 'duplicado', enCurso: true }
        : { permitido: false, motivo: 'duplicado' };
    }
    if (intento.prioridad !== 'critica') {
      if (
        intento.respetarSilencio !== false &&
        inQuietHours(now, this.deps.quiet(), this.deps.timeZone())
      ) {
        return { permitido: false, motivo: 'silencio' };
      }
      // Rutina personal: sueño (declarado o aprendido) silencia todo lo no
      // crítico; foco frena normal/baja y trabajo solo lo bajo. Lo alto solo
      // espera al sueño. Sin franjas declaradas ni sueño aprendido, no cambia
      // nada respecto al silencio de serie de arriba.
      const bloqueo = this.personal.bloqueo(persona, intento.prioridad, now);
      if (bloqueo) return { permitido: false, motivo: bloqueo };
      // «Solo urgente» limita lo normal/bajo. «Sin resúmenes» es un veto
      // explícito a los envíos automáticos, aunque reserven prioridad alta.
      // Las críticas y las peticiones del dueño no pasan por esta condición.
      const politica =
        persona === PERSONA_DEFECTO ? (this.deps.politica?.() ?? POLITICA_VACIA) : POLITICA_VACIA;
      if (
        (intento.prioridad !== 'alta' && politica.soloUrgente) ||
        (politica.sinResumenes &&
          ['briefing', 'briefing-tarde', 'briefing-noche', 'resumen'].includes(intento.carril))
      ) {
        return { permitido: false, motivo: 'proactividad' };
      }
      if (intento.respetarSilencio !== false && politica.silencio) {
        const w = wallClock(new Date(now), this.deps.timeZone());
        if (enSilencioPolitica(politica, w.hour * 60 + w.minute)) {
          return { permitido: false, motivo: 'silencio' };
        }
      }
      // Anti-spam aprendido: un carril muy descartado por esta persona se
      // pausa una semana para lo normal/bajo; lo alto sigue pasando.
      if (
        intento.prioridad !== 'alta' &&
        this.personal.carrilPausado(persona, intento.carril, now)
      ) {
        return { permitido: false, motivo: 'descartes' };
      }
      // Adaptativa: el feedback útil/no-útil del dueño frena el carril mal
      // valorado (solo normal/baja; lo alto y lo crítico nunca esperan).
      const ajuste =
        persona === PERSONA_DEFECTO ? this.deps.adaptativa?.().get(intento.carril) : undefined;
      if (ajuste?.pausado && intento.prioridad !== 'alta') {
        return { permitido: false, motivo: 'proactividad' };
      }
      const pace = this.deps.pace();
      // Presupuesto de ESTA persona: el del ritmo, estrechado por su tope
      // personal y por sus descartes recientes (personal/rutina.ts).
      const presupuestoBase = this.personal.presupuesto(persona, PRESUPUESTO_AVISOS[pace], now);
      const presupuestoPolitica =
        politica.presupuestoMax === null
          ? presupuestoBase
          : Math.min(presupuestoBase, politica.presupuestoMax);
      const presupuesto = ajuste
        ? Math.max(0, Math.floor(presupuestoPolitica * ajuste.factorPresupuesto))
        : presupuestoPolitica;
      // El último cuarto del presupuesto es reserva para avisos alta.
      const tope =
        intento.prioridad === 'alta'
          ? presupuesto
          : Math.max(0, presupuesto - Math.ceil(presupuesto / 4));
      if (this.cuentaPresupuesto(now, persona) >= tope) {
        return { permitido: false, motivo: 'presupuesto' };
      }
      if (intento.prioridad !== 'alta') {
        const ultimo = this.ultimoAviso(now, persona);
        const cooldown =
          Math.max(COOLDOWN_GLOBAL_MS[pace], politica.cooldownMinMs ?? 0) +
          (ajuste?.cooldownExtraMs ?? 0);
        if (ultimo !== null && now - ultimo < cooldown) {
          return { permitido: false, motivo: 'cooldown' };
        }
      }
    }
    const info = this.deps.db
      .prepare(
        "INSERT INTO arbitro_avisos(clave,carril,prioridad,estado,at,expira,persona) VALUES (?,?,?,'reservado',?,?,?)",
      )
      .run(claveHash, intento.carril, intento.prioridad, now, now + RESERVA_MS, persona);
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
    const persona = intento.persona?.trim() || PERSONA_DEFECTO;
    const claveHash = intento.clave ? hashClave(intento.clave) : null;
    if (claveHash && this.estadoDuplicado(claveHash, persona, now, intento.prioridad)) return false;
    this.deps.db
      .prepare(
        "INSERT INTO arbitro_avisos(clave,carril,prioridad,estado,at,expira,persona) VALUES (?,?,?,'confirmado',?,?,?)",
      )
      .run(claveHash, intento.carril, intento.prioridad, now, now, persona);
    return true;
  }

  /** Foto de las últimas 24 h para estado/diagnóstico, sin contenido de avisos. */
  resumen24h(destinatario: string = PERSONA_DEFECTO): {
    pace: Pace;
    presupuesto: number;
    usados: number;
    porCarril: Record<string, number>;
  } {
    const now = this.now();
    this.limpiar(now);
    const persona = destinatario.trim() || PERSONA_DEFECTO;
    const rows = this.deps.db
      .prepare(
        "SELECT carril, count(*) AS n FROM arbitro_avisos WHERE at>? AND estado='confirmado' AND COALESCE(persona,?)=? GROUP BY carril",
      )
      .all(now - DAY, PERSONA_DEFECTO, persona) as Array<{ carril: string; n: number }>;
    const pace = this.deps.pace();
    const base = this.personal.presupuesto(persona, PRESUPUESTO_AVISOS[pace], now);
    const max = persona === PERSONA_DEFECTO ? this.deps.politica?.()?.presupuestoMax : null;
    return {
      pace,
      presupuesto: Math.min(base, max ?? base),
      usados: this.cuentaPresupuesto(now, persona),
      porCarril: Object.fromEntries(rows.map((r) => [r.carril, r.n])),
    };
  }
}
