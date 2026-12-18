/**
 * Resúmenes de la memoria episódica: por sesión, por día y por semana.
 *
 * Hasta aquí una sesión solo tenía resumen si quien la cerraba escribía
 * uno (`SessionStore.end`): una conversación que nadie cerraba quedaba
 * sin resumen para siempre, y no existía el «qué hicimos esta semana»
 * agregado. Este módulo añade las tres piezas que faltaban, tras
 * PA_RESUMENES_EPISODICOS (apagado por defecto, ver env-flags.ts):
 *
 * 1. `resumirTurnos`: resumen EXTRACTIVO y determinista de una sesión
 *    (petición inicial, decisiones y pendientes citados tal cual, cierre).
 *    No usa LLM y no inventa: cada frase sale de un turno real. Si hay
 *    un resumen mejor escrito por el modelo al cerrar, ese manda; este
 *    es el suelo que garantiza que ninguna sesión quede muda.
 * 2. `cerrarSesionesInactivas`: sesiones abiertas sin turnos desde hace
 *    horas se cierran con su resumen extractivo. Sin esto, el rollup
 *    diario se dejaba fuera justo las conversaciones abandonadas.
 * 3. Rollups día/semana por scope en `resumenes_episodicos`, idempotentes
 *    (UNIQUE scope+periodo+desde, upsert): regenerar el mismo día
 *    actualiza la fila, no la duplica. Cada scope se resume por separado:
 *    la memoria de un usuario (usuario:<id>) nunca se mezcla con la de
 *    otro ni con la del dueño.
 *
 * Lo llama el tic de fondo (daemon/subsistemas-fondo.ts) solo con el
 * interruptor encendido; apagado, no se crea ni la tabla.
 */
import type { DatabaseSync } from 'node:sqlite';

export interface TurnoEpisodico {
  role: string;
  text: string;
  at?: number;
}

export interface SesionEpisodica {
  id: string;
  scope: string;
  title: string;
  startedAt: number;
  endedAt: number | null;
  summary: string | null;
}

export type PeriodoEpisodico = 'dia' | 'semana';

export interface ResumenEpisodico {
  scope: string;
  periodo: PeriodoEpisodico;
  /** Clave del periodo: '2026-12-18' (día) o '2026-W51' (semana ISO). */
  desde: string;
  texto: string;
  sesiones: number;
  creadoEn: number;
}

/** Inactividad tras la que una sesión abierta se considera abandonada. */
export const SESION_INACTIVA_MS = 12 * 60 * 60_000;

const MAX_RESUMEN_CHARS = 900;
const MAX_FRASE_CHARS = 220;

const limpio = (t: string): string => t.replace(/\s+/g, ' ').trim();

const recorta = (t: string, max = MAX_FRASE_CHARS): string =>
  t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;

const DECISION =
  /\b(decid\w*|acord\w*|quedamos|queda decidido|eleg\w*|vamos a|haré|haremos|confirm\w*)\b/i;
const PENDIENTE =
  /\b(falta|pendiente|recuerda|recordar|no olvides|hay que|tienes que|queda por|mañana|la semana que viene)\b/i;

/**
 * Resumen extractivo de una sesión: petición, decisiones, pendientes y
 * cierre, citados de los turnos. Determinista: mismos turnos, mismo
 * resumen (los tests y el rollup dependen de ello).
 */
export function resumirTurnos(turnos: readonly TurnoEpisodico[], titulo = ''): string {
  const utiles = turnos
    .map((t) => ({ role: t.role, text: limpio(t.text) }))
    .filter((t) => t.text.length > 0);
  if (utiles.length === 0) return limpio(titulo) ? `Sesión: ${recorta(limpio(titulo))}` : '';
  const partes: string[] = [];
  const primeraPeticion = utiles.find((t) => t.role === 'user');
  if (primeraPeticion) partes.push(`Petición: ${recorta(primeraPeticion.text)}`);
  else if (limpio(titulo)) partes.push(`Sesión: ${recorta(limpio(titulo))}`);

  const decisiones: string[] = [];
  const pendientes: string[] = [];
  for (const t of utiles) {
    for (const frase of t.text.split(/(?<=[.!?])\s+/)) {
      const f = limpio(frase);
      if (f.length < 12) continue;
      if (DECISION.test(f) && decisiones.length < 3 && !decisiones.includes(f)) {
        decisiones.push(recorta(f));
      } else if (PENDIENTE.test(f) && pendientes.length < 3 && !pendientes.includes(f)) {
        pendientes.push(recorta(f));
      }
    }
  }
  if (decisiones.length) partes.push(`Decisiones: ${decisiones.join(' ')}`);
  if (pendientes.length) partes.push(`Pendientes: ${pendientes.join(' ')}`);

  const ultimoAsistente = [...utiles].reverse().find((t) => t.role === 'assistant');
  if (ultimoAsistente && !partes.some((p) => p.includes(recorta(ultimoAsistente.text, 60)))) {
    partes.push(`Cierre: ${recorta(ultimoAsistente.text)}`);
  }
  return recorta(partes.join('\n'), MAX_RESUMEN_CHARS);
}

