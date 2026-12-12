/**
 * The `objetivo` tool: Nico states a long-haul goal in natural language and
 * the daemon works on it for days (capability 4).
 *
 * Lifecycle: proponer shows the plan (Spanish, one Telegram-legible piece) and
 * waits; activar starts the ticks - and only ever through the Gate, which
 * hardcodes `objetivo:activar` as always-ask, the same treatment as a factory
 * install: days of autonomous work need a human yes, every time, never a memo.
 * pausar/reanudar/cancelar manage it afterwards; avance is how a tick records
 * progress on the approved plan.
 *
 * The scope comes from the caller, never from the model: a goal acts on the
 * chat that owns it and its notifications go there and nowhere else.
 */
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { Cron } from 'croner';
import { QUESTION_BUDGET } from '../approval-text.js';
import { lazySchema, Type } from '../core/lazy-schema.js';
import { localTimeZone } from '../datecontext.js';
import type { Store } from '../db.js';
import { type GoalWorkstreamProjection, projectGoal } from '../goals/projection.js';
import { goalRoutineName } from '../goals/runner.js';
import { type Goal, type GoalStore, MAX_ACTIVE_GOALS, MAX_PROPOSED_GOALS } from '../goals/store.js';
import { esSuperficieDueno, superficieDeAmbito } from '../memory/superficies.js';
import { sliceSafe } from '../text.js';
import { fechaCortaEs } from './reminder.js';

/** Two ticks of one goal never land closer than this: autonomy, not a spin loop. */
export const MIN_GOAL_TICK_MS = 60 * 60_000;

/**
 * Telegram's per-message ceiling is 4096 chars and the channel splits anything
 * longer into 4000-char chunks. The proposal Nico approves must stay ONE piece
 * (his rule), so the whole message is budgeted before anything is stored:
 * over budget is an honest error, never a silently truncated plan.
 */
export const MAX_PROPOSAL_CHARS = 3900;

const Params = lazySchema(() =>
  Type.Object({
    action: Type.Union([
      Type.Literal('proponer'),
      Type.Literal('activar'),
      Type.Literal('pausar'),
      Type.Literal('reanudar'),
      Type.Literal('cancelar'),
      Type.Literal('listar'),
      Type.Literal('estado'),
      Type.Literal('avance'),
      Type.Literal('actividad'),
      Type.Literal('registrar'),
      Type.Literal('cerrar'),
      Type.Literal('buscar'),
    ]),
    id: Type.Optional(
      Type.String({
        description: 'Goal id (from proponer/listar). All actions but proponer/listar.',
      }),
    ),
    titulo: Type.Optional(Type.String({ description: 'proponer: short title, in Spanish.' })),
    objetivo: Type.Optional(
      Type.String({ description: "proponer: the user's objective, verbatim." }),
    ),
    pasos: Type.Optional(
      Type.Array(Type.String(), {
        description: 'proponer: the plan, one step per entry, in order.',
      }),
    ),
    cadencia: Type.Optional(
      Type.String({
        description:
          'proponer: 5-field local cron for the ticks (min hour dom mon dow), at most once an hour, e.g. "20 * * * *".',
      }),
    ),
    paso: Type.Optional(Type.Number({ description: 'avance: 1-based step number completed.' })),
    nota: Type.Optional(
      Type.String({
        description:
          'avance: what happened in that step. registrar: progress/setback/decision note. cerrar: the evidence it is done (required).',
      }),
    ),
    tipo: Type.Optional(
      Type.Union(
        [
          Type.Literal('progreso'),
          Type.Literal('retroceso'),
          Type.Literal('decision'),
          Type.Literal('nota'),
        ],
        { description: 'registrar: kind of activity entry (default progreso).' },
      ),
    ),
    query: Type.Optional(
      Type.String({ description: 'buscar: words to find a goal by title or objective.' }),
    ),
  }),
);

function reply(text: string, isError = false): AgentToolResult {
  return { content: [{ type: 'text', text }], details: {}, isError };
}

