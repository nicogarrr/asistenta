/**
 * MediaPipe local para los gestos de Orbit: nada de CDN en la página.
 *
 * - El JS y el WASM salen de la dependencia instalada
 *   `@mediapipe/tasks-vision` (Apache-2.0) y Orbit los sirve same-origin
 *   bajo su CSP local; la lista blanca de ficheros es cerrada.
 * - El modelo de manos (7,5 MB) no va en git: se descarga UNA vez, como los
 *   modelos de voz, a `paths.models/orbit/` desde la URL oficial de Google,
 *   con sha256 fijado y escritura atómica. Después, todo offline. Si la
 *   descarga falla o la huella no encaja, los gestos se declaran no
 *   disponibles: no hay caída silenciosa a un CDN.
 * - La descarga solo ocurre cuando la persona activa la cámara y la página
 *   pide el modelo; arrancar Orbit no toca la red.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { paths } from '../paths.js';

export const MEDIAPIPE_MODELO_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
export const MEDIAPIPE_MODELO_SHA256 =
  'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1';
const MODELO_MAX_BYTES = 32 * 1024 * 1024;

/** Ficheros servibles bajo /mediapipe/ → tipo MIME. Lista cerrada. */
export const MEDIAPIPE_FICHEROS: Readonly<Record<string, string>> = {
  'vision_bundle.mjs': 'text/javascript; charset=utf-8',
  'wasm/vision_wasm_internal.js': 'text/javascript; charset=utf-8',
  'wasm/vision_wasm_internal.wasm': 'application/wasm',
  'wasm/vision_wasm_nosimd_internal.js': 'text/javascript; charset=utf-8',
  'wasm/vision_wasm_nosimd_internal.wasm': 'application/wasm',
  'hand_landmarker.task': 'application/octet-stream',
};

export interface MediapipeDeps {
  /** Directorio del paquete instalado; inyectable para tests. */
  paqueteDir?: string;
  /** Directorio del modelo (paths.models/orbit por defecto). */
  modeloDir?: string;
  fetchFn?: typeof fetch;
  modeloUrl?: string;
  modeloSha256?: string;
}

/** Raíz de @mediapipe/tasks-vision instalada, o null si no está. */
export function mediapipePaqueteDir(): string | null {
  try {
    const req = createRequire(import.meta.url);
    // El exports del paquete no expone package.json; el main sí.
    return dirname(req.resolve('@mediapipe/tasks-vision'));
  } catch {
    return null;
  }
}

export type MediapipeResultado =
  | { ok: true; bytes: Buffer; mime: string }
  | { ok: false; status: 404 | 503; error: string };

async function asegurarModelo(deps: MediapipeDeps): Promise<Buffer | null> {
  const dir = deps.modeloDir ?? join(paths.models, 'orbit');
  const destino = join(dir, 'hand_landmarker.task');
  const sha = deps.modeloSha256 ?? MEDIAPIPE_MODELO_SHA256;
  if (existsSync(destino)) {
    const bytes = await readFile(destino).catch(() => null);
    if (bytes && createHash('sha256').update(bytes).digest('hex') === sha) return bytes;
    // Huella distinta: no se sirve un modelo que no es el fijado.
    return null;
  }
  let res: Response;
  try {
    res = await (deps.fetchFn ?? fetch)(deps.modeloUrl ?? MEDIAPIPE_MODELO_URL, {
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const bytes = Buffer.from(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
  if (bytes.length === 0 || bytes.length > MODELO_MAX_BYTES) return null;
  if (createHash('sha256').update(bytes).digest('hex') !== sha) return null;
  await mkdir(dir, { recursive: true });
  const temporal = join(dir, `.hand_landmarker.${randomUUID()}.tmp`);
  await writeFile(temporal, bytes);
  await rename(temporal, destino).catch(async () => {
    await rm(temporal, { force: true }).catch(() => {});
  });
  return bytes;
}

/** Sirve un fichero de MediaPipe por su ruta bajo /mediapipe/ (sin `..`). */
export async function mediapipeFichero(
  ruta: string,
  deps: MediapipeDeps = {},
): Promise<MediapipeResultado> {
  const mime = MEDIAPIPE_FICHEROS[ruta];
  if (!mime) return { ok: false, status: 404, error: 'Fichero de gestos no encontrado.' };
  if (ruta === 'hand_landmarker.task') {
    const bytes = await asegurarModelo(deps);
    if (!bytes) {
      return {
        ok: false,
        status: 503,
        error:
          'El modelo de manos no está en este PC y no se ha podido descargar una vez desde Google. Sin conexión no hay gestos; el texto y el ratón siguen.',
      };
    }
    return { ok: true, bytes, mime };
  }
  const paquete = deps.paqueteDir ?? mediapipePaqueteDir();
  if (!paquete) {
    return {
      ok: false,
      status: 503,
      error:
        'MediaPipe no está instalado (@mediapipe/tasks-vision): ejecuta npm install en el PC. Sin gestos; el texto y el ratón siguen.',
    };
  }
  const bytes = await readFile(join(paquete, ruta)).catch(() => null);
  if (!bytes) {
    return { ok: false, status: 503, error: 'Falta un fichero de MediaPipe en este PC.' };
  }
  return { ok: true, bytes, mime };
}
