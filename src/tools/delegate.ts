/**
 * Herramienta de delegacion.
 *
 * Un subagente sirve para trabajo acotado que ensuciaria el hilo principal:
 * buscar y comparar fuentes, leer varios documentos o explorar un problema en
 * paralelo. No sirve para esquivar permisos ni para "recordar" el contexto: el
 * hijo empieza con historial nuevo y sin aprobaciones heredadas.
 *
 * El caller sigue siendo responsable del aislamiento. Debe pasar un toolset
 * construido solo con herramientas sin efectos secundarios; `tools` aqui es la
 * lista blanca de nombres que el ejecutor del hijo debe respetar.
 */
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { type BackgroundJob, backgroundStartedText } from '../core/background-delegate.js';
import { lazySchema, Type } from '../core/lazy-schema.js';
import { poolRunner, runOrchestration } from '../core/orchestrator.js';
import { resolveSpecialist, SPECIALISTS, specialistNames } from '../core/specialists.js';
import {
  parseSubagentMaxConcurrent,
  SUBAGENT_DEFAULT_LIMITS,
  type SubagentInfo,
  type SubagentPool,
} from '../core/subagent.js';
import type { RunStep } from '../skills/lessons.js';

export const DELEGATE_TOOL_NAME = 'delegate';
export const PLAN_MAX_CONCURRENT = 4;

export function planMaxConcurrent(env: NodeJS.ProcessEnv = process.env): number {
  return parseSubagentMaxConcurrent(env);
}

