/**
 * Ahorro, pieza 4: el texto de una propuesta de baja, como función pura.
 *
 * Solo texto para el chat: importe, periodo, coste al año, próximo cargo, motivo y las
 * condiciones que consten en el correo. No hay botón ni orden de cancelar, y el texto
 * dice que no se cancela nada sin que Nico lo pida. Todo se presenta como «inferido del
 * correo»: es una lectura heurística, no un hecho bancario.
 *
 * Lo que llega del correo (remitente, condiciones) no es de fiar: se reduce a un dominio
 * o se limpia (sin enlaces, sin saltos de línea, recortado) antes de ponerlo en el chat.
 */

import type { Period, Subscription } from './detector.js';

export type Motivo = 'sin_uso' | 'subida' | 'duplicada' | 'revisar';

export interface PropuestaInput {
  sub: Subscription;
  motivo: Motivo;
  /** Qué se ve (o no) en el correo sobre el uso, p. ej. «ningún correo de actividad en 90 días». */
  usoEstimado?: string;
  /** Condiciones leídas del correo (permanencia, aviso previo…). Texto no fiable. */
  condiciones?: readonly string[];
}

const PERIODS_PER_YEAR: Record<Period, number> = { semanal: 52, mensual: 12, anual: 1 };
const MAX_CONDICIONES = 3;
const MAX_CONDICION_CHARS = 140;

export function formatCents(cents: number): string {
  const whole = Math.floor(cents / 100);
  const rest = String(cents % 100).padStart(2, '0');
  return `${String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${rest} €`;
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getUTCFullYear()}`;
}

/** Un remitente es un dominio: nada más que letras, números, puntos y guiones. */
function safeMerchant(raw: string): string {
  const first = raw.split(/\s/)[0] ?? '';
  const clean = first.toLowerCase().replace(/[^a-z0-9.-]/g, '');
  return clean || 'un comercio';
}

function cleanText(raw: string): string {
  return raw
    .replace(/https?:\/\/\S*/gi, '')
    .replace(/\bwww\.\S*/gi, '')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CONDICION_CHARS);
}

const MOTIVOS: Record<Motivo, string> = {
  sin_uso: 'Motivo: no veo señales de uso en tu correo (puede que la uses sin que deje correo).',
  subida: 'Motivo: el cargo parece haber subido de precio.',
  duplicada: 'Motivo: parece repetida con otra suscripción tuya.',
  revisar: 'Motivo: te la enseño para que decidas si te sigue compensando.',
};

export function redactarPropuesta(input: PropuestaInput): string {
  const { sub } = input;
  const lines: string[] = [];
  lines.push(`💸 ${safeMerchant(sub.merchant)}`);
  if (sub.cents === null) {
    lines.push('Importe: no he podido leerlo con seguridad en el correo.');
  } else {
    const periodo = sub.period ? ` (${sub.period})` : '';
    lines.push(`Importe: ${formatCents(sub.cents)}${periodo}`);
    if (sub.period) {
      lines.push(`Al año: ${formatCents(sub.cents * PERIODS_PER_YEAR[sub.period])}`);
    }
  }
  if (sub.nextEstimatedAt === null) {
    lines.push('Próximo cargo: no tengo una fecha.');
  } else {
    lines.push(
      `Próximo cargo: ${formatDate(sub.nextEstimatedAt)}${sub.estimated ? ' (estimado)' : ''}`,
    );
  }
  lines.push(MOTIVOS[input.motivo]);
  const uso = input.usoEstimado ? cleanText(input.usoEstimado) : '';
  if (uso) lines.push(`Uso: ${uso} (estimado).`);
  const condiciones = (input.condiciones ?? [])
    .map(cleanText)
    .filter((c) => c.length > 0)
    .slice(0, MAX_CONDICIONES);
  if (condiciones.length > 0) {
    lines.push('Condiciones que constan en el correo:');
    for (const c of condiciones) lines.push(`- ${c}`);
  }
  if (sub.confidence === 'media') {
    lines.push('Confianza media: no estoy seguro de que sea una suscripción fija.');
  }
  lines.push(
    'Todo inferido del correo, no de tu banco. No voy a cancelar nada sin que me lo pidas tú.',
  );
  return lines.join('\n');
}
