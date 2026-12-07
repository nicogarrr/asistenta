/**
 * Ahorro, pieza 1: de un correo a una señal de suscripción, y de varias señales a las
 * suscripciones recurrentes. Puro: sin red, sin base de datos y sin tocar ninguna cuenta.
 *
 * Reutiliza la lectura estricta de importes y de remitente del vigilante de cargos
 * (`ojo-charges.ts`): un importe ilegible, ambiguo (varios) o en otra divisa NO se
 * adivina, queda en `null`. Todo lo que sale de aquí es una lectura heurística del
 * correo («inferido del correo»), no un hecho bancario; las fechas calculadas por
 * intervalo van marcadas `estimated: true`. Esta pieza no cancela nada ni propone nada:
 * solo lee.
 */

import type { MailMessage } from '../mail/types.js';
import { scanMoney, senderKey } from '../ojo-charges.js';
import { foldAccents } from '../text.js';

export type SignalKind = 'charge' | 'renewal_notice' | 'trial_end' | 'refund' | 'cancellation';
export type Period = 'semanal' | 'mensual' | 'anual';

export interface Signal {
  kind: SignalKind;
  /** Remitente estable (dominio registrable). */
  merchant: string;
  /** Importe en céntimos de euro; `null` si no se pudo leer sin ambigüedad. */
  cents: number | null;
  /** Periodo que dice el propio correo; `null` si no lo dice. */
  period: Period | null;
  at: number;
  msgId: string;
  /** `true` si el correo no dice ni «suscripción» ni un periodo: un cargo suelto, sin pruebas. */
  neutral?: boolean;
  /** Qué se cobra (tarjeta, producto o asunto normalizado); distingue compras del mismo remitente. */
  descriptor?: string;
  /** `true` si el descriptor sale de un dato explícito (tarjeta, producto) y no solo del asunto. */
  strongDescriptor?: boolean;
  /**
   * Solo en `refund`: `true` si el correo dice que el dinero YA se devolvió («hemos abonado»,
   * «refund issued»); `false` si solo lo anuncia o lo promete («te devolveremos», «solicitud
   * recibida»); ausente si no se sabe (filas guardadas antes de que existiera la columna).
   */
  refundDone?: boolean;
  /** Fecha explícita de la próxima renovación o del fin de prueba (UTC, 00:00). */
  renewsAt?: number;
}

export interface Subscription {
  merchant: string;
  cents: number | null;
  period: Period | null;
  confidence: 'alta' | 'media' | 'baja';
  /** Cargos que sostienen la lectura. */
  charges: number;
  lastAt: number | null;
  nextEstimatedAt: number | null;
  /** `true` si la fecha sale de sumar el periodo; `false` si el correo la dice. */
  estimated: boolean;
}

const DAY = 86_400_000;
const PERIOD_DAYS: Record<Period, number> = { semanal: 7, mensual: 30, anual: 365 };

