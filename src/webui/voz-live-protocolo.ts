/**
 * Protocolo puro de la llamada de voz en vivo (full-duplex) entre un cliente
 * (PC, PWA /voz, app Capacitor o Mini App de Telegram) y el servidor de voz
 * del PC. Aquí solo vive el contrato: tipos de mensaje, validación estricta,
 * límites, máquina de estados y redacción para registros. Sin red, sin `ws`,
 * sin reloj propio (el «ahora» entra por parámetro) y sin dependencias: el
 * mismo módulo vale en el servidor y, copiado o empaquetado, en el cliente.
 *
 * Reglas que no se negocian:
 * - Fail-closed: cualquier mensaje que no encaje exactamente (tipo desconocido,
 *   campo de más, número no entero, chunk enorme, seq repetida, marca de
 *   tiempo vieja) se rechaza con un error tipado; nunca se lanza una excepción
 *   ni se «arregla» en silencio.
 * - El cliente se autentica con un token de sesión corto y de un solo uso
 *   pensado para esta llamada, nunca con el token del panel. Ese token viaja
 *   solo en el `hola` y jamás debe acabar en un registro: para registrar se
 *   usa `serializarParaLog`, que lo redacta siempre.
 * - El audio puede ir en base64 dentro del JSON o como marco binario del
 *   WebSocket declarado antes con `binario: true` (el marco binario siguiente
 *   es el payload de ese chunk). Las dos formas comparten seq y límites.
 */

export const PROTOCOLO_VOZ_LIVE = 'asistenta.voz-live' as const;
export const VERSION_PROTOCOLO_VOZ_LIVE = 1 as const;
/** Subprotocolo WebSocket sugerido para negociar la versión en el handshake. */
export const SUBPROTOCOLO_VOZ_LIVE = 'asistenta.voz-live.v1' as const;
export const RUTA_VOZ_LIVE = '/api/voz/live';

export const SAMPLE_RATES_VOZ_LIVE = [8000, 16000, 22050, 24000, 44100, 48000] as const;
export type SampleRateVozLive = (typeof SAMPLE_RATES_VOZ_LIVE)[number];

/** Códecs de chunk admitidos. La voz es mono siempre (`canales: 1`). */
export const CODECS_VOZ_LIVE = ['pcm16', 'opus', 'mp3', 'aac', 'wav'] as const;
export type CodecVozLive = (typeof CODECS_VOZ_LIVE)[number];

export const PLATAFORMAS_VOZ_LIVE = ['pc', 'pwa', 'capacitor', 'telegram-miniapp', 'otro'] as const;
export type PlataformaVozLive = (typeof PLATAFORMAS_VOZ_LIVE)[number];

/**
 * Límites del protocolo v1. El servidor puede anunciar límites menores en la
 * `bienvenida`, nunca mayores: un cliente que los supere se rechaza igual.
 */
export const LIMITES_VOZ_LIVE = {
  /** JSON completo de un mensaje, en bytes UTF-8. */
  maxMensajeBytes: 256 * 1024,
  /** Audio ya decodificado de un chunk (base64 o marco binario). */
  maxAudioChunkBytes: 64 * 1024,
  minDuracionChunkMs: 10,
  maxDuracionChunkMs: 1000,
  maxTextoChars: 4000,
  maxDeltaChars: 1000,
  maxIdChars: 64,
  minTokenSesionChars: 16,
  maxTokenSesionChars: 512,
  /** Vida máxima de una llamada; pasado esto hay que volver a llamar. */
  maxDuracionSesionMs: 30 * 60_000,
  /** Presupuesto de audio del cliente por llamada (bytes decodificados). */
  maxBytesAudioSesion: 32 * 1024 * 1024,
  /** Un chunk con marca más vieja que esto ya no sirve: llega tarde. */
  caducidadChunkMs: 5_000,
  /** Comandos (interrumpir, terminar, texto…) caducan un poco después. */
  caducidadComandoMs: 10_000,
  /** Reloj del cliente adelantado más que esto: no nos lo creemos. */
  maxFuturoMs: 2_000,
  /** Salto de seq máximo entre chunks seguidos (huecos sí, saltos absurdos no). */
  maxSaltoSeq: 100_000,
  pingCadaMs: 15_000,
  /** Sin ping/pong ni audio en este tiempo, la llamada se da por muerta. */
  silencioMaximoMs: 45_000,
} as const;

export type CodigoErrorVozLive =
  | 'mensaje-invalido'
  | 'version-no-soportada'
  | 'no-autenticado'
  | 'token-caducado'
  | 'estado-invalido'
  | 'seq-no-monotona'
  | 'chunk-demasiado-grande'
  | 'sample-rate-no-soportado'
  | 'codec-no-soportado'
  | 'mensaje-caducado'
  | 'presupuesto-agotado'
  | 'llamada-no-encontrada'
  | 'ocupado'
  | 'interno';

export const CODIGOS_ERROR_VOZ_LIVE: readonly CodigoErrorVozLive[] = [
  'mensaje-invalido',
  'version-no-soportada',
  'no-autenticado',
  'token-caducado',
  'estado-invalido',
  'seq-no-monotona',
  'chunk-demasiado-grande',
  'sample-rate-no-soportado',
  'codec-no-soportado',
  'mensaje-caducado',
  'presupuesto-agotado',
  'llamada-no-encontrada',
  'ocupado',
  'interno',
];

export interface ErrorVozLive {
  codigo: CodigoErrorVozLive;
  /** Legible y sin secretos: nunca incluye el token ni el payload rechazado. */
  mensaje: string;
  /** Campo que falló, si se sabe (nombre, nunca su valor). */
  campo?: string;
}

export type ResultadoVozLive<T> = { ok: true; valor: T } | { ok: false; error: ErrorVozLive };

function bien<T>(valor: T): ResultadoVozLive<T> {
  return { ok: true, valor };
}

function mal<T>(codigo: CodigoErrorVozLive, mensaje: string, campo?: string): ResultadoVozLive<T> {
  return {
    ok: false,
    error: campo === undefined ? { codigo, mensaje } : { codigo, mensaje, campo },
  };
}

/* ------------------------------------------------------------------ tipos */

interface BaseVozLive {
  v: typeof VERSION_PROTOCOLO_VOZ_LIVE;
}

export interface CapacidadesClienteVozLive {
  /** El cliente sabe mandar/recibir marcos binarios además de base64. */
  audioBinario?: boolean;
  codecs?: CodecVozLive[];
  sampleRates?: SampleRateVozLive[];
}

/**
 * Primer mensaje del cliente. `tokenSesion` es corto, caduca en minutos y es
 * de un solo uso: lo emite el PC por un canal ya autenticado (panel, Mini App
 * verificada…) justo antes de llamar. Nunca es el token del panel.
 */
export interface HolaVozLive extends BaseVozLive {
  tipo: 'hola';
  tokenSesion: string;
  cliente: {
    plataforma: PlataformaVozLive;
    nombre?: string;
    versionApp?: string;
  };
  capacidades?: CapacidadesClienteVozLive;
  ts?: number;
}

export interface IniciarLlamadaVozLive extends BaseVozLive {
  tipo: 'iniciar-llamada';
  llamadaId: string;
  ts: number;
  modo?: 'manos-libres' | 'pulsar-para-hablar';
  /** BCP-47 corto, p. ej. `es` o `es-ES`. */
  idioma?: string;
}

export interface TerminarLlamadaVozLive extends BaseVozLive {
  tipo: 'terminar-llamada';
  llamadaId: string;
  ts: number;
  motivo?: 'usuario' | 'error-cliente' | 'sin-audio';
}

