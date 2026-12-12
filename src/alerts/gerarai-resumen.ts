/**
 * Puente de solo lectura Asistenta → GerarAI para el resumen de la mañana (fase 1).
 *
 * GerarAI es el Research OS de Nico (sus tesis de inversión); Asistenta es su
 * agente diario. El único puente hoy es `/link` (link-gerarai.ts: vincular el
 * chat). Esta fase añade «tus tesis con novedad / alertas de GerarAI» al
 * briefing, APAGADA por defecto.
 *
 * Contrato (en el main de GerarAI desde #8440, tras su flag
 * ASISTENTA_LECTURA_ENABLED, apagado por defecto):
 *   GET {base}/api/asistenta/resumen
 *   X-Asistenta-Timestamp: segundos Unix
 *   X-Asistenta-Signature: con PA_GERARAI_LECTURA_V2=1, hex
 *     HMAC-SHA256(secreto-de-resumen, `${timestamp}.GET./api/asistenta/resumen.`)
 *     — es lo único que acepta GerarAI (ventana ±120 s, secreto propio
 *     ASISTENTA_RESUMEN_SECRET). Sin el flag aquí se firma v1
 *     (`${timestamp}.`) y GerarAI responderá 401: la activación es en los
 *     dos lados a la vez, por orden del dueño.
 *   Respuesta JSON: { "version": 1, "items": [
 *     { "title": "Tesis X", "kind": "alerta" | "novedad",
 *       "note": "línea corta", "ticker": "ACME", "url": "https://…" } ] }
 *   Solo se devuelven tesis CON novedad o alertas; el resto no sale.
 *
 * Reglas: solo lectura (nunca se envía contenido de GerarAI a terceros ni se
 * escribe nada allí); secreto HMAC NUEVO en el vault (`gerarai:resumen-secret`,
 * distinto del de /link) y nunca en el log; HTTPS (http solo a loopback); sin
 * redirecciones; tope de 10 s; si GerarAI cae, responde raro o falta la
 * configuración, la sección se omite y el briefing sale igual — nunca lo tumba.
 *
 * Licencia (AGPL-3.0 GerarAI / MIT asistenta): el puente es LLAMADA API +
 * reimplementación propia. No se copia código de GerarAI: la firma HMAC y la
 * validación de URL se reutilizan de link-gerarai.ts, que ya es de este repo.
 *
 * Modo `mock` (PA_GERARAI_RESUMEN=mock): devuelve dos tesis de ejemplo
 * marcadas como demo, para ver la sección sin GerarAI. Nunca son datos reales.
 */

import {
  geraraiLecturaV2Enabled,
  LINK_SECRET_MIN_LENGTH,
  normalizeGerarAiUrl,
  signGerarAiReadProof,
  signLinkProof,
} from './link-gerarai.js';

export const GERARAI_RESUMEN_PATH = '/api/asistenta/resumen';
export const GERARAI_RESUMEN_TIMEOUT_MS = 10_000;
export const GERARAI_RESUMEN_MAX_ITEMS = 5;
/** Clave del vault con el secreto HMAC de este puente (nuevo; no es el de /link). */
export const GERARAI_RESUMEN_SECRET_KEY = 'gerarai:resumen-secret';

export type GerarAiResumenKind = 'alerta' | 'novedad';

export interface GerarAiResumenItem {
  title: string;
  kind: GerarAiResumenKind;
  note?: string;
  ticker?: string;
  url?: string;
  /** Solo en el mock: la línea sale marcada como [demo]. */
  demo?: boolean;
}

export type GerarAiResumenMode = 'on' | 'mock';

export interface GerarAiResumenConfig {
  mode: GerarAiResumenMode;
  /** URL base normalizada, o null si no es válida (en modo mock no hace falta). */
  baseUrl: string | null;
}

const ON = new Set(['1', 'si', 'true', 'yes', 'on', 'activado', 'activo']);

/**
 * Lee PA_GERARAI_RESUMEN / PA_GERARAI_URL. Apagado por defecto: sin valor, con
 * un valor que no se entiende o vacío, null (nada que hacer). `mock` no necesita
 * URL; `on` con URL inválida devuelve baseUrl null y el llamante lo dice.
 */
