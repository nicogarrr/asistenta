/**
 * Entrevista breve de onboarding personal (≤5 minutos, saltable entera o
 * pregunta a pregunta) con consentimientos por categoría.
 *
 * Reglas que la hacen segura para cualquier usuario, no solo para el dueño
 * actual:
 * - Saltar es una respuesta válida y no guarda texto alguno.
 * - Responder no basta: una respuesta solo se APLICA (entra en el resumen
 *   personal que ve el agente) si su categoría tiene consentimiento
 *   explícito. Sin consentimiento, queda guardada en local pero inerte, y
 *   el resumen ni la menciona.
 * - Revocar una categoría borra sus respuestas en el acto (no solo las
 *   apaga): lo revocado no puede reaparecer si se vuelve a consentir.
 * - Ninguna pregunta pide secretos, contraseñas ni datos de terceros.
 */
import {
  CATEGORIAS,
  type CategoriaConsentimiento,
  categoriaPersonalEquivalente,
  type EstadoPersonal,
  type RespuestaEntrevista,
} from './estado.js';

export interface PreguntaEntrevista {
  id: string;
  categoria: CategoriaConsentimiento;
  pregunta: string;
  /** Ejemplo de respuesta corta, para que contestar cueste segundos. */
  ejemplo: string;
  segundosEstimados: number;
}

export const PREGUNTAS_ENTREVISTA: readonly PreguntaEntrevista[] = [
  {
    id: 'nombre',
    categoria: 'identidad',
    pregunta: '¿Cómo quieres que te llame?',
    ejemplo: '«Alex» o «sin nombre, directo»',
    segundosEstimados: 15,
  },
  {
    id: 'idioma',
    categoria: 'identidad',
    pregunta: '¿En qué idioma y registro te hablo?',
    ejemplo: '«castellano, de tú»',
    segundosEstimados: 15,
  },
  {
    id: 'longitud',
    categoria: 'estilo',
    pregunta: '¿Respuestas cortas al grano o con detalle?',
    ejemplo: '«cortas; detalle solo si lo pido»',
    segundosEstimados: 20,
  },
  {
    id: 'formato',
    categoria: 'estilo',
    pregunta: '¿Algún formato que te guste o te sobre (listas, emojis, titulares)?',
    ejemplo: '«listas sí, emojis no»',
    segundosEstimados: 20,
  },
  {
    id: 'horarios',
    categoria: 'rutinas',
    pregunta: '¿Tus horarios típicos y cuándo no molestar?',
    ejemplo: '«trabajo 9–18; no molestar después de las 23»',
    segundosEstimados: 30,
  },
  {
    id: 'semana',
    categoria: 'rutinas',
    pregunta: '¿Cómo es tu semana tipo (trabajo, deporte, familia…)?',
    ejemplo: '«oficina L–V, deporte M/J, finde en familia»',
    segundosEstimados: 30,
  },
  {
    id: 'temas',
    categoria: 'intereses',
    pregunta: '¿Qué temas sigues y quieres que tenga presentes?',
    ejemplo: '«tecnología, vivienda en mi zona, running»',
    segundosEstimados: 30,
  },
  {
    id: 'objetivos',
    categoria: 'intereses',
    pregunta: '¿Algún objetivo actual en el que pueda ayudarte?',
    ejemplo: '«preparar una oposición este año»',
    segundosEstimados: 30,
  },
  {
    id: 'avisos',
    categoria: 'proactividad',
    pregunta: '¿De qué puedo avisarte sin que me lo pidas?',
    ejemplo: '«solo de lo urgente; nada de resúmenes diarios»',
    segundosEstimados: 25,
  },
  {
    id: 'frecuencia-avisos',
    categoria: 'proactividad',
    pregunta: '¿Cuánta proactividad quieres: mínima, normal o mucha?',
    ejemplo: '«mínima»',
    segundosEstimados: 15,
  },
  {
    id: 'aprendizaje',
    categoria: 'aprendizaje',
    pregunta: '¿Puedo aprender de tus correcciones para no repetir errores?',
    ejemplo: '«sí, pero enséñame lo aprendido»',
    segundosEstimados: 20,
  },
];

/** Presupuesto total de la entrevista: nunca más de 5 minutos. */
export const ENTREVISTA_MAX_SEGUNDOS = 300;

export function segundosEstimadosEntrevista(): number {
  return PREGUNTAS_ENTREVISTA.reduce((n, p) => n + p.segundosEstimados, 0);
}

const clonar = (estado: EstadoPersonal): EstadoPersonal => structuredClone(estado);

function respondidas(estado: EstadoPersonal): Set<string> {
  const hechas = new Set(estado.entrevista.respuestas.map((r) => r.preguntaId));
  // Un «no» borra las respuestas, pero no vuelve a preguntar por lo denegado.
  for (const p of PREGUNTAS_ENTREVISTA) {
    if (estado.consentimientos[p.categoria] === false) hechas.add(p.id);
  }
  return hechas;
}

/** Siguiente pregunta sin responder ni saltar, o null si ya no quedan. */
export function siguientePregunta(estado: EstadoPersonal): PreguntaEntrevista | null {
  const hechas = respondidas(estado);
  return PREGUNTAS_ENTREVISTA.find((p) => !hechas.has(p.id)) ?? null;
}

export function progresoEntrevista(estado: EstadoPersonal): {
  hechas: number;
  total: number;
  completada: boolean;
} {
  const hechas = respondidas(estado).size;
  return {
    hechas,
    total: PREGUNTAS_ENTREVISTA.length,
    completada: siguientePregunta(estado) === null,
  };
}