/** Clave de día local 'YYYY-MM-DD' en la zona dada. */
export function claveDia(at: number, timeZone: string): string {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(at));
  const get = (tipo: string) => partes.find((p) => p.type === tipo)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Clave de semana ISO 'YYYY-Www' del día local dado. */
export function claveSemana(at: number, timeZone: string): string {
  const dia = claveDia(at, timeZone);
  const fecha = new Date(`${dia}T12:00:00Z`);
  // Jueves de la misma semana ISO decide el año y el número de semana.
  const diaSemana = (fecha.getUTCDay() + 6) % 7; // lunes=0
  fecha.setUTCDate(fecha.getUTCDate() - diaSemana + 3);
  const jueves = fecha.getTime();
  const inicioAno = Date.UTC(fecha.getUTCFullYear(), 0, 1);
  const semana = Math.floor((jueves - inicioAno) / (7 * 86_400_000)) + 1;
  return `${fecha.getUTCFullYear()}-W${String(semana).padStart(2, '0')}`;
}

export function clavePeriodo(
  periodo: PeriodoEpisodico,
  at: number,
  timeZone: string,
): string {
  return periodo === 'dia' ? claveDia(at, timeZone) : claveSemana(at, timeZone);
}

/**
 * Texto del rollup de un periodo desde las sesiones de UN scope. Las
 * sesiones sin resumen aportan su título; ninguna frase se inventa.
 */
