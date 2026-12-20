/**
 * Cliente del puente Stardive-Windows (repo nicogarrr/stardive-windows,
 * `windows/puente.py`): asistenta piensa (DeepSeek) y el puente, en el PC
 * Windows de Nico, toca el teléfono — iPhone por el runner iCTRL o Android
 * por ADB. Así el control de pantalla no necesita Mac ni claves de pago:
 * oír es Hex/Gboard en el propio teléfono (cuadro de texto de /voz) y
 * Soniox queda opcional tras su doble llave.
 *
 * Doble llave como Soniox: solo existe con `PA_MOVIL_PUENTE=1` exacto Y
 * `PA_MOVIL_PUENTE_TOKEN` no vacío (el mismo token que STARDIVE_BRIDGE_TOKEN
 * en el puente). El puente escucha en 127.0.0.1 por defecto; si asistenta
 * corre en otro equipo, `PA_MOVIL_PUENTE_URL` debe ser la IP de Tailscale
 * del PC, nunca una dirección de internet.
 *
 * Sin probar en iPhone/Android reales: los tests usan un puente simulado.
 */

import { randomBytes } from 'node:crypto';
import { crc32 } from 'node:zlib';

export type PlataformaMovil = 'iphone' | 'android';
export type AccionMovil =
  | 'estado'
  | 'pantalla'
  | 'leer'
  | 'tocar'
  | 'escribir'
  | 'deslizar'
  | 'abrir'
  | 'inicio'
  | 'atras';

/** Acciones que mueven el teléfono: la Gate pregunta cada vez, sin «Siempre». */
export const ACCIONES_MOVIL_MUTANTES: ReadonlySet<string> = new Set([
  'tocar',
  'escribir',
  'deslizar',
  'abrir',
  'inicio',
  'atras',
]);

export interface PeticionMovil {
  plataforma: PlataformaMovil;
  accion: AccionMovil;
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  texto?: string;
  app?: string;
  etiqueta?: string;
}

export interface RespuestaMovil {
  ok: boolean;
  texto: string;
  entrega: 'hecho' | 'no-enviado' | 'desconocido';
  imagenPngBase64?: string;
  lecturaIncompleta?: boolean;
  problemaLectura?: 'sin-controles' | 'sin-captura' | 'captura-invalida';
}

export interface SaludPuenteMovil {
  ok: boolean;
  backends: PlataformaMovil[];
  ocupado: Record<string, boolean>;
  error?: string;
}

export type PuenteFetch = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    redirect?: 'error';
  },
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export const PUENTE_URL_POR_DEFECTO = 'http://127.0.0.1:8790';

/** ¿Está activado? Doble llave: flag exacto y token presente. */
export function puenteActivo(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_MOVIL_PUENTE === '1' && (env.PA_MOVIL_PUENTE_TOKEN ?? '').trim() !== '';
}

export function puenteUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.PA_MOVIL_PUENTE_URL ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+(:\d+)?$/.test(raw) ? raw : PUENTE_URL_POR_DEFECTO;
}

