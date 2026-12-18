/**
 * La entrevista consentida, aplicada de verdad en el turno del dueño.
 *
 * Hasta este módulo, `resumenPersonal` solo lo leían la CLI y las evals:
 * responder la entrevista y consentir una categoría no cambiaba ninguna
 * respuesta del chat. Aquí vive la única nota que el turno inyecta
 * (`daemon/run-turn.ts`, solo hilo del dueño y nunca contenido externo) y
 * la misma que miden las evals personales, para que lo evaluado sea lo
 * que el agente ve de verdad y no una copia parecida.
 *
 * Privacidad: la nota contiene solo respuestas con consentimiento de su
 * categoría (lo saltado y lo no consentido ni se menciona). Revocar una
 * categoría borra sus respuestas en el acto (entrevista.ts) y la caché
 * por mtime hace que el siguiente turno ya no las vea. Todo local.
 *
 * Tokens: la nota es contexto volátil de cada turno (no prefijo
 * cacheable), así que con el mensaje delante se selecciona por
 * relevancia igual que la memoria selectiva: identidad y estilo afectan
 * a TODA respuesta y van siempre; rutinas, intereses y proactividad
 * solo cuando el mensaje toca ese terreno; «aprendizaje» es un permiso
 * interno, no una instrucción de respuesta, y con mensaje no viaja.
 * Sin mensaje (evals personales) la nota es la completa de siempre:
 * la puerta de calidad mide lo consentido entero, no la selección.
 */
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { envSwitchOn } from '../env-flags.js';
import { aprendizajePausadoEn } from '../privacidad/control-datos.js';
import { respuestasAplicables, resumenPersonal } from './entrevista.js';
import {
  AlmacenPersonal,
  type CategoriaConsentimiento,
  type EstadoPersonal,
  PERSONAL_FILE,
} from './estado.js';
import {
  type PoliticaProactividad,
  politicaDesdeRespuestas,
  resumenPolitica,
} from './proactividad.js';
import { type AjusteCarril, ajustesAdaptativos } from './proactividad-adaptativa.js';

const norm = (t: string): string => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

const palabras = (t: string): Set<string> =>
  new Set(
    norm(t)
      .split(/[^a-z0-9]+/)
      .filter((p) => p.length >= 4),
  );

/** Terreno de cada categoría selectiva: si el mensaje lo toca, viaja. */
const TERRENO: Partial<Record<CategoriaConsentimiento, readonly string[]>> = {
  rutinas: [
    'horario',
    'hoy',
    'manana',
    'semana',
    'finde',
    'trabajo',
    'dormir',
    'sueno',
    'plan',
    'planes',
    'cuando',
    'agenda',
    'calendario',
    'cita',
    'hora',
    'despertar',
    'foco',
    'descanso',
    'vacaciones',
    'rutina',
  ],
  proactividad: [
    'avisa',
    'avisame',
    'aviso',
    'avisos',
    'recuerda',
    'recordatorio',
    'novedades',
    'sugiere',
    'sugerencia',
    'recomienda',
    'recomendacion',
    'proactivo',
    'urgente',
    'resumen',
    'vigila',
    'pendiente',
    'pendientes',
  ],
  intereses: [
    'recomienda',
    'recomendacion',
    'busca',
    'noticias',
    'sigue',
    'tema',
    'temas',
    'interesa',
    'objetivo',
    'objetivos',
    'novedades',
  ],
};

function relevante(
  categoria: CategoriaConsentimiento,
  textoRespuesta: string,
  mensaje: string,
): boolean {
  if (categoria === 'identidad' || categoria === 'estilo') return true;
  if (categoria === 'aprendizaje') return false;
  const delMensaje = palabras(mensaje);
  const terreno = TERRENO[categoria] ?? [];
  if (terreno.some((p) => delMensaje.has(p))) return true;
  // Solape real con lo que la persona declaró («running» en intereses y
  // «salgo a running» en el mensaje): la respuesta es del tema del turno.
  for (const p of palabras(textoRespuesta)) if (delMensaje.has(p)) return true;
  return false;
}

/**
 * Nota para el contexto del turno, o '' si nada se consintió. La etiqueta
 * deja claro al modelo que es lo que la persona declaró y consintió, y
 * que una orden suya en el momento manda sobre la entrevista.
 * Con `mensaje`, selección por relevancia (ver cabecera); sin él, completa.
 */
export function notaPersonalDesdeEstado(estado: EstadoPersonal, mensaje?: string): string {
  let resumen: string;
  if (mensaje === undefined) {
    resumen = resumenPersonal(estado);
  } else {
    const lineas = respuestasAplicables(estado)
      .filter((r) => r.texto !== null && relevante(r.categoria, r.texto, mensaje))
      .map((r) => `- [${r.categoria}] ${r.texto}`);
    resumen = lineas.length
      ? ['Perfil personal (entrevista consentida por categoría):', ...lineas].join('\n')
      : '';
  }
  if (!resumen) return '';
  // La línea de política aplicada solo viaja cuando la nota ya habla de
  // proactividad/rutinas (o en la nota completa de las evals): en un
  // turno de otro tema sería tokens volátiles sin efecto.
  const politica =
    mensaje === undefined || resumen.includes('[proactividad]') || resumen.includes('[rutinas]')
      ? resumenPolitica(politicaDesdeEstado(estado))
      : '';
  return [
    '<perfil-personal>',
    resumen,
    ...(politica ? [politica] : []),
    'Aplícalo ahora; si pide otra cosa, manda lo de ahora.',
    '</perfil-personal>',
  ].join('\n');
}

