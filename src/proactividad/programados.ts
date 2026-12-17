/**
 * Vista unificada de trabajo programado y por evento (equivalente
 * crons/hooks de Muse): rutinas cron, ticks de objetivo, latidos y
 * disparadores por evento en una sola lista gobernable, con salud por
 * entrada. Es código puro de lectura: no programa ni dispara nada (eso ya
 * lo hacen cron/scheduler.ts, goals/runner.ts, daemon/latido.ts y
 * triggers.ts); lo que faltaba era verlo todo junto y detectar lo que
 * despierta sin aportar.
 *
 * Salud: una entrada con racha larga de «sin cambios» (despertares) se
 * PROPONE espaciar/apagar; nunca se aplica sola. Una entrada cuya próxima
 * ejecución ya pasó sin correr se marca atrasada (PC dormido, daemon caído)
 * en vez de fingir que va al día.
 */

export type ProgramadoTipo = 'rutina' | 'objetivo' | 'latido' | 'disparador';

export interface Programado {
  tipo: ProgramadoTipo;
  nombre: string;
  /** Cron o descripción del evento («correo de renfe», «cada 30 min»). */
  cuando: string;
  activo: boolean;
  /** ISO de la próxima ejecución si se conoce; null en disparadores. */
  proximaAt: string | null;
  ultimaAt?: string | null;
  /** Despertares recientes medidos (despertares.ts), si hay dato. */
  despertares?: { trabajo: number; sinCambios: number; fallo: number };
}

export interface SaludProgramado extends Programado {
  atrasado: boolean;
  /** Propuesta legible o null si no hay nada que proponer. */
  propuesta: string | null;
}

/** Racha de sin-cambios a partir de la cual se propone espaciar. */
export const RACHA_SIN_CAMBIOS = 6;
/** Margen tras la hora prevista antes de declarar atraso. */
export const MARGEN_ATRASO_MS = 15 * 60_000;

export function saludProgramados(
  entradas: Programado[],
  now: Date = new Date(),
): SaludProgramado[] {
  return entradas.map((e) => {
    const atrasado =
      e.activo &&
      e.proximaAt !== null &&
      now.getTime() - Date.parse(e.proximaAt) > MARGEN_ATRASO_MS;
    let propuesta: string | null = null;
    const d = e.despertares;
    if (e.activo && d && d.sinCambios >= RACHA_SIN_CAMBIOS && d.trabajo === 0) {
      propuesta =
        `«${e.nombre}» ha despertado ${d.sinCambios} veces sin nada que contar: ` +
        'espaciarlo o apagarlo ahorra modelo sin perder avisos.';
    } else if (e.activo && d && d.fallo >= 3 && d.trabajo === 0) {
      propuesta = `«${e.nombre}» falla al despertar (${d.fallo} fallos sin trabajo): revisar antes de que siga gastando.`;
    } else if (atrasado) {
      propuesta = `«${e.nombre}» tenía que correr y no consta: ¿PC dormido o daemon caído?`;
    }
    return { ...e, atrasado, propuesta };
  });
}

/** Orden de lectura: activos por próxima ejecución, disparadores y pausados al final. */
export function ordenarProgramados(entradas: SaludProgramado[]): SaludProgramado[] {
  return [...entradas].sort((a, b) => {
    if (a.activo !== b.activo) return a.activo ? -1 : 1;
    const pa = a.proximaAt ? Date.parse(a.proximaAt) : Number.POSITIVE_INFINITY;
    const pb = b.proximaAt ? Date.parse(b.proximaAt) : Number.POSITIVE_INFINITY;
    return pa - pb || a.nombre.localeCompare(b.nombre);
  });
}

export function textoProgramados(entradas: Programado[], now: Date = new Date()): string {
  if (entradas.length === 0) return 'No hay nada programado ni disparadores por evento.';
  const salud = ordenarProgramados(saludProgramados(entradas, now));
  const lineas = salud.map((e) => {
    const estado = e.activo ? '' : ' (pausado)';
    const proxima = e.proximaAt ? ` · próxima ${e.proximaAt.slice(0, 16).replace('T', ' ')}` : '';
    const atraso = e.atrasado ? ' · ATRASADO' : '';
    return `- [${e.tipo}] ${e.nombre} — ${e.cuando}${proxima}${estado}${atraso}`;
  });
  const propuestas = salud.flatMap((e) => (e.propuesta ? [`⚠️ ${e.propuesta}`] : []));
  return [...lineas, ...propuestas].join('\n');
}
