import { appendFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { localDay } from '../datecontext.js';
import { paths } from '../paths.js';
import { type ModelCaps, resolveModelCaps } from './models.js';

/**
 * Consumo real de tokens y coste, por sesion y por dia.
 *
 * La persistencia es JSONL y una linea por llamada, en
 * `paths.state/log/usage-<YYYY-MM-DD>.jsonl`. Se escribe con append: el
 * acumulador no necesita releer ni reescribir el fichero entero, y una linea
 * rota (proceso matado a mitad de escritura) no invalida las anteriores.
 *
 * Reglas de dinero:
 * - Los precios del catalogo son EUR por millon de tokens.
 * - `eurFor` y los totales publicos redondean a centimos.
 * - Cada linea guarda costEur (centimos, visible) y costMicros (precision
 *   interna) para que muchas llamadas pequenas no se pierdan al redondear.
 *
 * Toda la escritura es best-effort: si el disco falla, el turno sigue. Nunca
 * se lanza una excepcion desde `recordUsage`.
 */

export type UsageKind = 'turn' | 'summary' | 'extraction' | 'subagent';
type SubagentCoverage = 'partial' | 'unknown';

/** Composición estimada del contexto de un turno (heurística, no del proveedor). */
export interface ContextEstimate {
  system: number;
  memory: number;
  history: number;
  tools: number;
}

export interface UsageInput {
  sessionId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Tokens de entrada servidos desde cache; se facturan a cacheReadPerMTok (o inputPerMTok). */
  cacheReadTokens?: number;
  /** Tokens escritos en cache (Anthropic cobra ~1,25x); sin precio declarado, 0. */
  cacheWriteTokens?: number;
  kind: UsageKind;
  /** Una marca por delegación. Unknown es un marcador, no un consumo nulo. */
  subagentCoverage?: SubagentCoverage;
  /**
   * PA_PRICE_* describen PA_MODEL. Otro modelo (el de /modelo, el de respaldo o
   * uno de PA_MODELS) se cobra con los precios de su ficha en el catálogo.
   * Sin indicar: solo se aplican si `model` es PA_MODEL (o va vacío).
   */
  priceOverrides?: boolean;
  /** Composición estimada del contexto; opcional (los registros viejos no la tienen). */
  context?: ContextEstimate;
}

/** Una linea del JSONL. `day` es la fecha local que decide el fichero. */
export interface UsageRecord {
  ts: string;
  day: string;
  sessionId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens?: number;
  kind: UsageKind;
  subagentCoverage?: SubagentCoverage;
  /** Coste visible, redondeado a centimos. */
  costEur: number;
  /** Precision interna en microeuros, para no perder llamadas de < 1 centimo. */
  costMicros: number;
  context?: ContextEstimate;
}

/** Agregado que devuelven usageToday() y usageForSession(). */
export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens?: number;
  totalTokens: number;
  costEur: number;
  /** Número de registros de consumo sumados, sin marcadores de uso desconocido. */
  calls: number;
  partialSubagents?: number;
  unmeasuredSubagents?: number;
}

const ZERO_TOTALS: UsageTotals = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  totalTokens: 0,
  costEur: 0,
  calls: 0,
};

/** Fecha local YYYY-MM-DD (vive en datecontext; se reexporta por compatibilidad). */
export { localDay };

const USAGE_FILE = /^usage-(\d{4}-\d{2}-\d{2})\.jsonl$/;

function usageFile(day: string): string {
  return join(paths.log, `usage-${day}.jsonl`);
}