const DelegateParams = lazySchema(() =>
  Type.Object({
    accion: Type.Optional(
      Type.Union(
        [
          Type.Literal('delegar'),
          Type.Literal('listar'),
          Type.Literal('parte'),
          Type.Literal('enviar'),
          Type.Literal('cerrar'),
        ],
        {
          description:
            'delegar (por defecto): lanza subagente(s). listar: subagentes de esta conversación con id y estado. parte: parte estructurado de avance (con id, de ese subagente; sin id, de todos) para contar cómo va sin sondear. enviar: instrucción a un subagente en marcha (id + mensaje). cerrar: corta un subagente concreto (id) sin tocar a los demás.',
        },
      ),
    ),
    task: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 4000,
        description: 'Tarea concreta y autocontenida para el subagente, con el resultado esperado.',
      }),
    ),
    contexto: Type.Optional(
      Type.String({
        // Sin maxLength: si pasa de 4000 el pool lo recorta (cabeza+cola con
        // nota) en vez de invalidar la llamada y costar un turno de reintento.
        description:
          'Extracto acotado que el hijo necesita (hechos, rutas, cifras ya comprobadas; se recorta a 4000 caracteres). El hijo no ve esta conversación: sin esto empieza de cero. No pegues el historial entero.',
      }),
    ),
    presupuesto: Type.Optional(
      Type.Integer({
        minimum: 0,
        maximum: 150,
        description:
          'Techo de llamadas a herramientas de este subagente (por defecto 25; nunca por encima del límite del pool).',
      }),
    ),
    etiqueta: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 60,
        description: 'Nombre corto para reconocerlo en accion=listar.',
      }),
    ),
    id: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 64,
        description: 'Id del subagente (lo da accion=listar o el arranque en segundo plano).',
      }),
    ),
    mensaje: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 2000,
        description: 'Instrucción para accion=enviar: se la lee el subagente a mitad de tarea.',
      }),
    ),
    role: Type.Optional(
      Type.Union([Type.Literal('explorer'), Type.Literal('planner'), Type.Literal('implementer')], {
        description:
          'explorer: lee y resume. planner: plan por pasos. implementer: propone el cambio como texto/diff; no escribe.',
      }),
    ),
    specialist: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 40,
        description: `Especialista que hace la tarea con sus propias instrucciones y herramientas: ${specialistNames().join(', ')}. Si no existe, se usa un subagente genérico.`,
      }),
    ),
    tools: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), {
        maxItems: 32,
        description:
          'Nombres de herramientas que el hijo puede usar. Deben ser herramientas sin efectos secundarios.',
      }),
    ),
    background: Type.Optional(
      Type.Boolean({
        description:
          'true para una lectura larga (varias fuentes, varios minutos): corre aparte, tú contestas ya y el resultado llega solo a esta conversación. Solo sin especialista o con especialista de solo lectura.',
      }),
    ),
    plan: Type.Optional(
      Type.Array(
        Type.Object({
          id: Type.String({ minLength: 1, maxLength: 40 }),
          title: Type.String({ minLength: 1, maxLength: 120 }),
          task: Type.String({ minLength: 1, maxLength: 4000 }),
          dependsOn: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 8 })),
          optional: Type.Optional(Type.Boolean()),
          budgetToolCalls: Type.Optional(Type.Integer({ minimum: 0, maximum: 100 })),
          reintentos: Type.Optional(
            Type.Integer({
              minimum: 0,
              maximum: 2,
              description:
                'Reintentos si falla por algo transitorio (timeout, red, límite del proveedor); por defecto 1. Cada intento gasta del presupuesto total.',
            }),
          ),
          contrato: Type.Optional(
            Type.Object(
              {
                secciones: Type.Optional(
                  Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { maxItems: 8 }),
                ),
                menciones: Type.Optional(
                  Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { maxItems: 8 }),
                ),
                minCaracteres: Type.Optional(Type.Integer({ minimum: 0, maximum: 20000 })),
                maxCaracteres: Type.Optional(Type.Integer({ minimum: 0, maximum: 20000 })),
                exigeFuentes: Type.Optional(Type.Boolean()),
              },
              {
                description:
                  'Contrato de salida verificado antes de dar la subtarea por hecha: secciones como encabezado propio, menciones literales, tamaño y/o fuentes con URL. Si falta algo se reintenta diciéndole al hijo qué falta; sin contrato no se verifica nada.',
              },
            ),
          ),
          timeoutSegundos: Type.Optional(
            Type.Integer({
              minimum: 10,
              maximum: 600,
              description: 'Timeout de esta subtarea en segundos (el pool pone su propio techo).',
            }),
          ),
        }),
        {
          minItems: 2,
          maxItems: 8,
          description:
            'Orquestación multiagente: subtareas con dependencias que corren en paralelo cuando pueden, con presupuesto total impuesto a cada hijo, reparto equitativo si una subtarea no trae budgetToolCalls propio, reintento de fallos transitorios y síntesis única. task pasa a ser el objetivo general; contexto llega acotado a todos los hijos. No con specialist ni background.',
        },
      ),
    ),
    budgetToolCalls: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: 200,
        description: 'Techo total de llamadas a herramientas entre todas las subtareas del plan.',
      }),
    ),
  }),
);

export interface DelegateDetails {
  depth: number;
  /** Id en el registro del pool (delegar y segundo plano). */
  id?: string;
  /** Llamadas a herramientas declaradas por el hijo. */
  toolCalls?: number;
  /** Duración medida del hijo. */
  durationMs?: number;
  /** Traza estructurada del hijo (tool/acción/ok) para el aprendizaje del padre. */
  steps?: RunStep[];
  /** Especialista que hizo la tarea (nombre canonico). */
  specialist?: string;
  /** Nombre pedido que no existe: lo hizo un subagente generico. */
  unknownSpecialist?: string;
  /** Pidió permiso para alguna acción y no se le dio ninguno: no hizo lo que pidió. */
  denied?: true;
  error?: string;
  /** Se lanzó en segundo plano: el resultado llega después como turno del hilo. */
  background?: true;
  /** Partes estructurados de accion=parte (y de listar, para quien consuma details). */
  partes?: ParteSubagente[];
  /** Orquestación multiagente: estado, gasto y cabecera de la cadena de recibos. */
  orchestration?: {
    status: 'done' | 'partial' | 'failed';
    subtasks: number;
    done: number;
    spentToolCalls: number;
    budgetToolCalls: number;
    receiptsHeadHash: string;
    /** Por subtarea: estado, intentos, gasto real e id en el registro del pool. */
    outcomes: Array<{
      id: string;
      status: string;
      attempts: number;
      spentToolCalls: number;
      childId?: string;
      /** Contrato de salida cumplido, si la subtarea declaró uno. */
      contractOk?: boolean;
    }>;
  };
}

