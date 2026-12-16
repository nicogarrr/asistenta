import { foldAccents } from '../text.js';

/** Un separador en una etiqueta («cable-usb») también delimita una palabra. */
export function memoryWords(text: string): string[] {
  return foldAccents(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Variantes regulares de número. Se generan en la consulta, nunca recortando
 * la nota por prefijo: una cifra o el nombre Ana deben coincidir enteros.
 * Las dos lecturas de -es cubren «trenes» y «coches».
 */
function variants(word: string): string[] {
  if (word.length < 3 || !/^\p{L}+$/u.test(word)) return [];
  const out = [word.endsWith('z') ? `${word.slice(0, -1)}ces` : `${word}s`];
  if (/[lrndj]$/.test(word)) out.push(`${word}es`);
  if (word.length >= 4 && /[aeiou]s$/.test(word)) out.push(word.slice(0, -1));
  if (word.length >= 5 && /[lrndj]es$/.test(word)) out.push(word.slice(0, -2));
  if (word.length >= 5 && word.endsWith('ces')) out.push(`${word.slice(0, -3)}z`);
  return out;
}

// Vocabulario cotidiano para cuando no hay un modelo semántico disponible.
// Un término relacionado solo aporta 1/4 de una coincidencia literal. No
// expandimos nombres propios, cantidades ni categorías enteras («salud»).
const related = new Map<string, string[]>();
for (const family of [
  'aviso alerta recordatorio reminder',
  'agenda calendario calendar',
  'reunion junta meeting',
  'cita appointment',
  'vuelo flight',
  'billete ticket boleto',
  'coche auto automovil car',
  'bicicleta bici bike',
  'trabajo empleo curro job',
  'teletrabaja teletrabajo remoto',
  'horario schedule',
  'domicilio residencia address',
  'alquiler arriendo renta',
  'correo email mail',
  'telefono movil celular phone',
  'ordenador computadora computador portatil laptop',
  'televisor television tv',
  'caduca expira vence',
  'caducidad expiracion vencimiento',
  'banco bancaria bancario bank',
  'musica musical music',
  'aprender estudiar',
  'mascota pet',
]) {
  const words = family.split(' ').flatMap((word) => [word, ...variants(word)]);
  for (const word of words) related.set(word, words);
}

/**
 * Compilar una vez por búsqueda, incluso con un documento largo como consulta.
 * El coste por nota depende de sus palabras, no del tamaño de la pregunta.
 * Un término repetido, en plural o también en una etiqueta cuenta una sola vez.
 */
export function compileTerms(tokens: readonly string[], tagWeight = 1) {
  const exact = new Set(tokens);
  const aliases = new Map<string, string>();
  const nearby = new Map<string, string>();
  for (const token of exact) {
    for (const alias of variants(token)) aliases.set(alias, token);
    for (const other of related.get(token) ?? []) nearby.set(other, token);
  }
  return (words: readonly string[], tags: readonly string[]): number => {
    if (!exact.size) return 0;
    const hits = new Map<string, number>();
    const add = (word: string, weight: number) => {
      const token = exact.has(word) ? word : (aliases.get(word) ?? nearby.get(word));
      if (token === undefined) return;
      const value = token === word ? weight : aliases.has(word) ? weight / 2 : weight / 4;
      if (value > (hits.get(token) ?? 0)) hits.set(token, value);
    };
    for (const word of words) add(word, 1);
    for (const tag of tags) add(tag, tagWeight);
    let score = 0;
    for (const value of hits.values()) score += value;
    return score;
  };
}