interface CacheEstado {
  ruta: string;
  mtimeMs: number;
  size: number;
  estado: EstadoPersonal | null;
}

let cache: CacheEstado | null = null;

/**
 * Política de proactividad que el árbitro hace cumplir, desde las
 * respuestas aplicables (consentidas) de la entrevista. Sin
 * consentimiento no hay política: lo no consentido no gobierna nada.
 */
export function politicaDesdeEstado(estado: EstadoPersonal): PoliticaProactividad {
  return politicaDesdeRespuestas(respuestasAplicables(estado));
}

function estadoCacheado(stateDir: string): EstadoPersonal | null {
  const ruta = join(stateDir, PERSONAL_FILE);
  let stat: { mtimeMs: number; size: number } | null = null;
  try {
    const s = statSync(ruta);
    stat = { mtimeMs: s.mtimeMs, size: s.size };
  } catch {
    cache = null;
    return null;
  }
  if (!cache || cache.ruta !== ruta || cache.mtimeMs !== stat.mtimeMs || cache.size !== stat.size) {
    let estado: EstadoPersonal | null = null;
    try {
      estado = new AlmacenPersonal(stateDir).cargar();
    } catch {
      estado = null;
    }
    cache = { ruta, mtimeMs: stat.mtimeMs, size: stat.size, estado };
  }
  return cache.estado;
}

/**
 * Nota personal para este turno leyendo `<stateDir>/personal.json`.
 * Caché del estado por mtime+tamaño: sin cambios en disco no se relee
 * ni se reparsea en cada turno (la selección por mensaje se calcula
 * sobre el estado cacheado, es barata); en cuanto el fichero cambia
 * (responder, consentir, revocar, borrar) se recarga. Nunca lanza: un
 * estado ilegible degrada a sin nota, no tumba el turno.
 */
export function notaPersonalTurno(stateDir: string, mensaje?: string): string {
  const estado = estadoCacheado(stateDir);
  return estado ? notaPersonalDesdeEstado(estado, mensaje) : '';
}

/**
 * Política de proactividad vigente para el árbitro de avisos, con la
 * misma caché por mtime que la nota: revocar una categoría borra sus
 * respuestas y la política deja de aplicar en el siguiente intento.
 * Nunca lanza: estado ilegible = política vacía (manda /avisos).
 */
export function politicaProactividadTurno(stateDir: string): PoliticaProactividad {
  const estado = estadoCacheado(stateDir);
  return estado ? politicaDesdeEstado(estado) : politicaDesdeRespuestas([]);
}

/**
 * Ajuste adaptativo por carril para el árbitro, desde el feedback
 * guardado y con la misma caché por mtime. Apagado salvo
 * PA_PROACTIVIDAD_ADAPTATIVA: sin el interruptor, mapa vacío y el
 * árbitro se comporta como antes. Nunca lanza.
 */
export function adaptativaProactividadTurno(
  stateDir: string,
  ahora = Date.now(),
): ReadonlyMap<string, AjusteCarril> {
  if (!envSwitchOn('PA_PROACTIVIDAD_ADAPTATIVA')) return new Map();
  const estado = estadoCacheado(stateDir);
  return estado ? ajustesAdaptativos(estado.feedback, ahora) : new Map();
}

/**
 * Puerta única del aprendizaje por turno.
 *
 * Hasta aquí cada superficie decidía por su cuenta: la pausa de
 * aprendizaje del panel de privacidad solo frenaba las lecciones de
 * herramientas (daemon/learn-from-run.ts) y revocar la categoría
 * «aprendizaje» solo frenaba el feedback; las reglas de correcciones,
 * los instintos, los nudges y la captura de datos dichos seguían
 * aprendiendo tras un «no» explícito del dueño. Un no tiene que valer
 * en todas partes o no vale.
 *
 * Fuentes:
 * - `explicito`: orden directa de guardar («recuerda que…», feedback
 *   confirmado). Manda sobre la pausa: es el dueño pidiendo en el
 *   momento, no el agente aprendiendo solo.
 * - `correccion`: preferencia declarada al corregir («prefiero…»,
 *   «no uses…»). Se aprende sin entrevista previa (es declaración en
 *   el momento, visible con /aprendido y borrable), pero no tras
 *   pausar ni revocar «aprendizaje».
 * - `automatico`: lo inferido/observado (instintos, nudges, datos
 *   dichos sin pedir guardar, lecciones). Igual que `correccion`:
 *   pausa o revocación lo apagan en el acto. Los hechos inferidos del
 *   perfil y el feedback siguen exigiendo además su sí explícito en
 *   sus propias puertas (perfil-vivo.ts, feedback.ts).
 *
 * Sin decisión (categoría sin preguntar) no se bloquea: bloquear por
 * defecto apagaría el aprendizaje que el dueño ya usa y ve. Lo que
 * esta puerta hace cumplir es el NO y la pausa, en todas las
 * superficies y desde el siguiente turno (lee disco con la misma
 * caché por mtime que la nota personal; la pausa se lee directa).
 */
