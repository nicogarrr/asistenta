import { foldAccents } from '../text.js';

/** Misma normalizacion en todo el modulo: acentos, mayusculas y espacios fuera. */
export function foldText(text: string): string {
  return foldAccents(text).replace(/\s+/g, ' ').trim();
}

function tokens(text: string): Set<string> {
  return new Set(
    foldText(text)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((t) => t.length > 1),
  );
}

export function tokenJaccard(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / (ta.size + tb.size - shared);
}
