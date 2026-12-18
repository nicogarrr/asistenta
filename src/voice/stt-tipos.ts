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
