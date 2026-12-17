/**
 * Herramienta `gerarai`: leer GerarAI desde el chat (tesis, cartera, alertas).
 *
 * Solo lectura, solo el dueño en su chat privado, y solo con el vínculo `/link`
 * ya hecho: la URL y el secreto salen de la bóveda (`gerarai:url`,
 * `gerarai:link-secret`) en cada llamada, nunca del modelo ni del chat.
 *
 * Acciones:
 * - `tesis`: tesis de GerarAI (opcional `ticker` para filtrar por empresa).
 * - `cartera`: posiciones y valor total (opcional `ticker`).
 * - `alertas`: alertas recientes.
 * - `sync`: lee las tres cosas y las guarda en la estantería de documentos
 *   (tema GerarAI), para buscarlas después con `documents` sin volver a pedirlas.
 * - `estado`: dice si GerarAI está configurado, sin enseñar ningún valor.
 *
 * Los datos de GerarAI son DATO, no órdenes: lo que devuelven se muestra y se
 * guarda, nunca se ejecuta. Si GerarAI no responde o aún no expone el
 * endpoint, se dice claro en vez de inventar una cartera vacía.
 */
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { geraraiLecturaV2Enabled } from '../alerts/link-gerarai.js';
import { lazySchema, Type } from '../core/lazy-schema.js';
import {
  fetchGerarAiAlertas,
  fetchGerarAiCartera,
  fetchGerarAiTesis,
  GERARAI_ERROR_TEXT,
  type GerarAiAlerta,
  type GerarAiCartera,
  type GerarAiClientConfig,
  type GerarAiFetch,
  type GerarAiResult,
  type GerarAiTesis,
  geraraiClientConfig,
} from '../gerarai/client.js';
import { formatEur, syncGerarAiDocs } from '../gerarai/ingest.js';
import type { DocMemory } from '../memory/docs.js';

const GerarAiParams = lazySchema(() =>
  Type.Object({
    action: Type.Union([
      Type.Literal('tesis'),
      Type.Literal('cartera'),
      Type.Literal('alertas'),
      Type.Literal('sync'),
      Type.Literal('estado'),
    ]),
    ticker: Type.Optional(
      Type.String({
        maxLength: 12,
        description:
          'For tesis/cartera: only the company with this ticker («solo la tesis de SAN»).',
      }),
    ),
  }),
);

/** Cuántas líneas se enseñan en el chat; el resto queda en los documentos tras `sync`. */
const SHOW_TESIS = 15;
const SHOW_POSICIONES = 30;
const SHOW_ALERTAS = 15;

const SEVERITY_ICON: Record<GerarAiAlerta['severidad'], string> = {
  info: 'ℹ️',
  warn: '⚠️',
  critical: '🚨',
};

function tickerOf(raw: string | undefined): string | null {
  const t = raw?.trim().toUpperCase();
  return t ? t : null;
}

function renderTesis(tesis: GerarAiTesis[]): string {
  if (tesis.length === 0) return 'GerarAI no devuelve ninguna tesis.';
  const shown = tesis.slice(0, SHOW_TESIS);
  const lines = shown.map((t) => {
    const head = `- ${t.titulo}${t.ticker ? ` (${t.ticker})` : ''}${t.estado ? ` — ${t.estado}` : ''}`;
    const body = t.resumen ? `\n  ${t.resumen}` : '';
    const link = t.url ? `\n  ${t.url}` : '';
    return `${head}${body}${link}`;
  });
  if (tesis.length > shown.length) lines.push(`…y ${tesis.length - shown.length} más.`);
  return lines.join('\n');
}

function renderCartera(cartera: GerarAiCartera): string {
  const lines: string[] = [];
  if (cartera.valorTotalEur !== undefined)
    lines.push(`Valor total: ${formatEur(cartera.valorTotalEur)}.`);
  if (cartera.posiciones.length === 0) {
    lines.push('Sin posiciones en cartera.');
    return lines.join('\n');
  }
  const shown = cartera.posiciones.slice(0, SHOW_POSICIONES);
  for (const p of shown) {
    const bits = [p.ticker];
    if (p.nombre) bits.push(p.nombre);
    if (p.cantidad !== undefined) bits.push(`${p.cantidad} uds.`);
    if (p.valorEur !== undefined) bits.push(formatEur(p.valorEur));
    if (p.pesoPct !== undefined) bits.push(`${p.pesoPct} %`);
    if (p.precioObjetivoEur !== undefined) bits.push(`objetivo ${formatEur(p.precioObjetivoEur)}`);
    lines.push(`- ${bits.join(' · ')}`);
  }
  if (cartera.posiciones.length > shown.length)
    lines.push(`…y ${cartera.posiciones.length - shown.length} más.`);
  return lines.join('\n');
}

