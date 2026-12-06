import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { wallDateMinute } from './datecontext.js';
import { escapesRoot } from './path-escape.js';

/**
 * Deshacer: antes de que la herramienta `write` toque un fichero, guarda cómo estaba.
 *
 * "Borró mi código y no había vuelta atrás" es el miedo de cualquier agente con acceso
 * a ficheros, y `write` sobrescribe sin avisar. Aquí se guarda el contenido anterior
 * (o que el fichero no existía) en state/undo, y `/deshacer` repone la última
 * escritura. Solo cubre `write`: lo que se haga por la shell no pasa por aquí, y el
 * mensaje de /deshacer lo dice para no prometer más de lo que hace.
 *
 * Sin directorio configurado no guarda nada, así los tests y `run` suelto no escriben
 * en el estado real de nadie.
 */

const MAX_ENTRIES = 30;

/**
 * Punto de control: el turno del agente que escribe. Todo lo que `write` toque dentro de un
 * turno lleva su id y el principio del mensaje que lo pidió, para poder deshacer el turno
 * entero con `/deshacer turno`. Va en un AsyncLocalStorage: dos hilos a la vez no se mezclan.
 */
interface Checkpoint {
  id: string;
  label: string;
}
const checkpoints = new AsyncLocalStorage<Checkpoint>();
let cpSeq = 0;

export function withCheckpoint<T>(label: string, fn: () => T): T {
  const clean = label.replace(/\s+/g, ' ').trim().slice(0, 60);
  return checkpoints.run({ id: `${Date.now()}-${cpSeq++}`, label: clean }, fn);
}
const MAX_FILE_BYTES = 5 * 1024 * 1024;

let undoDir: string | undefined;
let seq = 0;
let lastDir: string | undefined;

const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

/** Misma frontera que la herramienta write: nada fuera del directorio de trabajo. */
function insideCwd(path: string): boolean {
  const rel = relative(process.cwd(), path);
  return !escapesRoot(rel);
}

export function setUndoDir(dir: string | undefined): void {
  undoDir = dir;
}

interface Meta {
  path: string;
  existed: boolean;
  at: string;
  tooBig?: boolean;
  /** Hash de lo que escribió `write`: si el fichero ya no coincide, alguien lo tocó después. */
  writtenSha?: string;
  /** El turno que escribió (ver withCheckpoint). Las copias viejas no lo traen. */
  cp?: Checkpoint;
}

/** Llamar justo antes de escribir. Nunca lanza: deshacer no puede romper una escritura. */
export function recordBeforeWrite(path: string, now: Date = new Date()): string | undefined {
  if (!undoDir) return undefined;
  try {
    const existed = existsSync(path) && statSync(path).isFile();
    const tooBig = existed && statSync(path).size > MAX_FILE_BYTES;
    const id = `${String(now.getTime()).padStart(13, '0')}-${String(seq++ % 1000).padStart(3, '0')}`;
    const dir = join(undoDir, id);
    lastDir = dir;
    mkdirSync(dir, { recursive: true });
    const cp = checkpoints.getStore();
    const meta: Meta = {
      path,
      existed,
      at: now.toISOString(),
      ...(tooBig ? { tooBig } : {}),
      ...(cp ? { cp } : {}),
    };
    writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta), 'utf8');
    if (existed && !tooBig) writeFileSync(join(dir, 'content'), readFileSync(path));
    const all = readdirSync(undoDir).sort();
    for (const old of all.slice(0, Math.max(0, all.length - MAX_ENTRIES))) {
      rmSync(join(undoDir, old), { recursive: true, force: true });
    }
    return dir;
  } catch {
    // Mejor una escritura sin copia que una escritura que falla por la copia.
    return undefined;
  }
}

/**
 * Llamar justo después de escribir: anota el hash de lo escrito para detectar
 * cambios posteriores. `entry` es lo que devolvió `recordBeforeWrite` para ESTA
 * escritura: con dos escrituras solapadas (otra herramienta, otro hilo) el
 * global `lastDir` apunta a la última copia y el hash acababa en la entrada
 * equivocada, dejando la primera escritura sin poder deshacerse.
 */
export function recordAfterWrite(content: string, entry: string | undefined = lastDir): void {
  if (!undoDir || !entry) return;
  try {
    const f = join(entry, 'meta.json');
    const meta = JSON.parse(readFileSync(f, 'utf8')) as Meta;
    meta.writtenSha = sha(content);
    writeFileSync(f, JSON.stringify(meta), 'utf8');
  } catch {
    // Sin hash, /deshacer se niega a tocar el fichero (ver undoLast).
  }
}

