/**
 * Feed personal programado e ideas accionables.
 *
 * El briefing diario (src/briefing.ts) resume el día; esto es la otra mitad:
 * una bandeja de novedades de las fuentes del dueño (noticias de sus temas,
 * vigilancias, correo, cartera…) que se entrega a horas fijas, sin repetir
 * lo ya visto y sin despertar de noche. Las «ideas» son los elementos del
 * feed que traen una acción concreta («pídeme que…»): una idea sin acción
 * no es accionable y no se presenta como tal.
 *
 * Todo es puro y determinista (misma entrada → misma salida, desempate por
 * id): quien recoge las novedades es el daemon; aquí solo se decide qué se
 * enseña, en qué orden y cuándo toca entregar.
 */

export interface AccionFeed {
  /** Qué se puede hacer, en llano: «Crear un recordatorio». */
  etiqueta: string;
  /** La petición lista para enviar al agente si el dueño la acepta. */
  prompt: string;
}

export interface ElementoFeed {
  id: string;
  titulo: string;
  cuerpo?: string;
  fuente: string;
  url?: string;
  /** Cuándo ocurrió/se publicó (ms epoch). */
  ts: number;
  /** 0 = relleno, 3 = urgente. Fuera de rango se recorta. */
  prioridad?: number;
  accion?: AccionFeed;
  /** Si caduca (una oferta, un plazo), después de esto no se enseña. */
  caducaMs?: number;
}

export interface OpcionesFeed {
  ahora: number;
  max?: number;
  /** Ids/claves ya entregados en entregas anteriores: no se repiten. */
  vistos?: ReadonlySet<string>;
}

/** Clave de deduplicación: la URL sin rastreadores, o fuente+título normalizados. */
export function claveFeed(item: ElementoFeed): string {
  if (item.url) {
    try {
      const u = new URL(item.url);
      for (const k of [...u.searchParams.keys()]) {
        if (k.startsWith('utm_') || k === 'fbclid' || k === 'gclid') u.searchParams.delete(k);
      }
      u.hash = '';
      return `url:${u.toString()}`;
    } catch {
      // URL rara: cae a la clave por título.
    }
  }
  const titulo = item.titulo
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return `tit:${item.fuente.toLowerCase()}:${titulo}`;
}

const VIDA_MEDIA_MS = 24 * 60 * 60 * 1000;

/** Prioridad manda; la recencia desempata con caída suave (vida media 24 h). */
export function puntuarFeed(item: ElementoFeed, ahora: number): number {
  const prioridad = Math.min(3, Math.max(0, item.prioridad ?? 1));
  const edad = Math.max(0, ahora - item.ts);
  const recencia = 0.5 ** (edad / VIDA_MEDIA_MS);
  const conAccion = item.accion ? 0.25 : 0;
  return prioridad + recencia + conAccion;
}

/**
 * Selección de una entrega: fuera caducados y ya vistos, sin duplicados
 * (se queda el de mayor puntuación de cada clave) y orden estable.
 */
export function seleccionarFeed(
  items: readonly ElementoFeed[],
  opciones: OpcionesFeed,
): ElementoFeed[] {
  const max = Math.max(0, opciones.max ?? 8);
  const porClave = new Map<string, ElementoFeed>();
  for (const item of items) {
    if (!item.id || !item.titulo.trim()) continue;
    if (item.caducaMs !== undefined && item.caducaMs <= opciones.ahora) continue;
    const clave = claveFeed(item);
    if (opciones.vistos?.has(item.id) || opciones.vistos?.has(clave)) continue;
    const previo = porClave.get(clave);
    if (!previo || puntuarFeed(item, opciones.ahora) > puntuarFeed(previo, opciones.ahora)) {
      porClave.set(clave, item);
    }
  }
  return [...porClave.values()]
    .sort((a, b) => {
      const d = puntuarFeed(b, opciones.ahora) - puntuarFeed(a, opciones.ahora);
      return d !== 0 ? d : a.id.localeCompare(b.id);
    })
    .slice(0, max);
}

