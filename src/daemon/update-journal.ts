import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Journal persistente de updates entrantes (inbox): recibido → hecho.
 *
 * Antes el dedup era un Map en memoria de 1 h y el offset de polling avanza
 * antes de que el turno termine: si el daemon moría a mitad de turno, el
 * mensaje se perdía en silencio, y si Telegram reentregaba tras reiniciar,
 * podía ejecutarse dos veces. Ahora cada update se apunta en disco
 * (append síncrono) ANTES de procesarlo y se marca hecho al terminar:
 *
 * - Reentrega de algo ya hecho (aunque sea días después): duplicado, fuera.
 * - Reentrega de algo que quedó a medias en un proceso anterior: NO se
 *   reprocesa a ciegas (sus herramientas pudieron correr ya); se avisa al
 *   dueño citando su mensaje para que diga si sigue.
 * - Al arrancar, lo que quedó a medias sin reentrega se lista con
 *   `interrupted()` para el mismo aviso: nada se pierde en silencio.
 *
 * No se guarda el texto del mensaje (puede llevar secretos): solo la clave
 * de dedup, chat, id de mensaje y horas. El fichero es JSONL de
 * transiciones; se compacta al cargar y al pasar el tope, quedándose con
 * el último estado de cada clave (hechos de más de 7 días se olvidan:
 * Telegram no reentrega updates tan viejos).
 */

export type UpdateState = 'recibido' | 'hecho';

export interface JournalEntry {
  key: string;
  chatId: string;
  messageId: string;
  state: UpdateState;
  /** Epoch ms de la primera vez que se vio. */
  firstSeenAt: number;
  /** Epoch ms de la última transición. */
  updatedAt: number;
}

export type ClaimResult = 'nuevo' | 'duplicado' | 'interrumpido';

/** Cuánto se recuerda un update hecho para cazar reentregas tardías. */
export const JOURNAL_DONE_TTL_MS = 7 * 24 * 3_600_000;
/** Tope de claves vivas; al pasarlo se compacta y se olvidan los hechos viejos. */
export const JOURNAL_MAX_KEYS = 5_000;

interface StoredLine {
  k: string;
  c: string;
  m: string;
  s: UpdateState;
  f: number;
  u: number;
}

export class UpdateJournal {
  readonly #file: string | undefined;
  readonly #entries = new Map<string, JournalEntry>();
  /** Claves reclamadas por ESTE proceso: su reentrega es duplicado, no corte. */
  readonly #claimedHere = new Set<string>();
  #linesSinceCompact = 0;

  constructor(file?: string) {
    this.#file = file;
    if (file) this.#load(file);
  }

