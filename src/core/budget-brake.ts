/**
 * Freno de presupuesto diario (F2): que el presupuesto cambie el comportamiento
 * ANTES de gastar más, no solo avisar cuando ya se superó.
 *
 * - Con `PA_BUDGET_MODO=frenar` y el gasto de hoy por encima de
 *   `PA_DAILY_BUDGET_EUR`, los turnos nuevos van al modelo barato (el primero
 *   configurado de PA_MODELO_RAPIDO, PA_UTILITY_MODEL, PA_FALLBACK_MODEL) y el
 *   trabajo de fondo (bandeja, ojo/attention, consolidación nocturna, evolve)
 *   se aplaza: nada se pierde, se retoma cuando el freno se levanta o al día
 *   siguiente. Con `avisar` (default) todo sigue como antes: solo el aviso.
 * - El freno nunca bloquea responder al dueño: solo baja el modelo y aplaza
 *   fondo. El dueño lo levanta para hoy diciendo «seguir igual hoy» (o con el
 *   botón del aviso); mañana vuelve solo.
 * - Lo que nunca se frena: responder al dueño y los avisos de seguridad.
 * - El coste es el estimado de siempre (catálogo / PA_PRICE_*): nunca la
 *   factura del proveedor. Por eso el aviso y /consumo dicen «estimado».
 *
 * Puro salvo `BudgetBrakeStore` (un JSON pequeño en el estado, como
 * `modelos.json`): la decisión, el modelo barato y las frases del dueño se
 * prueban sin disco ni red.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setAsideCorrupt, writeFileReplacing } from '../fs-tmp.js';
import { formatEur } from './usage-format.js';

/** PA_BUDGET_MODO: 'avisar' solo avisa (como antes); 'frenar' además frena. */
export type BudgetMode = 'avisar' | 'frenar';

/**
 * Tope de trabajo de fondo aplazado que se cuenta en un día: la cola no crece
 * sin límite y el resumen de la mañana avisa si se llegó al tope.
 */
export const BUDGET_BRAKE_MAX_DEFERRED = 50;

/** Etiquetas de los botones del aviso de presupuesto superado. */
export const BUDGET_OVERRIDE_LABEL = 'Seguir igual hoy';
export const BUDGET_KEEP_BRAKE_LABEL = 'Seguir con el freno';

export interface BudgetBrakeInput {
  /** PA_BUDGET_MODO; undefined = sin configurar = 'avisar'. */
  mode: BudgetMode | undefined;
  /** PA_DAILY_BUDGET_EUR; 0 o ausente = sin límite. */
  budgetEur: number;
  /** Gasto de hoy ya redondeado a céntimos (la misma cifra que /consumo). */
  todayCostEur: number;
  /** Día (YYYY-MM-DD) en que el dueño dijo «seguir igual hoy», o null. */
  overrideDay: string | null;
  /** Día local actual (YYYY-MM-DD). */
  today: string;
}

export interface BudgetBrakeDecision {
  /** true = el freno está activo: bajar el modelo y aplazar el fondo. */
  active: boolean;
  reason: string;
}

/**
 * ¿Está el freno activo? Puro. La regla de dinero es la misma que el aviso de
 * siempre (`dailyBudgetExceeded`): superado es estrictamente mayor, así que
 * gastar exactamente el presupuesto no frena.
 */
export function budgetBrakeDecision(input: BudgetBrakeInput): BudgetBrakeDecision {
  if (input.mode !== 'frenar')
    return { active: false, reason: 'modo avisar: el presupuesto solo avisa' };
  if (!Number.isFinite(input.budgetEur) || input.budgetEur <= 0)
    return { active: false, reason: 'sin presupuesto diario' };
  if (!(input.todayCostEur > input.budgetEur))
    return { active: false, reason: 'dentro del presupuesto' };
  if (input.overrideDay === input.today)
    return { active: false, reason: 'el dueño dijo seguir igual hoy' };
  return { active: true, reason: 'presupuesto diario superado' };
}

