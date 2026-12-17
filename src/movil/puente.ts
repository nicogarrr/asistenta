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
}

export type PuenteFetch = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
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

  async llamar(peticion: PeticionMovil, signal?: AbortSignal): Promise<RespuestaMovil> {
    if (signal?.aborted)
      return { ok: false, entrega: 'no-enviado', texto: 'Cancelado antes de enviar.' };
    const mutante = ACCIONES_MOVIL_MUTANTES.has(peticion.accion);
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
        texto: 'Sin controles visibles. Usa pantalla para comprobar el resultado.',
      };
    }
    return {
      ok: true,
      entrega: 'hecho',
      texto: texto || 'Hecho.',
      imagenPngBase64:
        typeof datos.imagen_png_base64 === 'string' ? datos.imagen_png_base64 : undefined,
    };
  }
}