/** Chunk de micrófono. Exactamente una de `datosBase64` / `binario: true`. */
export interface AudioClienteVozLive extends BaseVozLive {
  tipo: 'audio';
  llamadaId: string;
  seq: number;
  ts: number;
  sampleRate: SampleRateVozLive;
  codec: CodecVozLive;
  canales: 1;
  duracionMs: number;
  datosBase64?: string;
  binario?: true;
}

/** El usuario dejó de hablar (soltó el botón o el VAD local cerró el turno). */
export interface FinDeHablaVozLive extends BaseVozLive {
  tipo: 'fin-de-habla';
  llamadaId: string;
  ts: number;
  /** Última seq de audio de este turno, si el cliente la sabe. */
  ultimaSeq?: number;
}

/** Barge-in: corta lo que Asistenta esté pensando o diciendo y escucha. */
export interface InterrumpirVozLive extends BaseVozLive {
  tipo: 'interrumpir';
  llamadaId: string;
  ts: number;
  motivo: 'barge-in' | 'boton' | 'texto';
  /** Última seq de TTS que el cliente llegó a reproducir. */
  ultimaSeqOida?: number;
}

export interface TextoClienteVozLive extends BaseVozLive {
  tipo: 'texto';
  llamadaId: string;
  ts: number;
  texto: string;
}

export interface SilenciarVozLive extends BaseVozLive {
  tipo: 'silenciar';
  llamadaId: string;
  ts: number;
  silenciado: boolean;
}

/** Cómo va la reproducción local del TTS: el servidor no adivina si sonó. */
export interface ReproduccionVozLive extends BaseVozLive {
  tipo: 'reproduccion';
  llamadaId: string;
  turnoId: string;
  ts: number;
  estado: 'empezada' | 'terminada' | 'interrumpida';
  ultimaSeqOida?: number;
}

export interface PingVozLive extends BaseVozLive {
  tipo: 'ping';
  ts: number;
  nonce?: string;
}

export interface PongVozLive extends BaseVozLive {
  tipo: 'pong';
  ts: number;
  nonce?: string;
}

export type MensajeClienteVozLive =
  | HolaVozLive
  | IniciarLlamadaVozLive
  | TerminarLlamadaVozLive
  | AudioClienteVozLive
  | FinDeHablaVozLive
  | InterrumpirVozLive
  | TextoClienteVozLive
  | SilenciarVozLive
  | ReproduccionVozLive
  | PingVozLive
  | PongVozLive;

export type EstadoVisibleVozLive = 'escuchando' | 'pensando' | 'hablando';

export interface BienvenidaVozLive extends BaseVozLive {
  tipo: 'bienvenida';
  sesionId: string;
  ts: number;
  /** Cuándo caduca la sesión (epoch ms): antes hay que renovar o colgar. */
  caducaEn: number;
  estado: EstadoVisibleVozLive;
  limites: {
    maxAudioChunkBytes: number;
    maxDuracionSesionMs: number;
    maxBytesAudioSesion: number;
    pingCadaMs: number;
  };
}

export interface EstadoServidorVozLive extends BaseVozLive {
  tipo: 'estado';
  llamadaId: string;
  ts: number;
  estado: EstadoVisibleVozLive;
  turnoId?: string;
}

/** Transcripción parcial: se reemplaza entera con cada parcial del turno. */
export interface ParcialSttVozLive extends BaseVozLive {
  tipo: 'parcial';
  llamadaId: string;
  turnoId: string;
  seq: number;
  ts: number;
  texto: string;
}

export interface FinalSttVozLive extends BaseVozLive {
  tipo: 'final';
  llamadaId: string;
  turnoId: string;
  seq: number;
  ts: number;
  texto: string;
  confianza?: number;
}

/** Respuesta escrita en streaming; `fin: true` cierra el texto del turno. */
export interface RespuestaTextoVozLive extends BaseVozLive {
  tipo: 'respuesta-texto';
  llamadaId: string;
  turnoId: string;
  seq: number;
  ts: number;
  delta: string;
  fin: boolean;
}

/** Chunk de voz sintetizada. Exactamente una de `datosBase64` / `binario`. */
export interface AudioTtsVozLive extends BaseVozLive {
  tipo: 'audio-tts';
  llamadaId: string;
  turnoId: string;
  seq: number;
  ts: number;
  sampleRate: SampleRateVozLive;
  codec: CodecVozLive;
  canales: 1;
  duracionMs: number;
  datosBase64?: string;
  binario?: true;
  /** Frase que suena en este chunk, para subtítulos. */
  texto?: string;
}

/** Acuse del barge-in: el cliente descarta el TTS en cola de ese turno. */
export interface InterrumpidoVozLive extends BaseVozLive {
  tipo: 'interrumpido';
  llamadaId: string;
  ts: number;
  turnoId?: string;
  motivo: 'barge-in' | 'boton' | 'texto' | 'servidor';
}

export interface FinRespuestaVozLive extends BaseVozLive {
  tipo: 'fin-respuesta';
  llamadaId: string;
  turnoId: string;
  ts: number;
}

export interface LlamadaTerminadaVozLive extends BaseVozLive {
  tipo: 'llamada-terminada';
  llamadaId: string;
  ts: number;
  motivo: 'usuario' | 'servidor' | 'presupuesto-agotado' | 'sin-actividad' | 'error';
}

export interface AvisoVozLive extends BaseVozLive {
  tipo: 'aviso';
  ts: number;
  codigo: 'presupuesto-casi-agotado' | 'sesion-caduca-pronto' | 'audio-tarde';
  mensaje: string;
  restanteMs?: number;
}

export interface ErrorServidorVozLive extends BaseVozLive {
  tipo: 'error';
  ts: number;
  codigo: CodigoErrorVozLive;
  mensaje: string;
  /** Fatal: el servidor cierra la conexión tras mandarlo. */
  fatal: boolean;
  llamadaId?: string;
}

export type MensajeServidorVozLive =
  | BienvenidaVozLive
  | EstadoServidorVozLive
  | ParcialSttVozLive
  | FinalSttVozLive
  | RespuestaTextoVozLive
  | AudioTtsVozLive
  | InterrumpidoVozLive
  | FinRespuestaVozLive
  | LlamadaTerminadaVozLive
  | AvisoVozLive
  | ErrorServidorVozLive
  | PingVozLive
  | PongVozLive;

export type MensajeVozLive = MensajeClienteVozLive | MensajeServidorVozLive;

/* ------------------------------------------------------------- validación */

export interface OpcionesAnalisisVozLive {
  /** Reloj de quien valida (epoch ms). Sin él no se comprueba caducidad. */
  ahoraMs?: number;
}

type Objeto = Record<string, unknown>;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
// Controles C0 salvo \t \n \r, más DEL: en un texto de llamada no pintan nada.
// biome-ignore lint/suspicious/noControlCharactersInRegex: es justo lo que se busca
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function esObjeto(x: unknown): x is Objeto {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function clavesExactas(o: Objeto, permitidas: readonly string[]): string | null {
  for (const clave of Object.keys(o)) if (!permitidas.includes(clave)) return clave;
  return null;
}

function idValido(x: unknown): x is string {
  return typeof x === 'string' && ID_RE.test(x);
}

function entero(x: unknown, min: number, max: number): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= min && x <= max;
}

function textoValido(x: unknown, max: number, permitirVacio = false): x is string {
  return (
    typeof x === 'string' &&
    x.length <= max &&
    (permitirVacio || x.trim().length > 0) &&
    !CONTROL_RE.test(x)
  );
}

function unoDe<T extends string>(x: unknown, valores: readonly T[]): x is T {
  return typeof x === 'string' && (valores as readonly string[]).includes(x);
}

/** Bytes que ocupará un base64 ya validado, sin decodificarlo. */
export function bytesDeBase64(datosBase64: string): number {
  if (datosBase64.length === 0) return 0;
  const relleno = datosBase64.endsWith('==') ? 2 : datosBase64.endsWith('=') ? 1 : 0;
  return (datosBase64.length / 4) * 3 - relleno;
}