/** El modelo barato del freno: rápido, si no el de fondo, si no el de respaldo. */
export function cheapModelFor(
  models: {
    fastModel?: string;
    utilityModel?: string;
    fallbackModel?: string;
  },
  primaryModel?: string,
): string | undefined {
  const primary = primaryModel?.trim().toLowerCase();
  for (const m of [models.fastModel, models.utilityModel, models.fallbackModel]) {
    const id = m?.trim();
    if (!id) continue;
    if (primary && id.toLowerCase() === primary) continue;
    return id;
  }
  return undefined;
}

export interface TurnDegradeInput {
  brakeActive: boolean;
  cheapModel: string | undefined;
  /** Modelo elegido con /modelo en esta conversación: manda sobre el freno. */
  modelChoice: string | undefined;
  /**
   * Aprobación humana pendiente en este agente: ese turno no se degrada nunca.
   * El freno baja el modelo de los turnos nuevos, no el del trabajo que ya
   * está esperando un permiso del dueño.
   */
  awaitingApproval: boolean;
  /**
   * Motivo por el que ESTE turno no baja de modelo aunque haya freno: tarea
   * sensible o compleja (router.sensitiveRouteReason/complexRouteReason).
   * El presupuesto no compra una respuesta peor justo en pagar/borrar/enviar.
   */
  neverDegradeReason?: string | null;
}

/**
 * ¿Va este turno al modelo barato? Puro. El invariante que protege el property
 * test: con una aprobación pendiente, nunca.
 */
export function shouldDegradeTurn(input: TurnDegradeInput): {
  degrade: boolean;
  model?: string;
  reason: string;
} {
  if (!input.brakeActive) return { degrade: false, reason: 'freno inactivo' };
  if (input.awaitingApproval)
    return { degrade: false, reason: 'aprobación pendiente: no se degrada el turno' };
  if (input.modelChoice !== undefined)
    return { degrade: false, reason: '/modelo manda sobre el freno' };
  if (input.neverDegradeReason) return { degrade: false, reason: input.neverDegradeReason };
  if (!input.cheapModel) return { degrade: false, reason: 'sin modelo barato configurado' };
  return {
    degrade: true,
    model: input.cheapModel,
    reason: 'presupuesto diario superado: turno con el modelo barato',
  };
}

/** Lo que el dueño dice para levantar el freno hoy (o para dejarlo). */
export type BudgetOwnerIntent = 'override' | 'keep-brake';

/**
 * Frase del dueño (escrita o la etiqueta del botón) -> intención, o null si no
 * es una frase del freno. Solo el DM del dueño la usa; fuera de ahí no se mira.
 */
export function parseBudgetOwnerIntent(text: string): BudgetOwnerIntent | null {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[¿?¡!.,]+/g, '')
    .replace(/\s+/g, ' ');
  if (
    t === 'seguir igual hoy' ||
    t === 'sigue igual hoy' ||
    t === 'sin freno hoy' ||
    t === 'modelo normal hoy' ||
    t === 'seguir con el modelo normal hoy' ||
    t === 'seguir con el modelo normal'
  )
    return 'override';
  if (t === 'seguir con el freno' || t === 'mantener el freno') return 'keep-brake';
  return null;
}

/**
 * Texto del aviso de presupuesto superado (una vez al día) y, en modo frenar,
 * los botones para levantarlo o dejarlo. En modo avisar, el texto de siempre.
 */