function registrar(
  estado: EstadoPersonal,
  pregunta: PreguntaEntrevista,
  texto: string | null,
  ahora: string,
): EstadoPersonal {
  const next = clonar(estado);
  next.entrevista.iniciada = true;
  next.entrevista.respuestas = next.entrevista.respuestas.filter(
    (r) => r.preguntaId !== pregunta.id,
  );
  const respuesta: RespuestaEntrevista = {
    preguntaId: pregunta.id,
    categoria: pregunta.categoria,
    texto,
    ts: ahora,
  };
  next.entrevista.respuestas.push(respuesta);
  next.entrevista.completada = siguientePregunta(next) === null;
  return next;
}

/** Responde a la siguiente pregunta. Texto vacío equivale a saltarla. */
export function responderEntrevista(
  estado: EstadoPersonal,
  texto: string,
  ahora: string = new Date().toISOString(),
): EstadoPersonal {
  const pregunta = siguientePregunta(estado);
  if (!pregunta) return estado;
  const limpio = texto.replace(/\s+/g, ' ').trim().slice(0, 500);
  return registrar(estado, pregunta, limpio || null, ahora);
}

/** Salta la siguiente pregunta sin guardar texto. */
export function saltarPregunta(
  estado: EstadoPersonal,
  ahora: string = new Date().toISOString(),
): EstadoPersonal {
  const pregunta = siguientePregunta(estado);
  if (!pregunta) return estado;
  return registrar(estado, pregunta, null, ahora);
}

/** Salta todo lo que queda: la entrevista termina sin guardar nada más. */
export function saltarEntrevista(
  estado: EstadoPersonal,
  ahora: string = new Date().toISOString(),
): EstadoPersonal {
  let next = estado;
  while (siguientePregunta(next)) next = saltarPregunta(next, ahora);
  return next;
}

/**
 * Consentimiento por categoría. Consentir no aplica nada por sí solo (hace
 * falta respuesta); revocar borra las respuestas de la categoría y, si es
 * «aprendizaje», también las correcciones de feedback aún no aprendidas.
 */
export function consentir(
  estado: EstadoPersonal,
  categoria: CategoriaConsentimiento,
  si: boolean,
): EstadoPersonal {
  const next = clonar(estado);
  next.consentimientos[categoria] = si;
  if (!si) {
    next.entrevista.respuestas = next.entrevista.respuestas.filter(
      (r) => r.categoria !== categoria,
    );
    if (categoria === 'aprendizaje') {
      next.feedback = next.feedback.map((f) =>
        f.estadoAprendizaje === 'pendiente-puerta' || f.estadoAprendizaje === 'rechazada-puerta'
          ? { ...f, correccion: undefined, estadoAprendizaje: 'sin-correccion' as const }
          : f,
      );
    }
  }
  next.entrevista.completada = siguientePregunta(next) === null;
  return next;
}

export function consentido(estado: EstadoPersonal, categoria: CategoriaConsentimiento): boolean {
  return estado.consentimientos[categoria] === true;
}

/** Categorías aún sin decisión de consentimiento (para preguntarlas). */
export function consentimientosPendientes(estado: EstadoPersonal): CategoriaConsentimiento[] {
  return CATEGORIAS.filter((c) => estado.consentimientos[c] === undefined);
}

/**
 * Respuestas que de verdad se aplican: con texto y con consentimiento de
 * su categoría. Lo saltado y lo no consentido no existe para el agente.
 */
export function respuestasAplicables(estado: EstadoPersonal): RespuestaEntrevista[] {
  return estado.entrevista.respuestas.filter(
    (r) => r.texto !== null && consentido(estado, r.categoria),
  );
}

/**
 * Resumen personal para el contexto del agente: solo lo aplicable, en
 * líneas cortas y etiquetadas por categoría. Vacío si nada se consintió.
 */
export function resumenPersonal(estado: EstadoPersonal): string {
  const lineas = respuestasAplicables(estado).map((r) => `- [${r.categoria}] ${r.texto}`);
  if (!lineas.length) return '';
  return ['Perfil personal (entrevista consentida por categoría):', ...lineas].join('\n');
}

/** La pregunta tal como se presenta, con su salida fácil siempre visible. */
export function renderPregunta(estado: EstadoPersonal): string {
  const pregunta = siguientePregunta(estado);
  if (!pregunta) {
    const pendientes = consentimientosPendientes(estado);
    return pendientes.length
      ? `Entrevista terminada. Falta tu consentimiento por categoría: ${pendientes.join(', ')}. ` +
          'Sin consentimiento, esa parte no se aplica. Di «consentir <categoría> sí|no».'
      : 'Entrevista terminada y consentimientos decididos. Puedes revocar cualquier categoría cuando quieras.';
  }
  const { hechas, total } = progresoEntrevista(estado);
  return (
    `Pregunta ${hechas + 1}/${total} [${pregunta.categoria}]: ${pregunta.pregunta}\n` +
    `Ejemplo: ${pregunta.ejemplo}. Responde en una frase, o di «saltar» (también puedes saltar toda la entrevista).`
  );
}

/**
 * Revocación llegada desde el perfil vivo (`/perfil consentimiento
 * <categoría> no`): revoca la categoría personal equivalente y borra sus
 * respuestas, igual que revocar aquí. Devuelve el estado sin tocar si la
 * categoría del perfil no tiene equivalente personal.
 */
export function revocarPorCategoriaPerfil(
  estado: EstadoPersonal,
  categoriaPerfil: string,
): EstadoPersonal {
  const personal = categoriaPersonalEquivalente(categoriaPerfil);
  if (!personal) return estado;
  if (
    estado.consentimientos[personal] === false &&
    !estado.entrevista.respuestas.some((r) => r.categoria === personal)
  ) {
    return estado;
  }
  return consentir(estado, personal, false);
}
