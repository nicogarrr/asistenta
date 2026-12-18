/**
 * Parser seguro de SKILL.md estilo OpenClaw/agentskills.
 *
 * Una skill es un directorio con un SKILL.md: frontmatter YAML acotado más
 * cuerpo Markdown con las instrucciones. Aquí no se interpreta YAML general
 * (sin anclas, sin tipos exóticos, sin claves duplicadas): se acepta el
 * subconjunto documentado en docs/openclaw-canales-plugins.md y todo lo demás
 * se rechaza con el motivo. Parsear no es admitir: `admitirSkill` exige
 * además licencia permitida y hash SHA-256 del cuerpo que coincida, y
 * comprueba los requisitos (binarios, variables, sistema, capacidades)
 * contra el entorno real antes de que la skill entre en el prompt.
 */
import { createHash } from 'node:crypto';
import {
  CAPACIDADES_PLUGIN,
  type CapacidadPlugin,
  LICENCIAS_PERMITIDAS,
  type LicenciaPermitida,
  type ResultadoValidacion,
} from './manifiesto.js';

export const SKILL_MD_MAX_BYTES = 64 * 1024;

export interface RequisitosSkill {
  /** Binarios que deben existir en el PATH (nombres, nunca rutas ni shell). */
  bins: string[];
  /** Variables de entorno que deben estar presentes (solo el nombre). */
  env: string[];
  /** Sistemas donde la skill tiene sentido. Vacío = cualquiera. */
  os: Array<'linux' | 'darwin' | 'win32'>;
  /** Capacidades del plugin SDK que la skill necesita concedidas. */
  capacidades: CapacidadPlugin[];
}

export interface SkillMd {
  nombre: string;
  descripcion: string;
  version?: string;
  licencia?: LicenciaPermitida;
  /** SHA-256 hex declarado del cuerpo normalizado. */
  sha256?: string;
  /** La skill trae/usa scripts: exige sandbox y Gate para ejecutarlos. */
  scripts: boolean;
  requisitos: RequisitosSkill;
  cuerpo: string;
}

const CLAVES = new Set([
  'name',
  'description',
  'version',
  'license',
  'sha256',
  'scripts',
  'requires',
]);
const CLAVES_REQUIRES = new Set(['bins', 'env', 'os', 'capabilities']);
const NOMBRE_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const BIN_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const ENV_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const SISTEMAS = ['linux', 'darwin', 'win32'] as const;

/** Hash del cuerpo tal como se firma: LF, sin espacios finales, un \n final. */
export function hashCuerpoSkill(cuerpo: string): string {
  const normalizado = `${cuerpo
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim()}\n`;
  return createHash('sha256').update(normalizado, 'utf8').digest('hex');
}

function desquote(valor: string): string {
  const v = valor.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    return v.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) {
    return v.slice(1, -1).replace(/''/g, "'");
  }
  return v;
}

/** Lista en línea `[a, b]` o vacía `[]`. Nada de YAML de flujo más allá. */
function listaEnLinea(valor: string): string[] | null {
  const v = valor.trim();
  if (!v.startsWith('[') || !v.endsWith(']')) return null;
  const dentro = v.slice(1, -1).trim();
  if (dentro === '') return [];
  return dentro.split(',').map((item) => desquote(item));
}

interface LineaFrontmatter {
  clave: string;
  valor: string;
  /** Ítems de bloque `- x` que cuelgan de esta clave. */
  items?: string[];
}

/**
 * Lee el frontmatter del subconjunto admitido:
 *   clave: valor
 *   clave: [a, b]
 *   clave:
 *     subclave: [a]
 *     subclave:
 *       - a
 * Devuelve un mapa plano con claves `requires.bins` etc.
 */
