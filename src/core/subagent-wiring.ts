/**
 * Cableado de la tool `delegate`: Gate propia del hijo, fabrica de hijos reales
 * (`PersonalAgent`) y el pool. Vive aparte de cli.ts para poder probarlo sin
 * arrancar canales.
 *
 * El hijo NO hereda nada del padre salvo la lista de herramientas de solo lectura
 * ya filtrada: su Gate es nueva (sin memo de aprobaciones, sin scopes, sin
 * grants, sin dbPath), no tiene approver (todo lo que pediria aprobacion se
 * rechaza: falla cerrado) y lista como `deny` toda herramienta con efectos.
 * Los permisos del padre no se amplian jamas: la Gate del padre no se toca.
 */

import type { AgentTool } from '@earendil-works/pi-agent-core';
import { formatApproval } from '../approval-text.js';
import type { Config } from '../config.js';
import { Gate } from '../permissions.js';
import { createDelegateTool } from '../tools/delegate.js';
import type { AgentRunResult } from './agent.js';
import { PersonalAgent } from './agent.js';
import type { BackgroundJob } from './background-delegate.js';
import { type BudgetBrakeRun, cheapModelFor } from './budget-brake.js';
import { SPECIALIST_READ_TOOLS, type SpecialistSpec, specialistAllowsCall } from './specialists.js';
import { SubagentPool, type SubagentPoolOptions } from './subagent.js';
import {
  type ChildHandle,
  type ChildSpec,
  createSubagentDeps,
  type SpecialistApprove,
  SUBAGENT_SAFE_TOOLS,
} from './subagent-runner.js';
import { THREAD_ALLOW_TOOLS } from './toolset.js';
import { recordUsage } from './usage.js';

/** Herramientas con efectos que el hijo nunca puede usar, ni con aprobacion. */
export const SUBAGENT_DENIED_TOOLS: readonly string[] = Object.freeze([
  'write',
  'shell',
  'browser',
  'computer',
  'commerce',
  'book',
  'mail',
  'tv',
  'iphone',
  'iphone_orden',
  'iphone_pantalla',
  'movil_control',
  'media',
  'memory',
  'reminder',
  'agenda',
  'objetivo',
  'gestion',
  'factory',
  'opengym',
  'preguntar',
  'ask',
  'delegate',
  'varias',
  'cargar_herramienta',
]);

export interface ChildGateOptions {
  protectedPaths?: string[];
  secretPaths?: string[];
  secretFiles?: string[];
}

/**
 * Gate del hijo. Sin `approver`: `ask` termina en deny. Sin `dbPath`: no lee los
 * "Siempre" del padre. Sin fullControl. Importe maximo 0.
 *
 * Con un especialista sin efectos: permite sus herramientas sin acciones que
 * esten en SUBAGENT_SAFE_TOOLS y, de las acotadas por acciones, solo esos pares
 * `herramienta:accion`. Todo lo demas sigue en `deny` o acaba en deny (sin approver).
 */
export function createChildGate(options: ChildGateOptions = {}, specialist?: SpecialistSpec): Gate {
  const allow = specialist
    ? specialist.tools.filter(
        (name) =>
          specialist.actions?.[name] === undefined &&
          (SUBAGENT_SAFE_TOOLS.includes(name) || SPECIALIST_READ_TOOLS.includes(name)),
      )
    : [...SUBAGENT_SAFE_TOOLS];
  const allowActions = specialist
    ? Object.entries(specialist.actions ?? {}).flatMap(([tool, actions]) =>
        specialist.tools.includes(tool) ? actions.map((action) => `${tool}:${action}`) : [],
      )
    : [];
  return new Gate({
    allow,
    ...(allowActions.length > 0 ? { allowActions } : {}),
    deny: [...SUBAGENT_DENIED_TOOLS],
    protectedPaths: options.protectedPaths ?? [],
    secretPaths: options.secretPaths ?? [],
    secretFiles: options.secretFiles ?? [],
    maxAmountCents: 0,
    grantWindowMs: 0,
  });
}