const PROMO_RE = /\b(oferta|descuento|promocion|black friday|cupon|rebajas|sorteo|gana|ahorra)\b/;
const REFUND_RE = /\b(reembols\w*|devolucion|abono|refund\w*)\b/;
/** Baja YA hecha, en pasado o participio: «tu suscripción ha sido cancelada», «baja confirmada». */
const CANCEL_RE =
  /\b(baja (confirmada|completada|tramitada|realizada)|cancelacion (confirmada|completada|tramitada|realizada)|hemos cancelado tu|tu (suscripcion|membresia|plan|cuenta) (ha sido|se ha) (cancelad[ao]|dad[ao] de baja)|has cancelado tu|your (subscription|membership|plan) (has been|was) cancel+ed|we(?:'ve| have) cancel+ed your|cancellation (is )?confirmed)\b/;
/** Lo contrario con las mismas palabras: «no hemos cancelado tu suscripción». No es una baja. */
const NO_CANCEL_RE = /\bno (hemos|has) cancelado tu\b/;
/** El dinero YA se devolvió: «hemos abonado», «se ha devuelto», «refund issued». */
const REFUND_DONE_RE =
  /\b(hemos (abonado|devuelto|reembolsado|ingresado)|se ha (abonado|devuelto|reembolsado|ingresado)|ha sido (abonad|devuelt|reembolsad|ingresad)[ao]|reembolso (completado|realizado|emitido|procesado|efectuado)|abono (realizado|emitido|efectuado)|(has been|was) refunded|we(?:'ve| have) (issued|processed|refunded)|refund (has been |was )?(issued|processed|completed))\b/;
/** Con las mismas palabras pero negado: «aún no se ha devuelto». */
const NOT_DONE_RE =
  /\bno (se |te )?(ha|hemos|han)\b[^.]{0,20}(abonad|devuelt|reembolsad|ingresad|refunded)/;
const TRIAL_RE = /\b(prueba gratuita|periodo de prueba|free trial|trial)\b/;
const RENEW_RE =
  /\b(se renovara|renovacion automatica|proxima renovacion|renovaremos|will renew|renews|next billing|auto-?renew\w*)\b/;
const CHARGE_RE =
  /\b(hemos cobrado|te hemos cobrado|se ha cobrado|cobro|cargo|recibo|factura|pago recibido|payment received|receipt|invoice|billed|charged)\b/;
const SUBSCRIPTION_RE = /\b(suscripcion|subscription|membresia|membership|plan)\b/;

const PERIODS: Array<[Period, RegExp]> = [
  ['anual', /\b(anual|al an[oñ]o|cada an[oñ]o|yearly|annual\w*|per year|\/an[oñ]o)\b/],
  ['mensual', /\b(mensual|al mes|cada mes|monthly|per month|\/mes)\b/],
  ['semanal', /\b(semanal|cada semana|weekly|per week|\/semana)\b/],
];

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

function fold(value: string): string {
  return foldAccents(value).toLowerCase().replace(/\s+/g, ' ');
}

const CARD_RE = /(?:terminad[ao]s? en|ending in|ultimos digitos|\*{2,}|x{2,})\s*(\d{4})\b/;
const PRODUCT_RE = /\b(?:producto|descripcion|concepto|servicio|product|item):?\s+([^.,;\n]{3,40})/;

/** Asunto sin números, meses ni signos: «Recibo de marzo 2026 nº 5» -> «recibo de n». */
function subjectKey(subject: string): string {
  return fold(subject)
    .replace(new RegExp(`\\b(${MONTHS.join('|')})\\b`, 'g'), ' ')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

function descriptorOf(subject: string, folded: string): { text: string; strong: boolean } | null {
  const parts: string[] = [];
  const card = CARD_RE.exec(folded);
  if (card) parts.push(`tarjeta ${card[1]}`);
  const product = PRODUCT_RE.exec(folded);
  if (product) parts.push(`producto ${(product[1] ?? '').trim()}`);
  if (parts.length > 0) return { text: parts.join(' | '), strong: true };
  const key = subjectKey(subject);
  return key.length >= 4 ? { text: key, strong: false } : null;
}

function periodOf(folded: string): Period | null {
  for (const [period, re] of PERIODS) if (re.test(folded)) return period;
  return null;
}

function utc(y: number, m: number, d: number): number | null {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = Date.UTC(y, m - 1, d);
  return new Date(t).getUTCDate() === d ? t : null;
}

/** Primera fecha explícita («15/03/2027», «2 de febrero de 2026»), o null. */
function explicitDate(folded: string): number | null {
  const num = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/.exec(folded);
  if (num) return utc(Number(num[3]), Number(num[2]), Number(num[1]));
  const txt = new RegExp(`\\b(\\d{1,2}) de (${MONTHS.join('|')}) de (\\d{4})\\b`).exec(folded);
  if (txt) return utc(Number(txt[3]), MONTHS.indexOf(txt[2] ?? '') + 1, Number(txt[1]));
  return null;
}

export function detectSignal(message: MailMessage): Signal | null {
  const merchant = senderKey(message.from ?? '');
  if (!merchant) return null;
  const raw = `${message.subject ?? ''} ${message.text ?? ''}`;
  const folded = fold(raw);
  if (PROMO_RE.test(folded)) return null;
  const period = periodOf(folded);
  // Sin palabra de suscripción ni periodo, un cargo es un candidato neutro: por sí solo no
  // es suscripción (groupSubscriptions pide 2+ iguales a intervalo regular). Los avisos de
  // renovación, las pruebas y los reembolsos sí necesitan la palabra o el periodo.
  const neutral = !period && !SUBSCRIPTION_RE.test(folded);
  let kind: SignalKind | null = null;
  if (CANCEL_RE.test(folded) && !NO_CANCEL_RE.test(folded)) kind = 'cancellation';
  else if (REFUND_RE.test(folded)) kind = 'refund';
  else if (TRIAL_RE.test(folded)) kind = 'trial_end';
  else if (RENEW_RE.test(folded)) kind = 'renewal_notice';
  else if (CHARGE_RE.test(folded)) kind = 'charge';
  if (!kind) return null;
  if (neutral && kind !== 'charge') return null;
  const money = scanMoney(raw);
  const cents = !money.bad && money.cents.length === 1 ? (money.cents[0] as number) : null;
  const signal: Signal = { kind, merchant, cents, period, at: message.at, msgId: message.id };
  const desc = kind === 'charge' ? descriptorOf(message.subject ?? '', folded) : null;
  if (neutral) signal.neutral = true;
  if (kind === 'refund') {
    signal.refundDone = REFUND_DONE_RE.test(folded) && !NOT_DONE_RE.test(folded);
  }
  if (desc) {
    signal.descriptor = desc.text;
    signal.strongDescriptor = desc.strong;
  }
  if (kind === 'renewal_notice' || kind === 'trial_end') {
    const when = explicitDate(folded);
    // Una fecha anterior al propio correo (factura pasada, historial) no es la próxima renovación.
    const day = Math.floor(message.at / DAY) * DAY;
    if (when !== null && when >= day) signal.renewsAt = when;
  }
  return signal;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

function periodOfGapDays(days: number): Period | null {
  if (days >= 6 && days <= 8) return 'semanal';
  if (days >= 26 && days <= 35) return 'mensual';
  if (days >= 350 && days <= 380) return 'anual';
  return null;
}

/** Cargos con el importe más repetido de un comercio, y su periodo si es regular. */
function recurringCharges(
  charges: Signal[],
): { cents: number; list: Signal[]; period: Period; weak: boolean } | null {
  // Un cargo sin periodo declarado (candidato neutro) se agrupa también por descriptor:
  // dos compras distintas del mismo remitente no son una suscripción. Los que declaran
  // periodo se agrupan por importe, como siempre.
  const count = new Map<string, Signal[]>();
  for (const c of charges) {
    if (c.cents === null) continue;
    const key = `${c.cents}|${c.neutral ? (c.descriptor ?? '') : ''}`;
    count.set(key, [...(count.get(key) ?? []), c]);
  }
  let best: { cents: number; list: Signal[]; weak: boolean } | null = null;
  for (const list of count.values()) {
    const weak = list.every((c) => c.neutral === true);
    // Sin un dato explícito (tarjeta, producto) hacen falta 3 cargos para fiarse.
    const min = weak && !list.some((c) => c.strongDescriptor) ? 3 : 2;
    if (list.length >= min && (!best || list.length > best.list.length)) {
      best = { cents: list[0]?.cents as number, list, weak };
    }
  }
  if (!best) return null;
  const list = [...best.list].sort((a, b) => a.at - b.at);
  const gaps = list.slice(1).map((c, i) => (c.at - (list[i] as Signal).at) / DAY);
  const period = periodOfGapDays(median(gaps));
  if (!period || gaps.some((g) => periodOfGapDays(g) !== period)) return null;
  return { cents: best.cents, list, period, weak: best.weak };
}

export function groupSubscriptions(signals: readonly Signal[]): Subscription[] {
  const byMerchant = new Map<string, Signal[]>();
  for (const s of signals) byMerchant.set(s.merchant, [...(byMerchant.get(s.merchant) ?? []), s]);
  const out: Subscription[] = [];
  for (const [merchant, all] of byMerchant) {
    const seen = new Set<string>();
    const sigs = all.filter((s) => {
      if (seen.has(s.msgId)) return false;
      seen.add(s.msgId);
      return true;
    });
    const charges = sigs.filter((s) => s.kind === 'charge');
    const notices = sigs
      .filter(
        (s) => (s.kind === 'renewal_notice' || s.kind === 'trial_end') && s.renewsAt !== undefined,
      )
      .sort((a, b) => b.at - a.at);
    const rec = recurringCharges(charges);
    const notice = notices[0];
    let sub: Subscription | null = null;
    if (rec) {
      const last = rec.list[rec.list.length - 1] as Signal;
      sub = {
        merchant,
        cents: rec.cents,
        period: rec.period,
        confidence: rec.weak ? 'baja' : rec.list.length >= 3 ? 'alta' : 'media',
        charges: rec.list.length,
        lastAt: last.at,
        nextEstimatedAt: last.at + PERIOD_DAYS[rec.period] * DAY,
        estimated: true,
      };
    } else {
      const declared = charges
        .filter((c) => c.period !== null && c.cents !== null)
        .sort((a, b) => b.at - a.at)[0];
      if (declared) {
        sub = {
          merchant,
          cents: declared.cents,
          period: declared.period,
          confidence: 'media',
          charges: charges.length,
          lastAt: declared.at,
          nextEstimatedAt: declared.period
            ? declared.at + PERIOD_DAYS[declared.period] * DAY
            : null,
          estimated: true,
        };
      } else if (notice) {
        sub = {
          merchant,
          cents: notice.cents,
          period: notice.period,
          confidence: 'media',
          charges: charges.length,
          lastAt: charges.length ? Math.max(...charges.map((c) => c.at)) : null,
          nextEstimatedAt: null,
          estimated: false,
        };
      }
    }
    if (!sub) continue;
    // Una fecha que dice el propio correo manda sobre la que se calcula.
    if (notice && notice.renewsAt !== undefined && notice.renewsAt > (sub.lastAt ?? 0)) {
      sub.nextEstimatedAt = notice.renewsAt;
      sub.estimated = false;
      sub.cents = sub.cents ?? notice.cents;
      sub.period = sub.period ?? notice.period;
    }
    out.push(sub);
  }
  return out;
}
