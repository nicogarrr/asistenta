/**
 * Panel de control de datos personales: inventario (qué sabe y de dónde),
 * exportación, borrado por categoría o total y pausa de aprendizaje.
 * Todo es local: lee y escribe solo bajo el directorio de estado, sin red.
 *
 * Seguridad del borrado: dos pasos como /borrar_chat. Primero se pide una
 * confirmación (token de un solo uso, ligado al alcance, caduca en 2 min)
 * y solo la palabra exacta BORRAR junto a ese token ejecuta. Un token de
 * una categoría no sirve para otra, y reutilizarlo no borra nada.
 *
 * La exportación nunca incluye la categoría secreta ni rutas fuera del
 * directorio de estado, y declara lo omitido (por tamaño o por secreto)
 * en vez de callarlo.
 */
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { localDay } from '../datecontext.js';
import {
  normalizarPreferencias,
  PREFERENCIAS_POR_DEFECTO,
  type PreferenciasAccesibilidad,
} from './accesibilidad.js';
import { CATEGORIAS, type CategoriaDatos, categoriaPorId } from './categorias.js';

export const PALABRA_BORRADO = 'BORRAR';
export const CONFIRMACION_TTL_MS = 120_000;
/** Tope por fichero y total en una exportación (lo demás se declara omitido). */
export const EXPORT_MAX_FICHERO_BYTES = 8 * 1024 * 1024;
export const EXPORT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const AJUSTES_FICHERO = 'privacidad.json';
const EXTENSIONES_TEXTO = new Set([
  '.json',
  '.jsonl',
  '.md',
  '.txt',
  '.log',
  '.csv',
  '.yaml',
  '.yml',
]);

export interface InventarioCategoria {
  id: string;
  nombre: string;
  descripcion: string;
  origen: string;
  sensibilidad: CategoriaDatos['sensibilidad'];
  existe: boolean;
  ficheros: number;
  bytes: number;
  /** Última modificación (ISO) o null si no existe. */
  modificado: string | null;
  salidas: CategoriaDatos['salidas'];
  exportable: boolean;
  borrable: boolean;
  notaBorrado: string;
}

export interface Inventario {
  generadoEn: string;
  /** Todo vive en esta máquina salvo las salidas declaradas por categoría. */
  localPorDefecto: true;
  aprendizajePausado: boolean;
  accesibilidad: PreferenciasAccesibilidad;
  categorias: InventarioCategoria[];
  totales: { ficheros: number; bytes: number };
}

export interface FicheroExportado {
  categoria: string;
  ruta: string;
  bytes: number;
  /** Contenido en texto (ficheros de texto) o base64 (binarios, p. ej. .db). */
  contenido: string;
  codificacion: 'utf8' | 'base64';
}

export interface Exportacion {
  nombreFichero: string;
  contenido: string;
  ficheros: number;
  bytes: number;
  omitidos: Array<{ ruta: string; motivo: string }>;
}

export interface ResultadoBorrado {
  ok: boolean;
  mensaje: string;
  borradas: Array<{ id: string; ficheros: number; bytes: number }>;
  /** Categorías que nunca se borran desde aquí, dichas en voz alta. */
  excluidas: string[];
  errores: string[];
}

interface AjustesPrivacidad {
  aprendizajePausado: boolean;
  accesibilidad: PreferenciasAccesibilidad;
  actualizadoEn: string | null;
}

interface Confirmacion {
  alcance: string;
  expira: number;
}

function leerAjustes(stateDir: string): AjustesPrivacidad {
  const porDefecto: AjustesPrivacidad = {
    aprendizajePausado: false,
    accesibilidad: { ...PREFERENCIAS_POR_DEFECTO },
    actualizadoEn: null,
  };
  const ruta = join(stateDir, AJUSTES_FICHERO);
  if (!existsSync(ruta)) return porDefecto;
  try {
    const parsed = JSON.parse(readFileSync(ruta, 'utf8')) as Record<string, unknown>;
    return {
      aprendizajePausado: parsed.aprendizajePausado === true,
      accesibilidad: normalizarPreferencias(parsed.accesibilidad),
      actualizadoEn: typeof parsed.actualizadoEn === 'string' ? parsed.actualizadoEn : null,
    };
  } catch {
    // Ajustes ilegibles: si el dueño pausó el aprendizaje, un fichero roto
    // no debe reanudarlo en silencio. Pausado hasta que lo mire.
    return { ...porDefecto, aprendizajePausado: true };
  }
}

