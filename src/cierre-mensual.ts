/**
 * Cierre mensual de gastos (fase 1): el día 1, un mensaje al DM del dueño con el
 * total del mes que acaba de cerrar, los comercios que más suben, los cargos raros
 * de ese mes y la comparación con el mes anterior. Nadie le enseña a Nicolás el
 * cierre sin que lo pregunte; «¿cuánto he gastado este mes?» ya existe
 * (src/tools/gastos.ts), esto es la versión que llega sola.
 *
 * Solo agrega cargos que el Ojo de águila ya registró en `vigilante_charges`
 * (src/ojo-charges.ts): no hay otra fuente de verdad financiera, no se detectan
 * suscripciones, no se proponen bajas, no se cazan reembolsos y no se parsean
 * extractos (eso es el carril de ahorro, src/ahorro, aún sin conectar al daemon).
 * Cada cifra va etiquetada como «inferido del correo, no un hecho bancario»:
 * un importe ambiguo o en otra divisa nunca entra en la tabla (el Ojo lo
 * descarta, no lo adivina) y un pedido repetido en 48 h cuenta una sola vez.
 *
 * Ritmo, para que no sea spam:
 * - Una vez al mes: se marca el envío en `weekly_state` (ámbito
 *   `cierre-mensual`) y no se repite aunque el daemon reinicie.
 * - Si el PC estaba apagado el día 1, sale al arrancar (cualquier día del mes,
 *   a partir de las 08:00 hora local): el cierre es del mes que acaba de
 *   cerrar, no del día 1 en sí. Sin duplicados: solo se marca enviado si el
 *   envío funcionó; si Telegram falla, se reintenta en el siguiente tick.
 * - Sin novedad (ni cargos raros, ni subida del total, ni comercios nuevos con
 *   gasto) sale una sola línea, no el informe entero.
 * - Solo al DM del dueño y solo si el resumen diario está encendido
 *   (`PA_BRIEFING=1`): es el mismo permiso que el resto de mensajes
 *   proactivos; el enganche vive en src/briefing-daily.ts (temporizador).
 */

import type { DatabaseSync } from 'node:sqlite';
import { initChargeStore, REPEAT_WINDOW_MS, registrableDomain } from './ojo-charges.js';
import { type Cobro, euros, mesDe } from './tools/gastos.js';

export const CIERRE_MENSUAL_SCOPE = 'cierre-mensual';
/** Hora local a partir de la que sale el cierre (la misma que el resumen diario). */
export const CIERRE_MENSUAL_HOUR = 8;
/** El total «sube» si supera al mes anterior en más de esto. */
export const SUBIDA_MIN_PCT = 10;

const NOMBRE_MES_LARGO = [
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
const NOMBRE_MES_CORTO = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
];

/** «2026-10» → «octubre de 2026». */
export function etiquetaMesLargo(ym: string): string {
  const [y, m] = ym.split('-');
  return `${NOMBRE_MES_LARGO[Number(m) - 1] ?? m} de ${y}`;
}

/** «2026-10» → «oct 2026» (la misma etiqueta corta de «Mis gastos»). */
export function etiquetaMesCorto(ym: string): string {
  const [y, m] = ym.split('-');
  return `${NOMBRE_MES_CORTO[Number(m) - 1] ?? m} ${y}`;
}

/** El mes anterior a «2026-11» es «2026-10» (enero → diciembre del año anterior). */
export function mesAnterior(ym: string): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** El mes que acaba de cerrar (el anterior al de `now`, en la zona del dueño). */
export function mesCerrado(now: number, timeZone: string): string {
  return mesAnterior(mesDe(now, timeZone));
}

export type MotivoRaro = 'subida' | 'nuevo' | 'repetido';

export interface CargoRaro {
  sender: string;
  cents: number;
  at: number;
  reason: MotivoRaro;
  medianCents: number | null;
}

export interface ComercioMes {
  comercio: string;
  cents: number;
  n: number;
}

export interface ComercioSubida extends ComercioMes {
  /** Total del mes anterior (0 = comercio nuevo este mes). */
  previoCents: number;
}

