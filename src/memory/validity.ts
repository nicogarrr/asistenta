export interface CaducaEntry {
  caduca?: string;
}

/** Strict YYYY-MM-DD that must also exist on the calendar. */
export function isValidISODate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** true si el hecho tiene caducidad y `hoy` (YYYY-MM-DD) ya la pasó. */
export function memoriaCaducada(entry: Pick<CaducaEntry, 'caduca'>, hoy: string): boolean {
  return entry.caduca !== undefined && entry.caduca < hoy;
}

/**
 * El último día es inclusivo. Si una nota se abre desde el histórico,
 * hacer inequívoco que no debe aplicarse como una preferencia actual.
 */
export function marcaCaducidad(entry: Pick<CaducaEntry, 'caduca'>, hoy: string): string {
  if (!entry.caduca) return '';
  return memoriaCaducada(entry, hoy)
    ? ` CADUCADA (válida hasta ${entry.caduca})`
    : ` (vale hasta ${entry.caduca})`;
}
