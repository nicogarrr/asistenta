/**
 * Autoformación diaria: asistenta busca maestro por su cuenta (X y web en
 * chino, inglés, japonés y coreano), puntúa lo encontrado y entrega como
 * máximo cinco recomendaciones para que el dueño decida. Nada se instala,
 * configura ni modifica sin su «Aplicar»; tras aprobar, se pone en práctica
 * y se prueba de verdad. El examen de los domingos revisa a los 7 y 14 días.
 *
 * Se siembra como dos rutinas del sistema sobre el RoutineRunner existente
 * (mismo hilo, gate y presupuesto que cualquier rutina), en la zona local
 * configurada (PA_TIMEZONE, p. ej. Europe/Madrid). PA_AUTOFORMACION=0 apaga.
 */
import type { Routine, Store } from './db.js';

export const AUTOFORMACION_DIARIA = 'autoformacion-diaria';
export const AUTOFORMACION_EXAMEN = 'autoformacion-examen';
/** 08:00 todos los días y domingo 20:00, en PA_TIMEZONE. */
export const AUTOFORMACION_HORARIOS = {
  diaria: '0 8 * * *',
  examen: '0 20 * * 0',
} as const;
export const AUTOFORMACION_MAX = 5;

export interface CandidatoAutoformacion {
  titulo: string;
  /** Qué aprendió asistenta. */
  aprendido: string;
  /** Qué problema del dueño resuelve. */
  problema: string;
  tiempoAhorrado: string;
  /** Pago o permisos adicionales que requiere («ninguno» si no). */
  costePermisos: string;
  fuenteOriginal: string;
  proyecto?: string;
  pasosClaros: boolean;
  confirmadoFuncionando: boolean;
  puntos: {
    ajuste: number; // /30 necesidades reales
    tiempo: number; // /20 ahorro
    calidad: number; // /20 mejora de calidad
    facilidad: number; // /15 instalación y uso
    frecuencia: number; // /15 uso diario
  };
}

const clamp = (v: number, max: number): number =>
  Number.isFinite(v) ? Math.min(max, Math.max(0, Math.round(v))) : 0;

/** Puntuación /100 con los topes: pasos no claros ≤59, sin confirmar ≤69. */
export function puntuarAutoformacion(c: CandidatoAutoformacion): number {
  const bruto =
    clamp(c.puntos.ajuste, 30) +
    clamp(c.puntos.tiempo, 20) +
    clamp(c.puntos.calidad, 20) +
    clamp(c.puntos.facilidad, 15) +
    clamp(c.puntos.frecuencia, 15);
  if (!c.pasosClaros) return Math.min(bruto, 59);
  if (!c.confirmadoFuncionando) return Math.min(bruto, 69);
  return bruto;
}

export type BandaAutoformacion = 'prioritaria' | 'observacion' | 'eliminada';

export function bandaAutoformacion(puntos: number): BandaAutoformacion {
  if (puntos >= 80) return 'prioritaria';
  if (puntos >= 60) return 'observacion';
  return 'eliminada';
}

/** Como máximo cinco, solo ≥60, de mayor a menor puntuación. */
export function seleccionarAutoformacion(
  candidatos: readonly CandidatoAutoformacion[],
): Array<{ candidato: CandidatoAutoformacion; puntos: number }> {
  return candidatos
    .map((candidato) => ({ candidato, puntos: puntuarAutoformacion(candidato) }))
    .filter(({ puntos }) => puntos >= 60)
    .sort((a, b) => b.puntos - a.puntos)
    .slice(0, AUTOFORMACION_MAX);
}

export type DecisionAutoformacion = 'aplicar' | 'explicar' | 'aplazar' | 'omitir';

/** «Aplicar 2», «explicar en detalle la 1», «aplazar», «omitir 3» → decisión. */
export function parseDecisionAutoformacion(
  texto: string,
): { decision: DecisionAutoformacion; indice: number | null } | null {
  const t = texto.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  const m = t.match(/^(aplicar|explicar(?: en detalle)?|aplazar|omitir)\b(?:\s+(?:la\s+)?(\d+))?/);
  if (!m) return null;
  const decision = (m[1]?.startsWith('explicar') ? 'explicar' : m[1]) as DecisionAutoformacion;
  return { decision, indice: m[2] ? Number(m[2]) : null };
}