  /**
   * Reclama un update antes de procesarlo. `nuevo`: a procesar (ya apuntado
   * en disco). `duplicado`: ya hecho o ya en curso aquí, ignorar.
   * `interrumpido`: quedó a medias en un proceso anterior; no reprocesar
   * sin que el dueño lo pida (ver cabecera).
   */
  claim(key: string, chatId: string, messageId: string, now: number = Date.now()): ClaimResult {
    const existing = this.#entries.get(key);
    if (existing) {
      if (existing.state === 'hecho' || this.#claimedHere.has(key)) return 'duplicado';
      // A medias de un proceso anterior. Queda reclamado aquí para que una
      // segunda reentrega en esta sesión no vuelva a avisar.
      this.#claimedHere.add(key);
      return 'interrumpido';
    }
    const entry: JournalEntry = {
      key,
      chatId,
      messageId,
      state: 'recibido',
      firstSeenAt: now,
      updatedAt: now,
    };
    this.#entries.set(key, entry);
    this.#claimedHere.add(key);
    this.#append(entry);
    return 'nuevo';
  }

  /** Marca el update como terminado (turno hecho, comando atendido o aviso dado). */
  done(key: string, now: number = Date.now()): void {
    const entry = this.#entries.get(key);
    if (!entry || entry.state === 'hecho') return;
    entry.state = 'hecho';
    entry.updatedAt = now;
    this.#append(entry);
  }

  /**
   * Updates que quedaron a medias en un proceso anterior y aún no se han
   * reclamado ni avisado en esta sesión: para avisar al arrancar.
   */
  interrupted(): JournalEntry[] {
    return [...this.#entries.values()].filter(
      (entry) => entry.state !== 'hecho' && !this.#claimedHere.has(entry.key),
    );
  }

  get size(): number {
    return this.#entries.size;
  }

  #append(entry: JournalEntry): void {
    if (!this.#file) return;
    const line: StoredLine = {
      k: entry.key,
      c: entry.chatId,
      m: entry.messageId,
      s: entry.state,
      f: entry.firstSeenAt,
      u: entry.updatedAt,
    };
    try {
      mkdirSync(dirname(this.#file), { recursive: true });
      appendFileSync(this.#file, `${JSON.stringify(line)}\n`, 'utf8');
    } catch {
      // Disco lleno o sin permiso: el journal degrada a memoria, nunca
      // bloquea el mensaje que se está atendiendo.
      return;
    }
    this.#linesSinceCompact++;
    if (this.#linesSinceCompact > JOURNAL_MAX_KEYS * 2) this.#compact();
  }

  #load(file: string): void {
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch {
      return; // Primera vez: se empieza vacío.
    }
    const cutoff = Date.now() - JOURNAL_DONE_TTL_MS;
    for (const textLine of raw.split('\n')) {
      if (!textLine.trim()) continue;
      let parsed: Partial<StoredLine>;
      try {
        parsed = JSON.parse(textLine) as Partial<StoredLine>;
      } catch {
        continue; // Línea rota por un corte a medias: se salta, no se pierde el resto.
      }
      if (typeof parsed.k !== 'string' || (parsed.s !== 'recibido' && parsed.s !== 'hecho')) {
        continue;
      }
      const updatedAt = typeof parsed.u === 'number' ? parsed.u : 0;
      if (parsed.s === 'hecho' && updatedAt < cutoff) {
        this.#entries.delete(parsed.k);
        continue;
      }
      this.#entries.set(parsed.k, {
        key: parsed.k,
        chatId: typeof parsed.c === 'string' ? parsed.c : '',
        messageId: typeof parsed.m === 'string' ? parsed.m : '',
        state: parsed.s,
        firstSeenAt: typeof parsed.f === 'number' ? parsed.f : updatedAt,
        updatedAt,
      });
    }
    this.#compact();
  }

  /** Reescribe el fichero con un estado por clave (atómico: temporal + renombrado). */
  #compact(): void {
    this.#linesSinceCompact = 0;
    const cutoff = Date.now() - JOURNAL_DONE_TTL_MS;
    for (const [key, entry] of this.#entries) {
      if (entry.state === 'hecho' && entry.updatedAt < cutoff) this.#entries.delete(key);
    }
    while (this.#entries.size > JOURNAL_MAX_KEYS) {
      // Fuera el hecho más antiguo; un recibido nunca se olvida por tope.
      let oldest: JournalEntry | undefined;
      for (const entry of this.#entries.values()) {
        if (entry.state === 'hecho' && (!oldest || entry.updatedAt < oldest.updatedAt)) {
          oldest = entry;
        }
      }
      if (!oldest) break;
      this.#entries.delete(oldest.key);
    }
    if (!this.#file) return;
    try {
      mkdirSync(dirname(this.#file), { recursive: true });
      const body = [...this.#entries.values()]
        .map((entry) =>
          JSON.stringify({
            k: entry.key,
            c: entry.chatId,
            m: entry.messageId,
            s: entry.state,
            f: entry.firstSeenAt,
            u: entry.updatedAt,
          } satisfies StoredLine),
        )
        .join('\n');
      const tmp = `${this.#file}.${process.pid}.tmp`;
      writeFileSync(tmp, body ? `${body}\n` : '', 'utf8');
      renameSync(tmp, this.#file);
    } catch {
      // Como en #append: degradar a memoria antes que romper el arranque.
    }
  }
}
