/**
 * Equipo de build: orquestador EXPLORER -> PLANNER -> IMPLEMENTER para builds
 * grandes multi-archivo (ROADMAP.md, «Multi-agente», patron Hermes).
 *
 * Lo que NO es: un segundo agente con permisos. No crea hijos ni habla con el
 * modelo: recibe un `EquipoRunner` ya cableado (en la practica, la tool
 * `delegate` del hilo) y lo llama en secuencia con los prompts de cada fase.
 * Asi hereda enteros los limites del pool de subagentes (profundidad,
 * concurrencia, timeout, herramientas de solo lectura) sin duplicarlos aqui.
 *
 * Contrato de efectos, deliberadamente estricto:
 * - El orquestador NO escribe. Las fases devuelven texto; la fase IMPLEMENTER
 *   devuelve propuestas por archivo que se parsean de forma defensiva
 *   (`parsePropuestas` + `validarRutaPropuesta`) y se devuelven al llamador.
 *   Quien aplica es el agente principal, con su herramienta `write` y su
 *   puerta de permisos de siempre: el equipo no abre ninguna via de escritura
 *   que no existiera ya.
 * - Nada de lo que devuelve un subagente se ejecuta: el plan y las propuestas
 *   son DATOS (texto del modelo hijo), nunca comandos.
 * - Los textos que entran en la siguiente fase van recortados (sliceSafe):
 *   un EXPLORER verboso no puede inflar el prompt del PLANNER sin tope.
 *
 * Persistencia: ninguna. Si el proceso cae a mitad, el build se repite desde
 * el principio (los subagentes son de solo lectura: repetir no duplica nada).
 */

import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { sliceSafe } from '../text.js';

/**
 * Clave estable de un build: el mismo objetivo, pistas y sesión piden la misma.
 * La sesión va en la clave: dos chats distintos con el mismo objetivo NO
 * comparten diario (cada uno retoma solo su propio build).
 */
export function claveBuild(objetivo: string, pistas: string | undefined, sesion?: string): string {
  return createHash('sha256')
    .update(`${sesion ?? ''}\n${objetivo.trim()}\n${pistas?.trim() ?? ''}`)
    .digest('hex')
    .slice(0, 24);
}

/** Limites duros del equipo. */
export interface EquipoLimits {
  /** Pasos del plan que se implementan como mucho (el resto queda listado). */
  maxPasos: number;
  /** Archivos propuestos aceptados en total; los demas se descartan contados. */
  maxArchivos: number;
  /** Caracteres de contenido aceptados por archivo propuesto. */
  maxArchivoChars: number;
  /** Techo del texto de una fase que entra en el prompt de la siguiente. */
  maxContextoChars: number;
  /** Techo del objetivo y de las pistas del usuario. */
  maxObjetivoChars: number;
  /**
   * Rondas de reparación tras la revisión cruzada (0 = sin revisión). Una
   * propuesta revisada no se vuelve a revisar: el bucle está acotado aquí.
   */
  maxReparaciones: number;
  /** Contenido por archivo que ve la revisión cruzada (el resto se recorta). */
  maxRevisionArchivoChars: number;
}

export const EQUIPO_DEFAULT_LIMITS: Readonly<EquipoLimits> = Object.freeze({
  maxPasos: 6,
  maxArchivos: 12,
  maxArchivoChars: 60_000,
  maxContextoChars: 6_000,
  maxObjetivoChars: 2_000,
  maxReparaciones: 1,
  maxRevisionArchivoChars: 4_000,
});

/** Roles que usa el equipo; los mismos que entiende `delegate`. */
export type EquipoRole = 'explorer' | 'planner' | 'implementer';

/** Llamada a un subagente ya cableado (pool, aislamiento y timeout incluidos). */
export interface EquipoRunner {
  run(request: {
    task: string;
    role: EquipoRole;
    signal?: AbortSignal;
  }): Promise<{ text: string; error?: string }>;
}

