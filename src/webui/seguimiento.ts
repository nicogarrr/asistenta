import type { Goal, GoalStatus } from '../goals/store.js';
import { splitGoalScope } from '../goals/store.js';
import { isOwnerPrivateScope } from '../owner-scope.js';
import type { Encargos } from '../recuperacion/encargos.js';
import type { BoardTask, TaskBoard } from '../tasks/board.js';
import { sliceSafe } from '../text.js';
import { panelScopeVisible } from './next-up.js';

type GoalVisible = Pick<Goal, 'id' | 'scope' | 'title' | 'status' | 'updatedAt'>;
export type LeerObjetivosSeguimiento = () => readonly GoalVisible[] | null;
type Fuente = 'tareas' | 'objetivos' | 'encargos';
type Grupo = 'comprobado' | 'espera' | 'decision';

interface Fila {
  titulo: string;
  detalle: string;
  // Solo un fragmento acotado hacia el registro visible del mismo dueño.
  ancla: string;
  fecha: number | null;
}

type GrupoVista = { filas: Fila[]; total: number };
export type VistaSeguimiento = 'ultimo-encargo' | undefined;
export type LecturaSeguimiento = Seguimiento | { text: string } | null;

export interface Seguimiento {
  grupos: Record<Grupo, GrupoVista>;
  incompletas: Fuente[];
}

const MAX_GRUPO = 8;
const titulo = (texto: string, siFalta: string) => {
  const linea = typeof texto === 'string' ? texto.replace(/\s+/gu, ' ').trim() : '';
  return linea.length > 100 ? `${sliceSafe(linea, 99)}…` : linea || siFalta;
};

function fechaDe(fecha: string, ahora: number): number | null {
  const ms = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(fecha) ? Date.parse(fecha) : NaN;
  return Number.isFinite(ms) && ms > 0 && ms <= ahora ? ms : null;
}

const fasesTarea = {
  queued: ['espera', 'En cola para el agente.'],
  working: ['espera', 'Marcada en curso por el agente.'],
  needs_help: ['decision', 'El agente necesita tu respuesta.'],
  done: ['decision', 'Resultado del agente para revisar, no verificado.'],
  failed: ['decision', 'El agente no pudo terminar. Revisa la tarea.'],
} as const satisfies Record<NonNullable<BoardTask['agent']>['phase'], readonly [Grupo, string]>;

const fasesObjetivo = {
  proposed: ['decision', 'Tienes que decidir si lo activas.'],
  blocked: ['decision', 'Bloqueado a la espera de tu respuesta.'],
  active: ['espera', 'Objetivo activo.'],
  paused: ['espera', 'Objetivo en pausa.'],
  done: null,
  cancelled: null,
} as const satisfies Record<GoalStatus, readonly [Grupo, string] | null>;

export function leerSeguimiento(
  owner: number,
  fuentes: {
    tareas: () => ReturnType<TaskBoard['week']>;
    objetivos: LeerObjetivosSeguimiento;
    encargos: Encargos['paraSeguimiento'];
  },
  ahora: number,
): Seguimiento {
  const grupos: Record<Grupo, GrupoVista> = {
    comprobado: { filas: [], total: 0 },
    espera: { filas: [], total: 0 },
    decision: { filas: [], total: 0 },
  };
  const incompletas: Fuente[] = [];
  const meter = (grupo: Grupo, fila: Fila) => grupos[grupo].filas.push(fila);
  try {
    const { tasks, overdue } = fuentes.tareas();
    const visibles = [...tasks, ...overdue].filter((t) => panelScopeVisible(t.scope, owner));
    const veces = new Map<number, number>();
    for (const t of visibles) veces.set(t.id, (veces.get(t.id) ?? 0) + 1);
    for (const t of visibles) {
      if (!Number.isSafeInteger(t.id) || t.id < 1 || veces.get(t.id) !== 1) continue;
      if (t.status !== 'pendiente' && t.status !== 'en_curso') continue;
      const [grupo, detalle] = (t.agent && fasesTarea[t.agent.phase]) ?? [
        'espera',
        t.status === 'en_curso' ? 'Marcada en curso en Tareas.' : 'Pendiente en Tareas.',
      ];
      meter(grupo, {
        titulo: titulo(t.title, 'Tarea sin título'),
        detalle,
        ancla: `seguimiento-tarea-${t.id}`,
        fecha: fechaDe(t.agent?.at ?? t.updatedAt, ahora),
      });
    }
  } catch {
    // Una fuente ilegible no se presenta como «no hay nada» ni se repara desde aquí.
    incompletas.push('tareas');
  }
  try {
    const metas = fuentes.objetivos();
    if (!metas) throw Error('Objetivos aún no disponibles');
    for (const m of metas) {
      if (!isOwnerPrivateScope(splitGoalScope(m.scope).chatKey, owner)) continue;
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(m.id)) continue;
      const estado = fasesObjetivo[m.status];
      // «Cerrado» o un texto de evidencia en Objetivos no es prueba de entrega.
      if (!estado || !Object.hasOwn(fasesObjetivo, m.status)) continue;
      const [grupo, detalle] = estado;
      meter(grupo, {
        titulo: titulo(m.title, 'Objetivo sin título'),
        detalle,
        ancla: `seguimiento-objetivo-${m.id}`,
        fecha: fechaDe(m.updatedAt, ahora),
      });
    }
  } catch {
    incompletas.push('objetivos');
  }
  try {
    const { registros, incompleto } = fuentes.encargos(owner);
    if (incompleto) incompletas.push('encargos');
    for (const r of registros) {
      const base = {
        titulo: 'Encargo entre dispositivos',
        fecha: r.inicio,
        ancla: `seguimiento-encargo-${r.referencia}`,
      };
      const n = r.estados.filter((estado) => estado === 'verificado').length;
      if (n)
        meter('comprobado', {
          ...base,
          detalle:
            n === 1
              ? '1 paso comprobado. No confirma el resto.'
              : `${n} pasos comprobados. No confirman el resto.`,
        });
      if (
        r.parcial ||
        r.estados.some((estado) => estado !== 'verificado' && estado !== 'respuesta')
      )
        meter('decision', {
          ...base,
          detalle: r.parcial
            ? 'El registro es parcial. Revísalo antes de repetir un paso.'
            : 'Hay pasos sin confirmar, sin registro o no ejecutados. Revísalos antes de repetir.',
        });
      else if (r.estados.includes('respuesta'))
        meter('espera', {
          ...base,
          detalle: 'Hay una respuesta, no una confirmación del resultado.',
        });
    }
  } catch {
    incompletas.push('encargos');
  }
  for (const grupo of Object.values(grupos)) {
    grupo.total = grupo.filas.length;
    grupo.filas.sort((a, b) => (b.fecha ?? 0) - (a.fecha ?? 0) || a.ancla.localeCompare(b.ancla));
    grupo.filas = grupo.filas.slice(0, MAX_GRUPO);
  }
  return { grupos, incompletas };
}