export function budgetWarningText(input: {
  /** PA_BUDGET_MODO; undefined = sin configurar = 'avisar'. */
  mode: BudgetMode | undefined;
  budgetEur: number;
  todayCostEur: number;
  cheapModel?: string;
}): { text: string; buttons?: Array<{ label: string; action: string }> } {
  if (input.mode !== 'frenar') {
    return { text: 'Aviso: has alcanzado el presupuesto diario configurado.' };
  }
  const model = input.cheapModel ? ` (${input.cheapModel})` : '';
  return {
    text:
      `⚠️ Presupuesto diario superado (estimado): ${formatEur(input.todayCostEur * 1_000_000)} ` +
      `de ${formatEur(input.budgetEur * 1_000_000)}. A partir de ahora los turnos nuevos van ` +
      `con el modelo barato${model} y el trabajo de fondo (bandeja, ojo, consolidación, evolve) ` +
      `queda aplazado hasta mañana; nada se pierde. ¿Sigo así hoy o sigo igual?`,
    buttons: [
      { label: BUDGET_OVERRIDE_LABEL, action: 'qr:o1' },
      { label: BUDGET_KEEP_BRAKE_LABEL, action: 'qr:o2' },
    ],
  };
}

/**
 * Línea de estado del freno para /consumo (solo lectura, como el resto del
 * informe). null si no hay nada que decir (modo avisar o sin presupuesto).
 */
export function budgetStatusLine(input: BudgetBrakeInput & { cheapModel?: string }): string | null {
  if (input.mode !== 'frenar' || !Number.isFinite(input.budgetEur) || input.budgetEur <= 0)
    return null;
  const decision = budgetBrakeDecision(input);
  if (decision.active) {
    const model = input.cheapModel ? ` ${input.cheapModel}` : ' el modelo barato';
    return `Freno activo: los turnos nuevos van con${model} y el trabajo de fondo queda aplazado hasta mañana.`;
  }
  if (input.overrideDay === input.today && input.todayCostEur > input.budgetEur)
    return 'Freno en pausa hoy: el dueño dijo «seguir igual hoy».';
  return null;
}

/** Lo que el agente necesita para degradar un turno: el modelo y el motivo. */
export interface BudgetBrakeRun {
  model: string;
  reason: string;
  /** Trabajo explícito del delegado, sin la cabecera generada de su rol. Solo para el freno. */
  workText?: string;
}

interface StoredBrakeState {
  overrideDay: string | null;
  deferredDay: string | null;
  deferredCount: number;
  deferredCapped: boolean;
  deferredKinds: Record<string, number>;
  /** Tipos ya contados una sola vez en `deferredDay` (resumen, consolidación, evolve). */
  deferredOnce: string[];
}

const EMPTY_STATE: StoredBrakeState = {
  overrideDay: null,
  deferredDay: null,
  deferredCount: 0,
  deferredCapped: false,
  deferredKinds: {},
  deferredOnce: [],
};

/**
 * Estado del freno en `<estado>/budget-brake.json`: el día del override y el
 * trabajo de fondo aplazado (con tope). Un fichero roto se aparta y se empieza
 * vacío, como `modelos.json`: perder el override es seguro (el freno vuelve) y
 * perder el conteo solo acorta la línea del resumen de la mañana.
 */
export class BudgetBrakeStore {
  readonly #file: string;

  constructor(file: string) {
    this.#file = file;
  }

