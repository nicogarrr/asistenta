import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { MINUTES_AFTER, MINUTES_BEFORE, minuteSaid } from '../cron/scheduler.js';
import { setAsideCorrupt, writeFileReplacing } from '../fs-tmp.js';
import { sliceSafe } from '../text.js';

/**
 * Tablero semanal de tareas: «apúntame para el jueves llamar al banco», «¿qué tengo esta
 * semana?», «marca hecho lo del banco». Un JSON pequeño en el estado local; nada sale a la
 * red. Las horas son solo anotación: el aviso a esa hora lo pone la herramienta de
 * recordatorios si el dueño lo quiere (no hay un segundo sistema de avisos aquí).
 */

export type TaskStatus = 'pendiente' | 'en_curso' | 'hecho';
export type TaskRepeat = 'diario' | 'laborables' | 'semanal' | 'quincenal' | 'mensual';

export const REPEAT_LABEL: Record<TaskRepeat, string> = {
  diario: 'cada día',
  laborables: 'de lunes a viernes',
  semanal: 'cada semana',
  quincenal: 'cada dos semanas',
  mensual: 'cada mes',
};

/**
 * Tarea «para el agente» (pull to agent): un estado APARTE del de la tarea (pendiente/hecho no
 * cambian). `queued` espera, `working` la tiene el agente, `needs_help` espera una respuesta
 * del dueño, `done` tiene resultado, `failed` tiene el motivo. Este módulo solo guarda el
 * estado y sus transiciones; quien ejecuta es otro (nada se ejecuta desde aquí).
 */
export type AgentPhase = 'queued' | 'working' | 'needs_help' | 'done' | 'failed';
const AGENT_PHASES: readonly AgentPhase[] = ['queued', 'working', 'needs_help', 'done', 'failed'];

export interface AgentState {
  phase: AgentPhase;
  /** Cuándo entró en esta fase (ISO). */
  at: string;
  /** Pregunta pendiente del agente (`needs_help`). */
  question?: string;
  /** Respuesta del dueño, para la siguiente vuelta (`queued` tras una pregunta). */
  answer?: string;
  /** Día en que el resumen de la mañana ya dijo el resultado o el fallo (se dice una sola vez). */
  briefedDay?: string;
  /** Lo que sacó el agente (`done`). */
  result?: string;
  /** Por qué falló (`failed`). */
  error?: string;
}

const AGENT_TEXT_MAX = 2000;

export interface BoardTask {
  id: number;
  /** Chat al que pertenece (la clave del hilo sin el «#hilo»). */
  scope: string;
  title: string;
  /** Día local, AAAA-MM-DD. */
  day: string;
  /** Hora local HH:MM, opcional. */
  time?: string;
  /** Se repite: al hacerla (o si se pasa su día) salta a la siguiente. */
  repeat?: TaskRepeat;
  status: TaskStatus;
  /** Día en que el resumen de la mañana avisó de que iba atrasada (se avisa una sola vez). */
  lateNoticeDay?: string;
  /** Solo si la tarea se le ha pasado al agente. */
  agent?: AgentState;
  createdAt: string;
  updatedAt: string;
}

interface BoardFile {
  nextId: number;
  tasks: BoardTask[];
}

const MAX_TASKS = 2000;

// Una consulta del panel no puede apartar un JSON ilegible ni presentarlo como vacío.
type LecturaTablero = 'normal' | 'solo-lectura';

export const STATUS_LABEL: Record<TaskStatus, string> = {
  pendiente: 'pendiente',
  en_curso: 'en curso',
  hecho: 'hecho',
};

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const WEEKDAY_LABEL = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** Día local de una fecha, AAAA-MM-DD. */
export function localDay(at: Date): string {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

function parseDay(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12);
}

/** ¿Existe ese día en el calendario? «2026-02-29» no, «2028-02-29» sí. */
function realDay(day: string): boolean {
  const [y, m, d] = day.split('-').map(Number);
  const at = parseDay(day);
  return at.getFullYear() === y && at.getMonth() + 1 === m && at.getDate() === d;
}

function addDays(day: string, n: number): string {
  const at = parseDay(day);
  at.setDate(at.getDate() + n);
  return localDay(at);
}

