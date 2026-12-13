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
import { respuestasAplicables, resumenPersonal } from './entrevista.js';
import {
  type PoliticaProactividad,
  politicaDesdeRespuestas,
  resumenPolitica,
} from './proactividad.js';
import {
  AlmacenPersonal,
  type CategoriaConsentimiento,
  type EstadoPersonal,
  PERSONAL_FILE,
} from './estado.js';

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