/** Same rule as repeating reminders: 5 fields, and never closer than an hour apart. */
export function checkCadence(expr: string): string | null {
  const fields = expr.trim().split(/\s+/).filter(Boolean);
  if (fields.length !== 5) {
    return 'La cadencia usa 5 campos (min hora día mes díaSemana), sin segundos.';
  }
  let runs: Date[];
  try {
    runs = new Cron(fields.join(' '), { paused: true, timezone: localTimeZone() }).nextRuns(8);
  } catch {
    return `La cadencia "${expr}" no es un cron válido.`;
  }
  if (runs.length === 0) {
    // e.g. "0 0 30 2 *" (30 de febrero): valid syntax, never fires - an
    // activated goal on it would promise work and stay dead forever.
    return 'Esa cadencia no tiene ninguna ejecución futura (revisa día y mes).';
  }
  for (let i = 1; i < runs.length; i++) {
    const gap = (runs[i]?.getTime() ?? 0) - (runs[i - 1]?.getTime() ?? 0);
    if (gap < MIN_GOAL_TICK_MS) {
      return 'Un objetivo no puede tener ticks más de una vez por hora.';
    }
  }
  return null;
}

/**
 * Próximos ticks de una cadencia en la hora de pared de PA_TIMEZONE, en español
 * («lun 09/11 09:00, mar 10/11 09:00»). Vacío si la cadencia no vale o no tiene
 * ejecuciones futuras: la propuesta lo dice con su propio aviso.
 */
export function nextTicksEs(cadence: string, count = 3, from: Date = new Date()): string {
  try {
    const runs = new Cron(cadence.trim(), { paused: true, timezone: localTimeZone() }).nextRuns(
      count,
      from,
    );
    return runs.map((d) => fechaCortaEs(d)).join(', ');
  } catch {
    return '';
  }
}

/**
 * Lo que enseña la pregunta del Gate al activar: el objetivo GUARDADO, palabra por
 * palabra (título, lo que pidió, cada paso y la cadencia). Sin esto la pregunta solo
 * decía el id, y un objetivo propuesto justo después de leer una web podía llevar
 * texto copiado de ella que Nico no veía al aprobar.
 */
export function formatActivation(goal: Goal): string {
  const steps = goal.plan.map((s, i) => `${i + 1}. ${s.text}`).join('\n');
  return [
    `Objetivo: "${goal.title}"`,
    `Lo que pediste: ${goal.verbatim}`,
    'Plan:',
    steps,
    `Cadencia: "${goal.cadence}"`,
  ].join('\n');
}

/** Margen para la cabecera y el motivo de la pregunta de activación. */
const ACTIVATION_HEADER = 300;

/** The plan Nico approves: Spanish, one piece, no JSON. */
export function formatProposal(goal: Goal): string {
  const steps = goal.plan.map((s, i) => `${i + 1}. ${s.text}`).join('\n');
  return [
    `🎯 Objetivo propuesto: "${goal.title}"`,
    '',
    `Lo que pediste: ${goal.verbatim}`,
    '',
    'Plan:',
    steps,
    '',
    `Cadencia de trabajo: cada tick según "${goal.cadence}" (hora local), nunca más de uno por hora, máximo 12 al día.`,
    ...(() => {
      const next = goal.cadence ? nextTicksEs(goal.cadence) : '';
      return next ? [`Próximos ticks: ${next}.`] : [];
    })(),
    'Te aviso solo cuando haya una novedad o una decisión tuya. Dinero, credenciales, terceros y acciones destructivas te preguntan siempre.',
    '',
    `Para activarlo responde "sí". Para cambiar algo, dime qué. (id: ${goal.id})`,
  ].join('\n');
}

function probeGoalFields(): Goal {
  return {
    id: '0'.repeat(36),
    scope: '',
    title: '',
    verbatim: '',
    plan: [],
    status: 'proposed',
    cadence: '',
    blockedReason: null,
    blockedAt: null,
    lastOutcome: null,
    lastTickAt: null,
    ticksDay: '',
    ticksToday: 0,
    workstreamId: null,
    createdAt: '',
    updatedAt: '',
  };
}

