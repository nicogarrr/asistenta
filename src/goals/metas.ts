import { commandButton } from '../channels/telegram-shared.js';
import { sliceSafe } from '../text.js';
import { type Goal, type GoalStatus, splitGoalScope } from './store.js';

/**
 * `/metas`: las metas (objetivos de largo recorrido) a la vista, con su avance y botones
 * para gobernarlas sin pasar por el modelo. Cero tokens: es una vista del almacén y
 * cinco órdenes que llaman a la MISMA herramienta `objetivo` (sus reglas no se duplican).
 *
 * Permisos (las metas gastan días de trabajo autónomo, así que nada sale de un toque suelto):
 * - Activar y cancelar piden un segundo toque («✅ Sí, activar» / «🗑️ Sí, cancelar»); el
 *   primero enseña lo que se va a activar, palabra por palabra.
 * - Una meta BLOQUEADA no se reanuda desde aquí: espera tu respuesta en el chat. El propio
 *   mensaje de /metas no cuenta como respuesta (la herramienta lo daría por bueno).
 * - Solo las metas de ESTE chat privado; el id del botón es el prefijo de 8 caracteres.
 */

export const BARRA_CELDAS = 8;
export const PREFIJO_ID = 8;

const ESTADO: Record<GoalStatus, string> = {
  proposed: '🆕 propuesta, espera tu sí',
  active: '▶️ activa',
  paused: '⏸ en pausa',
  blocked: '✋ bloqueada, te espera',
  done: '✅ cumplida',
  cancelled: '✖️ cancelada',
};

export type MetaAccion =
  | 'ver'
  | 'activar'
  | 'activarsi'
  | 'pausar'
  | 'reanudar'
  | 'cancelar'
  | 'cancelarsi';
const ACCIONES: readonly MetaAccion[] = [
  'ver',
  'activar',
  'activarsi',
  'pausar',
  'reanudar',
  'cancelar',
  'cancelarsi',
];

/** `▓▓▓░░░░░ 3/8`: el avance del plan. Plan vacío = sin barra. */
export function barraAvance(plan: ReadonlyArray<{ done: boolean }>): string {
  if (plan.length === 0) return 'sin plan';
  const hechos = plan.filter((s) => s.done).length;
  const llenas = Math.round((hechos / plan.length) * BARRA_CELDAS);
  // Una barra llena solo si está todo hecho; con algo pendiente nunca se redondea a «completa».
  const n = hechos < plan.length ? Math.min(llenas, BARRA_CELDAS - 1) : BARRA_CELDAS;
  return `${'▓'.repeat(n)}${'░'.repeat(BARRA_CELDAS - n)} ${hechos}/${plan.length}`;
}