export function textoRollup(sesiones: readonly SesionEpisodica[]): string {
  const lineas = sesiones
    .map((s) => limpio(s.summary ?? '') || limpio(s.title))
    .filter(Boolean)
    .map((t) => `- ${recorta(t, 300)}`);
  return recorta(lineas.join('\n'), 4000);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS resumenes_episodicos (
  scope TEXT NOT NULL,
  periodo TEXT NOT NULL,
  desde TEXT NOT NULL,
  texto TEXT NOT NULL,
  sesiones INTEGER NOT NULL,
  creado_en INTEGER NOT NULL,
  UNIQUE(scope, periodo, desde)
);
CREATE INDEX IF NOT EXISTS idx_resumenes_episodicos_scope
  ON resumenes_episodicos(scope, periodo, desde);
`;

export class ResumenesEpisodicos {
  readonly #db: DatabaseSync;
  readonly #timeZone: string;

  constructor(db: DatabaseSync, options: { timeZone?: string } = {}) {
    this.#db = db;
    this.#timeZone = options.timeZone ?? 'Europe/Madrid';
    this.#db.exec(SCHEMA);
  }

  /**
   * Cierra sesiones abiertas sin turnos desde hace `inactividadMs` con su
   * resumen extractivo. Devuelve cuántas cerró. Una sesión con resumen ya
   * escrito no se toca: solo se rellena el hueco.
   */
  cerrarSesionesInactivas(ahora = Date.now(), inactividadMs = SESION_INACTIVA_MS): number {
    const filas = this.#db
      .prepare(
        `SELECT s.id AS id, s.title AS title,
                COALESCE(MAX(t.at), s.started_at) AS ultimo
         FROM sessions s LEFT JOIN session_turns t ON t.session_id = s.id
         WHERE s.ended_at IS NULL
         GROUP BY s.id HAVING ultimo <= ?`,
      )
      .all(ahora - inactividadMs) as Array<{ id: string; title: string | null; ultimo: number }>;
    let cerradas = 0;
    for (const fila of filas) {
      const turnos = this.#db
        .prepare('SELECT role, text, at FROM session_turns WHERE session_id = ? ORDER BY id')
        .all(fila.id) as unknown as TurnoEpisodico[];
      const resumen = resumirTurnos(turnos, fila.title ?? '');
      this.#db
        .prepare(
          "UPDATE sessions SET ended_at = ?, summary = COALESCE(NULLIF(summary, ''), ?) WHERE id = ?",
        )
        .run(ahora, resumen, fila.id);
      cerradas += 1;
    }
    return cerradas;
  }

  /**
   * Genera (o regenera) el rollup de un scope y periodo desde las
   * sesiones empezadas en ese periodo. Idempotente por UNIQUE+upsert.
   * Sin sesiones en el periodo no escribe nada y devuelve null.
   */
  generarRollup(
    scope: string,
    periodo: PeriodoEpisodico,
    at = Date.now(),
  ): ResumenEpisodico | null {
    const desde = clavePeriodo(periodo, at, this.#timeZone);
    const ventanaMs = periodo === 'dia' ? 2 * 86_400_000 : 9 * 86_400_000;
    const filas = this.#db
      .prepare(
        `SELECT id, scope, title, started_at, ended_at, summary FROM sessions
         WHERE scope = ? AND started_at BETWEEN ? AND ? ORDER BY started_at`,
      )
      .all(scope, at - ventanaMs, at + ventanaMs) as Array<{
      id: string;
      scope: string;
      title: string | null;
      started_at: number;
      ended_at: number | null;
      summary: string | null;
    }>;
    const sesiones: SesionEpisodica[] = filas
      .filter((f) => clavePeriodo(periodo, Number(f.started_at), this.#timeZone) === desde)
      .map((f) => ({
        id: String(f.id),
        scope: String(f.scope),
        title: f.title ?? '',
        startedAt: Number(f.started_at),
        endedAt: f.ended_at === null ? null : Number(f.ended_at),
        summary: f.summary,
      }));
    if (sesiones.length === 0) return null;
    const texto = textoRollup(sesiones);
    if (!texto) return null;
    this.#db
      .prepare(
        `INSERT INTO resumenes_episodicos(scope, periodo, desde, texto, sesiones, creado_en)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope, periodo, desde) DO UPDATE SET
           texto = excluded.texto, sesiones = excluded.sesiones, creado_en = excluded.creado_en`,
      )
      .run(scope, periodo, desde, texto, sesiones.length, at);
    return { scope, periodo, desde, texto, sesiones: sesiones.length, creadoEn: at };
  }

  /** Rollups recientes de un scope, el más nuevo primero. */
  listar(scope: string, periodo?: PeriodoEpisodico, limite = 10): ResumenEpisodico[] {
    const cap = Math.max(1, Math.floor(limite));
    const filas = (
      periodo
        ? this.#db
            .prepare(
              `SELECT scope, periodo, desde, texto, sesiones, creado_en
               FROM resumenes_episodicos WHERE scope = ? AND periodo = ?
               ORDER BY desde DESC LIMIT ?`,
            )
            .all(scope, periodo, cap)
        : this.#db
            .prepare(
              `SELECT scope, periodo, desde, texto, sesiones, creado_en
               FROM resumenes_episodicos WHERE scope = ?
               ORDER BY desde DESC LIMIT ?`,
            )
            .all(scope, cap)
    ) as Array<{
      scope: string;
      periodo: PeriodoEpisodico;
      desde: string;
      texto: string;
      sesiones: number;
      creado_en: number;
    }>;
    return filas.map((f) => ({
      scope: f.scope,
      periodo: f.periodo,
      desde: f.desde,
      texto: f.texto,
      sesiones: Number(f.sesiones),
      creadoEn: Number(f.creado_en),
    }));
  }
}

/**
 * Pasada completa del tic de fondo: cierra inactivas y regenera el día y
 * la semana en curso de cada scope con sesiones recientes. Cada scope
 * por separado; un scope roto no tumba a los demás.
 */
export function generarResumenesEpisodicos(
  db: DatabaseSync,
  options: { ahora?: number; timeZone?: string } = {},
): { cerradas: number; rollups: number } {
  const ahora = options.ahora ?? Date.now();
  const store = new ResumenesEpisodicos(db, { timeZone: options.timeZone });
  const cerradas = store.cerrarSesionesInactivas(ahora);
  const scopes = db
    .prepare('SELECT DISTINCT scope FROM sessions WHERE started_at > ?')
    .all(ahora - 9 * 86_400_000) as Array<{ scope: string | null }>;
  let rollups = 0;
  for (const { scope } of scopes) {
    if (!scope) continue;
    for (const periodo of ['dia', 'semana'] as const) {
      try {
        if (store.generarRollup(scope, periodo, ahora)) rollups += 1;
      } catch {
        // Un scope ilegible no bloquea el resumen de los demás.
      }
    }
  }
  return { cerradas, rollups };
}
