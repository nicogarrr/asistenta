/**
 * Rutina personal: horarios de sueño, trabajo y foco por persona, declarados
 * («duermo de 23:30 a 7:30», «foco de 9 a 11 entre semana») o aprendidos de la
 * actividad real, y el gobierno personal de la proactividad que sale de ahí:
 *
 * - TIMING: cada prioridad tiene su ventana. Lo crítico sale siempre; lo alto
 *   espera a que acabe el sueño; lo normal también espera al foco; lo bajo,
 *   además, al trabajo. `proximaVentana` dice cuándo, no solo «ahora no».
 * - PRESUPUESTO POR PERSONA: cada persona puede fijar su tope de avisos/24 h
 *   (solo baja el del ritmo /avisos, nunca lo sube) y los descartes lo
 *   estrechan solos: descartar es la señal de «me estás escribiendo de más».
 * - APRENDER DE DESCARTES: 3 descartes del mismo carril en 48 h pausan ese
 *   carril (normal/baja) una semana para esa persona; aceptar una idea del
 *   carril compensa un descarte. Lo alto y lo crítico nunca se pausan así.
 * - APRENDIZAJE DE HORARIO: solo de marcas de tiempo de turnos humanos
 *   (`session_turns`, rol user; nunca se lee el texto) y de señales que el
 *   daemon registre con `registrarActividad`. Con ≥10 días observados, la
 *   franja larga sin actividad se aprende como sueño y manda como silencio
 *   suave si la persona no declaró sueño. El trabajo solo se PROPONE (la
 *   actividad no prueba que sea trabajo) y el foco no se infiere nunca: sin
 *   señal honesta, declararlo es lo único que no miente.
 * - REVISIÓN PERSONAL: objetivos bloqueados/estancados y compromisos
 *   vencidos/próximos/estancados en una sola pasada, con la próxima ventana
 *   buena según la rutina para revisarlos (fuera de sueño y foco).
 *
 * Todo es por persona (`persona`, por defecto «dueno»): dos personas no se
 * comen el presupuesto ni el silencio la una a la otra. El árbitro global
 * (arbitro-avisos.ts) consulta esta capa en cada intento; aquí no se envía
 * nada, solo se decide cuándo y cuánto.
 */
import type { DatabaseSync } from 'node:sqlite';
import { localTimeZone, wallClock, wallDateMinute } from '../datecontext.js';
import { esSuperficieDueno } from '../owner-scope.js';
import { foldAccents } from '../text.js';

export type FranjaTipo = 'sueno' | 'trabajo' | 'foco' | 'libre';
export type PrioridadPersonal = 'critica' | 'alta' | 'normal' | 'baja';

export interface Franja {
  id: number | null;
  persona: string;
  tipo: FranjaTipo;
  /** Días locales 0=domingo … 6=sábado a los que aplica el INICIO de la franja. */
  dias: number[];
  /** Minutos desde medianoche local; fin < inicio = cruza la medianoche. */
  inicioMin: number;
  finMin: number;
  origen: 'declarado' | 'aprendido';
  /** Solo aprendidas: 0–1, cuánto apoya la actividad observada la franja. */
  confianza: number | null;
}

export const PERSONA_DEFECTO = 'dueno';
/** Días distintos de actividad que hacen falta para aprender un horario. */
export const MIN_DIAS_APRENDIZAJE = 10;
export const VENTANA_APRENDIZAJE_DIAS = 42;
/** Descartes del mismo carril en 48 h que pausan el carril una semana. */
export const DESCARTES_PAUSA = 3;
export const PAUSA_CARRIL_MS = 7 * 24 * 3_600_000;

const DIA = 24 * 3_600_000;
const TIPOS: readonly FranjaTipo[] = ['sueno', 'trabajo', 'foco', 'libre'];
const DIA_NOMBRE = ['dom', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rutina_personal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  persona TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('sueno','trabajo','foco','libre')),
  dias TEXT NOT NULL,
  inicio_min INTEGER NOT NULL,
  fin_min INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rutina_personal_persona ON rutina_personal(persona, tipo);