const STATUS_LABEL: Record<Goal['status'], string> = {
  proposed: 'propuesto (esperando tu sí)',
  active: 'activo',
  paused: 'pausado',
  blocked: 'bloqueado (esperándote)',
  done: 'cumplido',
  cancelled: 'cancelado',
};

function oneLine(goal: Goal): string {
  const done = goal.plan.filter((s) => s.done).length;
  return `- "${goal.title}" [${STATUS_LABEL[goal.status]}] ${done}/${goal.plan.length} pasos (id: ${goal.id})`;
}

export interface GoalToolDeps {
  goals: GoalStore;
  scopeOf: () => string;
  store: Pick<Store, 'saveRoutine' | 'deleteRoutine'>;
  /** RoutineRunner.sync: a created/paused/resumed/cancelled goal goes live without a daemon restart. */
  sync: () => void;
  /** The prompt projection every other conversation sees. */
  workstreams: GoalWorkstreamProjection & {
    create(scope: string, title: string, goal: string): string;
    forget(id: string): void;
  };
  /**
   * Evidence that Nico wrote in the owning chat after `sinceIso`. Resuming a
   * BLOCKED goal requires it: the block means the goal waits on his answer,
   * and without this proof a tick could resume itself and decide for him.
   */
  humanRepliedAfter: (scope: string, sinceIso: string) => boolean;
  /**
   * Superficie del dueño (frente A): desde su chat privado, panel, voz o una
   * rutina en su hilo, los objetivos de TODAS sus superficies son visibles y
   * gestionables; desde un grupo u otro chat, solo los de ese chat, como
   * siempre. Sin esto, comportamiento anterior intacto.
   */
  ownerSurface?: () => boolean;
  ownerId?: () => number | null;
}