function leerFrontmatter(lineas: string[], errores: string[]): Map<string, string | string[]> {
  const mapa = new Map<string, string | string[]>();
  let seccion: string | null = null;
  let pendiente: LineaFrontmatter | null = null;

  const cerrarPendiente = () => {
    if (!pendiente) return;
    const clavePlana = seccion ? `${seccion}.${pendiente.clave}` : pendiente.clave;
    if (mapa.has(clavePlana)) {
      errores.push(`clave duplicada en el frontmatter: ${clavePlana}`);
    } else if (pendiente.items !== undefined) {
      mapa.set(clavePlana, pendiente.items);
    } else {
      const lista = listaEnLinea(pendiente.valor);
      mapa.set(clavePlana, lista ?? desquote(pendiente.valor));
    }
    pendiente = null;
  };

  for (const lineaCruda of lineas) {
    if (lineaCruda.includes('\t')) {
      errores.push('el frontmatter no admite tabuladores');
      continue;
    }
    if (lineaCruda.trim() === '' || lineaCruda.trim().startsWith('#')) continue;
    const sangria = lineaCruda.length - lineaCruda.trimStart().length;
    const linea = lineaCruda.trim();
    if (linea.startsWith('- ')) {
      if (!pendiente || sangria === 0) {
        errores.push(`ítem de lista sin clave: «${linea}»`);
        continue;
      }
      pendiente.items ??= [];
      pendiente.items.push(desquote(linea.slice(2)));
      continue;
    }
    const corte = linea.indexOf(':');
    if (corte <= 0) {
      errores.push(`línea de frontmatter no válida: «${linea}»`);
      continue;
    }
    const clave = linea.slice(0, corte).trim();
    const valor = linea.slice(corte + 1).trim();
    if (sangria === 0) {
      cerrarPendiente();
      seccion = null;
      if (valor === '' && clave === 'requires') {
        seccion = 'requires';
        if (mapa.has('requires')) errores.push('clave duplicada en el frontmatter: requires');
        mapa.set('requires', 'seccion');
      } else {
        pendiente = { clave, valor };
      }
    } else if (sangria === 2 && seccion === 'requires') {
      cerrarPendiente();
      pendiente = { clave, valor };
    } else {
      errores.push(`sangría no admitida en «${linea}» (0 o 2 espacios dentro de requires)`);
    }
  }
  cerrarPendiente();
  return mapa;
}

function listaDe(mapa: Map<string, string | string[]>, clave: string, errores: string[]): string[] {
  const valor = mapa.get(clave);
  if (valor === undefined) return [];
  if (typeof valor === 'string') {
    if (valor === '') return [];
    errores.push(`${clave} debe ser una lista [a, b] o de bloque`);
    return [];
  }
  return valor;
}

/**
 * Parsea un SKILL.md. Exige name, description y cuerpo real; el resto se
 * valida si viene. Licencia y hash se exigen en `admitirSkill`, no aquí,
 * para poder enseñar al dueño qué falta en vez de un rechazo mudo.
 */
export function parsearSkillMd(texto: string): ResultadoValidacion<SkillMd> {
  const errores: string[] = [];
  if (Buffer.byteLength(texto, 'utf8') > SKILL_MD_MAX_BYTES) {
    return { ok: false, errores: [`SKILL.md supera ${SKILL_MD_MAX_BYTES} bytes`] };
  }
  const normalizado = texto.replace(/\r\n/g, '\n');
  if (!normalizado.startsWith('---\n')) {
    return { ok: false, errores: ['SKILL.md debe empezar con frontmatter ---'] };
  }
  const cierre = normalizado.indexOf('\n---\n', 4);
  const cierreFinal = normalizado.endsWith('\n---') ? normalizado.length - 4 : -1;
  const finFrontmatter = cierre >= 0 ? cierre : cierreFinal;
  if (finFrontmatter < 0) {
    return { ok: false, errores: ['frontmatter sin cerrar con ---'] };
  }
  const lineas = normalizado.slice(4, finFrontmatter).split('\n');
  const cuerpo = normalizado.slice(finFrontmatter + 5).trim();
  const mapa = leerFrontmatter(lineas, errores);

  for (const clave of mapa.keys()) {
    if (clave === 'requires') continue;
    if (clave.startsWith('requires.')) {
      if (!CLAVES_REQUIRES.has(clave.slice('requires.'.length))) {
        errores.push(`requires.${clave.slice('requires.'.length)} no es un requisito conocido`);
      }
    } else if (!CLAVES.has(clave)) {
      errores.push(`«${clave}» no es una clave conocida del frontmatter`);
    }
  }

  const nombre = mapa.get('name');
  if (typeof nombre !== 'string' || !NOMBRE_RE.test(nombre) || nombre.length > 64) {
    errores.push('name es obligatorio y debe ser un slug en minúsculas');
  }
  const descripcion = mapa.get('description');
  if (
    typeof descripcion !== 'string' ||
    descripcion.trim().length < 1 ||
    descripcion.length > 300
  ) {
    errores.push('description es obligatoria (1-300 caracteres)');
  }
  const version = mapa.get('version');
  if (version !== undefined && (typeof version !== 'string' || !SEMVER_RE.test(version))) {
    errores.push('version debe ser semver (x.y.z)');
  }
  const licencia = mapa.get('license');
  if (
    licencia !== undefined &&
    (typeof licencia !== 'string' ||
      !(LICENCIAS_PERMITIDAS as readonly string[]).includes(licencia))
  ) {
    errores.push(`license «${String(licencia)}» no está en la lista permitida`);
  }
  const sha256 = mapa.get('sha256');
  if (sha256 !== undefined && (typeof sha256 !== 'string' || !SHA256_RE.test(sha256))) {
    errores.push('sha256 debe ser 64 hex en minúsculas');
  }
  const scriptsCrudo = mapa.get('scripts');
  if (scriptsCrudo !== undefined && scriptsCrudo !== 'true' && scriptsCrudo !== 'false') {
    errores.push('scripts debe ser true o false');
  }
  if (cuerpo.length < 20) errores.push('el cuerpo de la skill es demasiado corto');

  const bins = listaDe(mapa, 'requires.bins', errores);
  for (const bin of bins) {
    if (!BIN_RE.test(bin)) errores.push(`requires.bins «${bin}» no es un nombre de binario seguro`);
  }
  const env = listaDe(mapa, 'requires.env', errores);
  for (const nombreEnv of env) {
    if (!ENV_RE.test(nombreEnv)) {
      errores.push(`requires.env «${nombreEnv}» no es un nombre de variable válido`);
    }
  }
  const os: Array<'linux' | 'darwin' | 'win32'> = [];
  for (const sistema of listaDe(mapa, 'requires.os', errores)) {
    if (!(SISTEMAS as readonly string[]).includes(sistema)) {
      errores.push(`requires.os «${sistema}» no es linux, darwin ni win32`);
    } else if (!os.includes(sistema as (typeof SISTEMAS)[number])) {
      os.push(sistema as (typeof SISTEMAS)[number]);
    }
  }
  const capacidades: CapacidadPlugin[] = [];
  for (const cap of listaDe(mapa, 'requires.capabilities', errores)) {
    if (!(CAPACIDADES_PLUGIN as readonly string[]).includes(cap)) {
      errores.push(`requires.capabilities «${cap}» no es una capacidad conocida`);
    } else if (!capacidades.includes(cap as CapacidadPlugin)) {
      capacidades.push(cap as CapacidadPlugin);
    }
  }
  if (errores.length > 0) return { ok: false, errores };
  return {
    ok: true,
    valor: {
      nombre: nombre as string,
      descripcion: (descripcion as string).trim(),
      ...(typeof version === 'string' ? { version } : {}),
      ...(typeof licencia === 'string' ? { licencia: licencia as LicenciaPermitida } : {}),
      ...(typeof sha256 === 'string' ? { sha256 } : {}),
      scripts: scriptsCrudo === 'true',
      requisitos: { bins, env, os, capacidades },
      cuerpo,
    },
  };
}