  #read(): StoredBrakeState {
    if (!existsSync(this.#file)) return { ...EMPTY_STATE, deferredKinds: {}, deferredOnce: [] };
    try {
      const raw: unknown = JSON.parse(readFileSync(this.#file, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...EMPTY_STATE };
      const r = raw as Record<string, unknown>;
      const kinds: Record<string, number> = {};
      if (
        r.deferredKinds &&
        typeof r.deferredKinds === 'object' &&
        !Array.isArray(r.deferredKinds)
      ) {
        for (const [k, v] of Object.entries(r.deferredKinds as Record<string, unknown>)) {
          if (typeof v === 'number' && Number.isFinite(v) && v > 0) kinds[k] = v;
        }
      }
      return {
        overrideDay: typeof r.overrideDay === 'string' ? r.overrideDay : null,
        deferredDay: typeof r.deferredDay === 'string' ? r.deferredDay : null,
        deferredCount:
          typeof r.deferredCount === 'number' && Number.isFinite(r.deferredCount)
            ? Math.max(0, Math.floor(r.deferredCount))
            : 0,
        deferredCapped: r.deferredCapped === true,
        deferredKinds: kinds,
        deferredOnce: Array.isArray(r.deferredOnce)
          ? r.deferredOnce.filter((v): v is string => typeof v === 'string')
          : [],
      };
    } catch {
      setAsideCorrupt(this.#file);
      return { ...EMPTY_STATE, deferredKinds: {}, deferredOnce: [] };
    }
  }

  #write(state: StoredBrakeState): void {
    mkdirSync(dirname(this.#file), { recursive: true });
    writeFileReplacing(this.#file, JSON.stringify(state), { mode: 0o600 });
  }

  overrideDay(): string | null {
    return this.#read().overrideDay;
  }

  isOverridden(day: string): boolean {
    return this.#read().overrideDay === day;
  }

  /** El dueño dijo «seguir igual hoy»: el freno no actúa el resto del día. */
  setOverride(day: string): void {
    const state = this.#read();
    state.overrideDay = day;
    this.#write(state);
  }

  /**
   * Anota trabajo de fondo aplazado por el freno. Con `oncePerDay` (resumen de
   * la bandeja, consolidación, evolve: ocurren una vez por noche) solo cuenta
   * la primera vez de cada día; sin él cuenta cada evento (correo, reuniones).
   * Al cambiar de día el conteo se reinicia. Pasado el tope, se marca
   * `capped` y ya no se cuenta más ese día.
   */
  noteDeferred(day: string, kind: string, count = 1, opts?: { oncePerDay?: boolean }): void {
    const state = this.#read();
    if (state.deferredDay !== day) {
      state.deferredDay = day;
      state.deferredCount = 0;
      state.deferredCapped = false;
      state.deferredKinds = {};
      state.deferredOnce = [];
    }
    if (opts?.oncePerDay) {
      if (state.deferredOnce.includes(kind)) return;
      state.deferredOnce.push(kind);
    }
    if (state.deferredCapped) return;
    const add = Math.max(0, Math.floor(count) || 0);
    const room = BUDGET_BRAKE_MAX_DEFERRED - state.deferredCount;
    const taken = Math.min(add, room);
    if (taken < add) state.deferredCapped = true;
    state.deferredCount += taken;
    if (taken > 0) state.deferredKinds[kind] = (state.deferredKinds[kind] ?? 0) + taken;
    this.#write(state);
  }

  /** Cuánto fondo se aplazó un día (0 si es otro día o no hay nada). */
  deferredCount(day: string): number {
    const state = this.#read();
    return state.deferredDay === day ? state.deferredCount : 0;
  }

  /**
   * Línea para el resumen de la mañana: lo aplazado AYER (o antes), o null si
   * no hay nada. Al leerla se borra: el resumen de mañana no repite el de hoy.
   * El mismo día no sale nada: lo de hoy aún se puede retomar hoy.
   */
  morningLine(today: string): string | null {
    const state = this.#read();
    if (!state.deferredDay || state.deferredDay >= today || state.deferredCount === 0) return null;
    const n = state.deferredCount;
    const kinds = Object.entries(state.deferredKinds)
      .sort((a, b) => b[1] - a[1])
      .map(([kind, c]) => `${kind} ${c}`)
      .join(', ');
    const line =
      `Ayer el freno de presupuesto aplazó ${n === 1 ? '1 tarea' : `${n} tareas`} de fondo` +
      (kinds ? ` (${kinds})` : '') +
      (state.deferredCapped
        ? `; se llegó al tope de ${BUDGET_BRAKE_MAX_DEFERRED} y algunas quedaron sin contar`
        : '') +
      `: se aplazaron, no se perdieron; hoy se retoman.`;
    state.deferredDay = null;
    state.deferredCount = 0;
    state.deferredCapped = false;
    state.deferredKinds = {};
    state.deferredOnce = [];
    this.#write(state);
    return line;
  }
}