/**
 * ¿Está pausado el aprendizaje? Lectura barata para el post-turno
 * (daemon/learn-from-run.ts): sin fichero no hay pausa; con fichero roto,
 * pausa (ver leerAjustes).
 */
export function aprendizajePausadoEn(stateDir: string): boolean {
  return leerAjustes(stateDir).aprendizajePausado;
}

interface FicheroEnDisco {
  absoluta: string;
  relativa: string;
  bytes: number;
  modificadoMs: number;
}

/** Lista ficheros bajo una ruta del estado sin seguir enlaces simbólicos. */
function listarFicheros(stateDir: string, rutaRelativa: string): FicheroEnDisco[] {
  const raiz = resolve(stateDir);
  const objetivo = resolve(raiz, rutaRelativa);
  if (objetivo !== raiz && !objetivo.startsWith(raiz + sep)) return [];
  const salida: FicheroEnDisco[] = [];
  const visitar = (absoluta: string): void => {
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(absoluta);
    } catch {
      return;
    }
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      let entradas: string[] = [];
      try {
        entradas = readdirSync(absoluta);
      } catch {
        return;
      }
      for (const entrada of entradas.sort()) visitar(join(absoluta, entrada));
      return;
    }
    if (stat.isFile()) {
      salida.push({
        absoluta,
        relativa: relative(raiz, absoluta).split(sep).join('/'),
        bytes: stat.size,
        modificadoMs: stat.mtimeMs,
      });
    }
  };
  visitar(objetivo);
  return salida;
}

export class ControlDatos {
  readonly #stateDir: string;
  readonly #now: () => number;
  readonly #confirmaciones = new Map<string, Confirmacion>();

  constructor(stateDir: string, opts?: { now?: () => number }) {
    this.#stateDir = stateDir;
    this.#now = opts?.now ?? Date.now;
  }

  #ajustes(): AjustesPrivacidad {
    return leerAjustes(this.#stateDir);
  }

