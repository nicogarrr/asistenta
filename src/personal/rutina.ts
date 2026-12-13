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
import { wallClock } from '../datecontext.js';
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
  const m = /^(\d{1,2})(?:[:.h](\d{2})?)?$/.exec(raw.trim());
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
  const { diasObservados, tasa } = actividadPorHora(timestamps, timeZone);
  if (diasObservados < MIN_DIAS_APRENDIZAJE) return null;
  const quieta = tasa.map((t) => t <= 0.1);
  let mejor: { inicio: number; largo: number } | null = null;
  for (let inicio = 0; inicio < 24; inicio++) {
    if (!quieta[inicio] || quieta[(inicio + 23) % 24]) continue; // solo inicios de racha
    let largo = 0;
    while (largo < 24 && quieta[(inicio + largo) % 24]) largo++;
    if (largo >= 5 && largo <= 12 && (!mejor || largo > mejor.largo)) mejor = { inicio, largo };
  }
  if (!mejor) return null;
  const horas = Array.from({ length: mejor.largo }, (_, i) => (mejor.inicio + i) % 24);
  if (!horas.some((h) => h <= 5)) return null; // una siesta larga no es el sueño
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
  const { diasLaborables, tasaLaborable } = actividadPorHora(timestamps, timeZone);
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

  constructor(db: DatabaseSync, opts: { timeZone?: () => string } = {}) {
    this.#db = db;
    this.#timeZone = opts.timeZone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    this.#db.exec(SCHEMA);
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
      .prepare('SELECT at FROM rutina_actividad WHERE persona=? AND at>=?')
      .all(persona, desde) as Array<{ at: number }>;
    const out = propias.map((r) => Number(r.at));
    try {
      const turnos = this.#db
        .prepare("SELECT at FROM session_turns WHERE role='user' AND at>=?")
        .all(desde) as Array<{ at: number }>;
      for (const r of turnos) out.push(Number(r.at));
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
    const actividad = this.#actividad(persona, now);
    const tz = this.#timeZone();
    const sueno = inferirSueno(actividad, tz);
    const trabajo = proponerTrabajo(actividad, tz);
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

  /** Próximo instante (resolución 5 min, hasta 72 h) en que la rutina deja pasar la prioridad. */
  proximaVentana(persona: string, prioridad: PrioridadPersonal, desde: number): number {
    if (prioridad === 'critica') return desde;
    const franjas = this.efectivas(persona, desde);
    const paso = 5 * 60_000;
    for (let at = desde; at <= desde + 72 * 3_600_000; at += paso) {
      const w = wallClock(new Date(at), this.#timeZone());
      const min = w.hour * 60 + w.minute;
      const activas = franjas.filter((f) => franjaActiva(f, w.weekday, min));
      const bloquea =
        activas.some((f) => f.tipo === 'sueno') ||
        (prioridad !== 'alta' && activas.some((f) => f.tipo === 'foco')) ||
        (prioridad === 'baja' && activas.some((f) => f.tipo === 'trabajo'));
      if (!bloquea) return at;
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
         WHERE persona=? AND at>=? ${carril ? 'AND carril=?' : ''} GROUP BY clase`,
      )
      .all(...(carril ? [persona, now - ventanaMs, carril] : [persona, now - ventanaMs])) as Array<{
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
    if (this.descartesNetos(persona, now, 48 * 3_600_000, carril) < DESCARTES_PAUSA) return false;
    const ultimo = this.#db
      .prepare(
        "SELECT max(at) AS at FROM avisos_personal WHERE persona=? AND carril=? AND clase='descarte'",
      )
      .get(persona, carril) as { at: number | null };
    if (ultimo.at === null || now - ultimo.at > PAUSA_CARRIL_MS) return false;
    const aceptado = this.#db
      .prepare(
        "SELECT max(at) AS at FROM avisos_personal WHERE persona=? AND carril=? AND clase='aceptado'",
      )
      .get(persona, carril) as { at: number | null };
    return aceptado.at === null || aceptado.at < ultimo.at;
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
    const m = this.momento(persona, now);
    lineas.push(
      m.activas.length
        ? `Ahora estás en: ${m.activas.map((f) => f.tipo).join(', ')}.`
        : 'Ahora no estás en ninguna franja.',
    );
    const fijado = this.presupuestoFijado(persona);
    lineas.push(
      `Presupuesto personal: ${fijado === null ? 'el del ritmo de /avisos' : `${fijado} avisos/día`}` +
        `${this.descartesNetos(persona, now) > 0 ? `, estrechado por ${this.descartesNetos(persona, now)} descartes netos esta semana` : ''}.`,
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
  if (['cada dia', 'todos', 'diario', 'siempre'].includes(t)) return [0, 1, 2, 3, 4, 5, 6];
  if (['lun-vie', 'entre semana', 'laborables'].includes(t)) return [1, 2, 3, 4, 5];
  if (['finde', 'fin de semana', 'sab-dom'].includes(t)) return [0, 6];
  const rango = /^([a-z]+)-([a-z]+)$/.exec(t);
  if (rango) {
    const a = DIA_POR_NOMBRE[rango[1] ?? ''];
    const b = DIA_POR_NOMBRE[rango[2] ?? ''];
    if (a === undefined || b === undefined) return null;
    const dias: number[] = [];
    for (let d = a; ; d = (d + 1) % 7) {
      dias.push(d);
      if (d === b) break;
    }
    return dias;
  }
  const dias = t
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((p) => DIA_POR_NOMBRE[p]);
  return dias.length && dias.every((d) => d !== undefined) ? (dias as number[]) : null;
}

/** «rutina [sueno|trabajo|foco|libre HH:MM-HH:MM [días]|borrar [tipo]|presupuesto N|off]» */
export function parseRutinaCommand(args: string): RutinaCommand {
  const raw = foldAccents(args.trim());
  if (!raw || raw === 'ver' || raw === 'estado') return { kind: 'ver' };
  const partes = raw.split(/\s+/);
  const [primera, ...resto] = partes as [string, ...string[]];
  if (primera === 'borrar' || primera === 'quitar') {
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
    if (!Number.isInteger(n) || n < 1 || n > 50) {
      return {
        kind: 'error',
        error: 'El presupuesto personal va de 1 a 50 avisos al día (u «off»).',
      };
    }
    return { kind: 'presupuesto', valor: n };
  }
  const tipo = (primera === 'sueno' || primera === 'dormir' ? 'sueno' : primera) as FranjaTipo;
  if (!TIPOS.includes(tipo)) {
    return {
      kind: 'error',
      error:
        'Prueba «/briefings rutina sueno 23:30-07:30», «/briefings rutina foco 09:00-11:00 lun-vie» o «/briefings rutina» para verla.',
    };
  }
  const rango = /^(\d{1,2}(?::\d{2})?)-(\d{1,2}(?::\d{2})?)$/.exec(resto[0] ?? '');
  const inicioMin = rango ? parseHoraMin(rango[1] ?? '') : null;
  const finMin = rango ? parseHoraMin(rango[2] ?? '') : null;
  if (inicioMin === null || finMin === null) {
    return { kind: 'error', error: `Dime la franja como «${tipo} 23:30-07:30» (inicio-fin).` };
  }
  const diasRaw = resto.slice(1).join(' ');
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
  const compromisos = [...input.compromisos].sort((a, b) =>
    (a.venceAt ?? '9999').localeCompare(b.venceAt ?? '9999'),
  );
  for (const c of compromisos) {
    const vence = c.venceAt ? Date.parse(c.venceAt) : Number.NaN;
    if (!Number.isNaN(vence) && vence < now) {
      piden.push(
        `Compromiso vencido «${c.titulo}» (venció hace ${Math.max(0, Math.floor((now - vence) / DIA))} d): ciérralo con evidencia o reprograma.`,
      );
    } else if (!Number.isNaN(vence) && vence - now <= 48 * 3_600_000) {
      piden.push(`Compromiso a punto de vencer «${c.titulo}» (${c.venceAt?.slice(0, 10)}).`);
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
  for (const c of compromisos) {
    if (c.venceAt) continue;
    const d = dias(c.actualizadoAt);
    if (d !== null && d >= DIAS_ESTANCADO) {
      piden.push(`Compromiso sin fecha «${c.titulo}» sin tocar en ${d} d: ponle fecha o ciérralo.`);
    }
  }

  const revisarAt = input.rutina
    ? input.rutina.proximaVentana(input.persona ?? PERSONA_DEFECTO, 'normal', now)
    : now;
  const activos = input.objetivos.filter((g) => g.estado === 'active').length;
  const lineas = [
    `Revisión personal: ${activos} objetivo(s) activo(s), ${input.compromisos.length} compromiso(s) abierto(s).`,
  ];
  if (piden.length === 0) {
    lineas.push('Nada pide tu decisión ahora: ni bloqueos, ni vencidos, ni estancados.');
  } else {
    lineas.push('Pide tu ojo, en este orden:', ...piden.map((p) => `- ${p}`));
  }
  if (revisarAt > now) {
    const w = wallClock(new Date(revisarAt), Intl.DateTimeFormat().resolvedOptions().timeZone);
    lineas.push(
      `Buen momento para revisarlo según tu rutina: ${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')} (fuera de sueño y foco).`,
    );
  }
  return { texto: lineas.join('\n'), pidenDecision: piden, revisarAt };
}