export interface ResumenMes {
  ym: string;
  /** Total del mes, con cada pedido repetido en 48 h contado una sola vez. */
  totalCents: number;
  n: number;
  porComercio: ComercioMes[];
  /** Cargos raros del mes según el Ojo (antes de quitar duplicados: el repetido sale). */
  raros: CargoRaro[];
}

function esRaro(reason: string | null | undefined): reason is MotivoRaro {
  return reason === 'subida' || reason === 'nuevo' || reason === 'repetido';
}

/**
 * Quita duplicados: mismo comercio, mismo importe y mismo asunto (subject_key) en
 * menos de 48 h es el mismo pedido contado dos veces por el correo (confirmación
 * + factura, o reenvío). Se queda el primero. Sin asunto no se puede afirmar que
 * sea el mismo pedido: no se quita nada.
 */
export function dedupCobros(cobros: readonly Cobro[]): Cobro[] {
  const kept: Cobro[] = [];
  for (const c of [...cobros].sort((a, b) => a.at - b.at)) {
    if (c.cents <= 0) continue;
    const sk = c.subjectKey;
    if (!sk) {
      kept.push(c);
      continue;
    }
    const dupe = kept.some(
      (k) =>
        k.subjectKey === sk &&
        registrableDomain(k.sender) === registrableDomain(c.sender) &&
        k.cents === c.cents &&
        c.at - k.at <= REPEAT_WINDOW_MS,
    );
    if (!dupe) kept.push(c);
  }
  return kept;
}

export function agregarMes(cobros: readonly Cobro[], ym: string, timeZone: string): ResumenMes {
  const delMes = cobros.filter((c) => mesDe(c.at, timeZone) === ym);
  const raros: CargoRaro[] = delMes
    .filter((c) => esRaro(c.reason))
    .map((c) => ({
      sender: c.sender,
      cents: c.cents,
      at: c.at,
      reason: c.reason as MotivoRaro,
      medianCents: c.medianCents ?? null,
    }))
    .sort((a, b) => b.at - a.at);
  const unicos = dedupCobros(delMes);
  const por = new Map<string, { cents: number; n: number }>();
  for (const c of unicos) {
    const k = registrableDomain(c.sender);
    const v = por.get(k) ?? { cents: 0, n: 0 };
    v.cents += c.cents;
    v.n++;
    por.set(k, v);
  }
  const porComercio = [...por]
    .map(([comercio, v]) => ({ comercio, cents: v.cents, n: v.n }))
    .sort((a, b) => b.cents - a.cents || a.comercio.localeCompare(b.comercio));
  return {
    ym,
    totalCents: unicos.reduce((a, c) => a + c.cents, 0),
    n: unicos.length,
    porComercio,
    raros,
  };
}

/** Comercios del mes que gastan más que el mes anterior (los que más suben). */
export function comerciosQueSuben(mes: ResumenMes, previo: ResumenMes, max = 3): ComercioSubida[] {
  const antes = new Map(previo.porComercio.map((c) => [c.comercio, c.cents]));
  return mes.porComercio
    .map((c) => ({ ...c, previoCents: antes.get(c.comercio) ?? 0 }))
    .filter((c) => c.cents > c.previoCents)
    .sort((a, b) => b.cents - b.previoCents - (a.cents - a.previoCents))
    .slice(0, max);
}

export interface CierreMensual {
  ym: string;
  anteriorYm: string;
  mes: ResumenMes;
  previo: ResumenMes;
  /** Diferencia del total frente al mes anterior, en céntimos. */
  deltaCents: number;
  /** % de subida/bajada del total, o null si el mes anterior no tuvo cobros. */
  deltaPct: number | null;
  subidas: ComercioSubida[];
  /** Hay algo que contar: cargos raros, subida del total o primer mes con cobros. */
  hayNovedad: boolean;
}

