import type { AgentTool } from '@earendil-works/pi-agent-core';
import { lazySchema, Type } from '../core/lazy-schema.js';
import {
  type BoardTask,
  dayLabel,
  fold,
  normaliseTime,
  REPEAT_LABEL,
  resolveDay,
  resolveRepeat,
  resolveStatus,
  STATUS_LABEL,
  saysNextWeek,
  type TaskBoard,
  type TaskRepeat,
} from '../tasks/board.js';
import { parDeTareas } from '../tasks/vista-principal.js';
import { sliceSafe } from '../text.js';

const Params = lazySchema(() =>
  Type.Object({
    action: Type.Union(
      [
        Type.Literal('apuntar'),
        Type.Literal('ver'),
        Type.Literal('marcar'),
        Type.Literal('mover'),
        Type.Literal('borrar'),
        Type.Literal('renombrar'),
        Type.Literal('repetir'),
        Type.Literal('al_agente'),
        Type.Literal('responder_agente'),
        Type.Literal('quitar_agente'),
      ],
      {
        description:
          'apuntar | ver | marcar | mover | borrar | renombrar | repetir | al_agente | responder_agente | quitar_agente',
      },
    ),
    titulo: Type.Optional(
      Type.String({ description: 'apuntar/renombrar: what to do, short («llamar al banco»).' }),
    ),
    dia: Type.Optional(
      Type.String({
        description:
          'apuntar/mover, or ver one day: «hoy», «mañana», «jueves», «jueves que viene», «12 de noviembre», «dentro de 3 días», «la semana que viene», «el mes que viene», «5/11» or YYYY-MM-DD.',
      }),
    ),
    hora: Type.Optional(
      Type.String({ description: 'Optional local time: HH:MM, «5 de la tarde», «diez y media».' }),
    ),
    semana: Type.Optional(
      Type.Union([Type.Literal('esta'), Type.Literal('proxima')], {
        description: 'ver: this week (default) or next.',
      }),
    ),
    tarea: Type.Optional(
      Type.String({
        description: 'marcar/mover/borrar: the task number or a few words of it («banco»).',
      }),
    ),
    estado: Type.Optional(Type.String({ description: 'marcar: pendiente | en curso | hecho.' })),
    respuesta: Type.Optional(
      Type.String({
        description: 'responder_agente: what the owner answers to the agent question.',
      }),
    ),
    repetir: Type.Optional(
      Type.String({
        description:
          'apuntar/repetir: «todos los lunes», «los lunes», «cada día», «de lunes a viernes», «cada dos semanas», «cada mes»; «no» stops it.',
      }),
    ),
  }),
);

export interface TasksToolDeps {
  board: TaskBoard;
  scopeOf: () => string;
}

const short = (text: string | undefined, max = 300): string =>
  (text ?? '').length > max ? `${sliceSafe(text ?? '', max)}…` : (text ?? '');

/** Lo que el agente lleva de una tarea que se le pasó, para la línea de «ver». */
function agentTag(t: BoardTask): string {
  const a = t.agent;
  if (!a) return '';
  if (a.phase === 'queued') return ', para el agente';
  if (a.phase === 'working') return ', el agente trabaja en ello';
  if (a.phase === 'needs_help') return `, el agente te pregunta: ${short(a.question)}`;
  if (a.phase === 'done') return `, resultado del agente: ${short(a.result)}`;
  return `, el agente no pudo: ${short(a.error)}`;
}

const line = (t: BoardTask): string =>
  `${t.status === 'hecho' ? '✓ ' : ''}${t.title}${t.time ? ` (${t.time})` : ''}${t.repeat ? ` (${REPEAT_LABEL[t.repeat]})` : ''}${t.status === 'en_curso' ? ', en curso' : ''}${agentTag(t)} [${t.id}]`;

type Semana = ReturnType<TaskBoard['week']>;
type Listado = Pick<Semana, 'tasks' | 'overdue'>;

