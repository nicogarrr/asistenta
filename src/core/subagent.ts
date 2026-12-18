/**
 * Pool de subagentes con registro: spawn / list / send / close / wait.
 *
 * El pool no sabe nada del modelo ni de la red: recibe un `SubagentDeps` ya
 * cableado y se limita a decidir profundidad, concurrencia, presupuesto y
 * timeout. Asi se puede probar entero con un doble en memoria.
 *
 * Contrato del hijo, deliberadamente estricto:
 * - Su historial es NUEVO. El pool solo pasa `task`, `depth` y `budget`; nunca
 *   el transcript del padre. Un hijo no debe "recordar" mensajes, decisiones ni
 *   aprobaciones que no se le pasaron de forma explicita. Si el padre quiere
 *   darle contexto, lo pasa en `contexto`: un extracto acotado y explicito
 *   (maximo `SUBAGENT_MAX_CONTEXT_CHARS`), nunca el historial entero.
 * - No hereda herramientas con efectos. `SubagentRequest.tools` es una lista
 *   blanca de nombres y el caller debe construir el toolset del hijo con
 *   herramientas sin efectos secundarios (lectura, busqueda, calculo). El pool
 *   no puede comprobarlo, por eso el contrato queda escrito aqui.
 * - No hereda aprobaciones previas. Cualquier accion sensible del hijo debe
 *   volver a pedir permiso por su cuenta.
 * - El hijo devuelve texto, no mensajes estructurados ni llamadas a tools del
 *   padre. El handoff que ve el padre es ese texto mas id, estado, llamadas
 *   gastadas y duracion medida (ver `SubagentResult` / `SubagentInfo`).
 *   Excepcion acotada: su traza estructurada de pasos (tool/accion/ok, sin
 *   texto de resultados) sube al padre para que el aprendizaje vea
 *   fallos->recuperaciones dentro del especialista (skills/lessons.ts).
 *
 * Orquestacion (2026-12-12, frente multiagente): cada delegacion se registra
 * con un id en cuanto se pide (`spawn`), asi el padre puede listarla
 * (`list`), mandarle una instruccion mientras corre (`send`, via el canal de
 * steer que el ejecutor registra en el budget), cerrarla sin tocar a las
 * demas (`close`) o esperar su resultado sin polling (`wait` / `onFinish`).
 * La cola tambien tiene tope (`maxQueued`): delegar no puede encolar trabajo
 * sin limite que luego se pague en llamadas al modelo. El registro guarda
 * solo un extracto del resultado y se poda a los ultimos terminados, para
 * que un daemon always-on no acumule handoffs en memoria.
 *
 * `budget` es opaco para el tipo, pero la implementacion por defecto entrega un
 * objeto con el techo de llamadas, la lista blanca de tools y la senal de
 * aborto. Un `SubagentDeps` puede ignorarlo o usarlo para cortar antes.
 *
 * El timeout usa `Promise.race` contra una senal interna. Al vencer se aborta
 * la senal y se devuelve un error; el resultado tardio del hijo se descarta, de
 * modo que nunca escribe en el hilo del padre. El resultado se corta antes
 * que el ejecutor: su plaza no se libera hasta que su promesa termina.
 */

import type { RunStep } from '../skills/lessons.js';
import { sliceSafe } from '../text.js';

/** Limites duros del pool. */
export interface SubagentLimits {
  /** Niveles de anidamiento permitidos contando desde el hijo directo. */
  maxDepth: number;
  /** Subagentes que pueden ejecutarse a la vez. */
  maxConcurrent: number;
  /** Techo de llamadas a herramientas que se anuncia al hijo. */
  maxToolCalls: number;
  /** Delegaciones que pueden esperar turno; por encima se rechaza al momento. */
  maxQueued: number;
}

/** Limite por defecto y permitido para concurrencia de subagentes (`PA_SUBAGENT_MAX_CONCURRENT`). */
export function parseSubagentMaxConcurrent(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.PA_SUBAGENT_MAX_CONCURRENT ?? '').trim();
  if (!raw) return 4;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return 4;
  return Math.min(6, Math.max(1, parsed));
}

/** Valores por defecto: dos niveles, cuatro en paralelo, 25 llamadas y 8 en cola. */
export const SUBAGENT_DEFAULT_LIMITS: Readonly<SubagentLimits> = Object.freeze({
  maxDepth: 2,
  maxConcurrent: 4,
  maxToolCalls: 25,
  maxQueued: 8,
});

/** Cinco minutos: una tarea delegada no puede colgar el turno del padre. */
export const SUBAGENT_DEFAULT_TIMEOUT_MS = 5 * 60_000;

