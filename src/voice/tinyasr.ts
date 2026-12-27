/**
 * TinyASR (github.com/dkaraush/tinyasr) como oído local opcional.
 *
 * Por qué existe esto: la nota de voz de Telegram la transcribe whisper-large-v3-turbo
 * en el PC, y eso son 1,1 GB de descarga, ~3 GB de RAM y 2,5-3,5 s por nota corta. TinyASR
 * hace el mismo trabajo con un modelo de 32 MB (36,9 MB ya descomprimido), ~40 MB de RAM
 * y, medido en este portátil, 9x tiempo real (20 s de audio en 2,2 s). No sustituye a turbo
 * por precisión —en nombres propios turbo sigue oyendo mejor— sino que da una primera nota
 * rápida tras arrancar, cuando turbo aún no está en memoria, y una salida cuando el PC va
 * justo de RAM o en modo ahorro.
 *
 * Cómo se ejecuta sin compilador: el repositorio publica el WebAssembly ya compilado y
 * Node lo carga igual que un navegador (`WebAssembly.instantiate` + la API C de
 * `include/tinyasr.h`). Nada de rustup ni de MSVC en el PC de Nico, y de paso se evita la
 * guerra de DLLs de onnxruntime que ya rompió la voz una vez en Windows (sherpa 1.28
 * contra whisper 1.30): aquí no hay DLL, los núcleos SIMD van dentro del .wasm.
 *
 * Licencia: tinyasr, modelos incluidos, es GPL-3.0-or-later. Por eso NO se copia nada al
 * repositorio (que es MIT): el .wasm y los modelos se descargan en tiempo de ejecución,
 * fijados por commit y comprobados con su SHA-256. Lo que se distribuye sigue siendo
 * nuestro; quien los baja es el usuario, en su máquina. Si algún día se empaqueta el .wasm
 * o un modelo dentro de un instalador, ese paquete pasa a ser GPL-3.0 entero.
 *
 * Apagado por defecto: `PA_STT_TINYASR=1` (o `PA_STT=tinyasr`). Con cualquier fallo
 * (descarga, SHA, modelo, idioma) se cae a whisper, que es el de siempre.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { log } from '../log.js';
import { paths } from '../paths.js';
import { looksSilent, resampleLinear } from './audio.js';
import { decodeForWhisper } from './decode.js';
import { type Stt, SttError, type SttResult, SttSilence } from './stt-tipos.js';

/**
 * Versión exacta de tinyasr que se usa: el commit, no `main`. `main` cambia la API (la
 * v10 de este mismo mes hizo obligatorio un solo idioma por reconocimiento) y un
 * `main` movido cambiaría el comportamiento de Asistenta sin que nadie toque nada.
 */
export const TINYASR_COMMIT = '39021c5372df3d311c9968583c60331e03ab097b';

/** De dónde se baja cada fichero, con su huella. Tamaños y SHA-256 medidos el 27-dic-2026. */
export const TINYASR_ARCHIVOS = {
  wasm: {
    nombre: 'tinyasr.wasm',
    ruta: 'web/tinyasr.wasm',
    sha256: 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7',
    bytes: 885_977,
  },
  modelo: {
    // en-es-it-pt: los cuatro idiomas que Nico usa de verdad (castellano, inglés, y de
    // paso italiano y portugués). Un modelo por familia de idiomas, ~30 MB cada uno.
    nombre: 'en-es-it-pt.tzf.gz',
    ruta: 'models/en-es-it-pt.tzf.gz',
    sha256: '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20',
    bytes: 32_201_841,
  },
  vad: {
    nombre: 'silero_vad.onnx.gz',
    ruta: 'models/silero_vad.onnx.gz',
    sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
    bytes: 1_936_861,
  },
} as const;

export type TinyasrArchivo = keyof typeof TINYASR_ARCHIVOS;

const BASE_URL = 'https://raw.githubusercontent.com/dkaraush/tinyasr';

/** Idioma con el que se transcribe si no se dice otro. Un solo idioma por reconocimiento. */
export const TINYASR_IDIOMA_POR_DEFECTO = 'es';