const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];
const NUMBER_WORDS = [
  'cero',
  'una',
  'dos',
  'tres',
  'cuatro',
  'cinco',
  'seis',
  'siete',
  'ocho',
  'nueve',
  'diez',
  'once',
  'doce',
];

/** «una», «un», «dos»… o cifras → número; si no, NaN. */
function smallNumber(word: string): number {
  if (/^\d+$/.test(word)) return Number(word);
  if (word === 'un' || word === 'uno') return 1;
  // «dentro de quince días»: lo que se dice de verdad (gaps8).
  if (word === 'quince') return 15;
  if (word === 'veinte') return 20;
  if (word === 'treinta') return 30;
  const i = NUMBER_WORDS.indexOf(word);
  return i === -1 ? Number.NaN : i;
}

/** «12 de noviembre (de 2027)», con mes abreviado («dic»); sin año y ya pasado: el año que viene. */
function monthNameDay(text: string, now: Date): string | null | undefined {
  const m = /^(?:dia\s+)?(\d{1,2})\s+de\s+([a-z]+)\.?(?:\s+(?:de|del)\s+(\d{4}))?$/.exec(text);
  if (!m) return undefined;
  const name = (m[2] ?? '').replace(/^setiembre$/, 'septiembre');
  const month = name.length >= 3 ? MONTHS.findIndex((x) => x.startsWith(name)) : -1;
  if (month === -1) return null;
  const d = Number(m[1]);
  let y = m[3] ? Number(m[3]) : now.getFullYear();
  let day = `${y}-${pad(month + 1)}-${pad(d)}`;
  if (localDay(parseDay(day)) !== day) return null;
  if (!m[3] && day < localDay(now)) {
    y += 1;
    day = `${y}-${pad(month + 1)}-${pad(d)}`;
    if (localDay(parseDay(day)) !== day) return null;
  }
  return day;
}

/**
 * «todos los lunes», «los lunes», «cada día», «de lunes a viernes», «cada dos semanas»,
 * «cada mes»; «no» = dejar de repetir.
 */
export function resolveRepeat(input: string): TaskRepeat | 'no' | null {
  const t = fold(input);
  if (/^(?:no|nunca|ninguna|sin repetir|no repetir|dejar de repetir)$/.test(t)) return 'no';
  if (/laborables|de lunes a viernes|entre semana/.test(t)) return 'laborables';
  if (/^(?:diari[oa]|cada dia|todos los dias|a diario)$/.test(t)) return 'diario';
  if (
    /^(?:semanal|cada semana|todas las semanas|(?:todos los|cada) (?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?))$/.test(
      t,
    ) ||
    // «los lunes» sin «todos»/«cada» (gaps9): en plural es cada semana.
    /^los (?:lunes|martes|miercoles|jueves|viernes|sabados|domingos)$/.test(t)
  )
    return 'semanal';
  if (
    /^(?:quincenal|cada (?:dos|2) semanas|cada (?:quince|15) dias|(?:una )?semana si,? (?:y )?(?:otra|semana) no)$/.test(
      t,
    )
  )
    return 'quincenal';
  if (/^(?:mensual|cada mes|todos los meses)$/.test(t)) return 'mensual';
  return null;
}

