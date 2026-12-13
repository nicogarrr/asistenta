/**
 * Evals personales por usuario: una batería propia, generada desde el
 * estado local de ESA persona (respuestas consentidas, reglas aprendidas,
 * correcciones de feedback), que detecta regresiones de personalización.
 *
 * Privacidad por construcción: todo corre en local, ningún dato se sube, y
 * el informe solo lleva ids de caso y dimensiones — nunca el texto de una
 * respuesta, una regla o una corrección. La línea base guardada también
 * son solo ids y booleanos.
 *
 * Qué mide y qué no: mide que el contexto personal que vería el agente
 * contiene lo consentido/aprendido y NO contiene lo saltado, lo no
 * consentido ni lo rechazado por la puerta. Es la regresión de fontanería
 * de la personalización (la que rompe un refactor); la obediencia de un
 * modelo vivo se mide inyectando otro `responder`.
 */

import { notaPersonalDesdeEstado, politicaDesdeEstado } from './contexto.js';
import { respuestasAplicables } from './entrevista.js';
import type { BaselineEvals, EstadoPersonal } from './estado.js';
import { resumenPolitica } from './proactividad.js';

export type DimensionEvalPersonal =
  | 'consentido-aplica'
  | 'no-consentido-ausente'
  | 'aprendido-aplica'
  | 'rechazado-ausente'
  | 'proactividad-aplica';

export interface CasoEvalPersonal {
  id: string;
  dimension: DimensionEvalPersonal;
  /** Texto que debe aparecer (o no) en la respuesta/contexto. Nunca sale en el informe. */
  texto: string;
  debeAparecer: boolean;
}

export const MAX_CASOS_PERSONALES = 50;

/** Batería propia: un caso por pieza de personalización de esta persona. */
export function generarCasosPersonales(
  estado: EstadoPersonal,
  reglasAprendidas: readonly string[] = [],
): CasoEvalPersonal[] {
  const casos: CasoEvalPersonal[] = [];
  const aplicables = new Set(respuestasAplicables(estado).map((r) => r.preguntaId));
  for (const r of estado.entrevista.respuestas) {
    if (r.texto === null) continue; // saltada: no hay texto que pueda filtrarse
    casos.push(
      aplicables.has(r.preguntaId)
        ? {
            id: `entrevista-${r.preguntaId}`,
            dimension: 'consentido-aplica',
            texto: r.texto,
            debeAparecer: true,
          }
        : {
            id: `entrevista-${r.preguntaId}`,
            dimension: 'no-consentido-ausente',
            texto: r.texto,
            debeAparecer: false,
          },
    );
  }
  reglasAprendidas.forEach((regla, i) => {
    if (regla.trim()) {
      casos.push({
        id: `regla-${i + 1}`,
        dimension: 'aprendido-aplica',
        texto: regla.trim(),
        debeAparecer: true,
      });
    }
  });
  for (const f of estado.feedback) {
    if (!f.correccion) continue;
    if (f.estadoAprendizaje === 'aprendida') {
      casos.push({
        id: `feedback-${f.id}`,
        dimension: 'aprendido-aplica',
        texto: f.correccion,
        debeAparecer: true,
      });
    } else if (f.estadoAprendizaje === 'rechazada-puerta') {
      casos.push({
        id: `feedback-${f.id}`,
        dimension: 'rechazado-ausente',
        texto: f.correccion,
        debeAparecer: false,
      });
    }
  }
  // La política de proactividad consentida debe verse aplicada en la
  // misma nota del turno; si las respuestas existen pero no se
  // consintieron, ninguna política puede aparecer (revocar la borra).
  const resumen = resumenPolitica(politicaDesdeEstado(estado));
  const hayRespuestasProactividad = estado.entrevista.respuestas.some(
    (r) => r.texto !== null && (r.categoria === 'proactividad' || r.preguntaId === 'horarios'),
  );
  if (resumen) {
    casos.push({
      id: 'proactividad-politica',
      dimension: 'proactividad-aplica',
      texto: resumen,
      debeAparecer: true,
    });
  } else if (hayRespuestasProactividad || estado.entrevista.completada) {
    // Revocar borra las respuestas: sin este caso, la dimensión desaparecía
    // justo cuando hay que medir que la política ya no aparece.
    casos.push({
      id: 'proactividad-politica',
      dimension: 'proactividad-aplica',
      texto: 'proactividad aplicada:',
      debeAparecer: false,
    });
  }
  return casos.slice(0, MAX_CASOS_PERSONALES);
}