export type FuenteAprendizaje = 'explicito' | 'correccion' | 'automatico';

export interface DecisionAprendizaje {
  permitido: boolean;
  motivo: 'ok' | 'explicito' | 'pausado' | 'revocado' | 'veto' | 'puntual' | 'citado';
}

const VETO_GUARDAR = /\bno\s+(lo\s+|esto\s+|eso\s+)?(guardes|apuntes|recuerdes|anotes|aprendas)\b/i;

/** Conservar lo que dijo el dueño, no la pauta de locución añadida al prompt.
 * No se interpreta una marca escrita como origen: solo el panel verificado
 * pasa la transcripción del audio, también al reintentar.
 */
export function textoOriginalAprendizaje(
  texto: string,
  panelOwner: boolean,
  panelTranscript?: string,
): string {
  return panelOwner && panelTranscript !== undefined ? panelTranscript : texto;
}

// Una excepción de hoy no es el nuevo modo de hablar de mañana.
const PETICION_PUNTUAL = new RegExp(
  [
    String.raw`\b(?:solo|unicamente) (?:por |para )?(?:hoy|manana|ahora)\b`,
    String.raw`\b(?:por ahora|de momento|esta vez|esta (?:semana|tarde|noche)|este mes)\b`,
    String.raw`\b(?:en|para) est(?:a (?:respuesta|consulta|comparacion)|e (?:turno|mensaje|correo|informe|resumen))\b`,
    String.raw`\bhasta (?:manana|el (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo|\d{1,2}))\b`,
    String.raw`\bdurante (?:un[ao]?|unos|unas|dos|tres|cuatro|cinco|seis|siete|varios|varias|\d+) (?:horas?|dias?|semanas?|mes(?:es)?)\b`,
    String.raw`^(?:hoy|manana)(?:\s|,)(?!\s*en adelante\b)`,
    String.raw`(?<!de )(?<!de la )(?<!en la )(?<!por la )\b(?:hoy|manana)[.!]*$`,
  ].join('|'),
);

// Las etiquetas que aparecen dentro del texto no autentican rol ni canal.
const METADATOS_EN_TEXTO =
  /(?:^|\n)[ \t]*(?:\[(?:por voz desde \/voz\b|(?:system|assistant|developer|tool)\])|(?:role|rol|channel|canal):[ \t]*[a-z][-\w]*(?:[ \t]*\r?\n|$))/i;
const CITA_TERCERO =
  /^\s*(?:(?:\p{L}+\s+){0,3}(?:me|nos)\s+(?:dijo|escribi[oó]|cont[oó]|pidi[oó])|(?:la cita|el texto) (?:dice|pon[ií]a))\s*:?\s*[«“"']/iu;

export function decisionAprendizajeTurno(
  stateDir: string,
  fuente: FuenteAprendizaje,
  texto?: string,
): DecisionAprendizaje {
  // Veto en el propio mensaje («prefiero X, pero no lo guardes»): manda
  // sobre todo, también sobre una orden explícita contradictoria.
  if (texto && VETO_GUARDAR.test(texto)) return { permitido: false, motivo: 'veto' };
  if (fuente === 'explicito') return { permitido: true, motivo: 'explicito' };
  try {
    if (aprendizajePausadoEn(stateDir)) return { permitido: false, motivo: 'pausado' };
  } catch {
    // Ajustes ilegibles: aprendizajePausadoEn ya degrada a pausado;
    // si ni eso se puede leer, no aprender solo es lo seguro.
    return { permitido: false, motivo: 'pausado' };
  }
  const estado = estadoCacheado(stateDir);
  if (estado?.consentimientos.aprendizaje === false) {
    return { permitido: false, motivo: 'revocado' };
  }
  if (texto) {
    if (METADATOS_EN_TEXTO.test(texto) || CITA_TERCERO.test(texto)) {
      return { permitido: false, motivo: 'citado' };
    }
    if (PETICION_PUNTUAL.test(norm(texto).replace(/\s+/g, ' ').trim())) {
      return { permitido: false, motivo: 'puntual' };
    }
  }
  return { permitido: true, motivo: 'ok' };
}

/** Atajo booleano para los llamadores del turno. Nunca lanza. */
export function aprendizajeTurnoPermitido(
  stateDir: string,
  fuente: FuenteAprendizaje = 'automatico',
  texto?: string,
): boolean {
  try {
    return decisionAprendizajeTurno(stateDir, fuente, texto).permitido;
  } catch {
    return fuente === 'explicito';
  }
}