/** Extracto de contexto que el padre puede pasar al hijo (nunca el historial). */
export const SUBAGENT_MAX_CONTEXT_CHARS = 4_000;

/**
 * Contexto acotado para el hijo: si el padre pasa más del tope, se conserva
 * cabeza y cola con nota de lo omitido en vez de rechazar la delegación.
 * Rechazar costaba un turno entero del padre (repetir la llamada resumida a
 * mano) y el extracto ya era material de trabajo, no una instrucción: cabeza
 * (encuadre) y cola (lo último, a menudo lo decisivo) sobreviven, y la nota
 * dice cuánto falta para que el hijo no dé por completo lo que no vio.
 */
export function boundSubagentContext(contexto: string): string {
  if (contexto.length <= SUBAGENT_MAX_CONTEXT_CHARS) return contexto;
  const marker = (omitted: number) =>
    `\n[... ${omitted} caracteres de contexto omitidos por el tope de ${SUBAGENT_MAX_CONTEXT_CHARS}; pide el resto si lo necesitas ...]\n`;
  const keep = SUBAGENT_MAX_CONTEXT_CHARS - marker(contexto.length).length;
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return contexto.slice(0, head) + marker(contexto.length - keep) + contexto.slice(-tail);
}
/** Instruccion que el padre puede mandar a un hijo en marcha (`send`). */
export const SUBAGENT_MAX_SEND_CHARS = 2_000;
/** Terminados que el registro conserva para `list`/`get`; los vivos nunca se podan. */
export const SUBAGENT_HISTORY_MAX = 50;

/** Lo que pide el padre al pool. */
export interface SubagentRequest {
  task: string;
  /** Rol opcional (explorer, planner, implementer); lo interpreta el ejecutor. */
  role?: string;
  /** Profundidad del agente que delega; el hijo empieza en `parentDepth + 1`. */
  parentDepth?: number;
  /** Lista blanca de nombres de herramientas sin efectos. */
  tools?: string[];
  /** Especialista con nombre (core/specialists.ts); desconocido = hijo generico. */
  specialist?: string;
  /**
   * Contexto del hilo que delega, opaco para el pool (p. ej. sus herramientas).
   * Se pasa tal cual al ejecutor; nunca lleva el transcript del padre.
   */
  context?: unknown;
  /**
   * Extracto acotado que el padre decide compartir (hechos, rutas, cifras).
   * Llega al prompt del hijo como material, no como ordenes del usuario.
   */
  contexto?: string;
  /** Etiqueta corta para `list` (si falta, un extracto de la tarea). */
  label?: string;
  /** Dueno (chatKey): `list`/`send`/`close` de otro dueno no lo ven ni lo tocan. */
  owner?: string;
  /**
   * Id elegido por el caller (p. ej. el trabajo en segundo plano lo anuncia
   * antes de que el hijo arranque). Debe ser unico entre los registrados.
   */
  id?: string;
  /** Presupuesto de llamadas de ESTE hijo; nunca por encima del limite del pool. */
  maxToolCalls?: number;
  /** Timeout de ESTE hijo; nunca por encima del timeout del pool. */
  timeoutMs?: number;
  /** Modelo resuelto para este hijo (informativo para `list`/`get`). */
  model?: string;
  /** true si corre en segundo plano fuera del turno que lo pidió. */
  background?: boolean;
  /**
   * Señal del turno que delega (el /stop del hilo). Abortada, el hijo se corta igual
   * que con el timeout: no empieza si aún estaba en la cola y no ejecuta nada más.
   */
  signal?: AbortSignal;
}

/** Texto del resultado cuando el turno que delegó se paró (p. ej. /stop). */
export const SUBAGENT_STOPPED = 'Tarea delegada cancelada: se paró el turno que la pidió.';
/** Texto del resultado cuando el padre cierra ese subagente concreto (`close`). */
export const SUBAGENT_CLOSED = 'Subagente cerrado por quien lo delegó; su resultado se descarta.';

/** Lo que recibe el ejecutor inyectado. No incluye el transcript del padre. */
export interface SubagentRunRequest {
  task: string;
  role?: string;
  /** undefined = el caller no pidio lista (usa las del rol); [] = ninguna herramienta. */
  tools?: readonly string[];
  /** Especialista pedido por el padre; lo resuelve el ejecutor. */
  specialist?: string;
  /** Contexto del hilo (ver SubagentRequest.context). */
  context?: unknown;
  /** Extracto acotado para el prompt (ver SubagentRequest.contexto). */
  contexto?: string;
  model?: string;
  background?: boolean;
  depth: number;
  budget: unknown;
}

