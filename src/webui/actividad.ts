import type { CallAuditLine, CallVerdict } from '../audit/calls.js';
import type { ActionEntry } from '../audit/log.js';
import {
  type CallAuditFilter,
  getLedgerSummary,
  getLedgerSummaryAsync,
  type LedgerSummaryView,
  type RecentCallAudit,
  readRecentCallAudit,
  readRecentCallAuditAsync,
} from '../audit/query.js';

export interface PanelLlamada {
  ts: string;
  herramienta: string;
  veredicto: 'permitida' | 'denegada';
  /** Por qué el Gate la dejó pasar o la frenó. */
  motivo?: string;
  /** La herramienta falló al ejecutarse. */
  fallo?: boolean;
  ms?: number;
}

export interface PanelEvento {
  ts: string;
  /** Qué pasó, en español. */
  evento: string;
  /** A qué (nombre de rutina, texto corto del recordatorio, sitio vigilado). */
  sobre?: string;
  resultado: 'ok' | 'error' | 'blocked';
}

/**
 * Lo que ocurre sin que el dueño pida nada y no es una llamada a herramienta:
 * recordatorios que suenan, rutinas, cambios vigilados y correo ignorado. Solo acciones
 * que se graban ya filtradas por ámbito (el de descarga y objetivo no llevan ámbito: fuera).
 * Lista cerrada: las líneas de uso de herramientas ya salen en las llamadas.
 */
export const EVENTOS_PANEL: Readonly<Record<string, string>> = {
  recordatorio_enviado: 'Recordatorio enviado',
  rutina_ejecutada: 'Rutina ejecutada',
  vigila_cambio: 'Cambio en lo vigilado',
  'correo.ignorado': 'Correo ignorado',
};
export const EVENTOS_LIMITE = 30;

export type PanelActividad =
  | {
      ok: true;
      /** Todo el registro: cuántas llamadas, cuántas frenadas, cuántas fallaron. */
      total: number;
      permitidas: number;
      denegadas: number;
      fallos: number;
      /** Las últimas 24 h (con los filtros aplicados). */
      ultimas24h: { total: number; denegadas: number; fallos: number };
      /** Herramientas más usadas en lo filtrado. */
      herramientas: Array<{ nombre: string; n: number }>;
      /** Cuántas llamadas cumplen el filtro (puede ser más que las que se enseñan). */
      coinciden: number;
      /** Las más recientes primero, hasta `limite`. */
      llamadas: PanelLlamada[];
      limite: number;
      /** Eventos automáticos (recordatorios, rutinas, vigilancias...), más recientes primero. */
      eventos: PanelEvento[];
    }
  | { ok: false; error: string };

export const ACTIVIDAD_LIMITE = 50;
export const ACTIVIDAD_LIMITE_MAX = 200;
const DIA_MS = 24 * 60 * 60 * 1000;

const llamada = (l: CallAuditLine): PanelLlamada => ({
  ts: l.ts,
  herramienta: l.tool,
  veredicto: l.verdict === 'deny' ? 'denegada' : 'permitida',
  ...(l.reason ? { motivo: l.reason.slice(0, 200) } : {}),
  ...(l.isError === true ? { fallo: true } : {}),
  ...(typeof l.ms === 'number' ? { ms: l.ms } : {}),
});

/**
 * Recuento filtrado derivado del agregado incremental (`getLedgerSummary`):
 * total de coincidencias y reparto por herramienta para cualquier filtro de
 * herramienta y/o veredicto, sin releer el ledger.
 */
function cuentasFiltradas(
  vista: LedgerSummaryView,
  filtro: CallAuditFilter,
): { total: number; byTool: Record<string, number> } {
  if (filtro.tool === undefined && filtro.verdict === undefined) {
    return { total: vista.summary.total, byTool: vista.summary.byTool };
  }
  const byTool: Record<string, number> = {};
  let total = 0;
  const tools = filtro.tool !== undefined ? [filtro.tool] : Object.keys(vista.byToolVerdict);
  for (const tool of tools) {
    const slot = vista.byToolVerdict[tool];
    if (!slot) continue;
    const n = filtro.verdict !== undefined ? slot[filtro.verdict] : slot.allow + slot.deny;
    if (n > 0) {
      byTool[tool] = n;
      total += n;
    }
  }
  return { total, byTool };
}

