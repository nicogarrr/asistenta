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

export const PERIODS_PER_YEAR: Record<Period, number> = { semanal: 52, mensual: 12, anual: 1 };
const MAX_CONDICIONES = 3;
const MAX_CONDICION_CHARS = 140;

export function formatCents(cents: number): string {
  const whole = Math.floor(cents / 100);
  const rest = String(cents % 100).padStart(2, '0');
  return `${String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${rest} €`;
}

export function formatDate(ms: number): string {
  const d = new Date(ms);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getUTCFullYear()}`;
}

/** Un remitente es un dominio: nada más que letras, números, puntos y guiones. */
export function safeMerchant(raw: string): string {
  const first = raw.split(/\s/)[0] ?? '';
  const clean = first.toLowerCase().replace(/[^a-z0-9.-]/g, '');
  return clean || 'un comercio';
}

const LINK_MARK = '[enlace quitado]';
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  period: '.',
  dot: '.',
  colon: ':',
  sol: '/',
  commat: '@',
  lpar: '(',
  rpar: ')',
  lsqb: '[',
  rsqb: ']',
  nbsp: ' ',
};

function decodeEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_, h: string) => safeChar(Number.parseInt(h, 16)))
    .replace(/&#(\d{1,7});?/g, (_, d: string) => safeChar(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n: string) => NAMED_ENTITIES[n.toLowerCase()] ?? m);
}

function safeChar(code: number): string {
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
}

/**
 * El texto sale de un correo externo: no puede traer nada que el chat convierta en un
 * enlace o en una ruta de cancelación (esquemas, emails, dominios con o sin ruta, IPs),
 * ni con mayúsculas, espacios, corchetes, entidades o caracteres invisibles.
 */
function stripLinks(raw: string): string {
  let t = decodeEntities(raw)
    .normalize('NFKC')
    // Controles e invisibles se QUITAN (no se cambian por espacio: partirían el dominio);
    // los espacios de cualquier tipo se normalizan a uno.
    .replace(/\p{Cf}/gu, '')
    .replace(/[^\P{Cc}\s]/gu, '')
    .replace(/[\s\p{Zs}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\[\s*(?:\.|dot)\s*\]|\(\s*(?:\.|dot)\s*\)|\{\s*(?:\.|dot)\s*\}/gi, '.');
  const label = '[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]*[\\p{L}\\p{N}])?';
  const patterns = [
    // cualquier esquema: xxx://..., mailto:..., javascript:..., tel:...
    /\b[a-z][a-z0-9+.-]*:\/\/\S*/giu,
    /\b[a-z][a-z0-9+.-]*:(?![\s\d])\S*/giu,
    /\S+@\S+/gu,
    /\b\d{1,3}(?:\.\d{1,3}){3}(?:\/\S*)?/gu,
    // dominio con TLD de letras (admite «evil . example»), con o sin ruta
    new RegExp(
      `(?<![\\p{L}\\p{N}@.-])${label}(?:(?: \\. | \\.|\\.)${label})*(?: \\. | \\.|\\.)\\p{L}{2,}(?![\\p{L}\\p{N}])(?:\\/\\S*)?`,
      'giu',
    ),
    /\bwww\.\S*/giu,
  ];
  const mark = (re: RegExp) => {
    t = t.replace(re, ` ${LINK_MARK} `);
  };
  // Primero las URL con «://» completas; después IPv6 (antes que el esquema simple, que se
  // comería «db8:» de «2001:db8::1» y dejaría restos); por último el resto.
  mark(patterns[0] as RegExp);
  // IPv6 (con o sin corchetes, puerto y ruta). Una hora como 10:30:45 no lo es: hace falta
  // «::», una letra a-f o 7 grupos.
  t = t.replace(
    /(?<![\p{L}\p{N}:])\[?[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}\]?(?::\d+)?(?:\/\S*)?/giu,
    (m) => {
      const core = m.replace(/[[\]]/g, '');
      const looksV6 =
        core.includes('::') || /[a-f]/i.test(core) || (core.match(/:/g) ?? []).length >= 7;
      return looksV6 ? ` ${LINK_MARK} ` : m;
    },
  );
  for (const re of patterns.slice(1)) mark(re);
  return t;
}

function cleanText(raw: string): string {
  return stripLinks(raw)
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
  if (sub.confidence === 'baja') {
    lines.push(
      'Confianza baja: posible cargo recurrente, no una suscripción confirmada. Confírmalo tú antes de decidir nada.',
    );
  } else if (sub.confidence === 'media') {
    lines.push('Confianza media: no estoy seguro de que sea una suscripción fija.');
  }
  lines.push(
    'Todo inferido del correo, no de tu banco. No voy a cancelar nada sin que me lo pidas tú.',
  );
  return lines.join('\n');
}