CREATE TABLE IF NOT EXISTS rutina_actividad (
  persona TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rutina_actividad_persona ON rutina_actividad(persona, at);
CREATE TABLE IF NOT EXISTS avisos_personal (
  persona TEXT NOT NULL,
  carril TEXT NOT NULL,
  clase TEXT NOT NULL CHECK (clase IN ('descarte','aceptado')),
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS avisos_personal_idx ON avisos_personal(persona, carril, at);
CREATE TABLE IF NOT EXISTS avisos_personal_config (
  persona TEXT PRIMARY KEY,
  presupuesto INTEGER
);`;

function hhmm(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

/** «23:30», «7», «7.30», «7h30» → minutos; null si no es una hora. */
export function parseHoraMin(raw: string): number | null {
  const m = /^(\d{1,2})(?:[:.h](\d{2})|h)?$/i.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  return h <= 23 && min <= 59 ? h * 60 + min : null;
}

function diasValidos(dias: readonly number[]): number[] {
  const out = [...new Set(dias.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  if (out.length === 0) throw new Error('La franja necesita al menos un día de la semana.');
  return out;
}

/** ¿Está activa la franja en ese minuto local de ese día (0=domingo)? */
export function franjaActiva(
  f: Pick<Franja, 'dias' | 'inicioMin' | 'finMin'>,
  weekday: number,
  min: number,
): boolean {
  if (f.inicioMin === f.finMin) return false;
  if (f.inicioMin < f.finMin) {
    return f.dias.includes(weekday) && min >= f.inicioMin && min < f.finMin;
  }
  // Cruza la medianoche: la parte de madrugada pertenece al día en que empezó.
  return (
    (f.dias.includes(weekday) && min >= f.inicioMin) ||
    (f.dias.includes((weekday + 6) % 7) && min < f.finMin)
  );
}

interface ActividadPorHora {
  diasObservados: number;
  /** Tasa de días con actividad en cada hora local 0–23 (todos los días). */
  tasa: number[];
  /** Igual, solo lunes–viernes. */
  tasaLaborable: number[];
  diasLaborables: number;
}

function actividadPorHora(timestamps: readonly number[], timeZone: string): ActividadPorHora {
  const dias = new Map<string, { weekday: number; horas: Set<number> }>();
  for (const at of timestamps) {
    const w = wallClock(new Date(at), timeZone);
    const clave = `${w.year}-${w.month}-${w.day}`;
    const dia = dias.get(clave) ?? { weekday: w.weekday, horas: new Set<number>() };
    dia.horas.add(w.hour);
    dias.set(clave, dia);
  }
  const tasa = new Array<number>(24).fill(0);
  const tasaLaborable = new Array<number>(24).fill(0);
  let laborables = 0;
  for (const dia of dias.values()) {
    const esLaborable = dia.weekday >= 1 && dia.weekday <= 5;
    if (esLaborable) laborables++;
    for (const h of dia.horas) {
      tasa[h] = (tasa[h] ?? 0) + 1;
      if (esLaborable) tasaLaborable[h] = (tasaLaborable[h] ?? 0) + 1;
    }
  }
  const n = dias.size;
  return {
    diasObservados: n,
    tasa: tasa.map((c) => (n ? c / n : 0)),
    tasaLaborable: tasaLaborable.map((c) => (laborables ? c / laborables : 0)),
    diasLaborables: laborables,
  };
}

/**
 * Sueño aprendido: la racha circular más larga de horas casi sin actividad
 * (≤10 % de los días) de 5 a 12 h que toque la madrugada. Sin días bastantes
 * o sin racha clara devuelve null: no se inventa un horario.
 */
export function inferirSueno(
  timestamps: readonly number[],
  timeZone: string,
): { inicioMin: number; finMin: number; confianza: number } | null {
  return suenoPorHora(actividadPorHora(timestamps, timeZone));
}

function suenoPorHora({ diasObservados, tasa }: ActividadPorHora) {
  if (diasObservados < MIN_DIAS_APRENDIZAJE) return null;
  const quieta = tasa.map((t) => t <= 0.1);
  let mejor: { inicio: number; largo: number } | null = null;
  for (let inicio = 0; inicio < 24; inicio++) {
    if (!quieta[inicio] || quieta[(inicio + 23) % 24]) continue; // solo inicios de racha
    let largo = 0;
    while (largo < 24 && quieta[(inicio + largo) % 24]) largo++;
    // Excluir pausas diurnas ANTES de elegir: una más larga no anula la noche.
    if (inicio > 5 && inicio + largo <= 24) continue;
    if (largo >= 5 && largo <= 12 && (!mejor || largo > mejor.largo)) mejor = { inicio, largo };
  }
  if (!mejor) return null;
  const horas = Array.from({ length: mejor.largo }, (_, i) => (mejor.inicio + i) % 24);
  const media = horas.reduce((s, h) => s + (tasa[h] ?? 0), 0) / horas.length;
  return {
    inicioMin: mejor.inicio * 60,
    finMin: ((mejor.inicio + mejor.largo) % 24) * 60,
    confianza: Math.round((1 - media) * 100) / 100,
  };
}

/**
 * Trabajo propuesto (nunca aplicado solo): racha laborable diurna de ≥4 h con
 * actividad en ≥50 % de los días laborables. La actividad no prueba que sea
 * trabajo; se enseña para que la persona lo confirme declarándolo.
 */
export function proponerTrabajo(
  timestamps: readonly number[],
  timeZone: string,
): { inicioMin: number; finMin: number; confianza: number } | null {
  return trabajoPorHora(actividadPorHora(timestamps, timeZone));
}

function trabajoPorHora({ diasLaborables, tasaLaborable }: ActividadPorHora) {
  if (diasLaborables < MIN_DIAS_APRENDIZAJE) return null;
  let mejor: { inicio: number; largo: number } | null = null;
  for (let inicio = 6; inicio < 20; inicio++) {
    if ((tasaLaborable[inicio] ?? 0) < 0.5 || (tasaLaborable[inicio - 1] ?? 0) >= 0.5) continue;
    // La actividad real es dispersa: un hueco de 1 h no rompe la jornada si
    // después vuelve la actividad; dos seguidos sí.
    let largo = 0;
    let activas = 0;
    while (inicio + largo < 21) {
      const tasa = tasaLaborable[inicio + largo] ?? 0;
      if (tasa >= 0.5) {
        activas++;
        largo++;
      } else if ((tasaLaborable[inicio + largo + 1] ?? 0) >= 0.5 && inicio + largo + 1 < 21) {
        largo++;
      } else break;
    }
    if (largo >= 4 && activas >= 3 && (!mejor || largo > mejor.largo)) mejor = { inicio, largo };
  }
  if (!mejor) return null;
  const horas = Array.from({ length: mejor.largo }, (_, i) => mejor.inicio + i);
  const media = horas.reduce((s, h) => s + (tasaLaborable[h] ?? 0), 0) / horas.length;
  return {
    inicioMin: mejor.inicio * 60,
    finMin: (mejor.inicio + mejor.largo) * 60,
    confianza: Math.round(media * 100) / 100,
  };
}

export interface MomentoPersonal {
  activas: Franja[];
  enSueno: boolean;
  enFoco: boolean;
  enTrabajo: boolean;
}

export class RutinaPersonal {
  readonly #db: DatabaseSync;
  readonly #timeZone: () => string;
  readonly #ownerId?: () => number | null | undefined;

  constructor(
    db: DatabaseSync,
    opts: { timeZone?: () => string; ownerId?: () => number | null | undefined } = {},
  ) {
    this.#db = db;
    this.#timeZone = opts.timeZone ?? localTimeZone;
    this.#ownerId = opts.ownerId;
    this.#db.exec(SCHEMA);
  }

  get timeZone(): string {
    return this.#timeZone();
  }

  /** Declara (o re-declara) una franja. Re-declarar el mismo tipo+días sustituye. */
  declarar(
    persona: string,
    tipo: FranjaTipo,
    dias: readonly number[],
    inicioMin: number,
    finMin: number,
    now: number = Date.now(),
  ): Franja {
    if (!TIPOS.includes(tipo)) throw new Error(`Tipo de franja no válido: ${tipo}`);
    const diasOk = diasValidos(dias);
    for (const min of [inicioMin, finMin]) {
      if (!Number.isInteger(min) || min < 0 || min >= 24 * 60) {
        throw new Error(`Hora fuera de rango: ${min}`);
      }
    }
    if (inicioMin === finMin)
      throw new Error('La franja no puede empezar y acabar a la misma hora.');
    const largo = (finMin - inicioMin + 24 * 60) % (24 * 60);
    if (largo > 16 * 60)
      throw new Error('Una franja de más de 16 h no es una rutina, es todo el día.');
    this.#db
      .prepare('DELETE FROM rutina_personal WHERE persona=? AND tipo=? AND dias=?')
      .run(persona, tipo, diasOk.join(','));
    const info = this.#db
      .prepare(
        'INSERT INTO rutina_personal(persona,tipo,dias,inicio_min,fin_min,created_at) VALUES (?,?,?,?,?,?)',
      )
      .run(persona, tipo, diasOk.join(','), inicioMin, finMin, now);
    return {
      id: Number(info.lastInsertRowid),
      persona,
      tipo,
      dias: diasOk,
      inicioMin,
      finMin,
      origen: 'declarado',
      confianza: null,
    };
  }

  /** Borra las franjas declaradas de un tipo (o todas si no se dice tipo). */
  borrar(persona: string, tipo?: FranjaTipo): number {
    const info = tipo
      ? this.#db
          .prepare('DELETE FROM rutina_personal WHERE persona=? AND tipo=?')
          .run(persona, tipo)
      : this.#db.prepare('DELETE FROM rutina_personal WHERE persona=?').run(persona);
    return Number(info.changes);
  }

  declaradas(persona: string): Franja[] {
    const rows = this.#db
      .prepare(
        'SELECT id,tipo,dias,inicio_min,fin_min FROM rutina_personal WHERE persona=? ORDER BY tipo,inicio_min',
      )
      .all(persona) as Array<{
      id: number;
      tipo: string;
      dias: string;
      inicio_min: number;
      fin_min: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      persona,
      tipo: r.tipo as FranjaTipo,
      dias: r.dias.split(',').map(Number),
      inicioMin: r.inicio_min,
      finMin: r.fin_min,
      origen: 'declarado' as const,
      confianza: null,
    }));
  }

  /** Señal de actividad sin contenido (solo la hora) para aprender el horario. */
  registrarActividad(persona: string, at: number = Date.now()): void {
    this.#db.prepare('INSERT INTO rutina_actividad(persona,at) VALUES (?,?)').run(persona, at);
    this.#db
      .prepare('DELETE FROM rutina_actividad WHERE persona=? AND at<?')
      .run(persona, at - 90 * DIA);
  }

  /**
   * Marcas de actividad de la ventana de aprendizaje: señales registradas más
   * los turnos humanos ya guardados en la misma base (solo `at`, nunca texto;
   * si la tabla no existe en esta base, simplemente no suma).
   */
  #actividad(persona: string, now: number): number[] {
    const desde = now - VENTANA_APRENDIZAJE_DIAS * DIA;
    const propias = this.#db
      .prepare('SELECT at FROM rutina_actividad WHERE persona=? AND at BETWEEN ? AND ?')
      .all(persona, desde, now) as Array<{ at: number }>;
    const out = propias.map((r) => Number(r.at));
    // Las sesiones solo se atribuyen al dueño y en sus superficies privadas.
    if (persona !== PERSONA_DEFECTO) return out;
    const ownerId = this.#ownerId?.();
    try {
      const ambitos = this.#db.prepare(
        'SELECT DISTINCT scope FROM sessions WHERE scope IS NOT NULL',
      );
      const turnos = this.#db.prepare(
        `SELECT t.at FROM sessions s JOIN session_turns t ON t.session_id=s.id
         WHERE s.scope=? AND t.role='user' AND t.at BETWEEN ? AND ?`,
      );
      for (const s of ambitos.iterate()) {
        if (typeof s.scope !== 'string' || !esSuperficieDueno(s.scope, ownerId)) continue;
        for (const r of turnos.iterate(s.scope, desde, now)) out.push(Number(r.at));
      }
    } catch {
      // Base sin sesiones (tests, otra superficie): el aprendizaje usa lo registrado.
    }
    return out;
  }

  /** Sueño aprendido y trabajo propuesto a partir de la actividad observada. */
  aprendidas(
    persona: string,
    now: number = Date.now(),
  ): { sueno: Franja | null; trabajoPropuesto: Franja | null } {
    const actividad = actividadPorHora(this.#actividad(persona, now), this.#timeZone());
    const sueno = suenoPorHora(actividad);
    const trabajo = trabajoPorHora(actividad);
    const mk = (
      tipo: FranjaTipo,
      dias: number[],
      f: { inicioMin: number; finMin: number; confianza: number } | null,
    ): Franja | null =>
      f
        ? {
            id: null,
            persona,
            tipo,
            dias,
            inicioMin: f.inicioMin,
            finMin: f.finMin,
            origen: 'aprendido',
            confianza: f.confianza,
          }
        : null;
    return {
      sueno: mk('sueno', [0, 1, 2, 3, 4, 5, 6], sueno),
      trabajoPropuesto: mk('trabajo', [1, 2, 3, 4, 5], trabajo),
    };
  }

  /**
   * Franjas que mandan: las declaradas, más el sueño aprendido solo si la
   * persona no declaró sueño (lo dicho gana a lo inferido, siempre).
   */
  efectivas(persona: string, now: number = Date.now()): Franja[] {
    const declaradas = this.declaradas(persona);
    if (declaradas.some((f) => f.tipo === 'sueno')) return declaradas;
    const { sueno } = this.aprendidas(persona, now);
    return sueno ? [...declaradas, sueno] : declaradas;
  }

  momento(persona: string, at: number, now: number = at): MomentoPersonal {
    const w = wallClock(new Date(at), this.#timeZone());
    const min = w.hour * 60 + w.minute;
    const activas = this.efectivas(persona, now).filter((f) => franjaActiva(f, w.weekday, min));
    return {
      activas,
      enSueno: activas.some((f) => f.tipo === 'sueno'),
      enFoco: activas.some((f) => f.tipo === 'foco'),
      enTrabajo: activas.some((f) => f.tipo === 'trabajo'),
    };
  }

  /** ¿Bloquea la rutina un aviso de esta prioridad en ese instante? */
  bloqueo(persona: string, prioridad: PrioridadPersonal, at: number): 'silencio' | 'foco' | null {
    if (prioridad === 'critica') return null;
    const m = this.momento(persona, at);
    if (m.enSueno) return 'silencio';
    if (m.enFoco && prioridad !== 'alta') return 'foco';
    if (m.enTrabajo && prioridad === 'baja') return 'foco';
    return null;
  }

  /** Próximo instante (resolución de un minuto, hasta 72 h) en que se puede avisar. */
  proximaVentana(persona: string, prioridad: PrioridadPersonal, desde: number): number {
    if (prioridad === 'critica') return desde;
    const franjas = this.efectivas(persona, desde).filter(
      (f) =>
        f.tipo === 'sueno' ||
        (f.tipo === 'foco' && prioridad !== 'alta') ||
        (f.tipo === 'trabajo' && prioridad === 'baja'),
    );
    if (!franjas.length) return desde;
    const zona = this.#timeZone();
    // Avanzar por instantes reales, también en la hora repetida de otoño.
    for (
      let at = desde;
      at <= desde + 72 * 3_600_000;
      at = (Math.floor(at / 60_000) + 1) * 60_000
    ) {
      const w = wallClock(new Date(at), zona);
      const min = w.hour * 60 + w.minute;
      if (!franjas.some((f) => franjaActiva(f, w.weekday, min))) return at;
    }
    return desde + 72 * 3_600_000;
  }

  // --- Anti-spam personal: presupuesto y descartes ---------------------------

  /** Tope personal de avisos/24 h fijado por la persona (null = el del ritmo). */
  presupuestoFijado(persona: string): number | null {
    const row = this.#db
      .prepare('SELECT presupuesto FROM avisos_personal_config WHERE persona=?')
      .get(persona) as { presupuesto: number | null } | undefined;
    return row?.presupuesto ?? null;
  }

  fijarPresupuesto(persona: string, presupuesto: number | null): void {
    if (
      presupuesto !== null &&
      (!Number.isInteger(presupuesto) || presupuesto < 1 || presupuesto > 50)
    ) {
      throw new Error('El presupuesto personal va de 1 a 50 avisos al día.');
    }
    this.#db
      .prepare(
        'INSERT INTO avisos_personal_config(persona,presupuesto) VALUES (?,?) ON CONFLICT(persona) DO UPDATE SET presupuesto=excluded.presupuesto',
      )
      .run(persona, presupuesto);
  }

  registrarDescarte(persona: string, carril: string, at: number = Date.now()): void {
    this.#registrar(persona, carril, 'descarte', at);
  }

  registrarAceptado(persona: string, carril: string, at: number = Date.now()): void {
    this.#registrar(persona, carril, 'aceptado', at);
  }

  #registrar(persona: string, carril: string, clase: 'descarte' | 'aceptado', at: number): void {
    this.#db
      .prepare('INSERT INTO avisos_personal(persona,carril,clase,at) VALUES (?,?,?,?)')
      .run(persona, carril, clase, at);
    this.#db.prepare('DELETE FROM avisos_personal WHERE at<?').run(at - 30 * DIA);
  }

  /** Descartes netos (descartes menos aceptados) de la persona en la ventana. */
  descartesNetos(
    persona: string,
    now: number,
    ventanaMs: number = 7 * DIA,
    carril?: string,
  ): number {
    const rows = this.#db
      .prepare(
        `SELECT clase, count(*) AS n FROM avisos_personal
         WHERE persona=? AND at BETWEEN ? AND ? ${carril ? 'AND carril=?' : ''} GROUP BY clase`,
      )
      .all(persona, now - ventanaMs, now, ...(carril ? [carril] : [])) as Array<{
      clase: string;
      n: number;
    }>;
    let netos = 0;
    for (const r of rows) netos += r.clase === 'descarte' ? Number(r.n) : -Number(r.n);
    return Math.max(0, netos);
  }

  /**
   * Presupuesto efectivo de la persona: el menor entre el del ritmo y el que
   * fijó, estrechado por sus descartes recientes (cada 2 netos en 7 días,
   * un aviso menos). Nunca baja de 1: lo alto siempre tiene un hueco.
   */
  presupuesto(persona: string, base: number, now: number = Date.now()): number {
    const fijado = this.presupuestoFijado(persona);
    const tope = fijado === null ? base : Math.min(base, fijado);
    return Math.max(1, tope - Math.floor(this.descartesNetos(persona, now) / 2));
  }

  /**
   * Carril pausado para esta persona por descartes: 3 netos del carril en
   * 48 h lo pausan una semana desde el último descarte. Un aceptado posterior
   * lo despausa (la señal más reciente manda).
   */
  carrilPausado(persona: string, carril: string, now: number = Date.now()): boolean {
    // Las 48 h terminan en el descarte que activó la pausa, no en «ahora».
    // Reconstruir en una pasada también tras reiniciar. Un descarte aislado
    // posterior no debe alargarla. A igualdad de hora prevalece el aceptado.
    const ventana = 2 * DIA;
    const inicio = now - PAUSA_CARRIL_MS;
    const eventos = this.#db
      .prepare(
        `SELECT at, clase FROM avisos_personal WHERE persona=? AND carril=?
         AND at BETWEEN ? AND ? ORDER BY at, clase DESC`,
      )
      .all(persona, carril, inicio - ventana, now) as Array<{ at: number; clase: string }>;
    let primero = 0;
    let saldo = 0;
    let pausado = false;
    for (const evento of eventos) {
      let anterior = eventos[primero];
      while (anterior && anterior.at < evento.at - ventana) {
        saldo -= anterior.clase === 'descarte' ? 1 : -1;
        anterior = eventos[++primero];
      }
      if (evento.clase === 'aceptado') {
        saldo--;
        pausado = false;
      } else {
        saldo++;
        if (evento.at > inicio && saldo >= DESCARTES_PAUSA) pausado = true;
      }
    }
    return pausado;
  }

  /** Resumen en llano de la rutina y el gobierno de avisos de la persona. */
  texto(persona: string, now: number = Date.now()): string {
    const declaradas = this.declaradas(persona);
    const { sueno, trabajoPropuesto } = this.aprendidas(persona, now);
    const linea = (f: Franja): string => {
      const dias =
        f.dias.length === 7
          ? 'cada día'
          : f.dias.join(',') === '1,2,3,4,5'
            ? 'lun–vie'
            : f.dias.map((d) => DIA_NOMBRE[d]).join(' ');
      const origen =
        f.origen === 'aprendido' ? ` (aprendido de tu actividad, confianza ${f.confianza})` : '';
      return `- ${f.tipo}: ${hhmm(f.inicioMin)}–${hhmm(f.finMin)} ${dias}${origen}`;
    };
    const lineas = ['Tu rutina (manda sobre cuándo te escribo por mi cuenta):'];
    if (declaradas.length === 0 && !sueno) {
      lineas.push(
        '- Sin franjas todavía: decláralas y las respeto; el sueño también lo aprendo solo de tus horas de actividad.',
      );
    }
    lineas.push(...declaradas.map(linea));
    if (sueno && !declaradas.some((f) => f.tipo === 'sueno')) lineas.push(linea(sueno));
    if (trabajoPropuesto && !declaradas.some((f) => f.tipo === 'trabajo')) {
      lineas.push(
        `- trabajo probable: ${hhmm(trabajoPropuesto.inicioMin)}–${hhmm(trabajoPropuesto.finMin)} lun–vie (propuesta de tu actividad, no aplicada; confírmala declarándola)`,
      );
    }
    const w = wallClock(new Date(now), this.#timeZone());
    const efectivas =
      sueno && !declaradas.some((f) => f.tipo === 'sueno') ? [...declaradas, sueno] : declaradas;
    const activas = efectivas.filter((f) => franjaActiva(f, w.weekday, w.hour * 60 + w.minute));
    lineas.push(
      activas.length
        ? `Ahora estás en: ${activas.map((f) => f.tipo).join(', ')}.`
        : 'Ahora no estás en ninguna franja.',
    );
    const fijado = this.presupuestoFijado(persona);
    const descartes = this.descartesNetos(persona, now);
    lineas.push(
      `Presupuesto personal: ${fijado === null ? 'el del ritmo de /avisos' : `${fijado} avisos/día`}` +
        `${descartes > 0 ? `, estrechado por ${descartes} descartes netos esta semana` : ''}.`,
    );
    lineas.push(
      'Cambios: «/briefings rutina sueno 23:30-07:30», «/briefings rutina foco 09:00-11:00 lun-vie», «/briefings rutina borrar foco», «/briefings rutina presupuesto 5».',
    );
    return lineas.join('\n');
  }
}

// --- Comando /briefings rutina … ---------------------------------------------

export type RutinaCommand =
  | { kind: 'ver' }
  | { kind: 'declarar'; tipo: FranjaTipo; dias: number[]; inicioMin: number; finMin: number }
  | { kind: 'borrar'; tipo?: FranjaTipo }
  | { kind: 'presupuesto'; valor: number | null }
  | { kind: 'error'; error: string };

const DIA_POR_NOMBRE: Record<string, number> = {
  dom: 0,
  domingo: 0,
  lun: 1,
  lunes: 1,
  mar: 2,
  martes: 2,
  mie: 3,
  miercoles: 3,
  jue: 4,
  jueves: 4,
  vie: 5,
  viernes: 5,
  sab: 6,
  sabado: 6,
};

function parseDias(raw: string): number[] | null {
  const t = foldAccents(raw.trim());
  if (['cada dia', 'todos', 'todos los dias', 'diario', 'siempre'].includes(t))
    return [0, 1, 2, 3, 4, 5, 6];
  if (['lun-vie', 'entre semana', 'laborables'].includes(t)) return [1, 2, 3, 4, 5];
  if (['finde', 'fin de semana', 'sab-dom'].includes(t)) return [0, 6];
  const rango = /^(?:de )?([a-z]+)(?:\s*[-–—]\s*| a )([a-z]+)$/.exec(t);
  if (rango) {
    const a = DIA_POR_NOMBRE[rango[1] ?? ''];
    const b = DIA_POR_NOMBRE[rango[2] ?? ''];
    if (typeof a !== 'number' || typeof b !== 'number') return null;
    const dias: number[] = [];
    for (let d = a; ; d = (d + 1) % 7) {
      dias.push(d);
      if (d === b) break;
    }
    return dias;
  }
  const dias = t
    .replace(/\s+y\s+/g, ' ')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((p) => DIA_POR_NOMBRE[p]);
  return dias.length && dias.every((d) => typeof d === 'number') ? dias : null;
}

/** «rutina [sueno|trabajo|foco|libre HH:MM-HH:MM [días]|borrar [tipo]|presupuesto N|off]» */
export function parseRutinaCommand(args: string): RutinaCommand {
  const raw = foldAccents(args.trim());
  if (!raw || raw === 'ver' || raw === 'estado') return { kind: 'ver' };
  const partes = raw.split(/\s+/);
  const [primera, ...resto] = partes as [string, ...string[]];
  if (primera === 'borrar' || primera === 'quitar') {
    if (resto.length > 1)
      return { kind: 'error', error: 'Para borrar una franja, indica solo su tipo.' };
    const tipo = resto[0] as FranjaTipo | undefined;
    if (tipo !== undefined && !TIPOS.includes(tipo)) {
      return { kind: 'error', error: `«${tipo}» no es una franja: sueno, trabajo, foco o libre.` };
    }
    return { kind: 'borrar', tipo };
  }
  if (primera === 'presupuesto') {
    const v = resto[0];
    if (v === 'off' || v === 'normal' || v === undefined)
      return { kind: 'presupuesto', valor: null };
    const n = Number(v);
    if (!/^\d{1,2}$/.test(v) || !Number.isInteger(n) || n < 1 || n > 50 || resto.length > 1) {
      return {
        kind: 'error',
        error: 'El presupuesto personal va de 1 a 50 avisos al día (u «off»).',
      };
    }
    return { kind: 'presupuesto', valor: n };
  }
  const tipo = (primera === 'duermo' || primera === 'dormir' ? 'sueno' : primera) as FranjaTipo;
  if (!TIPOS.includes(tipo)) {
    return {
      kind: 'error',
      error:
        'Prueba «/briefings rutina sueno 23:30-07:30», «/briefings rutina foco 09:00-11:00 lun-vie» o «/briefings rutina» para verla.',
    };
  }
  const rango =
    /^(?:de )?(?:las? )?([\d:.h]+)(?:\s*[-–—]\s*| a (?:las? )?)([\d:.h]+)(?: (.+))?$/.exec(
      resto.join(' '),
    );
  const inicioMin = rango ? parseHoraMin(rango[1] ?? '') : null;
  const finMin = rango ? parseHoraMin(rango[2] ?? '') : null;
  if (inicioMin === null || finMin === null) {
    return { kind: 'error', error: `Dime la franja como «${tipo} 23:30-07:30» (inicio-fin).` };
  }
  const diasRaw = rango?.[3] ?? '';
  const dias = diasRaw ? parseDias(diasRaw) : [0, 1, 2, 3, 4, 5, 6];
  if (!dias)
    return {
      kind: 'error',
      error: `No pillo los días «${diasRaw}»: prueba lun-vie, finde o «lun mie vie».`,
    };
  return { kind: 'declarar', tipo, dias, inicioMin, finMin };
}

/** Aplica un comando de rutina ya parseado y devuelve el texto para la persona. */
export function aplicarRutinaCommand(
  rutina: RutinaPersonal,
  persona: string,
  cmd: RutinaCommand,
  now: number = Date.now(),
): string {
  switch (cmd.kind) {
    case 'error':
      return cmd.error;
    case 'ver':
      return rutina.texto(persona, now);
    case 'borrar': {
      const n = rutina.borrar(persona, cmd.tipo);
      return n === 0
        ? 'No había franja que borrar.'
        : `Borrada${n > 1 ? 's' : ''} (${n}).\n${rutina.texto(persona, now)}`;
    }
    case 'presupuesto': {
      rutina.fijarPresupuesto(persona, cmd.valor);
      return cmd.valor === null
        ? 'Presupuesto personal quitado: manda el ritmo de /avisos.'
        : `Presupuesto personal: máximo ${cmd.valor} avisos proactivos al día para ti (lo crítico no cuenta).`;
    }
    case 'declarar': {
      try {
        rutina.declarar(persona, cmd.tipo, cmd.dias, cmd.inicioMin, cmd.finMin, now);
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
      return `Apuntado.\n${rutina.texto(persona, now)}`;
    }
  }
}

// --- Revisión personal de objetivos y compromisos -----------------------------

export interface RevisionObjetivo {
  titulo: string;
  estado: string; // active | blocked | proposed | paused | …
  actualizadoAt: string | null;
  siguientePaso?: string | null;
  bloqueo?: string | null;
}

export interface RevisionCompromiso {
  titulo: string;
  venceAt: string | null;
  actualizadoAt: string | null;
}

/** Días sin tocar para considerar estancado un objetivo/compromiso. */
export const DIAS_ESTANCADO = 14;

export interface RevisionPersonal {
  texto: string;
  /** Ítems que piden decisión, en orden de urgencia. */
  pidenDecision: string[];
  /** Próxima ventana buena para revisar (fuera de sueño y foco). */
  revisarAt: number;
}

/**
 * Una pasada de revisión: bloqueados primero, luego vencidos, próximos y
 * estancados. No decide por la persona: ordena qué pide su ojo y cuándo es
 * buen momento según su rutina.
 */
export function revisionPersonal(input: {
  objetivos: readonly RevisionObjetivo[];
  compromisos: readonly RevisionCompromiso[];
  rutina?: RutinaPersonal;
  persona?: string;
  now?: number;
}): RevisionPersonal {
  const now = input.now ?? Date.now();
  const piden: string[] = [];
  const dias = (iso: string | null): number | null =>
    iso && !Number.isNaN(Date.parse(iso)) ? Math.floor((now - Date.parse(iso)) / DIA) : null;

  for (const o of input.objetivos.filter((g) => g.estado === 'blocked')) {
    piden.push(
      `Objetivo bloqueado «${o.titulo}»${o.bloqueo ? `: ${o.bloqueo}` : ' — necesita tu decisión'}.`,
    );
  }
  const zona = input.rutina?.timeZone ?? localTimeZone();
  const persona = input.persona ?? PERSONA_DEFECTO;
  const revisarAt = input.rutina?.proximaVentana(persona, 'normal', now) ?? now;
  const sinVentana =
    revisarAt >= now + 72 * 3_600_000 &&
    Boolean(input.rutina?.bloqueo(persona, 'normal', revisarAt));
  const plazos = input.compromisos
    .map((c) => ({ c, vence: c.venceAt ? Date.parse(c.venceAt) : Number.NaN }))
    .filter(({ vence }) => Number.isFinite(vence))
    .sort((a, b) => a.vence - b.vence);
  for (const { c, vence } of plazos) {
    if (vence < now) {
      const retraso = now - vence;
      const plazo =
        retraso < 60_000
          ? 'menos de un minuto'
          : retraso < 3_600_000
            ? `${Math.floor(retraso / 60_000)} min`
            : retraso < DIA
              ? `${Math.floor(retraso / 3_600_000)} h`
              : `${Math.floor(retraso / DIA)} d`;
      piden.push(
        `Compromiso vencido «${c.titulo}» (hace ${plazo}). Confirma si se completó o elige otra fecha.`,
      );
    } else if (vence <= revisarAt && revisarAt > now) {
      piden.push(
        `«${c.titulo}» vence el ${wallDateMinute(new Date(vence), zona)}. Si esperas a tu próxima ventana de revisión, se agotará el plazo.`,
      );
    } else if (vence - now <= 48 * 3_600_000) {
      piden.push(
        `Compromiso a punto de vencer «${c.titulo}» (${wallDateMinute(new Date(vence), zona)}).`,
      );
    }
  }
  for (const o of input.objetivos.filter((g) => g.estado === 'proposed')) {
    piden.push(`Objetivo propuesto «${o.titulo}» esperando tu sí o tu no.`);
  }
  for (const o of input.objetivos.filter((g) => g.estado === 'active')) {
    const d = dias(o.actualizadoAt);
    if (d !== null && d >= DIAS_ESTANCADO) {
      piden.push(
        `Objetivo activo «${o.titulo}» sin movimiento en ${d} d${o.siguientePaso ? `; siguiente paso: ${o.siguientePaso}` : ''}.`,
      );
    }
  }
  for (const c of input.compromisos) {
    if (c.venceAt) continue;
    const d = dias(c.actualizadoAt);
    if (d !== null && d >= DIAS_ESTANCADO) {
      piden.push(`Compromiso sin fecha «${c.titulo}» sin tocar en ${d} d: ponle fecha o ciérralo.`);
    }
  }

  const activos = input.objetivos.filter((g) => g.estado === 'active').length;
  const lineas = [
    `Revisión personal: ${activos} objetivo(s) activo(s), ${input.compromisos.length} compromiso(s) abierto(s).`,
  ];
  if (piden.length === 0) {
    lineas.push('Nada pide tu decisión ahora: ni bloqueos, ni vencidos, ni estancados.');
  } else {
    lineas.push('Pide tu ojo, en este orden:', ...piden.map((p) => `- ${p}`));
  }
  if (sinVentana) {
    lineas.push('Tu rutina no deja tiempo libre para revisar en las próximas 72 horas.');
  } else if (revisarAt > now) {
    const fecha = wallDateMinute(new Date(revisarAt), zona);
    const hoy = wallDateMinute(new Date(now), zona).slice(0, 10);
    const inicio = fecha.startsWith(hoy) ? `hoy a las ${fecha.slice(11)}` : `el ${fecha}`;
    lineas.push(`Tu próxima ventana fuera de sueño y foco empieza ${inicio}.`);
  }
  return { texto: lineas.join('\n'), pidenDecision: piden, revisarAt };
}
