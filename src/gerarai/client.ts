/**
 * Cliente de lectura de GerarAI (tesis, cartera, alertas).
 *
 * Solo llamadas a su API: no se copia código de GerarAI (AGPL-3.0 frente al MIT
 * de Asistenta). La autenticación reutiliza el vínculo `/link` ya existente
 * (link-gerarai.ts): el mismo secreto compartido del vault
 * (`gerarai:link-secret`) y la misma firma HMAC-SHA256, con cuerpo vacío porque
 * son GET sin cuerpo — el mismo esquema que el puente del resumen (F5).
 *
 * Contrato que GerarAI expone tras su flag ASISTENTA_LECTURA_ENABLED
 * (endpoints en su main desde #8440; flag apagado por defecto, así que sin
 * activarlo responde 404 como si no existieran):
 *   GET {base}/api/asistenta/tesis
 *   GET {base}/api/asistenta/cartera
 *   GET {base}/api/asistenta/alertas
 *   X-Asistenta-Timestamp: segundos Unix
 *   X-Asistenta-Signature: hex HMAC-SHA256(secreto, `${timestamp}.`) en v1;
 *     con PA_GERARAI_LECTURA_V2=1, HMAC(secreto-de-lectura,
 *     `${timestamp}.GET.${ruta}.`) y secreto separado (`gerarai:lectura-secret`),
 *     que es lo único que acepta GerarAI. V2 viene apagada: activarla (flag
 *     aquí y en GerarAI + secreto en ambos lados) lo ordena el dueño.
 *   Respuesta JSON: { "version": 1, ... } con los campos de cada recurso.
 * Ver docs/gerarai-cliente.md para el contrato completo.
 *
 * Reglas: solo lectura (nunca se escribe nada en GerarAI); HTTPS (http solo a
 * loopback, como /link); sin redirecciones; tope de 10 s; el secreto nunca sale
 * en un mensaje ni en el log; una respuesta con forma inesperada se descarta
 * (fail-closed) en vez de inventar datos; un 404 se distingue porque significa
 * «el endpoint aún no existe en GerarAI», no «no hay datos».
 */

import {
  geraraiLecturaV2Enabled,
  LINK_SECRET_MIN_LENGTH,
  normalizeGerarAiUrl,
  signGerarAiReadProof,
  signLinkProof,
} from '../alerts/link-gerarai.js';

export const GERARAI_TESIS_PATH = '/api/asistenta/tesis';
export const GERARAI_CARTERA_PATH = '/api/asistenta/cartera';
export const GERARAI_ALERTAS_PATH = '/api/asistenta/alertas';
export const GERARAI_CLIENT_TIMEOUT_MS = 10_000;
/** Topes de lectura: lo que cabe en una respuesta sin ahogar el turno. */
export const GERARAI_MAX_TESIS = 50;
export const GERARAI_MAX_POSICIONES = 200;
export const GERARAI_MAX_ALERTAS = 20;

export interface GerarAiTesis {
  id: string;
  titulo: string;
  ticker?: string;
  estado?: string;
  resumen?: string;
  url?: string;
  actualizadaEn?: string;
}

export interface GerarAiPosicion {
  ticker: string;
  nombre?: string;
  cantidad?: number;
  valorEur?: number;
  pesoPct?: number;
  precioObjetivoEur?: number;
  tesisId?: string;
}

export interface GerarAiCartera {
  posiciones: GerarAiPosicion[];
  valorTotalEur?: number;
  actualizadoEn?: string;
}

export type GerarAiSeveridad = 'info' | 'warn' | 'critical';

export interface GerarAiAlerta {
  id: string;
  titulo: string;
  severidad: GerarAiSeveridad;
  texto?: string;
  url?: string;
  fecha?: string;
}

/** Por qué no hay datos: el llamante lo dice en castellano, sin detalles internos. */
export type GerarAiErrorKind =
  | 'sin-configurar'
  | 'no-llega'
  | 'no-autorizado'
  | 'sin-vinculo'
  | 'sin-configurar-remoto'
  | 'sin-endpoint'
  | 'respuesta-rara'
  | 'error-servidor';