export interface EntornoSkill {
  /** Binarios presentes en el PATH. */
  binsDisponibles: ReadonlySet<string>;
  /** Nombres de variables presentes (nunca sus valores). */
  envPresentes: ReadonlySet<string>;
  plataforma: string;
  capacidadesConcedidas: ReadonlySet<CapacidadPlugin>;
  sandboxDisponible: boolean;
}

export type AdmisionSkill = { ok: true; skill: SkillMd } | { ok: false; errores: string[] };

/**
 * Admisión de una skill de terceros: sin licencia permitida o sin hash que
 * coincida con el cuerpo, no entra. Los requisitos se comprueban contra el
 * entorno y una skill con scripts sin sandbox tampoco entra.
 */
export function admitirSkill(skill: SkillMd, entorno: EntornoSkill): AdmisionSkill {
  const errores: string[] = [];
  if (!skill.licencia) {
    errores.push('skill sin licencia: no se admite código/instrucciones sin licencia');
  }
  if (!skill.sha256) {
    errores.push('skill sin sha256: no se admite sin hash del cuerpo');
  } else if (skill.sha256 !== hashCuerpoSkill(skill.cuerpo)) {
    errores.push('el sha256 no coincide con el cuerpo: la skill cambió desde que se firmó');
  }
  for (const bin of skill.requisitos.bins) {
    if (!entorno.binsDisponibles.has(bin)) errores.push(`falta el binario requerido: ${bin}`);
  }
  for (const nombreEnv of skill.requisitos.env) {
    if (!entorno.envPresentes.has(nombreEnv)) {
      errores.push(`falta la variable de entorno requerida: ${nombreEnv}`);
    }
  }
  if (
    skill.requisitos.os.length > 0 &&
    !skill.requisitos.os.includes(entorno.plataforma as (typeof SISTEMAS)[number])
  ) {
    errores.push(
      `la skill es para ${skill.requisitos.os.join(', ')}, no para ${entorno.plataforma}`,
    );
  }
  for (const cap of skill.requisitos.capacidades) {
    if (!entorno.capacidadesConcedidas.has(cap)) {
      errores.push(`capacidad requerida no concedida: ${cap}`);
    }
  }
  if (skill.scripts && !entorno.sandboxDisponible) {
    errores.push('la skill usa scripts y no hay sandbox disponible');
  }
  return errores.length > 0 ? { ok: false, errores } : { ok: true, skill };
}