function base64Valido(x: unknown): x is string {
  return typeof x === 'string' && x.length > 0 && x.length % 4 === 0 && BASE64_RE.test(x);
}

/**
 * Frescura de una marca de tiempo. Sin `ahoraMs` solo se exige que sea un
 * entero plausible; con reloj, ni vieja (caducada) ni del futuro lejano.
 */
function marcaFresca(
  ts: unknown,
  ahoraMs: number | undefined,
  caducidadMs: number,
): ResultadoVozLive<number> {
  if (!entero(ts, 0, Number.MAX_SAFE_INTEGER))
    return mal('mensaje-invalido', 'Marca de tiempo no válida.', 'ts');
  if (ahoraMs !== undefined) {
    if (ts < ahoraMs - caducidadMs)
      return mal('mensaje-caducado', 'El mensaje llega demasiado tarde y se descarta.', 'ts');
    if (ts > ahoraMs + LIMITES_VOZ_LIVE.maxFuturoMs)
      return mal('mensaje-invalido', 'Marca de tiempo en el futuro.', 'ts');
  }
  return bien(ts);
}

interface CamposAudio {
  seq: number;
  ts: number;
  sampleRate: SampleRateVozLive;
  codec: CodecVozLive;
  canales: 1;
  duracionMs: number;
  datosBase64?: string;
  binario?: true;
  bytes: number;
}

/** Lo común a un chunk de micrófono y a uno de TTS, ya validado. */
function validarAudio(
  o: Objeto,
  ahoraMs: number | undefined,
  caducidadMs: number,
): ResultadoVozLive<CamposAudio> {
  if (!entero(o.seq, 0, Number.MAX_SAFE_INTEGER))
    return mal('mensaje-invalido', 'Seq de audio no válida.', 'seq');
  const ts = marcaFresca(o.ts, ahoraMs, caducidadMs);
  if (!ts.ok) return ts;
  if (!unoDe(o.codec, CODECS_VOZ_LIVE))
    return mal('codec-no-soportado', 'Códec de audio no soportado.', 'codec');
  if (!(SAMPLE_RATES_VOZ_LIVE as readonly number[]).includes(o.sampleRate as number))
    return mal('sample-rate-no-soportado', 'Frecuencia de muestreo no soportada.', 'sampleRate');
  if (o.canales !== 1) return mal('mensaje-invalido', 'El audio de llamada es mono.', 'canales');
  if (
    !entero(o.duracionMs, LIMITES_VOZ_LIVE.minDuracionChunkMs, LIMITES_VOZ_LIVE.maxDuracionChunkMs)
  )
    return mal('mensaje-invalido', 'Duración de chunk fuera de rango.', 'duracionMs');
  const conBase64 = o.datosBase64 !== undefined;
  const conBinario = o.binario !== undefined;
  if (conBase64 === conBinario)
    return mal(
      'mensaje-invalido',
      'El chunk lleva datosBase64 o declara binario, no las dos cosas ni ninguna.',
      'datosBase64',
    );
  if (conBinario && o.binario !== true)
    return mal('mensaje-invalido', 'binario solo puede ser true.', 'binario');
  let bytes = 0;
  if (conBase64) {
    if (!base64Valido(o.datosBase64))
      return mal('mensaje-invalido', 'Audio en base64 no válido.', 'datosBase64');
    bytes = bytesDeBase64(o.datosBase64);
    if (bytes > LIMITES_VOZ_LIVE.maxAudioChunkBytes)
      return mal('chunk-demasiado-grande', 'Chunk de audio demasiado grande.', 'datosBase64');
    if (o.codec === 'pcm16') {
      // En PCM la duración se puede contrastar: bytes = rate * 2 * segundos.
      const duracionRealMs = (bytes / ((o.sampleRate as number) * 2)) * 1000;
      if (Math.abs(duracionRealMs - o.duracionMs) > Math.max(50, o.duracionMs * 0.25))
        return mal('mensaje-invalido', 'La duración no cuadra con los bytes PCM.', 'duracionMs');
    }
  }
  return bien({
    seq: o.seq,
    ts: ts.valor,
    sampleRate: o.sampleRate as SampleRateVozLive,
    codec: o.codec,
    canales: 1,
    duracionMs: o.duracionMs,
    ...(conBase64 ? { datosBase64: o.datosBase64 as string } : { binario: true as const }),
    bytes,
  });
}

function validarListaCodecs(x: unknown): ResultadoVozLive<CodecVozLive[]> {
  if (!Array.isArray(x) || x.length > CODECS_VOZ_LIVE.length)
    return mal('mensaje-invalido', 'Lista de códecs no válida.', 'codecs');
  for (const c of x)
    if (!unoDe(c, CODECS_VOZ_LIVE))
      return mal('codec-no-soportado', 'Códec no soportado en capacidades.', 'codecs');
  if (new Set(x).size !== x.length)
    return mal('mensaje-invalido', 'Códecs repetidos en capacidades.', 'codecs');
  return bien([...(x as CodecVozLive[])]);
}

function validarListaSampleRates(x: unknown): ResultadoVozLive<SampleRateVozLive[]> {
  if (!Array.isArray(x) || x.length > SAMPLE_RATES_VOZ_LIVE.length)
    return mal('mensaje-invalido', 'Lista de frecuencias no válida.', 'sampleRates');
  for (const r of x)
    if (!(SAMPLE_RATES_VOZ_LIVE as readonly number[]).includes(r as number))
      return mal('sample-rate-no-soportado', 'Frecuencia no soportada.', 'sampleRates');
  if (new Set(x).size !== x.length)
    return mal('mensaje-invalido', 'Frecuencias repetidas en capacidades.', 'sampleRates');
  return bien([...(x as SampleRateVozLive[])]);
}

function validarCapacidades(x: unknown): ResultadoVozLive<CapacidadesClienteVozLive> {
  if (!esObjeto(x)) return mal('mensaje-invalido', 'Capacidades no válidas.', 'capacidades');
  const extra = clavesExactas(x, ['audioBinario', 'codecs', 'sampleRates']);
  if (extra) return mal('mensaje-invalido', 'Campo no conocido en capacidades.', extra);
  const salida: CapacidadesClienteVozLive = {};
  if (x.audioBinario !== undefined) {
    if (typeof x.audioBinario !== 'boolean')
      return mal('mensaje-invalido', 'audioBinario debe ser booleano.', 'audioBinario');
    salida.audioBinario = x.audioBinario;
  }
  if (x.codecs !== undefined) {
    const codecs = validarListaCodecs(x.codecs);
    if (!codecs.ok) return codecs;
    salida.codecs = codecs.valor;
  }
  if (x.sampleRates !== undefined) {
    const sampleRates = validarListaSampleRates(x.sampleRates);
    if (!sampleRates.ok) return sampleRates;
    salida.sampleRates = sampleRates.valor;
  }
  return bien(salida);
}