/** «¿Qué tengo hoy?»: solo ese día (y lo atrasado, si es hoy). */
export function dayText(board: TaskBoard, scope: string | undefined, day: string): string {
  return listarDia(board.week(scope, day), board.today(), day);
}

function listarDia(w: Listado, today: string, day: string, mostrarVacia = true): string {
  const tasks = w.tasks.filter((t) => t.day === day);
  const head = day === today ? 'Hoy' : day === nextDay(today) ? 'Mañana' : `El ${dayLabel(day)}`;
  const out =
    tasks.length === 0
      ? mostrarVacia
        ? [`${head} no tienes nada apuntado.`]
        : []
      : [`${head}:`, ...tasks.map((t) => `  ${line(t)}`)];
  const late = [...w.overdue, ...w.tasks.filter((t) => t.day < today && t.status !== 'hecho')];
  if (day === today && late.length > 0) {
    out.push(
      `Sin hacer de antes: ${late
        .slice(0, 5)
        .map((t) => `${t.title} (${dayLabel(t.day)}) [${t.id}]`)
        .join('; ')}.`,
    );
  }
  return out.join('\n');
}

export function weekText(board: TaskBoard, scope: string | undefined, next = false): string {
  const base = next ? board.week(scope).to : board.today();
  const day = next ? nextDay(base) : base;
  return listarSemana(board.week(scope, day), next);
}

function listarSemana(w: Listado, next: boolean, mostrarVacia = true): string {
  const head = next ? 'La semana que viene' : 'Esta semana';
  const out: string[] = [];
  if (w.tasks.length === 0) {
    if (mostrarVacia) out.push(`${head} no tienes nada apuntado.`);
  } else {
    out.push(`${head}:`);
    let current = '';
    for (const t of w.tasks) {
      if (t.day !== current) {
        current = t.day;
        out.push(`${dayLabel(t.day)}:`);
      }
      out.push(`  ${line(t)}`);
    }
    const done = w.tasks.filter((t) => t.status === 'hecho').length;
    out.push(`${done} de ${w.tasks.length} hechas.`);
  }
  if (!next && w.overdue.length > 0) {
    out.push(
      `Sin hacer de antes: ${w.overdue
        .slice(0, 5)
        .map((t) => `${t.title} (${dayLabel(t.day)}) [${t.id}]`)
        .join('; ')}.`,
    );
  }
  return out.join('\n');
}

// Solo se proyectan números del otro chat. Nunca llegan a los formateadores
// títulos, preguntas del agente ni números de tarea fuera del chat actual.
function vistaActual(board: TaskBoard, scope: string, soloHoy: boolean): string | undefined {
  const par = parDeTareas(scope);
  if (!par) return undefined;
  const hoy = board.today();
  let vista: ReturnType<TaskBoard['vistaPrincipal']>;
  try {
    vista = board.vistaPrincipal(par, hoy, soloHoy);
  } catch {
    return 'No he podido leer el tablero. Vuelve a intentarlo.';
  }
  // No publicar una lectura si caducó el turno, su identidad o su permiso.
  if (parDeTareas(scope) !== par) return 'Lectura interrumpida.';
  const { semana, n } = vista;
  const donde = par.cuenta === 'dm' ? 'Telegram' : 'el panel';
  const detalle = soloHoy ? listarDia(semana, hoy, hoy, false) : listarSemana(semana, false, false);
  const periodo = soloHoy
    ? `Atrasadas: ${n.atrasadas}.`
    : `Esta semana: ${n.semana} (incluye hoy). Semanas anteriores: ${n.anteriores}.`;
  return [
    `Pendientes en tus chats principales (Telegram y panel). Hoy: ${n.hoy}. ${periodo}`,
    detalle && `Detalle solo de este chat:\n${detalle}`,
    n.otras > 0 &&
      `En el otro chat: ${n.otras}. Para ver el detalle o hacer cambios, abre ${donde}.`,
  ]
    .filter(Boolean)
    .join('\n');
}

function nextDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + 1, 12);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

/**
 * Tablero semanal de tareas del dueño, desde el chat. Todo local (un JSON en el estado);
 * borrar solo con orden escrita. Una tarea con hora no crea aviso por su cuenta: la
 * respuesta pregunta si quiere recordatorio y eso lo hace la herramienta `reminder`.
 */
export function createTasksTool(deps: TasksToolDeps): AgentTool<ReturnType<typeof Params>> {
  return {
    name: 'tareas',
    label: 'Tareas de la semana',
    description: [
      "The owner's weekly task board (local). Use for «apúntame para el jueves llamar al banco»,",
      '«¿qué tengo esta semana?», «marca hecho lo del banco», «pasa lo del banco al viernes».',
      'apuntar: titulo + dia (+ hora). ver: semana esta|proxima, or dia for one day. marcar: tarea + estado',
      '(pendiente|en curso|hecho). mover: tarea + dia and/or hora («pásalo a las 11»; hora «sin hora» removes it;',
      'tarea «lo atrasado» moves every overdue open task). renombrar: tarea + titulo.',
      'repetir: tarea + repetir (also on apuntar, e.g. «todos los lunes sacar la basura»; «no» stops it).',
      'borrar: only when the owner explicitly asks.',
      'al_agente: tarea (hands it to the background agent: it only reads, searches and drafts; anything that writes outside or spends still asks the owner).',
      'responder_agente: tarea + respuesta, when the agent asked something. quitar_agente: tarea.',
      'If he answers a «¿Cuál?» with «la segunda» or «la del viernes», pass his words as tarea.',
      'A task with a time does NOT remind by itself: offer a reminder and use the reminder tool if he says yes.',
      'For planning an event, apuntar one task per step, then ask him only what is really missing.',
    ].join('\n'),
    parameters: Params(),
    executionMode: 'sequential',
    execute: async (_id, args) => {
      const text = run(deps, args);
      return { content: [{ type: 'text', text }], details: {} };
    },
  };
}

type Args = {
  action: string;
  titulo?: string;
  dia?: string;
  hora?: string;
  semana?: string;
  tarea?: string;
  estado?: string;
  repetir?: string;
  respuesta?: string;
};

/**
 * The last «Hay varias… ¿Cuál?» list per chat, so an answer like «la segunda» or
 * «la del viernes» picks from what he was just shown. Small and short-lived.
 */
const lastChoices = new WeakMap<TaskBoard, Map<string, { ids: number[]; at: number }>>();
const CHOICES_TTL_MS = 30 * 60_000;
const CHOICES_MAX = 50;

function rememberChoices(board: TaskBoard, scope: string, tasks: BoardTask[]): void {
  const chats = lastChoices.get(board) ?? new Map<string, { ids: number[]; at: number }>();
  lastChoices.set(board, chats);
  chats.delete(scope);
  chats.set(scope, { ids: tasks.map((t) => t.id), at: Date.now() });
  while (chats.size > CHOICES_MAX) {
    const oldest = chats.keys().next().value;
    if (oldest === undefined) break;
    chats.delete(oldest);
  }
}

function shownChoices(deps: TasksToolDeps, scope: string): BoardTask[] {
  const seen = lastChoices.get(deps.board)?.get(scope);
  if (!seen || Date.now() - seen.at > CHOICES_TTL_MS) return [];
  const all = deps.board.all(scope);
  return seen.ids.flatMap((id) => all.filter((t) => t.id === id));
}

const ORDINALS: Record<string, number> = {
  primer: 0,
  primera: 0,
  primero: 0,
  segunda: 1,
  segundo: 1,
  tercer: 2,
  tercera: 2,
  tercero: 2,
  cuarta: 3,
  cuarto: 3,
  quinta: 4,
  quinto: 4,
};

