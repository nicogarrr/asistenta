/**
 * Feedback tras una acción («¿te ha servido? útil / no útil + corrección»)
 * que alimenta el aprendizaje SOLO a través de una puerta.
 *
 * La puerta, en orden: la corrección solo se convierte en regla aprendida
 * (memory/learned-rules.ts, la misma vía que las correcciones en chat) si
 * 1. el veredicto es «no útil» y trae corrección,
 * 2. la categoría «aprendizaje» tiene consentimiento explícito,
 * 3. la persona confirma que quiere que se aprenda (no basta el enfado),
 * 4. el turno no leyó contenido externo (taint: una web no puede enseñar),
 * 5. la regla no toca permisos ni seguridad (`unsafeLearnedRule`) y cabe.
 * Si algo falla, el feedback se guarda igual (cuenta para estadísticas y
 * evals) pero marcado con el motivo, y no se aprende nada. «Útil» refuerza
 * sin crear reglas. Repetir el mismo feedback es idempotente.
 */
import { MAX_RULE_CHARS, unsafeLearnedRule } from '../memory/learned-rules.js';
import { consentido } from './entrevista.js';
import type { EstadoPersonal, FeedbackAccion } from './estado.js';

export interface EntradaFeedback {
  accionId: string;
  tipo: string;
  veredicto: 'util' | 'no-util';
  correccion?: string;
  /** La persona dijo expresamente «aprende esto». */
  confirmada?: boolean;
  /** El turno leyó contenido de fuera (web/correo): nunca enseña. */
  contaminado?: boolean;
  ahora?: string;
}

/** Aplica la corrección como regla; devuelve si quedó guardada. */
export type AplicarRegla = (correccion: string, tipo: string) => { ok: boolean };

export interface ResultadoFeedback {
  estado: EstadoPersonal;
  feedback: FeedbackAccion;
  /** true si ya existía idéntico y no se ha duplicado. */
  duplicado: boolean;
}

/** Texto genérico para pedir feedback tras una acción, en cualquier superficie. */
export function promptFeedback(resumenAccion: string): string {
  return (
    `Hecho: ${resumenAccion}. ¿Te ha servido? Di «útil» o «no útil»` +
    ' (si es no útil, dime en una frase cómo lo quieres la próxima vez).'
  );
}

function motivoPuerta(estado: EstadoPersonal, entrada: EntradaFeedback): string | null {
  const correccion = entrada.correccion?.replace(/\s+/g, ' ').trim() ?? '';
  if (!correccion) return null; // sin corrección no hay nada que aprender
  if (entrada.veredicto === 'util') return 'util-con-correccion';
  if (!consentido(estado, 'aprendizaje')) return 'sin-consentimiento-aprendizaje';
  if (entrada.contaminado === true) return 'contaminado';
  if (entrada.confirmada !== true) return 'sin-confirmar';
  if (correccion.length > MAX_RULE_CHARS) return 'correccion-demasiado-larga';
  if (unsafeLearnedRule(correccion)) return 'regla-insegura';
  return null;
}

/**
 * Registra el feedback y, si la puerta pasa y se inyecta `aplicarRegla`,
 * aprende la corrección. Sin `aplicarRegla` (superficie sin memoria a
 * mano) queda «pendiente-puerta»: nunca se marca aprendida sin aplicar.
 */
export function registrarFeedback(
  estado: EstadoPersonal,
  entrada: EntradaFeedback,
  aplicarRegla?: AplicarRegla,
): ResultadoFeedback {
  const correccion = entrada.correccion?.replace(/\s+/g, ' ').trim() || undefined;
  const posicion = estado.feedback.findIndex(
    (f) =>
      f.accionId === entrada.accionId &&
      f.veredicto === entrada.veredicto &&
      (f.correccion ?? undefined) === correccion,
  );
  const existente = estado.feedback[posicion];
  if (existente) {
    // Completar la confirmación no es otro voto. Conserva la identidad y la
    // procedencia, y vuelve a comprobar toda la puerta antes de aprender.
    const completar =
      entrada.confirmada === true &&
      entrada.tipo === existente.tipo &&
      (existente.motivoPuerta === 'sin-confirmar' ||
        (aplicarRegla &&
          (existente.estadoAprendizaje === 'pendiente-puerta' ||
            existente.motivoPuerta === 'no-se-pudo-guardar')));
    if (!completar) return { estado, feedback: existente, duplicado: true };
  }

  const motivo = motivoPuerta(estado, { ...entrada, correccion });
  let estadoAprendizaje: FeedbackAccion['estadoAprendizaje'] = 'sin-correccion';
  let motivoFinal: string | undefined;
  if (correccion) {
    if (motivo) {
      estadoAprendizaje = 'rechazada-puerta';
      motivoFinal = motivo;
    } else if (!aplicarRegla) {
      estadoAprendizaje = 'pendiente-puerta';
      motivoFinal = 'sin-aplicador';
    } else if (aplicarRegla(correccion, entrada.tipo).ok) {
      estadoAprendizaje = 'aprendida';
    } else {
      estadoAprendizaje = 'rechazada-puerta';
      motivoFinal = 'no-se-pudo-guardar';
    }
  }

  const feedback: FeedbackAccion = {
    id: existente?.id ?? `fb-${estado.feedback.length + 1}-${entrada.accionId}`,
    accionId: entrada.accionId,
    tipo: entrada.tipo,
    veredicto: entrada.veredicto,
    ...(correccion ? { correccion } : {}),
    estadoAprendizaje,
    ...(motivoFinal ? { motivoPuerta: motivoFinal } : {}),
    ts: existente?.ts ?? entrada.ahora ?? new Date().toISOString(),
  };
  const next = structuredClone(estado);
  if (existente) next.feedback[posicion] = feedback;
  else next.feedback.push(feedback);
  return { estado: next, feedback, duplicado: false };
}