function validarHola(o: Objeto, ahoraMs: number | undefined): ResultadoVozLive<HolaVozLive> {
  const extra = clavesExactas(o, ['v', 'tipo', 'tokenSesion', 'cliente', 'capacidades', 'ts']);
  if (extra) return mal('mensaje-invalido', 'Campo no conocido en hola.', extra);
  const token = o.tokenSesion;
  if (
    typeof token !== 'string' ||
    token.length < LIMITES_VOZ_LIVE.minTokenSesionChars ||
    token.length > LIMITES_VOZ_LIVE.maxTokenSesionChars ||
    /\s/.test(token) ||
    CONTROL_RE.test(token)
  )
    return mal('no-autenticado', 'Token de sesión no válido.', 'tokenSesion');
  if (!esObjeto(o.cliente)) return mal('mensaje-invalido', 'Falta el cliente.', 'cliente');
  const extraCliente = clavesExactas(o.cliente, ['plataforma', 'nombre', 'versionApp']);
  if (extraCliente) return mal('mensaje-invalido', 'Campo no conocido en cliente.', extraCliente);
  if (!unoDe(o.cliente.plataforma, PLATAFORMAS_VOZ_LIVE))
    return mal('mensaje-invalido', 'Plataforma no conocida.', 'plataforma');
  if (o.cliente.nombre !== undefined && !textoValido(o.cliente.nombre, 80))
    return mal('mensaje-invalido', 'Nombre de cliente no válido.', 'nombre');
  if (o.cliente.versionApp !== undefined && !textoValido(o.cliente.versionApp, 40))
    return mal('mensaje-invalido', 'Versión de cliente no válida.', 'versionApp');
  let capacidades: CapacidadesClienteVozLive | undefined;
  if (o.capacidades !== undefined) {
    const r = validarCapacidades(o.capacidades);
    if (!r.ok) return r;
    capacidades = r.valor;
  }
  let ts: number | undefined;
  if (o.ts !== undefined) {
    const r = marcaFresca(o.ts, ahoraMs, LIMITES_VOZ_LIVE.caducidadComandoMs);
    if (!r.ok) return r;
    ts = r.valor;
  }
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'hola',
    tokenSesion: token,
    cliente: {
      plataforma: o.cliente.plataforma,
      ...(o.cliente.nombre !== undefined ? { nombre: o.cliente.nombre as string } : {}),
      ...(o.cliente.versionApp !== undefined ? { versionApp: o.cliente.versionApp as string } : {}),
    },
    ...(capacidades !== undefined ? { capacidades } : {}),
    ...(ts !== undefined ? { ts } : {}),
  });
}

/** Cabecera común de los mensajes de cliente ligados a una llamada. */
function cabeceraLlamada(
  o: Objeto,
  permitidas: readonly string[],
  ahoraMs: number | undefined,
  caducidadMs: number = LIMITES_VOZ_LIVE.caducidadComandoMs,
): ResultadoVozLive<{ llamadaId: string; ts: number }> {
  const extra = clavesExactas(o, permitidas);
  if (extra) return mal('mensaje-invalido', 'Campo no conocido.', extra);
  if (!idValido(o.llamadaId)) return mal('mensaje-invalido', 'llamadaId no válido.', 'llamadaId');
  const ts = marcaFresca(o.ts, ahoraMs, caducidadMs);
  if (!ts.ok) return ts;
  return bien({ llamadaId: o.llamadaId, ts: ts.valor });
}

function validarPingPong(
  o: Objeto,
  tipo: 'ping' | 'pong',
  ahoraMs: number | undefined,
): ResultadoVozLive<PingVozLive | PongVozLive> {
  const extra = clavesExactas(o, ['v', 'tipo', 'ts', 'nonce']);
  if (extra) return mal('mensaje-invalido', 'Campo no conocido.', extra);
  // El ping mide latencia: su marca puede ser algo más vieja sin ser un ataque.
  const ts = marcaFresca(o.ts, ahoraMs, LIMITES_VOZ_LIVE.silencioMaximoMs);
  if (!ts.ok) return ts;
  if (o.nonce !== undefined && !idValido(o.nonce))
    return mal('mensaje-invalido', 'nonce no válido.', 'nonce');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo,
    ts: ts.valor,
    ...(o.nonce !== undefined ? { nonce: o.nonce as string } : {}),
  });
}

function validarClienteIniciarLlamada(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeClienteVozLive> {
  const c = cabeceraLlamada(o, ['v', 'tipo', 'llamadaId', 'ts', 'modo', 'idioma'], ahoraMs);
  if (!c.ok) return c;
  if (o.modo !== undefined && !unoDe(o.modo, ['manos-libres', 'pulsar-para-hablar'] as const))
    return mal('mensaje-invalido', 'Modo de llamada no conocido.', 'modo');
  if (
    o.idioma !== undefined &&
    (typeof o.idioma !== 'string' || !/^[a-z]{2,3}(-[A-Z]{2})?$/.test(o.idioma))
  )
    return mal('mensaje-invalido', 'Idioma no válido.', 'idioma');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'iniciar-llamada',
    ...c.valor,
    ...(o.modo !== undefined ? { modo: o.modo as IniciarLlamadaVozLive['modo'] } : {}),
    ...(o.idioma !== undefined ? { idioma: o.idioma as string } : {}),
  });
}

function validarClienteTerminarLlamada(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeClienteVozLive> {
  const c = cabeceraLlamada(o, ['v', 'tipo', 'llamadaId', 'ts', 'motivo'], ahoraMs);
  if (!c.ok) return c;
  if (
    o.motivo !== undefined &&
    !unoDe(o.motivo, ['usuario', 'error-cliente', 'sin-audio'] as const)
  )
    return mal('mensaje-invalido', 'Motivo de fin no conocido.', 'motivo');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'terminar-llamada',
    ...c.valor,
    ...(o.motivo !== undefined ? { motivo: o.motivo as TerminarLlamadaVozLive['motivo'] } : {}),
  });
}

function validarClienteAudio(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeClienteVozLive> {
  const c = cabeceraLlamada(
    o,
    [
      'v',
      'tipo',
      'llamadaId',
      'seq',
      'ts',
      'sampleRate',
      'codec',
      'canales',
      'duracionMs',
      'datosBase64',
      'binario',
    ],
    ahoraMs,
    LIMITES_VOZ_LIVE.caducidadChunkMs,
  );
  if (!c.ok) return c;
  const a = validarAudio(o, ahoraMs, LIMITES_VOZ_LIVE.caducidadChunkMs);
  if (!a.ok) return a;
  const { bytes: _bytes, ...audio } = a.valor;
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'audio',
    llamadaId: c.valor.llamadaId,
    ...audio,
  });
}

function validarClienteFinDeHabla(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeClienteVozLive> {
  const c = cabeceraLlamada(o, ['v', 'tipo', 'llamadaId', 'ts', 'ultimaSeq'], ahoraMs);
  if (!c.ok) return c;
  if (o.ultimaSeq !== undefined && !entero(o.ultimaSeq, 0, Number.MAX_SAFE_INTEGER))
    return mal('mensaje-invalido', 'ultimaSeq no válida.', 'ultimaSeq');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'fin-de-habla',
    ...c.valor,
    ...(o.ultimaSeq !== undefined ? { ultimaSeq: o.ultimaSeq as number } : {}),
  });
}

function validarClienteInterrumpir(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeClienteVozLive> {
  const c = cabeceraLlamada(
    o,
    ['v', 'tipo', 'llamadaId', 'ts', 'motivo', 'ultimaSeqOida'],
    ahoraMs,
  );
  if (!c.ok) return c;
  if (!unoDe(o.motivo, ['barge-in', 'boton', 'texto'] as const))
    return mal('mensaje-invalido', 'Motivo de interrupción no conocido.', 'motivo');
  if (o.ultimaSeqOida !== undefined && !entero(o.ultimaSeqOida, 0, Number.MAX_SAFE_INTEGER))
    return mal('mensaje-invalido', 'ultimaSeqOida no válida.', 'ultimaSeqOida');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'interrumpir',
    ...c.valor,
    motivo: o.motivo,
    ...(o.ultimaSeqOida !== undefined ? { ultimaSeqOida: o.ultimaSeqOida as number } : {}),
  });
}

