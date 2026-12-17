/**
 * Perfil v2: hechos estructurados, uno por propietario y en su propio JSON.
 *
 * PERFIL.md era un bloque de prosa que viajaba entero al prompt. Aquí cada
 * hecho es una entrada con id, etiquetas, procedencia y fecha, de modo que se
 * pueda buscar, corregir y auditar sin reescribir las palabras del usuario. El
 * propietario (a quién pertenece el fichero) lo decide el llamador: este módulo
 * solo conoce la ruta.
 *
 * Reglas que protege el formato:
 * - Un hecho es una sola línea. El prompt lo pinta como una viñeta y una
 *   entrada multilínea rompería el render y la búsqueda.
 * - Lo que parece un secreto no entra. Se rechaza con el motivo, no se redacta
 *   en silencio: reescribir lo que dijo el usuario sería mentirle.
 * - La escritura es tmp + rename. Un corte a medias deja intacto el fichero
 *   anterior en vez de uno corrupto que se leería como "no recuerdo nada".
 * - `update` no borra: crea una versión nueva y marca la anterior con
 *   `supersededBy`. El historial completo queda en `export()`, pero al prompt
 *   solo llegan las vigentes.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { log } from '../log.js';
import { foldAccents } from '../text.js';
import { looksLikeSecret } from './snapshot.js';

export interface ProfileFact {
  id: string;
  text: string;
  tags: string[];
  source: 'user' | 'assistant' | 'auto';
  updatedAt: string;
  supersededBy: string | null;
  /** Categoría del perfil vivo (perfil-vivo.ts); ausente en hechos antiguos. */
  categoria?: string;
  /** 0..1: declarado por el dueño = 1; aprendido, menos. */
  confianza?: number;
  /** De dónde salió el hecho, para poder auditarlo y corregirlo. */
  procedencia?: {
    tipo: 'declarado' | 'confirmado' | 'repetido' | 'inferido' | 'importado';
    detalle?: string;
    fecha: string;
  };
  /** Relación declarada por el dueño; nunca inferida. */
  relacion?: { nombre: string; tipo: 'persona' | 'grupo'; relacion: string };
}

/** Representación canónica de un hecho en <perfil>, antes de recortar el bloque. */
export function profileFactPromptLine(fact: ProfileFact): string {
  const tags = fact.tags.map((tag) => `#${tag}`).join(' ');
  const meta = [
    fact.categoria,
    fact.procedencia?.tipo,
    fact.confianza === undefined ? null : `confianza ${Math.round(fact.confianza * 100)}%`,
  ]
    .filter(Boolean)
    .join(', ');
  const head = `- [${fact.id}] (${fact.updatedAt.slice(0, 10)}${meta ? `; ${meta}` : ''})`;
  return tags ? `${head} ${tags} ${fact.text}` : `${head} ${fact.text}`;
}

/** Tope duro del fichero: más allá, la memoria deja de ser un perfil legible. */
export const PROFILE_MAX_FACTS = 200;