export function geraraiResumenConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): GerarAiResumenConfig | null {
  const raw = (env.PA_GERARAI_RESUMEN ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
  if (raw === 'mock') return { mode: 'mock', baseUrl: normalizeGerarAiUrl(env.PA_GERARAI_URL) };
  if (!ON.has(raw)) return null;
  return { mode: 'on', baseUrl: normalizeGerarAiUrl(env.PA_GERARAI_URL) };
}

/** Dos tesis de ejemplo, marcadas como demo: para ver la sección sin GerarAI. */
export function mockGerarAiResumen(): GerarAiResumenItem[] {
  return [
    {
      title: 'Tesis de ejemplo: cartera diversificada',
      kind: 'novedad',
      note: 'Nueva nota de investigación (datos de ejemplo)',
      demo: true,
    },
    {
      title: 'Alerta de ejemplo: tesis con el precio objetivo alcanzado',
      kind: 'alerta',
      note: 'Revisa la tesis (datos de ejemplo)',
      demo: true,
    },
  ];
}

export type GerarAiResumenFetch = (
  url: string,
  init: {
    method: 'GET';
    headers: Record<string, string>;
    redirect: 'error';
    signal: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface FetchGerarAiResumenInput {
  baseUrl: string;
  /** Secreto HMAC del vault; nunca se registra ni se devuelve. */
  secret: string;
  fetch?: GerarAiResumenFetch;
  timeoutMs?: number;
  nowMs?: () => number;
  warn?: (msg: string, meta?: Record<string, unknown>) => void;
  /** Firma v2 método+ruta (por defecto, PA_GERARAI_LECTURA_V2; apagada). */
  v2?: boolean;
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const t = value.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
}

/** Un elemento de la respuesta, ya validado, o null si no sirve. */
export function parseGerarAiResumenItem(raw: unknown): GerarAiResumenItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const title = cleanText(r.title, 140);
  if (!title) return null;
  const kind: GerarAiResumenKind = r.kind === 'alerta' ? 'alerta' : 'novedad';
  const item: GerarAiResumenItem = { title, kind };
  const note = cleanText(r.note, 160);
  if (note) item.note = note;
  const ticker = cleanText(r.ticker, 12);
  if (ticker) item.ticker = ticker;
  if (typeof r.url === 'string') {
    try {
      const u = new URL(r.url.trim());
      if (u.protocol === 'https:' || u.protocol === 'http:') item.url = u.toString();
    } catch {
      // URL que no se entiende: se cae solo el enlace, no el elemento.
    }
  }
  return item;
}

/** La respuesta entera, ya validada: como mucho 5 elementos con título. */
export function parseGerarAiResumenBody(body: unknown): GerarAiResumenItem[] {
  if (!body || typeof body !== 'object') return [];
  const items = (body as Record<string, unknown>).items;
  if (!Array.isArray(items)) return [];
  const out: GerarAiResumenItem[] = [];
  for (const raw of items) {
    const item = parseGerarAiResumenItem(raw);
    if (item) out.push(item);
    if (out.length >= GERARAI_RESUMEN_MAX_ITEMS) break;
  }
  return out;
}

/**
 * Pide el resumen a GerarAI. Nunca lanza: cualquier fallo (sin URL o secreto,
 * red, HTTP no-2xx, JSON raro, timeout) devuelve [] y avisa por `warn`, para
 * que el briefing omita la sección y salga igual. El secreto no sale en ningún
 * mensaje.
 */
export async function fetchGerarAiResumen(
  input: FetchGerarAiResumenInput,
): Promise<GerarAiResumenItem[]> {
  const warn = input.warn ?? (() => {});
  const base = normalizeGerarAiUrl(input.baseUrl);
  const secret = input.secret?.trim();
  if (!base || !secret || secret.length < LINK_SECRET_MIN_LENGTH) {
    warn(
      'briefing: GerarAI sin configurar (PA_GERARAI_URL y gerarai:resumen-secret en el vault)',
      {},
    );
    return [];
  }
  const ts = String(Math.floor((input.nowMs ?? Date.now)() / 1000));
  let res: { ok: boolean; status: number; json: () => Promise<unknown> };
  try {
    const doFetch: GerarAiResumenFetch = input.fetch ?? (fetch as unknown as GerarAiResumenFetch);
    res = await doFetch(`${base}${GERARAI_RESUMEN_PATH}`, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        'x-asistenta-timestamp': ts,
        'x-asistenta-signature':
          (input.v2 ?? geraraiLecturaV2Enabled())
            ? signGerarAiReadProof(secret, ts, 'GET', GERARAI_RESUMEN_PATH)
            : signLinkProof(secret, ts, ''),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(input.timeoutMs ?? GERARAI_RESUMEN_TIMEOUT_MS),
    });
  } catch {
    warn('briefing: no se pudo llegar a GerarAI, se omite su sección', {});
    return [];
  }
  if (!res.ok) {
    // El estado dice qué falta, sin enseñar ningún secreto: 404 flag apagado
    // en GerarAI, 401 firma v1/secreto distinto, 403 sin chat vinculado
    // confirmado, 503 secreto de resumen sin configurar en GerarAI.
    const causa =
      res.status === 404
        ? 'lectura apagada en GerarAI (ASISTENTA_LECTURA_ENABLED) o endpoint ausente'
        : res.status === 401
          ? 'firma rechazada (¿PA_GERARAI_LECTURA_V2=1 y el mismo secreto en los dos lados?)'
          : res.status === 403
            ? 'sin chat vinculado confirmado con /link en GerarAI'
            : res.status === 503
              ? 'secreto de resumen sin configurar en GerarAI (ASISTENTA_RESUMEN_SECRET)'
              : 'error de GerarAI';
    warn(`briefing: GerarAI respondió ${res.status} (${causa}), se omite su sección`, {
      status: res.status,
    });
    return [];
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    warn('briefing: GerarAI respondió algo que no es JSON, se omite su sección', {});
    return [];
  }
  const items = parseGerarAiResumenBody(body);
  if (items.length === 0 && Array.isArray((body as Record<string, unknown>)?.items)) {
    warn('briefing: GerarAI no devolvió tesis con novedad', {});
  }
  return items;
}