function specialistLine(): string {
  const parts = specialistNames().map((name) => {
    const spec = SPECIALISTS[name];
    return spec ? `${name} (${spec.examples.join('; ')})` : name;
  });
  return `Especialistas: ${parts.join(', ')}. Usa specialist cuando la tarea tenga varios pasos en un area (revisar varios correos, buscar hueco en el calendario, apuntar y programar varias notas o recordatorios, comparar en la web, varios pasos en el PC, la tele o la casa); para una sola accion sencilla usa tu la herramienta directamente.`;
}

/**
 * Aviso para el modelo cuando pide un especialista que no existe: lo hizo el
 * subagente genérico (solo herramientas de lectura) y estos son los nombres válidos.
 */
export function unknownSpecialistNotice(name: string): string {
  const shown = name
    .replace(/[\s«»]+/g, ' ')
    .trim()
    .slice(0, 40);
  return `Aviso: no existe el especialista «${shown}» (los que hay: ${specialistNames().join(', ')}). Esta tarea la hizo un subagente genérico, solo con herramientas de lectura; para la próxima usa uno de esos nombres.`;
}

/**
 * El hijo terminó sin decir nada (texto vacío y sin error). Un resultado vacío no es
 * un «hecho»: el modelo lo lee así y no puede contar que la tarea salió bien.
 */
export function emptyResultNotice(specialistTitle?: string): string {
  const who = specialistTitle ? `El especialista ${specialistTitle}` : 'El subagente';
  return `${who} terminó sin devolver ninguna respuesta, así que no sabes qué hizo. No lo des por hecho: compruébalo tú o díselo al usuario.`;
}

/**
 * El especialista pidió permiso para una o más acciones y no se le dio ninguno
 * (denegadas, retiradas o caducadas): no hizo nada de lo que pidió.
 */
export function deniedActionsNotice(specialistTitle: string): string {
  return `Aviso: el especialista ${specialistTitle} no tuvo permiso para ninguna de las acciones que pidió (denegadas o caducadas), así que no hizo ninguna. No lo des por hecho.`;
}

/**
 * Falló (error, tiempo agotado, /stop) después de que se aprobaran acciones del
 * especialista: esas acciones pudieron hacerse aunque la tarea acabe en error.
 */
export function approvedBeforeErrorNotice(specialistTitle: string, granted: number): string {
  const what = granted === 1 ? 'se aprobó 1 acción' : `se aprobaron ${granted} acciones`;
  return `Ojo: antes del fallo ${what} del especialista ${specialistTitle}, que pudo hacerse igualmente. No digas que no se hizo nada: compruébalo o díselo así al usuario.`;
}

let backgroundSeq = 0;

