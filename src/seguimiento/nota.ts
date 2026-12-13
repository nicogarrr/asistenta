/**
 * Bloque `<seguimiento>` del contexto del dueño: objetivos y compromisos
 * abiertos de todas sus superficies, para que el agente los tenga presentes
 * sin que el dueño los repita. Solo entra en hilos del dueño (lo decide el
 * llamante) y va en la parte volátil del contexto, no en el prefijo estable.
 *
 * Unificado al rebasar #2638: la PR traía su propio store/tool de compromisos
 * con las mismas tablas que `seguimiento/compromisos.ts` (ya en main, cableado
 * con avisos y programados); queda un solo store y esta nota lee de él.
 */
import type { GoalStore } from '../goals/store.js';
import { esSuperficieDueno } from '../memory/superficies.js';

export { esSuperficieDueno };

import type { CompromisoStore } from './compromisos.js';

export function renderSeguimientoNote(input: {
  goals: GoalStore;
  compromisos: CompromisoStore;
  ownerId: number | null;
  limit?: number;
}): string {
  const limit = input.limit ?? 8;
  const objetivos = input.goals
    .list()
    .filter(
      (g) =>
        (g.status === 'active' || g.status === 'blocked' || g.status === 'paused') &&
        esSuperficieDueno(g.scope, input.ownerId),
    )
    .slice(0, limit)
    .map((g) => {
      const done = g.plan.filter((s) => s.done).length;
      return `- Objetivo «${g.title}» [${g.status}] ${done}/${g.plan.length} pasos${g.blockedReason ? ` · esperando: ${g.blockedReason}` : ''} (id: ${g.id})`;
    });
  const abiertos = input.compromisos
    .scopesConSeguimiento()
    .filter((scope) => esSuperficieDueno(scope, input.ownerId))
    .flatMap((scope) => input.compromisos.list(scope, { soloAbiertos: true }))
    .slice(0, limit)
    .map(
      (c) =>
        `- [${c.tipo}] «${c.titulo}»${c.venceAt ? ` · vence ${c.venceAt.slice(0, 10)}` : ''} (id: ${c.id.slice(0, 8)})`,
    );
  if (objetivos.length === 0 && abiertos.length === 0) return '';
  return [
    '<seguimiento>',
    'Objetivos y compromisos abiertos del dueño (herramientas objetivo/compromisos; cierra con evidencia al resolverse):',
    ...objetivos,
    ...abiertos,
    '</seguimiento>',
  ].join('\n');
}

/**
 * ¿Este hilo es una superficie del dueño? Su DM en vivo O cualquier turno
 * sobre su hilo privado (panel, voz, rutina, tick de objetivo), que no trae
 * inbound vivo. Solo para memoria/objetivos/compromisos; las acciones
 * sensibles siguen exigiendo el DM en vivo.
 */
export function esHiloDelDueno(
  threadKey: string,
  ownerId: number | null,
  inboundEsDueno: boolean,
): boolean {
  return inboundEsDueno || esSuperficieDueno(threadKey, ownerId);
}

/** Nota de seguimiento sin tumbar el turno si algo falla al renderizarla. */
export function seguimientoNoteSeguro(input: {
  goals: GoalStore;
  compromisos: CompromisoStore;
  ownerId: number | null;
}): string {
  try {
    return renderSeguimientoNote(input);
  } catch {
    return '';
  }
}
