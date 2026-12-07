import type { RoutineTrigger } from '../db.js';
import {
  dentroDeEs,
  fechaCortaEs,
  isOneShotReminder,
  isReminder,
  reminderText,
} from '../tools/reminder.js';
import {
  fromOjo,
  fromPageWatches,
  fromTriggers,
  type OjoState,
  type OverviewEntry,
} from '../watch/overview.js';
import type { PageWatch } from '../watch/pages.js';
import { type NextUpScheduled, type PanelRoutineSource, panelScopeVisible } from './next-up.js';

/** Lo que la tarjeta «Programado» lee de cada lista (todo ya cargado, sin escribir nada). */
export interface PanelProgramadoInput {
  routines: readonly PanelRoutineSource[];
  scheduled: readonly NextUpScheduled[];
  pages: readonly PageWatch[];
  triggers: readonly RoutineTrigger[];
  ojo: OjoState;
  ownerId?: string | number;
  now: Date;
}

/** Una fila de la tarjeta: solo texto y banderas, nada que ejecutar. */
export interface PanelProgramadoFila {
  nombre: string;
  /** «Activo», «Pausado», «30 oct, 18:00 (en 2 h)» o «Sin próxima ejecución». */
  estado: string;
  detalle: string | null;
}

export interface PanelProgramado {
  recordatorios: (PanelProgramadoFila & { repite: boolean })[];
  vigilancias: (PanelProgramadoFila & { tipo: 'pagina' | 'precio' })[];
  disparadores: PanelProgramadoFila[];
  ojo: PanelProgramadoFila[];
}

const MAX_FILAS = 50;

function activo(e: OverviewEntry, vivo: string, pausado: string): string {
  return e.enabled ? vivo : pausado;
}

/**
 * Tarjeta «Programado» (solo lectura): recordatorios, vigilancias de páginas y precios,
 * disparadores y ojo del dueño en una sola vista. Las rutinas siguen en su tarjeta.
 * Mismo ámbito que Estado y Rutinas: privado del dueño y lo local o global; nunca grupos
 * ni el chat privado de otra persona.
 */
export function panelProgramado(input: PanelProgramadoInput): PanelProgramado {
  const { ownerId, now } = input;
  const visible = (scope: string): boolean => panelScopeVisible(scope, ownerId);
  const vivas = new Map(input.scheduled.map((s) => [`${s.scope}\u0000${s.name}`, s.next]));

  const recordatorios = input.routines
    .filter((r) => r.kind === 'schedule' && r.schedule && isReminder(r) && visible(r.scope))
    .map((r) => {
      const next = vivas.get(`${r.scope}\u0000${r.name}`);
      const at = next ? new Date(next) : null;
      const valida = !!at && !Number.isNaN(at.getTime()) && at.getTime() >= now.getTime();
      const orden = !r.enabled
        ? Number.MAX_SAFE_INTEGER
        : valida && at
          ? at.getTime()
          : Number.MAX_SAFE_INTEGER - 1;
      return {
        orden,
        fila: {
          nombre: reminderText(r),
          estado: !r.enabled
            ? 'Pausado'
            : valida && at
              ? `${fechaCortaEs(at)} (${dentroDeEs(at.getTime() - now.getTime(), now.getTime())})`
              : 'Sin próxima ejecución',
          detalle: null,
          repite: !isOneShotReminder(r),
        },
      };
    })
    .sort((a, b) => a.orden - b.orden || a.fila.nombre.localeCompare(b.fila.nombre, 'es'))
    .slice(0, MAX_FILAS)
    .map((x) => x.fila);

  const ordenar = <T extends { estado: string; nombre: string }>(
    filas: T[],
    pausado: string,
  ): T[] =>
    filas
      .sort(
        (a, b) =>
          Number(a.estado === pausado) - Number(b.estado === pausado) ||
          a.nombre.localeCompare(b.nombre, 'es'),
      )
      .slice(0, MAX_FILAS);

  const vigilancias = ordenar(
    fromPageWatches(input.pages.filter((p) => visible(p.scope))).map((e) => ({
      nombre: e.label,
      estado: activo(e, 'Activa', 'Pausada'),
      detalle: e.detail ?? null,
      tipo: e.kind === 'precio' ? ('precio' as const) : ('pagina' as const),
    })),
    'Pausada',
  );

  const disparadores = ordenar(
    fromTriggers(input.triggers.filter((t) => visible(t.scope))).map((e) => ({
      nombre: e.label,
      estado: activo(e, 'Activo', 'Pausado'),
      detalle: e.detail ? `${e.target}: ${e.detail}` : e.target,
    })),
    'Pausado',
  );

  const ojo = fromOjo(input.ojo).map((e) => ({
    nombre: e.label,
    estado: activo(e, 'Activo', 'Pausado'),
    detalle: null,
  }));

  return { recordatorios, vigilancias, disparadores, ojo };
}
