import {
  type BoardTask,
  dayLabel,
  REPEAT_LABEL,
  STATUS_LABEL,
  type TaskBoard,
} from '../tasks/board.js';
import { sliceSafe } from '../text.js';
import { panelScopeVisible } from './next-up.js';

export interface PanelTarea {
  /** Número del tablero: lo que manda el POST para completarla o posponerla. */
  id: number;
  dia: string;
  hora?: string;
  titulo: string;
  estado: string;
  /** «cada semana», «cada día»… si la tarea se repite. */
  repite?: string;
  /** Fase del agente si se le pasó la tarea (queued, working, needs_help, done, failed). */
  agenteFase?: string;
  /** Lo que se enseña de esa fase, en una línea. */
  agente?: string;
}

export interface PanelTareas {
  tareas: PanelTarea[];
  atrasadas: PanelTarea[];
}

const linea = (text: string | undefined, max = 120): string => {
  const one = (text ?? '').replace(/[\r\n\u2028\u2029\u0085]+/g, ' ').trim();
  return one.length > max ? `${sliceSafe(one, max)}…` : one;
};

function agenteFila(t: BoardTask): { agenteFase?: string; agente?: string } {
  const a = t.agent;
  if (!a) return {};
  const texto =
    a.phase === 'queued'
      ? 'en cola con el agente'
      : a.phase === 'working'
        ? 'el agente trabaja en ello'
        : a.phase === 'needs_help'
          ? `el agente te pregunta: ${linea(a.question)}`
          : a.phase === 'done'
            ? `el agente terminó: ${linea(a.result)}`
            : `el agente no pudo: ${linea(a.error)}`;
  return { agenteFase: a.phase, agente: texto };
}

const fila = (t: BoardTask): PanelTarea => ({
  id: t.id,
  dia: dayLabel(t.day),
  ...(t.time ? { hora: t.time } : {}),
  titulo: t.title,
  estado: STATUS_LABEL[t.status],
  ...(t.repeat && REPEAT_LABEL[t.repeat] ? { repite: REPEAT_LABEL[t.repeat] } : {}),
  ...agenteFila(t),
});

/**
 * Tarjeta «Tareas de la semana» del panel: solo lo del dueño (su chat privado
 * o lo local), nunca grupos ni chats de otras personas. Con PA_PANEL_EDIT=1
 * cada fila lleva su id para completarla o posponerla desde el panel.
 */
export function panelTareas(
  board: Pick<TaskBoard, 'week'>,
  ownerId?: string | number,
): PanelTareas {
  const semana = board.week(undefined);
  const suya = (t: BoardTask): boolean => panelScopeVisible(t.scope, ownerId);
  return {
    tareas: semana.tasks.filter(suya).map(fila),
    atrasadas: semana.overdue.filter(suya).map(fila),
  };
}