/** Un archivo propuesto por la fase IMPLEMENTER, ya validado. */
export interface PropuestaArchivo {
  /** Ruta relativa al repo, normalizada con '/'. Nunca absoluta ni con '..'. */
  path: string;
  /** Contenido completo propuesto para el archivo (texto, nunca se ejecuta). */
  contenido: string;
  /** Paso del plan que la produjo (1-based). */
  paso: number;
  /** true si el contenido llego al tope y se recorto: NO aplicar sin revisar. */
  recortado: boolean;
}

export type EquipoFase = 'explorer' | 'planner' | 'implementer' | 'reviewer';

export interface EquipoFallo {
  fase: EquipoFase;
  /** Paso del plan (1-based); solo en fase implementer. */
  paso?: number;
  error: string;
}

/** Estado de un build en marcha, tal como lo persiste el diario (equipo-journal). */
export interface EquipoBuildState {
  /** sha256(objetivo + '\n' + pistas): el mismo build pide la misma clave. */
  clave: string;
  startedAt: number;
  exploracion?: string;
  plan?: string[];
  pasosSinImplementar?: string[];
  /** Propuestas de los pasos ya implementados (su `paso` dice cuáles son). */
  propuestas?: PropuestaArchivo[];
  fallos?: EquipoFallo[];
  revision?: EquipoRevision;
  /** Métricas de las fases ya hechas: una caída no borra los tiempos medidos. */
  metricas?: EquipoFaseMetrica[];
}

/** Lo que el orquestador necesita del diario; la implementación real es EquipoJournal. */
export interface EquipoJournalLike {
  get(clave: string): EquipoBuildState | undefined;
  save(state: EquipoBuildState): void;
  remove(clave: string): void;
}

/** Medida real de una llamada a subagente dentro del build. */
export interface EquipoFaseMetrica {
  /** Fase medida: explorer, planner, implementer:<paso> o revision. */
  fase: string;
  /** Duración real de la llamada al subagente, en ms. */
  ms: number;
  /** Tamaño del prompt enviado (chars): el coste de tokens de esa fase. */
  promptChars: number;
}

/** Resultado de la revisión cruzada de las propuestas contra el plan. */
export interface EquipoRevision {
  /** true si el revisor devolvió «OK» (sin problemas que señalar). */
  limpia: boolean;
  /** Problemas concretos que señaló (vacío si limpia). Texto del hijo: datos. */
  notas: string;
  /** Pasos re-propuestos con las notas de la revisión (1-based). */
  reparados: number[];
}

/** Lo que devuelve `runEquipoBuild`: datos estructurados + texto para el modelo. */
export interface EquipoBuildResult {
  /** Plan numerado tal como lo devolvio PLANNER (recortado al tope de pasos). */
  plan: string[];
  /** Pasos del plan que no se implementaron por el tope `maxPasos`. */
  pasosSinImplementar: string[];
  propuestas: PropuestaArchivo[];
  fallos: EquipoFallo[];
  /**
   * Resumen de EXPLORER (recortado): los hechos sobre los que se planifico.
   * El llamador lo ensena para que el resultado sea auditable.
   */
  exploracion: string;
  /** Error que paro el build antes de terminar (explorer o planner). */
  error?: string;
  /** Revisión cruzada de las propuestas (solo si había algo que revisar). */
  revision?: EquipoRevision;
  /** Fases que NO se repitieron porque el diario ya las tenía hechas (reinicio). */
  reanudado?: string[];
  /** Medida real por llamada a subagente (duración y tamaño del prompt). */
  metricas?: EquipoFaseMetrica[];
}