/**
 * Acciones que la Gate del hilo deja pasar sin preguntar y que tocan a un
 * especialista con efectos (copia de las de createDaemonGate para computer; las
 * de memory/reminder solo leen, y el hilo deja libres esas herramientas enteras;
 * test: nunca mas libres que las del hilo).
 */
const EFFECTFUL_FREE_ACTIONS: readonly string[] = Object.freeze([
  'computer:screenshot',
  'computer:move',
  'memory:recall',
  'memory:list',
  'memory:get',
  'memory:timeline',
  'reminder:list',
]);

/**
 * Gate de un especialista CON efectos (notas, pc, tv, hogar). Las mismas reglas que la
 * del hilo para sus herramientas, pero mas estricta en todo lo demas:
 * - NUEVA: sin dbPath (no lee ni guarda «Siempre»), sin memo de aprobaciones del
 *   padre, sin fullControl, ventana de gracia 0 e importe maximo 0.
 * - Libre solo lo que el hilo ya deja libre (THREAD_ALLOW_TOOLS y las acciones de
 *   arriba) y que este en la lista del especialista; lo demas pregunta.
 * - Pregunta por `approve` (el chat del hilo, sin botones de alcance) y la
 *   pregunta empieza por «Especialista <nombre>:». Si la accion no cabe entera
 *   en la pregunta, o `approve` falla, se deniega.
 * - Todo lo que no es suyo sigue en `deny`.
 */
export function createEffectfulChildGate(
  options: ChildGateOptions,
  specialist: SpecialistSpec,
  approve: SpecialistApprove,
): Gate {
  const own = new Set(specialist.tools);
  // Preguntas a las que Nico ya dijo que no en esta delegación (esta gate es de una
  // sola delegación). Repetir la misma no vuelve a preguntar: se deniega. Un «sí» no se
  // recuerda, y si preguntar falla tampoco (la próxima vez se pregunta).
  const refused = new Set<string>();
  return new Gate({
    allow: THREAD_ALLOW_TOOLS.filter(
      (name) => own.has(name) && specialist.actions?.[name] === undefined,
    ),
    allowActions: EFFECTFUL_FREE_ACTIONS.filter((pair) => {
      const [tool, action] = pair.split(':') as [string, string];
      return own.has(tool) && (specialist.actions?.[tool]?.includes(action) ?? true);
    }),
    deny: SUBAGENT_DENIED_TOOLS.filter((name) => !own.has(name)),
    protectedPaths: options.protectedPaths ?? [],
    secretPaths: options.secretPaths ?? [],
    secretFiles: options.secretFiles ?? [],
    maxAmountCents: 0,
    grantWindowMs: 0,
    approver: async (call, reason) => {
      // Lo que no esta en su lista no se pregunta: se deniega (y el envoltorio del
      // toolset tampoco lo ejecutaria).
      if (!specialistAllowsCall(specialist, call.tool, call.args)) return false;
      const approval = formatApproval(call, reason);
      if (!approval.complete) return false;
      const question = `Especialista ${specialist.title}: ${approval.question}`;
      if (refused.has(question)) return false;
      // Si preguntar falla, se propaga: la Gate lo deniega (cerrada) sin contarlo como un
      // «no» de Nico, y la próxima vez vuelve a preguntar.
      const answer: unknown = await approve(question);
      if (answer === true) return true;
      refused.add(question);
      return false;
    },
  });
}

/** Lo minimo que se usa de un agente hijo (permite un doble en pruebas). */
export interface ChildAgent {
  run(prompt: string): Promise<AgentRunResult>;
  abort(scope?: 'internal' | 'external'): void;
  /** Instruccion a mitad de run (el /steer del agente); opcional en dobles. */
  steer?(text: string): void;
  /** Chat dueño de sus marcas de «ocupada» (PersonalAgent.busyOwner). */
  busyOwner?: string | undefined;
}

