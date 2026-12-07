import type { CallAuditLine, CallVerdict } from '../audit/calls.js';
import type { ActionEntry } from '../audit/log.js';
import {
  type CallAuditFilter,
  filterCallAudit,
  readCallAudit,
  summarizeCallAudit,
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
 * Vista de actividad del panel: qué hizo el agente, de más reciente a más antiguo.
 * Solo lectura sobre el registro encadenado de llamadas (audit/calls.ts). No saca
 * los argumentos (el registro solo guarda su hash) ni el id de la llamada. Si la
 * cadena está rota no enseña nada como cierto: dice en qué línea.
 */
export function panelActividad(
  file: string | undefined,
  opts: {
    tool?: string;
    verdict?: CallVerdict;
    limit?: number;
    now?: number;
    /** Líneas del registro de acciones (actions.jsonl), de antigua a reciente. */
    acciones?: readonly ActionEntry[];
  } = {},
): PanelActividad {
  let todas: CallAuditLine[];
  try {
    todas = readCallAudit(file);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const filtro: CallAuditFilter = {
    ...(opts.tool ? { tool: opts.tool } : {}),
    ...(opts.verdict ? { verdict: opts.verdict } : {}),
  };
  const filtradas = filterCallAudit(todas, filtro);
  const resumen = summarizeCallAudit(todas);
  const limite = Math.min(
    Math.max(Math.trunc(opts.limit ?? ACTIVIDAD_LIMITE) || ACTIVIDAD_LIMITE, 1),
    ACTIVIDAD_LIMITE_MAX,
  );
  const desde = (opts.now ?? Date.now()) - DIA_MS;
  const dia = filtradas.filter((l) => Date.parse(l.ts) >= desde);
  const uso = summarizeCallAudit(filtradas).byTool;
  return {
    ok: true,
    total: resumen.total,
    permitidas: resumen.allows,
    denegadas: resumen.denies,
    fallos: resumen.errors,
    ultimas24h: {
      total: dia.length,
      denegadas: dia.filter((l) => l.verdict === 'deny').length,
      fallos: dia.filter((l) => l.isError === true).length,
    },
    herramientas: Object.entries(uso)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([nombre, n]) => ({ nombre, n })),
    coinciden: filtradas.length,
    llamadas: filtradas.slice(-limite).reverse().map(llamada),
    limite,
    eventos: (opts.acciones ?? [])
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
