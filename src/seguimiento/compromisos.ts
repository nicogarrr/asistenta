/**
 * Compromisos rastreados (equivalente tracking de Muse): reservas, entregas,
 * recordatorios con fecha, proyectos y cualquier plan concreto que el dueño
 * quiera seguir hasta que se resuelva. No es una meta (goals/: trabajo
 * autónomo por ticks) ni un follow-up (alerts/followups.ts: promesas
 * detectadas en el chat): un compromiso nace de una decisión explícita
 * («apunta la reserva», «sigue esta entrega») y se cierra con evidencia
 * (entregado, cancelado, hecho), nunca por silencio.
 *
 * Reglas:
 * - Alcance por chat (scope del llamante, nunca del modelo), como goals.
 * - Dedupe por clave estable dentro del scope: re-apuntar la misma reserva
 *   actualiza, no duplica. Sin clave, la clave es tipo+título normalizado.
 * - Actividad append-only: cada cambio y cada nota quedan con fecha; cerrar
 *   exige motivo y reabrir también (la historia no se reescribe).
 * - Avisos anti-spam: solo vencidos o a ≤48 h, escalado 1 d → 3 d → 7 d entre
 *   avisos y tope de 4 por compromiso. `avisosDebidos` solo PROPONE; el envío
 *   lo hace el llamante tras el árbitro global y solo entonces se marca con
 *   `marcarAvisado` (un envío fallido no consume el aviso).
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type CompromisoTipo = 'reserva' | 'entrega' | 'recordatorio' | 'proyecto' | 'otro';
export type CompromisoEstado = 'abierto' | 'cerrado' | 'cancelado';

export interface Compromiso {
  id: string;
  scope: string;
  tipo: CompromisoTipo;
  titulo: string;
  detalle: string | null;
  /** ISO; null = sin fecha (solo se sigue, no avisa por vencimiento). */
  venceAt: string | null;
  estado: CompromisoEstado;
  /** Motivo de cierre/cancelación (evidencia), null mientras abierto. */
  cierre: string | null;
  avisos: number;
  ultimoAvisoAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ActividadCompromiso {
  at: string;
  texto: string;
}

export const MAX_ABIERTOS_POR_SCOPE = 100;
export const MAX_AVISOS = 4;
/** Ventana previa al vencimiento en la que ya toca avisar. */
export const AVISO_ANTES_MS = 48 * 60 * 60_000;
/** Espera mínima tras el aviso n-ésimo (índice 0 = tras el primero). */
export const ESCALADO_MS = [24, 72, 168].map((h) => h * 60 * 60_000);