function validarClienteTexto(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeClienteVozLive> {
  const c = cabeceraLlamada(o, ['v', 'tipo', 'llamadaId', 'ts', 'texto'], ahoraMs);
  if (!c.ok) return c;
  if (!textoValido(o.texto, LIMITES_VOZ_LIVE.maxTextoChars))
    return mal('mensaje-invalido', 'Texto no válido o demasiado largo.', 'texto');
  return bien({ v: VERSION_PROTOCOLO_VOZ_LIVE, tipo: 'texto', ...c.valor, texto: o.texto });
}

function validarClienteSilenciar(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeClienteVozLive> {
  const c = cabeceraLlamada(o, ['v', 'tipo', 'llamadaId', 'ts', 'silenciado'], ahoraMs);
  if (!c.ok) return c;
  if (typeof o.silenciado !== 'boolean')
    return mal('mensaje-invalido', 'silenciado debe ser booleano.', 'silenciado');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'silenciar',
    ...c.valor,
    silenciado: o.silenciado,
  });
}

function validarClienteReproduccion(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeClienteVozLive> {
  const c = cabeceraLlamada(
    o,
    ['v', 'tipo', 'llamadaId', 'turnoId', 'ts', 'estado', 'ultimaSeqOida'],
    ahoraMs,
  );
  if (!c.ok) return c;
  if (!idValido(o.turnoId)) return mal('mensaje-invalido', 'turnoId no válido.', 'turnoId');
  if (!unoDe(o.estado, ['empezada', 'terminada', 'interrumpida'] as const))
    return mal('mensaje-invalido', 'Estado de reproducción no conocido.', 'estado');
  if (o.ultimaSeqOida !== undefined && !entero(o.ultimaSeqOida, 0, Number.MAX_SAFE_INTEGER))
    return mal('mensaje-invalido', 'ultimaSeqOida no válida.', 'ultimaSeqOida');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'reproduccion',
    ...c.valor,
    turnoId: o.turnoId,
    estado: o.estado,
    ...(o.ultimaSeqOida !== undefined ? { ultimaSeqOida: o.ultimaSeqOida as number } : {}),
  });
}

function analizarClienteObjeto(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeClienteVozLive> {
  switch (o.tipo) {
    case 'hola':
      return validarHola(o, ahoraMs);
    case 'iniciar-llamada':
      return validarClienteIniciarLlamada(o, ahoraMs);
    case 'terminar-llamada':
      return validarClienteTerminarLlamada(o, ahoraMs);
    case 'audio':
      return validarClienteAudio(o, ahoraMs);
    case 'fin-de-habla':
      return validarClienteFinDeHabla(o, ahoraMs);
    case 'interrumpir':
      return validarClienteInterrumpir(o, ahoraMs);
    case 'texto':
      return validarClienteTexto(o, ahoraMs);
    case 'silenciar':
      return validarClienteSilenciar(o, ahoraMs);
    case 'reproduccion':
      return validarClienteReproduccion(o, ahoraMs);
    case 'ping':
    case 'pong':
      return validarPingPong(o, o.tipo, ahoraMs);
    default:
      return mal('mensaje-invalido', 'Tipo de mensaje de cliente no conocido.', 'tipo');
  }
}

function cabeceraTurno(
  o: Objeto,
  permitidas: readonly string[],
  ahoraMs: number | undefined,
): ResultadoVozLive<{ llamadaId: string; turnoId: string; ts: number }> {
  const c = cabeceraLlamada(o, permitidas, ahoraMs, LIMITES_VOZ_LIVE.silencioMaximoMs);
  if (!c.ok) return c;
  if (!idValido(o.turnoId)) return mal('mensaje-invalido', 'turnoId no válido.', 'turnoId');
  return bien({ ...c.valor, turnoId: o.turnoId });
}

function validarServidorBienvenida(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeServidorVozLive> {
  const extra = clavesExactas(o, ['v', 'tipo', 'sesionId', 'ts', 'caducaEn', 'estado', 'limites']);
  if (extra) return mal('mensaje-invalido', 'Campo no conocido en bienvenida.', extra);
  if (!idValido(o.sesionId)) return mal('mensaje-invalido', 'sesionId no válido.', 'sesionId');
  const ts = marcaFresca(o.ts, ahoraMs, LIMITES_VOZ_LIVE.silencioMaximoMs);
  if (!ts.ok) return ts;
  if (!entero(o.caducaEn, 0, Number.MAX_SAFE_INTEGER))
    return mal('mensaje-invalido', 'caducaEn no válido.', 'caducaEn');
  if (!unoDe(o.estado, ['escuchando', 'pensando', 'hablando'] as const))
    return mal('mensaje-invalido', 'Estado no conocido.', 'estado');
  if (!esObjeto(o.limites)) return mal('mensaje-invalido', 'Faltan los límites.', 'limites');
  const extraLim = clavesExactas(o.limites, [
    'maxAudioChunkBytes',
    'maxDuracionSesionMs',
    'maxBytesAudioSesion',
    'pingCadaMs',
  ]);
  if (extraLim) return mal('mensaje-invalido', 'Límite no conocido.', extraLim);
  const lim = o.limites;
  if (
    !entero(lim.maxAudioChunkBytes, 1, LIMITES_VOZ_LIVE.maxAudioChunkBytes) ||
    !entero(lim.maxDuracionSesionMs, 1, LIMITES_VOZ_LIVE.maxDuracionSesionMs) ||
    !entero(lim.maxBytesAudioSesion, 1, LIMITES_VOZ_LIVE.maxBytesAudioSesion) ||
    !entero(lim.pingCadaMs, 1_000, 60_000)
  )
    return mal('mensaje-invalido', 'Límites fuera de rango.', 'limites');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'bienvenida',
    sesionId: o.sesionId,
    ts: ts.valor,
    caducaEn: o.caducaEn,
    estado: o.estado,
    limites: {
      maxAudioChunkBytes: lim.maxAudioChunkBytes as number,
      maxDuracionSesionMs: lim.maxDuracionSesionMs as number,
      maxBytesAudioSesion: lim.maxBytesAudioSesion as number,
      pingCadaMs: lim.pingCadaMs as number,
    },
  });
}

function validarServidorEstado(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeServidorVozLive> {
  const c = cabeceraLlamada(
    o,
    ['v', 'tipo', 'llamadaId', 'ts', 'estado', 'turnoId'],
    ahoraMs,
    LIMITES_VOZ_LIVE.silencioMaximoMs,
  );
  if (!c.ok) return c;
  if (!unoDe(o.estado, ['escuchando', 'pensando', 'hablando'] as const))
    return mal('mensaje-invalido', 'Estado no conocido.', 'estado');
  if (o.turnoId !== undefined && !idValido(o.turnoId))
    return mal('mensaje-invalido', 'turnoId no válido.', 'turnoId');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'estado',
    ...c.valor,
    estado: o.estado,
    ...(o.turnoId !== undefined ? { turnoId: o.turnoId as string } : {}),
  });
}