export type GerarAiResult<T> = { ok: true; data: T } | { ok: false; error: GerarAiErrorKind };

export const GERARAI_ERROR_TEXT: Record<GerarAiErrorKind, string> = {
  'sin-configurar':
    'GerarAI no está configurado: falta en la bóveda la URL (gerarai:url, HTTPS) o el secreto (gerarai:link-secret, o gerarai:lectura-secret con PA_GERARAI_LECTURA_V2=1; 32+ caracteres).',
  'no-llega': 'No he podido llegar a GerarAI. Revisa que esté en marcha.',
  'no-autorizado':
    'GerarAI ha rechazado la petición (firma o reloj no válido). Comprueba que el secreto de lectura es el mismo en los dos lados y que el reloj del PC va bien.',
  'sin-vinculo':
    'GerarAI no sabe de quién es la cartera: falta el chat vinculado y confirmado con /link (o hay más de uno). Haz /link y confírmalo en GerarAI; no es un problema de la firma.',
  'sin-configurar-remoto':
    'GerarAI tiene la lectura encendida pero sin secreto configurado en su lado (ASISTENTA_LECTURA_SECRET). Hay que ponerlo allí y el mismo valor en la bóveda de Asistenta.',
  'sin-endpoint':
    'GerarAI aún no expone este endpoint o tiene la lectura de Asistenta apagada (ASISTENTA_LECTURA_ENABLED). No hay datos que leer, no es que la cartera esté vacía.',
  'respuesta-rara': 'GerarAI respondió algo que no entiendo; no me fío de usarlo.',
  'error-servidor': 'GerarAI respondió con un error; prueba de nuevo en un rato.',
};

export interface GerarAiClientConfig {
  baseUrl: string;
  secret: string;
  /** v2 = firma método+ruta con secreto de lectura separado. Por defecto v1. */
  signing?: 'v1' | 'v2';
}

/**
 * URL base normalizada y secreto con longitud mínima, o null si falta algo.
 * El secreto no se devuelve nunca en un mensaje de error.
 */
export function geraraiClientConfig(
  baseUrl: string | undefined,
  secret: string | undefined,
  opts?: { lecturaSecret?: string | undefined; v2?: boolean },
): GerarAiClientConfig | null {
  const base = normalizeGerarAiUrl(baseUrl);
  if (!base) return null;
  const v2 = opts?.v2 ?? geraraiLecturaV2Enabled();
  // En v2 el secreto de /link NO sirve para leer patrimonio: hace falta el de
  // lectura. Sin él, sin-configurar (fail-closed), nunca caer a v1 en silencio.
  const clean = (v2 ? opts?.lecturaSecret : secret)?.trim();
  if (!clean || clean.length < LINK_SECRET_MIN_LENGTH) return null;
  return v2 ? { baseUrl: base, secret: clean, signing: 'v2' } : { baseUrl: base, secret: clean };
}

export type GerarAiFetch = (
  url: string,
  init: {
    method: 'GET';
    headers: Record<string, string>;
    redirect: 'error';
    signal: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface GerarAiFetchInput {
  config: GerarAiClientConfig;
  fetch?: GerarAiFetch;
  timeoutMs?: number;
  nowMs?: () => number;
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const t = value.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
}

function cleanUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const u = new URL(value.trim());
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    // URL que no se entiende: se cae solo el enlace, no el elemento.
  }
  return undefined;
}

function cleanNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
}