export function construirCierre(
  cobros: readonly Cobro[],
  now: number,
  timeZone: string,
): CierreMensual {
  const ym = mesCerrado(now, timeZone);
  const anteriorYm = mesAnterior(ym);
  const mes = agregarMes(cobros, ym, timeZone);
  const previo = agregarMes(cobros, anteriorYm, timeZone);
  const deltaCents = mes.totalCents - previo.totalCents;
  const deltaPct =
    previo.totalCents > 0 ? Math.round((deltaCents / previo.totalCents) * 1000) / 10 : null;
  const subidas = comerciosQueSuben(mes, previo);
  const sube =
    previo.totalCents > 0 && mes.totalCents > previo.totalCents * (1 + SUBIDA_MIN_PCT / 100);
  const hayNovedad =
    mes.raros.length > 0 || sube || (previo.totalCents === 0 && mes.totalCents > 0);
  return { ym, anteriorYm, mes, previo, deltaCents, deltaPct, subidas, hayNovedad };
}

/** Cobros que hacen falta para el cierre: mes cerrado, anterior y lo que va de mes. */
export function leerCobrosCierre(db: DatabaseSync, now: number): Cobro[] {
  initChargeStore(db);
  const desde = now - 3 * 31 * 86_400_000;
  return db
    .prepare(
      'SELECT sender, cents, at, subject_key AS subjectKey, reason, median_cents AS medianCents FROM vigilante_charges WHERE at >= ? AND at <= ? AND cents > 0 ORDER BY at ASC',
    )
    .all(desde, now) as unknown as Cobro[];
}

const NOTA =
  'Inferido de tus correos de cobro, no del banco: puede faltar algo o contar dos veces un mismo pago.';

/** «+23,5 %», «−12 %» o «igual» (la coma es la de es-ES). */
function pctTexto(pct: number | null): string {
  if (pct === null) return 'sin mes anterior con cobros';
  if (pct === 0) return 'igual que el mes anterior';
  const s = `${Math.abs(pct).toLocaleString('es-ES', { maximumFractionDigits: 1 })} %`;
  return pct > 0 ? `+${s} frente al mes anterior` : `−${s} frente al mes anterior`;
}

function motivoRaro(r: CargoRaro): string {
  if (r.reason === 'repetido')
    return 'mismo importe y asunto que otro correo suyo de hace menos de 48 h: ¿pedido repetido?';
  if (r.reason === 'subida' && r.medianCents !== null)
    return `más de 1,5 veces lo habitual (mediana ${euros(r.medianCents)})`;
  return 'primer cargo que veo de este remitente';
}

/** El texto del mensaje, a partir del cierre (sin base de datos: así se prueba). */
export function cierreMensualTexto(cierre: CierreMensual, timeZone: string): string {
  const { ym, mes, previo } = cierre;
  const n = (k: number): string => `${k} ${k === 1 ? 'cobro' : 'cobros'}`;
  if (mes.n === 0) {
    return `Cierre de ${etiquetaMesLargo(ym)}: sin cobros apuntados. ${NOTA}`;
  }
  const titulo = `Cierre de ${etiquetaMesLargo(ym)}: ${euros(mes.totalCents)} en ${n(mes.n)}.`;
  if (!cierre.hayNovedad) {
    // Sin novedad no se manda el informe entero: una línea basta.
    return `${titulo} Sin cargos raros ni subidas frente a ${etiquetaMesCorto(cierre.anteriorYm)}. ${NOTA}`;
  }
  const lines = [`📅 ${titulo}`];
  lines.push(
    `Total: ${euros(mes.totalCents)} (${etiquetaMesCorto(cierre.anteriorYm)}: ${euros(previo.totalCents)}, ${pctTexto(cierre.deltaPct)}).`,
  );
  if (cierre.subidas.length > 0) {
    lines.push('Dónde más sube:');
    for (const s of cierre.subidas)
      lines.push(
        `• ${s.comercio}: ${euros(s.cents)} (${s.previoCents === 0 ? 'nuevo este mes' : `antes ${euros(s.previoCents)}`}, ${n(s.n)})`,
      );
  }
  const top = mes.porComercio.slice(0, 3);
  if (top.length > 0) {
    lines.push(`Dónde más: ${top.map((c) => `${c.comercio} ${euros(c.cents)}`).join('; ')}.`);
  }
  if (mes.raros.length > 0) {
    lines.push('Cargos raros:');
    const fmt = new Intl.DateTimeFormat('es-ES', {
      timeZone,
      day: 'numeric',
      month: 'long',
    });
    for (const r of mes.raros.slice(0, 5))
      lines.push(
        `• ${registrableDomain(r.sender).slice(0, 60)}: ${euros(r.cents)}, ${motivoRaro(r)} — correo del ${fmt.format(new Date(r.at))}`,
      );
    if (mes.raros.length > 5) lines.push(`… y ${mes.raros.length - 5} más`);
  }
  lines.push(NOTA);
  return lines.join('\n');
}