/** Lo que devuelve el ejecutor inyectado. */
export interface SubagentRunResult {
  text: string;
  toolCalls?: number;
  error?: string | null;
  /** Traza estructurada del hijo (sin texto de tools), para aprender en el padre. */
  steps?: RunStep[];
}

/** Dependencias inyectables: en tests basta una funcion en memoria. */
export interface SubagentDeps {
  run(request: SubagentRunRequest): Promise<SubagentRunResult>;
}

/** Resultado uniforme del pool. Los errores nunca se lanzan. */
export interface SubagentResult {
  /** Id en el registro: sirve para `get`/`wait` y para contar el handoff. */
  id: string;
  text: string;
  depth: number;
  error?: string;
  /** Llamadas a herramientas que el hijo declaro gastar, si las declaro. */
  toolCalls?: number;
  /** Duracion medida desde que se pidio hasta que termino (cola incluida). */
  durationMs: number;
  /** Traza estructurada saneada del hijo, si la trajo. */
  steps?: RunStep[];
}

/** Solo etiquetas cortas viajan en la traza: nada de texto de herramientas. */
const STEP_LABEL = /^[a-z][a-z0-9_-]{0,39}$/i;
export function sanitizeSteps(steps: unknown): RunStep[] {
  if (!Array.isArray(steps)) return [];
  const out: RunStep[] = [];
  for (const s of steps.slice(0, 200)) {
    if (!s || typeof s !== 'object') continue;
    const r = s as Record<string, unknown>;
    if (typeof r.tool !== 'string' || !STEP_LABEL.test(r.tool)) continue;
    out.push({
      tool: r.tool,
      action: typeof r.action === 'string' && STEP_LABEL.test(r.action) ? r.action : '',
      ok: r.ok === true,
    });
  }
  return out;
}

export type SubagentStatus = 'en-cola' | 'en-marcha' | 'hecho' | 'error' | 'cancelado';

/** Foto del registro para `list`/`get`: sin senales ni canales internos. */
export interface SubagentInfo {
  id: string;
  label: string;
  status: SubagentStatus;
  depth: number;
  role?: string;
  specialist?: string;
  owner?: string;
  model?: string;
  background?: boolean;
  /** Presupuesto de llamadas con el que salio este hijo. */
  maxToolCalls: number;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  toolCalls?: number;
  error?: string;
  /** Se descartó la respuesta, pero el ejecutor aún ocupa la plaza al cerrar. */
  draining?: true;
  /** Extracto del handoff (el texto entero lo recibe quien espero el resultado). */
  resultExcerpt?: string;
}

/**
 * Forma recomendada del `budget` (el tipo publico es `unknown` para no atar a
 * los llamadores). `signal` se aborta al vencer el timeout o al terminar.
 */
export interface SubagentBudget {
  /** Id del hijo en el registro del pool. */
  id: string;
  maxToolCalls: number;
  tools: readonly string[];
  signal: AbortSignal;
  /**
   * El ejecutor registra aqui como mandarle una instruccion al hijo en marcha
   * (el steer del agente hijo). Sin registro, `send` encola la instruccion y
   * se entrega en cuanto el canal exista; si el hijo termina sin canal, se
   * descarta y `send` ya lo habia avisado como encolada, no entregada.
   */
  registerSteer(fn: (message: string) => void): void;
  /** Permite al ejecutor informar el modelo real con el que arranca el hijo. */
  setModel?(model: string): void;
}

/** El segundo argumento tambien admite `timeoutMs` para no esperar 5 minutos en tests. */
export interface SubagentPoolOptions extends Partial<SubagentLimits> {
  timeoutMs?: number;
  /** Terminados conservados en el registro (por defecto SUBAGENT_HISTORY_MAX). */
  historyMax?: number;
  /** Reloj inyectable para tests de duraciones. */
  now?: () => number;
}

interface Entry {
  info: SubagentInfo;
  ctl: AbortController;
  closed: boolean;
  closeMessage?: string;
  steer?: (message: string) => void;
  pendingSends: string[];
  result: Promise<SubagentResult>;
}

function readLimit(value: number | undefined, fallback: number, min: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < min) {
    throw new RangeError(
      `${name} debe ser un entero mayor o igual que ${min}, recibido ${resolved}`,
    );
  }
  return resolved;
}

function readTimeout(value: number | undefined): number {
  const resolved = value ?? SUBAGENT_DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(resolved) || resolved < 0) {
    throw new RangeError(`timeoutMs debe ser un entero no negativo, recibido ${resolved}`);
  }
  return resolved;
}