const FACT_ID_LENGTH = 10;
const FACT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Todo a una línea, para poder pintar el hecho como una viñeta. */
function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Minúsculas y sin acentos: la búsqueda no debe depender de cómo se escribió. */
function fold(value: string): string {
  return foldAccents(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSource(value: unknown): value is ProfileFact['source'] {
  return value === 'user' || value === 'assistant' || value === 'auto';
}

/** Etiquetas cortas y sin `#`: se normalizan al entrar y al releer. */
function cleanTags(tags: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const raw of tags ?? []) {
    if (typeof raw !== 'string') continue;
    const tag = raw.trim().replace(/^#+/, '').replace(/\s+/g, '-').toLowerCase();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

function sameTags(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((tag, index) => tag === right[index]);
}

/**
 * Valida una entrada nueva o editada. El texto se devuelve ya recortado; los
 * errores son los que verá el usuario, en español y sin repetir el secreto.
 */
function validateText(raw: string): string {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error('El texto del perfil no puede estar vacío');
  }
  if (/[\r\n]/.test(raw)) {
    throw new Error('El texto del perfil debe ser una sola línea');
  }
  const text = raw.trim();
  const reason = looksLikeSecret(text);
  if (reason) {
    throw new Error(`El perfil no guarda ${reason}: parece un secreto`);
  }
  return text;
}

/** Un hecho individual tolerante: lo que no tenga forma de hecho se descarta. */
function parseFact(value: unknown): ProfileFact | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === 'string' ? value.id.trim() : '';
  if (!FACT_ID_RE.test(id)) return null;
  const text = typeof value.text === 'string' ? oneLine(value.text) : '';
  if (!text) return null;
  const rawTags = Array.isArray(value.tags)
    ? value.tags.filter((tag): tag is string => typeof tag === 'string')
    : [];
  const updatedAt =
    typeof value.updatedAt === 'string' && !Number.isNaN(Date.parse(value.updatedAt))
      ? new Date(value.updatedAt).toISOString()
      : new Date(0).toISOString();
  const supersededBy =
    typeof value.supersededBy === 'string' && value.supersededBy.trim()
      ? value.supersededBy.trim()
      : null;
  const categoria =
    typeof value.categoria === 'string' && value.categoria.trim()
      ? value.categoria.trim().toLowerCase()
      : undefined;
  const confianza =
    typeof value.confianza === 'number' && Number.isFinite(value.confianza)
      ? Math.min(1, Math.max(0, value.confianza))
      : undefined;
  const proc = isRecord(value.procedencia) ? value.procedencia : null;
  const procedencia: ProfileFact['procedencia'] =
    proc &&
    (proc.tipo === 'declarado' ||
      proc.tipo === 'confirmado' ||
      proc.tipo === 'repetido' ||
      proc.tipo === 'inferido' ||
      proc.tipo === 'importado') &&
    typeof proc.fecha === 'string' &&
    !Number.isNaN(Date.parse(proc.fecha))
      ? {
          tipo: proc.tipo,
          ...(typeof proc.detalle === 'string' && proc.detalle.trim()
            ? { detalle: oneLine(proc.detalle) }
            : {}),
          fecha: new Date(proc.fecha).toISOString(),
        }
      : undefined;
  const rel = isRecord(value.relacion) ? value.relacion : null;
  const relacion: ProfileFact['relacion'] =
    rel &&
    typeof rel.nombre === 'string' &&
    rel.nombre.trim() &&
    (rel.tipo === 'persona' || rel.tipo === 'grupo') &&
    typeof rel.relacion === 'string' &&
    rel.relacion.trim()
      ? {
          nombre: oneLine(rel.nombre),
          tipo: rel.tipo,
          relacion: oneLine(rel.relacion),
        }
      : undefined;
  return {
    id,
    text,
    tags: cleanTags(rawTags),
    source: isSource(value.source) ? value.source : 'auto',
    updatedAt,
    supersededBy,
    ...(categoria ? { categoria } : {}),
    ...(confianza !== undefined ? { confianza } : {}),
    ...(procedencia ? { procedencia } : {}),
    ...(relacion ? { relacion } : {}),
  };
}

/** Acepta el array plano que escribimos y, por compatibilidad, un envoltorio `{facts}`. */
function parseFacts(raw: string): ProfileFact[] {
  const parsed: unknown = JSON.parse(raw);
  let list: unknown[];
  if (Array.isArray(parsed)) list = parsed;
  else if (isRecord(parsed) && Array.isArray(parsed.facts)) list = parsed.facts;
  else return [];
  const facts: ProfileFact[] = [];
  for (const item of list) {
    const fact = parseFact(item);
    if (fact) facts.push(fact);
  }
  return facts;
}

/**
 * Copia legible del perfil dentro de la carpeta de memoria (`memoria/sobre-ti.md`).
 * La fuente sigue siendo el JSON; esta copia se rehace en cada cambio. No es
 * PERFIL.md: ese es el bloque de prosa antiguo, con tope de 1375 caracteres, que
 * el prompt aún lee como respaldo y que la pasada nocturna reescribe.
 */
export const ESPEJO_PERFIL = 'sobre-ti.md';

const SELLO = /\n<!-- sello: ([0-9a-f]{16}) -->\n?$/;

function sello(cuerpo: string): string {
  return createHash('sha256').update(cuerpo, 'utf8').digest('hex').slice(0, 16);
}

/** El Markdown del espejo: vigentes primero, historial (sustituidos) debajo; nada se omite. */
export function textoEspejoPerfil(facts: readonly ProfileFact[], fuente: string): string {
  const linea = (f: ProfileFact): string => {
    const tags = f.tags.length ? ` ${f.tags.map((t) => `#${t}`).join(' ')}` : '';
    return `- (${f.updatedAt.slice(0, 10)}) ${f.text}${tags}`;
  };
  const vigentes = facts.filter((f) => f.supersededBy === null);
  const viejos = facts.filter((f) => f.supersededBy !== null);
  const cuerpo = [
    '# Lo que Asistenta sabe de ti',
    '',
    `Copia legible de tu perfil (la fuente es ${fuente}). Asistenta la rehace en cada cambio;`,
    'para cambiar algo, díselo («recuerda que…», «olvida que…») o usa /perfil.',
    '',
    `## Vigente (${vigentes.length})`,
    ...(vigentes.length ? vigentes.map(linea) : ['- (nada todavía)']),
    ...(viejos.length
      ? ['', `## Historial: sustituidos (${viejos.length})`, ...viejos.map(linea)]
      : []),
    '',
  ].join('\n');
  return `${cuerpo}\n<!-- sello: ${sello(cuerpo)} -->\n`;
}

export class OwnerProfile {
  readonly file: string;
  readonly espejo: string | undefined;

  /** `espejo`: ruta de la copia legible (memoria/sobre-ti.md). Se sincroniza al abrir y en cada cambio. */
  constructor(file: string, opts: { espejo?: string } = {}) {
    this.file = file;
    this.espejo = opts.espejo;
    if (this.espejo) this.sincronizarEspejo();
  }

  /**
   * Reescribe el espejo con el perfil actual. Si Nico lo editó a mano (el sello
   * no cuadra), su versión se guarda antes en `sobre-ti.editado-<fecha>.md`.
   * Nunca lanza: un espejo que no se pudo escribir no cuesta el hecho.
   */
  sincronizarEspejo(now: Date = new Date()): boolean {
    const espejo = this.espejo;
    if (!espejo) return false;
    try {
      const facts = this.load();
      const previo = existsSync(espejo) ? readFileSync(espejo, 'utf8') : null;
      if (previo === null && facts.length === 0) return false;
      const texto = textoEspejoPerfil(facts, this.file);
      if (previo === texto) return true;
      if (previo !== null) {
        const m = SELLO.exec(previo);
        const cuerpo = m ? previo.slice(0, m.index) : null;
        if (!m || cuerpo === null || sello(cuerpo) !== m[1]) {
          const stamp = now.toISOString().replace(/[:.]/g, '-');
          copyFileSync(espejo, espejo.replace(/\.md$/, `.editado-${stamp}.md`));
        }
      }
      mkdirSync(dirname(espejo), { recursive: true });
      const tmp = `${espejo}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmp, texto, 'utf8');
      renameSync(tmp, espejo);
      return true;
    } catch (err) {
      log.warn('no se pudo escribir la copia legible del perfil', { err: String(err) });
      return false;
    }
  }

  /**
   * Todos los hechos, vigentes y sustituidos. Un fichero ausente, ilegible o
   * corrupto se trata como un perfil vacío: perder una respuesta es peor que
   * perder un recuerdo. El siguiente `add` aparta el corrupto a
   * `<perfil>.corrupt-<fecha>` (no se pierde) y empieza un perfil nuevo.
   */
  load(): ProfileFact[] {
    if (!existsSync(this.file)) return [];
    try {
      const raw = readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '');
      if (!raw.trim()) return [];
      return parseFacts(raw);
    } catch (err) {
      log.warn('perfil v2 ilegible, se trata como vacío', { err: String(err) });
      return [];
    }
  }

  /**
   * Añade un hecho vigente. El id sale de un hash corto del texto, así que el
   * mismo texto no crea duplicados: devuelve el hecho existente y, si hace
   * falta, fusiona las etiquetas nuevas.
   */
  add(
    text: string,
    opts: {
      tags?: string[];
      source?: ProfileFact['source'];
      categoria?: string;
      confianza?: number;
      procedencia?: ProfileFact['procedencia'];
      relacion?: ProfileFact['relacion'];
    } = {},
  ): ProfileFact {
    const clean = validateText(text);
    const tags = cleanTags(opts.tags);
    const source = isSource(opts.source) ? opts.source : 'user';
    const facts = this.load();
    const existing = facts.find((fact) => fact.supersededBy === null && fact.text === clean);
    if (existing) {
      const merged = cleanTags([...existing.tags, ...tags]);
      if (!sameTags(merged, existing.tags)) {
        existing.tags = merged;
        existing.updatedAt = new Date().toISOString();
        this.#write(facts);
      }
      return existing;
    }
    const fact: ProfileFact = {
      id: this.#newId(clean, facts),
      text: clean,
      tags,
      source,
      updatedAt: new Date().toISOString(),
      supersededBy: null,
      ...(opts.categoria ? { categoria: opts.categoria } : {}),
      ...(opts.confianza !== undefined
        ? { confianza: Math.min(1, Math.max(0, opts.confianza)) }
        : {}),
      ...(opts.procedencia ? { procedencia: opts.procedencia } : {}),
      ...(opts.relacion ? { relacion: opts.relacion } : {}),
    };
    facts.push(fact);
    this.#evict(facts);
    this.#write(facts);
    return fact;
  }

  /**
   * Corrige un hecho vigente creando una versión nueva. La anterior conserva
   * su texto y su fecha, pero apunta a la nueva con `supersededBy`, de modo que
   * el historial sigue siendo reconstruible. Devuelve null si el id no existe
   * o si ya estaba sustituido.
   */
  update(id: string, patch: { text?: string; tags?: string[] }): ProfileFact | null {
    const facts = this.load();
    const current = facts.find((fact) => fact.id === id && fact.supersededBy === null);
    if (!current) return null;
    const text = patch.text === undefined ? current.text : validateText(patch.text);
    const tags = patch.tags === undefined ? current.tags : cleanTags(patch.tags);
    if (text === current.text && sameTags(tags, current.tags)) return current;
    const next: ProfileFact = {
      id: this.#newId(text, facts),
      text,
      tags,
      source: current.source,
      updatedAt: new Date().toISOString(),
      supersededBy: null,
      ...(current.categoria ? { categoria: current.categoria } : {}),
      // Corregido por el dueño: pasa a confirmado con confianza plena.
      confianza: 1,
      procedencia: {
        tipo: 'confirmado',
        detalle: 'corregido por el dueño',
        fecha: new Date().toISOString(),
      },
      ...(current.relacion ? { relacion: current.relacion } : {}),
    };
    current.supersededBy = next.id;
    facts.push(next);
    this.#evict(facts);
    this.#write(facts);
    return next;
  }

  /**
   * Olvida hechos vigentes por id exacto o por subcadena del texto/etiquetas.
   * Las entradas sustituidas son historial y no se tocan: borrar una versión
   * vieja no debe reescribir lo que pasó.
   */
  forget(needle: string): number {
    const raw = typeof needle === 'string' ? needle.trim() : '';
    if (!raw) return 0;
    const folded = fold(raw);
    const facts = this.load();
    const kept: ProfileFact[] = [];
    let removed = 0;
    for (const fact of facts) {
      const matches =
        fact.id === raw ||
        fold(fact.text).includes(folded) ||
        fact.tags.some((tag) => fold(tag).includes(folded));
      if (fact.supersededBy === null && matches) {
        removed++;
        continue;
      }
      kept.push(fact);
    }
    if (removed > 0) {
      this.#write(kept);
      log.info('hechos del perfil olvidados', { removed });
    }
    return removed;
  }

  /**
   * Olvida los hechos vigentes de una categoría (al revocar su
   * consentimiento). Con `soloAprendidos`, lo declarado por el dueño se
   * queda: revocar el aprendizaje automático no borra sus palabras.
   */
  olvidarCategoria(categoria: string, opts: { soloAprendidos?: boolean } = {}): number {
    const facts = this.load();
    const kept = facts.filter(
      (fact) =>
        fact.supersededBy !== null ||
        fact.categoria !== categoria ||
        (opts.soloAprendidos && fact.source === 'user'),
    );
    const removed = facts.length - kept.length;
    if (removed > 0) this.#write(kept);
    return removed;
  }

  /** Búsqueda léxica (todas las palabras deben aparecer) solo entre vigentes. */
  search(query: string): ProfileFact[] {
    const folded = fold(typeof query === 'string' ? query : '');
    const tokens = folded.split(/[^\p{L}\p{N}]+/u).filter((token) => token.length > 0);
    if (tokens.length === 0) return [];
    return this.load().filter((fact) => {
      if (fact.supersededBy !== null) return false;
      const haystack = fold(`${fact.text} ${fact.tags.join(' ')}`);
      return tokens.every((token) => haystack.includes(token));
    });
  }

  /** Líneas listas para el prompt: `- [id] (fecha) #tags texto`, solo vigentes. */
  render(): string {
    return this.load()
      .filter((fact) => fact.supersededBy === null)
      .map(profileFactPromptLine)
      .join('\n');
  }

  /** JSON completo, incluidas las versiones sustituidas. */
  export(): string {
    return this.#serialize(this.load());
  }

  /**
   * Migra el PERFIL.md legado. Parte por `§` y por líneas, porque v2 solo
   * admite hechos de una línea, y salta duplicados exactos contra todo lo que
   * ya existe. No escribe por su cuenta: cada entrada pasa por `add`, que es
   * quien valida secretos y hace la escritura atómica. Devuelve cuántas entraron.
   */
  migrateFromLegacy(text: string): number {
    if (typeof text !== 'string' || !text.trim()) return 0;
    const normalized = text
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .replace(/^\s*#\s*PERFIL\s*$/im, '');
    const chunks = normalized.replace(/§/g, '\n').split('\n');
    const seen = new Set(this.load().map((fact) => fact.text));
    let added = 0;
    for (const chunk of chunks) {
      const entry = chunk.trim();
      if (!entry || entry.startsWith('#')) continue;
      if (seen.has(entry)) continue;
      seen.add(entry);
      const reason = looksLikeSecret(entry);
      if (reason) {
        log.warn('entrada legada del perfil descartada por parecer un secreto', { reason });
        continue;
      }
      this.add(entry, { source: 'user' });
      added++;
    }
    return added;
  }

  /** Hash corto y estable; si ya está usado, un sufijo numérico lo desambigua. */
  #newId(text: string, facts: readonly ProfileFact[]): string {
    const base = createHash('sha256').update(text, 'utf8').digest('hex').slice(0, FACT_ID_LENGTH);
    const used = new Set(facts.map((fact) => fact.id));
    let id = base;
    let suffix = 2;
    while (used.has(id)) {
      id = `${base}-${suffix}`;
      suffix++;
    }
    return id;
  }

  /** Las más antiguas son las primeras: se van por la cabeza del array. */
  #evict(facts: ProfileFact[]): void {
    while (facts.length > PROFILE_MAX_FACTS) {
      const evicted = facts.shift();
      if (!evicted) break;
      log.debug('hecho del perfil desalojado por el tope', { id: evicted.id });
    }
  }

  /**
   * `load()` lee un fichero corrupto como perfil vacío; si a continuación se
   * escribiera encima, todos los hechos que contenía se perderían. Antes de
   * escribir se aparta a `<perfil>.corrupt-<fecha>` para poder recuperarlo.
   */
  #setAsideIfCorrupt(): void {
    let raw: string;
    try {
      if (!existsSync(this.file)) return;
      raw = readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '');
    } catch {
      return;
    }
    if (!raw.trim()) return;
    let readable = false;
    try {
      const parsed: unknown = JSON.parse(raw);
      readable = Array.isArray(parsed) || (isRecord(parsed) && Array.isArray(parsed.facts));
    } catch {
      readable = false;
    }
    if (readable) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = `${this.file}.corrupt-${stamp}-${randomBytes(2).toString('hex')}`;
    try {
      renameSync(this.file, backup);
    } catch (err) {
      log.warn('perfil v2 corrupto y no se pudo apartar; no se sobrescribe', { err: String(err) });
      throw new Error('El perfil está corrupto y no se pudo apartar; no se sobrescribe');
    }
    log.warn('perfil v2 corrupto apartado antes de escribir', { backup });
  }

  #serialize(facts: ProfileFact[]): string {
    return `${JSON.stringify(facts, null, 2)}\n`;
  }

  /**
   * tmp + rename en el mismo directorio: el rename es atómico y, si el proceso
   * muere antes, el fichero anterior sigue completo. El temporal no se reutiliza
   * para que dos instancias no puedan pisarse a mitad de escritura.
   */
  #write(facts: ProfileFact[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    this.#setAsideIfCorrupt();
    const tmp = `${this.file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      writeFileSync(tmp, this.#serialize(facts), 'utf8');
      renameSync(tmp, this.file);
    } catch (err) {
      try {
        rmSync(tmp, { force: true });
      } catch (cleanupError) {
        log.warn('no se pudo borrar el temporal del perfil', { err: String(cleanupError) });
      }
      throw err;
    }
    log.debug('perfil v2 escrito', { facts: facts.length });
    this.sincronizarEspejo();
  }
}
