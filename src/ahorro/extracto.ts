/**
 * Ahorro, pieza B: de un extracto bancario en CSV que Nico aporta a señales de cargo.
 * Puro: sin red, sin base de datos y sin guardar el texto. Solo lee el texto que se le da.
 *
 * Misma disciplina que el detector de correo: un importe o una fecha que no se leen sin
 * ambigüedad dejan la fila fuera (y se cuenta en `descartadas`); nunca se adivinan. Un
 * extracto SÍ es un hecho bancario, pero el comercio sale del concepto libre del banco, así
 * que «es una suscripción» sigue siendo una lectura heurística: las señales van `neutral`
 * (sin palabra de suscripción ni periodo) y `groupSubscriptions` pide 3 cargos iguales a
 * intervalo regular antes de fiarse.
 *
 * Qué cuenta: importes NEGATIVOS (o la columna de cargos) son cargos; un importe positivo
 * con palabra de devolución es un reembolso; el resto (ingresos) se ignora.
 * Fechas: día/mes/año (formato español) o año-mes-día. Divisa: se asume euro; el CSV no la
 * dice y una columna de divisa distinta de EUR descarta la fila.
 */

import { createHash } from 'node:crypto';
import { foldAccents } from '../text.js';
import type { Signal } from './detector.js';

export const MAX_EXTRACTO_CHARS = 5_000_000;
export const MAX_EXTRACTO_FILAS = 20_000;

export interface ResultadoExtracto {
  signals: Signal[];
  /** Filas de datos leídas. */
  filas: number;
  /** Filas que no entran por cada motivo; ninguna se adivina. */
  descartadas: { importe: number; fecha: number; divisa: number; sinConcepto: number };
  /** Ingresos y filas a cero: se leen bien, pero no son cargos ni reembolsos. */
  ignoradas: number;
  /** `true` si una comilla quedó sin cerrar: el resto del fichero se leyó como UN campo. No se descarta en silencio. */
  comillaSinCerrar: boolean;
  /** `true` si había más de `MAX_EXTRACTO_FILAS` filas y las últimas no se leyeron. */
  truncado: boolean;
  /** Formato de fecha asumido para «a/b/año»: día/mes (español). El CSV no lo declara. */
  formatoFecha: 'dd/mm/aaaa';
  /** Fechas leídas con día <= 12 en formato «a/b/año»: las que serían otra fecha si fuera mes/día. */
  fechasConDiaMenorQue13: number;
  /** Texto fijo si el CSV no se pudo interpretar. */
  error?: string;
}

const REFUND_RE = /\b(devolucion|reembolso|abono|refund)\b/;
const NOISE = new Set([
  'compra',
  'tarj',
  'tarjeta',
  'recibo',
  'domiciliacion',
  'domiciliado',
  'adeudo',
  'pago',
  'sepa',
  'ref',
  'num',
  'nro',
  'trans',
  'transferencia',
  'cargo',
  'com',
  'www',
  'the',
  'por',
  'de',
  'del',
  'en',
  'a',
]);

/**
 * CSV completo respetando comillas: un campo entre comillas puede llevar el delimitador,
 * comillas dobles escapadas («""») y saltos de línea. Devuelve filas de celdas sin recortar
 * vacías al final del texto.
 */
function parseCsv(text: string, delimiter: string): { rows: string[][]; sinCerrar: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  const endRow = () => {
    row.push(cur.trim());
    cur = '';
    if (row.some((c) => c !== '')) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(cur.trim());
      cur = '';
    } else if (ch === '\n') endRow();
    else if (ch !== '\r') cur += ch;
  }
  const sinCerrar = quoted;
  endRow();
  return { rows, sinCerrar };
}

function detectDelimiter(header: string): string {
  let best = ';';
  let max = -1;
  for (const d of [';', '\t', ',']) {
    const n = header.split(d).length;
    if (n > max) {
      max = n;
      best = d;
    }
  }
  return best;
}

/**
 * Importe estricto en euros con signo opcional: «-12,99», «12.99», «-1.234,56», «-9». Cualquier
 * otra forma (paréntesis, divisa pegada, miles ambiguos) es `null`.
 */
export function parseImporteExtracto(raw: string): number | null {
  const t = raw.trim().replace(/^\+/, '');
  const m = /^(-?)(\d{1,3}(?:\.\d{3})+,\d{2}|\d{1,7}(?:[.,]\d{2})?)$/.exec(t);
  if (!m) return null;
  const body = m[2] as string;
  // Los miles solo se aceptan con coma decimal («1.234,56»); «1.234» ya no casa arriba.
  const digits = body.includes(',') ? body.replace(/\./g, '').replace(',', '.') : body;
  const cents = Math.round(Number(digits) * 100);
  if (!Number.isFinite(cents)) return null;
  return m[1] ? -cents : cents;
}

/** Fecha a UTC 00:00: día/mes/año (año de 2 o 4 cifras) o año-mes-día; `null` si no existe. */
export function parseFechaExtracto(raw: string): number | null {
  const t = raw.trim();
  let d: number;
  let mo: number;
  let y: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  const es = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(t);
  if (iso) {
    y = Number(iso[1]);
    mo = Number(iso[2]);
    d = Number(iso[3]);
  } else if (es) {
    d = Number(es[1]);
    mo = Number(es[2]);
    y = Number(es[3]);
    if ((es[3] as string).length === 2) y += 2000;
  } else return null;
  const at = Date.UTC(y, mo - 1, d);
  const back = new Date(at);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d)
    return null;
  return at;
}