/** «la segunda», «el primero», «la penúltima», «la última»: a place in the list just shown. */
function byOrdinal(said: string, shown: BoardTask[]): BoardTask[] | undefined {
  const m = /^(?:(?:la|el|lo)\s+)?([a-z]+)(?:\s+(?:tarea|de la lista|de ellas))?$/.exec(said);
  const word = m?.[1];
  if (!word || shown.length === 0) return undefined;
  if (word === 'ultima' || word === 'ultimo') return shown.slice(-1);
  // «la penúltima» (gaps9). Las cifras («la 2») no: la lista enseña [id] y «la 13» es un id.
  if (word === 'penultima' || word === 'penultimo')
    return shown.length >= 2 ? shown.slice(-2, -1) : [];
  const at = ORDINALS[word];
  if (at === undefined) return undefined;
  const hit = shown[at];
  return hit ? [hit] : [];
}

/**
 * «la del viernes», «lo del banco del lunes»: a day said after the words. The words
 * (if any) find the tasks, or the list just shown is used; the day narrows them.
 */
function byDay(
  deps: TasksToolDeps,
  scope: string,
  said: string,
  shown: BoardTask[],
): BoardTask[] | undefined {
  const now = new Date(`${deps.board.today()}T12:00:00`);
  for (const m of said.matchAll(/(?:^|\s)(?:del|de|para el|para)\s+/g)) {
    const tail = said.slice((m.index ?? 0) + m[0].length);
    const day = resolveDay(tail, now);
    if (!day) continue;
    const head = said
      .slice(0, m.index ?? 0)
      .replace(/^(?:la|el|lo|las|los)\b\s*/, '')
      .trim();
    const pool = head ? deps.board.find(scope, head) : shown;
    if (pool.length === 0) return undefined;
    return pool.filter((t) => t.day === day);
  }
  return undefined;
}