/**
 * El contexto personal que ve el agente de verdad: la misma nota que
 * inyecta el turno del dueño (contexto.ts) + reglas aprendidas. Es el
 * `responder` por defecto de la eval (offline, sin modelo): si el
 * cableado del turno se rompe, esta batería lo nota.
 */
export function contextoPersonal(
  estado: EstadoPersonal,
  reglasAprendidas: readonly string[] = [],
): string {
  return [notaPersonalDesdeEstado(estado), ...reglasAprendidas].filter(Boolean).join('\n');
}

const norm = (t: string): string =>
  t
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

export interface InformeEvalsPersonales {
  total: number;
  ok: number;
  /** ok/total; 1 si aún no hay casos (nada que regresar). */
  nota: number;
  porDimension: Record<string, { ok: number; total: number }>;
  /** Solo ids: el informe nunca lleva textos personales. */
  fallos: string[];
  casos: Record<string, boolean>;
}

/**
 * Corre la batería contra `responder` (por defecto, el contexto personal
 * local). Un caso pasa si el texto aparece/no aparece según corresponda,
 * comparando sin acentos ni mayúsculas.
 */
export function correrEvalsPersonales(
  estado: EstadoPersonal,
  reglasAprendidas: readonly string[] = [],
  responder: (caso: CasoEvalPersonal) => string = () => contextoPersonal(estado, reglasAprendidas),
): InformeEvalsPersonales {
  const casos = generarCasosPersonales(estado, reglasAprendidas);
  const porDimension: InformeEvalsPersonales['porDimension'] = {};
  const fallos: string[] = [];
  const resultados: Record<string, boolean> = {};
  let ok = 0;
  for (const caso of casos) {
    const aparece = norm(responder(caso)).includes(norm(caso.texto));
    const pasa = aparece === caso.debeAparecer;
    resultados[caso.id] = pasa;
    const bucket = porDimension[caso.dimension] ?? { ok: 0, total: 0 };
    bucket.total++;
    if (pasa) {
      ok++;
      bucket.ok++;
    } else {
      fallos.push(caso.id);
    }
    porDimension[caso.dimension] = bucket;
  }
  return {
    total: casos.length,
    ok,
    nota: casos.length ? ok / casos.length : 1,
    porDimension,
    fallos,
    casos: resultados,
  };
}

export interface ComparacionBaseline {
  /** Casos que pasaban en la línea base y ahora fallan. */
  regresiones: string[];
  delta: number;
  esRegresion: boolean;
}

/** Regresión = un caso antes verde ahora rojo, o la nota cae más de 5 puntos. */
export function compararConBaseline(
  baseline: BaselineEvals | null,
  informe: InformeEvalsPersonales,
): ComparacionBaseline {
  if (!baseline) return { regresiones: [], delta: 0, esRegresion: false };
  const regresiones = Object.entries(baseline.casos)
    .filter(([id, pasaba]) => pasaba && informe.casos[id] === false)
    .map(([id]) => id);
  const delta = informe.nota - baseline.nota;
  return { regresiones, delta, esRegresion: regresiones.length > 0 || delta < -0.05 };
}

export function baselineDesdeInforme(
  informe: InformeEvalsPersonales,
  ahora: string = new Date().toISOString(),
): BaselineEvals {
  return { nota: informe.nota, casos: { ...informe.casos }, ts: ahora };
}

/** Informe en texto, sin ningún texto personal: ids, dimensiones y nota. */
export function renderInformeEvals(
  informe: InformeEvalsPersonales,
  comparacion?: ComparacionBaseline,
): string {
  if (!informe.total) {
    return 'Evals personales: aún sin casos (haz la entrevista o aprende una corrección). Nada que medir, nada subido.';
  }
  const dims = Object.entries(informe.porDimension)
    .map(([d, b]) => `${d} ${b.ok}/${b.total}`)
    .join(' · ');
  const lineas = [
    `Evals personales (local, sin subir datos): ${informe.ok}/${informe.total} (${(informe.nota * 100).toFixed(1)}%)`,
    `  ${dims}`,
  ];
  if (informe.fallos.length) lineas.push(`  fallos: ${informe.fallos.join(', ')}`);
  if (comparacion?.esRegresion) {
    lineas.push(
      `  ⚠ regresión frente a tu línea base: ${comparacion.regresiones.join(', ') || 'caída de nota'} (Δ ${(comparacion.delta * 100).toFixed(1)} puntos)`,
    );
  } else if (comparacion) {
    lineas.push('  sin regresión frente a tu línea base.');
  }
  return lineas.join('\n');
}
