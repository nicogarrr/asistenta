import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { weekNumber } from './battery-history.js';

/** Diagnóstico local: no excluye nada, no cambia ningún veredicto y no puntúa. */
export interface FlakyRecord {
  week: string;
  kernel: string;
  source: 'baseline' | 'candidate';
  unstable: string[];
}

export const RECURRING_WEEKS = 2;
export const FLAKY_WINDOW_WEEKS = 12;
export const FLAKY_MAX_BYTES = 256 * 1024;
const MAX_NAMES = 64;
const MAX_NAME_BYTES = 180;
const weekLabel = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;

// No se guardan marcadores, rutas absolutas, caracteres de control ni etiquetas enormes.
// Se conserva el identificador relativo del test/check, no su salida ni su error.
function safeName(s: unknown): s is string {
  return (
    typeof s === 'string' &&
    s.trim().length > 0 &&
    !s.startsWith('(') &&
    Buffer.byteLength(s) <= MAX_NAME_BYTES &&
    !/(?:^|\s|::)(?:[A-Za-z]:[\\/]|[\\/]|~[\\/]|\.\.[\\/])/.test(s) &&
    ![...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}

function clean(v: Partial<FlakyRecord>): FlakyRecord | undefined {
  if (
    !v ||
    typeof v.week !== 'string' ||
    !weekLabel.test(v.week) ||
    typeof v.kernel !== 'string' ||
    !/^[a-zA-Z0-9]{1,64}$/.test(v.kernel) ||
    (v.source !== 'baseline' && v.source !== 'candidate') ||
    !Array.isArray(v.unstable)
  )
    return undefined;
  const names = new Set<string>();
  for (const name of v.unstable) {
    if (safeName(name)) names.add(name);
    if (names.size === MAX_NAMES) break;
  }
  const unstable = [...names];
  return unstable.length
    ? { week: v.week, kernel: v.kernel, source: v.source, unstable }
    : undefined;
}

/** Lee solo la cola acotada y descarta la primera línea si el corte pudo partirla. */
export function readFlaky(path: string): FlakyRecord[] {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return [];
    const start = Math.max(0, stat.size - FLAKY_MAX_BYTES);
    const buf = Buffer.alloc(stat.size - start);
    let used = 0;
    while (used < buf.length) {
      const n = readSync(fd, buf, used, buf.length - used, start + used);
      if (!n) break;
      used += n;
    }
    const raw = buf.toString('utf8', 0, used);
    const newline = raw.indexOf('\n');
    if (start && newline < 0) return [];
    const out: FlakyRecord[] = [];
    for (const line of (start ? raw.slice(newline + 1) : raw).split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = clean(JSON.parse(line));
        if (row) out.push(row);
      } catch {
        // Una línea rota no invalida las demás.
      }
    }
    return out;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // El historial nunca afecta a la medición.
      }
    }
  }
}

function inWindow(r: FlakyRecord, week: string): boolean {
  const age = weekNumber(week) - weekNumber(r.week);
  return age >= 0 && age < FLAKY_WINDOW_WEEKS;
}

/** Conserva eventos recientes completos, como máximo 12 semanas ISO y 256 KiB. */
export function recordUnstable(path: string, rec: FlakyRecord): boolean {
  const row = clean(rec);
  if (!row) return false;
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    const lines = [...readFlaky(path).filter((r) => inWindow(r, row.week)), row].map(
      (r) => `${JSON.stringify(r)}\n`,
    );
    let first = lines.length;
    let size = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      size += Buffer.byteLength(lines[i] ?? '');
      if (size > FLAKY_MAX_BYTES) break;
      first = i;
    }
    writeFileSync(tmp, lines.slice(first).join(''), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
    return true;
  } catch {
    return false;
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // No se interrumpe el ciclo por no poder limpiar el temporal.
    }
  }
}

/** Cuenta semanas distintas dentro de la evidencia retenida, no el total histórico. */
export function recurringUnstable(
  records: readonly FlakyRecord[],
  minWeeks = RECURRING_WEEKS,
  currentWeek?: string,
): Array<{ name: string; weeks: number }> {
  const weeks = new Map<string, Set<string>>();
  for (const r of records) {
    if (currentWeek && !inWindow(r, currentWeek)) continue;
    for (const name of r.unstable) {
      if (!safeName(name)) continue;
      let set = weeks.get(name);
      if (!set) {
        set = new Set();
        weeks.set(name, set);
      }
      set.add(r.week);
    }
  }
  return [...weeks.entries()]
    .map(([name, set]) => ({ name, weeks: set.size }))
    .filter((x) => x.weeks >= minWeeks)
    .sort((a, b) => b.weeks - a.weeks || a.name.localeCompare(b.name));
}