function validarServidorFinal(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeServidorVozLive> {
  const c = cabeceraTurno(
    o,
    ['v', 'tipo', 'llamadaId', 'turnoId', 'seq', 'ts', 'texto', 'confianza'],
    ahoraMs,
  );
  if (!c.ok) return c;
  if (o.tipo === 'parcial' && o.confianza !== undefined)
    return mal('mensaje-invalido', 'Un parcial no lleva confianza.', 'confianza');
  if (!entero(o.seq, 0, Number.MAX_SAFE_INTEGER))
    return mal('mensaje-invalido', 'Seq no válida.', 'seq');
  if (!textoValido(o.texto, LIMITES_VOZ_LIVE.maxTextoChars, o.tipo === 'parcial'))
    return mal('mensaje-invalido', 'Texto de transcripción no válido.', 'texto');
  if (
    o.confianza !== undefined &&
    (typeof o.confianza !== 'number' || !(o.confianza >= 0 && o.confianza <= 1))
  )
    return mal('mensaje-invalido', 'Confianza fuera de 0..1.', 'confianza');
  const base = {
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    llamadaId: c.valor.llamadaId,
    turnoId: c.valor.turnoId,
    seq: o.seq,
    ts: c.valor.ts,
    texto: o.texto,
  };
  return o.tipo === 'parcial'
    ? bien({ ...base, tipo: 'parcial' as const })
    : bien({
        ...base,
        tipo: 'final' as const,
        ...(o.confianza !== undefined ? { confianza: o.confianza as number } : {}),
      });
}

function validarServidorRespuestaTexto(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeServidorVozLive> {
  const c = cabeceraTurno(
    o,
    ['v', 'tipo', 'llamadaId', 'turnoId', 'seq', 'ts', 'delta', 'fin'],
    ahoraMs,
  );
  if (!c.ok) return c;
  if (!entero(o.seq, 0, Number.MAX_SAFE_INTEGER))
    return mal('mensaje-invalido', 'Seq no válida.', 'seq');
  if (!textoValido(o.delta, LIMITES_VOZ_LIVE.maxDeltaChars, true))
    return mal('mensaje-invalido', 'Delta de respuesta no válido.', 'delta');
  if (typeof o.fin !== 'boolean') return mal('mensaje-invalido', 'fin debe ser booleano.', 'fin');
  if (!o.fin && o.delta.length === 0)
    return mal('mensaje-invalido', 'Delta vacío sin fin.', 'delta');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'respuesta-texto',
    llamadaId: c.valor.llamadaId,
    turnoId: c.valor.turnoId,
    seq: o.seq,
    ts: c.valor.ts,
    delta: o.delta,
    fin: o.fin,
  });
}

function validarServidorAudioTts(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeServidorVozLive> {
  const c = cabeceraTurno(
    o,
    [
      'v',
      'tipo',
      'llamadaId',
      'turnoId',
      'seq',
      'ts',
      'sampleRate',
      'codec',
      'canales',
      'duracionMs',
      'datosBase64',
      'binario',
      'texto',
    ],
    ahoraMs,
  );
  if (!c.ok) return c;
  const a = validarAudio(o, ahoraMs, LIMITES_VOZ_LIVE.silencioMaximoMs);
  if (!a.ok) return a;
  if (o.texto !== undefined && !textoValido(o.texto, LIMITES_VOZ_LIVE.maxDeltaChars))
    return mal('mensaje-invalido', 'Texto del chunk TTS no válido.', 'texto');
  const { bytes: _bytes, ...audio } = a.valor;
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'audio-tts',
    llamadaId: c.valor.llamadaId,
    turnoId: c.valor.turnoId,
    ...audio,
    ...(o.texto !== undefined ? { texto: o.texto as string } : {}),
  });
}

function validarServidorInterrumpido(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeServidorVozLive> {
  const c = cabeceraLlamada(
    o,
    ['v', 'tipo', 'llamadaId', 'ts', 'turnoId', 'motivo'],
    ahoraMs,
    LIMITES_VOZ_LIVE.silencioMaximoMs,
  );
  if (!c.ok) return c;
  if (o.turnoId !== undefined && !idValido(o.turnoId))
    return mal('mensaje-invalido', 'turnoId no válido.', 'turnoId');
  if (!unoDe(o.motivo, ['barge-in', 'boton', 'texto', 'servidor'] as const))
    return mal('mensaje-invalido', 'Motivo no conocido.', 'motivo');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'interrumpido',
    ...c.valor,
    motivo: o.motivo,
    ...(o.turnoId !== undefined ? { turnoId: o.turnoId as string } : {}),
  });
}

function validarServidorFinRespuesta(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeServidorVozLive> {
  const c = cabeceraTurno(o, ['v', 'tipo', 'llamadaId', 'turnoId', 'ts'], ahoraMs);
  if (!c.ok) return c;
  return bien({ v: VERSION_PROTOCOLO_VOZ_LIVE, tipo: 'fin-respuesta', ...c.valor });
}

function validarServidorLlamadaTerminada(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeServidorVozLive> {
  const c = cabeceraLlamada(
    o,
    ['v', 'tipo', 'llamadaId', 'ts', 'motivo'],
    ahoraMs,
    LIMITES_VOZ_LIVE.silencioMaximoMs,
  );
  if (!c.ok) return c;
  if (
    !unoDe(o.motivo, [
      'usuario',
      'servidor',
      'presupuesto-agotado',
      'sin-actividad',
      'error',
    ] as const)
  )
    return mal('mensaje-invalido', 'Motivo de fin no conocido.', 'motivo');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'llamada-terminada',
    ...c.valor,
    motivo: o.motivo,
  });
}

function validarServidorAviso(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeServidorVozLive> {
  const extra = clavesExactas(o, ['v', 'tipo', 'ts', 'codigo', 'mensaje', 'restanteMs']);
  if (extra) return mal('mensaje-invalido', 'Campo no conocido en aviso.', extra);
  const ts = marcaFresca(o.ts, ahoraMs, LIMITES_VOZ_LIVE.silencioMaximoMs);
  if (!ts.ok) return ts;
  if (
    !unoDe(o.codigo, ['presupuesto-casi-agotado', 'sesion-caduca-pronto', 'audio-tarde'] as const)
  )
    return mal('mensaje-invalido', 'Código de aviso no conocido.', 'codigo');
  if (!textoValido(o.mensaje, 300))
    return mal('mensaje-invalido', 'Mensaje de aviso no válido.', 'mensaje');
  if (o.restanteMs !== undefined && !entero(o.restanteMs, 0, LIMITES_VOZ_LIVE.maxDuracionSesionMs))
    return mal('mensaje-invalido', 'restanteMs fuera de rango.', 'restanteMs');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'aviso',
    ts: ts.valor,
    codigo: o.codigo,
    mensaje: o.mensaje,
    ...(o.restanteMs !== undefined ? { restanteMs: o.restanteMs as number } : {}),
  });
}

