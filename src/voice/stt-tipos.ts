// Contrato hoja del STT: soniox/openrouter-stt lo implementan y stt.ts los
// compone, sin importarse en círculo (PR5, rotura de ciclos SCC).

export interface SttResult {
  text: string;
  language?: string;
  durationSeconds: number;
  /** Set when the audio was longer than the decode cap and only its head was read. */
  truncated?: boolean;
  /** Aviso para el dueño (una vez): se está bajando el modelo grande. */
  notice?: string;
}

export interface Stt {
  name: string;
  transcribe(input: Buffer, opts?: { mimeType?: string }): Promise<SttResult>;
}

/**
 * Error con un mensaje que merece la pena enseñar al dueño en vez de una traza.
 *
 * Viven aquí, y no en stt.ts, para que cualquier motor de voz (tinyasr, soniox…) pueda
 * lanzarlos sin importar stt.ts y crear un ciclo. stt.ts los reexporta: quien ya los
 * importaba de allí sigue igual.
 */
export class SttError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SttError';
  }
}

/** El audio decodificado no tiene voz: no es un fallo del decodificador ni del modelo. */
export class SttSilence extends SttError {
  constructor(message = 'la nota de voz está vacía o en silencio') {
    super(message);
    this.name = 'SttSilence';
  }
}
