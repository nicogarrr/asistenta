/**
 * Diario de recuperación: un JSONL append-only donde el daemon apunta lo que
 * empieza y lo que termina, para que tras un cuelgue o un reinicio del
 * watchdog se sepa qué quedó a medias y se pueda reanudar (ver reanudar.ts).
 *
 * Por qué JSONL y no la base de datos: el momento en que esto importa es
 * justo cuando el proceso murió mal, y un append con fsync sobrevive a eso
 * sin depender de que SQLite cierre limpio. La última línea puede quedar
 * rasgada si el corte fue a mitad de escritura: al leer se ignora, no se
 * inventa.
 *
 * Nada de secretos en el diario: `detail` se recorta y las claves del payload
 * que huelan a credencial se tachan antes de escribir. El payload es para
 * reanudar trabajo (qué tarea, qué chat), no para guardar claves.
 */

import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { envSwitchOn } from '../env-flags.js';

export type JournalEventKind =
  | 'inicio' // trabajo empezado (turno, tarea, rutina…)
  | 'fin' // trabajo terminado bien
  | 'fallo' // trabajo terminado mal (o reanudación que falló)
  | 'reanudacion' // se está reintentando un trabajo que quedó abierto
  | 'reinicio-watchdog' // el watchdog reinició el daemon
  | 'informe-watchdog' // el watchdog decidió no reiniciar y avisar
  | 'nota'; // cualquier otra marca de recuperación (caducado, agotado…)

export interface JournalEntry {
  v: 1;
  /** Id del trabajo (o del suceso). Inicio/fin/fallo comparten id. */
  id: string;
  kind: JournalEventKind;
  at: number;
  /** Intento número N de este trabajo (1 = el original). */
  attempt?: number;
  /** Texto corto para humanos; se recorta a 500 caracteres. */
  detail?: string;
  /** Datos para reanudar (JSON plano, sin secretos). */
  payload?: Record<string, unknown>;
}

export type NewJournalEntry = Omit<JournalEntry, 'v' | 'at'> & { at?: number };

const SECRET_KEY = /token|secret|password|passwd|clave|credential|api[-_]?key/i;
const MAX_DETAIL = 500;
/** Por encima de esto, al escribir se compacta el diario. */
export const JOURNAL_MAX_BYTES = 1_000_000;
/** Entradas cerradas que sobreviven a una compactación, como historial. */
const KEEP_CLOSED = 200;

function redactValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return value.slice(0, MAX_DETAIL);
  if (Array.isArray(value)) {
    return depth >= 4 ? '[tachado]' : value.slice(0, 50).map((v) => redactValue(v, depth + 1));
  }
  if (value && typeof value === 'object') {
    if (depth >= 4) return '[tachado]';
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEY.test(key) ? '[tachado]' : redactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

function redact(payload: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!payload) return undefined;
  return redactValue(payload, 0) as Record<string, unknown>;
}

function parseLine(line: string): JournalEntry | null {
  try {
    const parsed = JSON.parse(line) as Partial<JournalEntry>;
    if (
      parsed.v !== 1 ||
      typeof parsed.id !== 'string' ||
      typeof parsed.kind !== 'string' ||
      typeof parsed.at !== 'number'
    ) {
      return null;
    }
    return parsed as JournalEntry;
  } catch {
    return null; // línea rasgada por un corte a mitad de escritura
  }
}

export interface RecoveryJournalOptions {
  now?: () => number;
  maxBytes?: number;
}

export class RecoveryJournal {
  readonly #file: string;
  readonly #now: () => number;
  readonly #maxBytes: number;

  constructor(file: string, options: RecoveryJournalOptions = {}) {
    this.#file = file;
    this.#now = options.now ?? Date.now;
    this.#maxBytes = options.maxBytes ?? JOURNAL_MAX_BYTES;
  }