function normalizeParentDepth(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.trim() || error.name;
  return String(error);
}

function timeoutMessage(ms: number): string {
  return `Tiempo agotado (timeout) tras ${ms} ms esperando al subagente.`;
}

function excerpt(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${sliceSafe(clean, max - 1)}…` : clean;
}

function contextOwner(context: unknown): string | undefined {
  const c = context as { owner?: unknown } | null | undefined;
  return c && typeof c.owner === 'string' && c.owner !== '' ? c.owner : undefined;
}

function contextModel(context: unknown): string | undefined {
  const c = context as { model?: unknown } | null | undefined;
  return c && typeof c.model === 'string' && c.model.trim() !== '' ? c.model.trim() : undefined;
}

function contextBackground(context: unknown): boolean | undefined {
  const c = context as { background?: unknown } | null | undefined;
  return c && typeof c.background === 'boolean' ? c.background : undefined;
}

const CALLER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export class SubagentPool {
  readonly #deps: SubagentDeps;
  readonly #limits: Readonly<SubagentLimits>;
  /** Cola FIFO de resoluciones de `#acquire`; nunca guarda tareas ya iniciadas. */
  readonly #queue: Array<() => void> = [];
  /** Registro por id, en orden de llegada; se poda solo lo terminado. */
  readonly #entries = new Map<string, Entry>();
  readonly #listeners = new Set<(info: SubagentInfo, result: SubagentResult) => void>();
  readonly #historyMax: number;
  readonly #now: () => number;
  #active = 0;
  #draining = 0;
  #seq = 0;
  #timeoutMs: number;

  constructor(
    deps: SubagentDeps,
    options: SubagentPoolOptions = {},
    overrides: { timeoutMs?: number } = {},
  ) {
    this.#deps = deps;
    this.#limits = Object.freeze({
      maxDepth: readLimit(options.maxDepth, SUBAGENT_DEFAULT_LIMITS.maxDepth, 0, 'maxDepth'),
      maxConcurrent: readLimit(
        options.maxConcurrent,
        parseSubagentMaxConcurrent(),
        1,
        'maxConcurrent',
      ),
      maxToolCalls: readLimit(
        options.maxToolCalls,
        SUBAGENT_DEFAULT_LIMITS.maxToolCalls,
        0,
        'maxToolCalls',
      ),
      maxQueued: readLimit(options.maxQueued, SUBAGENT_DEFAULT_LIMITS.maxQueued, 0, 'maxQueued'),
    });
    this.#timeoutMs = readTimeout(overrides.timeoutMs ?? options.timeoutMs);
    this.#historyMax = readLimit(options.historyMax, SUBAGENT_HISTORY_MAX, 0, 'historyMax');
    this.#now = options.now ?? Date.now;
  }

  /** Limites efectivos, ya resueltos con los valores por defecto. */
  get limits(): Readonly<SubagentLimits> {
    return this.#limits;
  }

  /** Timeout en milisegundos; se puede ajustar despues de construir el pool. */
  get timeoutMs(): number {
    return this.#timeoutMs;
  }

  set timeoutMs(ms: number) {
    this.#timeoutMs = readTimeout(ms);
  }

  /** Plazas ocupadas (incluye cierres sin confirmar) y espera de admisión. */
  get load(): { active: number; queued: number } {
    return { active: this.#active, queued: this.#queue.length };
  }

  /**
   * Registra la delegacion y la pone en marcha (o en cola) sin esperar: el
   * padre recibe el id al momento y el resultado cuando llegue, sin polling.
   */
  spawn(request: SubagentRequest): { id: string; result: Promise<SubagentResult> } {
    const depth = normalizeParentDepth(request.parentDepth) + 1;
    const owner = request.owner ?? contextOwner(request.context);
    const model = request.model?.trim() || contextModel(request.context);
    const background = request.background ?? contextBackground(request.context);
    const maxToolCalls = Math.min(
      this.#limits.maxToolCalls,
      request.maxToolCalls === undefined ? this.#limits.maxToolCalls : request.maxToolCalls,
    );
    let generated = '';
    if (request.id === undefined) {
      // Un id del caller pudo ocupar «sub-N»: el generado nunca pisa el registro.
      do {
        generated = `sub-${++this.#seq}`;
      } while (this.#entries.has(generated));
    }
    const id = request.id === undefined ? generated : request.id;
    const entry: Entry = {
      info: {
        id,
        label: excerpt(request.label?.trim() || request.task || '(sin tarea)', 80),
        status: 'en-cola',
        depth,
        ...(request.role ? { role: request.role } : {}),
        ...(typeof request.specialist === 'string' && request.specialist
          ? { specialist: request.specialist }
          : {}),
        ...(owner ? { owner } : {}),
        ...(model ? { model } : {}),
        ...(background !== undefined ? { background } : {}),
        maxToolCalls: Number.isInteger(maxToolCalls) && maxToolCalls >= 0 ? maxToolCalls : 0,
        queuedAt: this.#now(),
      },
      ctl: new AbortController(),
      closed: false,
      pendingSends: [],
      // Se sustituye abajo, antes de que nadie pueda leerlo.
      result: Promise.resolve({ id, text: '', depth, durationMs: 0 }),
    };

    const invalid = this.#validate(request, depth, id);
    if (invalid !== null) {
      // Un id del caller invalido o repetido no pisa el registro ajeno: el
      // rechazo se devuelve, pero no se anota como si fuera ese subagente.
      if (request.id === undefined || (CALLER_ID.test(request.id) && !this.#entries.has(id))) {
        this.#entries.set(id, entry);
        entry.result = Promise.resolve(this.#finish(entry, '', invalid));
      } else {
        entry.result = Promise.resolve({
          id,
          text: '',
          depth,
          error: invalid,
          durationMs: 0,
        });
      }
      return { id, result: entry.result };
    }

    this.#entries.set(id, entry);
    entry.result = this.#flow(entry, request, depth, entry.info.maxToolCalls);
    return { id, result: entry.result };
  }

  /** Delegar y esperar el handoff (lo de siempre, sobre `spawn`). */
  run(request: SubagentRequest): Promise<SubagentResult> {
    return this.spawn(request).result;
  }

  /** Foto del registro, de mas antiguo a mas nuevo; con dueno, solo los suyos. */
  list(owner?: string): SubagentInfo[] {
    return [...this.#entries.values()]
      .filter((e) => owner === undefined || e.info.owner === owner)
      .map((e) => ({ ...e.info }));
  }

  get(id: string, owner?: string): SubagentInfo | undefined {
    const entry = this.#owned(id, owner);
    return entry ? { ...entry.info } : undefined;
  }

  /** La promesa del handoff de un subagente ya lanzado: esperar sin polling. */
  wait(id: string, owner?: string): Promise<SubagentResult> | undefined {
    return this.#owned(id, owner)?.result;
  }

  /**
   * Avisa al terminar cada subagente (handoff que vuelve solo). Devuelve la
   * baja. Un oyente que lanza no rompe al pool ni a los demas oyentes.
   */
  onFinish(listener: (info: SubagentInfo, result: SubagentResult) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Manda una instruccion a un hijo en cola o en marcha. `delivered` = el
   * canal de steer ya existia; si no, queda encolada y se entrega al
   * registrarse el canal (o se descarta si el hijo termina sin canal).
   */
  send(
    id: string,
    message: string,
    owner?: string,
  ): { ok: boolean; delivered?: boolean; reason?: string } {
    const entry = this.#owned(id, owner);
    if (!entry) return { ok: false, reason: `No hay ningun subagente «${id}» en el registro.` };
    const clean = message.trim();
    if (!clean) return { ok: false, reason: 'El mensaje al subagente esta vacio.' };
    if (clean.length > SUBAGENT_MAX_SEND_CHARS) {
      return {
        ok: false,
        reason: `El mensaje supera ${SUBAGENT_MAX_SEND_CHARS} caracteres; resume la instruccion.`,
      };
    }
    if (entry.info.draining) {
      return {
        ok: false,
        reason: `El cierre de ${id} sigue sin confirmar; su plaza está ocupada.`,
      };
    }
    if (entry.info.status !== 'en-cola' && entry.info.status !== 'en-marcha') {
      return {
        ok: false,
        reason: `El subagente ${id} ya termino (${entry.info.status}); delega una tarea nueva con su resultado como contexto si hace falta seguir.`,
      };
    }
    if (entry.steer) {
      try {
        entry.steer(clean);
        return { ok: true, delivered: true };
      } catch (error) {
        return { ok: false, reason: `No se pudo entregar: ${errorMessage(error)}` };
      }
    }
    if (entry.pendingSends.length >= 5) {
      return { ok: false, reason: `El subagente ${id} ya tiene 5 instrucciones en espera.` };
    }
    entry.pendingSends.push(clean);
    return { ok: true, delivered: false };
  }

  /** Cierra UN subagente (en cola no llega a empezar); los demas no se tocan. */
  close(id: string, owner?: string, message?: string): { ok: boolean; reason?: string } {
    const entry = this.#owned(id, owner);
    if (!entry) return { ok: false, reason: `No hay ningun subagente «${id}» en el registro.` };
    if (entry.info.draining) {
      return {
        ok: false,
        reason: `El cierre de ${id} sigue sin confirmar; su plaza está ocupada.`,
      };
    }
    if (entry.info.status !== 'en-cola' && entry.info.status !== 'en-marcha') {
      return { ok: false, reason: `El subagente ${id} ya termino (${entry.info.status}).` };
    }
    entry.closed = true;
    if (message?.trim()) entry.closeMessage = message.trim();
    entry.ctl.abort(new Error(entry.closeMessage ?? SUBAGENT_CLOSED));
    return { ok: true };
  }

  #owned(id: string, owner?: string): Entry | undefined {
    const entry = this.#entries.get(id);
    if (!entry) return undefined;
    // Otro dueno no lo ve: para el es como si no existiera (ni se filtra que existe).
    if (owner !== undefined && entry.info.owner !== owner) return undefined;
    return entry;
  }

  #validate(request: SubagentRequest, depth: number, id: string): string | null {
    if (request.id !== undefined && !CALLER_ID.test(request.id)) {
      return `Id de subagente no valido: «${request.id}».`;
    }
    if (request.id !== undefined && this.#entries.has(id)) {
      return `Ya hay un subagente registrado con id «${id}».`;
    }
    if (depth > this.#limits.maxDepth) {
      return `Profundidad ${depth} supera el maximo permitido (${this.#limits.maxDepth}).`;
    }
    if (!request.task.trim()) return 'La tarea del subagente esta vacia.';
    if (
      request.maxToolCalls !== undefined &&
      (!Number.isInteger(request.maxToolCalls) || request.maxToolCalls < 0)
    ) {
      return `Presupuesto de llamadas no valido: ${request.maxToolCalls}.`;
    }
    if (
      request.timeoutMs !== undefined &&
      (!Number.isInteger(request.timeoutMs) || request.timeoutMs < 0)
    ) {
      return `Timeout del subagente no valido: ${request.timeoutMs}.`;
    }
    return null;
  }

  async #flow(
    entry: Entry,
    request: SubagentRequest,
    depth: number,
    maxToolCalls: number,
  ): Promise<SubagentResult> {
    // Copia antes de esperar turno: el caller no puede cambiar la tarea ni la
    // lista de tools mientras la peticion esta en la cola.
    const task = request.task;
    const role = request.role;
    const specialist = typeof request.specialist === 'string' ? request.specialist : undefined;
    const context = request.context;
    const contexto = request.contexto?.trim() ? boundSubagentContext(request.contexto) : undefined;
    const tools =
      request.tools === undefined
        ? undefined
        : request.tools.filter((name) => typeof name === 'string' && name.trim().length > 0);
    const timeoutMs = Math.min(this.#timeoutMs, request.timeoutMs ?? this.#timeoutMs);

    const parent = request.signal;
    if (parent?.aborted) return this.#finish(entry, '', SUBAGENT_STOPPED);
    if (this.#draining >= this.#limits.maxConcurrent) {
      return this.#finish(
        entry,
        '',
        'Pool sin capacidad: todas las plazas siguen ocupadas por cierres sin confirmar.',
      );
    }
    // Cola acotada: encolar sin limite es gastar sin limite en cuanto haya hueco.
    if (
      this.#active >= this.#limits.maxConcurrent &&
      this.#queue.length >= this.#limits.maxQueued
    ) {
      return this.#finish(
        entry,
        '',
        `Cola de subagentes llena (${this.#limits.maxConcurrent} en marcha, ` +
          `${this.#limits.maxQueued} en espera); no se encola mas trabajo. ` +
          'Espera a que haya una plaza. Pedir el cierre no la libera al momento.',
      );
    }
    const arrived = performance.now();
    const waitingError = await this.#waitForSlot(entry, parent, timeoutMs);
    if (waitingError !== undefined) return this.#finish(entry, '', waitingError);
    let draining: Promise<void> | undefined;
    try {
      if (entry.closed) return this.#finish(entry, '', entry.closeMessage ?? SUBAGENT_CLOSED);
      if (parent?.aborted) return this.#finish(entry, '', SUBAGENT_STOPPED);
      const remainingMs = Math.max(0, Math.ceil(timeoutMs - (performance.now() - arrived)));
      if (remainingMs === 0) return this.#finish(entry, '', timeoutMessage(timeoutMs));
      entry.info.status = 'en-marcha';
      entry.info.startedAt = this.#now();
      const out = await this.#execute(entry, {
        task,
        depth,
        tools,
        role,
        specialist,
        context,
        contexto,
        ...(entry.info.model ? { model: entry.info.model } : {}),
        ...(entry.info.background !== undefined ? { background: entry.info.background } : {}),
        parent,
        maxToolCalls,
        timeoutMs: remainingMs,
      });
      draining = out.draining;
      if (draining) {
        this.#draining++;
        entry.info.draining = true;
      }
      return this.#finish(entry, out.text, out.error, out.toolCalls, out.steps);
    } finally {
      if (draining) {
        // Abort no es confirmación. Conserva la plaza hasta que el runner
        // realmente se asiente, aunque el parte de error haya vuelto antes.
        void draining.then(() => {
          delete entry.info.draining;
          this.#draining--;
          this.#release();
          this.#prune();
        });
      } else {
        this.#release();
      }
    }
  }

  async #waitForSlot(
    entry: Entry,
    parent: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<string | undefined> {
    if (this.#active < this.#limits.maxConcurrent) {
      await this.#acquire();
      return undefined;
    }
    const expiry = new AbortController();
    const timer = setTimeout(() => expiry.abort(), timeoutMs);
    const signals = [entry.ctl.signal, expiry.signal, ...(parent ? [parent] : [])];
    try {
      if (await this.#acquire(AbortSignal.any(signals))) return undefined;
      if (entry.closed) return entry.closeMessage ?? SUBAGENT_CLOSED;
      if (parent?.aborted) return SUBAGENT_STOPPED;
      return `Tiempo agotado tras ${timeoutMs} ms en la cola de subagentes.`;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Cierra el registro de un hijo y avisa a los oyentes; devuelve el handoff. */
  #finish(
    entry: Entry,
    text: string,
    error: string | undefined,
    toolCalls?: number,
    steps?: RunStep[],
  ): SubagentResult {
    const endedAt = this.#now();
    entry.info.endedAt = endedAt;
    entry.info.durationMs = Math.max(0, endedAt - entry.info.queuedAt);
    entry.info.status =
      error === undefined
        ? 'hecho'
        : error === SUBAGENT_STOPPED || entry.closed
          ? 'cancelado'
          : 'error';
    if (error !== undefined) entry.info.error = error;
    if (toolCalls !== undefined) entry.info.toolCalls = toolCalls;
    if (text.trim()) entry.info.resultExcerpt = excerpt(text, 500);
    entry.pendingSends.length = 0;
    const result: SubagentResult = {
      id: entry.info.id,
      text: error === undefined ? text : '',
      depth: entry.info.depth,
      ...(error !== undefined ? { error } : {}),
      ...(toolCalls !== undefined ? { toolCalls } : {}),
      durationMs: entry.info.durationMs,
      ...(steps?.length ? { steps } : {}),
    };
    for (const listener of this.#listeners) {
      try {
        listener({ ...entry.info }, result);
      } catch {
        // Un oyente roto no puede tumbar al pool.
      }
    }
    this.#prune();
    return result;
  }

  /** Poda terminados viejos; no quita del registro a quien aún ocupa plaza. */
  #prune(): void {
    const canPrune = ({ info }: Entry) =>
      info.status !== 'en-cola' && info.status !== 'en-marcha' && !info.draining;
    let finished = 0;
    for (const entry of this.#entries.values()) {
      if (canPrune(entry)) finished++;
    }
    for (const [id, entry] of this.#entries) {
      if (finished <= this.#historyMax) break;
      if (!canPrune(entry)) continue;
      this.#entries.delete(id);
      finished--;
    }
  }

  /**
   * Toma un turno o espera en FIFO. La cola no salta nunca a un recien llegado.
   * Devuelve false si `signal` se aborta mientras espera: sale de la cola sin turno.
   */
  #acquire(signal?: AbortSignal): Promise<boolean> {
    if (this.#active < this.#limits.maxConcurrent) {
      this.#active++;
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const onAbort = (): void => {
        const at = this.#queue.indexOf(granted);
        if (at === -1) return;
        this.#queue.splice(at, 1);
        resolve(false);
      };
      const granted = (): void => {
        signal?.removeEventListener('abort', onAbort);
        resolve(true);
      };
      this.#queue.push(granted);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Libera el turno y arranca tantas tareas encoladas como quepan, en orden. */
  #release(): void {
    this.#active--;
    while (this.#active < this.#limits.maxConcurrent) {
      const next = this.#queue.shift();
      if (!next) break;
      this.#active++;
      next();
    }
  }

  async #execute(
    entry: Entry,
    opts: {
      task: string;
      depth: number;
      tools: string[] | undefined;
      role?: string;
      specialist?: string;
      context?: unknown;
      contexto?: string;
      model?: string;
      background?: boolean;
      parent?: AbortSignal;
      maxToolCalls: number;
      timeoutMs: number;
    },
  ): Promise<{
    text: string;
    error?: string;
    toolCalls?: number;
    steps?: RunStep[];
    draining?: Promise<void>;
  }> {
    const controller = new AbortController();
    const budget: SubagentBudget = Object.freeze({
      id: entry.info.id,
      maxToolCalls: opts.maxToolCalls,
      tools: Object.freeze([...(opts.tools ?? [])]),
      signal: controller.signal,
      registerSteer: (fn: (message: string) => void) => {
        entry.steer = fn;
        // Instrucciones que llegaron mientras estaba en cola o arrancando.
        for (const pending of entry.pendingSends.splice(0)) {
          try {
            fn(pending);
          } catch {
            // Canal roto al entregar lo encolado: el hijo sigue con su tarea.
          }
        }
      },
      setModel: (model: string) => {
        const clean = model.trim();
        if (clean) entry.info.model = clean;
      },
    });
    const expired = new Error(timeoutMessage(opts.timeoutMs));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort(expired);
        reject(expired);
      }, opts.timeoutMs);
    });
    // El /stop del hilo y el cierre individual cortan al hijo como el timeout
    // (misma señal), sin esperar a que acabe.
    const stopped = new Error(SUBAGENT_STOPPED);
    const closed = new Error(entry.closeMessage ?? SUBAGENT_CLOSED);
    const cuts: Array<{ signal: AbortSignal; error: Error; onAbort: () => void }> = [];
    const cut = new Promise<never>((_resolve, reject) => {
      const watch = (signal: AbortSignal, error: Error): void => {
        const onAbort = (): void => {
          controller.abort(error);
          reject(error);
        };
        cuts.push({ signal, error, onAbort });
        signal.addEventListener('abort', onAbort, { once: true });
      };
      if (opts.parent) watch(opts.parent, stopped);
      watch(entry.ctl.signal, closed);
    });
    // Un rechazo tardío (tras terminar el hijo) no debe quedar suelto.
    cut.catch(() => {});

    let workerDone = false;
    let workerClosed: Promise<void> | undefined;
    try {
      const worker = this.#deps.run({
        task: opts.task,
        depth: opts.depth,
        budget,
        ...(opts.role ? { role: opts.role } : {}),
        ...(opts.specialist ? { specialist: opts.specialist } : {}),
        ...(opts.context !== undefined ? { context: opts.context } : {}),
        ...(opts.contexto ? { contexto: opts.contexto } : {}),
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.background !== undefined ? { background: opts.background } : {}),
        ...(opts.tools ? { tools: Object.freeze([...opts.tools]) } : {}),
      });
      const markWorkerSettled = () => {
        workerDone = true;
      };
      workerClosed = worker.then(markWorkerSettled, markWorkerSettled);
      const result = await Promise.race([cut, worker, timeout]);
      const toolCalls =
        typeof result.toolCalls === 'number' && Number.isFinite(result.toolCalls)
          ? result.toolCalls
          : undefined;
      const childError =
        result.error === undefined || result.error === null ? '' : String(result.error).trim();
      const steps = sanitizeSteps(result.steps);
      if (childError)
        return { text: '', error: childError, toolCalls, ...(steps.length ? { steps } : {}) };

      if (toolCalls !== undefined && toolCalls > opts.maxToolCalls) {
        return {
          text: '',
          toolCalls,
          error:
            `El subagente hizo ${toolCalls} llamadas a herramientas ` +
            `y supero el limite de ${opts.maxToolCalls}.`,
        };
      }

      return { text: result.text, toolCalls, ...(steps.length ? { steps } : {}) };
    } catch (error) {
      return {
        text: '',
        ...(!workerDone && workerClosed ? { draining: workerClosed } : {}),
        // Si la senal ya esta abortada, el fallo es del corte (timeout, /stop
        // o cierre) aunque el hijo haya rechazado con su propio AbortError.
        error: entry.closed
          ? (entry.closeMessage ?? SUBAGENT_CLOSED)
          : controller.signal.reason === closed
            ? closed.message
            : controller.signal.reason === stopped
              ? stopped.message
              : controller.signal.aborted
                ? expired.message
                : errorMessage(error),
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      for (const { signal, onAbort } of cuts) signal.removeEventListener('abort', onAbort);
      // Abortar tambien al terminar bien: si el hijo dejo trabajo en segundo
      // plano, no debe seguir consumiendo despues de devolver el control.
      controller.abort();
    }
  }
}