/** El siguiente día de una tarea que se repite. */
export function nextOccurrence(day: string, repeat: TaskRepeat): string {
  if (repeat === 'diario') return addDays(day, 1);
  if (repeat === 'semanal') return addDays(day, 7);
  if (repeat === 'quincenal') return addDays(day, 14);
  if (repeat === 'laborables') {
    let next = addDays(day, 1);
    while ([0, 6].includes(parseDay(next).getDay())) next = addDays(next, 1);
    return next;
  }
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(y ?? 1970, m ?? 1, 1, 12); // día 1 del mes siguiente
  const last = new Date(at.getFullYear(), at.getMonth() + 1, 0).getDate();
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(Math.min(d ?? 1, last))}`;
}

/** Lunes de la semana del día dado. */
export function weekStart(day: string): string {
  const dow = parseDay(day).getDay();
  return addDays(day, -((dow + 6) % 7));
}

/** «jueves 5» */
export function dayLabel(day: string): string {
  const at = parseDay(day);
  return `${WEEKDAY_LABEL[at.getDay()]} ${at.getDate()}`;
}

/** «la semana que viene», «la próxima semana», «para la semana siguiente». */
export function saysNextWeek(input: string): boolean {
  const t = fold(input)
    .trim()
    .replace(/^(?:para\s+)?(?:la\s+)?/, '');
  return /^(?:semana que viene|proxima semana|semana proxima|siguiente semana|semana siguiente)$/.test(
    t,
  );
}

/**
 * Convierte lo que dice el dueño en un día: «hoy», «mañana», «pasado mañana», «jueves»,
 * «el jueves que viene», «próximo lunes», «5/11», «2026-11-05». Un día de la semana sin
 * más es el próximo (hoy incluido). Devuelve null si no lo entiende.
 */
export function resolveDay(input: string, now: Date): string | null {
  const today = localDay(now);
  const said = fold(input).trim();
  // «esta mañana», «esta tarde», «esta noche» son hoy: antes, «esta mañana» quedaba
  // en «mañana» y la tarea se iba al día siguiente (gaps8).
  if (/^(?:para\s+)?esta\s+(?:manana|tarde|noche)$/.test(said)) return today;
  // «mañana por la tarde», «hoy por la noche»: la parte del día no cambia el día.
  const part = /^(.+?)\s+(?:por|a|de)\s+la\s+(?:manana|tarde|noche)$/.exec(said);
  if (part?.[1] && /^(?:hoy|manana|pasado manana)$/.test(part[1])) return resolveDay(part[1], now);
  const text = said.replace(/^(el|este|esta|para el|para)\s+/, '');
  // «2026-02-30» o «2026-13-01»: Date los pasa al mes siguiente sin avisar, y la tarea
  // quedaba guardada en un día que no existe y no salía en ninguna vista.
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return realDay(text) ? text : null;
  if (text === 'hoy') return today;
  if (text === 'manana') return addDays(today, 1);
  if (text === 'pasado manana') return addDays(today, 2);
  // «la semana que viene»: el lunes de esa semana; «el mes que viene»: su día 1 (gaps9).
  if (saysNextWeek(text)) return addDays(weekStart(today), 7);
  if (/^(?:mes que viene|proximo mes|mes proximo|siguiente mes|mes siguiente)$/.test(text)) {
    const first = new Date(now.getFullYear(), now.getMonth() + 1, 1, 12);
    return `${first.getFullYear()}-${pad(first.getMonth() + 1)}-01`;
  }
  const within = /^(?:dentro de|en)\s+(\w+)\s+(dias?|semanas?|mes(?:es)?)$/.exec(text);
  if (within) {
    const n = smallNumber(within[1] ?? '');
    if (!Number.isInteger(n) || n < 0 || n > 366) return null;
    if (within[2]?.startsWith('mes')) {
      // «dentro de un mes»: el mismo día N meses después (el 31 se queda en el último día).
      if (n > 24) return null;
      const at = new Date(now.getFullYear(), now.getMonth() + n, 1, 12);
      const last = new Date(at.getFullYear(), at.getMonth() + 1, 0).getDate();
      return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(Math.min(now.getDate(), last))}`;
    }
    return addDays(today, within[2]?.startsWith('semana') ? n * 7 : n);
  }
  if (/^(?:fin de semana|finde)$/.test(text)) {
    return now.getDay() === 0 ? today : addDays(today, (6 - now.getDay() + 7) % 7);
  }
  // «el finde que viene», «el próximo fin de semana»: el sábado de la semana que viene (gaps9).
  if (
    /^(?:(?:fin de semana|finde)\s+(?:que viene|proximo|siguiente)|(?:proximo|siguiente)\s+(?:fin de semana|finde))$/.test(
      text,
    )
  ) {
    return addDays(weekStart(today), 12);
  }
  // «jueves 12 (de noviembre)»: manda el número.
  const dated = text.replace(
    /^(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)\s+(?=\d)/,
    '',
  );
  if (dated !== text) return resolveDay(dated, now);
  const named = monthNameDay(text, now);
  if (named !== undefined) return named;
  // «15/11», «15-11-2026», «15.11.2026»: barra, guion o punto (el mismo en toda la fecha).
  const dm = /^(?:dia\s+)?(\d{1,2})(?:([/.-])(\d{1,2})(?:\2(\d{2,4}))?)?$/.exec(text);
  if (dm) {
    const d = Number(dm[1]);
    let m = dm[3] ? Number(dm[3]) : now.getMonth() + 1;
    let y = dm[4] ? Number(dm[4]) : now.getFullYear();
    if (y < 100) y += 2000;
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    let day = `${y}-${pad(m)}-${pad(d)}`;
    const real = (value: string) => localDay(parseDay(value)) === value;
    // «el 1/1» dicho en noviembre sin año: el que viene, como «el 1 de enero». Antes la
    // tarea quedaba en el 1 de enero que ya pasó. «29/2» sin año en un año que no es
    // bisiesto: el próximo 29 de febrero (antes se rechazaba).
    if (dm[3] && !dm[4]) {
      for (let i = 0; i < 8 && (day < today || !real(day)); i++) {
        y += 1;
        day = `${y}-${pad(m)}-${pad(d)}`;
      }
    }
    // «el 3» sin mes ni año ya pasado este mes: el del mes que viene. «el 31» en un mes
    // de 30 días: el próximo mes que lo tenga (antes se rechazaba).
    if (!dm[3]) {
      for (let i = 0; i < 12 && (day < today || !real(day)); i++) {
        m += 1;
        if (m > 12) {
          m = 1;
          y += 1;
        }
        day = `${y}-${pad(m)}-${pad(d)}`;
      }
    }
    if (!real(day)) return null;
    return day;
  }
  const next = /^(?:proximo\s+)?(\w+)(\s+que viene|\s+de la semana que viene)?$/.exec(text);
  if (next) {
    const target = WEEKDAYS.indexOf(next[1] ?? '');
    if (target === -1) return null;
    const nextWeek = text.startsWith('proximo') || Boolean(next[2]);
    if (nextWeek) return addDays(weekStart(today), 7 + ((target + 6) % 7));
    const delta = (target - now.getDay() + 7) % 7;
    return addDays(today, delta);
  }
  return null;
}