export interface CierreMensualDeps {
  /** ¿Encendido? Normalmente `process.env.PA_BRIEFING === '1'` (mismo permiso). */
  enabled: () => boolean;
  now: () => Date;
  lastSent: () => number;
  markSent: (at: number) => void;
  /** Chat del DM del dueño verificado, o null (fail-closed: sin dueño no sale nada). */
  owner: () => string | null;
  send: (chatId: string, text: string) => Promise<boolean>;
  /** Cobros para agregar (el cableado usa `leerCobrosCierre`). */
  leerCobros: () => Cobro[];
  timeZone: () => string;
  warn?: (msg: string, meta?: Record<string, unknown>) => void;
}

export type CierreMensualStatus =
  | 'disabled'
  | 'not-due'
  | 'busy'
  | 'no-owner'
  | 'sent'
  | 'send-failed';

export interface CierreMensualResult {
  status: CierreMensualStatus;
  text?: string;
}

/**
 * Toca el cierre si el mes cerrado aún no se ha enviado este mes y ya son las
 * 08:00 hora local: el día 1 sale a las 8, y si el PC estaba apagado sale al
 * arrancar, cualquier día del mes. Que `lastSent` caiga en el mes en curso basta
 * para no repetirlo (un reinicio no lo reenvía).
 */
export function isCierreMensualDue(
  now: Date,
  lastSentMs: number,
  timeZone: string,
  earliestHour: number = CIERRE_MENSUAL_HOUR,
): boolean {
  if (lastSentMs > 0 && mesDe(lastSentMs, timeZone) === mesDe(now.getTime(), timeZone))
    return false;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  return hour >= earliestHour;
}

let inFlight = false;

/** Un tick del daemon: manda el cierre si toca. Nunca lanza. */
export async function runCierreMensualIfDue(deps: CierreMensualDeps): Promise<CierreMensualResult> {
  if (!deps.enabled()) return { status: 'disabled' };
  const now = deps.now();
  const tz = deps.timeZone();
  if (!isCierreMensualDue(now, deps.lastSent(), tz)) return { status: 'not-due' };
  if (inFlight) return { status: 'busy' };
  inFlight = true;
  try {
    const chatId = deps.owner();
    if (!chatId) return { status: 'no-owner' };
    let cobros: Cobro[];
    try {
      cobros = deps.leerCobros();
    } catch (err) {
      deps.warn?.('cierre mensual: no se pudieron leer los cobros', { err: String(err) });
      return { status: 'send-failed' };
    }
    const cierre = construirCierre(cobros, now.getTime(), tz);
    const text = cierreMensualTexto(cierre, tz);
    const ok = await deps.send(chatId, text).catch((err: unknown) => {
      deps.warn?.('cierre mensual: envío falló', { err: String(err) });
      return false;
    });
    if (!ok) return { status: 'send-failed', text };
    // Solo se marca enviado si salió: si falla, el siguiente tick lo reintenta.
    deps.markSent(now.getTime());
    return { status: 'sent', text };
  } finally {
    inFlight = false;
  }
}

/** Solo para tests: libera el cerrojo de envío en curso. */
export function _resetCierreMensualForTests(): void {
  inFlight = false;
}
