/**
 * Puente autenticado entre Orbit y el panel local de Asistenta.
 *
 * Habla en loopback (`127.0.0.1`) directamente con `node-http.ts` sin seguir
 * redirecciones ni pasar por proxies de entorno, y usa el mismo modelo de
 * sesión revocable que `tareas.ts`: si el token guardado cambia, desaparece o
 * el panel devuelve 401/403, la sesión queda revocada permanentemente para
 * esta instancia de Orbit.
 */
import type { IncomingMessage } from 'node:http';
import { request } from '../node-http.js';
import { panelStartPlan } from '../panel-doctor.js';
import { readPanelToken } from '../panel-token.js';
import { paths } from '../paths.js';
import { canvasDePanel, type OrbitPanel } from './core.js';

export interface OrbitAprobacionPendiente {
  id: string;
  tool?: string;
  summary?: string;
  reason?: string;
  onceOnly?: boolean;
}

export interface OrbitEstadoAsistente {
  conectado: boolean;
  model?: string;
  provider?: string;
  threads?: number;
  uptimeSeconds?: number;
  nextUp?: unknown;
  aprobaciones: OrbitAprobacionPendiente[];
  canvas?: unknown;
}

export type OrbitChatResultado =
  | {
      ok: true;
      text: string;
      images?: string[];
      files?: Array<{ name: string; url: string }>;
      outage?: boolean;
    }
  | { ok: false; status: number; error: string };

export type OrbitVozResultado =
  | {
      ok: true;
      oido?: string;
      text: string;
      audio?: { data: string; mimeType?: string; mime?: string };
      images?: string[];
      files?: Array<{ name: string; url: string }>;
    }
  | { ok: false; status: number; error: string };