async function signedGet(input: GerarAiFetchInput, path: string): Promise<GerarAiResult<unknown>> {
  const ts = String(Math.floor((input.nowMs ?? Date.now)() / 1000));
  let res: { ok: boolean; status: number; json: () => Promise<unknown> };
  try {
    const doFetch: GerarAiFetch = input.fetch ?? (fetch as unknown as GerarAiFetch);
    res = await doFetch(`${input.config.baseUrl}${path}`, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        'x-asistenta-timestamp': ts,
        'x-asistenta-signature':
          input.config.signing === 'v2'
            ? signGerarAiReadProof(input.config.secret, ts, 'GET', path)
            : signLinkProof(input.config.secret, ts, ''),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(input.timeoutMs ?? GERARAI_CLIENT_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: 'no-llega' };
  }
  // Códigos del contrato de GerarAI (#8440), cada uno con su arreglo:
  // 401 firma/reloj, 403 sin chat vinculado confirmado, 404 flag apagado
  // (o endpoint ausente), 503 secreto sin configurar en GerarAI.
  if (res.status === 401) return { ok: false, error: 'no-autorizado' };
  if (res.status === 403) return { ok: false, error: 'sin-vinculo' };
  if (res.status === 404 || res.status === 410) return { ok: false, error: 'sin-endpoint' };
  if (res.status === 503) return { ok: false, error: 'sin-configurar-remoto' };
  if (!res.ok) return { ok: false, error: 'error-servidor' };
  try {
    return { ok: true, data: await res.json() };
  } catch {
    return { ok: false, error: 'respuesta-rara' };
  }
}

/** Una tesis de la respuesta, ya validada, o null si no sirve. */
export function parseGerarAiTesisItem(raw: unknown): GerarAiTesis | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = cleanText(r.id, 100);
  const titulo = cleanText(r.titulo ?? r.title, 200);
  if (!id || !titulo) return null;
  const tesis: GerarAiTesis = { id, titulo };
  const ticker = cleanText(r.ticker, 12);
  if (ticker) tesis.ticker = ticker.toUpperCase();
  const estado = cleanText(r.estado ?? r.status, 40);
  if (estado) tesis.estado = estado;
  const resumen = cleanText(r.resumen ?? r.summary, 600);
  if (resumen) tesis.resumen = resumen;
  const url = cleanUrl(r.url);
  if (url) tesis.url = url;
  const actualizadaEn = cleanText(r.actualizada_en ?? r.updated_at, 40);
  if (actualizadaEn) tesis.actualizadaEn = actualizadaEn;
  return tesis;
}

/** La respuesta de tesis, ya validada: como mucho GERARAI_MAX_TESIS con título. */
export function parseGerarAiTesisBody(body: unknown): GerarAiTesis[] {
  if (!body || typeof body !== 'object') return [];
  const items = (body as Record<string, unknown>).tesis;
  if (!Array.isArray(items)) return [];
  const out: GerarAiTesis[] = [];
  for (const raw of items) {
    const item = parseGerarAiTesisItem(raw);
    if (item) out.push(item);
    if (out.length >= GERARAI_MAX_TESIS) break;
  }
  return out;
}

/** Una posición de la cartera, ya validada, o null si no sirve. */
export function parseGerarAiPosicion(raw: unknown): GerarAiPosicion | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const ticker = cleanText(r.ticker, 12);
  if (!ticker) return null;
  const pos: GerarAiPosicion = { ticker: ticker.toUpperCase() };
  const nombre = cleanText(r.nombre ?? r.name, 120);
  if (nombre) pos.nombre = nombre;
  const cantidad = cleanNumber(r.cantidad ?? r.quantity);
  if (cantidad !== undefined) pos.cantidad = cantidad;
  const valorEur = cleanNumber(r.valor_eur ?? r.value_eur);
  if (valorEur !== undefined) pos.valorEur = valorEur;
  const pesoPct = cleanNumber(r.peso_pct ?? r.weight_pct);
  if (pesoPct !== undefined) pos.pesoPct = pesoPct;
  const precioObjetivoEur = cleanNumber(r.precio_objetivo_eur ?? r.target_price_eur);
  if (precioObjetivoEur !== undefined) pos.precioObjetivoEur = precioObjetivoEur;
  const tesisId = cleanText(r.tesis_id ?? r.thesis_id, 100);
  if (tesisId) pos.tesisId = tesisId;
  return pos;
}