export function resolveStatus(input: string): TaskStatus | null {
  const t = fold(input);
  if (/^(hech[oa]s?|terminad[oa]|acabad[oa]|completad[oa]|lista?|done)$/.test(t)) return 'hecho';
  if (/^(en curso|empezad[oa]|haciendo(lo|la)?|en marcha|en ello)$/.test(t)) return 'en_curso';
  if (/^(pendiente|por hacer|sin hacer|abiert[oa])$/.test(t)) return 'pendiente';
  return null;
}

export function normaliseTime(input: string | undefined): string | undefined | null {
  if (input === undefined || input.trim() === '') return undefined;
  let t = fold(input)
    .replace(/^(?:a|sobre|hacia|para)\s+/, '')
    .replace(/^(?:las|la)\s+/, '');
  if (t === 'mediodia') return '12:00';
  if (t === 'medianoche') return '00:00';
  // «5 de la tarde», «9 de la noche», «5pm», «10 de la mañana».
  const period = /\s*(?:(?:de|por) la (manana|tarde|noche|madrugada)|([ap])\.?\s?m\.?)$/.exec(t);
  const pm = period ? period[1] === 'tarde' || period[1] === 'noche' || period[2] === 'p' : false;
  if (period) t = t.slice(0, period.index).trim();
  let extra = 0;
  t = t.replace(/\s+en punto$/, '');
  // «8 y media», «8 y diez», «8 y 15», «9 menos veinte», «9 y treinta y cinco»: before,
  // only media/cuarto were read and «a las 8 y diez» was refused (gaps8).
  const frac = new RegExp(`\\s+(?:y\\s+(${MINUTES_AFTER})|menos\\s+(${MINUTES_BEFORE}))$`).exec(t);
  if (frac) {
    const said = minuteSaid(frac[1] ?? frac[2] ?? '');
    if (frac[2] !== undefined ? !(said >= 1 && said <= 30) : !(said >= 0 && said <= 59))
      return null;
    extra = frac[2] !== undefined ? -said : said === 0 ? 60 : said;
    t = t.slice(0, frac.index);
  }
  const word = /^[a-z]+$/.test(t) ? smallNumber(t) : Number.NaN;
  if (!Number.isNaN(word)) t = String(word);
  const m = /^(\d{1,2})(?:[:.h](\d{2}))?h?$/.exec(t.replace(/\s/g, ''));
  if (!m) return null;
  let h = Number(m[1]);
  let min = Number(m[2] ?? '0');
  if (h > 23 || min > 59) return null;
  if (period && h > 12) return pm ? `${pad(h)}:${pad(min)}` : null;
  const night = period?.[1] === 'noche' || period?.[1] === 'madrugada';
  // «12 de la noche» / «12am» es medianoche; «la una de la noche» es la 1:00, no las 13:00.
  if (h === 12 && (night || period?.[2] === 'a')) h = 0;
  else if (pm && h < 12 && !(night && h <= 4)) h += 12;
  if (extra) {
    if (m[2]) return null;
    min = extra === 60 ? 0 : extra > 0 ? extra : 60 + extra;
    if (extra < 0) h = (h + 23) % 24;
  }
  return `${pad(h)}:${pad(min)}`;
}