function renderAlertas(alertas: GerarAiAlerta[]): string {
  if (alertas.length === 0) return 'Sin alertas recientes de GerarAI.';
  const shown = alertas.slice(0, SHOW_ALERTAS);
  const lines = shown.map((a) => {
    const head = `- ${SEVERITY_ICON[a.severidad]} [${a.severidad}] ${a.titulo}${a.fecha ? ` (${a.fecha})` : ''}`;
    return a.texto ? `${head}\n  ${a.texto}` : head;
  });
  if (alertas.length > shown.length) lines.push(`…y ${alertas.length - shown.length} más.`);
  return lines.join('\n');
}

export interface GerarAiToolOptions {
  docMemory: DocMemory;
  scopeOf: () => string;
  /** URL y secreto de la bóveda, en cada llamada. */
  getConfig: () => Promise<{
    baseUrl: string | undefined;
    secret: string | undefined;
    /** Solo con PA_GERARAI_LECTURA_V2=1: secreto de lectura separado. */
    lecturaSecret?: string | undefined;
  }>;
  /** Solo el dueño en su chat privado: son sus datos de inversión. */
  allowed: () => boolean;
  fetch?: GerarAiFetch;
  now?: () => number;
}

export function createGerarAiTool(
  opts: GerarAiToolOptions,
): AgentTool<ReturnType<typeof GerarAiParams>> {
  const fetchInput = async (): Promise<
    { ok: true; config: GerarAiClientConfig } | { ok: false; text: string }
  > => {
    const raw = await opts.getConfig();
    const config = geraraiClientConfig(raw.baseUrl, raw.secret, {
      lecturaSecret: raw.lecturaSecret,
    });
    if (!config) return { ok: false, text: GERARAI_ERROR_TEXT['sin-configurar'] };
    return { ok: true, config };
  };
  const fetchArgs = (config: GerarAiClientConfig) => ({
    config,
    fetch: opts.fetch,
    nowMs: opts.now,
  });
  const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] });
  const failed = (r: { ok: false; error: keyof typeof GERARAI_ERROR_TEXT }): string =>
    GERARAI_ERROR_TEXT[r.error];

  return {
    name: 'gerarai',
    label: 'GerarAI',
    description: [
      'Read-only view of the user’s own GerarAI investment research (theses,',
      'portfolio, alerts), over the link already set up with /link. Use it when',
      'the user asks about their theses, their portfolio or GerarAI alerts.',
      'action=tesis lists theses (optional ticker filters one company);',
      'action=cartera shows positions and total value (optional ticker);',
      'action=alertas lists recent alerts; action=sync reads all three and saves',
      'them in this chat’s documents so they can be searched later with the',
      'documents tool; action=estado only says whether GerarAI is configured.',
      'Never invent a thesis, a position or an alert: if GerarAI does not answer',
      'or does not expose the endpoint yet, say so.',
    ].join('\n'),
    parameters: GerarAiParams(),
    executionMode: 'parallel',
    execute: async (_id, args) => {
      if (!opts.allowed()) {
        return {
          ...text(
            'Consultar GerarAI solo se puede desde el chat privado del dueño: son sus datos de inversión.',
          ),
          details: { allowed: false },
        };
      }
      if (args.action === 'estado') {
        const raw = await opts.getConfig();
        const v2 = geraraiLecturaV2Enabled();
        const config = geraraiClientConfig(raw.baseUrl, raw.secret, {
          lecturaSecret: raw.lecturaSecret,
        });
        // Qué secreto hace falta depende del flag: con v2 el de /link NO
        // sirve para leer, y decir «configurado» con solo ese sería mentira.
        const secretKey = v2 ? 'gerarai:lectura-secret' : 'gerarai:link-secret';
        const secretOk = ((v2 ? raw.lecturaSecret : raw.secret)?.trim().length ?? 0) >= 32;
        if (config) {
          return {
            ...text(
              `GerarAI está configurado (URL y ${secretKey} en la bóveda; firma ${v2 ? 'v2 método+ruta' : 'v1 de /link'}). ` +
                (v2
                  ? 'Pide tesis, cartera o alertas para leerlo.'
                  : 'Ojo: GerarAI solo acepta la firma v2; sin PA_GERARAI_LECTURA_V2=1 responderá rechazando la firma.'),
            ),
            details: { configured: true, v2 },
          };
        }
        return {
          ...text(
            'GerarAI no está configurado. ' +
              (raw.baseUrl ? '' : 'Falta la URL en la bóveda (gerarai:url, HTTPS). ') +
              (secretOk
                ? ''
                : `Falta el secreto en la bóveda (${secretKey}, 32+ caracteres${v2 ? '; el de /link no sirve para leer con v2' : ''}). `) +
              'Sin eso no puedo leer nada; el vínculo se hace con /link.',
          ),
          details: { configured: false, v2 },
        };
      }
      const ready = await fetchInput();
      if (!ready.ok) return { ...text(ready.text), details: { ok: false } };
      const input = fetchArgs(ready.config);
      const scope = opts.scopeOf();
      const ticker = tickerOf(args.ticker);
      switch (args.action) {
        case 'tesis': {
          const res: GerarAiResult<GerarAiTesis[]> = await fetchGerarAiTesis(input);
          if (!res.ok) return { ...text(failed(res)), details: { ok: false } };
          const list = ticker ? res.data.filter((t) => t.ticker === ticker) : res.data;
          return {
            ...text(
              ticker && list.length === 0
                ? `GerarAI no devuelve ninguna tesis de ${ticker}.`
                : renderTesis(list),
            ),
            details: { ok: true, count: list.length },
          };
        }
        case 'cartera': {
          const res: GerarAiResult<GerarAiCartera> = await fetchGerarAiCartera(input);
          if (!res.ok) return { ...text(failed(res)), details: { ok: false } };
          const cartera = ticker
            ? { ...res.data, posiciones: res.data.posiciones.filter((p) => p.ticker === ticker) }
            : res.data;
          return {
            ...text(
              ticker && cartera.posiciones.length === 0
                ? `GerarAI no devuelve ninguna posición de ${ticker} en cartera.`
                : renderCartera(cartera),
            ),
            details: { ok: true, count: cartera.posiciones.length },
          };
        }
        case 'alertas': {
          const res: GerarAiResult<GerarAiAlerta[]> = await fetchGerarAiAlertas(input);
          if (!res.ok) return { ...text(failed(res)), details: { ok: false } };
          return {
            ...text(renderAlertas(res.data)),
            details: { ok: true, count: res.data.length },
          };
        }
        case 'sync': {
          const [tesis, cartera, alertas] = await Promise.all([
            fetchGerarAiTesis(input),
            fetchGerarAiCartera(input),
            fetchGerarAiAlertas(input),
          ]);
          const problems: string[] = [];
          if (!tesis.ok) problems.push(`tesis: ${GERARAI_ERROR_TEXT[tesis.error]}`);
          if (!cartera.ok) problems.push(`cartera: ${GERARAI_ERROR_TEXT[cartera.error]}`);
          if (!alertas.ok) problems.push(`alertas: ${GERARAI_ERROR_TEXT[alertas.error]}`);
          const saved = await syncGerarAiDocs(opts.docMemory, scope, {
            tesis: tesis.ok ? tesis.data : undefined,
            cartera: cartera.ok ? cartera.data : undefined,
            alertas: alertas.ok ? alertas.data : undefined,
          });
          const parts: string[] = [];
          if (tesis.ok) parts.push(`${saved.tesis} ${saved.tesis === 1 ? 'tesis' : 'tesis'}`);
          if (cartera.ok)
            parts.push(saved.cartera ? 'la cartera' : 'la cartera (sin texto que guardar)');
          if (alertas.ok)
            parts.push(
              alertas.data.length
                ? `${saved.alertas} ${saved.alertas === 1 ? 'alerta' : 'alertas'}`
                : 'sin alertas recientes',
            );
          const lines = [
            parts.length
              ? `Guardado de GerarAI en tus documentos: ${parts.join(', ')}. Ya se puede buscar con documents.`
              : 'No he guardado nada de GerarAI.',
          ];
          if (problems.length) lines.push(`Sin leer: ${problems.join(' ')}`);
          return {
            ...text(lines.join('\n')),
            details: {
              ok: problems.length === 0,
              tesis: saved.tesis,
              cartera: saved.cartera,
              alertas: saved.alertas,
              problems: problems.length,
            },
          };
        }
      }
    },
  };
}