export interface EstadisticaTipo {
  tipo: string;
  total: number;
  utiles: number;
  /** utiles/total, o null sin datos. */
  tasaUtil: number | null;
  aprendidas: number;
}

/** Tasa de «útil» por tipo de acción: la señal que miran las evals. */
export function estadisticasFeedback(estado: EstadoPersonal): EstadisticaTipo[] {
  const porTipo = new Map<string, EstadisticaTipo>();
  for (const f of estado.feedback) {
    const e = porTipo.get(f.tipo) ?? {
      tipo: f.tipo,
      total: 0,
      utiles: 0,
      tasaUtil: null,
      aprendidas: 0,
    };
    e.total++;
    if (f.veredicto === 'util') e.utiles++;
    if (f.estadoAprendizaje === 'aprendida') e.aprendidas++;
    porTipo.set(f.tipo, e);
  }
  for (const e of porTipo.values()) e.tasaUtil = e.total ? e.utiles / e.total : null;
  return [...porTipo.values()].sort((a, b) => a.tipo.localeCompare(b.tipo));
}

/** Línea breve para la persona tras registrar su feedback. */
export function lineaFeedback(feedback: FeedbackAccion, duplicado: boolean): string {
  if (duplicado) return 'Ese feedback ya estaba registrado; no lo duplico.';
  if (feedback.estadoAprendizaje === 'aprendida') {
    return `📝 Aprendido de tu corrección: ${feedback.correccion}`;
  }
  if (feedback.estadoAprendizaje === 'rechazada-puerta') {
    const motivos: Record<string, string> = {
      'sin-consentimiento-aprendizaje':
        'no lo aprendo porque la categoría «aprendizaje» no tiene tu consentimiento',
      'sin-confirmar':
        'para aprenderlo, repite la corrección con «aprende esto» al final (en consola, --confirmada)',
      contaminado: 'no lo aprendo: ese turno leyó contenido de fuera',
      'regla-insegura': 'no lo aprendo: toca permisos o seguridad',
      'correccion-demasiado-larga': 'no lo aprendo: la corrección es demasiado larga',
      'util-con-correccion': 'marcaste «útil» con corrección; no aprendo nada contradictorio',
    };
    return `Feedback guardado, pero ${motivos[feedback.motivoPuerta ?? ''] ?? 'no pasa la puerta de aprendizaje'}.`;
  }
  return feedback.veredicto === 'util'
    ? 'Gracias, queda registrado como útil.'
    : 'Queda registrado como no útil; si me dices cómo lo quieres, lo aprendo con tu confirmación.';
}

/**
 * Botones «👍 Útil / 👎 No útil» para superficies con botones (Telegram,
 * WhatsApp interactivo: máximo 3, título ≤20). La acción codifica el
 * veredicto y la acción valorada (`fb:util:<accionId>`), para que la
 * pulsación se resuelva sin estado compartido; el título es lo que la
 * persona lee y también lo que vuelve como texto en WhatsApp.
 */
export function botonesFeedback(accionId: string): Array<{ label: string; action: string }> {
  const id = accionId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64) || 'accion';
  return [
    { label: '👍 Útil', action: `fb:util:${id}` },
    { label: '👎 No útil', action: `fb:no-util:${id}` },
  ];
}

/** Lee una acción de `botonesFeedback`; null si no es de feedback. */
export function parseAccionFeedback(
  action: string,
): { veredicto: 'util' | 'no-util'; accionId: string } | null {
  const m = /^fb:(util|no-util):([A-Za-z0-9_-]{1,64})$/.exec(action.trim());
  if (!m) return null;
  return { veredicto: m[1] as 'util' | 'no-util', accionId: m[2] as string };
}