export interface IdeaAccionable {
  id: string;
  titulo: string;
  etiqueta: string;
  prompt: string;
  fuente: string;
}

/** Ideas = elementos con acción y sin caducar; sin acción no hay idea. */
export function ideasAccionables(
  items: readonly ElementoFeed[],
  ahora: number,
  max = 3,
): IdeaAccionable[] {
  return seleccionarFeed(
    items.filter((i) => i.accion?.prompt.trim()),
    { ahora, max },
  ).map((i) => ({
    id: i.id,
    titulo: i.titulo,
    etiqueta: (i.accion as AccionFeed).etiqueta,
    prompt: (i.accion as AccionFeed).prompt,
    fuente: i.fuente,
  }));
}

export interface HorarioFeed {
  /** Horas locales de entrega (0-23). Por defecto mañana y tarde. */
  horas?: readonly number[];
  /** Silencio nocturno [desde, hasta) en horas locales; puede cruzar medianoche. */
  silencio?: readonly [number, number];
}

function enSilencio(hora: number, silencio: readonly [number, number]): boolean {
  const [desde, hasta] = silencio;
  return desde <= hasta ? hora >= desde && hora < hasta : hora >= desde || hora < hasta;
}

/**
 * ¿Toca entregar? Sí si ha pasado una hora programada desde la última
 * entrega y no estamos en silencio nocturno. Sin última entrega, toca en
 * cuanto llega la primera hora programada del día (no al arrancar a las 03:00).
 */
export function feedToca(
  ultimaEntregaMs: number | undefined,
  ahora: Date,
  horario: HorarioFeed = {},
): boolean {
  const horas = [...(horario.horas ?? [8, 20])].sort((a, b) => a - b);
  if (enSilencio(ahora.getHours(), horario.silencio ?? [23, 7])) return false;
  const ultima = ultimaEntregaMs ?? 0;
  return horas.some((h) => {
    const slot = new Date(ahora);
    slot.setHours(h, 0, 0, 0);
    return slot.getTime() <= ahora.getTime() && slot.getTime() > ultima;
  });
}

/** Próxima hora de entrega (para decir «el próximo feed, a las 20:00»). */
export function proximaEntregaFeed(ahora: Date, horario: HorarioFeed = {}): Date {
  const horas = [...(horario.horas ?? [8, 20])].sort((a, b) => a - b);
  for (let dia = 0; dia < 3; dia++) {
    for (const h of horas) {
      const slot = new Date(ahora);
      slot.setDate(slot.getDate() + dia);
      slot.setHours(h, 0, 0, 0);
      if (slot.getTime() > ahora.getTime()) return slot;
    }
  }
  const slot = new Date(ahora);
  slot.setDate(slot.getDate() + 1);
  slot.setHours(horas[0] ?? 8, 0, 0, 0);
  return slot;
}

/** Texto de la entrega, con tope de caracteres y las ideas al final. */
export function renderFeed(
  items: readonly ElementoFeed[],
  ideas: readonly IdeaAccionable[],
  maxChars = 1800,
): string {
  if (items.length === 0 && ideas.length === 0) return 'Tu feed está vacío por ahora.';
  const lineas: string[] = ['Tu feed:'];
  for (const item of items) {
    const cuerpo = item.cuerpo?.trim() ? ` — ${item.cuerpo.trim()}` : '';
    lineas.push(`• ${item.titulo.trim()} (${item.fuente})${cuerpo}`);
  }
  if (ideas.length > 0) {
    lineas.push('', 'Ideas que puedo hacer por ti:');
    ideas.forEach((idea, i) => {
      lineas.push(`${i + 1}. ${idea.etiqueta}: «${idea.prompt}»`);
    });
    lineas.push('Dime el número y lo hago.');
  }
  const texto = lineas.join('\n');
  return texto.length <= maxChars ? texto : `${texto.slice(0, maxChars - 1).trimEnd()}…`;
}