/**
 * Una entrada sin `writtenSha` cuyo fichero sigue exactamente como estaba antes es
 * una escritura que nunca llegó a hacerse (la herramienta `write` lanzó entre
 * `recordBeforeWrite` y `recordAfterWrite`: EISDIR, EACCES, disco lleno...). No hay
 * nada que deshacer en ella, y dejarla arriba bloqueaba /deshacer para siempre.
 */
function neverLanded(meta: Meta, dir: string): boolean {
  if (meta.writtenSha !== undefined || meta.tooBig) return false;
  try {
    const isFile = existsSync(meta.path) && statSync(meta.path).isFile();
    if (!meta.existed) return !existsSync(meta.path);
    if (!isFile) return false;
    return sha(readFileSync(meta.path)) === sha(readFileSync(join(dir, 'content')));
  } catch {
    return false;
  }
}

/** Repone la última escritura guardada. Devuelve el texto para el usuario. */
/** La hora de la escritura en la hora local de Nico (PA_TIMEZONE), no en UTC. */
function cuando(at: string): string {
  return wallDateMinute(new Date(at)) || at.slice(0, 16).replace('T', ' ');
}

export function undoLast(): string {
  return undoOne().text;
}

type Resultado = { text: string; ok: boolean; cp?: Checkpoint };

/** Deshace la última escritura y dice si lo logró (`ok`) o se negó / no había nada. */
function undoOne(onlyCp?: string): Resultado {
  const NO = (text: string): Resultado => ({ text, ok: false });
  if (!undoDir || !existsSync(undoDir)) return NO('No tengo ninguna escritura que deshacer.');
  const all = readdirSync(undoDir).sort();
  let dir = '';
  let meta: Meta | undefined;
  for (let i = all.length - 1; i >= 0; i--) {
    dir = join(undoDir, all[i] as string);
    try {
      meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as Meta;
    } catch {
      rmSync(dir, { recursive: true, force: true });
      return NO('La última copia estaba dañada y la he descartado. Prueba otra vez.');
    }
    if (!neverLanded(meta, dir)) break;
    rmSync(dir, { recursive: true, force: true });
    meta = undefined;
  }
  if (!meta) return NO('No tengo ninguna escritura que deshacer.');
  // `/deshacer turno`: solo entradas del turno pedido; en cuanto la de arriba es de otro, se para.
  if (onlyCp !== undefined && meta.cp?.id !== onlyCp) return NO('');
  const cp = meta.cp;
  if (!insideCwd(meta.path)) {
    return {
      ...NO(`No toco ${meta.path}: queda fuera del directorio de trabajo.`),
      ...(cp ? { cp } : {}),
    };
  }
  // Si el fichero ya no es lo que escribió `write`, reponerlo pisaría trabajo posterior.
  const now =
    existsSync(meta.path) && statSync(meta.path).isFile() ? readFileSync(meta.path) : null;
  const expected = meta.writtenSha;
  // Borrado a mano después de `write`: reponerlo resucitaría algo que el usuario quitó.
  const borrado = now === null && meta.existed;
  const changed =
    expected === undefined ? true : borrado || (now !== null && sha(now) !== expected);
  if (changed) {
    return {
      ...NO(
        `No toco ${meta.path}: ha cambiado desde mi última escritura y deshacer pisaría ese cambio. Revísalo tú o dime qué hacer.`,
      ),
      ...(cp ? { cp } : {}),
    };
  }
  if (meta.tooBig) {
    rmSync(dir, { recursive: true, force: true });
    return NO(
      `No pude guardar la versión anterior de ${meta.path} (más de 5 MB), así que no puedo reponerla.`,
    );
  }
  if (meta.existed) {
    mkdirSync(dirname(meta.path), { recursive: true });
    writeFileSync(meta.path, readFileSync(join(dir, 'content')));
    rmSync(dir, { recursive: true, force: true });
    return {
      ok: true,
      ...(cp ? { cp } : {}),
      text: `He repuesto ${meta.path} a como estaba antes de la última escritura (${cuando(meta.at)}). Solo deshago lo que se escribió con la herramienta de ficheros; lo hecho por la shell no.`,
    };
  }
  if (now !== null) rmSync(meta.path, { force: true });
  rmSync(dir, { recursive: true, force: true });
  return {
    ok: true,
    ...(cp ? { cp } : {}),
    text: `Ese fichero no existía antes: he borrado ${meta.path}, que se creó en la última escritura (${cuando(meta.at)}).`,
  };
}