function validarServidorError(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeServidorVozLive> {
  const extra = clavesExactas(o, ['v', 'tipo', 'ts', 'codigo', 'mensaje', 'fatal', 'llamadaId']);
  if (extra) return mal('mensaje-invalido', 'Campo no conocido en error.', extra);
  const ts = marcaFresca(o.ts, ahoraMs, LIMITES_VOZ_LIVE.silencioMaximoMs);
  if (!ts.ok) return ts;
  if (!unoDe(o.codigo, CODIGOS_ERROR_VOZ_LIVE))
    return mal('mensaje-invalido', 'Código de error no conocido.', 'codigo');
  if (!textoValido(o.mensaje, 300))
    return mal('mensaje-invalido', 'Mensaje de error no válido.', 'mensaje');
  if (typeof o.fatal !== 'boolean')
    return mal('mensaje-invalido', 'fatal debe ser booleano.', 'fatal');
  if (o.llamadaId !== undefined && !idValido(o.llamadaId))
    return mal('mensaje-invalido', 'llamadaId no válido.', 'llamadaId');
  return bien({
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'error',
    ts: ts.valor,
    codigo: o.codigo,
    mensaje: o.mensaje,
    fatal: o.fatal,
    ...(o.llamadaId !== undefined ? { llamadaId: o.llamadaId as string } : {}),
  });
}

function analizarServidorObjeto(
  o: Objeto,
  ahoraMs: number | undefined,
): ResultadoVozLive<MensajeServidorVozLive> {
  switch (o.tipo) {
    case 'bienvenida':
      return validarServidorBienvenida(o, ahoraMs);
    case 'estado':
      return validarServidorEstado(o, ahoraMs);
    case 'parcial':
    case 'final':
      return validarServidorFinal(o, ahoraMs);
    case 'respuesta-texto':
      return validarServidorRespuestaTexto(o, ahoraMs);
    case 'audio-tts':
      return validarServidorAudioTts(o, ahoraMs);
    case 'interrumpido':
      return validarServidorInterrumpido(o, ahoraMs);
    case 'fin-respuesta':
      return validarServidorFinRespuesta(o, ahoraMs);
    case 'llamada-terminada':
      return validarServidorLlamadaTerminada(o, ahoraMs);
    case 'aviso':
      return validarServidorAviso(o, ahoraMs);
    case 'error':
      return validarServidorError(o, ahoraMs);
    case 'ping':
    case 'pong':
      return validarPingPong(o, o.tipo, ahoraMs);
    default:
      return mal('mensaje-invalido', 'Tipo de mensaje de servidor no conocido.', 'tipo');
  }
}

function analizar<T>(
  entrada: unknown,
  opciones: OpcionesAnalisisVozLive | undefined,
  analizarObjeto: (o: Objeto, ahoraMs: number | undefined) => ResultadoVozLive<T>,
): ResultadoVozLive<T> {
  try {
    let valor: unknown = entrada;
    if (typeof entrada === 'string') {
      if (new TextEncoder().encode(entrada).length > LIMITES_VOZ_LIVE.maxMensajeBytes)
        return mal('chunk-demasiado-grande', 'Mensaje demasiado grande.');
      try {
        valor = JSON.parse(entrada) as unknown;
      } catch {
        return mal('mensaje-invalido', 'El mensaje no es JSON válido.');
      }
    }
    if (!esObjeto(valor)) return mal('mensaje-invalido', 'El mensaje debe ser un objeto JSON.');
    if (valor.v !== VERSION_PROTOCOLO_VOZ_LIVE)
      return mal(
        'version-no-soportada',
        `Versión de protocolo no soportada; se esperaba la ${VERSION_PROTOCOLO_VOZ_LIVE}.`,
        'v',
      );
    if (typeof valor.tipo !== 'string')
      return mal('mensaje-invalido', 'Falta el tipo de mensaje.', 'tipo');
    const ahoraMs = opciones?.ahoraMs;
    if (ahoraMs !== undefined && !Number.isFinite(ahoraMs))
      return mal('interno', 'Reloj de validación no válido.');
    return analizarObjeto(valor, ahoraMs);
  } catch {
    // Un getter hostil o un objeto circular no deben tumbar el servidor.
    return mal('mensaje-invalido', 'El mensaje no se ha podido analizar.');
  }
}

/**
 * Analiza un mensaje del cliente (JSON en texto o ya parseado). Nunca lanza:
 * lo que no encaje vuelve como `{ ok: false, error }` sin eco del payload.
 */
export function analizarMensajeCliente(
  entrada: unknown,
  opciones?: OpcionesAnalisisVozLive,
): ResultadoVozLive<MensajeClienteVozLive> {
  return analizar(entrada, opciones, analizarClienteObjeto);
}

/** Lo mismo para mensajes del servidor: el cliente también valida fail-closed. */
export function analizarMensajeServidor(
  entrada: unknown,
  opciones?: OpcionesAnalisisVozLive,
): ResultadoVozLive<MensajeServidorVozLive> {
  return analizar(entrada, opciones, analizarServidorObjeto);
}

/**
 * Valida el marco binario que sigue a un chunk declarado con `binario: true`.
 * Solo el tamaño: el contenido lo juzga el STT/TTS, no el protocolo.
 */
export function validarMarcoBinario(bytes: number): ResultadoVozLive<number> {
  if (!entero(bytes, 1, Number.MAX_SAFE_INTEGER))
    return mal('mensaje-invalido', 'Marco binario vacío o no válido.');
  if (bytes > LIMITES_VOZ_LIVE.maxAudioChunkBytes)
    return mal('chunk-demasiado-grande', 'Marco binario demasiado grande.');
  return bien(bytes);
}

/* ------------------------------------------------------ máquina de estados */

export type EstadoLlamadaVozLive =
  | 'idle'
  | 'conectando'
  | 'escuchando'
  | 'pensando'
  | 'hablando'
  | 'terminada'
  | 'error';

export type EventoLlamadaVozLive =
  | 'conectar'
  | 'autenticada'
  | 'fin-de-habla'
  | 'texto'
  | 'empezar-a-hablar'
  | 'sin-respuesta'
  | 'fin-respuesta'
  | 'interrumpir'
  | 'terminar'
  | 'desconectar'
  | 'fallo'
  | 'reiniciar';

const TRANSICIONES: Record<
  EstadoLlamadaVozLive,
  Partial<Record<EventoLlamadaVozLive, EstadoLlamadaVozLive>>
> = {
  idle: { conectar: 'conectando' },
  conectando: {
    autenticada: 'escuchando',
    terminar: 'terminada',
    desconectar: 'terminada',
    fallo: 'error',
  },
  escuchando: {
    'fin-de-habla': 'pensando',
    texto: 'pensando',
    terminar: 'terminada',
    desconectar: 'terminada',
    fallo: 'error',
  },
  pensando: {
    'empezar-a-hablar': 'hablando',
    'sin-respuesta': 'escuchando',
    // Barge-in también mientras piensa: lo pensado se descarta y se escucha.
    interrumpir: 'escuchando',
    terminar: 'terminada',
    desconectar: 'terminada',
    fallo: 'error',
  },
  hablando: {
    'fin-respuesta': 'escuchando',
    interrumpir: 'escuchando',
    terminar: 'terminada',
    desconectar: 'terminada',
    fallo: 'error',
  },
  terminada: { reiniciar: 'idle' },
  error: { reiniciar: 'idle' },
};

/** Transición pura: lo inválido se rechaza, no se ignora ni se fuerza. */
export function transicionarLlamada(
  estado: EstadoLlamadaVozLive,
  evento: EventoLlamadaVozLive,
): ResultadoVozLive<EstadoLlamadaVozLive> {
  const siguiente = TRANSICIONES[estado]?.[evento];
  if (siguiente === undefined)
    return mal('estado-invalido', `No se puede «${evento}» estando en «${estado}».`);
  return bien(siguiente);
}

export function eventosValidosLlamada(
  estado: EstadoLlamadaVozLive,
): readonly EventoLlamadaVozLive[] {
  return Object.keys(TRANSICIONES[estado] ?? {}) as EventoLlamadaVozLive[];
}

export function esEstadoTerminalLlamada(estado: EstadoLlamadaVozLive): boolean {
  return estado === 'terminada' || estado === 'error';
}

/** Barge-in solo tiene sentido cortando pensamiento o voz, no escuchando. */
export function puedeInterrumpirLlamada(estado: EstadoLlamadaVozLive): boolean {
  return estado === 'pensando' || estado === 'hablando';
}

/* ------------------------------------------- sesión: seq, presupuesto, vida */

/**
 * Estado contable de una llamada, inmutable: cada validación devuelve el
 * estado siguiente o un error, sin tocar el anterior. El servidor guarda uno
 * por llamada; el cliente puede llevar el suyo para no mandar de más.
 */
export interface EstadoSesionVozLive {
  llamadaId: string;
  inicioMs: number;
  /** Última seq de audio del cliente aceptada; null si aún ninguna. */
  ultimaSeqAudio: number | null;
  bytesAudio: number;
  duracionAudioMs: number;
  ultimoMensajeMs: number;
}

export function crearEstadoSesionVozLive(llamadaId: string, inicioMs: number): EstadoSesionVozLive {
  return {
    llamadaId,
    inicioMs,
    ultimaSeqAudio: null,
    bytesAudio: 0,
    duracionAudioMs: 0,
    ultimoMensajeMs: inicioMs,
  };
}

/** ¿La llamada sigue viva en `ahoraMs` (duración y silencio)? */
export function sesionVivaVozLive(
  sesion: EstadoSesionVozLive,
  ahoraMs: number,
): ResultadoVozLive<true> {
  if (!Number.isFinite(ahoraMs) || ahoraMs < sesion.inicioMs)
    return mal('interno', 'Reloj de sesión no válido.');
  if (ahoraMs - sesion.inicioMs > LIMITES_VOZ_LIVE.maxDuracionSesionMs)
    return mal('presupuesto-agotado', 'La llamada ha llegado a su duración máxima.');
  if (ahoraMs - sesion.ultimoMensajeMs > LIMITES_VOZ_LIVE.silencioMaximoMs)
    return mal('mensaje-caducado', 'La llamada lleva demasiado tiempo en silencio.');
  return bien(true);
}

/**
 * Acepta un chunk de audio del cliente en la sesión: misma llamada, seq
 * estrictamente creciente (huecos sí, repetidas o hacia atrás no), dentro de
 * presupuesto de bytes y de vida de la llamada. `bytesMarcoBinario` es el
 * tamaño del marco binario cuando el chunk se declaró `binario: true`.
 */
export function registrarAudioEnSesion(
  sesion: EstadoSesionVozLive,
  chunk: AudioClienteVozLive,
  ahoraMs: number,
  bytesMarcoBinario?: number,
): ResultadoVozLive<EstadoSesionVozLive> {
  if (chunk.llamadaId !== sesion.llamadaId)
    return mal('llamada-no-encontrada', 'El chunk es de otra llamada.', 'llamadaId');
  const viva = sesionVivaVozLive(sesion, ahoraMs);
  if (!viva.ok) return viva;
  if (sesion.ultimaSeqAudio !== null) {
    if (chunk.seq <= sesion.ultimaSeqAudio)
      return mal('seq-no-monotona', 'Seq de audio repetida o hacia atrás.', 'seq');
    if (chunk.seq - sesion.ultimaSeqAudio > LIMITES_VOZ_LIVE.maxSaltoSeq)
      return mal('seq-no-monotona', 'Salto de seq de audio absurdo.', 'seq');
  }
  let bytes: number;
  if (chunk.binario === true) {
    if (bytesMarcoBinario === undefined)
      return mal('mensaje-invalido', 'Chunk binario sin marco binario.', 'binario');
    const marco = validarMarcoBinario(bytesMarcoBinario);
    if (!marco.ok) return marco;
    bytes = marco.valor;
  } else {
    if (bytesMarcoBinario !== undefined)
      return mal('mensaje-invalido', 'Chunk en base64 con marco binario de más.', 'binario');
    bytes = bytesDeBase64(chunk.datosBase64 ?? '');
    if (bytes === 0 || bytes > LIMITES_VOZ_LIVE.maxAudioChunkBytes)
      return mal('chunk-demasiado-grande', 'Chunk de audio fuera de tamaño.', 'datosBase64');
  }
  if (sesion.bytesAudio + bytes > LIMITES_VOZ_LIVE.maxBytesAudioSesion)
    return mal('presupuesto-agotado', 'Presupuesto de audio de la llamada agotado.');
  return bien({
    ...sesion,
    ultimaSeqAudio: chunk.seq,
    bytesAudio: sesion.bytesAudio + bytes,
    duracionAudioMs: sesion.duracionAudioMs + chunk.duracionMs,
    ultimoMensajeMs: ahoraMs,
  });
}

/** Marca actividad (ping, comando…) sin gastar presupuesto de audio. */
export function registrarActividadEnSesion(
  sesion: EstadoSesionVozLive,
  ahoraMs: number,
): ResultadoVozLive<EstadoSesionVozLive> {
  const viva = sesionVivaVozLive(sesion, ahoraMs);
  if (!viva.ok) return viva;
  return bien({ ...sesion, ultimoMensajeMs: ahoraMs });
}

/** Presupuesto que queda, para avisar antes de cortar (`aviso`). */
export function presupuestoRestanteVozLive(
  sesion: EstadoSesionVozLive,
  ahoraMs: number,
): { restanteMs: number; restanteBytesAudio: number } {
  return {
    restanteMs: Math.max(0, LIMITES_VOZ_LIVE.maxDuracionSesionMs - (ahoraMs - sesion.inicioMs)),
    restanteBytesAudio: Math.max(0, LIMITES_VOZ_LIVE.maxBytesAudioSesion - sesion.bytesAudio),
  };
}

/* ------------------------------------------------ serialización y redacción */

const CLAVES_SECRETAS = new Set([
  'tokensesion',
  'token',
  'authorization',
  'autorizacion',
  'password',
  'contrasena',
  'secret',
  'secreto',
  'cookie',
]);

const MAX_TEXTO_LOG = 120;

/**
 * Copia apta para registros: secretos redactados a cualquier profundidad,
 * audio en base64 sustituido por su tamaño y textos recortados. Lo que no se
 * entiende se describe, no se vuelca tal cual.
 */
function redactarObjetoParaLog(valor: Objeto, profundidad: number): Objeto {
  const salida: Objeto = {};
  for (const [clave, v] of Object.entries(valor)) {
    if (CLAVES_SECRETAS.has(clave.toLowerCase())) salida[clave] = '[redactado]';
    else if (clave === 'datosBase64' && typeof v === 'string')
      salida[clave] = `[audio ${bytesDeBase64(v)} bytes]`;
    else salida[clave] = redactarParaLog(v, profundidad + 1);
  }
  return salida;
}

export function redactarParaLog(valor: unknown, profundidad = 0): unknown {
  if (typeof valor === 'string')
    return valor.length > MAX_TEXTO_LOG ? `${valor.slice(0, MAX_TEXTO_LOG)}…` : valor;
  if (valor === null || typeof valor === 'number' || typeof valor === 'boolean') return valor;
  if (profundidad >= 4) return '[…]';
  if (Array.isArray(valor))
    return valor.slice(0, 20).map((x) => redactarParaLog(x, profundidad + 1));
  if (esObjeto(valor)) return redactarObjetoParaLog(valor, profundidad);
  return `[${typeof valor}]`;
}

/** JSON para el registro: nunca lleva el token de sesión ni el audio. */
export function serializarParaLog(mensaje: unknown): string {
  try {
    return JSON.stringify(redactarParaLog(mensaje));
  } catch {
    return '"[mensaje no serializable]"';
  }
}

/**
 * JSON para el cable, validando antes: un mensaje que no pasaría el análisis
 * del otro lado no sale. Ojo: el `hola` válido sí lleva su token de sesión,
 * porque es su trabajo; para registrar, `serializarParaLog`.
 */
export function serializarMensajeCliente(mensaje: MensajeClienteVozLive): ResultadoVozLive<string> {
  const r = analizarMensajeCliente(mensaje);
  if (!r.ok) return r;
  return bien(JSON.stringify(r.valor));
}

export function serializarMensajeServidor(
  mensaje: MensajeServidorVozLive,
): ResultadoVozLive<string> {
  const r = analizarMensajeServidor(mensaje);
  if (!r.ok) return r;
  return bien(JSON.stringify(r.valor));
}

/** Error listo para mandar al cliente, con el código del protocolo. */
export function mensajeErrorVozLive(
  error: ErrorVozLive,
  ahoraMs: number,
  opciones?: { fatal?: boolean; llamadaId?: string },
): ErrorServidorVozLive {
  return {
    v: VERSION_PROTOCOLO_VOZ_LIVE,
    tipo: 'error',
    ts: ahoraMs,
    codigo: error.codigo,
    mensaje: error.mensaje.slice(0, 300),
    fatal: opciones?.fatal ?? false,
    ...(opciones?.llamadaId !== undefined ? { llamadaId: opciones.llamadaId } : {}),
  };
}