const STOP = new Set(['lo', 'la', 'el', 'los', 'las', 'de', 'del', 'que', 'a', 'al', 'tarea']);

function words(text: string): string[] {
  return fold(text)
    .split(/[^a-z0-9ñ]+/)
    .filter((w) => w && !STOP.has(w));
}

export const chatScope = (scope: string): string => scope.split('#')[0] ?? scope;

/** Solo la petición de la cuenta principal o del panel puede sumar la otra.
 * El segundo ámbito no se acepta como argumento libre. */
export type ChatsPrincipales = { readonly owner: number; readonly cuenta: 'main' | 'dm' };

function porFecha(a: BoardTask, b: BoardTask): number {
  return (
    a.day.localeCompare(b.day) || (a.time ?? '99').localeCompare(b.time ?? '99') || a.id - b.id
  );
}

function semanaDe(all: BoardTask[], day: string, today: string) {
  const from = weekStart(day);
  const to = addDays(from, 6);
  return {
    from,
    to,
    tasks: all.filter((t) => t.day >= from && t.day <= to),
    overdue: all.filter((t) => t.day < from && t.day < today && t.status !== 'hecho'),
  };
}

export class TaskBoard {
  readonly file: string;
  readonly now: () => Date;

  constructor(file: string, now: () => Date = () => new Date()) {
    this.file = file;
    this.now = now;
  }