function leerEntradas(): Array<{ dir: string; meta: Meta }> {
  if (!undoDir || !existsSync(undoDir)) return [];
  const out: Array<{ dir: string; meta: Meta }> = [];
  for (const name of readdirSync(undoDir).sort().reverse()) {
    const dir = join(undoDir, name);
    try {
      out.push({ dir, meta: JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as Meta });
    } catch {
      // una copia dañada no sale en la lista
    }
  }
  return out;
}

/** Estado de una copia ahora mismo: se puede reponer, o por qué no. */
function estadoEntrada(meta: Meta, dir: string): string {
  if (neverLanded(meta, dir)) return 'no llegó a escribirse';
  if (!insideCwd(meta.path)) return 'fuera del directorio de trabajo';
  if (meta.tooBig) return 'sin copia (más de 5 MB)';
  const now =
    existsSync(meta.path) && statSync(meta.path).isFile() ? readFileSync(meta.path) : null;
  if (meta.writtenSha === undefined) return 'sin comprobar (cambió)';
  if (now !== null && sha(now) !== meta.writtenSha) return 'cambió después, no se toca';
  return 'se puede deshacer';
}

export const LISTA_MAX = 10;

/** `/deshacer lista`: las últimas escrituras, la más reciente primero, con su turno. */
export function undoList(): string {
  const todas = leerEntradas().filter((e) => !neverLanded(e.meta, e.dir));
  if (todas.length === 0) return 'No tengo ninguna escritura que deshacer.';
  const filas = todas.slice(0, LISTA_MAX).map((e, i) => {
    const que = e.meta.existed ? 'modificado' : 'creado';
    const turno = e.meta.cp?.label ? ` · turno «${e.meta.cp.label}»` : '';
    return `${i + 1}. ${e.meta.path} (${que}, ${cuando(e.meta.at)}${turno}): ${estadoEntrada(e.meta, e.dir)}`;
  });
  const mas = todas.length > LISTA_MAX ? [`… y ${todas.length - LISTA_MAX} más antiguas.`] : [];
  return [
    `Escrituras que puedo deshacer (${todas.length}, de la más reciente a la más antigua):`,
    ...filas,
    ...mas,
    '«/deshacer» repone la primera, «/deshacer turno» todas las del último turno, «/deshacer 3» las 3 más recientes. Solo cubre lo escrito con la herramienta de ficheros, no la shell.',
  ].join('\n');
}

/**
 * Deshace varias, de la más reciente a la más antigua, y para en la primera que no pueda
 * (un fichero que cambió después, uno fuera del directorio): lo de más abajo se apoya en
 * lo de arriba, así que saltarse una dejaría el árbol a medias sin avisar.
 */
function undoVarias(max: number, onlyCp?: string): string {
  const hechas: string[] = [];
  let paro = '';
  for (let i = 0; i < max; i++) {
    const r = undoOne(onlyCp);
    if (!r.ok) {
      paro = r.text;
      break;
    }
    hechas.push(r.text);
  }
  if (hechas.length === 0) return paro || 'No tengo ninguna escritura que deshacer.';
  const cabecera = `He deshecho ${hechas.length} ${hechas.length === 1 ? 'escritura' : 'escrituras'}.`;
  return [
    cabecera,
    ...(paro ? [`Me paro aquí: ${paro}`] : []),
    'Solo deshago lo escrito con la herramienta de ficheros; lo hecho por la shell no.',
  ].join('\n');
}

export const UNDO_MAX_VARIAS = MAX_ENTRIES;

/** `/deshacer turno`: todas las escrituras del último turno que escribió. */
export function undoTurn(): string {
  const primera = leerEntradas().find((e) => !neverLanded(e.meta, e.dir));
  if (!primera) return 'No tengo ninguna escritura que deshacer.';
  const cp = primera.meta.cp;
  if (!cp) return undoLast();
  return undoVarias(UNDO_MAX_VARIAS, cp.id);
}

/** `/deshacer N`: las N más recientes (de 2 a 30). */
export function undoN(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > UNDO_MAX_VARIAS) {
    return `Dime un número de 1 a ${UNDO_MAX_VARIAS}.`;
  }
  return undoVarias(n);
}

/** El comando entero: `/deshacer [lista|turno|N]`. */
export function undoCommand(args: string): string {
  const a = args.trim().toLowerCase();
  if (a === '') return undoLast();
  if (a === 'lista' || a === 'ver') return undoList();
  if (a === 'turno') return undoTurn();
  if (/^\d{1,3}$/.test(a)) return undoN(Number(a));
  return 'Uso: /deshacer (la última), /deshacer lista, /deshacer turno o /deshacer 3.';
}