  #guardarAjustes(ajustes: AjustesPrivacidad): void {
    mkdirSync(this.#stateDir, { recursive: true });
    const ruta = join(this.#stateDir, AJUSTES_FICHERO);
    const temporal = `${ruta}.tmp-${randomUUID()}`;
    writeFileSync(
      temporal,
      `${JSON.stringify({ ...ajustes, actualizadoEn: new Date(this.#now()).toISOString() }, null, 2)}\n`,
      'utf8',
    );
    renameSync(temporal, ruta);
  }

  aprendizajePausado(): boolean {
    return this.#ajustes().aprendizajePausado;
  }

  /** Pausa o reanuda el aprendizaje; queda guardado y sobrevive a reinicios. */
  pausarAprendizaje(pausar: boolean): { aprendizajePausado: boolean; mensaje: string } {
    const ajustes = this.#ajustes();
    ajustes.aprendizajePausado = pausar;
    this.#guardarAjustes(ajustes);
    return {
      aprendizajePausado: pausar,
      mensaje: pausar
        ? 'Aprendizaje en pausa: no aprenderé solo nada nuevo hasta que lo reanudes; solo guardaré lo que me pidas expresamente.'
        : 'Aprendizaje reanudado.',
    };
  }

  preferenciasAccesibilidad(): PreferenciasAccesibilidad {
    return this.#ajustes().accesibilidad;
  }

  guardarPreferenciasAccesibilidad(input: unknown): PreferenciasAccesibilidad {
    const ajustes = this.#ajustes();
    ajustes.accesibilidad = normalizarPreferencias({
      ...ajustes.accesibilidad,
      ...(input && typeof input === 'object' ? input : {}),
    });
    this.#guardarAjustes(ajustes);
    return ajustes.accesibilidad;
  }

  #ficherosDe(categoria: CategoriaDatos): FicheroEnDisco[] {
    return categoria.rutas.flatMap((ruta) => listarFicheros(this.#stateDir, ruta));
  }

  inventario(): Inventario {
    const ajustes = this.#ajustes();
    const categorias = CATEGORIAS.map((categoria) => {
      const ficheros = this.#ficherosDe(categoria);
      const bytes = ficheros.reduce((suma, f) => suma + f.bytes, 0);
      const modificadoMs = ficheros.reduce((max, f) => Math.max(max, f.modificadoMs), 0);
      return {
        id: categoria.id,
        nombre: categoria.nombre,
        descripcion: categoria.descripcion,
        origen: categoria.origen,
        sensibilidad: categoria.sensibilidad,
        existe: ficheros.length > 0,
        ficheros: ficheros.length,
        bytes,
        modificado: modificadoMs > 0 ? new Date(modificadoMs).toISOString() : null,
        salidas: categoria.salidas,
        exportable: categoria.exportable,
        borrable: categoria.borrable,
        notaBorrado: categoria.notaBorrado,
      };
    });
    return {
      generadoEn: new Date(this.#now()).toISOString(),
      localPorDefecto: true,
      aprendizajePausado: ajustes.aprendizajePausado,
      accesibilidad: ajustes.accesibilidad,
      categorias,
      totales: {
        ficheros: categorias.reduce((suma, c) => suma + c.ficheros, 0),
        bytes: categorias.reduce((suma, c) => suma + c.bytes, 0),
      },
    };
  }

  /**
   * Exporta una categoría o todo lo exportable como un JSON descargable.
   * Lo secreto y lo que supera los topes se declara en `omitidos`.
   */
  exportar(alcance: string = 'todo'): Exportacion {
    const seleccionadas =
      alcance === 'todo'
        ? CATEGORIAS.filter((c) => c.exportable)
        : [categoriaPorId(alcance)].filter((c): c is CategoriaDatos => c !== undefined);
    if (seleccionadas.length === 0) throw new Error(`Categoría desconocida: ${alcance}`);
    if (alcance !== 'todo' && !seleccionadas[0]?.exportable) {
      throw new Error(`La categoría ${alcance} no se exporta nunca (secreto o copia cifrada).`);
    }
    const ficheros: FicheroExportado[] = [];
    const omitidos: Exportacion['omitidos'] = [];
    let totalBytes = 0;
    for (const categoria of CATEGORIAS) {
      if (!categoria.exportable && alcance === 'todo') {
        omitidos.push({ ruta: categoria.id, motivo: 'no exportable (secreto o copia cifrada)' });
      }
    }
    for (const categoria of seleccionadas) {
      for (const fichero of this.#ficherosDe(categoria)) {
        if (fichero.bytes > EXPORT_MAX_FICHERO_BYTES) {
          omitidos.push({ ruta: fichero.relativa, motivo: 'supera el tope por fichero' });
          continue;
        }
        if (totalBytes + fichero.bytes > EXPORT_MAX_TOTAL_BYTES) {
          omitidos.push({
            ruta: fichero.relativa,
            motivo: 'supera el tope total de la exportación',
          });
          continue;
        }
        const datos = readFileSync(fichero.absoluta);
        const extension = fichero.relativa.slice(fichero.relativa.lastIndexOf('.')).toLowerCase();
        const esTexto = EXTENSIONES_TEXTO.has(extension);
        ficheros.push({
          categoria: categoria.id,
          ruta: fichero.relativa,
          bytes: fichero.bytes,
          contenido: esTexto ? datos.toString('utf8') : datos.toString('base64'),
          codificacion: esTexto ? 'utf8' : 'base64',
        });
        totalBytes += fichero.bytes;
      }
    }
    const fecha = localDay(this.#now());
    const manifiesto = {
      formato: 'asistenta-exportacion-v1',
      generadoEn: new Date(this.#now()).toISOString(),
      alcance,
      nota: 'Exportación local generada por ti. No incluye credenciales.',
      categorias: seleccionadas.map((c) => ({ id: c.id, nombre: c.nombre, origen: c.origen })),
      ficheros,
      omitidos,
    };
    return {
      nombreFichero: `asistenta-datos-${alcance}-${fecha}.json`,
      contenido: JSON.stringify(manifiesto, null, 2),
      ficheros: ficheros.length,
      bytes: totalBytes,
      omitidos,
    };
  }

  /**
   * Paso 1 del borrado: emite un token de un solo uso ligado al alcance
   * (una categoría borrable o «todo») y la frase exacta a repetir.
   */
  pedirConfirmacionBorrado(alcance: string): { token: string; frase: string; expiraEn: string } {
    if (alcance !== 'todo') {
      const categoria = categoriaPorId(alcance);
      if (!categoria) throw new Error(`Categoría desconocida: ${alcance}`);
      if (!categoria.borrable) throw new Error(`La categoría ${alcance} no se borra desde aquí.`);
    }
    const token = randomUUID();
    const expira = this.#now() + CONFIRMACION_TTL_MS;
    this.#confirmaciones.set(token, { alcance, expira });
    const que =
      alcance === 'todo'
        ? 'todas las categorías borrables'
        : (categoriaPorId(alcance)?.nombre ?? alcance);
    return {
      token,
      frase: `Esto borra ${que} y no se puede deshacer. Escribe ${PALABRA_BORRADO} para confirmar.`,
      expiraEn: new Date(expira).toISOString(),
    };
  }

  /** Paso 2: solo token vivo + palabra exacta borra; todo lo demás, nada. */
  ejecutarBorrado(token: string, palabra: string): ResultadoBorrado {
    const excluidas = CATEGORIAS.filter((c) => !c.borrable).map((c) => c.id);
    const confirmacion = this.#confirmaciones.get(token);
    this.#confirmaciones.delete(token);
    if (!confirmacion || this.#now() > confirmacion.expira) {
      return {
        ok: false,
        mensaje: 'Confirmación caducada o ya usada: no he borrado nada.',
        borradas: [],
        excluidas,
        errores: [],
      };
    }
    if (palabra.trim() !== PALABRA_BORRADO) {
      return {
        ok: false,
        mensaje: 'Palabra de confirmación incorrecta: no he borrado nada.',
        borradas: [],
        excluidas,
        errores: [],
      };
    }
    const seleccionadas =
      confirmacion.alcance === 'todo'
        ? CATEGORIAS.filter((c) => c.borrable)
        : [categoriaPorId(confirmacion.alcance)].filter(
            (c): c is CategoriaDatos => c?.borrable === true,
          );
    const borradas: ResultadoBorrado['borradas'] = [];
    const errores: string[] = [];
    for (const categoria of seleccionadas) {
      const ficheros = this.#ficherosDe(categoria);
      const bytes = ficheros.reduce((suma, f) => suma + f.bytes, 0);
      for (const ruta of categoria.rutas) {
        const objetivo = resolve(this.#stateDir, ruta);
        if (!objetivo.startsWith(resolve(this.#stateDir) + sep)) {
          errores.push(`${categoria.id}: ruta fuera del estado, no tocada`);
          continue;
        }
        try {
          rmSync(objetivo, { recursive: true, force: true });
        } catch (error) {
          errores.push(
            `${categoria.id}/${ruta}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      borradas.push({ id: categoria.id, ficheros: ficheros.length, bytes });
    }
    return {
      ok: errores.length === 0,
      mensaje:
        errores.length === 0
          ? `Borrado hecho: ${borradas.map((b) => b.id).join(', ')}. No se tocaron: ${excluidas.join(', ')}.`
          : 'Borrado parcial: revisa los errores.',
      borradas,
      excluidas,
      errores,
    };
  }
}