export interface PanelActividadOpts {
  tool?: string;
  verdict?: CallVerdict;
  limit?: number;
  now?: number;
  /** Líneas del registro de acciones (actions.jsonl), de antigua a reciente. */
  acciones?: readonly ActionEntry[];
}

function parametrosActividad(opts: PanelActividadOpts): {
  limite: number;
  desde: number;
  filtro: CallAuditFilter;
} {
  const limite = Math.min(
    Math.max(Math.trunc(opts.limit ?? ACTIVIDAD_LIMITE) || ACTIVIDAD_LIMITE, 1),
    ACTIVIDAD_LIMITE_MAX,
  );
  const desde = (opts.now ?? Date.now()) - DIA_MS;
  const filtro: CallAuditFilter = {
    ...(opts.tool ? { tool: opts.tool } : {}),
    ...(opts.verdict ? { verdict: opts.verdict } : {}),
  };
  return { limite, desde, filtro };
}

function montarPanel(
  vista: LedgerSummaryView,
  recientes: RecentCallAudit,
  filtro: CallAuditFilter,
  limite: number,
  acciones: readonly ActionEntry[] | undefined,
): PanelActividad {
  const resumen = vista.summary;
  const cuentas = cuentasFiltradas(vista, filtro);
  return {
    ok: true,
    total: resumen.total,
    permitidas: resumen.allows,
    denegadas: resumen.denies,
    fallos: resumen.errors,
    ultimas24h: {
      total: recientes.last24h.total,
      denegadas: recientes.last24h.denies,
      fallos: recientes.last24h.errors,
    },
    herramientas: Object.entries(cuentas.byTool)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([nombre, n]) => ({ nombre, n })),
    coinciden: cuentas.total,
    llamadas: recientes.lines.map(llamada),
    limite,
    eventos: (acciones ?? [])
      .filter((a) => Object.hasOwn(EVENTOS_PANEL, a.action))
      .slice(-EVENTOS_LIMITE)
      .reverse()
      .map((a) => ({
        ts: a.ts,
        evento: EVENTOS_PANEL[a.action] as string,
        ...(a.target ? { sobre: a.target.slice(0, 120) } : {}),
        resultado: a.result,
      })),
  };
}

/**
 * Vista de actividad del panel: qué hizo el agente, de más reciente a más antiguo.
 * Solo lectura sobre el registro encadenado de llamadas (audit/calls.ts). No saca
 * los argumentos (el registro solo guarda su hash) ni el id de la llamada. Si la
 * cadena está rota no enseña nada como cierto: dice en qué línea.
 *
 * Rendimiento (#2473): no lee el ledger entero por petición. Los totales salen
 * del agregado incremental y la lista y las últimas 24 h, de la cola.
 *
 * La versión síncrona existe para los tests y para quien la necesite sin
 * `await`; el endpoint `/api/actividad` usa `panelActividadAsync`, que no
 * bloquea el event loop del daemon.
 */
export function panelActividad(
  file: string | undefined,
  opts: PanelActividadOpts = {},
): PanelActividad {
  const { limite, desde, filtro } = parametrosActividad(opts);
  let vista: LedgerSummaryView;
  let recientes: RecentCallAudit;
  try {
    vista = getLedgerSummary(file);
    recientes = readRecentCallAudit(file, filtro, { limit: limite, sinceMs: desde });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  return montarPanel(vista, recientes, filtro, limite, opts.acciones);
}

/** Lo mismo que `panelActividad`, sin bloquear el event loop. La usa `/api/actividad`. */
export async function panelActividadAsync(
  file: string | undefined,
  opts: PanelActividadOpts = {},
): Promise<PanelActividad> {
  const { limite, desde, filtro } = parametrosActividad(opts);
  let vista: LedgerSummaryView;
  let recientes: RecentCallAudit;
  try {
    vista = await getLedgerSummaryAsync(file);
    recientes = await readRecentCallAuditAsync(file, filtro, { limit: limite, sinceMs: desde });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  return montarPanel(vista, recientes, filtro, limite, opts.acciones);
}
