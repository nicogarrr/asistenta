/** Registro en anillo de lo que toca el señuelo: acotado, sin cuerpos de petición. */

export const MAX_REGISTRO = 200;
const MAX_RUTA = 200;

export interface EntradaRegistro {
  tipo: 'visita' | 'canario';
  ip: string;
  ruta: string;
  ts: number;
  canario?: string;
}

/** Quita caracteres de control y recorta: lo que llega de fuera nunca se guarda tal cual. */
export function limpiaTexto(s: string, max: number): string {
  let out = '';
  for (const ch of s.slice(0, max)) {
    const c = ch.charCodeAt(0);
    out += c < 0x20 || c === 0x7f ? ' ' : ch;
  }
  return out;
}

export class Registro {
  readonly #entradas: EntradaRegistro[] = [];
  #total = 0;

  anota(e: EntradaRegistro): void {
    // Solo los campos conocidos: cualquier otro (un cuerpo, una cabecera) se descarta.
    const limpia: EntradaRegistro = {
      tipo: e.tipo,
      ip: limpiaTexto(e.ip, 64),
      ruta: limpiaTexto(e.ruta, MAX_RUTA),
      ts: e.ts,
    };
    if (e.canario !== undefined) limpia.canario = limpiaTexto(e.canario, 40);
    this.#entradas.push(limpia);
    this.#total++;
    if (this.#entradas.length > MAX_REGISTRO) this.#entradas.shift();
  }

  /** Copia: cambiarla no toca el anillo. */
  entradas(): EntradaRegistro[] {
    return this.#entradas.map((e) => ({ ...e }));
  }

  /** Cuántas se han anotado en total, también las que el anillo ya tiró. */
  total(): number {
    return this.#total;
  }
}
