/**
 * Proactividad adaptativa desde el feedback útil/no-útil.
 *
 * Hasta aquí el feedback tras una acción (personal/feedback.ts) contaba
 * para estadísticas y, con puerta, para reglas aprendidas; pero no
 * cambiaba cuánto avisaba Asistenta por iniciativa propia. Decir «no
 * útil» cinco veces a los resúmenes no frenaba el sexto. Este módulo
 * convierte ese feedback en un ajuste por carril que el árbitro de
 * avisos (arbitro-avisos.ts) hace cumplir, tras
 * PA_PROACTIVIDAD_ADAPTATIVA (apagado por defecto, ver env-flags.ts).
 *
 * Conservador por diseño, igual que la política de la entrevista
 * (personal/proactividad.ts):
 * - Solo ESTRECHA frente a lo que el dueño fijó con /avisos: el factor
 *   de presupuesto es ≤1 y el cooldown extra es ≥0. Si el feedback
 *   mejora, el ajuste se relaja hacia 1 (vuelve a lo de /avisos), nunca
 *   por encima: para avisar más hace falta una orden expresa.
 * - Hacen falta muestras: con menos de 3 votos recientes de un carril no
 *   se toca nada. Un mal día no silencia un carril.
 * - El feedback envejece: peso con vida media de 14 días y ventana de
 *   30. Lo de hace un mes no gobierna hoy.
 * - Lo crítico y lo alto nunca se pausan por feedback: un plazo que
 *   vence no espera a que el carril tenga buena nota. La pausa solo
 *   frena normal/baja, como «solo urgente».
 * - Sin estado derivado que guardar: se calcula del feedback guardado en
 *   cada intento (con la caché por mtime de personal/contexto.ts).
 *   Borrar lo personal borra el ajuste en el acto.
 */
import type { FeedbackAccion } from './estado.js';

export interface AjusteCarril {
  carril: string;
  /** Votos recientes que cuentan (peso ≥ 0,25). */
  muestras: number;
  /** Tasa útil ponderada 0..1, o null sin muestras suficientes. */
  tasaUtil: number | null;
  /** Multiplicador del presupuesto del carril: 0,5..1, nunca >1. */
  factorPresupuesto: number;
  /** Cooldown extra entre avisos normal/baja de este carril, en ms. */
  cooldownExtraMs: number;
  /** true: lo normal/bajo de este carril no sale por iniciativa propia. */
  pausado: boolean;
  motivo: string;
}

export const MIN_MUESTRAS_ADAPTATIVA = 3;
export const VENTANA_FEEDBACK_MS = 30 * 86_400_000;
const VIDA_MEDIA_MS = 14 * 86_400_000;

/**
 * El feedback valora «tipos de acción» y el árbitro decide por
 * «carriles»: este mapa une los nombres que ya existen en el código.
 * Un tipo sin alias se trata como carril con su propio nombre.
 */
export const CARRIL_POR_TIPO_FEEDBACK: Readonly<Record<string, string>> = {
  resumen: 'briefing',
  briefing: 'briefing',
  correo: 'ojo',
  noticias: 'feed',
  aviso: 'vigilante',
  recordatorio: 'metas',
};

export const carrilDeTipoFeedback = (tipo: string): string =>
  CARRIL_POR_TIPO_FEEDBACK[tipo.trim().toLowerCase()] ?? tipo.trim().toLowerCase();

const AJUSTE_NEUTRO = (
  carril: string,
  muestras: number,
  tasaUtil: number | null,
): AjusteCarril => ({
  carril,
  muestras,
  tasaUtil,
  factorPresupuesto: 1,
  cooldownExtraMs: 0,
  pausado: false,
  motivo: 'sin ajuste: feedback insuficiente o bueno',
});

function ajusteDesdeTasa(carril: string, muestras: number, tasa: number): AjusteCarril {
  if (tasa < 0.34) {
    return {
      carril,
      muestras,
      tasaUtil: tasa,
      factorPresupuesto: 0.5,
      cooldownExtraMs: 6 * 60 * 60_000,
      pausado: true,
      motivo: `pausado para avisos normales: ${Math.round(tasa * 100)}% útil en ${muestras} votos`,
    };
  }
  if (tasa < 0.5) {
    return {
      carril,
      muestras,
      tasaUtil: tasa,
      factorPresupuesto: 0.5,
      cooldownExtraMs: 2 * 60 * 60_000,
      pausado: false,
      motivo: `presupuesto a la mitad: ${Math.round(tasa * 100)}% útil en ${muestras} votos`,
    };
  }
  if (tasa < 0.7) {
    return {
      carril,
      muestras,
      tasaUtil: tasa,
      factorPresupuesto: 0.75,
      cooldownExtraMs: 30 * 60_000,
      pausado: false,
      motivo: `algo menos de avisos: ${Math.round(tasa * 100)}% útil en ${muestras} votos`,
    };
  }
  return AJUSTE_NEUTRO(carril, muestras, tasa);
}

/**
 * Ajuste por carril desde el feedback guardado. Puro: mismo feedback y
 * mismo «ahora», mismo ajuste. Los carriles sin votos no aparecen en el
 * mapa (sin ajuste = lo de siempre).
 */
export function ajustesAdaptativos(
  feedback: readonly FeedbackAccion[],
  ahora = Date.now(),
): Map<string, AjusteCarril> {
  const porCarril = new Map<string, { pesoUtil: number; pesoTotal: number; muestras: number }>();
  for (const f of feedback) {
    const ts = Date.parse(f.ts);
    if (!Number.isFinite(ts) || ts > ahora || ahora - ts > VENTANA_FEEDBACK_MS) continue;
    const peso = 0.5 ** ((ahora - ts) / VIDA_MEDIA_MS);
    if (peso < 0.25) continue;
    const carril = carrilDeTipoFeedback(f.tipo);
    if (!carril) continue;
    const acc = porCarril.get(carril) ?? { pesoUtil: 0, pesoTotal: 0, muestras: 0 };
    acc.pesoTotal += peso;
    if (f.veredicto === 'util') acc.pesoUtil += peso;
    acc.muestras += 1;
    porCarril.set(carril, acc);
  }
  const ajustes = new Map<string, AjusteCarril>();
  for (const [carril, acc] of porCarril) {
    if (acc.muestras < MIN_MUESTRAS_ADAPTATIVA || acc.pesoTotal === 0) {
      ajustes.set(carril, AJUSTE_NEUTRO(carril, acc.muestras, null));
      continue;
    }
    ajustes.set(carril, ajusteDesdeTasa(carril, acc.muestras, acc.pesoUtil / acc.pesoTotal));
  }
  return ajustes;
}

/** Líneas para `pa personal estado`: qué está frenando el feedback y por qué. */
export function lineasAdaptativas(ajustes: ReadonlyMap<string, AjusteCarril>): string[] {
  return [...ajustes.values()]
    .filter((a) => a.pausado || a.factorPresupuesto < 1 || a.cooldownExtraMs > 0)
    .sort((a, b) => a.carril.localeCompare(b.carril))
    .map((a) => `Proactividad adaptativa (${a.carril}): ${a.motivo}.`);
}