  #read(modo: LecturaTablero = 'normal'): BoardFile {
    if (!existsSync(this.file)) return { nextId: 1, tasks: [] };
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<BoardFile>;
      if (modo === 'solo-lectura' && !Array.isArray(raw.tasks)) {
        throw new Error('Tablero incompleto');
      }
      const tasks = Array.isArray(raw.tasks) ? raw.tasks : [];
      const maxId = tasks.reduce((m, t) => Math.max(m, Number(t.id) || 0), 0);
      // Una repetida sin hacer no se acumula atrasada: pasa a la próxima desde hoy.
      const today = this.today();
      for (const t of tasks) {
        const ag = t.agent as unknown;
        if (
          ag !== undefined &&
          !(
            ag &&
            typeof ag === 'object' &&
            AGENT_PHASES.includes((ag as AgentState).phase) &&
            typeof (ag as AgentState).at === 'string'
          )
        )
          delete t.agent;
        if (!t.repeat || !REPEAT_LABEL[t.repeat] || t.status === 'hecho') continue;
        for (let i = 0; t.day < today && i < 400; i++) t.day = nextOccurrence(t.day, t.repeat);
        delete t.lateNoticeDay;
      }
      return { nextId: Math.max(Number(raw.nextId) || 1, maxId + 1), tasks };
    } catch {
      if (modo === 'solo-lectura') throw new Error('Tablero no disponible');
      setAsideCorrupt(this.file);
      return { nextId: 1, tasks: [] };
    }
  }

  #write(data: BoardFile): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileReplacing(this.file, `${JSON.stringify(data, null, 1)}\n`);
  }

  today(): string {
    return localDay(this.now());
  }

  add(scope: string, title: string, day: string, time?: string, repeat?: TaskRepeat): BoardTask {
    const data = this.#read();
    const at = this.now().toISOString();
    const task: BoardTask = {
      id: data.nextId,
      scope: chatScope(scope),
      title: sliceSafe(title.trim(), 200),
      day,
      ...(time ? { time } : {}),
      ...(repeat ? { repeat } : {}),
      status: 'pendiente',
      createdAt: at,
      updatedAt: at,
    };
    data.nextId += 1;
    data.tasks.push(task);
    // Tope: se van primero las hechas más antiguas.
    while (data.tasks.length > MAX_TASKS) {
      const old = data.tasks.findIndex((t) => t.status === 'hecho');
      data.tasks.splice(old === -1 ? 0 : old, 1);
    }
    this.#write(data);
    return task;
  }

  all(scope?: string, modo: LecturaTablero = 'normal'): BoardTask[] {
    const tasks = this.#read(modo).tasks;
    const key = scope === undefined ? undefined : chatScope(scope);
    return tasks.filter((t) => key === undefined || t.scope === key).sort(porFecha);
  }

  /** Tareas de la semana (lunes a domingo) que contiene `day`, más las pendientes atrasadas. */
  week(
    scope: string | undefined,
    day = this.today(),
    modo: LecturaTablero = 'normal',
  ): { from: string; to: string; tasks: BoardTask[]; overdue: BoardTask[] } {
    return semanaDe(this.all(scope, modo), day, this.today());
  }

  /**
   * La vista de lectura del turno privado. Una sola instantánea; de la otra
   * lista no salen del tablero ni textos ni ids, solo cuántas quedan abiertas.
   * Las búsquedas y cambios siguen yendo al ámbito literal de cada chat.
   */
  vistaPrincipal({ owner, cuenta }: ChatsPrincipales, hoy: string, soloHoy: boolean) {
    if (!Number.isSafeInteger(owner) || owner < 1 || (cuenta !== 'main' && cuenta !== 'dm')) {
      throw new Error('Ámbito de tareas no válido');
    }
    const chat = `telegram:${cuenta}:${owner}`;
    const otro = `telegram:${cuenta === 'main' ? 'dm' : 'main'}:${owner}`;
    const filas = this.#read('solo-lectura').tasks;
    const propias = filas.filter((t) => t.scope === chat).sort(porFecha);
    const semana = semanaDe(propias, hoy, hoy);
    const fin = soloHoy ? hoy : semana.to;
    const n = { hoy: 0, semana: 0, anteriores: 0, atrasadas: 0, otras: 0 };
    for (const t of filas) {
      if ((t.scope !== chat && t.scope !== otro) || t.status === 'hecho') continue;
      if (
        typeof t.day !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(t.day) ||
        !realDay(t.day) ||
        (t.status !== 'pendiente' && t.status !== 'en_curso')
      ) {
        throw new Error('Tablero no disponible');
      }
      if (t.day > fin) continue;
      if (t.scope === otro) n.otras++;
      if (t.day === hoy) n.hoy++;
      if (t.day < hoy) n.atrasadas++;
      if (t.day < semana.from) n.anteriores++;
      else n.semana++;
    }
    return { semana, n };
  }

  /** Busca por número («3») o por palabras («lo del banco»). */
  find(scope: string, ref: string): BoardTask[] {
    const all = this.all(scope);
    const n = /^#?(\d+)$/.exec(ref.trim());
    if (n) return all.filter((t) => t.id === Number(n[1]));
    const want = words(ref);
    if (want.length === 0) return [];
    return all.filter((t) => {
      const have = words(t.title);
      return want.every((w) => have.some((h) => h.startsWith(w) || w.startsWith(h)));
    });
  }

  /**
   * Cambia el estado. Si una que se repite queda hecha, se apunta la siguiente (que
   * devuelve en `next`) y la hecha deja de repetirse.
   */
  setStatus(id: number, status: TaskStatus): (BoardTask & { next?: BoardTask }) | undefined {
    const done = this.#update(id, (t) => {
      t.status = status;
    });
    if (!done?.repeat || status !== 'hecho') return done;
    const repeat = done.repeat;
    this.#update(id, (t) => {
      delete t.repeat;
    });
    let day = nextOccurrence(done.day, repeat);
    while (day < this.today()) day = nextOccurrence(day, repeat);
    const next = this.add(done.scope, done.title, day, done.time, repeat);
    return { ...done, next };
  }

  setRepeat(id: number, repeat: TaskRepeat | undefined): BoardTask | undefined {
    return this.#update(id, (t) => {
      if (repeat) t.repeat = repeat;
      else delete t.repeat;
    });
  }

  rename(id: number, title: string): BoardTask | undefined {
    return this.#update(id, (t) => {
      t.title = sliceSafe(title.trim(), 200);
    });
  }

  /** Cambia el día (y la hora si viene; `null` le quita la hora). */
  move(id: number, day: string, time?: string | null): BoardTask | undefined {
    return this.#update(id, (t) => {
      t.day = day;
      if (time) t.time = time;
      else if (time === null) delete t.time;
      // Con fecha nueva puede volver a atrasarse, y entonces se avisa otra vez (una).
      delete t.lateNoticeDay;
    });
  }

  /** Apunta que el resumen de hoy ya dio el resultado o el fallo del agente de estas tareas. */
  noteAgentBriefed(ids: readonly number[], day = this.today()): void {
    if (ids.length === 0) return;
    const data = this.#read();
    let changed = false;
    for (const t of data.tasks) {
      if (ids.includes(t.id) && t.agent && !t.agent.briefedDay) {
        t.agent.briefedDay = day;
        changed = true;
      }
    }
    if (changed) this.#write(data);
  }

  /** Apunta que hoy se avisó de estas tareas atrasadas; las ya apuntadas no cambian. */
  noteLate(ids: readonly number[], day = this.today()): void {
    if (ids.length === 0) return;
    const data = this.#read();
    let changed = false;
    for (const t of data.tasks) {
      if (ids.includes(t.id) && !t.lateNoticeDay) {
        t.lateNoticeDay = day;
        changed = true;
      }
    }
    if (changed) this.#write(data);
  }

  /** Pasa la tarea al agente (en cola). Una hecha o inexistente no; una ya en marcha se queda como está. */
  toAgent(id: number): BoardTask | undefined {
    const data = this.#read();
    const t = data.tasks.find((x) => x.id === id);
    if (!t || t.status === 'hecho') return undefined;
    if (t.agent && (t.agent.phase === 'queued' || t.agent.phase === 'working')) return t;
    return this.#update(id, (x) => {
      x.agent = { phase: 'queued', at: this.now().toISOString() };
    });
  }

  /** La tarea más antigua en cola (y no hecha), de ese chat si se da. No cambia nada: una por tick. */
  nextForAgent(scope?: string): BoardTask | undefined {
    const key = scope === undefined ? undefined : chatScope(scope);
    return this.#read()
      .tasks.filter(
        (t) =>
          t.agent?.phase === 'queued' &&
          t.status !== 'hecho' &&
          (key === undefined || t.scope === key),
      )
      .sort((a, b) => (a.agent?.at ?? '').localeCompare(b.agent?.at ?? '') || a.id - b.id)[0];
  }

  /** `queued` → `working`; si no estaba en cola, nada (así dos ticks no cogen la misma). */
  agentClaim(id: number): BoardTask | undefined {
    return this.#agentStep(id, 'queued', 'working', () => ({}));
  }

  /** `working` → `needs_help` con la pregunta para el dueño. */
  agentAsk(id: number, question: string): BoardTask | undefined {
    return this.#agentStep(id, 'working', 'needs_help', () => ({
      question: sliceSafe(question.trim(), AGENT_TEXT_MAX),
    }));
  }

  /** `needs_help` → `queued`, con la respuesta del dueño para el siguiente intento. */
  agentAnswer(id: number, answer: string): BoardTask | undefined {
    return this.#agentStep(id, 'needs_help', 'queued', () => ({
      answer: sliceSafe(answer.trim(), AGENT_TEXT_MAX),
    }));
  }

  /** `working` → `done` con el resultado. No marca la tarea como hecha: eso lo decide el dueño. */
  agentDone(id: number, result: string): BoardTask | undefined {
    return this.#agentStep(id, 'working', 'done', () => ({
      result: sliceSafe(result.trim(), AGENT_TEXT_MAX),
    }));
  }

  /** `working` → `queued` otra vez (sin red, p. ej.); conserva la respuesta de Nico si la había. */
  agentRequeue(id: number): BoardTask | undefined {
    return this.#agentStep(id, 'working', 'queued', () => ({}));
  }

  /** `working` → `failed` con el motivo. */
  agentFail(id: number, error: string): BoardTask | undefined {
    return this.#agentStep(id, 'working', 'failed', () => ({
      error: sliceSafe(error.trim(), AGENT_TEXT_MAX),
    }));
  }

  /** Quita lo del agente, esté en la fase que esté. */
  agentCancel(id: number): BoardTask | undefined {
    return this.#update(id, (t) => {
      delete t.agent;
    });
  }

  #agentStep(
    id: number,
    from: AgentPhase,
    to: AgentPhase,
    extra: () => Partial<AgentState>,
  ): BoardTask | undefined {
    const data = this.#read();
    const task = data.tasks.find((t) => t.id === id);
    if (!task || task.agent?.phase !== from) return undefined;
    // Se conserva solo la respuesta pendiente al pasar a trabajar; el resto de campos se limpia.
    const keepAnswer = to === 'working' || (from === 'working' && to === 'queued');
    const keep = keepAnswer && task.agent.answer ? { answer: task.agent.answer } : {};
    task.agent = { phase: to, at: this.now().toISOString(), ...keep, ...extra() };
    task.updatedAt = this.now().toISOString();
    this.#write(data);
    return task;
  }

  remove(id: number): BoardTask | undefined {
    const data = this.#read();
    const i = data.tasks.findIndex((t) => t.id === id);
    if (i === -1) return undefined;
    const [gone] = data.tasks.splice(i, 1);
    this.#write(data);
    return gone;
  }

  #update(id: number, change: (t: BoardTask) => void): BoardTask | undefined {
    const data = this.#read();
    const task = data.tasks.find((t) => t.id === id);
    if (!task) return undefined;
    change(task);
    task.updatedAt = this.now().toISOString();
    this.#write(data);
    return task;
  }
}