const TIPOS: readonly CompromisoTipo[] = ['reserva', 'entrega', 'recordatorio', 'proyecto', 'otro'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS compromisos (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  clave TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('reserva','entrega','recordatorio','proyecto','otro')),
  titulo TEXT NOT NULL,
  detalle TEXT,
  vence_at TEXT,
  estado TEXT NOT NULL CHECK (estado IN ('abierto','cerrado','cancelado')),
  cierre TEXT,
  avisos INTEGER NOT NULL DEFAULT 0,
  ultimo_aviso_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (scope, clave)
);
CREATE INDEX IF NOT EXISTS idx_compromisos_scope ON compromisos(scope, estado, vence_at);
CREATE TABLE IF NOT EXISTS compromiso_actividad (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  compromiso_id TEXT NOT NULL,
  at TEXT NOT NULL,
  texto TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_compromiso_actividad ON compromiso_actividad(compromiso_id, id);
`;

type Row = {
  id: string;
  scope: string;
  tipo: string;
  titulo: string;
  detalle: string | null;
  vence_at: string | null;
  estado: string;
  cierre: string | null;
  avisos: number;
  ultimo_aviso_at: string | null;
  created_at: string;
  updated_at: string;
};

const COLS =
  'id, scope, tipo, titulo, detalle, vence_at, estado, cierre, avisos, ultimo_aviso_at, created_at, updated_at';

function mapRow(r: Row): Compromiso {
  return {
    id: r.id,
    scope: r.scope,
    tipo: r.tipo as CompromisoTipo,
    titulo: r.titulo,
    detalle: r.detalle,
    venceAt: r.vence_at,
    estado: r.estado as CompromisoEstado,
    cierre: r.cierre,
    avisos: Number(r.avisos),
    ultimoAvisoAt: r.ultimo_aviso_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** Clave de dedupe: sin tildes ni mayúsculas, espacios colapsados. */
export function claveCompromiso(tipo: string, titulo: string): string {
  const base = titulo
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  return `${tipo}:${base}`;
}

export class CompromisoStore {
  readonly #db: DatabaseSync;

  constructor(opts: { db: DatabaseSync }) {
    this.#db = opts.db;
    this.#db.exec(SCHEMA);
  }

  #actividad(id: string, texto: string): void {
    this.#db
      .prepare('INSERT INTO compromiso_actividad (compromiso_id, at, texto) VALUES (?, ?, ?)')
      .run(id, new Date().toISOString(), texto.slice(0, 500));
  }

  #mustRead(id: string): Compromiso {
    const c = this.read(id);
    if (!c) throw new Error(`No existe el compromiso: ${id}`);
    return c;
  }

  /**
   * Apunta un compromiso. Si ya existe abierto con la misma clave en el scope,
   * lo actualiza (fecha/detalle) y lo devuelve con `existia: true` en vez de
   * duplicarlo. Si existía cerrado/cancelado, reabrirlo es decisión explícita
   * (`reabrir`), no un efecto de re-apuntarlo.
   */
  apuntar(input: {
    scope: string;
    tipo: CompromisoTipo;
    titulo: string;
    detalle?: string;
    venceAt?: string | null;
    clave?: string;
  }): { compromiso: Compromiso; existia: boolean } {
    if (!TIPOS.includes(input.tipo)) throw new Error(`Tipo no válido: ${input.tipo}`);
    const titulo = input.titulo.trim();
    if (!titulo) throw new Error('El compromiso necesita un título.');
    if (input.venceAt != null && Number.isNaN(Date.parse(input.venceAt))) {
      throw new Error(`Fecha de vencimiento ilegible: ${input.venceAt}`);
    }
    const clave = input.clave?.trim() || claveCompromiso(input.tipo, titulo);
    const prev = this.#db
      .prepare(`SELECT ${COLS} FROM compromisos WHERE scope = ? AND clave = ?`)
      .get(input.scope, clave) as Row | undefined;
    const now = new Date().toISOString();
    if (prev) {
      const c = mapRow(prev);
      if (c.estado !== 'abierto') {
        throw new Error(
          `«${c.titulo}» ya está ${c.estado} (${c.cierre ?? 'sin motivo'}). Reábrelo si vuelve a estar vivo.`,
        );
      }
      this.#db
        .prepare(
          'UPDATE compromisos SET titulo = ?, detalle = ?, vence_at = ?, updated_at = ? WHERE id = ?',
        )
        .run(titulo, input.detalle?.trim() || c.detalle, input.venceAt ?? c.venceAt, now, c.id);
      this.#actividad(c.id, 'Actualizado al re-apuntarlo (sin duplicar).');
      return { compromiso: this.#mustRead(c.id), existia: true };
    }
    const abiertos = this.#db
      .prepare("SELECT COUNT(*) AS n FROM compromisos WHERE scope = ? AND estado = 'abierto'")
      .get(input.scope) as { n: number };
    if (Number(abiertos.n) >= MAX_ABIERTOS_POR_SCOPE) {
      throw new Error(
        `Ya hay ${MAX_ABIERTOS_POR_SCOPE} compromisos abiertos en este chat. Cierra alguno antes.`,
      );
    }
    const id = randomUUID();
    this.#db
      .prepare(
        `INSERT INTO compromisos (${COLS.replace('id,', 'id, clave,')}) VALUES (?, ?, ?, ?, ?, ?, ?, 'abierto', NULL, 0, NULL, ?, ?)`,
      )
      .run(
        id,
        clave,
        input.scope,
        input.tipo,
        titulo,
        input.detalle?.trim() || null,
        input.venceAt ?? null,
        now,
        now,
      );
    this.#actividad(id, `Apuntado (${input.tipo}).`);
    return { compromiso: this.#mustRead(id), existia: false };
  }

  read(id: string): Compromiso | null {
    const row = this.#db.prepare(`SELECT ${COLS} FROM compromisos WHERE id = ?`).get(id) as
      | Row
      | undefined;
    return row ? mapRow(row) : null;
  }

  /** Abiertos primero por vencimiento (sin fecha al final), luego cerrados recientes. */
  list(scope: string, opts: { soloAbiertos?: boolean } = {}): Compromiso[] {
    const rows = (
      opts.soloAbiertos
        ? this.#db
            .prepare(
              `SELECT ${COLS} FROM compromisos WHERE scope = ? AND estado = 'abierto'
           ORDER BY vence_at IS NULL, vence_at, updated_at DESC`,
            )
            .all(scope)
        : this.#db
            .prepare(
              `SELECT ${COLS} FROM compromisos WHERE scope = ?
           ORDER BY estado != 'abierto', vence_at IS NULL, vence_at, updated_at DESC`,
            )
            .all(scope)
    ) as Row[];
    return rows.map(mapRow);
  }

  actividad(id: string, limite = 50): ActividadCompromiso[] {
    this.#mustRead(id);
    return this.#db
      .prepare(
        'SELECT at, texto FROM compromiso_actividad WHERE compromiso_id = ? ORDER BY id DESC LIMIT ?',
      )
      .all(id, Math.max(1, Math.min(limite, 200)))
      .map((row) => ({ at: String(row.at), texto: String(row.texto) }));
  }

  /** Nota de progreso sin cambiar el estado (la actividad de un seguimiento). */
  anotar(id: string, texto: string): Compromiso {
    const c = this.#mustRead(id);
    if (!texto.trim()) throw new Error('La nota no puede estar vacía.');
    this.#actividad(id, texto.trim());
    this.#db
      .prepare('UPDATE compromisos SET updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id);
    return this.#mustRead(c.id);
  }

  /** Cierre con evidencia: entregado/hecho o cancelado, siempre con motivo. */
  cerrar(id: string, motivo: string, estado: 'cerrado' | 'cancelado' = 'cerrado'): Compromiso {
    const c = this.#mustRead(id);
    if (c.estado !== 'abierto') throw new Error(`«${c.titulo}» ya está ${c.estado}.`);
    if (!motivo.trim())
      throw new Error('Cerrar exige el motivo (la evidencia de que se resolvió).');
    this.#db
      .prepare('UPDATE compromisos SET estado = ?, cierre = ?, updated_at = ? WHERE id = ?')
      .run(estado, motivo.trim().slice(0, 500), new Date().toISOString(), id);
    this.#actividad(id, `${estado === 'cerrado' ? 'Cerrado' : 'Cancelado'}: ${motivo.trim()}`);
    return this.#mustRead(id);
  }

  reabrir(id: string, motivo: string): Compromiso {
    const c = this.#mustRead(id);
    if (c.estado === 'abierto') throw new Error(`«${c.titulo}» ya está abierto.`);
    if (!motivo.trim()) throw new Error('Reabrir exige el motivo.');
    // Avisos a cero: un compromiso reabierto vuelve a merecer su escalado.
    this.#db
      .prepare(
        "UPDATE compromisos SET estado = 'abierto', cierre = NULL, avisos = 0, ultimo_aviso_at = NULL, updated_at = ? WHERE id = ?",
      )
      .run(new Date().toISOString(), id);
    this.#actividad(id, `Reabierto: ${motivo.trim()}`);
    return this.#mustRead(id);
  }

  /**
   * Candidatos a aviso ahora: abiertos con fecha vencida o a ≤48 h, sin pasar
   * el tope y respetando el escalado desde el último aviso CONFIRMADO.
   * No marca nada: marcar es `marcarAvisado` tras un envío que sí salió.
   */
  avisosDebidos(scope: string, now: Date = new Date()): Compromiso[] {
    return this.list(scope, { soloAbiertos: true }).filter((c) => {
      if (!c.venceAt || c.avisos >= MAX_AVISOS) return false;
      const vence = Date.parse(c.venceAt);
      if (vence - now.getTime() > AVISO_ANTES_MS) return false;
      if (c.ultimoAvisoAt) {
        const espera = ESCALADO_MS[Math.min(c.avisos - 1, ESCALADO_MS.length - 1)] ?? 0;
        if (now.getTime() - Date.parse(c.ultimoAvisoAt) < espera) return false;
      }
      return true;
    });
  }

  /** Ámbitos con compromisos abiertos que vencen (para la pasada de avisos). */
  scopesConAbiertos(): string[] {
    const rows = this.#db
      .prepare(
        "SELECT DISTINCT scope FROM compromisos WHERE estado = 'abierto' AND vence_at IS NOT NULL",
      )
      .all() as Array<{ scope: string }>;
    return rows.map((r) => r.scope);
  }

  /** Ámbitos con cualquier compromiso abierto, venza o no (nota de seguimiento). */
  scopesConSeguimiento(): string[] {
    const rows = this.#db
      .prepare("SELECT DISTINCT scope FROM compromisos WHERE estado = 'abierto'")
      .all() as Array<{ scope: string }>;
    return rows.map((r) => String(r.scope));
  }

  marcarAvisado(id: string, now: Date = new Date()): void {
    const c = this.#mustRead(id);
    this.#db
      .prepare(
        'UPDATE compromisos SET avisos = ?, ultimo_aviso_at = ?, updated_at = ? WHERE id = ?',
      )
      .run(c.avisos + 1, now.toISOString(), now.toISOString(), id);
    this.#actividad(id, `Aviso ${c.avisos + 1}/${MAX_AVISOS} enviado.`);
  }
}