/** Muestras por bloque que se empujan al motor: 1 s. Cada bloque bloquea el bucle ~110 ms. */
const MUESTRAS_POR_BLOQUE = 16_000;

export interface TinyasrContexto {
  /** Título (prioridad máxima en el sesgo de contexto de tinyasr). */
  titulo?: string;
  /** Descripción o bio. */
  descripcion?: string;
  /** Texto libre con los nombres que se quieren favorecer («Chochi», «Movistar»…). */
  pie?: string;
  /** Fuerza del sesgo; 0 deja la de la librería (1,5). */
  fuerza?: number;
}

/** Lo que se usa del motor: la API del .wasm ya envuelta, sin punteros. */
export interface MotorTinyasr {
  /** Milisegundos de audio que la librería pide por paso de streaming. */
  readonly chunkMs: number;
  /** Códigos de idioma del modelo cargado (`es`, `en`, `it`, `pt`…). */
  readonly idiomas: string[];
  transcribir(
    pcm: Float32Array,
    opts?: {
      idioma?: string;
      beam?: number;
      contexto?: TinyasrContexto;
      /** Se llama entre bloques para no dejar el bucle de Node parado un segundo entero. */
      ceder?: () => Promise<void>;
    },
  ): Promise<string>;
  liberar(): void;
}

export interface TinyasrDeps {
  env?: NodeJS.ProcessEnv;
  /** Para tests: manifiesto con ficheros pequeños en vez del de verdad. */
  archivos?: typeof TINYASR_ARCHIVOS;
  /** Carpeta donde viven el .wasm y los modelos (por defecto `<models>/tinyasr`). */
  dir?: string;
  /** Para tests: no baja nada, sólo comprueba lo que ya hay. */
  sinRed?: boolean;
  buscar?: typeof fetch;
  /** Para tests: motor ya montado (se salta el .wasm y los ficheros). */
  motor?: () => Promise<MotorTinyasr>;
}

/** `PA_STT_TINYASR=1` o `PA_STT=tinyasr`; cualquier otra cosa lo deja apagado. */
export function tinyasrHabilitado(env: NodeJS.ProcessEnv = process.env): boolean {
  const suelto = (env.PA_STT_TINYASR ?? '').trim().toLowerCase();
  if (suelto === '1' || suelto === 'true' || suelto === 'si' || suelto === 'sí') return true;
  if (suelto === '0' || suelto === 'false' || suelto === 'no') return false;
  return (env.PA_STT ?? '').trim().toLowerCase() === 'tinyasr';
}

/** El idioma de la nota: `PA_STT_TINYASR_LANG` o castellano. */
export function tinyasrIdioma(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.PA_STT_TINYASR_LANG ?? '').trim();
  return raw || TINYASR_IDIOMA_POR_DEFECTO;
}

/** El sesgo de contexto opcional, en texto libre (`PA_STT_TINYASR_CONTEXTO`). */
export function tinyasrContexto(env: NodeJS.ProcessEnv = process.env): TinyasrContexto | null {
  const texto = (env.PA_STT_TINYASR_CONTEXTO ?? '').trim();
  return texto ? { descripcion: texto } : null;
}