/**
 * Para el resumen de la mañana: lo de hoy sin hacer y lo atrasado, como mucho `max`.
 * Una tarea atrasada sale el primer día que se ve atrasada (y ese mismo día si el resumen
 * se repite), no cada mañana: sigue en el tablero y en el panel, pero no se insiste.
 */
export interface BriefingTask {
  title: string;
  time?: string;
  late?: boolean;
  agent?: { phase: 'needs_help' | 'done' | 'failed'; text: string };
}

export function briefingTasks(
  board: Pick<TaskBoard, 'all' | 'today' | 'noteLate' | 'noteAgentBriefed'>,
  scope: string,
  max = 8,
): BriefingTask[] {
  const today = board.today();
  const all = board.all(scope);
  // Lo del agente que Nico debe ver: la pregunta sale cada mañana (le bloquea); el resultado o
  // el fallo, una vez (el mismo día se repite, como lo atrasado).
  type AgentItem = { t: BoardTask; phase: 'needs_help' | 'done' | 'failed'; text: string };
  const agentItems = all.flatMap((t): AgentItem[] => {
    const a = t.agent;
    if (!a || t.status === 'hecho') return [];
    if (a.phase === 'needs_help') return [{ t, phase: a.phase, text: a.question ?? '' }];
    if (a.phase === 'done' || a.phase === 'failed') {
      if (a.briefedDay && a.briefedDay !== today) return [];
      return [{ t, phase: a.phase, text: (a.phase === 'done' ? a.result : a.error) ?? '' }];
    }
    return [];
  });
  const agentIds = new Set(agentItems.map((x) => x.t.id));
  const picked = all
    .filter((t) => t.status !== 'hecho' && t.day <= today && !agentIds.has(t.id))
    .filter((t) => t.day === today || !t.lateNoticeDay || t.lateNoticeDay === today);
  const items: Array<BriefingTask & { id: number; day: string }> = [
    ...picked.map((t) => ({
      title: t.title,
      ...(t.day === today && t.time ? { time: t.time } : {}),
      ...(t.day < today ? { late: true } : {}),
      id: t.id,
      day: t.day,
    })),
    ...agentItems.map((x) => ({
      title: x.t.title,
      ...(x.t.day === today && x.t.time ? { time: x.t.time } : {}),
      ...(x.t.day < today ? { late: true } : {}),
      agent: { phase: x.phase, text: x.text },
      id: x.t.id,
      day: x.t.day,
    })),
  ]
    .sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id)
    .slice(0, max);
  board.noteLate(
    items.filter((i) => !i.agent && i.day < today).map((i) => i.id),
    today,
  );
  board.noteAgentBriefed(
    items.filter((i) => i.agent && i.agent.phase !== 'needs_help').map((i) => i.id),
    today,
  );
  return items.map(({ id: _id, day: _day, ...rest }) => rest);
}
