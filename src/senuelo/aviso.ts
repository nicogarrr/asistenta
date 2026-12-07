/**
 * Aviso a Nico por una interfaz inyectada (sin canal real aquí): como mucho uno por hora.
 * La marca de hora se escribe ANTES de enviar: si el proceso muere a medias o enviar falla,
 * no hay tormenta de reintentos. Si la marca no se puede escribir, no se envía (sin marca no
 * hay tope que garantizar).
 *
 * El texto del aviso lleva la ruta y el canario que puso quien llamó al señuelo: es TEXTO NO
 * CONFIABLE (aquí solo se acota y se le quitan los caracteres de control). Quien lo reciba no
 * debe pasarlo a un modelo ni pintarlo como markdown/HTML.
 */
import { type EntradaRegistro, limpiaTexto } from './registro.js';

export const UNA_HORA_MS = 3_600_000;
const MAX_TEXTO = 400;

export interface AvisoOpts {
  /** Manda el texto a Nico. Puede ser asíncrono y puede fallar. */
  enviar: (texto: string) => void | Promise<void>;
  /** Última hora (ms) en que se avisó, o null si nunca. */
  leerMarca: () => number | null;
  escribirMarca: (ms: number) => void;
  ahora?: () => number;
}

export class Avisador {
  readonly #o: AvisoOpts;
  #callladas = 0;

  constructor(o: AvisoOpts) {
    this.#o = o;
  }

  async visita(e: EntradaRegistro): Promise<void> {
    this.#callladas++;
    let ahora: number;
    let marca: unknown;
    try {
      ahora = (this.#o.ahora ?? Date.now)();
      marca = this.#o.leerMarca();
    } catch {
      return; // sin reloj o sin marca legible no hay tope que garantizar: no se envía
    }
    if (!Number.isFinite(ahora)) return;
    if (marca !== null && marca !== undefined) {
      if (typeof marca !== 'number' || !Number.isFinite(marca)) {
        // Basura en la marca: no se sabe cuándo fue el último aviso. No se envía y se
        // reescribe una marca válida, para que la hora siguiente vuelva a contar.
        try {
          this.#o.escribirMarca(ahora);
        } catch {
          /* sigue sin marca válida: la siguiente visita lo intentará de nuevo */
        }
        return;
      }
      // Una marca del futuro (reloj raro) no vale: no puede silenciar el aviso para siempre.
      if (marca > ahora + UNA_HORA_MS) marca = null;
      else if (ahora - marca < UNA_HORA_MS) return;
    }
    try {
      this.#o.escribirMarca(ahora);
    } catch {
      return;
    }
    const n = this.#callladas;
    this.#callladas = 0;
    const donde = `${limpiaTexto(e.ip, 64)} pidió ${limpiaTexto(e.ruta, 120)}`;
    const canario = e.canario ? ` Presentó el canario ${limpiaTexto(e.canario, 40)}.` : '';
    const texto = `Señuelo tocado: ${donde}.${canario} ${n} ${n === 1 ? 'visita' : 'visitas'} desde el último aviso.`;
    try {
      await this.#o.enviar(texto.slice(0, MAX_TEXTO));
    } catch {
      // un canal caído no puede tumbar el señuelo; la marca ya está escrita
    }
  }
}