export type CreateChildAgent = (
  config: Config,
  tools: AgentTool[],
  gate: Gate,
  actor: string,
  opts: {
    sessionId: string;
    desktop: boolean;
    iterationBudget: { max: number };
    budgetBrake?: () => BudgetBrakeRun | null;
  },
) => Promise<ChildAgent>;

export interface ChildFactoryOptions extends ChildGateOptions {
  config: Config;
  createAgent?: CreateChildAgent;
  budgetBrake?: () => BudgetBrakeRun | null;
}

let childSeq = 0;

/** Los hijos no pasan por daemon/run-turn. Anotamos aquí sus cifras una vez,
 * incluso si el padre ya recibió un timeout; el resultado tardío no se entrega.
 * La cobertura es del dato registrado, no una garantía de factura o de cuota.
 */
function recordChildUsage(
  sessionId: string,
  config: Config,
  result: AgentRunResult | undefined,
  aborted: boolean,
): void {
  const rows = result?.usageByModel ?? [];
  const fields = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const;
  const measured = rows.filter(
    (row) =>
      row.model.trim() &&
      fields.every((field) => Number.isSafeInteger(row[field]) && row[field] >= 0) &&
      fields.some((field) => row[field] > 0),
  );
  if (measured.length === 0) {
    // Pi puede fabricar una fila con ceros al abortar. No es una medición de coste 0.
    recordUsage({
      sessionId,
      model: '',
      inputTokens: 0,
      outputTokens: 0,
      kind: 'subagent',
      subagentCoverage: 'unknown',
    });
    return;
  }
  const partial =
    aborted ||
    !!result?.error ||
    measured.length < rows.length ||
    fields.some(
      (field) => measured.reduce((total, row) => total + row[field], 0) !== (result?.[field] ?? 0),
    );
  for (const [index, row] of measured.entries()) {
    recordUsage({
      sessionId,
      model: row.model,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cacheReadTokens: row.cacheReadTokens,
      cacheWriteTokens: row.cacheWriteTokens,
      kind: 'subagent',
      priceOverrides: row.model === config.model,
      // Solo una marca por delegación, aunque haya varios modelos.
      ...(index === 0 && partial ? { subagentCoverage: 'partial' } : {}),
    });
  }
}

/**
 * Modelo rápido/barato para subagentes de solo lectura: prioriza
 * PA_SUBAGENT_FAST_MODEL, luego PA_MODELO_RAPIDO, PA_UTILITY_MODEL y por último
 * `cheapModelFor(config, config.model)`. `off`/`0`/`false` lo desactiva.
 */
export function resolveSubagentFastConfig(
  config: Config,
  env: NodeJS.ProcessEnv = process.env,
): Config {
  const raw = (env.PA_SUBAGENT_FAST_MODEL ?? '').trim();
  if (['off', '0', 'false'].includes(raw.toLowerCase())) return config;
  const candidate =
    [raw, env.PA_MODELO_RAPIDO, env.PA_UTILITY_MODEL]
      .map((v) => v?.trim() ?? '')
      .find((v) => v.length > 0) || cheapModelFor(config, config.model);
  if (!candidate || candidate === config.model) return config;
  return { ...config, model: candidate };
}