/** Carpeta de tinyasr: dentro de la de modelos, para que el backup y el `/olvida` la vean. */
export function tinyasrDir(root: string = paths.models): string {
  return join(root, 'tinyasr');
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Comprueba que un fichero está entero y es el que se espera. Un fichero a medias (corte de
 * red, disco lleno) se detecta aquí y se vuelve a bajar, en vez de reventar dentro del .wasm.
 */
export function tinyasrFicheroOk(
  ruta: string,
  esperado: { sha256: string; bytes: number },
): boolean {
  try {
    if (!existsSync(ruta)) return false;
    if (statSync(ruta).size !== esperado.bytes) return false;
    return sha256(readFileSync(ruta)) === esperado.sha256;
  } catch {
    return false;
  }
}

/**
 * Deja el .wasm y los modelos en `dir`, bajando sólo lo que falte o no cuadre. Se escribe a
 * un `.part` y se renombra al final: un corte a mitad nunca deja un fichero con el nombre
 * bueno y el contenido malo.
 */
export async function prepararTinyasr(
  deps: TinyasrDeps = {},
): Promise<{ dir: string; descargado: boolean }> {
  const dir = deps.dir ?? tinyasrDir();
  mkdirSync(dir, { recursive: true });
  const buscar = deps.buscar ?? fetch;
  const archivos = deps.archivos ?? TINYASR_ARCHIVOS;
  let descargado = false;

  for (const [clave, f] of Object.entries(archivos) as Array<
    [TinyasrArchivo, (typeof TINYASR_ARCHIVOS)[TinyasrArchivo]]
  >) {
    const destino = join(dir, f.nombre);
    if (tinyasrFicheroOk(destino, f)) continue;
    if (deps.sinRed) {
      throw new SttError(
        `falta el oído pequeño (${f.nombre}) y no puedo bajarlo ahora: quita PA_STT_TINYASR o conecta internet una vez`,
      );
    }
    const url = `${BASE_URL}/${TINYASR_COMMIT}/${f.ruta}`;
    log.info('tinyasr download', { clave, url });
    let respuesta: Response;
    try {
      respuesta = await buscar(url);
    } catch (err) {
      throw new SttError(`no pude bajar ${f.nombre} (${mensajeCorto(err)})`);
    }
    if (!respuesta.ok) {
      throw new SttError(`no pude bajar ${f.nombre} (HTTP ${respuesta.status})`);
    }
    const bytes = Buffer.from(await respuesta.arrayBuffer());
    const obtenido = sha256(bytes);
    if (obtenido !== f.sha256 || bytes.length !== f.bytes) {
      // Un fichero que no cuadra no se guarda: mejor un error claro que un modelo raro.
      throw new SttError(
        `el ${f.nombre} descargado no cuadra (sha256 ${obtenido.slice(0, 12)}…, esperaba ${f.sha256.slice(0, 12)}…)`,
      );
    }
    const parcial = `${destino}.part`;
    writeFileSync(parcial, bytes);
    renameSync(parcial, destino);
    descargado = true;
  }
  return { dir, descargado };
}

function mensajeCorto(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  return m.split('\n')[0]?.slice(0, 160) ?? '';
}

interface ExportsWasm {
  memory: WebAssembly.Memory;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_load(a: number, an: number, v: number, vn: number, err: number, en: number): number;
  tinyasr_free(m: number): void;
  tinyasr_chunk_ms(m: number): number;
  tinyasr_lang_count(m: number): number;
  tinyasr_lang(m: number, i: number): number;
  tinyasr_file_new(m: number, lang: number, beam: number, err: number, en: number): number;
  tinyasr_file_push(f: number, pcm: number, n: number): void;
  tinyasr_file_finish(f: number): void;
  tinyasr_file_next(f: number): number;
  tinyasr_file_set_context(
    f: number,
    titulo: number,
    descripcion: number,
    pie: number,
    fuerza: number,
  ): void;
  tinyasr_file_free(f: number): void;
}

/**
 * Monta el motor desde los ficheros de `dir`. El .wasm se instancia una vez y se queda en
 * memoria: cargar el modelo tarda ~190 ms y transcribir no lo vuelve a tocar.
 */
export async function crearMotorTinyasr(dir: string): Promise<MotorTinyasr> {
  const wasmBytes = readFileSync(join(dir, TINYASR_ARCHIVOS.wasm.nombre));
  const { instance } = await WebAssembly.instantiate(wasmBytes, {
    // El .wasm de una hebra sólo pide el reloj; los núcleos SIMD van dentro.
    env: { now: () => performance.now() / 1000 },
  });
  const ex = instance.exports as unknown as ExportsWasm;
  const vista = (): Uint8Array => new Uint8Array(ex.memory.buffer);
  const copiar = (bytes: Uint8Array): number => {
    const p = ex.tinyasr_alloc(bytes.length);
    if (!p) throw new SttError('sin memoria para cargar el oído pequeño');
    vista().set(bytes, p);
    return p;
  };
  const leerCadena = (p: number): string => {
    if (!p) return '';
    const m = vista();
    let fin = p;
    while (m[fin] !== 0) fin++;
    return new TextDecoder().decode(m.subarray(p, fin));
  };

  const asr = gunzipSync(readFileSync(join(dir, TINYASR_ARCHIVOS.modelo.nombre)));
  const vad = gunzipSync(readFileSync(join(dir, TINYASR_ARCHIVOS.vad.nombre)));
  const pAsr = copiar(asr);
  const pVad = copiar(vad);
  const err = ex.tinyasr_alloc(512);
  const modelos = ex.tinyasr_load(pAsr, asr.length, pVad, vad.length, err, 512);
  // tinyasr_load copia los modelos: los búferes de entrada ya no hacen falta.
  ex.tinyasr_dealloc(pAsr, asr.length);
  ex.tinyasr_dealloc(pVad, vad.length);
  if (!modelos) {
    const detalle = leerCadena(err);
    ex.tinyasr_dealloc(err, 512);
    throw new SttError(`el modelo de voz no cargó (${detalle || 'sin detalle'})`);
  }
  const idiomas = Array.from({ length: ex.tinyasr_lang_count(modelos) }, (_, i) =>
    leerCadena(ex.tinyasr_lang(modelos, i)),
  );
  ex.tinyasr_dealloc(err, 512);
  log.info('tinyasr loaded', { idiomas, chunkMs: ex.tinyasr_chunk_ms(modelos) });

  /** Sesgo de contexto: los nombres que se quieren favorecer («Chochi», «Movistar»…). */
  const aplicarContexto = (f: number, ctx?: TinyasrContexto): void => {
    if (!ctx || (!ctx.titulo && !ctx.descripcion && !ctx.pie)) return;
    const reservar = (texto?: string): number =>
      texto ? copiar(Buffer.from(`${texto}\0`, 'utf8')) : 0;
    const reservas: Array<[string | undefined, number]> = [
      [ctx.titulo, reservar(ctx.titulo)],
      [ctx.descripcion, reservar(ctx.descripcion)],
      [ctx.pie, reservar(ctx.pie)],
    ];
    ex.tinyasr_file_set_context(
      f,
      reservas[0]?.[1] ?? 0,
      reservas[1]?.[1] ?? 0,
      reservas[2]?.[1] ?? 0,
      ctx.fuerza ?? 0,
    );
    for (const [texto, puntero] of reservas) {
      if (texto && puntero) ex.tinyasr_dealloc(puntero, Buffer.byteLength(texto) + 1);
    }
  };

  /** Saca del motor las piezas ya listas y las apunta en orden. */
  const drenar = (f: number, trozos: string[]): void => {
    for (let r = ex.tinyasr_file_next(f); r; r = ex.tinyasr_file_next(f)) {
      for (const pieza of JSON.parse(leerCadena(r)) as Array<{ text?: string }>) {
        const texto = (pieza.text ?? '').trim();
        if (texto) trozos.push(texto);
      }
    }
  };

  const empujar = (f: number, pcm: Float32Array, off: number): void => {
    const bloque = pcm.subarray(off, Math.min(pcm.length, off + MUESTRAS_POR_BLOQUE));
    const bytes = new Uint8Array(
      bloque.buffer.slice(bloque.byteOffset, bloque.byteOffset + bloque.byteLength),
    );
    const p = copiar(bytes);
    ex.tinyasr_file_push(f, p, bloque.length);
    ex.tinyasr_dealloc(p, bytes.length);
  };

  return {
    chunkMs: ex.tinyasr_chunk_ms(modelos),
    idiomas,
    async transcribir(pcm, opts = {}) {
      const idioma = opts.idioma ?? TINYASR_IDIOMA_POR_DEFECTO;
      const cLang = copiar(Buffer.from(`${idioma}\0`, 'utf8'));
      const e = ex.tinyasr_alloc(512);
      const f = ex.tinyasr_file_new(modelos, cLang, opts.beam ?? 1, e, 512);
      ex.tinyasr_dealloc(cLang, idioma.length + 1);
      const detalle = f ? '' : leerCadena(e);
      ex.tinyasr_dealloc(e, 512);
      if (!f) throw new SttError(`no pude empezar a transcribir (${detalle || 'sin detalle'})`);
      try {
        aplicarContexto(f, opts.contexto);
        const trozos: string[] = [];
        for (let off = 0; off < pcm.length; off += MUESTRAS_POR_BLOQUE) {
          empujar(f, pcm, off);
          drenar(f, trozos);
          // El bucle de Node sigue vivo entre bloques: una nota de 30 s no puede dejar el
          // bot entero parado mientras se transcribe.
          if (opts.ceder) await opts.ceder();
        }
        ex.tinyasr_file_finish(f);
        drenar(f, trozos);
        return trozos.join(' ').replace(/\s+/g, ' ').trim();
      } finally {
        ex.tinyasr_file_free(f);
      }
    },
    liberar() {
      ex.tinyasr_free(modelos);
    },
  };
}

/** Un motor por carpeta: cargar el modelo cuesta ~190 ms y ~40 MB que no se repiten por nota. */
const motores = new Map<string, Promise<MotorTinyasr>>();

let motorParaTests: (() => Promise<MotorTinyasr>) | null = null;

/** Solo para tests: un motor de mentira, sin .wasm ni ficheros. */
export function setMotorTinyasrForTests(fn: (() => Promise<MotorTinyasr>) | null): void {
  motorParaTests = fn;
}

/** Solo para tests: olvida los motores ya cargados. */
export function resetTinyasrForTests(): void {
  motores.clear();
  motorParaTests = null;
}

async function motorDe(deps: TinyasrDeps): Promise<MotorTinyasr> {
  if (motorParaTests) return await motorParaTests();
  if (deps.motor) return await deps.motor();
  const dir = deps.dir ?? tinyasrDir();
  const ya = motores.get(dir);
  if (ya) return await ya;
  const carga = (async () => {
    const { dir: listo } = await prepararTinyasr(deps);
    return await crearMotorTinyasr(listo);
  })();
  motores.set(dir, carga);
  try {
    return await carga;
  } catch (err) {
    motores.delete(dir);
    throw err;
  }
}

/**
 * El `Stt` de tinyasr: misma interfaz que whisper, así que se cambia uno por otro sin
 * tocar a quien llama. Decodifica con el mismo ffmpeg (una nota de Telegram es ogg/opus y
 * un audio subido puede ser cualquier cosa), remuestrea a 16 kHz y empuja el PCM al motor.
 */
export function createTinyasrStt(deps: TinyasrDeps = {}): Stt {
  return {
    name: 'tinyasr:en-es-it-pt',
    async transcribe(input: Buffer, opts: { mimeType?: string } = {}): Promise<SttResult> {
      if (input.length === 0) throw new SttError('la nota de voz llegó vacía');
      const decoded = await decodeForWhisper(input, opts.mimeType);
      const pcm =
        decoded.sampleRate === 16_000
          ? decoded.samples
          : resampleLinear(decoded.samples, decoded.sampleRate, 16_000);
      const segundos = pcm.length / 16_000;
      if (looksSilent(pcm)) throw new SttSilence('no hay voz en el audio');

      const motor = await motorDe(deps);
      const env = deps.env ?? process.env;
      const idioma = tinyasrIdioma(env);
      if (!motor.idiomas.some((i) => i.toLowerCase() === idioma.toLowerCase())) {
        throw new SttError(
          `el oído pequeño no sabe ${idioma} (sabe ${motor.idiomas.join(', ')}); cambia PA_STT_TINYASR_LANG`,
        );
      }
      const texto = await motor.transcribir(pcm, {
        idioma,
        contexto: tinyasrContexto(env) ?? undefined,
        ceder: () => new Promise<void>((listo) => setImmediate(listo)),
      });
      if (!texto) throw new SttSilence('el audio no tenía palabras que transcribir');
      return {
        text: texto,
        language: idioma,
        durationSeconds: segundos,
        truncated: decoded.capped ? true : undefined,
      };
    },
  };
}
