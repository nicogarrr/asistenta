import { isMemoryTerm } from '../memory.js';
import { memoryWords } from './lexical.js';

/**
 * Solo el texto que se muestra, no etiquetas, ids, fechas ni el score de
 * recuperación. Una paráfrasis o un valor implícito también pueden responder:
 * esto no es una decisión de relevancia ni una prueba de veracidad.
 */
export function compilePartialCoverage(query: string) {
  const terms = new Set(memoryWords(query).filter(isMemoryTerm));
  return (text: string): boolean => {
    if (terms.size < 2) return false;
    const words = new Set(memoryWords(text));
    let matched = 0;
    for (const word of words) if (terms.has(word)) matched++;
    return matched > 0 && matched < terms.size;
  };
}

const hint =
  'Cobertura literal parcial en alguna nota: comprueba el dato en el texto. El nombre por sí solo no basta.';

/** Un aviso como máximo. Nunca recorta ni desplaza una cita para hacerlo caber. */
export function withCoverageHint(body: string, partial: boolean, cap = Infinity): string {
  if (!partial || body.length + (body ? 1 : 0) + hint.length > cap) return body;
  return body ? `${body}\n${hint}` : hint;
}
