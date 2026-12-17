/**
 * Contador de despertares: cuántas veces el reloj (una rutina o un latido) hizo trabajar
 * al modelo y cuántas de ellas acabaron SIN nada que contarle a Nico.
 *
 * Solo mide, no cambia cuándo corre nada. Un despertar es un turno con modelo lanzado
 * por reloj. Resultados:
 *  - trabajo: hubo algo que entregar (mensaje al chat, fichero, «HECHO»).
 *  - sin-cambios: el turno corrió y no se mandó nada (igual que la vez anterior o «nada nuevo»).
 *  - fallo: el modelo no respondió o dio error (no cuenta como turno con trabajo).
 * No entran: recordatorios (no usan modelo), rutinas de comando (sin modelo), paradas con
 * /cron parar y las metas (otro carril, no medidas aquí).
 *
 * Se guarda en `<log>/despertares-<día>.jsonl`: una línea por despertar, solo fuente,
 * resultado y hora. Nunca el texto de la salida ni el nombre de la rutina.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { localDay } from './datecontext.js';
import { log } from './log.js';
import { paths } from './paths.js';

export type WakeSource = 'rutina' | 'latido';
export type WakeOutcome = 'trabajo' | 'sin-cambios' | 'fallo';

const SOURCES: readonly WakeSource[] = ['rutina', 'latido'];
const OUTCOMES: readonly WakeOutcome[] = ['trabajo', 'sin-cambios', 'fallo'];

const fileFor = (dir: string, day: string) => join(dir, `despertares-${day}.jsonl`);

/** Nunca lanza: contar no puede tumbar una rutina. */
export function recordWake(
  source: WakeSource,
  outcome: WakeOutcome,
  opts: { dir?: string; now?: Date } = {},
): void {
  try {
    const dir = opts.dir ?? paths.log;
    const now = opts.now ?? new Date();
    mkdirSync(dir, { recursive: true });
    appendFileSync(
      fileFor(dir, localDay(now)),
      `${JSON.stringify({ at: now.getTime(), source, outcome })}\n`,
    );
  } catch (err) {
    log.warn('wake ledger write failed', { err: String(err) });
  }
}

/** Resultado de una rutina con modelo a partir de cómo se entregó. null = no cuenta. */
export function wakeOutcomeOfDelivery(entrega: string): WakeOutcome | null {
  switch (entrega) {
    case 'chat':
    case 'pendiente':
    case 'reenviada':
    case 'fichero':
    case 'fichero-sin-confirmar': // El modelo trabajó aunque no conste el guardado local.
      return 'trabajo';
    case 'sin-cambios':
    case 'ninguno':
      return 'sin-cambios';
    case 'reintento':
      return 'fallo';
    default:
      return null; // 'parada' y lo que venga: no es un despertar medible
  }
}

export interface WakeCounts {
  trabajo: number;
  'sin-cambios': number;
  fallo: number;
}

export interface WakesReport {
  days: number;
  total: Record<WakeSource, WakeCounts>;
}

const zero = (): WakeCounts => ({ trabajo: 0, 'sin-cambios': 0, fallo: 0 });

export function wakesReport(days = 1, opts: { dir?: string; now?: Date } = {}): WakesReport {
  const dir = opts.dir ?? paths.log;
  const now = opts.now ?? new Date();
  const span = Math.min(31, Math.max(1, Number.isFinite(days) ? Math.floor(days) : 1));
  const total: Record<WakeSource, WakeCounts> = { rutina: zero(), latido: zero() };
  for (let i = 0; i < span; i++) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i, 12);
    let raw = '';
    try {
      raw = readFileSync(fileFor(dir, localDay(date)), 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as { source?: unknown; outcome?: unknown };
        const s = SOURCES.find((x) => x === r.source);
        const o = OUTCOMES.find((x) => x === r.outcome);
        if (s && o) total[s][o]++;
      } catch {
        // línea rota: se salta
      }
    }
  }
  return { days: span, total };
}

const NAMES: Record<WakeSource, string> = { rutina: 'rutinas', latido: 'latidos' };

/** Vacío si no hubo ningún despertar. */
export function formatWakes(report: WakesReport): string {
  const lines: string[] = [];
  for (const s of SOURCES) {
    const c = report.total[s];
    const n = c.trabajo + c['sin-cambios'] + c.fallo;
    if (n === 0) continue;
    const fallo = c.fallo ? `, ${c.fallo} con fallo` : '';
    lines.push(
      `  ${NAMES[s]}: ${n} despertares, ${c.trabajo} con trabajo, ${c['sin-cambios']} sin cambios${fallo}`,
    );
  }
  if (lines.length === 0) return '';
  const when = report.days > 1 ? `últimos ${report.days} días` : 'hoy';
  return [`Despertares por reloj (${when}):`, ...lines].join('\n');
}