export interface OrbitAsistenteBridge {
  chat: (texto: string, signal?: AbortSignal) => Promise<OrbitChatResultado>;
  chatStream?: (
    texto: string,
    onDelta: (delta: string) => void,
    signal?: AbortSignal,
  ) => Promise<OrbitChatResultado>;
  voz: (audio: Buffer, mime: string, signal?: AbortSignal) => Promise<OrbitVozResultado>;
  estado: (signal?: AbortSignal) => Promise<OrbitEstadoAsistente>;
  aprobar: (
    id: string,
    decision: 'once' | 'session' | 'always' | 'deny',
    signal?: AbortSignal,
  ) => Promise<{ ok: boolean; status: number; error?: string }>;
  canvasAccion: (
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<{ ok: boolean; status: number; data?: unknown; error?: string }>;
}

const IMAGEN_DATA_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;
const ARCHIVO_DATA_RE =
  /^data:(?:application\/pdf|application\/epub\+zip|application\/json|application\/octet-stream|text\/plain|text\/csv|video\/mp4|audio\/ogg|audio\/mpeg|image\/png|image\/jpeg);base64,[A-Za-z0-9+/=]*$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: se rechazan nombres con caracteres de control
const NOMBRE_ARCHIVO_PROHIBIDO_RE = /[\\/\u0000-\u001f"<>]/;

const MAX_CHAT_BYTES = 16 * 1024 * 1024;
const MAX_VOZ_BYTES = 24 * 1024 * 1024;
const MAX_META_BYTES = 256 * 1024;

function esRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function filtrarImagenes(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const imgs = raw
    .filter((u): u is string => typeof u === 'string' && IMAGEN_DATA_RE.test(u))
    .slice(0, 4);
  return imgs.length > 0 ? imgs : undefined;
}

export function filtrarArchivos(raw: unknown): Array<{ name: string; url: string }> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const files = raw
    .filter(
      (f): f is { name: string; url: string } =>
        esRecord(f) &&
        typeof f.name === 'string' &&
        f.name.length > 0 &&
        f.name.length <= 120 &&
        !NOMBRE_ARCHIVO_PROHIBIDO_RE.test(f.name) &&
        typeof f.url === 'string' &&
        ARCHIVO_DATA_RE.test(f.url),
    )
    .slice(0, 4)
    .map((f) => ({ name: f.name, url: f.url }));
  return files.length > 0 ? files : undefined;
}

function extraerErrorJson(datos: unknown, fallback: string): string {
  if (esRecord(datos) && typeof datos.error === 'string' && datos.error.trim()) {
    return datos.error.trim();
  }
  return fallback;
}

function sanitizarMensaje(mensaje: string, token: string): string {
  if (!token) return mensaje;
  return mensaje.split(token).join('[oculto]');
}

interface RespuestaPanel {
  ok: boolean;
  status: number;
  datos: unknown;
  error?: string;
}

async function enviarPanel(opts: {
  port: number;
  token: string;
  sesion: AbortController;
  vigente: () => boolean;
  method: 'GET' | 'POST';
  path: string;
  timeoutMs: number;
  maxBytes: number;
  body?: Buffer | string;
  contentType?: string;
  signal?: AbortSignal;
}): Promise<RespuestaPanel> {
  if (!opts.vigente()) {
    return {
      ok: false,
      status: 401,
      datos: null,
      error: 'Sesión de Asistenta no disponible o revocada.',
    };
  }
  const tope = AbortSignal.timeout(opts.timeoutMs);
  const corte = AbortSignal.any([opts.sesion.signal, tope, ...(opts.signal ? [opts.signal] : [])]);
  let respuesta: IncomingMessage;
  try {
    respuesta = await new Promise<IncomingMessage>((resolve, reject) => {
      const headers: Record<string, string | number> = {
        authorization: `Bearer ${opts.token}`,
        accept: 'application/json',
      };
      if (opts.contentType) headers['content-type'] = opts.contentType;
      if (opts.body !== undefined) {
        headers['content-length'] =
          typeof opts.body === 'string' ? Buffer.byteLength(opts.body) : opts.body.length;
      }
      const req = request(
        {
          hostname: '127.0.0.1',
          port: opts.port,
          method: opts.method,
          path: opts.path,
          agent: false,
          signal: corte,
          headers,
        },
        resolve,
      );
      req.once('error', reject);
      req.end(opts.body);
    });
  } catch (err) {
    const raw = err instanceof Error ? err.message : 'Sin conexión con Asistenta.';
    return {
      ok: false,
      status: 503,
      datos: null,
      error: sanitizarMensaje(raw, opts.token),
    };
  }

  const status = respuesta.statusCode ?? 0;
  if (status === 401 || status === 403) {
    respuesta.destroy();
    opts.sesion.abort();
    return {
      ok: false,
      status,
      datos: null,
      error: 'El panel rechazó la credencial de esta sesión.',
    };
  }
  // No seguir redirecciones ni aceptar respuestas fuera del panel JSON.
  if (status >= 300 && status < 400) {
    respuesta.destroy();
    return {
      ok: false,
      status,
      datos: null,
      error: 'El panel devolvió una redirección no permitida.',
    };
  }

  const trozos: Buffer[] = [];
  let recibidos = 0;
  try {
    for await (const trozo of respuesta) {
      recibidos += trozo.length;
      if (recibidos > opts.maxBytes) {
        respuesta.destroy();
        return {
          ok: false,
          status: 502,
          datos: null,
          error: 'La respuesta del panel supera el límite permitido.',
        };
      }
      trozos.push(trozo);
    }
    corte.throwIfAborted();
  } catch {
    return {
      ok: false,
      status: 504,
      datos: null,
      error: 'La petición a Asistenta se interrumpió o caducó.',
    };
  }

  if (!opts.vigente()) {
    return {
      ok: false,
      status: 401,
      datos: null,
      error: 'Sesión de Asistenta revocada durante la consulta.',
    };
  }

  const texto = Buffer.concat(trozos).toString('utf8');
  let datos: unknown = null;
  if (texto.trim()) {
    try {
      datos = JSON.parse(texto);
    } catch {
      return {
        ok: false,
        status: status >= 400 ? status : 502,
        datos: null,
        error: 'El panel devolvió una respuesta ilegible.',
      };
    }
  }
  if (status < 200 || status >= 300) {
    return {
      ok: false,
      status,
      datos,
      error: sanitizarMensaje(extraerErrorJson(datos, `El panel respondió ${status}.`), opts.token),
    };
  }
  return { ok: true, status, datos };
}

function resumenHablado(texto: string): string {
  const plano = texto
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:#{1,6}\s*|[-*•]\s+)/, '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/[*`#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plano) return 'Respuesta lista.';
  const oraciones = plano.match(/[^.!?…]+[.!?…]?/g) ?? [plano];
  let salida = '';
  for (const oracion of oraciones.slice(0, 2)) {
    const candidata = salida ? `${salida} ${oracion.trim()}` : oracion.trim();
    if (candidata.length > 260) {
      if (!salida) return `${candidata.slice(0, 259).trimEnd()}…`;
      break;
    }
    salida = candidata;
  }
  return salida || plano.slice(0, 260);
}

/** Construye un `OrbitPanel` y su resumen hablado a partir de una respuesta de Asistenta. */
export function panelDesdeRespuestaAsistente(
  pregunta: string,
  resp: {
    text: string;
    images?: string[];
    files?: Array<{ name: string; url: string }>;
  },
): { panel: OrbitPanel; resumen: string } {
  const lineas = resp.text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 24);
  const imagenes = filtrarImagenes(resp.images);
  const archivos = filtrarArchivos(resp.files);
  const panel: OrbitPanel = {
    id: 'asistente',
    intent: 'asistente',
    titulo: 'Asistenta',
    subtitulo: pregunta.trim().slice(0, 90),
    fuente: 'asistente',
    lineas: lineas.length > 0 ? lineas : ['Sin respuesta.'],
    ...(imagenes ? { imagenes } : {}),
    ...(archivos ? { archivos } : {}),
  };
  panel.canvas = canvasDePanel(panel);
  return { panel, resumen: resumenHablado(resp.text) };
}

