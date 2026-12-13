/**
 * Ingesta de lo leído de GerarAI en la memoria de Asistenta.
 *
 * Dos destinos, sin reenvío ciego:
 * - Documentos (`docs.ts`): lo leído por el cliente (tesis, cartera, alertas) se
 *   indexa bajo el ámbito del chat, con `fileId` estable `gerarai:*`, para que
 *   se pueda buscar semanas después con la herramienta `documents`. Releer
 *   actualiza la ficha en vez de duplicarla.
 * - Notas y frentes de trabajo: cada alerta ENTRANTE (la del webhook, ya
 *   entregada al dueño) deja una nota de una línea en el tema `gerarai`, y las
 *   críticas además quedan en el frente de trabajo «Alertas de GerarAI», para
 *   que aparezcan en el contexto del próximo turno en vez de perderse en el
 *   historial del chat. La alerta sigue siendo DATO, nunca una orden.
 *
 * Nada de aquí lanza: una ingesta que falla se registra y se sigue, porque
 * tumbar la entrega de una alerta (o un turno) por no poder guardarla sería
 * peor que perder el apunte.
 */

import { localDay } from '../datecontext.js';
import { log } from '../log.js';
import type { DocMemory } from '../memory/docs.js';
import type { GerarAiAlerta, GerarAiCartera, GerarAiTesis } from './client.js';

/** Una tesis como documento: título, estado y resumen, sin inventar nada. */
export function tesisToMarkdown(t: GerarAiTesis): string {
  const lines = [`# ${t.titulo}`, '', `Fuente: GerarAI (tesis ${t.id}).`];
  if (t.ticker) lines.push(`Ticker: ${t.ticker}.`);
  if (t.estado) lines.push(`Estado: ${t.estado}.`);
  if (t.actualizadaEn) lines.push(`Actualizada: ${t.actualizadaEn}.`);
  if (t.url) lines.push(`Enlace: ${t.url}`);
  if (t.resumen) lines.push('', t.resumen);
  return lines.join('\n');
}

/** La cartera como documento: posiciones con valor y peso, y el total si lo hay. */
export function carteraToMarkdown(c: GerarAiCartera): string {
  const lines = ['# Cartera (GerarAI)', '', 'Fuente: GerarAI.'];
  if (c.actualizadoEn) lines.push(`Actualizada: ${c.actualizadoEn}.`);
  if (c.valorTotalEur !== undefined) lines.push(`Valor total: ${formatEur(c.valorTotalEur)}.`);
  lines.push('');
  if (c.posiciones.length === 0) {
    lines.push('Sin posiciones.');
    return lines.join('\n');
  }
  for (const p of c.posiciones) {
    const bits = [p.ticker];
    if (p.nombre) bits.push(p.nombre);
    if (p.cantidad !== undefined) bits.push(`${p.cantidad} uds.`);
    if (p.valorEur !== undefined) bits.push(formatEur(p.valorEur));
    if (p.pesoPct !== undefined) bits.push(`${p.pesoPct} %`);
    if (p.precioObjetivoEur !== undefined) bits.push(`objetivo ${formatEur(p.precioObjetivoEur)}`);
    lines.push(`- ${bits.join(' · ')}`);
  }
  return lines.join('\n');
}

/** Las alertas recientes como un único documento, las más recientes primero. */
export function alertasToMarkdown(alertas: GerarAiAlerta[]): string {
  const lines = ['# Alertas de GerarAI', '', 'Fuente: GerarAI.'];
  if (alertas.length === 0) {
    lines.push('', 'Sin alertas recientes.');
    return lines.join('\n');
  }
  for (const a of alertas) {
    lines.push('', `## [${a.severidad}] ${a.titulo}`);
    if (a.fecha) lines.push(`Fecha: ${a.fecha}.`);
    if (a.texto) lines.push(a.texto);
    if (a.url) lines.push(`Enlace: ${a.url}`);
  }
  return lines.join('\n');
}

/** Euros en castellano, sin decimales de más: 1234.5 -> «1234,50 €». */
export function formatEur(value: number): string {
  return new Intl.NumberFormat('es-ES', {
    style: 'currency',
    currency: 'EUR',
  }).format(value);
}

export interface GerarAiSyncData {
  tesis?: GerarAiTesis[];
  cartera?: GerarAiCartera;
  alertas?: GerarAiAlerta[];
}

export interface GerarAiSyncResult {
  tesis: number;
  cartera: boolean;
  alertas: number;
}

/**
 * Indexa lo leído en la estantería de documentos del ámbito. Cada tesis es su
 * propia ficha (`gerarai:tesis:<id>`); la cartera y las alertas, una ficha cada
 * una que se actualiza al releer. Devuelve cuántas fichas quedaron guardadas.
 */
