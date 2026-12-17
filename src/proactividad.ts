/**
 * Proactividad programada: briefings de mañana/tarde/noche configurables,
 * seguimiento tras una conversación con un hilo abierto y un feed personal
 * con prompt editable e ideas accionables.
 *
 * Hasta aquí solo existía el resumen de la mañana (briefing-daily.ts) y cada
 * carril proactivo decidía por su cuenta si escribía. Aquí todo lo que sale
 * sin que el dueño lo pida en ese momento pasa por UN árbitro
 * (`ArbitroProactividad`): horas de silencio del dueño, ritmo de avisos
 * (/avisos), separación mínima entre avisos y dedup por clave. La interfaz
 * del árbitro es la misma que la del árbitro global de avisos
 * (carril/prioridad/clave → reserva confirmar/liberar): en producción el
 * daemon enchufa ese árbitro global (src/arbitro-avisos.ts) y estos carriles
 * comparten presupuesto, cooldown, silencio y dedup con el resto.
 *
 * Reglas de ritmo, y por qué:
 * - Tarde, noche y feed nacen APAGADOS: se encienden con /briefings. El de la
 *   mañana sigue mandado por PA_BRIEFING como hasta ahora; /briefings solo
 *   puede mover su hora.
 * - Cada franja sale una vez por día natural, dentro de una ventana de 3 h
 *   desde su hora: si el daemon despierta tarde dentro de la ventana se
 *   recupera; pasada la ventana, ese día se salta (un «resumen de la tarde»
 *   a las 23:00 es ruido).
 * - Si el árbitro dice silencio/presupuesto/cooldown NO se marca como
 *   enviado: se reintenta en el siguiente tic dentro de la ventana. El
 *   silencio no es olvido, pero tampoco acumula: pasada la ventana, fuera.
 * - Un briefing/feed vacío no se manda y no gasta presupuesto (se libera la
 *   reserva), pero la franja queda marcada para no recomponer cada minuto.
 * - El seguimiento tras conversación solo nace de un hilo abierto explícito
 *   («luego lo vemos», «queda pendiente», una pregunta de decisión sin
 *   responder), una sola vez, y se cancela si el dueño vuelve a escribir
 *   antes de que venza: si ya retomó el tema, preguntar sobra.
 * - El feed ordena por el prompt del dueño (palabras que le importan) sobre
 *   lo que el agente ya sabe (temas, metas bloqueadas, seguimientos,
 *   precios). Sin modelo: determinista y testeable con reloj falso. Cada
 *   idea es accionable: «/feed haz N» la convierte en tarea de hoy.
 */
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { commandButton } from './channels/telegram-shared.js';
import { wallClock, zonedTime } from './datecontext.js';
import { inQuietHours, type QuietHours } from './ojo.js';
import type { RutinaPersonal } from './personal/rutina.js';
import { foldAccents, sliceSafe } from './text.js';

export type BriefingSlot = 'manana' | 'tarde' | 'noche';
export const BRIEFING_SLOTS: readonly BriefingSlot[] = ['manana', 'tarde', 'noche'];
export const SLOT_LABEL: Record<BriefingSlot, string> = {
  manana: 'mañana',
  tarde: 'tarde',
  noche: 'noche',
};
/** Ventana de recuperación de una franja desde su hora. */
export const SLOT_WINDOW_MS = 3 * 3_600_000;
/** Un seguimiento que venció hace más de esto ya no se pregunta. */
export const SEGUIMIENTO_MAX_AGE_MS = 3 * 24 * 3_600_000;

export interface SlotConfig {
  enabled: boolean;
  /** Hora local 0–23; null solo en mañana = la de PA_BRIEFING_HOUR. */
  hour: number | null;
  minute: number;
}

export interface ProactividadConfig {
  briefings: Record<BriefingSlot, SlotConfig>;
  seguimiento: { enabled: boolean; delayHours: number };
  feed: { enabled: boolean; hour: number; minute: number; prompt: string };
}

export const DEFAULT_FEED_PROMPT =
  'Lo que me importa hoy: mis temas, metas bloqueadas y pendientes que vencen, en ideas concretas que pueda hacer.';