/**
 * Crea el puente de Orbit hacia el panel local de Asistenta.
 * Devuelve `null` si el panel está apagado, sin token o coincide en puerto con Orbit.
 */
export function crearPuenteAsistente(
  env: NodeJS.ProcessEnv,
  stateDir = paths.state,
  puertoOrbit?: number,
): OrbitAsistenteBridge | null {
  const configuracion = () => panelStartPlan(env, () => readPanelToken(stateDir));
  const panel = configuracion();
  if (panel.kind !== 'start' || panel.port === puertoOrbit) return null;

  const sesion = new AbortController();
  const vigente = (): boolean => {
    if (sesion.signal.aborted) return false;
    const c = configuracion();
    if (c.kind !== 'start' || c.port !== panel.port || c.token !== panel.token) sesion.abort();
    return !sesion.signal.aborted;
  };

  const llamar = (
    method: 'GET' | 'POST',
    path: string,
    timeoutMs: number,
    maxBytes: number,
    opts: { body?: Buffer | string; contentType?: string; signal?: AbortSignal } = {},
  ) =>
    enviarPanel({
      port: panel.port,
      token: panel.token,
      sesion,
      vigente,
      method,
      path,
      timeoutMs,
      maxBytes,
      ...opts,
    });

  const ejecutarChat = async (texto: string, signal?: AbortSignal): Promise<OrbitChatResultado> => {
    const r = await llamar('POST', '/api/chat', 120_000, MAX_CHAT_BYTES, {
      body: JSON.stringify({ text: texto }),
      contentType: 'application/json',
      ...(signal ? { signal } : {}),
    });
    if (!r.ok) {
      return { ok: false, status: r.status, error: r.error ?? 'Error al hablar con Asistenta.' };
    }
    if (!esRecord(r.datos) || typeof r.datos.text !== 'string') {
      return { ok: false, status: 502, error: 'Asistenta devolvió un formato inesperado.' };
    }
    const images = filtrarImagenes(r.datos.images);
    const files = filtrarArchivos(r.datos.files);
    return {
      ok: true,
      text: r.datos.text,
      ...(images ? { images } : {}),
      ...(files ? { files } : {}),
      ...(r.datos.outage === true ? { outage: true } : {}),
    };
  };

  return {
    chat: ejecutarChat,

    async chatStream(texto, onDelta, signal) {
      if (!vigente()) {
        return {
          ok: false,
          status: 401,
          error: 'Sesión de Asistenta no disponible o revocada.',
        };
      }
      const body = JSON.stringify({ text: texto });
      const tope = AbortSignal.timeout(120_000);
      const corte = AbortSignal.any([sesion.signal, tope, ...(signal ? [signal] : [])]);
      let respuesta: IncomingMessage;
      try {
        respuesta = await new Promise<IncomingMessage>((resolve, reject) => {
          const req = request(
            {
              hostname: '127.0.0.1',
              port: panel.port,
              method: 'POST',
              path: '/api/chat/stream',
              agent: false,
              signal: corte,
              headers: {
                authorization: `Bearer ${panel.token}`,
                accept: 'application/x-ndjson',
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(body),
              },
            },
            resolve,
          );
          req.once('error', reject);
          req.end(body);
        });
      } catch (err) {
        const raw = err instanceof Error ? err.message : 'Sin conexión con Asistenta.';
        return {
          ok: false,
          status: 503,
          error: sanitizarMensaje(raw, panel.token),
        };
      }

      const status = respuesta.statusCode ?? 0;
      if (status === 401 || status === 403) {
        respuesta.destroy();
        sesion.abort();
        return {
          ok: false,
          status,
          error: 'El panel rechazó la credencial de esta sesión.',
        };
      }
      if (status >= 300 && status < 400) {
        respuesta.destroy();
        return {
          ok: false,
          status,
          error: 'El panel devolvió una redirección no permitida.',
        };
      }
      if (status === 404 || status === 405) {
        respuesta.destroy();
        return ejecutarChat(texto, signal);
      }
      if (status < 200 || status >= 300) {
        const trozosErr: Buffer[] = [];
        let bytesErr = 0;
        try {
          for await (const trozo of respuesta) {
            bytesErr += trozo.length;
            if (bytesErr > MAX_META_BYTES) {
              respuesta.destroy();
              break;
            }
            trozosErr.push(trozo);
          }
        } catch {
          // Ignorar fallo al leer el cuerpo de error.
        }
        let datosErr: unknown = null;
        const rawErr = Buffer.concat(trozosErr).toString('utf8').trim();
        if (rawErr) {
          try {
            datosErr = JSON.parse(rawErr);
          } catch {
            datosErr = null;
          }
        }
        return {
          ok: false,
          status,
          error: sanitizarMensaje(
            extraerErrorJson(datosErr, `El panel respondió ${status}.`),
            panel.token,
          ),
        };
      }

      const decoder = new TextDecoder('utf-8', { fatal: false });
      let buffer = '';
      let recibidos = 0;
      let acumulado = '';
      let resultado: OrbitChatResultado | null = null;

      const procesarLinea = (linea: string): void => {
        const limpia = linea.trim();
        if (!limpia || resultado) return;
        let obj: unknown;
        try {
          obj = JSON.parse(limpia);
        } catch {
          return;
        }
        if (!esRecord(obj) || typeof obj.type !== 'string') return;
        if (obj.type === 'delta' && typeof obj.delta === 'string') {
          acumulado += obj.delta;
          onDelta(obj.delta);
          return;
        }
        if (obj.type === 'error') {
          const msg =
            typeof obj.error === 'string' && obj.error.trim()
              ? obj.error.trim()
              : 'Error al hablar con Asistenta.';
          resultado = { ok: false, status: 502, error: sanitizarMensaje(msg, panel.token) };
          return;
        }
        if (obj.type === 'done') {
          if (obj.text !== undefined && typeof obj.text !== 'string') {
            resultado = {
              ok: false,
              status: 502,
              error: 'Asistenta devolvió un formato inesperado.',
            };
            return;
          }
          const text = typeof obj.text === 'string' ? obj.text : acumulado;
          const images = filtrarImagenes(obj.images);
          const files = filtrarArchivos(obj.files);
          resultado = {
            ok: true,
            text,
            ...(images ? { images } : {}),
            ...(files ? { files } : {}),
            ...(obj.outage === true ? { outage: true } : {}),
          };
        }
      };

      try {
        for await (const trozo of respuesta) {
          recibidos += trozo.length;
          if (recibidos > MAX_CHAT_BYTES) {
            respuesta.destroy();
            return {
              ok: false,
              status: 502,
              error: 'La respuesta del panel supera el límite permitido.',
            };
          }
          buffer += decoder.decode(trozo, { stream: true });
          let salto = buffer.indexOf('\n');
          while (salto >= 0) {
            procesarLinea(buffer.slice(0, salto));
            buffer = buffer.slice(salto + 1);
            if (resultado) {
              respuesta.destroy();
              break;
            }
            salto = buffer.indexOf('\n');
          }
          if (resultado) break;
        }
        if (!resultado) {
          buffer += decoder.decode();
          if (buffer.trim()) procesarLinea(buffer);
        }
        if (!resultado) corte.throwIfAborted();
      } catch {
        if (!resultado) {
          return {
            ok: false,
            status: 504,
            error: 'La petición a Asistenta se interrumpió o caducó.',
          };
        }
      }

      if (!vigente()) {
        return {
          ok: false,
          status: 401,
          error: 'Sesión de Asistenta revocada durante la consulta.',
        };
      }
      return (
        resultado ?? {
          ok: false,
          status: 502,
          error: 'Asistenta cerró el flujo sin respuesta final.',
        }
      );
    },

    async voz(audio, mime, signal) {
      const r = await llamar('POST', '/api/voz', 90_000, MAX_VOZ_BYTES, {
        body: audio,
        contentType: mime,
        ...(signal ? { signal } : {}),
      });
      if (!r.ok) {
        return {
          ok: false,
          status: r.status,
          error: r.error ?? 'Error en el turno de voz de Asistenta.',
        };
      }
      if (!esRecord(r.datos) || typeof r.datos.text !== 'string') {
        return {
          ok: false,
          status: 502,
          error: 'Asistenta devolvió una respuesta de voz inválida.',
        };
      }
      const images = filtrarImagenes(r.datos.images);
      const files = filtrarArchivos(r.datos.files);
      let audioResp: { data: string; mimeType?: string; mime?: string } | undefined;
      if (esRecord(r.datos.audio) && typeof r.datos.audio.data === 'string') {
        audioResp = {
          data: r.datos.audio.data,
          ...(typeof r.datos.audio.mimeType === 'string'
            ? { mimeType: r.datos.audio.mimeType }
            : {}),
          ...(typeof r.datos.audio.mime === 'string' ? { mime: r.datos.audio.mime } : {}),
        };
      }
      return {
        ok: true,
        ...(typeof r.datos.oido === 'string' ? { oido: r.datos.oido } : {}),
        text: r.datos.text,
        ...(audioResp ? { audio: audioResp } : {}),
        ...(images ? { images } : {}),
        ...(files ? { files } : {}),
      };
    },

    async estado(signal) {
      if (!vigente()) return { conectado: false, aprobaciones: [] };
      const [statusRes, approvalsRes, canvasRes] = await Promise.all([
        llamar('GET', '/api/status', 2_000, MAX_META_BYTES, signal ? { signal } : {}),
        llamar('GET', '/api/approvals', 2_000, MAX_META_BYTES, signal ? { signal } : {}),
        llamar('GET', '/api/canvas', 2_000, MAX_META_BYTES, signal ? { signal } : {}),
      ]);
      if (!vigente() || !statusRes.ok || !esRecord(statusRes.datos)) {
        return { conectado: false, aprobaciones: [] };
      }
      const s = statusRes.datos;
      const aprobaciones: OrbitAprobacionPendiente[] = Array.isArray(approvalsRes.datos)
        ? approvalsRes.datos
            .filter(
              (item): item is Record<string, unknown> =>
                esRecord(item) && typeof item.id === 'string',
            )
            .map((item) => ({
              id: item.id as string,
              ...(typeof item.tool === 'string' ? { tool: item.tool } : {}),
              ...(typeof item.summary === 'string' ? { summary: item.summary } : {}),
              ...(typeof item.reason === 'string' ? { reason: item.reason } : {}),
              ...(typeof item.onceOnly === 'boolean' ? { onceOnly: item.onceOnly } : {}),
            }))
        : [];
      return {
        conectado: true,
        ...(typeof s.model === 'string' ? { model: s.model } : {}),
        ...(typeof s.provider === 'string' ? { provider: s.provider } : {}),
        ...(typeof s.threads === 'number' ? { threads: s.threads } : {}),
        ...(typeof s.uptimeSeconds === 'number' ? { uptimeSeconds: s.uptimeSeconds } : {}),
        ...(s.nextUp !== undefined ? { nextUp: s.nextUp } : {}),
        aprobaciones,
        ...(canvasRes.ok && canvasRes.datos !== null ? { canvas: canvasRes.datos } : {}),
      };
    },

    async aprobar(id, decision, signal) {
      const r = await llamar(
        'POST',
        `/api/approvals/${encodeURIComponent(id)}`,
        10_000,
        MAX_META_BYTES,
        {
          body: JSON.stringify({ decision }),
          contentType: 'application/json',
          ...(signal ? { signal } : {}),
        },
      );
      return { ok: r.ok, status: r.status, ...(r.error ? { error: r.error } : {}) };
    },

    async canvasAccion(body, signal) {
      const r = await llamar('POST', '/api/canvas/action', 10_000, MAX_META_BYTES, {
        body: JSON.stringify(body),
        contentType: 'application/json',
        ...(signal ? { signal } : {}),
      });
      return {
        ok: r.ok,
        status: r.status,
        ...(r.datos !== null ? { data: r.datos } : {}),
        ...(r.error ? { error: r.error } : {}),
      };
    },
  };
}