const PASO_RE = /^\s*(?:#{1,6}\s*)?(?:paso\s+)?(\d{1,2})[.):]\s+(.+)$/i;
const ARCHIVO_RE = /^\s*(?:archivo|file)\s*:\s*(\S.+?)\s*$/i;
/** ```lang, ```path=ruta o ```lang path=ruta: apertura de bloque de codigo. */
const FENCE_PATH_RE = /^\s*```(?:[\w-]+\s+)?(?:path|archivo)=["']?([^\s"']+)["']?\s*$/;
const FENCE_RE = /^\s*```[\w-]*\s*$/;

function cap(text: string, max: number): string {
  return text.length > max ? `${sliceSafe(text, max)}… [recortado]` : text;
}

/**
 * Plan numerado -> pasos. Acepta «1.», «1)», «Paso 1:» y encabezados
 * «## 1.»; ignora lo que no sea una linea numerada. Devuelve como mucho
 * `max` pasos y el resto en `resto` (el llamador los lista como pendientes).
 */
export function parsePlan(
  texto: string,
  max: number = EQUIPO_DEFAULT_LIMITS.maxPasos,
): { pasos: string[]; resto: string[] } {
  const pasos: string[] = [];
  let actual: string | null = null;
  const cierra = (): void => {
    if (actual !== null && actual.trim() !== '') pasos.push(actual.trim());
    actual = null;
  };
  for (const linea of texto.split('\n')) {
    const m = PASO_RE.exec(linea);
    if (m) {
      cierra();
      actual = m[2] ?? '';
    } else if (actual !== null && linea.trim() !== '') {
      // Continuacion del paso anterior (archivos, riesgos...): se conserva.
      actual += `\n${linea.trim()}`;
    }
  }
  cierra();
  if (pasos.length <= max) return { pasos, resto: [] };
  return { pasos: pasos.slice(0, max), resto: pasos.slice(max) };
}

/**
 * Una ruta propuesta por el hijo es DATO hostil: puede apuntar fuera del
 * repo, a un secreto o a un fichero del propio agente. Se normaliza y se
 * rechaza todo lo que no sea una ruta relativa limpia dentro del proyecto.
 * Devuelve la ruta normalizada o null si no es aceptable.
 */
export function validarRutaPropuesta(raw: string): string | null {
  // Sin espacios extremos ni comillas que el modelo ponga alrededor.
  const limpia = raw.trim().replace(/^["'`]+|["'`]+$/g, '');
  if (limpia === '' || limpia.length > 200) return null;
  // Separadores Windows -> POSIX antes de validar.
  const p = limpia.replace(/\\/g, '/');
  if (p.startsWith('/') || /^[a-zA-Z]:\//.test(p) || p.startsWith('~')) return null;
  const partes = p.split('/').filter((s) => s !== '' && s !== '.');
  if (partes.length === 0 || partes.some((s) => s === '..')) return null;
  const normalizada = partes.join('/');
  const baja = normalizada.toLowerCase();
  // Secretos y estado del propio agente: ni propuestas ni lectura accidental.
  const nombre = partes[partes.length - 1]?.toLowerCase() ?? '';
  if (
    nombre === '.env' ||
    nombre.startsWith('.env.') ||
    baja.includes('/.env') ||
    baja.startsWith('.env') ||
    /(^|\/)(vault|secretos?|credenciales|credentials)(\/|\.|$)/.test(baja) ||
    /\.(pem|key|p12|pfx)$/.test(nombre)
  ) {
    return null;
  }
  return normalizada;
}

/**
 * Propuestas por archivo del texto de un IMPLEMENTER.
 *
 * Contrato pedido al hijo: una linea «Archivo: ruta/relativa» seguida de un
 * bloque ``` con el contenido. Se acepta ademas ```path=ruta por tolerancia.
 * Todo lo que no encaje en el contrato se ignora (es prosa del modelo), y
 * cada ruta pasa por `validarRutaPropuesta`: una propuesta con ruta mala se
 * descarta contada, nunca se corrige «a ojo».
 */
export function parsePropuestas(
  texto: string,
  paso: number,
  limits: Readonly<EquipoLimits> = EQUIPO_DEFAULT_LIMITS,
  ya: number = 0,
): { propuestas: PropuestaArchivo[]; descartadas: number } {
  const propuestas: PropuestaArchivo[] = [];
  let descartadas = 0;
  const lineas = texto.split('\n');
  let rutaPendiente: string | null = null;
  let enBloque = false;
  let cuerpo: string[] = [];

  const cierraBloque = (): void => {
    enBloque = false;
    if (rutaPendiente !== null) {
      const path = validarRutaPropuesta(rutaPendiente);
      const contenido = cuerpo.join('\n');
      if (path === null || contenido.trim() === '') {
        descartadas++;
      } else if (ya + propuestas.length >= limits.maxArchivos) {
        descartadas++;
      } else {
        const recortado = contenido.length > limits.maxArchivoChars;
        propuestas.push({
          path,
          contenido: recortado ? sliceSafe(contenido, limits.maxArchivoChars) : contenido,
          paso,
          recortado,
        });
      }
      rutaPendiente = null;
    }
    cuerpo = [];
  };

  for (const linea of lineas) {
    if (enBloque) {
      if (/^\s*```/.test(linea)) cierraBloque();
      else cuerpo.push(linea);
      continue;
    }
    const fencePath = FENCE_PATH_RE.exec(linea);
    if (fencePath || FENCE_RE.test(linea)) {
      // Cabecera ```path=...: sirve de ruta si no hubo linea «Archivo:».
      if (rutaPendiente === null && fencePath?.[1]) rutaPendiente = fencePath[1];
      enBloque = true;
      cuerpo = [];
      continue;
    }
    const cab = ARCHIVO_RE.exec(linea);
    if (cab) {
      // Dos cabeceras seguidas sin bloque: la primera quedo sin contenido.
      if (rutaPendiente !== null) descartadas++;
      rutaPendiente = cab[1] ?? null;
    }
  }
  // Al final del texto: un bloque sin cerrar o una cabecera sin bloque se
  // descartan contados (contenido dudoso o ausente).
  if (rutaPendiente !== null) descartadas++;
  return { propuestas, descartadas };
}

/** Prompts de cada fase. El objetivo y las fases anteriores entran recortados. */
export function buildEquipoPrompts(
  objetivo: string,
  pistas: string | undefined,
  limits: Readonly<EquipoLimits> = EQUIPO_DEFAULT_LIMITS,
): {
  explorer: string;
  planner: (exploracion: string) => string;
  implementer: (paso: string, n: number, total: number, contexto: string) => string;
} {
  const meta = cap(objetivo.trim(), limits.maxObjetivoChars);
  const donde = pistas?.trim()
    ? `\nZona o archivos a mirar primero: ${cap(pistas.trim(), limits.maxObjetivoChars)}`
    : '';
  return {
    explorer: [
      'Explora el codigo de este proyecto para preparar un build. Devuelve SOLO hechos comprobados:',
      'archivos y funciones que importan para el objetivo, como se conectan, convenciones que hay que respetar y lo que no pudiste comprobar.',
      `Objetivo: ${meta}${donde}`,
    ].join(' '),
    planner: (exploracion) =>
      [
        'Planifica este build de codigo. Devuelve un plan numerado y minimo:',
        `${limits.maxPasos} pasos como mucho, cada paso con lo que cambiar y los archivos afectados, ordenado para poder aplicarse en secuencia.`,
        'No escribas codigo ni ejecutes nada.',
        `Objetivo: ${meta}${donde}`,
        '',
        'Hechos del explorador:',
        cap(exploracion, limits.maxContextoChars),
      ].join('\n'),
    implementer: (paso, n, total, contexto) =>
      [
        `Implementa el paso ${n} de ${total} de este build. NO puedes escribir ni ejecutar:`,
        'devuelve el cambio como bloques por archivo con este formato exacto, un archivo tras otro:',
        'una linea «Archivo: ruta/relativa/al/proyecto» y debajo un bloque ``` con el contenido completo del archivo.',
        'Quien te delega aplica los cambios; propone solo lo del paso indicado y di al final que prueba lo cubre.',
        `Objetivo: ${meta}${donde}`,
        `Paso ${n}: ${paso}`,
        '',
        'Contexto:',
        cap(contexto, limits.maxContextoChars),
      ].join('\n'),
  };
}

/**
 * Corre el build completo: EXPLORER -> PLANNER -> IMPLEMENTER por paso.
 * Secuencial a proposito: cada fase necesita la anterior, y el pool ya limita
 * la concurrencia global. Los fallos de un paso IMPLEMENTER se anotan y el
 * build sigue con el siguiente; los de EXPLORER/PLANNER paran el build (sin
 * exploracion no hay plan defendible).
 */
export async function runEquipoBuild(
  objetivo: string,
  pistas: string | undefined,
  runner: EquipoRunner,
  options: {
    limits?: Readonly<EquipoLimits>;
    signal?: AbortSignal;
    /**
     * Diario de progreso (core/equipo-journal.ts): con él, un build cortado
     * por un reinicio se retoma por la primera fase sin hacer cuando se pide
     * el MISMO objetivo. Sin él, el build vive solo en memoria.
     */
    journal?: EquipoJournalLike;
    /** Chat del hilo: entra en la clave del diario para no mezclar builds entre chats. */
    sesion?: string;
  } = {},
): Promise<EquipoBuildResult> {
  const limits = options.limits ?? EQUIPO_DEFAULT_LIMITS;
  const prompts = buildEquipoPrompts(objetivo, pistas, limits);
  const fallos: EquipoFallo[] = [];

  // Objetivo vacío o de solo espacios: ni una llamada a subagente.
  if (objetivo.trim() === '') {
    return {
      plan: [],
      pasosSinImplementar: [],
      propuestas: [],
      fallos,
      exploracion: '',
      error: 'El objetivo llegó vacío; sin saber qué construir no hay build que hacer.',
    };
  }

  if (options.signal?.aborted) {
    return {
      plan: [],
      pasosSinImplementar: [],
      propuestas: [],
      fallos,
      exploracion: '',
      error: 'Build cancelado antes de empezar.',
    };
  }

  // Diario de progreso: el mismo objetivo retoma el build por la primera fase
  // sin hacer. Lo guardado son DATOS del orquestador (nunca se ejecutan).
  const journal = options.journal;
  const clave = journal ? claveBuild(objetivo, pistas, options.sesion) : undefined;
  let previo: EquipoBuildState | undefined;
  try {
    previo = journal && clave !== undefined ? journal.get(clave) : undefined;
  } catch {
    // Un diario roto no puede tumbar el build: se empieza de cero.
    previo = undefined;
  }
  const reanudado: string[] = [];
  // Las fases de antes de la caída ya traían sus tiempos medidos: se conservan.
  const metricas: EquipoFaseMetrica[] = [...(previo?.metricas ?? [])];
  /** Cada llamada al subagente se cronometra: nada de tiempos estimados. */
  const corre = (
    fase: string,
    req: { task: string; role: EquipoRole; signal?: AbortSignal },
  ): Promise<{ text: string; error?: string }> => {
    const t0 = performance.now();
    return runner.run(req).then((r) => {
      metricas.push({
        fase,
        ms: Math.round(performance.now() - t0),
        promptChars: req.task.length,
      });
      return r;
    });
  };
  const startedAt = previo?.startedAt ?? Date.now();
  const guarda = (parcial: Omit<EquipoBuildState, 'clave' | 'startedAt' | 'metricas'>): void => {
    if (journal && clave !== undefined)
      journal.save({ clave, startedAt, ...parcial, metricas: [...metricas] });
  };

  let exploracion: string;
  if (typeof previo?.exploracion === 'string' && previo.exploracion !== '') {
    exploracion = previo.exploracion;
    reanudado.push('explorer');
  } else {
    const explorado = await corre('explorer', {
      task: prompts.explorer,
      role: 'explorer',
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (explorado.error !== undefined || explorado.text.trim() === '') {
      return {
        plan: [],
        pasosSinImplementar: [],
        propuestas: [],
        fallos,
        exploracion: '',
        error:
          explorado.error ?? 'El explorador no devolvio nada; sin hechos no hay plan defendible.',
        ...(metricas.length > 0 ? { metricas } : {}),
      };
    }
    exploracion = cap(explorado.text.trim(), limits.maxContextoChars);
    guarda({ exploracion });
  }

  let pasos: string[];
  let resto: string[];
  if (Array.isArray(previo?.plan) && previo.plan.length > 0) {
    pasos = previo.plan;
    resto = previo.pasosSinImplementar ?? [];
    reanudado.push('planner');
  } else {
    const planeado = await corre('planner', {
      task: prompts.planner(exploracion),
      role: 'planner',
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (planeado.error !== undefined || planeado.text.trim() === '') {
      return {
        plan: [],
        pasosSinImplementar: [],
        propuestas: [],
        fallos,
        exploracion,
        error: planeado.error ?? 'El planificador no devolvio nada.',
        ...(metricas.length > 0 ? { metricas } : {}),
      };
    }
    const parsed = parsePlan(planeado.text, limits.maxPasos);
    if (parsed.pasos.length === 0) {
      return {
        plan: [],
        pasosSinImplementar: [],
        propuestas: [],
        fallos,
        exploracion,
        error: `El planificador no devolvio un plan numerado usable. Respuesta (recortada): ${cap(planeado.text, 800)}`,
        ...(metricas.length > 0 ? { metricas } : {}),
      };
    }
    pasos = parsed.pasos;
    resto = parsed.resto;
    guarda({ exploracion, plan: pasos, pasosSinImplementar: resto });
  }

  const propuestas: PropuestaArchivo[] = [...(previo?.propuestas ?? [])];
  if (propuestas.length > 0) {
    const hechos = [...new Set(propuestas.map((p) => p.paso))];
    reanudado.push(`implementer (pasos ${hechos.join(', ')})`);
  }
  if (previo?.fallos) fallos.push(...previo.fallos);
  let descartadas = 0;
  const implementa = async (i: number, notaRevision?: string): Promise<void> => {
    const paso = pasos[i] ?? '';
    const contexto = `Plan completo:\n${pasos.map((p, j) => `${j + 1}. ${p}`).join('\n')}\n\nHechos del explorador:\n${exploracion}${notaRevision ? `\n\nProblemas senalados por la revision (arreglalos en esta propuesta):\n${cap(notaRevision, limits.maxContextoChars)}` : ''}`;
    const r = await corre(`implementer:${i + 1}`, {
      task: prompts.implementer(paso, i + 1, pasos.length, contexto),
      role: 'implementer',
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (r.error !== undefined || r.text.trim() === '') {
      fallos.push({
        fase: 'implementer',
        paso: i + 1,
        error: r.error ?? 'El implementer no devolvio nada.',
      });
      return;
    }
    const parsed = parsePropuestas(r.text, i + 1, limits, propuestas.length);
    propuestas.push(...parsed.propuestas);
    descartadas += parsed.descartadas;
    if (parsed.propuestas.length === 0) {
      fallos.push({
        fase: 'implementer',
        paso: i + 1,
        error:
          'El implementer no devolvio ningun bloque «Archivo: …» valido; su propuesta no se puede aplicar.',
      });
    }
  };

  for (let i = 0; i < pasos.length; i++) {
    if (options.signal?.aborted) {
      fallos.push({
        fase: 'implementer',
        paso: i + 1,
        error: 'Build cancelado (senal de parada).',
      });
      break;
    }
    // Paso ya implementado antes del reinicio: no se repite.
    if (propuestas.some((p) => p.paso === i + 1)) continue;
    await implementa(i);
    guarda({
      exploracion,
      plan: pasos,
      pasosSinImplementar: resto,
      propuestas: [...propuestas],
      fallos: [...fallos],
    });
  }
  if (descartadas > 0) {
    fallos.push({
      fase: 'implementer',
      error: `${descartadas} propuesta(s) de archivo descartadas: ruta no valida, contenido vacio o tope de ${limits.maxArchivos} archivos.`,
    });
  }

  // Revision cruzada: otro subagente (rol planner, solo lectura) contrasta las
  // propuestas con el plan y los hechos. Sin problemas: «OK» y se acabo. Con
  // problemas: una ronda acotada (maxReparaciones) re-propone los pasos
  // afectados con las notas; no se vuelve a revisar (bucle cerrado).
  let revision: EquipoRevision | undefined = previo?.revision;
  if (revision) reanudado.push('revision');
  // Cortado entre el último paso y la revisión: sin esta confesión el
  // resultado enseñaría propuestas sin revisar como si nada.
  if (!revision && propuestas.length > 0 && limits.maxReparaciones > 0 && options.signal?.aborted) {
    fallos.push({
      fase: 'reviewer',
      error: 'Build cancelado antes de la revisión cruzada; las propuestas quedan sin revisar.',
    });
  }
  if (
    !revision &&
    propuestas.length > 0 &&
    limits.maxReparaciones > 0 &&
    !options.signal?.aborted
  ) {
    const vista = propuestas
      .map(
        (p) =>
          `Archivo: ${p.path} (paso ${p.paso})\n\`\`\`\n${cap(p.contenido, limits.maxRevisionArchivoChars)}\n\`\`\``,
      )
      .join('\n');
    const rev = await corre('revision', {
      task: [
        'Revisa estas propuestas de cambio contra el plan y los hechos. Si encajan, responde solo «OK».',
        'Si no, devuelve una lista numerada de problemas concretos: archivo, que falla (plan incumplido, codigo roto, archivo equivocado) y como arreglarlo. No propongas codigo completo.',
        `Objetivo: ${cap(objetivo.trim(), limits.maxObjetivoChars)}${
          pistas?.trim()
            ? `\nZona o archivos a mirar primero: ${cap(pistas.trim(), limits.maxObjetivoChars)}`
            : ''
        }`,
        '',
        'Plan:',
        pasos.map((p, j) => `${j + 1}. ${p}`).join('\n'),
        '',
        'Hechos del explorador:',
        exploracion,
        '',
        'Propuestas:',
        vista,
      ].join('\n'),
      role: 'planner',
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (rev.error !== undefined || rev.text.trim() === '') {
      fallos.push({
        fase: 'reviewer',
        error: rev.error ?? 'La revision no devolvio nada; las propuestas quedan sin revisar.',
      });
    } else if (/^\s*ok\b/i.test(rev.text.trim())) {
      revision = { limpia: true, notas: '', reparados: [] };
    } else {
      const notas = cap(rev.text.trim(), limits.maxContextoChars);
      // Pasos a reparar: los que tienen un archivo nombrado en las notas; si no
      // se puede mapear, se re-proponen todos los que tengan propuestas.
      const conPropuesta = [...new Set(propuestas.map((p) => p.paso))];
      const nombrados = conPropuesta.filter((paso) =>
        propuestas.some((p) => p.paso === paso && notas.includes(p.path)),
      );
      const aReparar = (nombrados.length > 0 ? nombrados : conPropuesta).slice(0, limits.maxPasos);
      const reparados: number[] = [];
      for (const paso of aReparar) {
        if (options.signal?.aborted) break;
        // Fuera las propuestas viejas del paso: la re-propuesta las sustituye.
        for (let k = propuestas.length - 1; k >= 0; k--) {
          if (propuestas[k]?.paso === paso) propuestas.splice(k, 1);
        }
        const antes = propuestas.length;
        await implementa(paso - 1, notas);
        if (propuestas.length > antes) reparados.push(paso);
      }
      revision = { limpia: false, notas, reparados };
    }
  }

  // Build terminado (bien o con incidencias): sale del diario para que la
  // próxima petición del mismo objetivo empiece de cero, no con datos viejos.
  // Cortado por la señal NO se borra: queda para retomarlo tras el reinicio.
  if (!options.signal?.aborted && journal && clave !== undefined) journal.remove(clave);
  return {
    plan: pasos,
    pasosSinImplementar: resto,
    propuestas,
    fallos,
    exploracion,
    ...(revision ? { revision } : {}),
    ...(reanudado.length > 0 ? { reanudado } : {}),
    ...(metricas.length > 0 ? { metricas } : {}),
  };
}