export async function syncGerarAiDocs(
  docs: DocMemory,
  scope: string,
  data: GerarAiSyncData,
): Promise<GerarAiSyncResult> {
  const result: GerarAiSyncResult = { tesis: 0, cartera: false, alertas: 0 };
  for (const t of data.tesis ?? []) {
    try {
      const indexed = await docs.index(
        scope,
        {
          fileId: `gerarai:tesis:${t.id}`,
          name: `GerarAI: tesis ${t.titulo}`,
          mimeType: 'text/markdown',
        },
        Buffer.from(tesisToMarkdown(t), 'utf8'),
      );
      if (indexed) result.tesis++;
    } catch (err) {
      log.warn('gerarai sync: no se pudo guardar una tesis', { error: String(err) });
    }
  }
  if (data.cartera) {
    try {
      const indexed = await docs.index(
        scope,
        { fileId: 'gerarai:cartera', name: 'GerarAI: cartera', mimeType: 'text/markdown' },
        Buffer.from(carteraToMarkdown(data.cartera), 'utf8'),
      );
      result.cartera = Boolean(indexed);
    } catch (err) {
      log.warn('gerarai sync: no se pudo guardar la cartera', { error: String(err) });
    }
  }
  if (data.alertas) {
    try {
      const indexed = await docs.index(
        scope,
        { fileId: 'gerarai:alertas', name: 'GerarAI: alertas', mimeType: 'text/markdown' },
        Buffer.from(alertasToMarkdown(data.alertas), 'utf8'),
      );
      if (indexed) result.alertas = data.alertas.length;
    } catch (err) {
      log.warn('gerarai sync: no se pudieron guardar las alertas', { error: String(err) });
    }
  }
  return result;
}

/** Lo mínimo que se necesita para apuntar una alerta: la memoria de notas. */
export interface AlertMemorySink {
  remember(scope: string, text: string, opts: { tema: string }): unknown;
}

/** Lo mínimo para el frente de trabajo: listar, crear y actualizar. */
export interface AlertWorkstreamSink {
  active(
    scope: string,
    limit?: number,
  ): Array<{ id: string; title: string; observations: string | null }>;
  create(scope: string, title: string, goal: string): string;
  update(id: string, fields: { observations?: string | null }): void;
}

export const GERARAI_ALERTS_WORKSTREAM_TITLE = 'Alertas de GerarAI';
const GERARAI_ALERTS_WORKSTREAM_GOAL =
  'Seguir las alertas de inversión de GerarAI y revisarlas con el dueño.';
/** Una nota es una línea: con más, `remember` la rechaza y se pierde el apunte. */
const NOTE_MAX_CHARS = 400;
/** Observaciones del frente: líneas enteras, las nuevas primero. */
const OBSERVATIONS_MAX_CHARS = 4000;

const SEVERITY_LABEL: Record<GerarAiAlerta['severidad'], string> = {
  info: 'info',
  warn: 'aviso',
  critical: 'crítica',
};

/** Una línea por alerta: «GerarAI [crítica]: Título — detalle». Sin saltos. */
export function alertNoteLine(alert: GerarAiAlerta): string {
  const head = `GerarAI [${SEVERITY_LABEL[alert.severidad]}]: ${alert.titulo}`;
  const line = alert.texto ? `${head} — ${alert.texto}` : head;
  return line.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX_CHARS);
}

/**
 * Apunta una alerta ya entregada al dueño. Todas van a la memoria de notas
 * (tema `gerarai`); las críticas además al frente de trabajo, para que el
 * próximo turno las tenga en contexto. Nunca lanza: si no se puede apuntar,
 * se avisa en el log y la entrega ya hecha no se toca.
 */
export function recordIncomingAlert(
  deps: {
    memory: AlertMemorySink;
    workstreams: AlertWorkstreamSink;
    scope: string;
    now?: () => number;
  },
  alert: GerarAiAlerta,
): { noted: boolean; workstream: boolean } {
  const out = { noted: false, workstream: false };
  try {
    deps.memory.remember(deps.scope, alertNoteLine(alert), { tema: 'gerarai' });
    out.noted = true;
  } catch (err) {
    log.warn('gerarai: no se pudo apuntar la alerta en memoria', { error: String(err) });
    return out;
  }
  if (alert.severidad !== 'critical') return out;
  try {
    const day = localDay(new Date(deps.now?.() ?? Date.now()));
    const line = `${day} [crítica] ${alert.titulo}${alert.texto ? ` — ${alert.texto}` : ''}`;
    const existing = deps.workstreams
      .active(deps.scope)
      .find((w) => w.title === GERARAI_ALERTS_WORKSTREAM_TITLE);
    if (!existing) {
      const id = deps.workstreams.create(
        deps.scope,
        GERARAI_ALERTS_WORKSTREAM_TITLE,
        GERARAI_ALERTS_WORKSTREAM_GOAL,
      );
      deps.workstreams.update(id, { observations: line.slice(0, OBSERVATIONS_MAX_CHARS) });
    } else {
      const prev = existing.observations ?? '';
      const kept: string[] = [];
      let size = 0;
      for (const l of [line, ...prev.split('\n')]) {
        if (!l.trim()) continue;
        const next = size + l.length + (kept.length ? 1 : 0);
        if (next > OBSERVATIONS_MAX_CHARS) break;
        kept.push(l);
        size = next;
      }
      deps.workstreams.update(existing.id, { observations: kept.join('\n') });
    }
    out.workstream = true;
  } catch (err) {
    log.warn('gerarai: no se pudo apuntar la alerta en el frente de trabajo', {
      error: String(err),
    });
  }
  return out;
}