  /** Apunta un suceso y lo deja en disco (fsync) antes de volver. */
  record(entry: NewJournalEntry): JournalEntry {
    const full: JournalEntry = {
      v: 1,
      id: entry.id,
      kind: entry.kind,
      at: entry.at ?? this.#now(),
      ...(entry.attempt !== undefined ? { attempt: entry.attempt } : {}),
      ...(entry.detail ? { detail: entry.detail.slice(0, MAX_DETAIL) } : {}),
      ...(entry.payload ? { payload: redact(entry.payload) } : {}),
    };
    mkdirSync(dirname(this.#file), { recursive: true });
    this.#compactIfHuge();
    const fd = openSync(this.#file, 'a+');
    try {
      // El último registro puede haberse cortado antes del salto de línea. Dale
      // su propio límite: la lectura descartará la línea rota sin perder este
      // registro (que puede ser el fin que evita reanudar un trabajo terminado).
      const { size } = fstatSync(fd);
      const byte = Buffer.alloc(1);
      const needsSeparator =
        size > 0 && readSync(fd, byte, 0, 1, size - 1) === 1 && byte[0] !== 0x0a;
      appendFileSync(fd, `${needsSeparator ? '\n' : ''}${JSON.stringify(full)}\n`, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return full;
  }

  /** Todas las entradas legibles, en orden de escritura. */
  entries(): JournalEntry[] {
    if (!existsSync(this.#file)) return [];
    return readFileSync(this.#file, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map(parseLine)
      .filter((entry): entry is JournalEntry => entry !== null);
  }

  /**
   * Reescribe el diario quedándose con todo lo de los trabajos aún abiertos
   * más las últimas entradas cerradas como historial. Atómico (tmp+rename):
   * un corte durante la compactación deja el diario viejo intacto.
   */
  compact(openIds: ReadonlySet<string>): void {
    const all = this.entries();
    const closed = all.filter((e) => !openIds.has(e.id));
    const keep = new Set<JournalEntry>([
      ...all.filter((e) => openIds.has(e.id)),
      ...closed.slice(-KEEP_CLOSED),
    ]);
    const kept = all.filter((e) => keep.has(e));
    mkdirSync(dirname(this.#file), { recursive: true });
    const tmp = `${this.#file}.tmp-${process.pid}`;
    writeFileSync(tmp, kept.map((e) => JSON.stringify(e)).join('\n') + (kept.length ? '\n' : ''), {
      mode: 0o600,
    });
    renameSync(tmp, this.#file);
  }

  #compactIfHuge(): void {
    try {
      if (statSync(this.#file).size <= this.#maxBytes) return;
    } catch {
      return; // aún no existe
    }
    // Sin saber qué está abierto aquí (eso lo decide reanudar.ts), se
    // conserva todo lo que no tenga un 'fin' posterior: compactar nunca debe
    // tirar el rastro de un trabajo a medias.
    const entries = this.entries();
    const finished = new Set(entries.filter((e) => e.kind === 'fin').map((e) => e.id));
    const open = new Set(entries.map((e) => e.id).filter((id) => !finished.has(id)));
    this.compact(open);
  }
}

/** PA_RECUPERACION viene apagado hasta que el arranque lo cablee y se pruebe. */
export function recuperacionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return envSwitchOn('PA_RECUPERACION', env);
}

/** Abre el diario solo con el interruptor encendido; si no, `null`. */
export function openRecoveryJournal(
  file: string,
  env: NodeJS.ProcessEnv = process.env,
  options: RecoveryJournalOptions = {},
): RecoveryJournal | null {
  if (!recuperacionEnabled(env)) return null;
  return new RecoveryJournal(file, options);
}

/** Nombre del diario dentro del estado: una sola fuente para todos los que apuntan. */
export const RECOVERY_JOURNAL_FILE = 'recuperacion-journal.jsonl';

/** Diario del estado si PA_RECUPERACION está encendido; si no, null (no crea nada). */
export function diarioDelEstado(
  stateDir: string,
  env: NodeJS.ProcessEnv = process.env,
): RecoveryJournal | null {
  return openRecoveryJournal(join(stateDir, RECOVERY_JOURNAL_FILE), env);
}

/**
 * Apunta inicio/fin (o fallo) de un trabajo en el diario, fail-safe: el
 * diario nunca tira el trabajo. Sin diario (flag apagado) es un paso directo.
 * Al arrancar, lo que quede abierto sin ejecutor seguro se cierra sin
 * re-ejecutar (huerfanos-wiring): el diario dice qué quedó a medias, no lo repite.
 */
export async function conDiarioRecuperacion<T>(
  journal: RecoveryJournal | null | undefined,
  trabajo: { id: string; detail: string; payload?: Record<string, unknown> },
  run: () => Promise<T>,
): Promise<T> {
  const apuntar = (kind: 'inicio' | 'fin' | 'fallo', detail?: string) => {
    try {
      journal?.record({
        id: trabajo.id,
        kind,
        detail: detail ?? trabajo.detail,
        payload: trabajo.payload,
      });
    } catch {
      // El diario es testigo, no juez: si no puede escribir, el trabajo sigue.
    }
  };
  apuntar('inicio');
  try {
    const out = await run();
    apuntar('fin');
    return out;
  } catch (err) {
    apuntar('fallo', `${trabajo.detail}: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  }
}