function esRechazo(err: unknown): boolean {
  const s = String(
    (err as { cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code ?? '',
  );
  return s === 'ECONNREFUSED' || s === 'ENOTFOUND' || s === 'EHOSTUNREACH';
}

// Un mensaje de diagnóstico no identifica una vista. Los dos textos exactos
// mantienen la compatibilidad con puentes anteriores a lectura_disponible.
function lecturaDisponible(datos: Record<string, unknown>, texto: string): boolean {
  const valor = texto.trim();
  return (
    !!valor &&
    (datos.lectura_disponible === undefined || datos.lectura_disponible === true) &&
    valor !== 'Sin elementos. Prueba pantalla.' &&
    valor !== 'Sin elementos con texto en pantalla.'
  );
}

// Comprueba el contenedor, no los píxeles ni qué muestra la interfaz.
const FIRMA_PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const MAX_CAPTURA_BASE64 = 32 * 1024 * 1024;
const MAX_PIXELES_CAPTURA = 32 * 1024 * 1024;

function capturaEstructural(dato: unknown): dato is string {
  if (
    typeof dato !== 'string' ||
    dato.length > MAX_CAPTURA_BASE64 ||
    dato.length % 4 !== 0 ||
    !dato.startsWith('iVBORw0KGgo')
  ) {
    return false;
  }
  const bytes = Buffer.from(dato, 'base64');
  if (!bytes.subarray(0, 8).equals(FIRMA_PNG)) return false;
  let desde = 8;
  let tieneDatos = false;
  // No descomprimimos IDAT ni confiamos en longitudes para reservar memoria.
  for (let n = 0; n < 8192 && desde + 12 <= bytes.length; n++) {
    const longitud = bytes.readUInt32BE(desde);
    const fin = desde + 12 + longitud;
    if (fin > bytes.length) return false;
    const tipo = bytes.toString('latin1', desde + 4, desde + 8);
    if (desde === 8) {
      if (tipo !== 'IHDR' || longitud !== 13) return false;
      const pixeles = bytes.readUInt32BE(desde + 8) * bytes.readUInt32BE(desde + 12);
      if (pixeles === 0 || pixeles > MAX_PIXELES_CAPTURA) return false;
    } else if (tipo === 'IHDR') {
      return false;
    }
    if (crc32(bytes.subarray(desde + 4, fin - 4)) !== bytes.readUInt32BE(fin - 4)) return false;
    if (tipo === 'IDAT' && longitud > 0) tieneDatos = true;
    if (tipo === 'IEND') {
      // Buffer tolera Base64 malformado. Exigir el original canónico evita
      // pasar caracteres ignorados al renderizador, con codificación nativa.
      return (
        longitud === 0 && tieneDatos && fin === bytes.length && bytes.toString('base64') === dato
      );
    }
    desde = fin;
  }
  return false;
}

export class PuenteMovil {
  private readonly url: string;
  private readonly token: string;
  private readonly fetchFn: PuenteFetch;
  private readonly timeoutMs: number;

  constructor(
    url: string,
    token: string,
    fetchFn: PuenteFetch = fetch as PuenteFetch,
    timeoutMs = 45_000,
  ) {
    this.url = url;
    this.token = token;
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
  }

  static desdeEnv(env: NodeJS.ProcessEnv = process.env): PuenteMovil {
    return new PuenteMovil(puenteUrl(env), (env.PA_MOVIL_PUENTE_TOKEN ?? '').trim());
  }

  /** Comprueba si el puente responde y qué backends están activos sin invocar ADB/iCTRL. */
  async salud(signal?: AbortSignal): Promise<SaludPuenteMovil> {
    if (signal?.aborted) {
      return { ok: false, backends: [], ocupado: {}, error: 'Cancelado antes de enviar.' };
    }
    const plazo = AbortSignal.timeout(Math.min(this.timeoutMs, 2500));
    try {
      const respuesta = await this.fetchFn(`${this.url}/health`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.token}` },
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, plazo]) : plazo,
      });
      if (respuesta.status === 404 || respuesta.status === 405) {
        return { ok: true, backends: [], ocupado: {} };
      }
      if (respuesta.status === 401 || respuesta.status === 403) {
        return { ok: false, backends: [], ocupado: {}, error: 'Token del puente incorrecto.' };
      }
      if (respuesta.status !== 200) {
        return {
          ok: false,
          backends: [],
          ocupado: {},
          error: `El puente Stardive respondió ${respuesta.status} en /health.`,
        };
      }
      const datos = JSON.parse(await respuesta.text()) as Record<string, unknown> | null;
      if (!datos || typeof datos !== 'object' || datos.ok !== true) {
        return {
          ok: false,
          backends: [],
          ocupado: {},
          error:
            typeof datos?.texto === 'string' && datos.texto
              ? datos.texto
              : 'Respuesta /health inválida del puente Stardive.',
        };
      }
      const backends: PlataformaMovil[] = Array.isArray(datos.backends)
        ? datos.backends.filter((b): b is PlataformaMovil => b === 'iphone' || b === 'android')
        : [];
      const ocupado: Record<string, boolean> = {};
      if (datos.ocupado && typeof datos.ocupado === 'object' && !Array.isArray(datos.ocupado)) {
        for (const [clave, valor] of Object.entries(datos.ocupado)) {
          if (
            clave !== '__proto__' &&
            clave !== 'constructor' &&
            clave !== 'prototype' &&
            typeof valor === 'boolean'
          ) {
            ocupado[clave] = valor;
          }
        }
      }
      return { ok: true, backends, ocupado };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        backends: [],
        ocupado: {},
        error: esRechazo(err)
          ? `El puente Stardive no responde en ${this.url}.`
          : `Sin respuesta válida de /health: ${msg}`,
      };
    }
  }

  /** Observación optativa de iCTRL, fuera del protocolo de entrega y de los gestos. */
  async localizar(nombre: string, signal?: AbortSignal) {
    if (signal?.aborted) return null;
    const solicitud = randomBytes(16).toString('hex');
    const maxMs = Math.min(this.timeoutMs, 12_000);
    const limite = performance.now() + maxMs;
    const plazo = AbortSignal.timeout(maxMs);
    try {
      const r = await this.fetchFn(`${this.url}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
        body: JSON.stringify({ plataforma: 'iphone', accion: 'localizar', nombre, solicitud }),
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, plazo]) : plazo,
      });
      if (!r.ok) return null;
      const datos = JSON.parse(await r.text());
      if (
        signal?.aborted ||
        plazo.aborted ||
        performance.now() >= limite ||
        datos?.ok !== true ||
        datos.solicitud !== solicitud ||
        datos.entrega !== undefined ||
        datos.propuesta?.unidad !== 'puntos'
      )
        return null;
      const { x, y, ancho, alto } = datos.propuesta;
      if (
        ![x, y, ancho, alto].every((n) => Number.isInteger(n) && n > 0 && n <= 65535) ||
        x >= ancho ||
        y >= alto
      )
        return null;
      // No reenviar etiquetas, pistas, cuerpos de error ni imágenes del puente.
      return { x: Number(x), y: Number(y), unidad: 'puntos' as const };
    } catch {
      return null;
    }
  }

  async llamar(peticion: PeticionMovil | { plataforma: 'iphone'; accion: 'scroll_x' }, signal?: AbortSignal): Promise<RespuestaMovil> {
    if (signal?.aborted)
      return { ok: false, entrega: 'no-enviado', texto: 'Cancelado antes de enviar.' };
    const mutante = peticion.accion === 'scroll_x' || ACCIONES_MOVIL_MUTANTES.has(peticion.accion);
    let respuesta: { ok: boolean; status: number; text: () => Promise<string> };
    try {
      respuesta = await this.fetchFn(`${this.url}/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.token}`,
          // El puente exige esta cabecera para mover el teléfono: solo se
          // manda desde aquí, y esta herramienta solo corre tras la Gate.
          ...(mutante ? { 'X-Stardive-Confirmado': '1' } : {}),
        },
        body: JSON.stringify(peticion),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)])
          : AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const rechazado = esRechazo(err);
      if (rechazado && peticion.accion === 'estado') {
        return {
          ok: false,
          entrega: 'no-enviado',
          texto:
            'El puente Stardive no responde. En el PC Windows del puente, comprueba que esté iniciado. Si el lanzador no arranca, prueba «python --version»: necesita Python 3.10 o posterior disponible como «python» en el PATH.',
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        entrega: rechazado ? 'no-enviado' : 'desconocido',
        texto: rechazado
          ? `El puente Stardive no responde en ${this.url} (arráncalo en Windows: npm run movil -- --android o --iphone IP:8200).`
          : `Sin respuesta del puente Stardive: ${msg}. Mira la pantalla antes de repetir.`,
      };
    }
    let datos: Record<string, unknown> = {};
    try {
      const body = JSON.parse(await respuesta.text());
      if (body && typeof body === 'object') datos = body;
    } catch {
      /* cuerpo no JSON: se trata abajo como desconocido */
    }
    const texto = typeof datos.texto === 'string' ? datos.texto : '';
    if (!respuesta.ok || datos.ok !== true) {
      const entrega =
        datos.entrega === 'no-enviado' || datos.entrega === 'desconocido'
          ? datos.entrega
          : respuesta.status === 401 || respuesta.status === 403
            ? 'no-enviado'
            : 'desconocido';
      return {
        ok: false,
        entrega,
        texto:
          texto ||
          `El puente Stardive respondió ${respuesta.status} sin explicación. Mira la pantalla antes de repetir.`,
      };
    }
    // Un ok contradictorio nunca prueba la entrega ni autoriza un reintento.
    if (datos.entrega !== undefined && datos.entrega !== 'hecho') {
      return {
        ok: false,
        entrega: 'desconocido',
        texto: 'El puente devolvió una confirmación contradictoria. Mira la pantalla.',
      };
    }
    if (peticion.accion === 'leer' && !lecturaDisponible(datos, texto)) {
      return {
        ok: false,
        entrega: 'desconocido',
        texto: 'El puente respondió sin controles visibles. Prueba con pantalla.',
        problemaLectura: 'sin-controles',
      };
    }
    if (peticion.accion === 'pantalla') {
      const dato = datos.imagen_png_base64;
      if (!capturaEstructural(dato)) {
        const falta = dato == null || dato === '';
        return {
          ok: false,
          entrega: 'desconocido',
          texto: falta
            ? 'El puente respondió sin captura. Prueba con leer.'
            : 'El puente respondió con una captura que no tiene una estructura PNG válida. Prueba con leer.',
          problemaLectura: falta ? 'sin-captura' : 'captura-invalida',
        };
      }
      return {
        ok: true,
        entrega: 'hecho',
        texto: texto || 'Pantalla recibida.',
        imagenPngBase64: dato,
      };
    }
    const parcial =
      peticion.accion === 'leer' &&
      datos.lectura_incompleta !== undefined &&
      datos.lectura_incompleta !== false;
    return {
      ok: true,
      entrega: 'hecho',
      texto: texto || 'Hecho.',
      ...(parcial ? { lecturaIncompleta: true } : {}),
    };
  }
}