export function defaultProactividadConfig(): ProactividadConfig {
  return {
    briefings: {
      manana: { enabled: true, hour: null, minute: 0 },
      tarde: { enabled: false, hour: 15, minute: 0 },
      noche: { enabled: false, hour: 21, minute: 0 },
    },
    seguimiento: { enabled: true, delayHours: 24 },
    feed: { enabled: false, hour: 18, minute: 0, prompt: DEFAULT_FEED_PROMPT },
  };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? Math.trunc(value) : Number.NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Config guardada (posiblemente vieja o tocada a mano) → config válida. */
export function sanitizeConfig(raw: unknown): ProactividadConfig {
  const base = defaultProactividadConfig();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<ProactividadConfig>;
  for (const slot of BRIEFING_SLOTS) {
    const s = r.briefings?.[slot];
    if (!s) continue;
    base.briefings[slot] = {
      enabled: typeof s.enabled === 'boolean' ? s.enabled : base.briefings[slot].enabled,
      hour:
        s.hour === null && slot === 'manana'
          ? null
          : clampInt(s.hour, 0, 23, base.briefings[slot].hour ?? 8),
      minute: clampInt(s.minute, 0, 59, 0),
    };
  }
  if (r.seguimiento) {
    base.seguimiento = {
      enabled:
        typeof r.seguimiento.enabled === 'boolean'
          ? r.seguimiento.enabled
          : base.seguimiento.enabled,
      delayHours: clampInt(r.seguimiento.delayHours, 1, 24 * 7, base.seguimiento.delayHours),
    };
  }
  if (r.feed) {
    base.feed = {
      enabled: typeof r.feed.enabled === 'boolean' ? r.feed.enabled : base.feed.enabled,
      hour: clampInt(r.feed.hour, 0, 23, base.feed.hour),
      minute: clampInt(r.feed.minute, 0, 59, 0),
      prompt:
        typeof r.feed.prompt === 'string' && r.feed.prompt.trim()
          ? sliceSafe(r.feed.prompt.trim(), 500)
          : base.feed.prompt,
    };
  }
  return base;
}

// ---------------------------------------------------------------------------
// Árbitro de avisos y silencio
// ---------------------------------------------------------------------------

export type PrioridadProactiva = 'critica' | 'alta' | 'normal' | 'baja';
export type MotivoRechazo =
  | 'duplicado'
  | 'silencio'
  | 'foco'
  | 'descartes'
  | 'presupuesto'
  | 'cooldown'
  // El árbitro global de avisos (arbitro-avisos.ts) también rechaza por la
  // entrevista consentida; sin este motivo, cli.ts no tipaba al inyectarlo.
  | 'proactividad';

export interface ReservaProactiva {
  confirmar(): void;
  liberar(): void;
}
export type DecisionProactiva =
  | { permitido: true; reserva: ReservaProactiva }
  | { permitido: false; motivo: MotivoRechazo; enCurso?: true };

export interface IntentoProactivo {
  carril: string;
  prioridad: PrioridadProactiva;
  clave?: string;
}

/** Lo que el runner necesita del árbitro; el global de avisos cumple esto. */
export interface ArbitroProactividad {
  intentar(intento: IntentoProactivo): DecisionProactiva;
  /** Rutina/anti-spam personal del árbitro global, si lo hay (comandos). */
  personal?: RutinaPersonal;
}

const DAY_MS = 24 * 3_600_000;
const DEDUP_MS = 7 * DAY_MS;

/**
 * Árbitro equivalente para tests y para quien use el runner sin el daemon:
 * silencio del dueño (owner-quiet vía `quiet`), presupuesto y cooldown del
 * ritmo /avisos, dedup 7 días por clave hasheada (nunca se guarda el texto).
 * `alta` (briefings) se salta el cooldown y puede usar todo el presupuesto;
 * `normal`/`baja` (feed, seguimiento) dejan el último hueco para un briefing.
 * En producción manda el árbitro global, no este.
 */
export function crearArbitroProactividad(deps: {
  db: DatabaseSync;
  now: () => number;
  quiet: () => QuietHours;
  timeZone: () => string;
  limits: () => { noticesPerDay: number; cooldownMs: number };
}): ArbitroProactividad {
  const { db } = deps;
  db.exec(`CREATE TABLE IF NOT EXISTS proactividad_avisos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    clave TEXT, carril TEXT NOT NULL, prioridad TEXT NOT NULL,
    estado TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS proactividad_avisos_at ON proactividad_avisos(at);`);
  return {
    intentar(intento) {
      const now = deps.now();
      // Mismo plazo que las reservas del árbitro global tras un reinicio.
      db.prepare("DELETE FROM proactividad_avisos WHERE estado='reservado' AND at <= ?").run(
        now - 10 * 60_000,
      );
      db.prepare('DELETE FROM proactividad_avisos WHERE at < ?').run(now - DEDUP_MS);
      const clave = intento.clave
        ? createHash('sha256').update(intento.clave).digest('hex').slice(0, 32)
        : null;
      if (clave) {
        const dup = db
          .prepare('SELECT estado FROM proactividad_avisos WHERE clave = ? LIMIT 1')
          .get(clave) as { estado: string } | undefined;
        if (dup?.estado === 'reservado')
          return { permitido: false, motivo: 'duplicado', enCurso: true };
        if (dup) return { permitido: false, motivo: 'duplicado' };
      }
      if (intento.prioridad !== 'critica') {
        if (inQuietHours(now, deps.quiet(), deps.timeZone()))
          return { permitido: false, motivo: 'silencio' };
        const limits = deps.limits();
        const usados = (
          db
            .prepare(
              "SELECT count(*) AS n FROM proactividad_avisos WHERE at >= ? AND prioridad <> 'critica'",
            )
            .get(now - DAY_MS) as { n: number }
        ).n;
        const tope =
          intento.prioridad === 'alta'
            ? limits.noticesPerDay
            : Math.max(0, limits.noticesPerDay - 1);
        if (usados >= tope) return { permitido: false, motivo: 'presupuesto' };
        if (intento.prioridad !== 'alta') {
          const ultimo = (
            db
              .prepare("SELECT max(at) AS at FROM proactividad_avisos WHERE prioridad <> 'critica'")
              .get() as { at: number | null }
          ).at;
          if (ultimo !== null && now - ultimo < limits.cooldownMs)
            return { permitido: false, motivo: 'cooldown' };
        }
      }
      const info = db
        .prepare(
          "INSERT INTO proactividad_avisos(clave,carril,prioridad,estado,at) VALUES (?,?,?,'reservado',?)",
        )
        .run(clave, intento.carril, intento.prioridad, now);
      const id = Number(info.lastInsertRowid);
      let cerrada = false;
      return {
        permitido: true,
        reserva: {
          confirmar: () => {
            if (cerrada) return;
            cerrada = true;
            db.prepare("UPDATE proactividad_avisos SET estado='confirmado' WHERE id=?").run(id);
          },
          liberar: () => {
            if (cerrada) return;
            cerrada = true;
            db.prepare('DELETE FROM proactividad_avisos WHERE id=?').run(id);
          },
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Almacén: config, marcas de envío, seguimientos e ideas del feed
// ---------------------------------------------------------------------------

export interface Seguimiento {
  id: number;
  subject: string;
  createdAt: number;
  dueAt: number;
  status: 'pending' | 'sent' | 'cancelled' | 'expired';
}

export interface FeedIdea {
  id: number;
  title: string;
  detail: string;
  action: 'tarea' | 'leer' | 'decidir';
  url?: string;
  status: 'pending' | 'done' | 'dismissed';
}

export class ProactividadStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS proactividad_config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS proactividad_estado (key TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS proactividad_seguimientos (
      id INTEGER PRIMARY KEY AUTOINCREMENT, subject TEXT NOT NULL,
      created_at INTEGER NOT NULL, due_at INTEGER NOT NULL, status TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS proactividad_ideas (
      id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, title TEXT NOT NULL,
      detail TEXT NOT NULL, action TEXT NOT NULL, url TEXT, status TEXT NOT NULL,
      created_at INTEGER NOT NULL);`);
  }

  config(): ProactividadConfig {
    const row = this.#db
      .prepare("SELECT value FROM proactividad_config WHERE key = 'config'")
      .get() as { value: string } | undefined;
    if (!row) return defaultProactividadConfig();
    try {
      return sanitizeConfig(JSON.parse(row.value));
    } catch {
      return defaultProactividadConfig();
    }
  }

  saveConfig(config: ProactividadConfig): ProactividadConfig {
    const clean = sanitizeConfig(config);
    this.#db
      .prepare(
        "INSERT INTO proactividad_config(key,value) VALUES ('config',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(JSON.stringify(clean));
    return clean;
  }

  lastSent(key: string): number {
    const row = this.#db.prepare('SELECT at FROM proactividad_estado WHERE key = ?').get(key) as
      | { at: number }
      | undefined;
    return row?.at ?? 0;
  }

  markSent(key: string, at: number): void {
    this.#db
      .prepare(
        'INSERT INTO proactividad_estado(key,at) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET at=excluded.at',
      )
      .run(key, at);
  }

  /** Apunta un hilo abierto; si ya hay uno pendiente con el mismo asunto, no duplica. */
  addSeguimiento(subject: string, createdAt: number, dueAt: number): Seguimiento | null {
    const clean = cleanSubject(subject);
    if (!clean) return null;
    const dup = this.#db
      .prepare(
        "SELECT id FROM proactividad_seguimientos WHERE status='pending' AND subject = ? LIMIT 1",
      )
      .get(clean);
    if (dup) return null;
    const info = this.#db
      .prepare(
        "INSERT INTO proactividad_seguimientos(subject,created_at,due_at,status) VALUES (?,?,?,'pending')",
      )
      .run(clean, createdAt, dueAt);
    return {
      id: Number(info.lastInsertRowid),
      subject: clean,
      createdAt,
      dueAt,
      status: 'pending',
    };
  }

  dueSeguimiento(now: number): Seguimiento | null {
    // Lo demasiado viejo se caduca en silencio: sacarlo ahora sería raro.
    this.#db
      .prepare(
        "UPDATE proactividad_seguimientos SET status='expired' WHERE status='pending' AND due_at < ?",
      )
      .run(now - SEGUIMIENTO_MAX_AGE_MS);
    const row = this.#db
      .prepare(
        "SELECT * FROM proactividad_seguimientos WHERE status='pending' AND due_at <= ? ORDER BY due_at ASC LIMIT 1",
      )
      .get(now) as
      | { id: number; subject: string; created_at: number; due_at: number; status: string }
      | undefined;
    return row
      ? {
          id: row.id,
          subject: row.subject,
          createdAt: row.created_at,
          dueAt: row.due_at,
          status: 'pending',
        }
      : null;
  }

  setSeguimientoStatus(id: number, status: Seguimiento['status']): void {
    this.#db
      .prepare('UPDATE proactividad_seguimientos SET status = ? WHERE id = ?')
      .run(status, id);
  }

  /** El dueño volvió a escribir: los hilos pendientes ya no necesitan pregunta. */
  cancelPendingSeguimientos(): number {
    const info = this.#db
      .prepare("UPDATE proactividad_seguimientos SET status='cancelled' WHERE status='pending'")
      .run();
    return Number(info.changes);
  }

  saveIdeas(day: string, ideas: Array<Omit<FeedIdea, 'id' | 'status'>>, at: number): FeedIdea[] {
    const out: FeedIdea[] = [];
    for (const idea of ideas) {
      const info = this.#db
        .prepare(
          "INSERT INTO proactividad_ideas(day,title,detail,action,url,status,created_at) VALUES (?,?,?,?,?,'pending',?)",
        )
        .run(day, idea.title, idea.detail, idea.action, idea.url ?? null, at);
      out.push({ ...idea, id: Number(info.lastInsertRowid), status: 'pending' });
    }
    // Solo se recuerdan las ideas de los últimos 7 días.
    this.#db.prepare('DELETE FROM proactividad_ideas WHERE created_at < ?').run(at - 7 * DAY_MS);
    return out;
  }

  idea(id: number): FeedIdea | null {
    const row = this.#db.prepare('SELECT * FROM proactividad_ideas WHERE id = ?').get(id) as
      | {
          id: number;
          title: string;
          detail: string;
          action: string;
          url: string | null;
          status: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      detail: row.detail,
      action: row.action === 'leer' || row.action === 'decidir' ? row.action : 'tarea',
      ...(row.url ? { url: row.url } : {}),
      status: row.status === 'done' || row.status === 'dismissed' ? row.status : 'pending',
    };
  }

  setIdeaStatus(id: number, status: FeedIdea['status']): void {
    this.#db.prepare('UPDATE proactividad_ideas SET status = ? WHERE id = ?').run(status, id);
  }
}

/** Asunto corto y sin datos que no deben persistir (enlaces, correos, números largos). */
export function cleanSubject(text: string): string {
  const clean = text
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '')
    .replace(/\b\d[\d .-]{6,}\d\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?¡¿]+$/u, '');
  return clean.length > 90 ? `${sliceSafe(clean, 89).trimEnd()}…` : clean;
}

// ---------------------------------------------------------------------------
// ¿Toca esta franja? (reloj inyectado; zona del dueño)
// ---------------------------------------------------------------------------

export function dayKey(at: number, timeZone: string): string {
  const w = wallClock(new Date(at), timeZone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${w.year}-${pad(w.month)}-${pad(w.day)}`;
}

export type SlotDue = 'due' | 'not-yet' | 'already' | 'too-late' | 'disabled';

/**
 * Una franja toca si está encendida, ya pasó su hora local de hoy, no se
 * envió hoy y sigue dentro de la ventana de recuperación. Un último envío
 * fechado en el futuro (reloj corregido) no bloquea, igual que en el
 * briefing de la mañana.
 */
export function slotDue(
  slot: { enabled: boolean; hour: number; minute: number },
  lastSentMs: number,
  now: number,
  timeZone: string,
): SlotDue {
  if (!slot.enabled) return 'disabled';
  if (!Number.isFinite(now)) return 'not-yet';
  const w = wallClock(new Date(now), timeZone);
  const start = zonedTime(w.year, w.month, w.day, slot.hour, slot.minute, timeZone);
  if (now < start) return 'not-yet';
  if (lastSentMs > 0 && lastSentMs <= now && dayKey(lastSentMs, timeZone) === dayKey(now, timeZone))
    return 'already';
  if (now - start > SLOT_WINDOW_MS) return 'too-late';
  return 'due';
}

// ---------------------------------------------------------------------------
// Seguimiento tras conversación: detectar el hilo abierto
// ---------------------------------------------------------------------------

const DEFERRAL =
  /\b(luego|despues|manana|esta tarde|esta noche|al volver|cuando puedas)\b[^.!?]{0,60}\b(lo vemos|lo miramos|lo hablamos|lo decidimos|te digo|lo revisamos|seguimos)\b|\bqueda pendiente\b|\bpreguntame (luego|despues|manana)\b|\bno lo olvides\b|\brecuerdame que lo\b/;
const DECISION_QUESTION =
  /\b(quieres que|prefieres|lo dejamos|te lo preparo|lo hago|te lo apunto|seguimos con)\b[^?]*\?\s*$/;

/**
 * El hilo abierto que dejó una conversación, o null. Solo señales explícitas:
 * el dueño aplaza algo («luego lo vemos») o la respuesta terminó en una
 * pregunta de decisión que quedó sin responder. Un «gracias» o una respuesta
 * cerrada no genera seguimiento: preguntar por todo es spam.
 */
export function extractOpenLoop(ownerText: string, assistantText: string): string | null {
  const owner = foldAccents(ownerText ?? '');
  if (DEFERRAL.test(owner)) return cleanSubject(ownerText) || null;
  const assistant = (assistantText ?? '').trim();
  if (assistant && DECISION_QUESTION.test(foldAccents(assistant))) {
    const question = assistant.split('\n').filter(Boolean).at(-1) ?? assistant;
    return cleanSubject(question) || null;
  }
  return null;
}

export function seguimientoLine(subject: string): string {
  return `Quedó pendiente lo de «${subject}». ¿Lo retomamos ahora o lo dejo apuntado para otro momento?`;
}

// ---------------------------------------------------------------------------
// Feed personal: prompt editable → ideas accionables
// ---------------------------------------------------------------------------

export interface FeedSources {
  temas?: Array<{ tema: string; titulo: string; fuente?: string; url: string; resumen?: string }>;
  goals?: Array<{ title: string; status: 'active' | 'blocked'; next?: string }>;
  followups?: Array<{ subject: string; due?: string }>;
  tasks?: Array<{ title: string; late?: boolean }>;
  watches?: Array<{ label: string; hit?: boolean }>;
}

const STOPWORDS = new Set(
  'para con los las una uno que del por hoy quiero me importa sobre como mas mis tu tus esto eso hay ser estar'.split(
    ' ',
  ),
);

function promptWords(prompt: string): string[] {
  return [...new Set(foldAccents(prompt).split(/[^a-z0-9ñ]+/))]
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w))
    .slice(0, 24);
}

function overlap(words: readonly string[], text: string): number {
  const hay = foldAccents(text);
  return words.filter((w) => hay.includes(w)).length;
}

export interface FeedEdition {
  /** Confirmar únicamente las noticias incluidas en esta edición, nunca las de otro tic. */
  onDelivered?: () => void;
  text: string;
  ideas: Array<Omit<FeedIdea, 'id' | 'status'>>;
  empty: boolean;
}

/**
 * Compone una edición del feed: candidatos de lo que el agente ya sabe,
 * puntuados por solape con el prompt del dueño (lo bloqueado/vencido parte
 * con ventaja: es lo accionable). Máximo 5 ideas, sin duplicar título.
 */
export function buildFeed(prompt: string, sources: FeedSources): FeedEdition {
  const words = promptWords(prompt);
  const candidates: Array<{ idea: Omit<FeedIdea, 'id' | 'status'>; score: number }> = [];
  for (const g of sources.goals ?? []) {
    if (g.status !== 'blocked' && !g.next) continue;
    candidates.push({
      idea: {
        title: g.status === 'blocked' ? `Desbloquear: ${g.title}` : `Avanzar: ${g.title}`,
        detail: g.next ? `Siguiente paso: ${g.next}` : 'Necesita una decisión tuya.',
        action: g.status === 'blocked' ? 'decidir' : 'tarea',
      },
      score: (g.status === 'blocked' ? 6 : 2) + overlap(words, `${g.title} ${g.next ?? ''}`) * 2,
    });
  }
  for (const f of sources.followups ?? []) {
    candidates.push({
      idea: {
        title: `Cerrar seguimiento: ${f.subject}`,
        detail: f.due ? `Vence ${f.due}.` : 'Pendiente de cerrar.',
        action: 'tarea',
      },
      score: 5 + overlap(words, f.subject) * 2,
    });
  }
  for (const t of sources.tasks ?? []) {
    if (!t.late) continue;
    candidates.push({
      idea: { title: `Tarea atrasada: ${t.title}`, detail: 'Sigue sin hacer.', action: 'tarea' },
      score: 4 + overlap(words, t.title) * 2,
    });
  }
  for (const w of sources.watches ?? []) {
    if (!w.hit) continue;
    candidates.push({
      idea: {
        title: `Precio alcanzado: ${w.label}`,
        detail: 'Está en o bajo tu objetivo.',
        action: 'decidir',
      },
      score: 5 + overlap(words, w.label) * 2,
    });
  }
  for (const c of sources.temas ?? []) {
    candidates.push({
      idea: {
        title: `${c.tema}: ${c.titulo}`,
        detail: c.resumen ?? (c.fuente ? `Fuente: ${c.fuente}` : 'Titular de tus temas.'),
        action: 'leer',
        url: c.url,
      },
      score: 1 + overlap(words, `${c.tema} ${c.titulo} ${c.resumen ?? ''}`) * 2,
    });
  }
  const seen = new Set<string>();
  const ideas = candidates
    .sort((a, b) => b.score - a.score)
    .filter((c) => {
      const key = foldAccents(c.idea.title);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 5)
    .map((c) => ({
      ...c.idea,
      title: sliceSafe(c.idea.title.replace(/\s+/g, ' ').trim(), 140),
      detail: sliceSafe(c.idea.detail.replace(/\s+/g, ' ').trim(), 180),
    }));
  if (ideas.length === 0)
    return {
      text: 'Tu feed: hoy no hay nada que merezca una idea. Cuando haya temas, metas bloqueadas o pendientes, saldrán aquí.',
      ideas,
      empty: true,
    };
  const lines = ['📰 Tu feed', `Según tu prompt: «${sliceSafe(prompt.trim(), 160)}»`, ''];
  ideas.forEach((idea, i) => {
    lines.push(`${i + 1}. ${idea.title}`, `   ${idea.detail}`);
  });
  lines.push(
    '',
    'Toca «Haz la N» y te la apunto como tarea de hoy, o dime «/feed prompt …» para cambiar qué busco.',
  );
  return { text: lines.join('\n'), ideas, empty: false };
}

/** Botones de una edición ya guardada: hacer/descartar por id + enlaces. */
export function feedButtons(ideas: readonly FeedIdea[]): Array<{ label: string; action: string }> {
  const buttons: Array<{ label: string; action: string }> = [];
  ideas.forEach((idea, i) => {
    const haz = commandButton(`✅ Haz la ${i + 1}`, 'feed', String(idea.id), 'haz');
    if (haz) buttons.push(haz);
    if (idea.url) buttons.push({ label: `🔗 ${i + 1}`, action: `url:${idea.url}` });
  });
  return buttons;
}

// ---------------------------------------------------------------------------
// Comandos: /briefings y /feed (parseo puro, testeable)
// ---------------------------------------------------------------------------

function hhmm(hour: number | null, minute: number): string {
  if (hour === null) return 'la hora de PA_BRIEFING_HOUR';
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function proactividadText(config: ProactividadConfig): string {
  const slot = (id: BriefingSlot) => {
    const s = config.briefings[id];
    return `- ${SLOT_LABEL[id]}: ${s.enabled ? `a las ${hhmm(s.hour, s.minute)}` : 'apagado'}`;
  };
  return [
    'Briefings y proactividad:',
    slot('manana'),
    slot('tarde'),
    slot('noche'),
    `- seguimiento tras conversación: ${
      config.seguimiento.enabled ? `sí, a las ${config.seguimiento.delayHours} h` : 'apagado'
    }`,
    `- feed: ${config.feed.enabled ? `a las ${hhmm(config.feed.hour, config.feed.minute)}` : 'apagado (míralo con /feed)'}`,
    'Todo respeta tus horas de silencio y el ritmo de /avisos.',
    'Cambios: «/briefings tarde 15:30», «/briefings noche on|off», «/briefings seguimiento 12h|off», «/briefings feed 18:00 on».',
  ].join('\n');
}

const ON = new Set(['on', 'si', 'sí', 'activado', 'activo', '1']);
const OFF = new Set(['off', 'no', 'apagado', '0']);
const TIME = /^(\d{1,2})(?:[:.h](\d{2})?)?$/;

function parseTime(raw: string): { hour: number; minute: number } | null {
  const m = TIME.exec(raw.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

/** Aplica «/briefings …» sobre la config; devuelve la nueva o un error en llano. */
export function applyBriefingsCommand(
  args: string,
  config: ProactividadConfig,
): { config: ProactividadConfig } | { error: string } {
  const parts = foldAccents(args.trim()).split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { config };
  const next = sanitizeConfig(JSON.parse(JSON.stringify(config)) as unknown);
  const [what, ...rest] = parts as [string, ...string[]];
  const slot = (Object.keys(SLOT_LABEL) as BriefingSlot[]).find(
    (id) => foldAccents(SLOT_LABEL[id]) === what || id === what,
  );
  const applyTimeAndSwitch = (target: {
    enabled: boolean;
    hour: number | null;
    minute: number;
  }): string | null => {
    for (const token of rest) {
      if (ON.has(token)) target.enabled = true;
      else if (OFF.has(token)) target.enabled = false;
      else {
        const time = parseTime(token);
        if (!time) return `«${token}» no es una hora (prueba 15:30) ni on/off.`;
        target.hour = time.hour;
        target.minute = time.minute;
        target.enabled = true;
      }
    }
    return null;
  };
  if (slot) {
    const error = applyTimeAndSwitch(next.briefings[slot]);
    return error ? { error } : { config: next };
  }
  if (what === 'feed') {
    const error = applyTimeAndSwitch(next.feed);
    return error ? { error } : { config: next };
  }
  if (what === 'seguimiento') {
    for (const token of rest) {
      if (ON.has(token)) next.seguimiento.enabled = true;
      else if (OFF.has(token)) next.seguimiento.enabled = false;
      else {
        const m = /^(\d{1,3})h?$/.exec(token);
        if (!m) return { error: `«${token}» no vale: prueba «12h», «on» u «off».` };
        next.seguimiento.delayHours = clampInt(Number(m[1]), 1, 24 * 7, 24);
        next.seguimiento.enabled = true;
      }
    }
    return { config: next };
  }
  return {
    error:
      'No te he pillado. Prueba «/briefings tarde 15:30», «/briefings noche off», «/briefings seguimiento 12h» o «/briefings feed 18:00 on».',
  };
}

export type FeedCommand =
  | { kind: 'ver' }
  | { kind: 'prompt-ver' }
  | { kind: 'prompt-set'; prompt: string }
  | { kind: 'haz'; id: number }
  | { kind: 'descarta'; id: number }
  | { kind: 'error'; error: string };

export function parseFeedCommand(args: string): FeedCommand {
  const raw = args.trim();
  if (!raw) return { kind: 'ver' };
  const prompt = /^prompt(?:\s+([\s\S]+))?$/i.exec(raw);
  if (prompt) {
    const text = (prompt[1] ?? '').trim();
    return text ? { kind: 'prompt-set', prompt: sliceSafe(text, 500) } : { kind: 'prompt-ver' };
  }
  const action = /^(haz|descarta)\s+(\d{1,9})$/i.exec(raw);
  if (action)
    return {
      kind: (action[1] ?? '').toLowerCase() === 'haz' ? 'haz' : 'descarta',
      id: Number(action[2]),
    };
  return {
    error:
      'No te he pillado. «/feed» lo enseña, «/feed prompt …» cambia qué busco y «/feed haz N» convierte una idea en tarea.',
    kind: 'error',
  };
}

// ---------------------------------------------------------------------------
// Runner: un tic del daemon, reloj inyectado
// ---------------------------------------------------------------------------

export interface ProactividadDeps {
  store: ProactividadStore;
  now: () => number;
  timeZone: () => string;
  /** Chat del DM del dueño verificado, o null (sin dueño no sale nada). */
  owner: () => string | null;
  /** false: fallo; null: entrega incierta, no repetir a ciegas. */
  send: (
    chatId: string,
    text: string,
    buttons?: Array<{ label: string; action: string }>,
  ) => Promise<boolean | null>;
  arbitro: ArbitroProactividad;
  /** Compone el briefing de una franja (tarde/noche) con las fuentes del daemon. */
  composeBriefing: (slot: BriefingSlot) => Promise<{
    text: string;
    empty: boolean;
    buttons?: Array<{ label: string; action: string }>;
  }>;
  /** Compone la edición del feed con el prompt vigente. */
  composeFeed: () => Promise<FeedEdition>;
  warn?: (msg: string, meta?: Record<string, unknown>) => void;
}

export type ProactividadOutcome =
  | {
      lane: string;
      status: 'sent' | 'skipped-empty' | 'stale' | 'send-failed' | 'send-unconfirmed';
    }
  | { lane: string; status: 'blocked'; motivo: MotivoRechazo };

export class ProactividadRunner {
  readonly #deps: ProactividadDeps;
  #busy = false;

  constructor(deps: ProactividadDeps) {
    this.#deps = deps;
  }

  /** El dueño escribió: cancela seguimientos pendientes (ya retomó el tema). */
  ownerWrote(): void {
    this.#deps.store.cancelPendingSeguimientos();
  }

  /** Fin de un turno con el dueño: apunta el hilo abierto si lo hay. */
  noteConversation(ownerText: string, assistantText: string): Seguimiento | null {
    const config = this.#deps.store.config();
    if (!config.seguimiento.enabled) return null;
    const subject = extractOpenLoop(ownerText, assistantText);
    if (!subject) return null;
    const now = this.#deps.now();
    return this.#deps.store.addSeguimiento(
      subject,
      now,
      now + config.seguimiento.delayHours * 3_600_000,
    );
  }

  /**
   * Un tic: como mucho UN mensaje proactivo (briefings primero, luego
   * seguimiento, luego feed); el árbitro además impone silencio, presupuesto
   * y cooldown entre carriles. Nunca lanza.
   */
  async tick(): Promise<ProactividadOutcome[]> {
    if (this.#busy) return [];
    const owner = this.#deps.owner();
    if (!owner) return [];
    this.#busy = true;
    try {
      for (const lane of ['briefing-tarde', 'briefing-noche', 'seguimiento', 'feed'] as const) {
        const outcome = await this.#lane(lane, owner).catch((err: unknown) => {
          this.#deps.warn?.('proactividad: carril falló', { lane, err: String(err) });
          return null;
        });
        if (outcome) return [outcome];
      }
      return [];
    } finally {
      this.#busy = false;
    }
  }

  async #lane(
    lane: 'briefing-tarde' | 'briefing-noche' | 'seguimiento' | 'feed',
    owner: string,
  ): Promise<ProactividadOutcome | null> {
    const d = this.#deps;
    const now = d.now();
    const tz = d.timeZone();
    const config = d.store.config();
    type Franja = SlotConfig & { prompt?: string };
    const vigenteFranja = (antes: Franja, leer: (c: ProactividadConfig) => Franja) => {
      const actual = d.now();
      if (!Number.isFinite(actual) || d.timeZone() !== tz || dayKey(actual, tz) !== dayKey(now, tz))
        return false;
      const nueva = leer(d.store.config());
      return (
        nueva.hour === antes.hour &&
        nueva.minute === antes.minute &&
        nueva.prompt === antes.prompt &&
        slotDue({ ...nueva, hour: nueva.hour ?? 15 }, d.store.lastSent(lane), actual, tz) === 'due'
      );
    };

    if (lane === 'briefing-tarde' || lane === 'briefing-noche') {
      const slot: BriefingSlot = lane === 'briefing-tarde' ? 'tarde' : 'noche';
      const cfg = config.briefings[slot];
      const due = slotDue(
        { enabled: cfg.enabled, hour: cfg.hour ?? 15, minute: cfg.minute },
        d.store.lastSent(lane),
        now,
        tz,
      );
      if (due === 'too-late') d.store.markSent(lane, now);
      if (due !== 'due') return null;
      return this.#deliver(owner, {
        lane,
        prioridad: 'alta',
        clave: `briefing:${slot}:${dayKey(now, tz)}`,
        vigente: () => vigenteFranja(cfg, (c) => c.briefings[slot]),
        compose: async () => {
          const composed = await d.composeBriefing(slot);
          return {
            ...composed,
            text: `Resumen de la ${SLOT_LABEL[slot]}\n\n${composed.text}`,
          };
        },
        onSettled: () => d.store.markSent(lane, now),
      });
    }

    if (lane === 'seguimiento') {
      if (!config.seguimiento.enabled) return null;
      const pending = d.store.dueSeguimiento(now);
      if (!pending) return null;
      return this.#deliver(owner, {
        lane,
        prioridad: 'normal',
        clave: `seguimiento:${pending.id}`,
        vigente: () =>
          d.store.config().seguimiento.enabled &&
          d.store.dueSeguimiento(d.now())?.id === pending.id,
        compose: async () => ({ text: seguimientoLine(pending.subject), empty: false }),
        onSettled: () => d.store.setSeguimientoStatus(pending.id, 'sent'),
      });
    }

    const due = slotDue(config.feed, d.store.lastSent('feed'), now, tz);
    if (due === 'too-late') d.store.markSent('feed', now);
    if (due !== 'due') return null;
    return this.#deliver(owner, {
      lane,
      prioridad: 'normal',
      clave: `feed:${dayKey(now, tz)}`,
      vigente: () => vigenteFranja(config.feed, (c) => c.feed),
      compose: async () => {
        const edition = await d.composeFeed();
        if (edition.empty) return { text: edition.text, empty: true };
        return {
          text: edition.text,
          empty: false,
          prepareButtons: () => feedButtons(d.store.saveIdeas(dayKey(now, tz), edition.ideas, now)),
          onDelivered: edition.onDelivered,
        };
      },
      onSettled: () => d.store.markSent('feed', now),
    });
  }

  /**
   * Dos controles: antes de consultar fuentes y justo antes de iniciar el envío.
   * La primera reserva no autoriza a mandar una edición obsoleta ni a ignorar
   * el silencio o la política que cambió durante la composición.
   */
  async #deliver(
    owner: string,
    job: {
      lane: string;
      prioridad: PrioridadProactiva;
      clave: string;
      vigente: () => boolean;
      compose: () => Promise<{
        text: string;
        empty: boolean;
        buttons?: Array<{ label: string; action: string }>;
        prepareButtons?: () => Array<{ label: string; action: string }>;
        onDelivered?: () => void;
      }>;
      onSettled: () => void;
    },
  ): Promise<ProactividadOutcome> {
    const d = this.#deps;
    const reservar = () =>
      d.arbitro.intentar({
        carril: job.lane,
        prioridad: job.prioridad,
        clave: job.clave,
      });
    const bloqueado = (
      decision: Extract<DecisionProactiva, { permitido: false }>,
    ): ProactividadOutcome => {
      // Una reserva puede liberarse o caducar. Solo una entrega ya confirmada
      // cierra la franja o el seguimiento pendiente.
      if (decision.motivo === 'duplicado' && !decision.enCurso) job.onSettled();
      return { lane: job.lane, status: 'blocked', motivo: decision.motivo };
    };
    const inicial = reservar();
    if (!inicial.permitido) return bloqueado(inicial);
    const composed = await job.compose().finally(() => inicial.reserva.liberar());
    if (d.owner() !== owner || !job.vigente()) {
      return { lane: job.lane, status: 'stale' };
    }
    if (composed.empty) {
      job.onSettled();
      return { lane: job.lane, status: 'skipped-empty' };
    }
    // Reservar de nuevo sin nuestra reserva anterior: aplica el estado actual
    // de silencio/presupuesto/dedup, sin contar dos veces este aviso.
    const decision = reservar();
    if (!decision.permitido) return bloqueado(decision);
    let buttons: typeof composed.buttons;
    try {
      buttons = composed.prepareButtons?.() ?? composed.buttons;
    } catch (err) {
      decision.reserva.liberar();
      throw err;
    }
    let ok: boolean | null;
    try {
      ok = await d.send(owner, composed.text, buttons);
    } catch {
      ok = null;
    }
    if (ok === false) {
      decision.reserva.liberar();
      return { lane: job.lane, status: 'send-failed' };
    }
    decision.reserva.confirmar();
    job.onSettled();
    if (ok !== true) return { lane: job.lane, status: 'send-unconfirmed' };
    composed.onDelivered?.();
    return { lane: job.lane, status: 'sent' };
  }
}

/** Arranca el tic periódico (cada minuto, como el briefing de la mañana). */
export function startProactividadTimer(runner: ProactividadRunner, everyMs = 60_000): () => void {
  const timer = setInterval(() => {
    runner.tick().catch(() => null);
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