function pick(
  deps: TasksToolDeps,
  ref: string | undefined,
  preferOpen: boolean,
): BoardTask | string {
  if (!ref?.trim()) return '¿Qué tarea? Dime unas palabras o su número.';
  const scope = deps.scopeOf();
  let found = deps.board.find(scope, ref);
  if (found.length !== 1) {
    // An answer to «¿Cuál?» («la segunda», «la del viernes») or words plus a day.
    const said = fold(ref)
      .replace(/[.,!?¿¡]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const shown = shownChoices(deps, scope);
    const narrowed = byOrdinal(said, shown) ?? byDay(deps, scope, said, shown);
    if (narrowed && narrowed.length > 0) found = narrowed;
  }
  if (found.length > 1 && preferOpen) {
    const open = found.filter((t) => t.status !== 'hecho');
    if (open.length > 0) found = open;
  }
  if (found.length === 0) return `No encuentro ninguna tarea con «${ref.trim()}».`;
  if (found.length > 1) {
    const listed = found.slice(0, 5);
    rememberChoices(deps.board, scope, listed);
    return `Hay varias: ${listed
      .map((t) => `[${t.id}] ${t.title} (${dayLabel(t.day)})`)
      .join('; ')}. ¿Cuál?`;
  }
  return found[0] as BoardTask;
}

function repeatHelp(said: string | undefined): string {
  return `No entiendo cada cuánto «${said ?? ''}». Dime «cada día», «todos los lunes», «de lunes a viernes», «cada dos semanas» o «cada mes».`;
}

/** «Pasa lo atrasado a hoy»: todas las pendientes de días pasados, al día pedido. */
function moveOverdue(deps: TasksToolDeps, day: string): string {
  const board = deps.board;
  const late = board
    .all(deps.scopeOf())
    .filter((t) => t.day < board.today() && t.status !== 'hecho');
  if (late.length === 0) return 'No tienes nada atrasado.';
  for (const t of late) board.move(t.id, day);
  const when = day === board.today() ? 'hoy' : `el ${dayLabel(day)}`;
  const head =
    late.length === 1 ? `Pasada a ${when} 1 tarea` : `Pasadas a ${when} ${late.length} tareas`;
  return `${head}: ${late
    .slice(0, 8)
    .map((t) => t.title)
    .join(', ')}${late.length > 8 ? '…' : ''}.`;
}

function run(deps: TasksToolDeps, args: Args): string {
  const board = deps.board;
  const now = new Date(`${board.today()}T12:00:00`);
  switch (args.action) {
    case 'ver': {
      const scope = deps.scopeOf();
      // «¿qué tengo la semana que viene?» con el día así dicho: la semana entera, no su lunes.
      if (args.dia?.trim() && saysNextWeek(args.dia)) {
        return weekText(board, scope, true);
      }
      if (args.dia?.trim() && args.semana !== 'proxima') {
        const day = resolveDay(args.dia.trim(), now);
        if (!day) return `No entiendo el día «${args.dia}». Dímelo como «jueves» o «5/11».`;
        return (
          (day === board.today() ? vistaActual(board, scope, true) : undefined) ??
          dayText(board, scope, day)
        );
      }
      if (args.semana === 'proxima') return weekText(board, scope, true);
      return vistaActual(board, scope, false) ?? weekText(board, scope);
    }
    case 'apuntar': {
      const title = args.titulo?.trim();
      if (!title) return '¿Qué apunto?';
      const day = resolveDay(args.dia?.trim() || 'hoy', now);
      if (!day) return `No entiendo el día «${args.dia}». Dímelo como «jueves» o «5/11».`;
      const time = normaliseTime(args.hora);
      if (time === null) return `No entiendo la hora «${args.hora}». Dímela como 10:30.`;
      const rep = args.repetir?.trim() ? resolveRepeat(args.repetir) : 'no';
      if (rep === null) return repeatHelp(args.repetir);
      const repeat: TaskRepeat | undefined = rep === 'no' ? undefined : rep;
      const same = board
        .week(deps.scopeOf(), day)
        .tasks.find(
          (o) =>
            o.day === day &&
            o.status !== 'hecho' &&
            (o.time ?? '') === (time ?? '') &&
            fold(o.title) === fold(title),
        );
      if (same) {
        const cuando = day === board.today() ? 'hoy' : `el ${dayLabel(day)}`;
        return `Ya lo tenías apuntado para ${cuando}: ${same.title}${same.time ? ` a las ${same.time}` : ''} [${same.id}].`;
      }
      const t = board.add(deps.scopeOf(), title, day, time, repeat);
      const when = day === board.today() ? 'hoy' : `el ${dayLabel(day)}`;
      const every = repeat ? ` (${REPEAT_LABEL[repeat]})` : '';
      const n = board.now();
      const clock = `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}`;
      // A las 18:00, «llamar a Ana a las 10» ya pasó: no ofrecer un recordatorio imposible.
      const past = Boolean(time && day === board.today() && time < clock);
      const tail = !time
        ? ''
        : past
          ? ' Esa hora ya ha pasado hoy; si era para mañana, dime «pásalo a mañana».'
          : ' ¿Te lo recuerdo a esa hora?';
      return `Apuntado para ${when}: ${t.title}${time ? ` a las ${time}` : ''}${every}.${tail}`;
    }
    case 'marcar': {
      const status = resolveStatus(args.estado ?? 'hecho');
      if (!status) return `No entiendo el estado «${args.estado}»: pendiente, en curso o hecho.`;
      const t = pick(deps, args.tarea, status !== 'pendiente');
      if (typeof t === 'string') return t;
      const r = board.setStatus(t.id, status);
      if (status === 'hecho' && r?.next) {
        return `Hecho: ${t.title} ✓ La próxima, el ${dayLabel(r.next.day)}.`;
      }
      if (status === 'hecho') return `Hecho: ${t.title} ✓`;
      return `${t.title}: ${STATUS_LABEL[status]}.`;
    }
    case 'mover': {
      const dayText = args.dia?.trim() ?? '';
      const noTime = /^(?:sin hora|ninguna|quita(?:r|le)? la hora)$/.test(fold(args.hora ?? ''));
      const time = noTime ? null : normaliseTime(args.hora);
      if (time === null && !noTime) return `No entiendo la hora «${args.hora}».`;
      if (!dayText && time === undefined) return '¿A qué día o a qué hora la paso?';
      const day = dayText ? resolveDay(dayText, now) : undefined;
      if (day === null) return `No entiendo el día «${dayText}». Dímelo como «viernes» o «5/11».`;
      if (
        /^(?:todo )?(?:lo )?atrasad[oa]s?$|^(?:las )?(?:tareas )?atrasadas$/.test(
          fold(args.tarea ?? ''),
        )
      ) {
        return moveOverdue(deps, day ?? board.today());
      }
      const t = pick(deps, args.tarea, true);
      if (typeof t === 'string') return t;
      const moved = board.move(t.id, day ?? t.day, time);
      const label = dayLabel(moved?.day ?? t.day);
      if (!day && noTime) return `Sin hora, el ${label}: ${t.title}.`;
      if (!day) return `Cambiado a las ${time} del ${label}: ${t.title}.`;
      return `Movido al ${label}: ${t.title}.`;
    }
    case 'repetir': {
      const rep = resolveRepeat(args.repetir ?? '');
      if (rep === null) return repeatHelp(args.repetir);
      const t = pick(deps, args.tarea, true);
      if (typeof t === 'string') return t;
      board.setRepeat(t.id, rep === 'no' ? undefined : rep);
      if (rep === 'no') return `Ya no se repite: ${t.title}.`;
      return `Ahora «${t.title}» se repite ${REPEAT_LABEL[rep]}.`;
    }
    case 'renombrar': {
      const title = args.titulo?.trim();
      const t = pick(deps, args.tarea, true);
      if (typeof t === 'string') return t;
      if (!title) return '¿Cómo la llamo?';
      const r = board.rename(t.id, title);
      return `Cambiado: «${t.title}» → «${r?.title ?? title}».`;
    }
    case 'borrar': {
      const t = pick(deps, args.tarea, false);
      if (typeof t === 'string') return t;
      board.remove(t.id);
      return `Borrada: ${t.title}.`;
    }
    case 'al_agente': {
      const t = pick(deps, args.tarea, true);
      if (typeof t === 'string') return t;
      if (t.status === 'hecho') return `Esa ya está hecha: ${t.title}. No se la paso al agente.`;
      if (t.agent?.phase === 'queued' || t.agent?.phase === 'working')
        return `Ya la tiene el agente: ${t.title}.`;
      board.toAgent(t.id);
      return `Se la paso al agente: ${t.title}. Solo mira, busca y redacta; si hace falta escribir fuera o gastar, te pregunta.`;
    }
    case 'responder_agente': {
      const t = pick(deps, args.tarea, true);
      if (typeof t === 'string') return t;
      if (t.agent?.phase !== 'needs_help')
        return `El agente no te ha preguntado nada sobre: ${t.title}.`;
      const answer = args.respuesta?.trim();
      if (!answer) return '¿Qué le contesto?';
      board.agentAnswer(t.id, answer);
      return `Anotada tu respuesta; el agente sigue con: ${t.title}.`;
    }
    case 'quitar_agente': {
      const t = pick(deps, args.tarea, true);
      if (typeof t === 'string') return t;
      if (!t.agent) return `No estaba con el agente: ${t.title}.`;
      board.agentCancel(t.id);
      return `Quitada del agente: ${t.title}.`;
    }
    default:
      return 'Acción desconocida: apuntar, ver, marcar, mover, renombrar, repetir, borrar, al_agente, responder_agente o quitar_agente.';
  }
}