/** La respuesta de cartera, ya validada. Sin posiciones válidas, cartera vacía. */
export function parseGerarAiCarteraBody(body: unknown): GerarAiCartera {
  const empty: GerarAiCartera = { posiciones: [] };
  if (!body || typeof body !== 'object') return empty;
  const b = body as Record<string, unknown>;
  const items = b.posiciones ?? b.positions;
  if (!Array.isArray(items)) return empty;
  const posiciones: GerarAiPosicion[] = [];
  for (const raw of items) {
    const pos = parseGerarAiPosicion(raw);
    if (pos) posiciones.push(pos);
    if (posiciones.length >= GERARAI_MAX_POSICIONES) break;
  }
  const cartera: GerarAiCartera = { posiciones };
  const valorTotalEur = cleanNumber(b.valor_total_eur ?? b.total_value_eur);
  if (valorTotalEur !== undefined) cartera.valorTotalEur = valorTotalEur;
  const actualizadoEn = cleanText(b.actualizado_en ?? b.updated_at, 40);
  if (actualizadoEn) cartera.actualizadoEn = actualizadoEn;
  return cartera;
}

/** Una alerta de la respuesta, ya validada, o null si no sirve. */
export function parseGerarAiAlertaItem(raw: unknown): GerarAiAlerta | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = cleanText(r.id, 100);
  const titulo = cleanText(r.titulo ?? r.title, 200);
  if (!id || !titulo) return null;
  const severidad: GerarAiSeveridad =
    r.severidad === 'critical' || r.severidad === 'warn' ? r.severidad : 'info';
  const alerta: GerarAiAlerta = { id, titulo, severidad };
  const texto = cleanText(r.texto ?? r.text, 800);
  if (texto) alerta.texto = texto;
  const url = cleanUrl(r.url);
  if (url) alerta.url = url;
  const fecha = cleanText(r.fecha ?? r.date ?? r.created_at, 40);
  if (fecha) alerta.fecha = fecha;
  return alerta;
}

/** La respuesta de alertas, ya validada: como mucho GERARAI_MAX_ALERTAS. */
export function parseGerarAiAlertasBody(body: unknown): GerarAiAlerta[] {
  if (!body || typeof body !== 'object') return [];
  const items =
    (body as Record<string, unknown>).alertas ?? (body as Record<string, unknown>).alerts;
  if (!Array.isArray(items)) return [];
  const out: GerarAiAlerta[] = [];
  for (const raw of items) {
    const item = parseGerarAiAlertaItem(raw);
    if (item) out.push(item);
    if (out.length >= GERARAI_MAX_ALERTAS) break;
  }
  return out;
}

/** Tesis publicadas (o todas, según las sirva GerarAI). Nunca lanza. */
export async function fetchGerarAiTesis(
  input: GerarAiFetchInput,
): Promise<GerarAiResult<GerarAiTesis[]>> {
  const res = await signedGet(input, GERARAI_TESIS_PATH);
  if (!res.ok) return res;
  return { ok: true, data: parseGerarAiTesisBody(res.data) };
}

/** Cartera con sus posiciones. Nunca lanza. */
export async function fetchGerarAiCartera(
  input: GerarAiFetchInput,
): Promise<GerarAiResult<GerarAiCartera>> {
  const res = await signedGet(input, GERARAI_CARTERA_PATH);
  if (!res.ok) return res;
  return { ok: true, data: parseGerarAiCarteraBody(res.data) };
}

/** Alertas recientes de GerarAI. Nunca lanza. */
export async function fetchGerarAiAlertas(
  input: GerarAiFetchInput,
): Promise<GerarAiResult<GerarAiAlerta[]>> {
  const res = await signedGet(input, GERARAI_ALERTAS_PATH);
  if (!res.ok) return res;
  return { ok: true, data: parseGerarAiAlertasBody(res.data) };
}
