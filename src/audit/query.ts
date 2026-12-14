import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import {
  auditLedgerPath,
  auditLineProblem,
  type CallAuditLine,
  type CallVerdict,
  type LedgerTail,
  readTailLines,
  readTailLinesAsync,
  verifyCallAudit,
} from './calls.js';

/**
 * Consulta del registro durable de llamadas.
 *
 * El ledger (ver `calls.ts`) está pensado para responder "¿quién aprobó esta
 * llamada exacta, con qué argumentos y cuándo terminó?". Estas funciones lo
 * leen sin exponer los argumentos: solo devuelven las líneas ya hasheadas.
 *
 * La integridad se comprueba al leer: una línea editada, borrada o reordenada
 * rompe la cadena y `readCallAudit` falla con la línea exacta. Consultar un
 * registro manipulado como si fuera cierto sería peor que no poder consultarlo.
 *
 * Rendimiento (#2473): el ledger crece con cada llamada a herramienta y antes
 * cada petición de `/api/actividad` lo leía y re-verificaba entero dos veces.
 * Ahora la vista de actividad usa dos lecturas acotadas:
 *
 * - `getLedgerSummary` mantiene un agregado incremental por fichero. La primera
 *   vez verifica y agrega el fichero entero; después, si solo creció, lee y
 *   verifica únicamente los bytes añadidos (el `prev` de la primera línea nueva
 *   debe encadenar con el último hash conocido). Si encogió, si cambió el
 *   `mtime` sin crecer, o si lo añadido no encadena, se reconstruye entero con
 *   `verifyCallAudit` (que acepta un fichero sustituido por otra cadena válida
 *   o denuncia la corrupción). La caché es válida solo para el mismo
 *   (tamaño, mtime): un fichero tocado sin cambiar de tamaño se re-verifica.
 * - `readRecentCallAudit` lee solo la cola, hacia atrás en chunks de 64 KB,
 *   hasta tener las líneas pedidas y haber pasado el límite de 24 h.
 * - Las variantes `*Async` (`getLedgerSummaryAsync`, `readRecentCallAuditAsync`)
 *   hacen lo mismo con `node:fs/promises`: son las que usa `/api/actividad`,
 *   para no bloquear el event loop del daemon con lecturas de disco. Comparten
 *   la caché en memoria con las síncronas; dos primeras cargas concurrentes
 *   pueden reconstruir dos veces el mismo estado, con el mismo resultado.
 *
 * El límite de este diseño: una línea antigua editada *y* seguida de un append
 * no se detecta hasta la próxima reconstrucción completa (reinicio del proceso,
 * rotación, cambio de mtime sin crecimiento o verificación bajo demanda). Es el
 * coste aceptado de cachear por (tamaño, mtime); la verificación completa bajo
 * demanda sigue existiendo (`verifyCallAudit`, `pa auditoria`, acción
 * `auditVerify` del panel) y es la que manda para incident response.
 */

export interface CallAuditSummary {
  total: number;
  allows: number;
  denies: number;
  /** Líneas con `isError: true`, sea cual sea el veredicto del gate. */
  errors: number;
  byTool: Record<string, number>;
  /** Timestamp ISO de la primera línea, si hay alguna. */
  first?: string;
  /** Timestamp ISO de la última línea, si hay alguna. */
  last?: string;
}

export interface CallAuditFilter {
  tool?: string;
  verdict?: CallVerdict;
  /** Desde este instante, inclusive. Acepta ISO, epoch ms o Date. */
  since?: string | number | Date;
  callId?: string;
}

function sinceMs(since: CallAuditFilter['since']): number | null {
  if (since === undefined) return null;
  const ms = since instanceof Date ? since.getTime() : new Date(since).getTime();
  if (!Number.isFinite(ms)) {
    throw new Error(`since inválido: ${String(since)}`);
  }
  return ms;
}

/**
 * Lee todas las líneas del ledger, en orden. Un fichero inexistente es una
 * auditoría vacía, no un error. Un fichero corrupto sí es un error: se lanza
 * con el número de línea para que la rotura no pase inadvertida.
 */