function roundCents(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Precision de microeuro en disco; evita ruido de coma flotante sin perder coste. */
function roundMicros(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return undefined;
}

function usageKind(value: unknown): UsageKind {
  return value === 'summary' || value === 'extraction' || value === 'subagent' ? value : 'turn';
}

function coverageOf(kind: UsageKind, value: unknown): SubagentCoverage | undefined {
  return kind === 'subagent' && (value === 'partial' || value === 'unknown') ? value : undefined;
}

/** Coste sin redondear (EUR); lo usan las escrituras y los agregados. */
function rawCost(
  usage: Pick<UsageInput, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>,
  caps: ModelCaps,
): number {
  const input = nonNegativeInt(usage.inputTokens);
  const cacheRead = nonNegativeInt(usage.cacheReadTokens);
  const cacheWrite = nonNegativeInt(usage.cacheWriteTokens);
  const output = nonNegativeInt(usage.outputTokens);
  const cacheRate = caps.cacheReadPerMTok ?? caps.inputPerMTok;
  const writeRate = caps.cacheWritePerMTok ?? 0;
  return (
    (input * caps.inputPerMTok +
      cacheRead * cacheRate +
      cacheWrite * writeRate +
      output * caps.outputPerMTok) /
    1_000_000
  );
}

/**
 * Coste de un consumo con las capacidades/precios dados, redondeado a centimos.
 * Las lecturas de cache usan `cacheReadPerMTok` si existe, o `inputPerMTok`.
 */
export function eurFor(
  usage: Pick<UsageInput, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>,
  caps: ModelCaps,
): number {
  return roundCents(rawCost(usage, caps));
}

/**
 * Registra una llamada. Calcula el coste con el catalogo/precios vigentes y
 * anade una linea al fichero del dia local.
 *
 * Devuelve el registro aunque la escritura falle: el llamador puede mostrarlo
 * en memoria. No lanza nunca.
 */
export function recordUsage(input: UsageInput): UsageRecord {
  const day = localDay();
  const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : '';
  const model = typeof input?.model === 'string' ? input.model : '';
  const inputTokens = nonNegativeInt(input?.inputTokens);
  const outputTokens = nonNegativeInt(input?.outputTokens);
  const cacheReadTokens = nonNegativeInt(input?.cacheReadTokens);
  const cacheWriteTokens = nonNegativeInt(input?.cacheWriteTokens);
  const kind = usageKind(input?.kind);
  const coverage = coverageOf(kind, input?.subagentCoverage);

  let rawEur = 0;
  try {
    const envOverrides =
      typeof input?.priceOverrides === 'boolean'
        ? input.priceOverrides
        : // Sin PA_MODEL configurado, PA_PRICE_* sigue valiendo para todo (como antes).
          !model || !process.env.PA_MODEL?.trim() || model === process.env.PA_MODEL.trim();
    if (coverage !== 'unknown') {
      rawEur = rawCost(
        { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
        resolveModelCaps({ model }, { envOverrides }),
      );
    }
  } catch {
    // Un catalogo roto no puede impedir registrar los tokens.
    rawEur = 0;
  }
  rawEur = roundMicros(rawEur);

  const record: UsageRecord = {
    ts: new Date().toISOString(),
    day,
    sessionId,
    model,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    kind,
    ...(coverage ? { subagentCoverage: coverage } : {}),
    costEur: roundCents(rawEur),
    costMicros: Math.round(rawEur * 1_000_000),
    ...(sanitizeContext(input?.context) ? { context: sanitizeContext(input?.context) } : {}),
  };

  try {
    mkdirSync(paths.log, { recursive: true, mode: 0o700 });
    appendFileSync(usageFile(day), `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch {
    // Best-effort: disco lleno, permisos o ruta ocupada no tumban el turno.
  }
  return record;
}

/** Contexto solo si las cuatro partes son enteros >= 0; si no, se descarta la parte. */
function sanitizeContext(value: unknown): ContextEstimate | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const system = nonNegativeInt(raw.system);
  const memory = nonNegativeInt(raw.memory);
  const history = nonNegativeInt(raw.history);
  const tools = nonNegativeInt(raw.tools);
  if (system + memory + history + tools === 0) return undefined;
  return { system, memory, history, tools };
}

/** Convierte una linea en un registro util; cualquier forma invalida se descarta. */
function parseRecord(value: unknown): UsageRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.sessionId !== 'string' || !raw.sessionId) return null;
  const model = typeof raw.model === 'string' ? raw.model : '';
  const inputTokens = nonNegativeInt(raw.inputTokens);
  const outputTokens = nonNegativeInt(raw.outputTokens);
  const cacheReadTokens = nonNegativeInt(raw.cacheReadTokens);
  const cacheWriteTokens = nonNegativeInt(raw.cacheWriteTokens);
  const kind = usageKind(raw.kind);
  const coverage = coverageOf(kind, raw.subagentCoverage);
  const storedMicros = finiteNumber(raw.costMicros);
  const storedCost = finiteNumber(raw.costEur);
  let costMicros: number;
  if (storedMicros !== undefined) {
    costMicros = Math.round(storedMicros);
  } else if (storedCost !== undefined) {
    // Formato anterior (o escrito a mano) sin precision interna.
    costMicros = Math.round(storedCost * 1_000_000);
  } else {
    // Linea sin coste: se recalcula con el catalogo/precios actuales.
    try {
      costMicros = Math.round(
        rawCost(
          { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
          resolveModelCaps({ model }),
        ) * 1_000_000,
      );
    } catch {
      costMicros = 0;
    }
  }
  return {
    ts: typeof raw.ts === 'string' ? raw.ts : '',
    day: typeof raw.day === 'string' ? raw.day : '',
    sessionId: raw.sessionId,
    model,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    kind,
    ...(coverage ? { subagentCoverage: coverage } : {}),
    costEur: roundCents(costMicros / 1_000_000),
    costMicros,
    ...(sanitizeContext(raw.context) ? { context: sanitizeContext(raw.context) } : {}),
  };
}

/** Lee un JSONL tolerando lineas corruptas y ficheros ausentes. */
function readRecords(file: string): UsageRecord[] {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: UsageRecord[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = parseRecord(JSON.parse(line));
      if (record) out.push(record);
    } catch {
      // Linea corrupta: se ignora y se sigue con las demas.
    }
  }
  return out;
}

function aggregate(records: UsageRecord[]): UsageTotals {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let costMicros = 0;
  let calls = 0;
  let partialSubagents = 0;
  let unmeasuredSubagents = 0;
  for (const record of records) {
    if (record.subagentCoverage === 'unknown') {
      unmeasuredSubagents++;
      continue;
    }
    if (record.subagentCoverage === 'partial') partialSubagents++;
    calls++;
    inputTokens += record.inputTokens;
    outputTokens += record.outputTokens;
    cacheReadTokens += record.cacheReadTokens;
    cacheWriteTokens += record.cacheWriteTokens ?? 0;
    costMicros += record.costMicros;
  }
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    costEur: roundCents(costMicros / 1_000_000),
    calls,
    ...(partialSubagents ? { partialSubagents } : {}),
    ...(unmeasuredSubagents ? { unmeasuredSubagents } : {}),
  };
}

/** Consumo del dia local actual. */
export function usageToday(): UsageTotals {
  try {
    return aggregate(readRecords(usageFile(localDay())));
  } catch {
    return { ...ZERO_TOTALS };
  }
}

/**
 * Días de uso (ficheros `usage-*.jsonl`, los más recientes) que mira
 * usageForSession. Antes leía TODOS en cada llamada: con meses de historial
 * eran cientos de ficheros enteros para una sola sesión.
 */
export const SESSION_USAGE_DAYS = 7;

/**
 * Consumo acumulado de una sesion. Mira los últimos días con uso: una
 * conversacion puede cruzar la medianoche y su coste no debe resetearse.
 */
export function usageForSession(id: string): UsageTotals {
  if (!id) return { ...ZERO_TOTALS };
  try {
    const files = readdirSync(paths.log)
      .filter((name) => USAGE_FILE.test(name))
      .sort()
      .slice(-SESSION_USAGE_DAYS)
      .map((name) => join(paths.log, name));
    const records = files.flatMap((file) => readRecords(file)).filter((r) => r.sessionId === id);
    return aggregate(records);
  } catch {
    return { ...ZERO_TOTALS };
  }
}

/** Últimos registros (cualquier sesión), del más reciente al más antiguo. */
export function recentTurns(limit = 5): UsageRecord[] {
  const cap = Math.max(1, Math.min(50, Math.floor(limit) || 5));
  try {
    const files = readdirSync(paths.log)
      .filter((name) => USAGE_FILE.test(name))
      .sort()
      .slice(-SESSION_USAGE_DAYS)
      .map((name) => join(paths.log, name));
    return files
      .flatMap((file) => readRecords(file))
      .sort((a, b) => b.ts.localeCompare(a.ts))
      .slice(0, cap);
  } catch {
    return [];
  }
}

/**
 * true si el coste de hoy supera `limitEur`.
 *
 * 0, undefined, negativo o no finito significa "sin limite" (desactivado), que
 * es el default del producto. Se compara el total ya redondeado a centimos.
 */
export function dailyBudgetExceeded(limitEur?: number): boolean {
  if (limitEur === undefined || !Number.isFinite(limitEur) || limitEur <= 0) return false;
  return usageToday().costEur > limitEur;
}

/** Totales de un informe con la precision interna para no perder centimos al sumar. */
export interface UsageReportTotals extends UsageTotals {
  costMicros: number;
}

export interface UsageReport {
  /** Dias del periodo, del mas reciente (hoy) al mas antiguo, con o sin consumo. */
  days: { day: string; totals: UsageReportTotals }[];
  /** Desglose por modelo del periodo, de mayor a menor coste (y tokens). */
  byModel: { model: string; totals: UsageReportTotals }[];
  total: UsageReportTotals;
  today: UsageReportTotals;
  /** Media por turno de la composición estimada (solo turnos que la registraron). */
  contextAvg?: ContextEstimate & { turns: number };
  /** Uso observado y cobertura de delegaciones de solo lectura en ese periodo. */
  subagents?: UsageReportTotals;
}

/** Tope del periodo de un informe: un mes de ficheros diarios. */
export const USAGE_REPORT_MAX_DAYS = 31;

function reportTotals(records: UsageRecord[]): UsageReportTotals {
  const base = aggregate(records);
  let costMicros = 0;
  for (const record of records)
    if (record.subagentCoverage !== 'unknown') costMicros += record.costMicros;
  return { ...base, costMicros };
}

/**
 * Consumo de los ultimos `days` dias locales (hoy incluido), leido de los
 * JSONL diarios. Solo lectura y tolerante: un fichero ausente o una linea rota
 * cuentan como cero. `days` se acota a 1..USAGE_REPORT_MAX_DAYS.
 */
export function usageReport(days = 7, now: Date = new Date()): UsageReport {
  const span = Math.min(
    USAGE_REPORT_MAX_DAYS,
    Math.max(1, Number.isFinite(days) ? Math.floor(days) : 7),
  );
  const perDay: { day: string; records: UsageRecord[] }[] = [];
  for (let i = 0; i < span; i++) {
    // Mediodia local: restar dias nunca cruza mal un cambio de hora.
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i, 12);
    const day = localDay(date);
    perDay.push({ day, records: readRecords(usageFile(day)) });
  }
  const all = perDay.flatMap((d) => d.records);
  const models = new Map<string, UsageRecord[]>();
  for (const record of all) {
    if (record.subagentCoverage === 'unknown') continue;
    const key = record.model || 'desconocido';
    const list = models.get(key);
    if (list) list.push(record);
    else models.set(key, [record]);
  }
  const byModel = [...models.entries()]
    .map(([model, records]) => ({ model, totals: reportTotals(records) }))
    .sort(
      (a, b) =>
        b.totals.costMicros - a.totals.costMicros ||
        b.totals.totalTokens - a.totals.totalTokens ||
        a.model.localeCompare(b.model),
    );
  const days_ = perDay.map((d) => ({ day: d.day, totals: reportTotals(d.records) }));
  const subagents = all.filter((r) => r.kind === 'subagent');
  const withCtx = all.filter((r) => r.context);
  const contextAvg =
    withCtx.length > 0
      ? {
          system: Math.round(
            withCtx.reduce((n, r) => n + (r.context?.system ?? 0), 0) / withCtx.length,
          ),
          memory: Math.round(
            withCtx.reduce((n, r) => n + (r.context?.memory ?? 0), 0) / withCtx.length,
          ),
          history: Math.round(
            withCtx.reduce((n, r) => n + (r.context?.history ?? 0), 0) / withCtx.length,
          ),
          tools: Math.round(
            withCtx.reduce((n, r) => n + (r.context?.tools ?? 0), 0) / withCtx.length,
          ),
          turns: withCtx.length,
        }
      : undefined;
  return {
    days: days_,
    byModel,
    total: reportTotals(all),
    today: days_[0]?.totals ?? reportTotals([]),
    ...(subagents.length ? { subagents: reportTotals(subagents) } : {}),
    ...(contextAvg ? { contextAvg } : {}),
  };
}