/** Las metas de este chat que siguen vivas (propuestas, activas, en pausa o bloqueadas). */
export function metasDelChat(goals: readonly Goal[], chatKey: string): Goal[] {
  return goals
    .filter(
      (g) =>
        splitGoalScope(g.scope).chatKey === chatKey &&
        g.status !== 'done' &&
        g.status !== 'cancelled',
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function idCorto(goal: Pick<Goal, 'id'>): string {
  return goal.id.slice(0, PREFIJO_ID);
}

type Boton = { label: string; action: string };

function botones(g: Goal): Boton[] {
  const id = idCorto(g);
  const out: Array<Boton | undefined> = [];
  if (g.status === 'proposed') out.push(commandButton('✅ Activar', 'metas', id, 'activar'));
  if (g.status === 'active') out.push(commandButton('⏸ Pausar', 'metas', id, 'pausar'));
  if (g.status === 'paused') out.push(commandButton('▶️ Reanudar', 'metas', id, 'reanudar'));
  out.push(
    commandButton(g.status === 'proposed' ? '🗑️ Descartar' : '🗑️ Cancelar', 'metas', id, 'cancelar'),
  );
  return out.filter((b): b is Boton => b !== undefined);
}

export function metasVista(goals: readonly Goal[]): { text: string; buttons: Boton[] } {
  if (goals.length === 0) {
    return {
      text: 'No tienes metas en marcha. Cuéntame qué quieres conseguir y te propongo un plan con pasos; no hago nada hasta que digas que sí.',
      buttons: [],
    };
  }
  const lineas: string[] = [`🎯 Tus metas (${goals.length})`];
  const bs: Boton[] = [];
  goals.forEach((g, i) => {
    lineas.push(
      '',
      `${i + 1}. ${sliceSafe(g.title, 120)}`,
      `   ${ESTADO[g.status]}`,
      `   ${barraAvance(g.plan)}`,
    );
    const siguiente = g.plan.find((s) => !s.done);
    if (siguiente && g.status !== 'proposed')
      lineas.push(`   Siguiente: ${sliceSafe(siguiente.text, 120)}`);
    if (g.status === 'blocked' && g.blockedReason) {
      lineas.push(`   Espera tu decisión: ${sliceSafe(g.blockedReason, 200)}`);
      lineas.push('   Respóndeme en el chat y la reanudo.');
    } else if (g.lastOutcome) {
      lineas.push(`   Último resultado: ${sliceSafe(g.lastOutcome, 160)}`);
    }
    for (const b of botones(g)) bs.push({ ...b, label: `${i + 1}. ${b.label}` });
  });
  return { text: lineas.join('\n'), buttons: bs };
}

export function parseMetasOrden(
  args: string,
): { kind: 'lista' } | { kind: 'accion'; accion: MetaAccion; id: string } | { kind: 'mal' } {
  const t = args.trim();
  if (!t) return { kind: 'lista' };
  const m = /^([a-z]{1,16})\s+([A-Za-z0-9-]{4,40})$/.exec(t);
  if (!m) return { kind: 'mal' };
  const accion = m[1] as MetaAccion;
  if (!ACCIONES.includes(accion)) return { kind: 'mal' };
  return { kind: 'accion', accion, id: m[2] as string };
}

/** Un prefijo de id de una sola meta del chat; null si no hay o hay varias. */
export function resolverMeta(goals: readonly Goal[], prefijo: string): Goal | null {
  const p = prefijo.toLowerCase();
  if (p.length < 4) return null;
  const hits = goals.filter((g) => g.id.toLowerCase().startsWith(p));
  return hits.length === 1 ? (hits[0] as Goal) : null;
}

export interface MetasDeps {
  /** Todas las metas del almacén (se filtran aquí por chat). */
  list(): Goal[];
  /** La acción de la herramienta `objetivo` sobre esa meta; devuelve su texto. */
  run(
    goal: Goal,
    action: 'activar' | 'pausar' | 'reanudar' | 'cancelar',
  ): Promise<{ text: string; error: boolean }>;
}

export async function metasComando(
  args: string,
  chatKey: string,
  deps: MetasDeps,
): Promise<{ text: string; buttons: Boton[] }> {
  const orden = parseMetasOrden(args);
  const propias = metasDelChat(deps.list(), chatKey);
  if (orden.kind === 'lista') return metasVista(propias);
  if (orden.kind === 'mal') {
    return { text: 'Uso: /metas (las ves, con botones para gobernarlas).', buttons: [] };
  }
  const meta = resolverMeta(propias, orden.id);
  if (!meta) {
    return {
      text: 'Esa meta ya no está o no es de este chat. /metas para ver las vivas.',
      buttons: [],
    };
  }
  const { accion } = orden;
  const id = idCorto(meta);
  const t = sliceSafe(meta.title, 120);
  if (accion === 'ver') return metasVista([meta]);
  if (accion === 'activar') {
    if (meta.status !== 'proposed')
      return { text: `«${t}» no está propuesta (está ${ESTADO[meta.status]}).`, buttons: [] };
    const pasos = meta.plan.map((s, i) => `${i + 1}. ${s.text}`).join('\n');
    return {
      text: [
        `Vas a activar «${t}». Trabajará por su cuenta en ticks (${meta.cadence}, hora local) y te avisará solo de novedades o decisiones.`,
        `Lo que pediste: ${meta.verbatim}`,
        'Plan:',
        pasos,
      ].join('\n'),
      buttons: [
        commandButton('✅ Sí, activar', 'metas', id, 'activarsi'),
        commandButton('Mejor no', 'metas', id, 'ver'),
      ].filter((b): b is Boton => b !== undefined),
    };
  }
  if (accion === 'cancelar') {
    return {
      text: `¿Cancelar «${t}»? Se borra su programación y ya no habrá más ticks. El plan y el avance no se pueden recuperar.`,
      buttons: [
        commandButton('🗑️ Sí, cancelar', 'metas', id, 'cancelarsi'),
        commandButton('Mejor no', 'metas', id, 'ver'),
      ].filter((b): b is Boton => b !== undefined),
    };
  }
  if (accion === 'reanudar' && meta.status === 'blocked') {
    // El mensaje de /metas no es la respuesta que la meta espera: la herramienta lo contaría.
    return {
      text: `«${t}» está bloqueada esperando tu decisión${meta.blockedReason ? `: ${sliceSafe(meta.blockedReason, 200)}` : ''}. Respóndeme en el chat y la reanudo.`,
      buttons: [],
    };
  }
  const permitida: Record<string, GoalStatus[]> = {
    activarsi: ['proposed'],
    pausar: ['active'],
    reanudar: ['paused'],
    cancelarsi: ['proposed', 'active', 'paused', 'blocked'],
  };
  if (!permitida[accion]?.includes(meta.status)) {
    return { text: `«${t}» está ${ESTADO[meta.status]}: eso ya no aplica.`, buttons: [] };
  }
  const real = {
    activarsi: 'activar',
    pausar: 'pausar',
    reanudar: 'reanudar',
    cancelarsi: 'cancelar',
  }[accion as 'activarsi'] as 'activar' | 'pausar' | 'reanudar' | 'cancelar';
  const r = await deps.run(meta, real);
  return { text: r.error ? `No se pudo: ${r.text}` : r.text, buttons: [] };
}