export function readCallAudit(file: string = auditLedgerPath()): CallAuditLine[] {
  if (!existsSync(file)) return [];
  const integrity = verifyCallAudit(file);
  if (!integrity.ok) {
    throw new Error(
      `auditoría de llamadas corrupta en la línea ${integrity.brokenAt ?? '?'}: ` +
        `${integrity.reason ?? 'cadena rota'}`,
    );
  }
  const raw = readFileSync(file, 'utf8');
  const lines: CallAuditLine[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    lines.push(JSON.parse(line) as CallAuditLine);
  }
  return lines;
}

/** Resumen agregado: veredictos, errores, reparto por herramienta y extremos. */
export function summarizeCallAudit(lines: readonly CallAuditLine[]): CallAuditSummary {
  const byTool: Record<string, number> = {};
  let allows = 0;
  let denies = 0;
  let errors = 0;
  for (const line of lines) {
    if (line.verdict === 'allow') allows += 1;
    else if (line.verdict === 'deny') denies += 1;
    if (line.isError === true) errors += 1;
    byTool[line.tool] = (byTool[line.tool] ?? 0) + 1;
  }
  const first = lines[0]?.ts;
  const last = lines[lines.length - 1]?.ts;
  return {
    total: lines.length,
    allows,
    denies,
    errors,
    byTool,
    ...(first === undefined ? {} : { first }),
    ...(last === undefined ? {} : { last }),
  };
}

/** Filtra en memoria, conservando el orden del ledger. */
export function filterCallAudit(
  lines: readonly CallAuditLine[],
  filter: CallAuditFilter,
): CallAuditLine[] {
  const since = sinceMs(filter.since);
  return lines.filter((line) => {
    if (filter.tool !== undefined && line.tool !== filter.tool) return false;
    if (filter.verdict !== undefined && line.verdict !== filter.verdict) return false;
    if (filter.callId !== undefined && line.callId !== filter.callId) return false;
    if (since !== null) {
      const ts = Date.parse(line.ts);
      if (!Number.isFinite(ts) || ts < since) return false;
    }
    return true;
  });
}

/**
 * Agregado incremental del ledger. `summary` es el agregado de todas las
 * líneas vistas; `byToolVerdict` desglosa por herramienta y veredicto para que
 * cualquier filtro de herramienta/veredicto sea exacto sin releer el fichero.
 */
interface LedgerState {
  size: number;
  mtimeMs: number;
  entries: number;
  lastHash: string;
  summary: CallAuditSummary;
  byToolVerdict: Record<string, { allow: number; deny: number }>;
}

/** Estado incremental por ruta de ledger, solo en memoria de este proceso. */
const ledgerStates = new Map<string, LedgerState>();

function emptyLedgerState(): LedgerState {
  return {
    size: 0,
    mtimeMs: 0,
    entries: 0,
    lastHash: '',
    summary: { total: 0, allows: 0, denies: 0, errors: 0, byTool: {} },
    byToolVerdict: {},
  };
}

function applyLedgerLine(state: LedgerState, line: CallAuditLine): void {
  state.entries += 1;
  state.lastHash = line.h;
  if (state.entries === 1) state.summary.first = line.ts;
  state.summary.last = line.ts;
  state.summary.total += 1;
  if (line.verdict === 'allow') state.summary.allows += 1;
  else if (line.verdict === 'deny') state.summary.denies += 1;
  if (line.isError === true) state.summary.errors += 1;
  state.summary.byTool[line.tool] = (state.summary.byTool[line.tool] ?? 0) + 1;
  const slot = state.byToolVerdict[line.tool] ?? { allow: 0, deny: 0 };
  if (line.verdict === 'allow') slot.allow += 1;
  else if (line.verdict === 'deny') slot.deny += 1;
  state.byToolVerdict[line.tool] = slot;
}

function corruptLedgerError(brokenAt: number, reason: string): Error {
  return new Error(`auditoría de llamadas corrupta en la línea ${brokenAt}: ${reason}`);
}

/**
 * Verifica la cadena entera de `raw` y la agrega en una sola pasada. Es el
 * camino lento (primera lectura, rotación, fichero sustituido) y el único que
 * acepta un fichero reemplazado por otra cadena válida.
 */