export function createGoalTool(deps: GoalToolDeps): AgentTool<ReturnType<typeof Params>> & {
  gateHint: (args: Record<string, unknown>) => Promise<string>;
} {
  /**
   * Reads the goal and pins it to the calling chat — salvo superficie del
   * dueño, que alcanza los objetivos de todas sus superficies (el objetivo
   * creado por Telegram se consulta y se cierra desde el panel o por voz).
   * Un objetivo de un grupo sigue sin salir de su grupo.
   */
  const visible = (goal: Goal): boolean =>
    goal.scope === deps.scopeOf() ||
    (deps.ownerSurface?.() === true && esSuperficieDueno(goal.scope, deps.ownerId?.() ?? null));
  const mine = (id: string | undefined): Goal | AgentToolResult => {
    if (!id) return reply('Falta el id del objetivo (lo ves con action=listar).', true);
    const goal = deps.goals.read(id);
    if (!goal) return reply(`No existe el objetivo ${id}.`, true);
    if (!visible(goal)) {
      return reply('Ese objetivo pertenece a otro chat; aquí no puedes tocarlo.', true);
    }
    return goal;
  };

  const setRoutineEnabled = (goal: Goal, enabled: boolean): void => {
    deps.store.saveRoutine({
      scope: goal.scope,
      name: goalRoutineName(goal.id),
      kind: 'schedule',
      prompt: `objetivo: ${goal.title}`,
      schedule: goal.cadence,
      enabled,
    });
    deps.sync();
  };

  return {
    gateHint: async (args) => {
      if (args.action !== 'activar' || typeof args.id !== 'string') return '';
      const goal = deps.goals.read(args.id);
      if (!goal || !visible(goal)) return '';
      return formatActivation(goal);
    },
    name: 'objetivo',
    label: 'Objetivo',
    description: [
      'Long-haul goals: the user states ONE objective and you work on it for days in scheduled ticks.',
      'proponer: build the plan and show it (the user must say yes before anything runs).',
      'activar: start the ticks - ONLY after the user said an explicit yes to the plan just shown; the gate still asks them.',
      'avance: mark a plan step done. pausar/reanudar/cancelar/listar/estado manage the goal.',
      'actividad: the durable activity log (with nota, appends a progress note). registrar: log progreso/retroceso/decision/nota. cerrar: complete WITH evidence in nota. buscar: find by words. From the owner surfaces, goals from all of them are visible.',
      'Never claim a goal is active unless activar said so.',
    ].join('\n'),
    parameters: Params(),
    executionMode: 'sequential',
    execute: async (_id, args) => {
      const scope = deps.scopeOf();

      if (args.action === 'proponer') {
        if (!args.titulo?.trim() || !args.objetivo?.trim()) {
          return reply('proponer necesita titulo y objetivo (las palabras del usuario).', true);
        }
        const pasos = (args.pasos ?? []).map((p) => p.trim()).filter(Boolean);
        if (pasos.length === 0)
          return reply('proponer necesita al menos un paso en el plan.', true);
        if (!args.cadencia) return reply('proponer necesita la cadencia (cron de 5 campos).', true);
        const bad = checkCadence(args.cadencia);
        if (bad) return reply(bad, true);
        // NEVER truncate: slicing the objective would silently drop Nico's own
        // conditions ("...NO COMPRAR NI ENVIAR" at char 1001). Over a limit the
        // answer is an honest rejection and nothing is stored.
        const title = args.titulo.trim();
        if (title.length > 120) {
          return reply(`El título no puede pasar de 120 caracteres (tiene ${title.length}).`, true);
        }
        const verbatim = args.objetivo.trim();
        if (verbatim.length > 1000) {
          return reply(
            `El objetivo no puede pasar de 1000 caracteres (tiene ${verbatim.length}): resúmelo tú - no lo recorto yo, no voy a quitarte condiciones.`,
            true,
          );
        }
        if (pasos.length > 20) {
          return reply(
            `El plan no puede tener más de 20 pasos (tiene ${pasos.length}): agrúpalos y proponlo de nuevo.`,
            true,
          );
        }
        const tooLong = pasos.findIndex((p) => p.length > 200);
        if (tooLong !== -1) {
          return reply(
            `El paso ${tooLong + 1} no puede pasar de 200 caracteres (tiene ${pasos[tooLong]?.length ?? 0}): resúmelo y proponlo de nuevo.`,
            true,
          );
        }
        const plan = pasos.map((text) => ({ text, done: false }));
        const cadence = args.cadencia.trim();
        // Budget the exact message Nico would approve. The probe id is the
        // same length as a real one (36), so the check sees the true size.
        const probe = formatProposal({
          id: '0'.repeat(36),
          scope: '',
          title,
          verbatim,
          plan,
          status: 'proposed',
          cadence,
          blockedReason: null,
          blockedAt: null,
          lastOutcome: null,
          lastTickAt: null,
          ticksDay: '',
          ticksToday: 0,
          workstreamId: null,
          createdAt: '',
          updatedAt: '',
        });
        if (probe.length > MAX_PROPOSAL_CHARS) {
          return reply(
            `El plan no cabe en un solo mensaje (${probe.length} caracteres, máximo ${MAX_PROPOSAL_CHARS}): resume los pasos o acorta el objetivo y proponlo de nuevo. Nada quedó guardado.`,
            true,
          );
        }
        // La pregunta de activación enseña todo el objetivo; si no cabriera entera, el
        // Gate la denegaría después. Mejor decirlo ahora, antes de guardar nada.
        const activation = formatActivation({
          ...probeGoalFields(),
          title,
          verbatim,
          plan,
          cadence,
        });
        if (activation.length + ACTIVATION_HEADER > QUESTION_BUDGET) {
          return reply(
            `El objetivo no cabe entero en la pregunta para activarlo (${activation.length} caracteres): resume los pasos o acorta el objetivo y proponlo de nuevo. Nada quedó guardado.`,
            true,
          );
        }
        const goal = deps.goals.propose({ scope, title, verbatim, plan, cadence });
        return reply(formatProposal(goal));
      }

      if (args.action === 'listar' || args.action === 'buscar') {
        const todos = deps.ownerSurface?.() === true ? deps.goals.list() : deps.goals.list(scope);
        let rows = todos.filter((g) => visible(g));
        if (args.action === 'listar') {
          rows = rows.filter((g) => g.status !== 'done' && g.status !== 'cancelled');
        } else {
          const q = String(args.query ?? '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '');
          if (!q.trim()) return reply('buscar necesita query.', true);
          rows = rows.filter((g) =>
            `${g.title} ${g.verbatim}`
              .toLowerCase()
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .includes(q),
          );
        }
        if (rows.length === 0)
          return reply(
            args.action === 'listar'
              ? 'No hay objetivos en marcha ni propuestos.'
              : 'Ningún objetivo casa con eso.',
          );
        return reply(
          [
            'Objetivos:',
            ...rows.map(
              (g) =>
                `${oneLine(g)}${g.scope !== scope ? ` · de tu ${superficieDeAmbito(g.scope, deps.ownerId?.() ?? null)}` : ''}`,
            ),
          ].join('\n'),
        );
      }

      const goalOrErr = mine(args.id);
      if (!('plan' in goalOrErr)) return goalOrErr;
      const goal = goalOrErr;

      switch (args.action) {
        case 'estado': {
          const steps = goal.plan
            .map(
              (s, i) =>
                `  ${i + 1}. [${s.done ? 'x' : ' '}] ${s.text}${s.note ? ` — ${s.note}` : ''}`,
            )
            .join('\n');
          return reply(
            [
              `🎯 "${goal.title}" [${STATUS_LABEL[goal.status]}]`,
              `Último resultado: ${goal.lastOutcome ?? '(aún ninguno)'}.`,
              goal.blockedReason ? `Pendiente: ${goal.blockedReason}` : '',
              `Ticks hoy: ${goal.ticksToday}/12.`,
              'Plan:',
              steps,
              ...(() => {
                const act = deps.goals.activity(goal.id, 5);
                return act.length
                  ? [
                      'Actividad reciente:',
                      ...act.map((a) => `  ${a.ts.slice(0, 10)} · ${a.kind}: ${a.text}`),
                    ]
                  : [];
              })(),
            ]
              .filter(Boolean)
              .join('\n'),
          );
        }
        case 'activar': {
          // Activate FIRST: when the cap or the status rejects, nothing else
          // may have happened - a workstream created before this line would be
          // orphaned by the rejection.
          deps.goals.activate(goal.id, null);
          try {
            deps.goals.attachWorkstream(
              goal.id,
              deps.workstreams.create(scope, goal.title, goal.verbatim),
            );
          } catch {
            // The projection can be rebuilt later; the goal is already active.
          }
          projectGoal(deps.goals.read(goal.id) ?? goal, deps.workstreams);
          setRoutineEnabled(goal, true);
          return reply(
            `Objetivo "${goal.title}" activado. Trabajaré en ticks (${goal.cadence}, hora local) y te aviso solo con novedades o decisiones.`,
          );
        }
        case 'pausar': {
          deps.goals.pause(goal.id);
          projectGoal(deps.goals.read(goal.id) ?? goal, deps.workstreams);
          setRoutineEnabled(goal, false);
          return reply(`Objetivo "${goal.title}" pausado. No habrá ticks hasta que lo reanudes.`);
        }
        case 'reanudar': {
          const blockedAt = goal.blockedAt ?? goal.updatedAt;
          if (goal.status === 'blocked' && !deps.humanRepliedAfter(goal.scope, blockedAt)) {
            // Blocked means waiting on NICO. Resuming needs evidence he
            // actually answered in this chat after the block (blockedAt, kept
            // apart from updatedAt so an avance cannot move the window);
            // otherwise the tick itself could resume and decide on his behalf.
            // A pause needs no such proof: pausing was his act.
            return reply(
              `"${goal.title}" está bloqueado esperando tu respuesta y no veo ningún mensaje tuyo en este chat desde entonces. Respóndeme aquí con tu decisión y después lo reanudo.`,
              true,
            );
          }
          deps.goals.resume(goal.id);
          projectGoal(deps.goals.read(goal.id) ?? goal, deps.workstreams);
          setRoutineEnabled(goal, true);
          return reply(
            `Objetivo "${goal.title}" reanudado. En el próximo tick sigo con el contexto de este chat.`,
          );
        }
        case 'cancelar': {
          deps.goals.cancel(goal.id);
          deps.store.deleteRoutine(goal.scope, goalRoutineName(goal.id));
          deps.sync();
          if (goal.workstreamId) {
            try {
              deps.workstreams.forget(goal.workstreamId);
            } catch {
              /* a workstream already forgotten is fine */
            }
          }
          return reply(`Objetivo "${goal.title}" cancelado. Ya no habrá más ticks.`);
        }
        case 'avance': {
          // A done or cancelled goal is closed: editing its plan would rewrite
          // what Nico was already told (a late tick, a stale id in the chat).
          if (goal.status === 'done' || goal.status === 'cancelled') {
            return reply(
              `"${goal.title}" está ${STATUS_LABEL[goal.status]}: no se registra avance en él.`,
              true,
            );
          }
          const paso = args.paso ?? 0;
          const idx = paso - 1;
          // A non-integer step (2.5) passed the range check, matched no step and
          // still answered "marcado como hecho": a false success.
          if (!Number.isInteger(paso) || idx < 0 || idx >= goal.plan.length) {
            return reply(`paso debe ser un número entre 1 y ${goal.plan.length}.`, true);
          }
          const plan = goal.plan.map((s, i) =>
            i === idx
              ? { ...s, done: true, note: (args.nota && sliceSafe(args.nota, 200)) || s.note }
              : s,
          );
          deps.goals.updatePlan(goal.id, plan);
          deps.goals.logActivity(
            goal.id,
            'avance',
            `Paso ${idx + 1}: ${goal.plan[idx]?.text ?? ''}${args.nota ? ` — ${sliceSafe(args.nota, 200)}` : ''}`,
            scope,
          );
          projectGoal(deps.goals.read(goal.id) ?? goal, deps.workstreams);
          return reply(`Paso ${idx + 1} de "${goal.title}" marcado como hecho.`);
        }
        case 'actividad': {
          if (args.nota?.trim()) deps.goals.anotarActividad(goal.id, args.nota);
          const act = deps.goals.activity(goal.id, 50);
          if (act.length === 0) return reply(`«${goal.title}» aún no tiene actividad registrada.`);
          return reply(
            [
              `Actividad de «${goal.title}»:`,
              ...act.map(
                (a) =>
                  `- ${a.ts.slice(0, 16).replace('T', ' ')} · ${a.kind}: ${a.text} (desde ${superficieDeAmbito(a.scope, deps.ownerId?.() ?? null)})`,
              ),
            ].join('\n'),
          );
        }
        case 'registrar': {
          if (goal.status === 'done' || goal.status === 'cancelled') {
            return reply(
              `«${goal.title}» está ${STATUS_LABEL[goal.status]}: no se registra actividad en él.`,
              true,
            );
          }
          const nota = String(args.nota ?? '').trim();
          if (!nota) return reply('registrar necesita nota (qué ha pasado).', true);
          deps.goals.logActivity(goal.id, args.tipo ?? 'progreso', sliceSafe(nota, 500), scope);
          return reply(`Registrado en «${goal.title}» (${args.tipo ?? 'progreso'}): ${nota}`);
        }
        case 'cerrar': {
          const evidencia = String(args.nota ?? '').trim();
          if (!evidencia) {
            return reply(
              'cerrar necesita la evidencia en nota (qué prueba que está cumplido); sin ella no se cierra.',
              true,
            );
          }
          if (goal.status === 'done' || goal.status === 'cancelled') {
            return reply(`«${goal.title}» ya está ${STATUS_LABEL[goal.status]}.`, true);
          }
          deps.goals.complete(goal.id, sliceSafe(evidencia, 500));
          deps.store.deleteRoutine(goal.scope, goalRoutineName(goal.id));
          deps.sync();
          projectGoal(deps.goals.read(goal.id) ?? goal, deps.workstreams);
          return reply(`🎯 Objetivo «${goal.title}» cumplido y cerrado. Evidencia: ${evidencia}`);
        }
        default:
          return reply(`Acción no soportada: ${args.action as string}`, true);
      }
    },
  };
}

export { MAX_ACTIVE_GOALS, MAX_PROPOSED_GOALS };
