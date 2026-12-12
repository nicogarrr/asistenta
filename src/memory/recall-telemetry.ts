/**
 * Telemetría de recall en producción (#2459): dónde viven los eventos y el
 * volcado semanal.
 *
 * Un evento por recall (`memory action=recall`, `documents action=search`,
 * `memory action=history`), una línea JSONL por día en
 * `<estado>/recall-metrics/recall-<YYYY-MM-DD>.jsonl`. La línea lleva forma,
 * latencia y conteos, nunca la consulta ni el contenido: una pregunta puede
 * llevar datos personales y el fichero es estado legible. Escribir nunca
 * rompe el turno: un fallo de disco se registra en el log y se sigue.
 *
 * El volcado semanal (`weeklyDump`, el tick de 10 minutos lo llama cuando
 * toca con la misma cadencia del resumen semanal) agrega los últimos 7 días
 * con `summarizeRecallEvents` y lo deja en
 * `recall-weekly-<YYYY>-W<ww>.json`; también poda los eventos de más de 90
 * días, para que el directorio no crezca sin límite.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { log } from '../log.js';
import { capAppendFile } from '../maintenance.js';
import { type RecallEvent, type RecallSummary, summarizeRecallEvents } from './recall-metrics.js';

export const RECALL_EVENTS_RETENTION_DAYS = 90;
const DAY_MS = 24 * 3_600_000;
/** Un día de eventos no pasa de aquí; el resto lo recorta `capAppendFile`. */
const EVENTS_FILE_MAX_BYTES = 512 * 1024;

export function recallEventsFile(dir: string, day: string): string {
  return join(dir, `recall-${day}.jsonl`);
}

export function recallWeeklyFile(dir: string, week: string): string {
  return join(dir, `recall-weekly-${week}.json`);
}

/** Día local `YYYY-MM-DD` (el fichero del día lo decide la hora local). */
export function localDayString(at: Date): string {
  const y = at.getFullYear();
  const m = String(at.getMonth() + 1).padStart(2, '0');
  const d = String(at.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Semana ISO `YYYY-Www` (la del lunes de esa semana). */
export function isoWeekOf(at: Date): string {
  const d = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  // ISO: la semana pertenece al año de su jueves.
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const year = d.getFullYear();
  const firstThursday = new Date(year, 0, 4);
  firstThursday.setDate(firstThursday.getDate() + 3 - ((firstThursday.getDay() + 6) % 7));
  const week = 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * DAY_MS));
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function isRecallEvent(value: unknown): value is RecallEvent {
  if (!value || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.ts === 'string' &&
    (e.source === 'memory' ||
      e.source === 'documents' ||
      e.source === 'sessions' ||
      e.source === 'context') &&
    (e.mode === 'lexical' || e.mode === 'hybrid') &&
    typeof e.ms === 'number' &&
    typeof e.returned === 'number' &&
    typeof e.fallback === 'boolean' &&
    typeof e.crossScope === 'number'
  );
}

/**
 * Lector del volcado semanal: la telemetria se escribia y nadie la leia.
 * Devuelve una linea de salud y si toca avisar (fallback alto o recalls que
 * casi nunca devuelven nada, con muestra suficiente para no alarmar por ruido).
 */
export function recallHealth(summary: RecallSummary): { line: string; warn: boolean } {
  const parts: string[] = [];
  let warn = false;
  for (const [source, s] of Object.entries(summary.bySource)) {
    if (!s) continue;
    parts.push(
      `${source}: ${s.n} recalls, ${Math.round(s.shareWithAny * 100)}% con aciertos, ` +
        `${Math.round(s.fallbackShare * 100)}% fallback lexico, ${Math.round(s.meanMs)}ms`,
    );
    if (s.n >= 10 && (s.fallbackShare > 0.5 || s.shareWithAny < 0.5)) warn = true;
  }
  return { line: parts.join('; ') || 'sin recalls esta semana', warn };
}

export interface RecallWeeklyDump {
  file: string;
  week: string;
  summary: RecallSummary;
  pruned: number;
}

export class RecallTelemetry {
  readonly #dir: string;

  constructor(dir: string) {
    this.#dir = dir;
  }

  /** Una línea por recall. `ts` lo pone el llamador si lo tiene; si no, ahora. */
  record(event: Omit<RecallEvent, 'ts'> & { ts?: string }): void {
    try {
      mkdirSync(this.#dir, { recursive: true });
      const line: RecallEvent = {
        ts: event.ts ?? new Date().toISOString(),
        source: event.source,
        mode: event.mode,
        ms: Math.round(event.ms),
        returned: event.returned,
        fallback: event.fallback,
        crossScope: event.crossScope,
        ...(typeof event.hiddenByCap === 'number' ? { hiddenByCap: event.hiddenByCap } : {}),
      };
      const file = recallEventsFile(this.#dir, localDayString(new Date(line.ts)));
      appendFileSync(file, `${JSON.stringify(line)}\n`, 'utf8');
      capAppendFile(file, EVENTS_FILE_MAX_BYTES);
    } catch (err) {
      log.warn('recall telemetry: no se pudo registrar el evento', { err: String(err) });
    }
  }

  /** Eventos desde `sinceMs` (inclusive), ordenados por fecha. Líneas rotas se saltan. */
  readEvents(sinceMs: number): RecallEvent[] {
    const out: RecallEvent[] = [];
    if (!existsSync(this.#dir)) return out;
    for (const name of readdirSync(this.#dir).sort()) {
      if (!/^recall-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)) continue;
      let text: string;
      try {
        text = readFileSync(join(this.#dir, name), 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const parsed: unknown = JSON.parse(line);
          if (isRecallEvent(parsed) && Date.parse(parsed.ts) >= sinceMs) out.push(parsed);
        } catch {
          // Una línea rota no tapa el resto del día.
        }
      }
    }
    return out.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  }

  /**
   * Volcado semanal: agrega los últimos 7 días y lo escribe con la semana ISO
   * en el nombre. Sin eventos devuelve null (no hay nada que volcar). Poda los
   * ficheros de eventos de más de `RECALL_EVENTS_RETENTION_DAYS` días.
   */
  weeklyDump(now = new Date()): RecallWeeklyDump | null {
    mkdirSync(this.#dir, { recursive: true });
    const events = this.readEvents(now.getTime() - 7 * DAY_MS);
    const pruned = this.#prune(now);
    if (events.length === 0) return null;
    const week = isoWeekOf(now);
    const summary = summarizeRecallEvents(events);
    const file = recallWeeklyFile(this.#dir, week);
    writeFileSync(file, `${JSON.stringify({ week, ...summary }, null, 2)}\n`, 'utf8');
    return { file, week, summary, pruned };
  }

  #prune(now: Date): number {
    let pruned = 0;
    if (!existsSync(this.#dir)) return 0;
    const cutoff = localDayString(new Date(now.getTime() - RECALL_EVENTS_RETENTION_DAYS * DAY_MS));
    for (const name of readdirSync(this.#dir)) {
      const m = /^recall-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name);
      if (!m || (m[1] as string) >= cutoff) continue;
      try {
        rmSync(join(this.#dir, name));
        pruned++;
      } catch (err) {
        log.warn('recall telemetry: no se pudo podar el fichero viejo', {
          file: name,
          err: String(err),
        });
      }
    }
    return pruned;
  }
}