/** `makeChild` real: historial nuevo, Gate propia y toolset ya aislado por spec. */
export function createChildFactory(
  options: ChildFactoryOptions,
): (spec: ChildSpec) => Promise<ChildHandle> {
  const create: CreateChildAgent =
    options.createAgent ??
    ((config, tools, gate, actor, opts) => PersonalAgent.create(config, tools, gate, actor, opts));
  return async (spec) => {
    const approve = spec.approve;
    const gate =
      spec.specialist?.effectful && approve
        ? createEffectfulChildGate(options, spec.specialist, (question) =>
            // La pregunta va ligada a la vida del hijo: si caduca o se para con la
            // pregunta abierta, se retira; si ya terminó, ni se pregunta.
            spec.signal.aborted ? Promise.resolve(false) : approve(question, spec.signal),
          )
        : createChildGate(options, spec.specialist);
    const baseConfig = !spec.specialist?.effectful
      ? resolveSubagentFastConfig(options.config)
      : options.config;
    const explicitModel = spec.model?.trim();
    const config: Config = {
      ...baseConfig,
      ...(explicitModel ? { model: explicitModel } : {}),
      maxToolCalls: Math.max(0, Math.min(spec.maxToolCalls, options.config.maxToolCalls)),
    };
    spec.setModel?.(config.model);
    const workText = spec.specialist ? undefined : spec.budgetWorkText;
    const brake = options.budgetBrake;
    const needsDesktop =
      spec.specialist?.name === 'pc' ||
      spec.specialist?.name === 'tv' ||
      spec.toolset.some((t) => t.name === 'computer' || t.name === 'windows');
    const sessionId = `subagent-${Date.now()}-${childSeq++}`;
    const agent = await create(config, spec.toolset, gate, 'subagent', {
      sessionId,
      desktop: needsDesktop,
      iterationBudget: { max: config.maxToolCalls },
      ...(brake && workText
        ? {
            budgetBrake: () => {
              const decision = brake();
              return decision ? { ...decision, workText } : null;
            },
          }
        : {}),
    });
    // Sus turnos y permisos son del chat que delegó: /stop en otro chat no los suelta.
    if (spec.owner) agent.busyOwner = spec.owner;
    const usageSession = spec.owner ?? sessionId;
    return {
      run: async (prompt) => {
        let r: AgentRunResult;
        try {
          r = await agent.run(prompt);
        } catch (error) {
          if (!spec.specialist?.effectful)
            recordChildUsage(usageSession, options.config, undefined, spec.signal.aborted);
          throw error;
        }
        if (!spec.specialist?.effectful)
          recordChildUsage(usageSession, options.config, r, spec.signal.aborted);
        return {
          text: r.text,
          toolCalls: r.toolCalls,
          error: r.error,
          ...(r.steps?.length ? { steps: r.steps } : {}),
        };
      },
      abort: () => agent.abort('external'),
      ...(agent.steer ? { steer: (message: string) => agent.steer?.(message) } : {}),
    };
  };
}

export interface DelegateWiringOptions extends ChildFactoryOptions {
  /** Herramientas del padre; el hijo solo recibe las de solo lectura. */
  parentTools: () => readonly AgentTool[];
  pool?: SubagentPoolOptions;
}

/**
 * La tool `delegate` lista para registrar en el toolset del agente de nivel 0.
 * `forThread(tools)` da otra `delegate` sobre el MISMO pool (los limites valen
 * para todos los hilos) cuyos hijos eligen de las herramientas de ESE hilo.
 */
export function createDelegateWiring(options: DelegateWiringOptions): {
  tool: AgentTool;
  pool: SubagentPool;
  forThread: (
    threadTools: () => readonly AgentTool[],
    approve?: SpecialistApprove,
    background?: (job: BackgroundJob) => boolean,
    owner?: string,
  ) => AgentTool;
} {
  const deps = createSubagentDeps({
    makeChild: createChildFactory(options),
    parentTools: options.parentTools,
  });
  const pool = new SubagentPool(deps, options.pool);
  // depthOf = 0: solo el agente principal tiene esta tool; el hijo jamas la recibe.
  const tool = createDelegateTool(pool, () => 0) as unknown as AgentTool;
  const forThread = (
    threadTools: () => readonly AgentTool[],
    approve?: SpecialistApprove,
    background?: (job: BackgroundJob) => boolean,
    owner?: string,
  ) =>
    createDelegateTool(pool, () => 0, {
      parentTools: threadTools,
      ...(approve ? { approve } : {}),
      ...(background ? { background } : {}),
      ...(owner ? { owner } : {}),
    }) as unknown as AgentTool;
  return { tool, pool, forThread };
}