/** Revisión debida a los 7 y a los 14 días de aplicar un aprendizaje. */
export function revisionAutoformacionDebida(
  aplicadoAt: number,
  revisadoAt: number | null,
  now: number,
): 7 | 14 | null {
  const dia = 86_400_000;
  if (now >= aplicadoAt + 14 * dia && (revisadoAt === null || revisadoAt < aplicadoAt + 14 * dia))
    return 14;
  if (now >= aplicadoAt + 7 * dia && (revisadoAt === null || revisadoAt < aplicadoAt + 7 * dia))
    return 7;
  return null;
}

const REGLAS = [
  'Busca en X y en la web, en chino, inglés, japonés y coreano, las novedades de las últimas 24 horas sobre cómo usar agentes de IA: Skills y MCP recién publicados, prompts prácticos de expertos, flujos de trabajo automatizados, funciones ocultas y técnicas avanzadas, y proyectos de código abierto que resuelvan necesidades reales del dueño (ten en cuenta su memoria, sus proyectos y sus hábitos). Si X no es accesible, dilo y contrasta por web; no finjas haberlo leído.',
  'Puntúa cada novedad sobre 100: ajuste a sus necesidades reales 30, ahorro de tiempo 20, mejora de calidad 20, facilidad de instalación y uso 15, frecuencia de uso diario 15. 80-100 recomendación prioritaria, 60-79 observación temporal, menos de 60 eliminación directa. Si los pasos no se explican bien, máximo 59. Si no puedes confirmar que sigue funcionando, máximo 69. Aunque la publicación tenga millones de visualizaciones, si no le sirve no la recomiendas.',
  'Entrega como máximo 5 recomendaciones. De cada una responde: qué has aprendido hoy, qué problema suyo puede resolver, cuánto tiempo se prevé ahorrar, si requiere pago o permisos adicionales, y dónde están la publicación original y la dirección del proyecto. Incluye la puntuación y su desglose.',
  'Guarda en memoria, con la etiqueta «autoformacion», cada recomendación entregada con su fuente original, pasos y verificación, y la decisión del dueño cuando la dé.',
  'Cierra pidiendo que responda por cada una: Aplicar, Explicar en detalle, Aplazar u Omitir.',
  'PROHIBIDO sin su aprobación previa: instalar Skills, configurar MCP, crear tareas automatizadas, publicar, pagar o modificar el sistema o flujos existentes. Solo tras su «Aplicar» lo pones en práctica, lo ejecutas una vez de verdad y entregas los resultados de la prueba; no des por aprendido algo por haber leído el tutorial.',
].join('\n');

export const PROMPT_AUTOFORMACION_DIARIA = `Plan de autoformación diaria de asistenta.\n${REGLAS}`;

export const PROMPT_AUTOFORMACION_EXAMEN = [
  'Examen semanal de autoformación (domingo 20:00).',
  'Revisa en memoria lo etiquetado «autoformacion»: aprendizajes aplicados hace 7 y 14 días, y los pendientes de decisión.',
  'De cada aplicado di uso real, tiempo ahorrado medido o estimado honesto, calidad y fallos, y propón conservar, optimizar o eliminar. Lo que se usa a menudo se conserva; lo que no da buen resultado se optimiza; lo que lleva mucho sin usarse se propone eliminar.',
  'Nada se elimina ni se modifica sin aprobación del dueño: pide su decisión por cada propuesta.',
  'Si aún no hay nada aplicado, dilo y resume los pendientes sin inventar resultados.',
].join('\n');

/**
 * Siembra (o actualiza) las dos rutinas en el chat del dueño. Idempotente:
 * re-sembrar actualiza horario y prompt pero respeta una pausa manual.
 * Con `enabled: false` apaga las que existan y no crea nuevas.
 */
export function seedAutoformacion(
  store: Pick<Store, 'getRoutine' | 'saveRoutine'>,
  scope: string,
  enabled: boolean,
): Routine[] {
  const defs = [
    {
      name: AUTOFORMACION_DIARIA,
      schedule: AUTOFORMACION_HORARIOS.diaria,
      prompt: PROMPT_AUTOFORMACION_DIARIA,
    },
    {
      name: AUTOFORMACION_EXAMEN,
      schedule: AUTOFORMACION_HORARIOS.examen,
      prompt: PROMPT_AUTOFORMACION_EXAMEN,
    },
  ];
  const out: Routine[] = [];
  for (const def of defs) {
    const existing = store.getRoutine(scope, def.name);
    if (!enabled && !existing) continue;
    out.push(
      store.saveRoutine({
        scope,
        name: def.name,
        kind: 'schedule',
        prompt: def.prompt,
        schedule: def.schedule,
        ...(enabled ? {} : { enabled: false }),
      }),
    );
  }
  return out;
}
