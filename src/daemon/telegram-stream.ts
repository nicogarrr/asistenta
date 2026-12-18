/**
 * Streaming de la respuesta en Telegram: deltas del agente → borrador vivo.
 *
 * `streamDraft/finishDraft` del canal existían probados pero ningún código
 * de producción los llamaba: la respuesta llegaba de golpe al final del
 * turno. Esta pieza es el llamante: acumula los deltas de texto del agente
 * (los mismos que alimentan /voz) y los publica como un único mensaje que
 * se va editando, con estas reglas:
 *
 * - Nada sale hasta que el turno lleva `delayMs` generando y hay texto de
 *   sobra: una respuesta corta y rápida llega como siempre, en un mensaje
 *   final, sin burbuja previa que luego haya que reescribir.
 * - Las publicaciones se serializan y nunca se solapan; el canal ya pone la
 *   cadencia de edición (1,2 s). Un fallo publicando el borrador no rompe
 *   el turno: se registra y la respuesta final sale por el camino normal.
 * - `settle()` espera a la publicación en curso y devuelve el id del
 *   borrador (o null si nunca salió): quien cierra el turno decide entre
 *   `finishDraft` sobre ese mensaje o el envío normal, nunca los dos.
 */

export interface DraftStreamDeps {
  /** Publica/edita el borrador con el texto acumulado; devuelve su id. */
  stream: (text: string) => Promise<string | null>;
  /** Limpieza del texto parcial antes de enseñarlo (marcas fuera, etc.). */
  clean?: (text: string) => string;
  now?: () => number;
  /** Ms generando antes de enseñar el borrador. */
  delayMs?: number;
  /** Caracteres mínimos acumulados para enseñar el borrador. */
  minChars?: number;
  onError?: (err: unknown) => void;
}

export const DRAFT_STREAM_DELAY_MS = 1_200;
export const DRAFT_STREAM_MIN_CHARS = 40;

export class DraftStream {
  readonly #deps: Required<Omit<DraftStreamDeps, 'clean' | 'onError'>> &
    Pick<DraftStreamDeps, 'clean' | 'onError'>;
  #text = '';
  #firstDeltaAt: number | null = null;
  #draftId: string | null = null;
  #failed = false;
  #publishing: Promise<void> = Promise.resolve();
  #dirty = false;
  #discarded = false;

  constructor(deps: DraftStreamDeps) {
    this.#deps = {
      stream: deps.stream,
      clean: deps.clean,
      onError: deps.onError,
      now: deps.now ?? Date.now,
      delayMs: deps.delayMs ?? DRAFT_STREAM_DELAY_MS,
      minChars: deps.minChars ?? DRAFT_STREAM_MIN_CHARS,
    };
  }

  /** Id del borrador ya publicado, si lo hay. */
  get draftId(): string | null {
    return this.#draftId;
  }

  /** Un delta de texto del agente. Nunca lanza: es un gancho del bucle. */
  delta(delta: string): void {
    if (!delta || this.#failed || this.#discarded) return;
    if (this.#firstDeltaAt === null) this.#firstDeltaAt = this.#deps.now();
    this.#text += delta;
    if (!this.#ready()) return;
    this.#dirty = true;
    this.#publishing = this.#publishing.then(() => this.#publish());
  }

  /**
   * Fin de la generación: espera a la última publicación y devuelve el id
   * del borrador vivo, o null si nunca llegó a salir (turno corto o fallo).
   */
  async settle(): Promise<string | null> {
    // El último tramo puede haber llegado justo al final, ya con el turno
    // largo: se publica antes de cerrar para que el borrador no se quede
    // una versión por detrás de lo que el dueño ya estaba leyendo.
    if (!this.#failed && this.#draftId !== null && this.#dirty) {
      this.#publishing = this.#publishing.then(() => this.#publish());
    }
    await this.#publishing;
    // Aunque una edición fallara, si el borrador existe se devuelve su id:
    // cerrar sobre él (o borrarlo) es lo que evita duplicar la respuesta.
    return this.#draftId;
  }

  /** No publica nada nuevo; conserva el id para poder retirar lo que ya salió. */
  async discard(): Promise<string | null> {
    this.#discarded = true;
    this.#dirty = false;
    await this.#publishing;
    return this.#draftId;
  }

  #ready(): boolean {
    if (this.#firstDeltaAt === null) return false;
    if (this.#text.trim().length < this.#deps.minChars) return false;
    return this.#deps.now() - this.#firstDeltaAt >= this.#deps.delayMs;
  }

  async #publish(): Promise<void> {
    if (!this.#dirty || this.#failed || this.#discarded) return;
    this.#dirty = false;
    const raw = this.#text;
    const text = (this.#deps.clean ? this.#deps.clean(raw) : raw).trim();
    if (!text) return;
    try {
      const id = await this.#deps.stream(text);
      if (id) this.#draftId = id;
      // Si el texto creció mientras se publicaba, la siguiente vuelta de
      // la cadena (o settle) lo recoge: #dirty lo marca delta().
      if (!this.#discarded && this.#text !== raw) this.#dirty = true;
    } catch (err) {
      // El borrador es una mejora visual: si Telegram lo rechaza, el turno
      // sigue. Sin borrador publicado, la final sale como mensaje normal;
      // con borrador, settle devuelve su id para cerrarlo o borrarlo.
      this.#failed = true;
      this.#deps.onError?.(err);
    }
  }
}
