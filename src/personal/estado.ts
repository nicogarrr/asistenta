/**
 * Estado personal local (entrevista de onboarding, consentimientos, feedback
 * tras acciones y línea base de evals personales). Todo vive en UN fichero
 * JSON dentro del directorio de estado de esta máquina: nada se sube a
 * ningún servidor y borrar el fichero lo borra todo.
 *
 * Genérico a propósito: no conoce a ningún usuario concreto. Cada persona
 * que instala Asistenta genera su propio estado respondiendo (o saltando)
 * la entrevista; sin consentimiento explícito por categoría, una respuesta
 * no se aplica nunca (ver entrevista.ts).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setAsideCorrupt, uniqueTmpPath } from '../fs-tmp.js';
import { log } from '../log.js';

/** Categorías sobre las que se pide consentimiento, una a una. */
export type CategoriaConsentimiento =
  | 'identidad'
  | 'estilo'
  | 'rutinas'
  | 'intereses'
  | 'proactividad'
  | 'aprendizaje';

export const CATEGORIAS: readonly CategoriaConsentimiento[] = [
  'identidad',
  'estilo',
  'rutinas',
  'intereses',
  'proactividad',
  'aprendizaje',
];

/**
 * Equivalencia con las categorías del perfil vivo (memory/perfil-vivo.ts).
 * Son dos alcances distintos —aplicar respuestas de la entrevista frente a
 * aprender hechos solo— y conceder uno NO concede el otro. Pero revocar
 * sí se propaga en ambos sentidos: si la persona dice «deja de usar mi
 * identidad» en una superficie, ninguna otra puede seguir usándola.
 * `proactividad` y `aprendizaje` no tienen equivalente en el perfil.
 */
export const CATEGORIA_PERFIL_EQUIVALENTE: Partial<Record<CategoriaConsentimiento, string>> = {
  identidad: 'identidad',
  estilo: 'preferencias',
  rutinas: 'rutinas',
  intereses: 'intereses',
};

/** Inversa: categoría personal equivalente a una del perfil, si la hay. */
export function categoriaPersonalEquivalente(
  categoriaPerfil: string,
): CategoriaConsentimiento | null {
  for (const [personal, perfil] of Object.entries(CATEGORIA_PERFIL_EQUIVALENTE)) {
    if (perfil === categoriaPerfil) return personal as CategoriaConsentimiento;
  }
  return null;
}

export interface RespuestaEntrevista {
  preguntaId: string;
  categoria: CategoriaConsentimiento;
  /** null = pregunta saltada (no se guarda texto alguno). */
  texto: string | null;
  ts: string;
}

export type EstadoAprendizajeFeedback =
  | 'sin-correccion'
  | 'pendiente-puerta'
  | 'aprendida'
  | 'rechazada-puerta';

export interface FeedbackAccion {
  id: string;
  /** Identificador de la acción valorada (lo pone la superficie que actuó). */
  accionId: string;
  /** Tipo de acción («resumen», «correo», «rutina»…), para estadísticas. */
  tipo: string;
  veredicto: 'util' | 'no-util';
  correccion?: string;
  estadoAprendizaje: EstadoAprendizajeFeedback;
  /** Por qué la puerta no dejó aprender, cuando no dejó. */
  motivoPuerta?: string;
  ts: string;
}

/** Última nota de evals personales, para detectar regresiones. Solo ids. */
export interface BaselineEvals {
  nota: number;
  casos: Record<string, boolean>;
  ts: string;
}

export interface EstadoPersonal {
  version: 1;
  entrevista: {
    iniciada: boolean;
    completada: boolean;
    respuestas: RespuestaEntrevista[];
  };
  /** Ausente = aún no se ha preguntado; false = denegado. Nunca se asume un sí. */
  consentimientos: Partial<Record<CategoriaConsentimiento, boolean>>;
  feedback: FeedbackAccion[];
  baseline: BaselineEvals | null;
}

export function estadoVacio(): EstadoPersonal {
  return {
    version: 1,
    entrevista: { iniciada: false, completada: false, respuestas: [] },
    consentimientos: {},
    feedback: [],
    baseline: null,
  };
}

export const PERSONAL_FILE = 'personal.json';

/** Almacén del estado personal: lectura tolerante, escritura atómica. */
export class AlmacenPersonal {
  readonly #path: string;

  constructor(stateDir: string) {
    this.#path = join(stateDir, PERSONAL_FILE);
  }

  get path(): string {
    return this.#path;
  }

  cargar(): EstadoPersonal {
    if (!existsSync(this.#path)) return estadoVacio();
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.#path, 'utf8').replace(/^\uFEFF/, ''));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('no es un objeto JSON');
      }
      const raw = parsed as Partial<EstadoPersonal>;
      const base = estadoVacio();
      return {
        version: 1,
        entrevista: {
          iniciada: raw.entrevista?.iniciada === true,
          completada: raw.entrevista?.completada === true,
          respuestas: Array.isArray(raw.entrevista?.respuestas)
            ? raw.entrevista.respuestas.filter(
                (r): r is RespuestaEntrevista =>
                  Boolean(r) &&
                  typeof r.preguntaId === 'string' &&
                  CATEGORIAS.includes(r.categoria) &&
                  (typeof r.texto === 'string' || r.texto === null),
              )
            : base.entrevista.respuestas,
        },
        consentimientos:
          raw.consentimientos && typeof raw.consentimientos === 'object'
            ? Object.fromEntries(
                CATEGORIAS.filter((c) => typeof raw.consentimientos?.[c] === 'boolean').map((c) => [
                  c,
                  raw.consentimientos?.[c],
                ]),
              )
            : {},
        feedback: Array.isArray(raw.feedback)
          ? raw.feedback.filter(
              (f): f is FeedbackAccion =>
                Boolean(f) &&
                typeof f.id === 'string' &&
                typeof f.accionId === 'string' &&
                (f.veredicto === 'util' || f.veredicto === 'no-util'),
            )
          : [],
        baseline:
          raw.baseline && typeof raw.baseline.nota === 'number' && raw.baseline.casos
            ? raw.baseline
            : null,
      };
    } catch (err) {
      // Corrupto: se aparta (no se pisa) y se empieza vacío, como el resto
      // de almacenes locales. El dueño puede recuperar el apartado a mano.
      const backup = setAsideCorrupt(this.#path);
      log.warn('estado personal ilegible, apartado y reiniciado', {
        err: String(err),
        backup,
      });
      return estadoVacio();
    }
  }

  guardar(estado: EstadoPersonal): void {
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    const tmp = uniqueTmpPath(this.#path);
    writeFileSync(tmp, `${JSON.stringify(estado, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, this.#path);
  }

  /** Borrado total: entrevista, consentimientos, feedback y baseline. */
  borrar(): boolean {
    if (!existsSync(this.#path)) return false;
    rmSync(this.#path);
    return true;
  }
}