/** «a/b/año» con día <= 12: sería otra fecha si el banco usara mes/día. El formato año-mes-día no cuenta. */
function diaMenorQue13(raw: string): boolean {
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(raw.trim());
  return m !== null && Number(m[1]) <= 12;
}

/** Comercio estable a partir del concepto libre del banco: sin números, sin ruido de operación. */
export function comercioDeConcepto(concepto: string): string | null {
  const words = foldAccents(concepto)
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !NOISE.has(w));
  if (words.length === 0) return null;
  return `extracto:${words.slice(0, 2).join(' ')}`;
}

function col(header: string[], ...names: RegExp[]): number {
  for (const re of names) {
    const i = header.findIndex((h) => re.test(h));
    if (i >= 0) return i;
  }
  return -1;
}

export function parseExtractoCsv(text: string): ResultadoExtracto {
  const empty = (error?: string): ResultadoExtracto => ({
    signals: [],
    filas: 0,
    descartadas: { importe: 0, fecha: 0, divisa: 0, sinConcepto: 0 },
    ignoradas: 0,
    truncado: false,
    comillaSinCerrar: false,
    formatoFecha: 'dd/mm/aaaa',
    fechasConDiaMenorQue13: 0,
    ...(error ? { error } : {}),
  });
  if (text.length > MAX_EXTRACTO_CHARS) return empty('extracto demasiado grande');
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/).find((l) => l.trim() !== '');
  if (firstLine === undefined) return empty('extracto vacío');
  const delimiter = detectDelimiter(firstLine);
  const parsed = parseCsv(clean, delimiter);
  const all = parsed.rows;
  const header = (all[0] ?? []).map((h) => foldAccents(h).toLowerCase());
  const iDate = col(header, /^fecha (de )?operacion$/, /^fecha/, /^date/, /^f\. ?operacion/);
  const iText = col(header, /^concepto/, /^descripcion/, /^description/, /^detalle/, /^movimiento/);
  const iAmount = col(header, /^importe/, /^amount/, /^cantidad/);
  const iDebit = col(header, /^cargo/, /^debe$/, /^debit/);
  const iCredit = col(header, /^abono/, /^haber$/, /^credit/);
  const iCurrency = col(header, /^divisa/, /^moneda/, /^currency/);
  if (iDate < 0 || iText < 0 || (iAmount < 0 && iDebit < 0)) {
    return empty('cabecera no reconocida: hacen falta fecha, concepto e importe (o cargo)');
  }
  const res = empty();
  const data = all.slice(1);
  res.truncado = data.length > MAX_EXTRACTO_FILAS;
  res.comillaSinCerrar = parsed.sinCerrar;
  for (const cells of data.slice(0, MAX_EXTRACTO_FILAS)) {
    res.filas++;
    if (iCurrency >= 0 && foldAccents(cells[iCurrency] ?? '').toUpperCase() !== 'EUR') {
      res.descartadas.divisa++;
      continue;
    }
    const rawDate = cells[iDate] ?? '';
    const at = parseFechaExtracto(rawDate);
    if (at === null) {
      res.descartadas.fecha++;
      continue;
    }
    if (diaMenorQue13(rawDate)) res.fechasConDiaMenorQue13++;
    let signed: number | null;
    if (iAmount >= 0) signed = parseImporteExtracto(cells[iAmount] ?? '');
    else {
      const debit = (cells[iDebit] ?? '').trim();
      const credit = iCredit >= 0 ? (cells[iCredit] ?? '').trim() : '';
      if (debit !== '') {
        const v = parseImporteExtracto(debit);
        signed = v === null ? null : -Math.abs(v);
      } else if (credit !== '') {
        // Un abono negativo es ambiguo (¿cargo mal puesto, o corrección?): no se adivina.
        const v = parseImporteExtracto(credit);
        signed = v === null || v < 0 ? null : v;
      } else signed = 0;
    }
    if (signed === null) {
      res.descartadas.importe++;
      continue;
    }
    const concepto = cells[iText] ?? '';
    const merchant = comercioDeConcepto(concepto);
    if (signed === 0) {
      res.ignoradas++;
      continue;
    }
    const folded = foldAccents(concepto).toLowerCase();
    const isRefund = signed > 0 && REFUND_RE.test(folded);
    if (signed > 0 && !isRefund) {
      res.ignoradas++;
      continue;
    }
    if (!merchant) {
      res.descartadas.sinConcepto++;
      continue;
    }
    // El índice de fila entra en el id: dos filas idénticas (dos cargos el mismo día) son dos cargos.
    const id = createHash('sha256').update(`${at}|${signed}|${folded}|${res.filas}`).digest('hex');
    res.signals.push({
      kind: isRefund ? 'refund' : 'charge',
      merchant,
      cents: Math.abs(signed),
      period: null,
      at,
      msgId: `extracto:${id.slice(0, 24)}`,
      neutral: true,
      // Un abono en el extracto es dinero ya ingresado, no un anuncio.
      ...(isRefund ? { refundDone: true } : {}),
    });
  }
  return res;
}
