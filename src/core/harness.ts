/**
 * Tiering del harness por capacidad del modelo (la lección amarga aplicada).
 *
 * El andamiaje pesado —listar las ~68 herramientas en cada petición, precargarlas
 * por patrón o interponer un cargador— ayuda a los modelos débiles o locales, pero
 * con la vanguardia es lastre: más tokens, más magia y menos control para el modelo.
 *
 * - `lean`  : modelo fuerte. Carga diferida + cargador, SIN precarga automática por
 *             patrón: el modelo decide qué necesita (`cargar_herramienta`). Menos
 *             tokens y menos comportamiento implícito.
 * - `full`  : modelo débil/local. También carga diferida (núcleo mínimo siempre,
 *             resto bajo demanda), pero CON precarga automática por patrón del
 *             mensaje: cuando el patrón acierta no hay indirección que un modelo
 *             pequeño pueda fallar, y el cargador queda como descubrimiento de
 *             reserva. Antes `full` mandaba los ~68 esquemas de dominio en cada
 *             turno (~26-30k tokens en un «hola»); diferir con precarga recorta
 *             ese coste sin quitar ninguna capacidad: lo precargado o cargado
 *             pasa por la misma Gate, con la misma aprobación, que en eager.
 * - `auto`  : elige según las capacidades del modelo (razona / contexto amplio → lean;
 *             local o ventana corta → full).
 *
 * `PA_HARNESS=lean|full|auto` lo fuerza. La decisión se registra para observabilidad.
 * Escape a eager total (comportamiento anterior a diferir en full):
 * `PA_DIFERIR_HERRAMIENTAS=0`.
 */
import { envSwitch } from '../env-flags.js';
import { type ModelCaps, type ModelConfigLike, resolveModelCaps } from './models.js';

export type HarnessSetting = 'lean' | 'full' | 'auto';
/** Modo efectivo que se aplica (auto ya resuelto). */
export type HarnessMode = 'lean' | 'full';

export interface HarnessDecision {
  /** Modo efectivo que se aplica. */
  mode: HarnessMode;
  /** Lo que pidió el operador (por env), antes de resolver `auto`. */
  requested: HarnessSetting;
  /** Por qué se eligió este modo (para logs y /uso). */
  reason: string;
}

export function parseHarnessSetting(raw: string | undefined): HarnessSetting {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === 'lean' || v === 'full' || v === 'auto') return v;
  // Valor ausente o desconocido: el comportamiento sensato es decidir por modelo.
  return 'auto';
}

/**
 * ¿Es un modelo "fuerte"? Heurística deliberadamente simple y auditable: razona, o
 * tiene una ventana amplia (>= 200k). Los locales (ventana corta, sin razonamiento)
 * y los rápidos de ventana media quedan fuera y reciben el harness completo.
 */
export function isFrontierModel(caps: Pick<ModelCaps, 'reasoning' | 'contextWindow'>): boolean {
  return caps.reasoning || caps.contextWindow >= 200_000;
}

export function decideHarness(
  setting: HarnessSetting,
  caps: Pick<ModelCaps, 'id' | 'reasoning' | 'contextWindow'>,
): HarnessDecision {
  if (setting === 'lean') {
    return { mode: 'lean', requested: setting, reason: 'PA_HARNESS=lean' };
  }
  if (setting === 'full') {
    return { mode: 'full', requested: setting, reason: 'PA_HARNESS=full' };
  }
  const frontier = isFrontierModel(caps);
  const why = frontier
    ? `modelo fuerte (${caps.id}: ${caps.reasoning ? 'razona' : 'ventana amplia'})`
    : `modelo débil/local (${caps.id}: ctx ${caps.contextWindow})`;
  return {
    mode: frontier ? 'lean' : 'full',
    requested: setting,
    reason: `auto → ${frontier ? 'lean' : 'full'} (${why})`,
  };
}

/** Decide a partir del entorno y la config del modelo activo. */
export function resolveHarness(
  env: Readonly<Record<string, string | undefined>>,
  config: ModelConfigLike = {},
): HarnessDecision {
  return decideHarness(parseHarnessSetting(env.PA_HARNESS), resolveModelCaps(config));
}

/** Opciones de herramientas que `PersonalAgent.create` recibe según el harness. */
export interface HarnessToolOptions {
  /** Diferir los esquemas de dominio: núcleo mínimo + cargador, resto bajo demanda. */
  deferTools: boolean;
  /** Precargar por patrón del mensaje antes de la primera llamada al modelo. */
  autoLoadTools: boolean;
}

/**
 * Traduce la decisión de harness a opciones de herramientas. Es el único sitio
 * que decide esto: lo usan el daemon y `pa chat`/`pa run` locales (que antes no
 * diferían nunca, ni siquiera en lean).
 *
 * - `full` difiere CON precarga por patrón: el modelo débil recibe ya cargada la
 *   herramienta que el mensaje pide, sin tener que descubrirla; si el patrón no
 *   acierta, el catálogo del cargador la sigue ofreciendo por nombre y grupo.
 * - `lean` difiere SIN precarga: el modelo fuerte decide.
 * - `PA_DIFERIR_HERRAMIENTAS=0` vuelve a eager total en cualquier modo (escape
 *   si un modelo local concreto se atasca con el cargador).
 *
 * Diferir no toca seguridad: la Gate juzga cada llamada igual esté el esquema
 * precargado, cargado a demanda o eager, y lo sensible sigue sin bajar de
 * modelo (guarda de routing, frente tokens B).
 */
export function harnessToolOptions(
  decision: Pick<HarnessDecision, 'mode'>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): HarnessToolOptions {
  return {
    deferTools: envSwitch(env.PA_DIFERIR_HERRAMIENTAS, true),
    autoLoadTools: decision.mode === 'full',
  };
}
