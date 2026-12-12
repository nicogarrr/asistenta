/**
 * Barge-in por voz en /voz: interrumpir a Asistenta hablando encima, sin tocar.
 *
 * Mientras suena la respuesta (manos libres), el micrófono sigue abierto con
 * cancelación de eco y este detector vigila el nivel. El eco residual de la
 * propia voz por el altavoz es bajo y más o menos constante: se estima como
 * línea base y solo cuenta como interrupción una voz claramente por encima,
 * sostenida unos cientos de ms. Así una tos o un golpe no cortan la respuesta,
 * pero un «espera, espera» sí. La función es autónoma a propósito: su código
 * se copia tal cual al navegador (como client-format en el panel).
 */

export interface OpcionesBargeIn {
  /** RMS mínimo absoluto para contar como voz (0..1). */
  umbral?: number;
  /** Cuánto debe sostenerse la voz para interrumpir. */
  sostenidoMs?: number;
  /** Silencio inicial ignorado al empezar a hablar (arranque del altavoz/eco). */
  graciaMs?: number;
  /** Hueco máximo entre muestras con voz sin perder lo acumulado. */
  huecoMs?: number;
  /** La voz debe superar la línea base de eco por este factor. */
  factorEco?: number;
}

export interface DetectorBargeIn {
  /** Alimenta una muestra de nivel; devuelve true una sola vez al interrumpir. */
  alimentar(rms: number, ahoraMs: number): boolean;
  /** Vuelve a armar el detector para la siguiente respuesta. */
  reiniciar(inicioMs: number): void;
  /** Línea base de eco estimada (para diagnóstico/tiempos). */
  lineaBase(): number;
}

export function crearDetectorBargeIn(opciones?: OpcionesBargeIn): DetectorBargeIn {
  const umbral = opciones?.umbral ?? 0.055;
  const sostenidoMs = opciones?.sostenidoMs ?? 280;
  const graciaMs = opciones?.graciaMs ?? 450;
  const huecoMs = opciones?.huecoMs ?? 160;
  const factorEco = opciones?.factorEco ?? 2.4;
  let inicio = 0;
  let base = 0;
  let vozDesde = -1;
  let ultimaVoz = -1;
  let disparado = false;
  return {
    reiniciar(inicioMs: number) {
      inicio = inicioMs;
      base = 0;
      vozDesde = -1;
      ultimaVoz = -1;
      disparado = false;
    },
    lineaBase() {
      return base;
    },
    alimentar(rms: number, ahoraMs: number): boolean {
      if (disparado || !Number.isFinite(rms) || rms < 0) return false;
      const nivel = Math.min(1, rms);
      // La línea base sigue al eco (media móvil lenta) solo con niveles bajos:
      // si la siguiéramos también con voz humana, la voz se volvería «eco».
      if (nivel < umbral) base = base === 0 ? nivel : base * 0.92 + nivel * 0.08;
      if (ahoraMs - inicio < graciaMs) return false;
      const esVoz = nivel >= Math.max(umbral, base * factorEco);
      if (!esVoz) {
        if (vozDesde >= 0 && ahoraMs - ultimaVoz > huecoMs) vozDesde = -1;
        return false;
      }
      if (vozDesde < 0 || ahoraMs - ultimaVoz > huecoMs) vozDesde = ahoraMs;
      ultimaVoz = ahoraMs;
      if (ahoraMs - vozDesde >= sostenidoMs) {
        disparado = true;
        return true;
      }
      return false;
    },
  };
}

/** El detector, copiable al navegador de /voz. */
export function renderBargeInScript(): string {
  return `window.asistentaBargeIn = { crearDetector: ${crearDetectorBargeIn.toString()} };`;
}
