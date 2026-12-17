/**
 * Conector de Google Drive, solo lectura y solo metadatos, tras el flag
 * PA_CONECTORES_REALES (apagado por defecto: ver reales.ts). Busca por NOMBRE
 * con el token de UNA ficha `drive`, siempre por `conToken` (estado, alcance
 * `leer`, tope horario y registro de uso sin secretos). Devuelve nombre, tipo,
 * fecha de modificación y tamaño; nunca descarga ni exporta el contenido, ni
 * pide descripción, propietarios ni enlaces. Solo GET a www.googleapis.com
 * (host comprobado por `googleFetch`).
 */
import { googleFetch } from '../google/oauth.js';
import {
  ConexionDenegada,
  ProveedorNoAutoriza,
  type RegistroConexiones,
  type ResolverVinculada,
} from './ficha.js';
import { exigirConectoresReales } from './flag.js';

export const DRIVE_URL = 'https://www.googleapis.com/drive/v3/files';
export const DRIVE_MAX = 20;
const NOMBRE_MAX = 120;

export interface ArchivoResumen {
  nombre: string;
  tipo: string;
  modificado: string | null;
  /** Bytes; null si Drive no lo dice (p. ej. documentos nativos de Google). */
  tamano: number | null;
}

export interface DriveDeps {
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  /** Ficha vinculada a Google OAuth: resuelve el access token vigente. */
  resolverVinculada?: ResolverVinculada;
}

/** Escapa la consulta para la sintaxis `q` de Drive: ni comillas ni barras pueden salir del literal. */
export function escaparConsultaDrive(texto: string): string {
  return texto.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

const texto = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Ficheros de la API → resumen mínimo; descarta los que no tienen nombre. */
export function resumirArchivos(items: unknown[]): ArchivoResumen[] {
  const fuera: ArchivoResumen[] = [];
  for (const raw of items) {
    const f = (raw ?? {}) as {
      name?: unknown;
      mimeType?: unknown;
      modifiedTime?: unknown;
      size?: unknown;
    };
    const nombre = texto(f.name).trim().slice(0, NOMBRE_MAX);
    if (!nombre) continue;
    const modificado = texto(f.modifiedTime);
    const tamano = Number(texto(f.size));
    fuera.push({
      nombre,
      tipo: texto(f.mimeType).slice(0, 80) || 'desconocido',
      modificado: Number.isFinite(Date.parse(modificado)) ? modificado : null,
      tamano: Number.isFinite(tamano) && tamano >= 0 ? tamano : null,
    });
    if (fuera.length >= DRIVE_MAX) break;
  }
  return fuera;
}

export async function leerDrive(
  registro: RegistroConexiones,
  fichaId: string,
  consulta = '',
  deps: DriveDeps = {},
): Promise<ArchivoResumen[]> {
  exigirConectoresReales(deps.env);
  if (registro.ver(fichaId)?.conector !== 'drive') {
    throw new ConexionDenegada('Esa ficha no es de Drive.');
  }
  const buscado = consulta.replace(/\s+/g, ' ').trim().slice(0, NOMBRE_MAX);
  return registro.conToken(
    fichaId,
    {
      accion: 'leer',
      motivo: 'Metadatos de Drive por nombre (sin contenido)',
      resolverVinculada: deps.resolverVinculada,
    },
    async (token) => {
      const url = new URL(DRIVE_URL);
      // Solo por nombre y sin papelera: buscar dentro del contenido revelaría
      // su texto por acierto o fallo, igual que en el correo.
      url.searchParams.set(
        'q',
        buscado
          ? `name contains '${escaparConsultaDrive(buscado)}' and trashed = false`
          : 'trashed = false',
      );
      url.searchParams.set('orderBy', 'modifiedTime desc');
      url.searchParams.set('pageSize', String(DRIVE_MAX));
      // Solo los campos que se usan: el contenido ni se pide.
      url.searchParams.set('fields', 'files(name,mimeType,modifiedTime,size)');
      let res: Response;
      try {
        res = await googleFetch(deps, url.toString(), {
          method: 'GET',
          headers: { authorization: `Bearer ${token}` },
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        throw new Error('No he podido leer Drive: no hay conexión o Google no responde.');
      }
      if (res.status === 401) throw new ProveedorNoAutoriza();
      if (res.status === 403) throw new Error('Google no da permiso de Drive a esta conexión.');
      if (!res.ok) throw new Error(`Google respondió ${res.status} al leer Drive.`);
      const json = (await res.json().catch(() => ({}))) as { files?: unknown };
      return resumirArchivos(Array.isArray(json.files) ? json.files : []);
    },
  );
}