function aggregateLedgerLines(raw: string, size: number, mtimeMs: number): LedgerState {
  const state = emptyLedgerState();
  state.size = size;
  state.mtimeMs = mtimeMs;
  let prev = '';
  const lines = raw.split('\n').filter((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    let line: CallAuditLine;
    try {
      line = JSON.parse(lines[i] as string) as CallAuditLine;
    } catch {
      throw corruptLedgerError(i + 1, 'JSON inválido');
    }
    const problem = auditLineProblem(line, prev);
    if (problem) throw corruptLedgerError(i + 1, problem);
    prev = line.h;
    applyLedgerLine(state, line);
  }
  return state;
}

/** Reconstrucción completa síncrona: lee el fichero entero. */
function rebuildLedgerState(file: string, size: number, mtimeMs: number): LedgerState {
  return aggregateLedgerLines(readFileSync(file, 'utf8'), size, mtimeMs);
}

/** Reconstrucción completa asíncrona: lee el fichero entero sin bloquear. */
async function rebuildLedgerStateAsync(
  file: string,
  size: number,
  mtimeMs: number,
): Promise<LedgerState> {
  return aggregateLedgerLines(await readFile(file, 'utf8'), size, mtimeMs);
}

/**
 * Avanza el estado con los bytes añadidos (`text`), verificando que encadenan
 * con el último hash conocido. Devuelve null cuando lo añadido no es una
 * ristra limpia de líneas completas encadenadas (escritura a medias, línea en
 * blanco, `prev` roto): quien llama reconstruye entero, que es lo que
 * distingue una sustitución legítima de una corrupción.
 */
function advanceLedgerStateFromText(
  cached: LedgerState,
  text: string,
  size: number,
  mtimeMs: number,
): LedgerState | null {
  if (!text.endsWith('\n')) return null;
  const rawLines = text.split('\n');
  rawLines.pop(); // '' tras el '\n' final
  if (rawLines.some((l) => !l.trim())) return null;
  const state: LedgerState = {
    ...cached,
    summary: { ...cached.summary, byTool: { ...cached.summary.byTool } },
    byToolVerdict: Object.fromEntries(
      Object.entries(cached.byToolVerdict).map(([tool, slot]) => [tool, { ...slot }]),
    ),
  };
  let prev = cached.lastHash;
  for (const raw of rawLines) {
    let line: CallAuditLine;
    try {
      line = JSON.parse(raw) as CallAuditLine;
    } catch {
      return null;
    }
    if (auditLineProblem(line, prev)) return null;
    prev = line.h;
    applyLedgerLine(state, line);
  }
  state.size = size;
  state.mtimeMs = mtimeMs;
  return state;
}

/**
 * Avance incremental: el fichero solo creció desde el estado cacheado, así que
 * se leen y verifican únicamente los bytes añadidos.
 */
function advanceLedgerState(
  file: string,
  cached: LedgerState,
  size: number,
  mtimeMs: number,
): LedgerState | null {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const appended = Buffer.alloc(size - cached.size);
    readSync(fd, appended, 0, appended.length, cached.size);
    return advanceLedgerStateFromText(cached, appended.toString('utf8'), size, mtimeMs);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Avance incremental asíncrono: lee solo los bytes añadidos, sin bloquear. */
async function advanceLedgerStateAsync(
  file: string,
  cached: LedgerState,
  size: number,
  mtimeMs: number,
): Promise<LedgerState | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(file, 'r');
    const appended = Buffer.alloc(size - cached.size);
    await handle.read(appended, 0, appended.length, cached.size);
    return advanceLedgerStateFromText(cached, appended.toString('utf8'), size, mtimeMs);
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/**
 * Estado agregado del ledger, verificado. Acierto de caché cuando (tamaño,
 * mtime) no cambiaron; avance incremental cuando solo creció; reconstrucción
 * completa en cualquier otro caso. Lanza igual que `readCallAudit` cuando la
 * cadena está rota.
 */
function loadLedgerState(file: string): LedgerState {
  if (!existsSync(file)) {
    const empty = emptyLedgerState();
    ledgerStates.set(file, empty);
    return empty;
  }
  const st = statSync(file);
  const cached = ledgerStates.get(file);
  if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) return cached;
  let state: LedgerState | null = null;
  if (cached && st.size > cached.size) {
    state = advanceLedgerState(file, cached, st.size, st.mtimeMs);
  }
  if (!state) state = rebuildLedgerState(file, st.size, st.mtimeMs);
  ledgerStates.set(file, state);
  return state;
}

/** Lo mismo que `loadLedgerState`, sin bloquear el event loop. */
async function loadLedgerStateAsync(file: string): Promise<LedgerState> {
  let st: Awaited<ReturnType<typeof stat>>;
  try {
    st = await stat(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    const empty = emptyLedgerState();
    ledgerStates.set(file, empty);
    return empty;
  }
  const cached = ledgerStates.get(file);
  if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) return cached;
  let state: LedgerState | null = null;
  if (cached && st.size > cached.size) {
    state = await advanceLedgerStateAsync(file, cached, st.size, st.mtimeMs);
  }
  if (!state) state = await rebuildLedgerStateAsync(file, st.size, st.mtimeMs);
  ledgerStates.set(file, state);
  return state;
}

export interface LedgerSummaryView {
  /** Agregado de todo el ledger (sin filtrar). */
  summary: CallAuditSummary;
  /** Recuento por herramienta y veredicto, para derivar cualquier filtro. */
  byToolVerdict: Record<string, { allow: number; deny: number }>;
}

/** Copia defensiva de la vista agregada (el estado cacheado no se expone). */
function viewLedgerState(state: LedgerState): LedgerSummaryView {
  return {
    summary: { ...state.summary, byTool: { ...state.summary.byTool } },
    byToolVerdict: Object.fromEntries(
      Object.entries(state.byToolVerdict).map(([tool, slot]) => [tool, { ...slot }]),
    ),
  };
}

/** Agregado de todo el ledger sin leerlo entero en cada llamada. */
export function getLedgerSummary(file: string = auditLedgerPath()): LedgerSummaryView {
  return viewLedgerState(loadLedgerState(file));
}

/** Lo mismo que `getLedgerSummary`, sin bloquear el event loop. */
export async function getLedgerSummaryAsync(
  file: string = auditLedgerPath(),
): Promise<LedgerSummaryView> {
  return viewLedgerState(await loadLedgerStateAsync(file));
}

export interface RecentCallAudit {
  /** Líneas que cumplen el filtro, de más reciente a más antigua, hasta `limit`. */
  lines: CallAuditLine[];
  /** Líneas que cumplen el filtro dentro de la ventana de `sinceMs`. */
  last24h: { total: number; denies: number; errors: number };
}

/**
 * Una ventana de cola: parsea sus líneas, comprueba que encadenan entre sí y
 * con el ancla (sin re-hashear: la cadena ya la verificó `loadLedgerState`
 * para este (tamaño, mtime)), y extrae las coincidencias y las últimas 24 h.
 * `done` dice si ya basta con esta ventana o hay que ensancharla.
 */
function scanTailWindow(
  tail: LedgerTail,
  state: LedgerState,
  filter: CallAuditFilter,
  opts: { limit: number; sinceMs: number },
): { out: RecentCallAudit; done: boolean } {
  // Índice crudo dentro de la ventana: las líneas en blanco no son parte de
  // la cadena (el verificador las ignora), pero sí cuentan para el número
  // de línea del error.
  const firstLineNo = state.entries - tail.lines.length + 1;
  const parsed: CallAuditLine[] = [];
  for (let idx = 0; idx < tail.lines.length; idx++) {
    const raw = tail.lines[idx] as string;
    if (!raw.trim()) continue;
    try {
      parsed.push(JSON.parse(raw) as CallAuditLine);
    } catch {
      throw corruptLedgerError(firstLineNo + idx, 'JSON inválido');
    }
  }
  // La ventana encadena: primera línea con el ancla, resto entre sí.
  const anchor = tail.startsAtBeginning ? '' : tail.anchorHash;
  if (parsed.length > 0 && parsed[0]?.prev !== anchor) {
    throw corruptLedgerError(firstLineNo, 'prev no coincide (línea borrada o reordenada)');
  }
  for (let i = 1; i < parsed.length; i++) {
    if (parsed[i]?.prev !== parsed[i - 1]?.h) {
      throw corruptLedgerError(firstLineNo + i, 'prev no coincide (línea borrada o reordenada)');
    }
  }
  const matched = filterCallAudit(parsed, filter);
  const out: RecentCallAudit = { lines: [], last24h: { total: 0, denies: 0, errors: 0 } };
  for (let i = matched.length - 1; i >= 0; i--) {
    const line = matched[i] as CallAuditLine;
    const ts = Date.parse(line.ts);
    if (Number.isFinite(ts) && ts >= opts.sinceMs) {
      out.last24h.total += 1;
      if (line.verdict === 'deny') out.last24h.denies += 1;
      if (line.isError === true) out.last24h.errors += 1;
    }
    if (out.lines.length < opts.limit) out.lines.push(line);
  }
  const oldestTs = parsed.length > 0 ? Date.parse(parsed[0]?.ts ?? '') : Number.NaN;
  const pastSince = Number.isFinite(oldestTs) && oldestTs < opts.sinceMs;
  return { out, done: tail.startsAtBeginning || (pastSince && out.lines.length >= opts.limit) };
}

/**
 * Las líneas más recientes que cumplen el filtro, leídas solo desde la cola del
 * ledger. La ventana crece (x4) hasta tener `limit` coincidencias y haber
 * pasado el límite `sinceMs`, o hasta el inicio del fichero. La cadena ya está
 * verificada por `loadLedgerState` para este (tamaño, mtime); aquí solo se
 * comprueba que los `prev` de la ventana encadenan entre sí y con el ancla, sin
 * re-hashear: si el fichero cambió a mitad de petición, se denuncia en vez de
 * enseñar una cola a medias.
 *
 * Se asume `ts` creciente en orden de append (lo escribe el propio daemon);
 * una línea con `ts` no parseable no cierra la ventana, igual que antes no
 * contaba para las últimas 24 h.
 */
export function readRecentCallAudit(
  file: string = auditLedgerPath(),
  filter: CallAuditFilter,
  opts: { limit: number; sinceMs: number },
): RecentCallAudit {
  const state = loadLedgerState(file);
  const empty: RecentCallAudit = { lines: [], last24h: { total: 0, denies: 0, errors: 0 } };
  if (!existsSync(file) || !(opts.limit > 0)) return empty;
  let window = Math.max(opts.limit * 2, 256);
  for (;;) {
    const tail = readTailLines(file, window);
    // Mismo guardia que la versión async: un fichero inexistente es una cola
    // vacía desde el inicio (no hay nada), pero una cola vacía sin llegar al
    // inicio es una lectura fallida a mitad de consulta (borrado o sin
    // permiso tras la carga): se denuncia en vez de ensanchar sin fin.
    if (tail.lines.length === 0 && tail.startsAtBeginning) return empty;
    if (tail.lines.length === 0) {
      throw new Error('no se pudo leer la cola del registro de llamadas');
    }
    const { out, done } = scanTailWindow(tail, state, filter, opts);
    if (done) return out;
    window *= 4;
  }
}

/** Lo mismo que `readRecentCallAudit`, sin bloquear el event loop. */
export async function readRecentCallAuditAsync(
  file: string = auditLedgerPath(),
  filter: CallAuditFilter,
  opts: { limit: number; sinceMs: number },
): Promise<RecentCallAudit> {
  const state = await loadLedgerStateAsync(file);
  const empty: RecentCallAudit = { lines: [], last24h: { total: 0, denies: 0, errors: 0 } };
  if (!(opts.limit > 0)) return empty;
  let window = Math.max(opts.limit * 2, 256);
  for (;;) {
    const tail = await readTailLinesAsync(file, window);
    // Un fichero inexistente da una cola vacía desde el inicio: no hay nada
    // que leer, igual que en la versión síncrona.
    if (tail.lines.length === 0 && tail.startsAtBeginning) return empty;
    // Cola vacía sin llegar al inicio: la lectura falló a mitad de petición
    // (fichero borrado o sin permiso entre la carga y la cola). Se denuncia
    // en vez de ensanchar la ventana sin fin.
    if (tail.lines.length === 0) {
      throw new Error('no se pudo leer la cola del registro de llamadas');
    }
    const { out, done } = scanTailWindow(tail, state, filter, opts);
    if (done) return out;
    window *= 4;
  }
}
