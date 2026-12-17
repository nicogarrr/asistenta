/**
 * Carriles de envío de Telegram: prioridad + espaciado por chat, sin bloqueo
 * de cabeza de línea.
 *
 * Antes había una sola puerta global que se retenía durante TODA la llamada:
 * una subida de vídeo de 60–120 s congelaba detrás aprobaciones, respuestas
 * y acuses de cualquier chat. Aquí la puerta solo reserva el instante de
 * ARRANQUE de cada llamada y se suelta en cuanto la llamada sale:
 *
 * - Espaciado por chat (1,1 s entre arranques al mismo chat, la guía de la
 *   Bot API de ~1 mensaje/s por chat) y global (50 ms entre arranques,
 *   ~20/s, por debajo del ~30/s documentado).
 * - Prioridad en la cola: `alta` (respuestas, aprobaciones, borrador en
 *   flujo) adelanta a `normal` (ediciones, borrados, progreso) y a `media`
 *   (foto/vídeo/documento/voz, las subidas lentas). Nada interrumpe una
 *   llamada ya en curso; lo que se evita es esperar a que TERMINE.
 * - Concurrencia acotada: `media` como mucho 2 subidas a la vez y 10
 *   llamadas en total, para que una ráfaga no abra decenas de sockets.
 * - Un 429 pone cooldown GLOBAL con el `retry_after` exacto: ningún carril
 *   arranca hasta que pase, y quien no puede esperar tanto (deadline)
 *   recibe el error del 429 en vez de quedarse colgado en la cola.
 *
 * El reloj y los temporizadores son los del proceso; los tests usan
 * temporizadores falsos de vitest, que controlan ambos.
 */

/** Venció en la cola, antes de llamar a la API. La entrega no es ambigua. */
export class TelegramQueueDeadlineError extends Error {
  constructor() {
    super('Telegram delivery expired before the API call started');
    this.name = 'TelegramQueueDeadlineError';
  }
}

export type SendPriority = 'alta' | 'normal' | 'media';

const PRIORITY_RANK: Record<SendPriority, number> = { alta: 0, normal: 1, media: 2 };

export interface SendLanesOptions {
  /** Ms mínimos entre arranques al mismo chat. */
  perChatGapMs?: number;
  /** Ms mínimos entre arranques cualesquiera. */
  globalGapMs?: number;
  /** Subidas `media` simultáneas como máximo. */
  maxMediaInFlight?: number;
  /** Llamadas simultáneas en total como máximo. */
  maxInFlight?: number;
  /**
   * Si `err` es un 429, cuántos ms hay que esperar (retry_after exacto);
   * si no lo es, null. Lo inyecta el canal, que conoce grammY.
   */
  retryAfterMs: (err: unknown) => number | null;
}

interface QueuedJob {
  chatKey: string;
  priority: SendPriority;
  seq: number;
  deadline: number;
  call: () => Promise<unknown>;
  resolve: (value: never) => void;
  reject: (err: unknown) => void;
}

export class SendLanes {
  readonly #perChatGapMs: number;
  readonly #globalGapMs: number;
  readonly #maxMediaInFlight: number;
  readonly #maxInFlight: number;
  readonly #retryAfterMs: (err: unknown) => number | null;