function fmtDur(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1).replace('.', ',')} s`;
  return `${(sec / 60).toFixed(1).replace('.', ',')} min`;
}

/** Lista del registro para el modelo: id, estado y coste, sin sondear nada. */
export function subagentListText(pool: SubagentPool, owner?: string): string {
  const entries = pool.list(owner);
  if (entries.length === 0) {
    return 'No hay subagentes registrados en esta conversación (ni en marcha ni recientes).';
  }
  const lines = entries.map((e) => {
    const who = e.specialist ? `especialista ${e.specialist}` : (e.role ?? 'explorer');
    const cost = e.toolCalls !== undefined ? ` · ${e.toolCalls}/${e.maxToolCalls} llamadas` : '';
    const dur = e.durationMs !== undefined ? ` · ${fmtDur(e.durationMs)}` : '';
    const err = e.error ? ` · ${e.error}` : '';
    const status = e.draining ? 'en cancelación; plaza ocupada' : e.status;
    return `- ${e.id} [${status}] ${e.label} (${who})${cost}${dur}${err}`;
  });
  return [
    'Subagentes de esta conversación (en marcha y recientes):',
    ...lines,
    'Con accion=enviar (id + mensaje) le mandas una instrucción a uno en marcha; con accion=cerrar (id) lo cortas sin tocar a los demás. Los resultados en segundo plano llegan solos: no esperes sondeando esta lista.',
  ].join('\n');
}

/** Parte estructurado de un subagente: lo justo para contar avance sin inventar. */
export interface ParteSubagente {
  id: string;
  etiqueta: string;
  estado: SubagentInfo['status'];
  enCancelacion?: true;
  quien: string;
  /** Segundos desde que arrancó (o desde que entró en cola si aún no arrancó). */
  antiguedadSegundos: number;
  presupuesto: { maxLlamadas: number; usadas?: number };
  duracionMs?: number;
  error?: string;
  /** Extracto del resultado si ya terminó; el texto entero va por su canal. */
  resultado?: string;
  /** Qué puede hacer el padre ahora con este hijo, en una frase. */
  siguiente: string;
}

export function parteSubagente(info: SubagentInfo, ahoraMs: number = Date.now()): ParteSubagente {
  const desde = info.startedAt ?? info.queuedAt;
  const siguiente = info.draining
    ? 'cierre solicitado, pero sigue ocupando plaza; no repitas la tarea'
    : info.status === 'en-cola'
      ? 'esperando hueco en el pool; no hay que hacer nada'
      : info.status === 'en-marcha'
        ? 'en marcha; con enviar puedes instruirlo y con cerrar cortarlo, sin sondear'
        : info.status === 'hecho'
          ? 'terminó bien; su resultado ya llegó o llega por su canal'
          : info.status === 'cancelado'
            ? 'cortado; si hace falta seguir, delega de nuevo con el contexto'
            : 'falló; lee el error antes de reintentar y no lo des por hecho';
  return {
    id: info.id,
    etiqueta: info.label,
    estado: info.status,
    ...(info.draining ? { enCancelacion: true } : {}),
    quien: info.specialist ? `especialista ${info.specialist}` : (info.role ?? 'explorer'),
    antiguedadSegundos: Math.max(0, Math.round((ahoraMs - desde) / 1000)),
    presupuesto: {
      maxLlamadas: info.maxToolCalls,
      ...(info.toolCalls !== undefined ? { usadas: info.toolCalls } : {}),
    },
    ...(info.durationMs !== undefined ? { duracionMs: info.durationMs } : {}),
    ...(info.error ? { error: info.error } : {}),
    ...(info.resultExcerpt ? { resultado: info.resultExcerpt } : {}),
    siguiente,
  };
}

/** Texto del parte (uno o todos) + resumen de cabecera para contar de un vistazo. */
export function parteText(
  pool: SubagentPool,
  owner?: string,
  id?: string,
  ahoraMs: number = Date.now(),
): { texto: string; partes: ParteSubagente[] } {
  const entries = pool.list(owner);
  const elegidas = id ? entries.filter((e) => e.id === id) : entries;
  if (id && elegidas.length === 0) {
    return {
      texto: `No hay ningún subagente con id ${id} en esta conversación (accion=listar da los ids).`,
      partes: [],
    };
  }
  if (elegidas.length === 0) {
    return { texto: 'Sin subagentes en esta conversación: nada que contar.', partes: [] };
  }
  const partes = elegidas.map((e) => parteSubagente(e, ahoraMs));
  const enMarcha = partes.filter((x) => x.estado === 'en-marcha' || x.estado === 'en-cola').length;
  const hechos = partes.filter((x) => x.estado === 'hecho').length;
  const fallos = partes.filter((x) => x.estado === 'error' || x.estado === 'cancelado').length;
  const lineas = partes.map((x) => {
    const gasto =
      x.presupuesto.usadas !== undefined
        ? ` · ${x.presupuesto.usadas}/${x.presupuesto.maxLlamadas} llamadas`
        : ` · presupuesto ${x.presupuesto.maxLlamadas} llamadas`;
    const dur =
      x.duracionMs !== undefined
        ? ` · tardó ${fmtDur(x.duracionMs)}`
        : ` · lleva ${x.antiguedadSegundos} s`;
    const extra = x.error
      ? ` · error: ${x.error}`
      : x.resultado
        ? ` · resultado: ${x.resultado}`
        : '';
    const status = x.enCancelacion ? 'en cancelación' : x.estado;
    return `- ${x.id} [${status}] ${x.etiqueta} (${x.quien})${gasto}${dur}${extra}\n  Siguiente: ${x.siguiente}.`;
  });
  return {
    texto: [
      `Parte de subagentes: ${enMarcha} en marcha/en cola, ${hechos} hechos, ${fallos} con fallo o cortados.`,
      ...lineas,
    ].join('\n'),
    partes,
  };
}

/**
 * Crea la tool `delegate` sobre un pool ya configurado. `depthOf` devuelve la
 * profundidad del agente actual (el padre); el pool calcula la del hijo.
 */
export function createDelegateTool(
  pool: SubagentPool,
  depthOf: () => number,
  /** Herramientas del hilo que delega; sin ellas, las del proceso (ver subagent-runner). */
  thread?: {
    parentTools: () => readonly AgentTool[];
    /** Pregunta al humano del hilo; solo la usan los especialistas con efectos. */
    approve?: (question: string, signal?: AbortSignal) => Promise<boolean>;
    /**
     * Arranca una subtarea en segundo plano (`background: true`); false si ahora no
     * se puede (tope del hilo, turno del panel) y entonces se hace esperando.
     */
    background?: (job: BackgroundJob) => boolean;
    /** Chat del hilo (chatKey): dueño de las marcas de «ocupada» de sus hijos (/stop). */
    owner?: string;
  },
): AgentTool<ReturnType<typeof DelegateParams>, DelegateDetails> {
  return {
    name: DELEGATE_TOOL_NAME,
    label: 'Delegar',
    description: [
      'Delega una tarea acotada a un subagente con historial y contexto nuevos. Para varias subtareas en paralelo con dependencias y presupuesto total, usa plan si está disponible en esta herramienta.',
      'Con accion=listar ves los subagentes de esta conversación y con accion=parte (id opcional) su parte de avance para contar cómo van sin inventar ni sondear; con enviar le mandas una instrucción a uno en marcha y con cerrar lo cortas sin tocar a los demás. Los de segundo plano devuelven su resultado solos: no sondees la lista esperando.',
      'Usalo para trabajo paralelizable o de lectura larga (buscar, resumir, comparar fuentes) que ensuciaria este hilo.',
      'No lo uses para pagos, compras, mensajes a terceros, borrados, escrituras ni decisiones irreversibles: el hijo no hereda aprobaciones previas y esas acciones seguirian necesitando permiso.',
      'Pasa en tools solo herramientas sin efectos secundarios; el hijo no recibe el transcript del padre ni sus permisos, y devuelve un resumen en texto.',
      `Con plan (2-8 subtareas, hasta ${Math.min(planMaxConcurrent(), pool.limits?.maxConcurrent ?? SUBAGENT_DEFAULT_LIMITS.maxConcurrent)} simultáneas) repartes el trabajo («swarm» o «enjambre»). El resto espera. Si te piden seis agentes, plantea hasta seis subtareas si hay seis útiles; no inventes pasos de relleno ni prometas simultaneidad. Declara dependencias, presupuesto total y un contrato por subtarea cuando necesites secciones, menciones, tamaño o fuentes concretas.`,
      specialistLine(),
    ].join(' '),
    parameters: DelegateParams(),
    executionMode: 'parallel',
    execute: async (_toolCallId, args, signal) => {
      const owner = thread?.owner;
      const fail = (text: string) => ({
        content: [{ type: 'text' as const, text }],
        details: { depth: depthOf(), error: text } as DelegateDetails,
      });
      // Registro: listar/enviar/cerrar no lanzan a nadie ni gastan presupuesto.
      if (args.accion === 'listar') {
        return {
          content: [{ type: 'text' as const, text: subagentListText(pool, owner) }],
          details: {
            depth: depthOf(),
            partes: pool.list(owner).map((e) => parteSubagente(e)),
          } as DelegateDetails,
        };
      }
      if (args.accion === 'parte') {
        const parte = parteText(pool, owner, args.id);
        return {
          content: [{ type: 'text' as const, text: parte.texto }],
          details: { depth: depthOf(), partes: parte.partes } as DelegateDetails,
        };
      }
      if (args.accion === 'enviar' || args.accion === 'cerrar') {
        if (!args.id)
          return fail(`accion=${args.accion} necesita el id del subagente (accion=listar los da).`);
        if (args.accion === 'cerrar') {
          const closed = pool.close(args.id, owner);
          return closed.ok
            ? {
                content: [
                  {
                    type: 'text' as const,
                    text: `Cierre solicitado para ${args.id}; su resultado se descarta y los demás siguen.`,
                  },
                ],
                details: { depth: depthOf(), id: args.id } as DelegateDetails,
              }
            : fail(closed.reason ?? `No se pudo cerrar ${args.id}.`);
        }
        if (!args.mensaje)
          return fail('accion=enviar necesita mensaje: la instrucción para el subagente.');
        const sent = pool.send(args.id, args.mensaje, owner);
        return sent.ok
          ? {
              content: [
                {
                  type: 'text' as const,
                  text: sent.delivered
                    ? `Instrucción entregada al subagente ${args.id}; la tendrá en cuenta a mitad de tarea.`
                    : `Instrucción encolada para el subagente ${args.id}; se le entrega en cuanto arranque.`,
                },
              ],
              details: { depth: depthOf(), id: args.id } as DelegateDetails,
            }
          : fail(sent.reason ?? `No se pudo enviar a ${args.id}.`);
      }
      if (args.task === undefined || args.task.trim() === '') {
        return fail(
          'Falta task: la tarea autocontenida para el subagente (o accion=listar para ver los que corren).',
        );
      }
      const task = args.task;
      // Orquestación multiagente: plan con dependencias y presupuesto total.
      // Los hijos son genéricos de lectura (sin especialista ni segundo plano):
      // nadie hereda aprobaciones y la síntesis vuelve en este mismo turno.
      if (args.plan !== undefined) {
        if (args.specialist !== undefined || args.background === true) {
          return {
            content: [
              {
                type: 'text',
                text: 'El plan multiagente no se combina con specialist ni background: quita uno de los dos y reintenta.',
              },
            ],
            details: { depth: depthOf() + 1, error: 'plan incompatible con specialist/background' },
          };
        }
        const budgetToolCalls = args.budgetToolCalls ?? 50;
        try {
          const result = await runOrchestration(
            args.plan.map((step) => ({
              id: step.id,
              title: step.title,
              task: step.task,
              ...(step.dependsOn ? { dependsOn: step.dependsOn } : {}),
              ...(step.optional !== undefined ? { optional: step.optional } : {}),
              ...(step.budgetToolCalls !== undefined
                ? { budgetToolCalls: step.budgetToolCalls }
                : {}),
              maxRetries: step.reintentos ?? 1,
              ...(step.timeoutSegundos !== undefined
                ? { timeoutMs: step.timeoutSegundos * 1000 }
                : {}),
              ...(step.contrato
                ? {
                    contract: {
                      ...(step.contrato.secciones ? { sections: step.contrato.secciones } : {}),
                      ...(step.contrato.menciones ? { mustContain: step.contrato.menciones } : {}),
                      ...(step.contrato.minCaracteres !== undefined
                        ? { minChars: step.contrato.minCaracteres }
                        : {}),
                      ...(step.contrato.maxCaracteres !== undefined
                        ? { maxChars: step.contrato.maxCaracteres }
                        : {}),
                      ...(step.contrato.exigeFuentes !== undefined
                        ? { requireSources: step.contrato.exigeFuentes }
                        : {}),
                    },
                  }
                : {}),
              ...(args.role ? { role: args.role } : {}),
              ...(args.tools ? { tools: args.tools } : {}),
            })),
            poolRunner(pool, depthOf(), {
              ...(owner ? { owner } : {}),
              ...(args.contexto ? { contexto: args.contexto } : {}),
              ...(thread ? { parentTools: thread.parentTools } : {}),
            }),
            {
              budget: {
                maxToolCalls: budgetToolCalls,
                maxConcurrent: Math.min(
                  planMaxConcurrent(),
                  pool.limits?.maxConcurrent ?? SUBAGENT_DEFAULT_LIMITS.maxConcurrent,
                ),
              },
              ...(signal ? { signal } : {}),
            },
          );
          const done = result.outcomes.filter((o) => o.status === 'done').length;
          return {
            content: [
              {
                type: 'text',
                text: `Objetivo: ${task}\n\n${result.synthesis}`,
              },
            ],
            details: {
              depth: depthOf() + 1,
              orchestration: {
                status: result.status,
                subtasks: result.outcomes.length,
                done,
                spentToolCalls: result.spentToolCalls,
                budgetToolCalls: result.budgetToolCalls,
                receiptsHeadHash: result.receipts[result.receipts.length - 1]?.hash ?? '',
                outcomes: result.outcomes.map((o) => ({
                  id: o.id,
                  status: o.status,
                  attempts: o.attempts,
                  spentToolCalls: o.spentToolCalls,
                  ...(o.childId ? { childId: o.childId } : {}),
                  ...(o.contract ? { contractOk: o.contract.ok } : {}),
                })),
              },
              // Traza de las subtareas hechas (saneada, sin texto): el padre
              // aprende fallos→recuperaciones del plan igual que de una
              // delegación suelta (agent.ts la mete en su traza).
              ...(result.steps.length ? { steps: result.steps } : {}),
              ...(result.status === 'failed'
                ? { error: 'Ninguna subtarea del plan terminó bien.' }
                : {}),
            },
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return {
            content: [{ type: 'text', text: `Plan rechazado: ${message}` }],
            details: { depth: depthOf() + 1, error: message },
          };
        }
      }
      const specialist =
        args.specialist === undefined ? undefined : resolveSpecialist(args.specialist);
      if (args.background === true && specialist?.effectful) {
        return fail(
          `El especialista ${specialist.title} (${specialist.changes ?? 'actúa con efectos'}) requiere aprobación en vivo y no puede ejecutarse en segundo plano.`,
        );
      }
      // En segundo plano solo el subagente genérico o especialistas de solo lectura: un
      // especialista con efectos pregunta al humano y eso no puede quedarse fuera del turno.
      if (
        args.background === true &&
        (args.specialist === undefined || (specialist !== undefined && !specialist.effectful)) &&
        thread?.background
      ) {
        const bgId = `bg-${Date.now().toString(36)}-${++backgroundSeq}`;
        const parentTools = thread.parentTools;
        const owner = thread.owner;
        const specialistName = specialist?.name;
        const specialistTitle = specialist?.title;
        const started = thread.background({
          task,
          // Se guardan en el diario para reaplicarlos al retomar tras un reinicio.
          ...(args.role ? { role: args.role } : {}),
          ...(args.tools ? { tools: args.tools } : {}),
          run: async (jobSignal) => {
            const result = await pool.run({
              id: bgId,
              task,
              parentDepth: depthOf(),
              ...(specialistName ? { specialist: specialistName } : {}),
              ...(args.role ? { role: args.role } : {}),
              ...(args.tools ? { tools: args.tools } : {}),
              ...(args.contexto ? { contexto: args.contexto } : {}),
              ...(args.etiqueta ? { label: args.etiqueta } : {}),
              ...(args.presupuesto !== undefined ? { maxToolCalls: args.presupuesto } : {}),
              ...(owner ? { owner } : {}),
              background: true,
              signal: jobSignal,
              // Sin approve: el hijo no hereda aprobaciones ni puede pedirlas.
              context: { parentTools, ...(owner ? { owner } : {}), background: true },
            });
            if (result.error !== undefined) throw new Error(result.error);
            if (result.text.trim() === '') throw new Error(emptyResultNotice(specialistTitle));
            return result.text;
          },
        });
        if (started) {
          return {
            content: [
              {
                type: 'text',
                text: `${backgroundStartedText(task)} Id: ${bgId} (delegate accion=listar para verlo, enviar para instruirlo, cerrar para cortarlo).`,
              },
            ],
            details: {
              depth: depthOf() + 1,
              background: true,
              id: bgId,
              ...(specialistName ? { specialist: specialistName } : {}),
            },
          };
        }
      }
      // Cuántas preguntas hizo esta delegación y a cuántas se dijo que sí (solo cuenta:
      // la respuesta del humano pasa tal cual).
      let asked = 0;
      let granted = 0;
      const ask = thread?.approve;
      const approve = ask
        ? async (question: string, signal?: AbortSignal) => {
            asked++;
            const ok = await ask(question, signal);
            if (ok === true) granted++;
            return ok;
          }
        : undefined;
      const result = await pool.run({
        task,
        parentDepth: depthOf(),
        ...(args.contexto ? { contexto: args.contexto } : {}),
        ...(args.etiqueta ? { label: args.etiqueta } : {}),
        ...(args.presupuesto !== undefined ? { maxToolCalls: args.presupuesto } : {}),
        ...(owner ? { owner } : {}),
        ...(specialist ? { specialist: specialist.name } : {}),
        ...(args.role ? { role: args.role } : {}),
        ...(args.tools ? { tools: args.tools } : {}),
        // El /stop del hilo llega aquí: el hijo se corta y no ejecuta nada más.
        ...(signal ? { signal } : {}),
        ...(thread
          ? {
              context: {
                parentTools: thread.parentTools,
                ...(approve ? { approve } : {}),
                ...(thread.owner ? { owner: thread.owner } : {}),
              },
            }
          : {}),
      });

      // El modelo debe ver el fallo como texto util, no un contenido vacio; el
      // detalle estructurado queda para quien consuma el resultado.
      // Sin error pero sin texto: se dice como fallo (y sin línea «🧩 Lo hizo…»).
      const empty = result.error === undefined && result.text.trim() === '';
      const error = empty ? emptyResultNotice(specialist?.title) : result.error;
      // Pidió permiso y no se le dio ninguno: no es un «Lo hizo» (ni para el modelo).
      const denied = error === undefined && specialist !== undefined && asked > 0 && granted === 0;
      const body = error
        ? specialist && granted > 0
          ? `${error}\n\n${approvedBeforeErrorNotice(specialist.title, granted)}`
          : error
        : denied && specialist
          ? `${result.text}\n\n${deniedActionsNotice(specialist.title)}`
          : result.text;
      // Un nombre que no existe no debe pasar desapercibido: el modelo lo lee aquí
      // (y no solo en details) para no volver a pedirlo ni creer que lo hizo el bueno.
      const text =
        !specialist && args.specialist !== undefined
          ? `${unknownSpecialistNotice(args.specialist)}\n\n${body}`
          : body;
      const details: DelegateDetails = { depth: result.depth };
      if (result.id) details.id = result.id;
      if (result.toolCalls !== undefined) details.toolCalls = result.toolCalls;
      if (result.durationMs !== undefined) details.durationMs = result.durationMs;
      if (result.steps?.length) details.steps = result.steps;
      if (specialist) details.specialist = specialist.name;
      else if (args.specialist !== undefined) details.unknownSpecialist = args.specialist;
      if (denied) details.denied = true;
      if (error) details.error = error;

      return {
        content: [{ type: 'text', text }],
        details,
      };
    },
  };
}
