import { join } from 'node:path';
import type { Store } from '../db.js';
import { puenteActivo } from '../movil/puente.js';
import { RecibosFinalesMovil } from '../movil/recibos.js';
import type { EstadoLocal, SolicitudLocal } from '../recuperacion/encargos.js';
import { crearEncargos, type PanelEncargos, type VistaEncargo } from '../recuperacion/encargos.js';
import {
  type BoardTask,
  dayLabel,
  localDay,
  REPEAT_LABEL,
  STATUS_LABEL,
  TaskBoard,
} from '../tasks/board.js';
import { sliceSafe } from '../text.js';
import { panelScopeVisible } from './next-up.js';
import {
  type LecturaSeguimiento,
  type LeerObjetivosSeguimiento,
  leerSeguimiento,
  type VistaSeguimiento,
} from './seguimiento.js';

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
  encargos?: VistaEncargo[];
}

/** El panel muestra los últimos estados. El resumen de Orbit sigue recibiendo solo contadores. */
export function crearLecturaTareas(
  estado: string,
  store: Store,
  panel: PanelEncargos,
  gateOwner: number | null,
) {
  const encargos = crearEncargos(store, panel, gateOwner, Date.now, () => {
    if (!puenteActivo()) return;
    return new RecibosFinalesMovil(
      join(estado, 'movil', 'recibos.sqlite3'),
      (process.env.PA_MOVIL_PUENTE_TOKEN ?? '').trim(),
    );
  });
  function leer(owner: number | null, pestana?: string): PanelTareas {
    const datos = panelTareas(new TaskBoard(join(estado, 'tareas.json')), owner ?? undefined);
    const recientes = encargos.ver(owner, pestana);
    if (recientes.length) datos.encargos = recientes;
    return datos;
  }
  function panelTareasDeps(titular: () => number | null, metas: LeerObjetivosSeguimiento) {
    return {
      tareas: (pestana?: string) => leer(titular(), pestana),
      reciboLocal: (
        pestana: string,
        solicitud: SolicitudLocal,
        signal: AbortSignal,
      ): EstadoLocal | null => encargos.comprobar(titular(), pestana, solicitud, signal),
      seguimiento: (vista: VistaSeguimiento): LecturaSeguimiento => {
        const owner = titular();
        if (
          panel.kind !== 'start' ||
          !panel.token ||
          owner === null ||
          !Number.isSafeInteger(owner) ||
          owner < 1 ||
          owner !== gateOwner
        )
          return null;
        if (vista === 'ultimo-encargo') {
          const text = encargos.textoEstado(owner, true);
          return text === null ? null : { text };
        }
        const ahora = new Date();
        return leerSeguimiento(
          owner,
          {
            tareas: () =>
              new TaskBoard(join(estado, 'tareas.json'), () => ahora).week(
                undefined,
                undefined,
                'solo-lectura',
              ),
            objetivos: metas,
            encargos: encargos.paraSeguimiento,
          },
          ahora.getTime(),
        );
      },
    };
  }
  return { leer, encargos, panel: panelTareasDeps };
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
  const semana = board.week(undefined, undefined, 'solo-lectura');
  const suya = (t: BoardTask): boolean => panelScopeVisible(t.scope, ownerId);
  return {
    tareas: semana.tasks.filter(suya).map(fila),
    atrasadas: semana.overdue.filter(suya).map(fila),
  };
}

/** Contadores de la tarjeta ya filtrada. No se devuelven títulos, ids ni preguntas. */
export interface ResumenTareas {
  hoy: number;
  semana: number;
  anteriores: number;
  enCurso: number;
  esperanRespuesta: number;
}

export function resumenTareasPanel(datos: unknown, ahora = new Date()): ResumenTareas | null {
  const { tareas, atrasadas } = (datos ?? {}) as Partial<PanelTareas>;
  if (!Array.isArray(tareas) || !Array.isArray(atrasadas)) return null;
  const hoy = dayLabel(localDay(ahora));
  const r = { hoy: 0, semana: 0, anteriores: 0, enCurso: 0, esperanRespuesta: 0 };
  for (const grupo of [tareas, atrasadas]) {
    for (const t of grupo) {
      if (!t || !t.dia || typeof t.dia !== 'string') return null;
      if (t.estado === STATUS_LABEL.hecho) continue;
      if (t.estado !== STATUS_LABEL.pendiente && t.estado !== STATUS_LABEL.en_curso) return null;
      if (grupo === tareas) {
        r.semana++;
        if (t.dia === hoy) r.hoy++;
      } else {
        r.anteriores++;
      }
      if (t.estado === STATUS_LABEL.en_curso) r.enCurso++;
      if (t.agenteFase === 'needs_help') r.esperanRespuesta++;
    }
  }
  return r;
}