  #queue: QueuedJob[] = [];
  #seq = 0;
  #inFlight = 0;
  #mediaInFlight = 0;
  /** chatKey -> instante del último arranque a ese chat. */
  readonly #lastStartByChat = new Map<string, number>();
  #lastGlobalStart = 0;
  #cooldownUntil = 0;
  #cooldownError: unknown = null;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: SendLanesOptions) {
    this.#perChatGapMs = options.perChatGapMs ?? 1_100;
    this.#globalGapMs = options.globalGapMs ?? 50;
    this.#maxMediaInFlight = options.maxMediaInFlight ?? 2;
    this.#maxInFlight = options.maxInFlight ?? 10;
    this.#retryAfterMs = options.retryAfterMs;
  }

  /** Trabajos esperando arranque (para diagnóstico y tests). */
  get queued(): number {
    return this.#queue.length;
  }

  /**
   * Encola `call` y la arranca en cuanto su carril y el espaciado lo
   * permitan. La promesa se resuelve con el resultado de la llamada, que
   * puede terminar mucho después de que otros carriles hayan arrancado. El
   * deadline limita la espera en cola, no cancela una llamada ya iniciada.
   */
  run<T>(
    chatKey: string,
    priority: SendPriority,
    call: () => Promise<T>,
    opts?: { deadline?: number },
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.#queue.push({
        chatKey,
        priority,
        seq: this.#seq++,
        deadline: opts?.deadline ?? Number.POSITIVE_INFINITY,
        call: call as () => Promise<unknown>,
        resolve: resolve as (value: never) => void,
        reject,
      });
      this.#pump();
    });
  }

  /** Instante más temprano en que `job` podría arrancar (sin contar concurrencia). */
  #readyAt(job: QueuedJob): number {
    const lastChat = this.#lastStartByChat.get(job.chatKey);
    const chatReady = lastChat === undefined ? 0 : lastChat + this.#perChatGapMs;
    // El primer arranque del proceso no espera al hueco global.
    const globalReady = this.#lastGlobalStart === 0 ? 0 : this.#lastGlobalStart + this.#globalGapMs;
    return Math.max(chatReady, globalReady, this.#cooldownUntil);
  }

  #hasCapacity(job: QueuedJob): boolean {
    return (
      this.#inFlight < this.#maxInFlight &&
      (job.priority !== 'media' || this.#mediaInFlight < this.#maxMediaInFlight)
    );
  }

  #pump(): void {
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    const now = Date.now();
    // Quien no puede esperar al cooldown recibe el 429 ya, sin ocupar cola.
    if (this.#cooldownError !== null && this.#cooldownUntil > now) {
      const doomed = this.#queue.filter((job) => this.#cooldownUntil > job.deadline);
      if (doomed.length > 0) {
        this.#queue = this.#queue.filter((job) => !doomed.includes(job));
        for (const job of doomed) job.reject(this.#cooldownError);
      }
    }
    // También vence por espera de un cupo o de espaciado, aunque no haya 429.
    this.#queue = this.#queue.filter((job) => {
      if (job.deadline > now) return true;
      job.reject(new TelegramQueueDeadlineError());
      return false;
    });
    for (;;) {
      const ordered = [...this.#queue].sort(
        (a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.seq - b.seq,
      );
      const next = ordered.find(
        (job) => this.#hasCapacity(job) && this.#readyAt(job) <= Date.now(),
      );
      if (!next) break;
      this.#queue = this.#queue.filter((job) => job !== next);
      this.#start(next);
    }
    if (this.#queue.length === 0) return;
    // Despertar al llegar el próximo hueco o plazo. Si el único bloqueo es
    // concurrencia y no hay plazo, el fin de una llamada vuelve a bombear.
    const current = Date.now();
    let wakeAt = Number.POSITIVE_INFINITY;
    for (const job of this.#queue) {
      wakeAt = Math.min(wakeAt, job.deadline);
      if (this.#hasCapacity(job)) wakeAt = Math.min(wakeAt, this.#readyAt(job));
    }
    if (Number.isFinite(wakeAt)) {
      this.#timer = setTimeout(
        () => {
          this.#timer = null;
          this.#pump();
        },
        Math.max(1, wakeAt - current),
      );
      this.#timer.unref?.();
    }
  }

  #start(job: QueuedJob): void {
    const now = Date.now();
    if (now >= job.deadline) {
      job.reject(new TelegramQueueDeadlineError());
      return;
    }
    this.#lastStartByChat.set(job.chatKey, now);
    this.#lastGlobalStart = now;
    // El mapa de chats no crece sin fin: los arranques viejos ya no espacian.
    if (this.#lastStartByChat.size > 500) {
      for (const [key, at] of this.#lastStartByChat) {
        if (now - at >= this.#perChatGapMs) this.#lastStartByChat.delete(key);
      }
    }
    this.#inFlight++;
    if (job.priority === 'media') this.#mediaInFlight++;
    let result: Promise<unknown>;
    try {
      result = job.call();
    } catch (err) {
      result = Promise.reject(err);
    }
    result.then(
      (value) => {
        this.#finish(job);
        job.resolve(value as never);
      },
      (err: unknown) => {
        const retryAfter = this.#retryAfterMs(err);
        if (retryAfter !== null) {
          // Antes de soltar el hueco: ningún arranque nuevo se cuela
          // mientras el que falló programa su reintento.
          this.#cooldownUntil = Math.max(this.#cooldownUntil, Date.now() + retryAfter);
          this.#cooldownError = err;
        }
        this.#finish(job);
        job.reject(err);
      },
    );
  }

  #finish(job: QueuedJob): void {
    this.#inFlight--;
    if (job.priority === 'media') this.#mediaInFlight--;
    this.#pump();
  }
}
