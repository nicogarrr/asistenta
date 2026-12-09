import type { AgentTool } from '@earendil-works/pi-agent-core';
import { type AgendaEvent, loadCalendar, zonedDayStart } from '../agenda/ics.js';
import type { CalendarSources } from '../agenda/sources.js';
import { lazySchema, Type } from '../core/lazy-schema.js';
import { log } from '../log.js';
import { fechaLarga, getFestivoOn } from './festivos.js';
import {
  formatTrains,
  madridDate,
  type RenfeTrain,
  renfeFailureText,
  searchRenfe,
} from './renfe.js';
import { fetchDgtIncidencias, formatIncidencia, selectIncidencias } from './trafico.js';
import { fetchWeatherDays } from '../briefing-daily.js';
import { geocodePlace } from './weather.js';

/**
 * «Prepara el viaje»: un día fuera con tren, carretera, tiempo y calendario en una
 * sola orden (`/viaje <origen> <destino> <fecha>`). No es un motor nuevo: compone
 * herramientas que ya existen — Renfe, DGT, Open-Meteo, festivos y calendario — y
 * solo añade el cruce (qué eventos chocan con cada tren).
 *
 * Renfe se ofrece SOLO aquí, de solo lectura y sin compra (ver docs/prepara-viaje.md):
 * `searchRenfe` se llama desde este módulo; `createRenfeTool` sigue sin cablearse
 * como herramienta genérica del agente.
 *
 * Honestidad por sección: cada pieza puede fallar y lo dice con su motivo, sin
 * inventar nada. El tráfico es el de AHORA (la DGT no prevé el día del viaje); el
 * tiempo solo llega a 7 días; los horarios y precios son «según Renfe en este
 * momento». Nunca se devuelve un horario que no se haya leído de Renfe.
 */

export const PREPARA_VIAJE_USAGE =
  '/viaje <origen> <destino> <fecha> [desde HH:MM] [carreteras]\n' +
  'Ejemplo: /viaje Oviedo Madrid 2026-12-20 desde 08:00 A-8\n' +
  'La fecha puede ser AAAA-MM-DD, DD/MM/AAAA, hoy o mañana. Si el origen o el ' +
  'destino tienen varias palabras, sepáralos con « a »: /viaje San Sebastián a Madrid 2026-12-20.';

export interface PreparaViajeArgs {
  origen: string;
  destino: string;
  /** Fecha del viaje, YYYY-MM-DD. */
  fecha: string;
  /** Solo trenes desde esta hora, HH:MM. */
  desde?: string;
  /** Carreteras a mirar en la DGT (A-8, AS-II…). Vacías = las de PA_VIAJE_CARRETERAS o la provincia del dueño. */
  carreteras?: string[];
}

export interface PreparaViajeDeps {
  now?: () => Date;
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  /** Fuentes del calendario (las mismas que la herramienta `calendar`). Sin esto, la agenda sale como «sin calendario». */
  calendarSources?: CalendarSources;
  searchTrains?: (args: {
    origin: string;
    destination: string;
    date: string;
    after?: string;
    limit?: number;
  }) => Promise<{ trains: RenfeTrain[]; total: number }>;
  dayEvents?: (date: string) => Promise<{ events: AgendaEvent[]; reason?: string }>;
  weatherDay?: (place: string, date: string) => Promise<string | null>;
  traffic?: (roads: string[]) => Promise<{
    lines: string[];
    scope: string;
    publicado: Date | null;
  }>;
  festivo?: (date: string) => Promise<string | null>;
}

/** «2026-02-30» pasa el formato pero no existe. */
function isRealDate(iso: string): boolean {
  const [y, m, d] = iso.split('-').map(Number);
  const at = new Date(Date.UTC(y ?? 0, (m ?? 0) - 1, d ?? 0));
  return at.getUTCFullYear() === y && at.getUTCMonth() + 1 === m && at.getUTCDate() === d;
}

const DAY_MS = 86_400_000;
const addDaysIso = (iso: string, n: number): string => {
  const at = new Date(`${iso}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + n);
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}-${String(
    at.getUTCDate(),
  ).padStart(2, '0')}`;
};

const ROAD_RE = /^([A-Za-z]{1,3}-?\d+[A-Za-z]?|[A-Za-z]{1,2}-[IVX]+)$/i;

/** Descompone «Oviedo Madrid 2026-12-20 desde 08:00 A-8» (comillas para varias palabras). */
function tokenize(raw: string): string[] {
  const out: string[] = [];
  const re = /"([^"]+)"|'([^']+)'|(\S+)/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  return out.filter(Boolean);
}

/** Fecha del argumento: AAAA-MM-DD, DD/MM/AAAA, hoy, mañana o pasado mañana. */
function parseFechaToken(tokens: string[], now: Date): { iso: string; index: number } | null {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return { iso: t, index: i };
    const es = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
    if (es)
      return {
        iso: `${es[3]}-${String(es[2]).padStart(2, '0')}-${String(es[1]).padStart(2, '0')}`,
        index: i,
      };
    const lower = t.toLowerCase();
    if (lower === 'hoy') return { iso: madridDate(now), index: i };
    if (lower === 'mañana') return { iso: addDaysIso(madridDate(now), 1), index: i };
    if (lower === 'pasado' && tokens[i + 1]?.toLowerCase() === 'mañana')
      return { iso: addDaysIso(madridDate(now), 2), index: i };
  }
  return null;
}

export function parseViajeArgs(
  raw: string,
  now: Date = new Date(),
): { ok: true; args: PreparaViajeArgs } | { ok: false; error: string } {
  const text = raw
    .trim()
    .replace(/^\/viaje\b/i, '')
    .trim();
  const tokens = tokenize(text);
  const found = parseFechaToken(tokens, now);
  if (!found) return { ok: false, error: `Falta la fecha.\n${PREPARA_VIAJE_USAGE}` };
  if (!isRealDate(found.iso))
    return { ok: false, error: `Esa fecha no existe (${found.iso}).\n${PREPARA_VIAJE_USAGE}` };
  const used = new Set<number>([found.index]);
  if (tokens[found.index]?.toLowerCase() === 'pasado') used.add(found.index + 1);

  let desde: string | undefined;
  const carreteras: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (used.has(i)) continue;
    const t = tokens[i] ?? '';
    const lower = t.toLowerCase();
    if (lower === 'desde' || (lower === 'a' && tokens[i + 1]?.toLowerCase() === 'las')) {
      const hh = tokens[lower === 'desde' ? i + 1 : i + 2] ?? '';
      if (!/^\d{2}:\d{2}$/.test(hh))
        return {
          ok: false,
          error: `La hora tiene que ser HH:MM (p. ej. 08:00).\n${PREPARA_VIAJE_USAGE}`,
        };
      desde = hh;
      used.add(i);
      if (lower === 'desde') used.add(i + 1);
      else {
        used.add(i + 1);
        used.add(i + 2);
      }
      continue;
    }
    if (lower === 'por') {
      used.add(i);
      continue;
    }
    if (ROAD_RE.test(t.replace(/,$/, ''))) {
      carreteras.push(t.replace(/,$/, '').toUpperCase());
      used.add(i);
    }
  }
  const routeTokens = tokens.filter((_, i) => !used.has(i));
  const route = routeTokens.join(' ');
  const parts = route
    .split(/\s+a\s+|\s*->\s*|\s*>\s*|\s*→\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  let origen = '';
  let destino = '';
  if (parts.length === 2) {
    [origen = '', destino = ''] = parts;
  } else if (routeTokens.length === 2) {
    // Dos tramos tal cual se escribieron («"San Sebastián" Madrid», «Oviedo Madrid»).
    [origen = '', destino = ''] = routeTokens;
  } else if (parts.length === 1) {
    const words = parts[0]?.split(/\s+/) ?? [];
    if (words.length === 2) [origen = '', destino = ''] = words;
  }
  if (!origen || !destino)
    return {
      ok: false,
      error: `Faltan el origen y el destino.\n${PREPARA_VIAJE_USAGE}`,
    };
  return {
    ok: true,
    args: { origen, destino, fecha: found.iso, ...(desde ? { desde } : {}), carreteras },
  };
}

/** Hora de Madrid (fecha y minutos) de un instante, para cruzar eventos con trenes. */
function madridWall(at: number): { day: string; mins: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(at));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return {
    day: `${get('year')}-${get('month')}-${get('day')}`,
    mins: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

const hhmmToMins = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

const fmtMins = (mins: number): string =>
  `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;

export interface PreparaViajeResult {
  text: string;
  details: {
    trains: RenfeTrain[];
    total: number;
    trainsError?: string;
    events: AgendaEvent[];
    conflicts: string[];
    roads: string[];
    festivo: string | null;
  };
}

/** PA_VIAJE_CARRETERAS: «A-8, AS-II». Vacía = sin carreteras por defecto. */
function defaultRoads(env: NodeJS.ProcessEnv): string[] {
  return (env.PA_VIAJE_CARRETERAS ?? '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => ROAD_RE.test(s));
}

export async function preparaViaje(
  args: PreparaViajeArgs,
  deps: PreparaViajeDeps = {},
): Promise<PreparaViajeResult> {
  const now = deps.now ?? (() => new Date());
  const fetchFn = deps.fetchFn ?? fetch;
  const env = deps.env ?? process.env;
  const origen = args.origen.trim();
  const destino = args.destino.trim();
  const fecha = args.fecha.trim();
  const desde = args.desde?.trim();
  const fail = (error: string): PreparaViajeResult => ({
    text: error,
    details: {
      trains: [],
      total: 0,
      trainsError: error,
      events: [],
      conflicts: [],
      roads: [],
      festivo: null,
    },
  });
  if (!origen || !destino) return fail(`Faltan el origen y el destino.\n${PREPARA_VIAJE_USAGE}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !isRealDate(fecha))
    return fail(`Esa fecha no existe o no es AAAA-MM-DD (${fecha}).\n${PREPARA_VIAJE_USAGE}`);
  if (fecha < madridDate(now()))
    return fail(`La fecha ${fecha} ya pasó. Dime el día del viaje como AAAA-MM-DD.`);
  if (desde && !/^\d{2}:\d{2}$/.test(desde))
    return fail(`La hora tiene que ser HH:MM (p. ej. 08:00).`);

  const roads = args.carreteras?.length ? args.carreteras : defaultRoads(env);
  const today = madridDate(now());
  const daysAhead = Math.round(
    (Date.parse(`${fecha}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / DAY_MS,
  );

  const searchTrains = deps.searchTrains ?? searchRenfe;
  const dayEvents =
    deps.dayEvents ??
    (async (date: string): Promise<{ events: AgendaEvent[]; reason?: string }> => {
      if (!deps.calendarSources) return { events: [], reason: 'sin calendario configurado aquí' };
      const at = zonedDayStart(Date.parse(`${date}T12:00:00Z`));
      const snap = await loadCalendar({ ...deps.calendarSources, days: 1, now: () => at });
      return { events: snap.events, ...(snap.reason ? { reason: snap.reason } : {}) };
    });
  const weatherDay =
    deps.weatherDay ??
    (async (place: string, date: string): Promise<string | null> => {
      try {
        const cfg = await geocodePlace(place, fetchFn);
        if (!cfg) return null;
        const days = await fetchWeatherDays(cfg, Math.min(7, daysAhead + 1), fetchFn);
        const day = days.find((d) => d.date === date);
        return day ? `${cfg.label ?? place}: ${day.text}` : null;
      } catch (err) {
        log.warn('prepara-viaje: el tiempo falló', { place, err: String(err).slice(0, 200) });
        return null;
      }
    });
  const traffic =
    deps.traffic ??
    (async (
      wanted: string[],
    ): Promise<{ lines: string[]; scope: string; publicado: Date | null }> => {
      const at = now();
      const { items, publicado } = await fetchDgtIncidencias(fetchFn);
      if (wanted.length > 0) {
        const seen = new Set<string>();
        const picked = wanted.flatMap((r) => selectIncidencias(items, r, '', at));
        const unicas = picked.filter((i) => {
          const k = `${i.carretera}|${i.km.join('-')}|${i.que}`;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        return {
          lines: unicas.slice(0, 10).map((i) => formatIncidencia(i, at, true)),
          scope: wanted.join(', '),
          publicado,
        };
      }
      const prov = (env.PA_TRAFICO_PROVINCIA ?? '').trim() || 'Asturias';
      const unicas = selectIncidencias(items, '', prov, at);
      return {
        lines: unicas.slice(0, 10).map((i) => formatIncidencia(i, at, false)),
        scope: prov,
        publicado,
      };
    });
  const festivo =
    deps.festivo ??
    (async (date: string): Promise<string | null> => {
      const hit = await getFestivoOn(date, { fetchFn, env });
      if (!hit) return null;
      const where =
        hit.where === 'nacional' ? 'nacional' : hit.where === 'local' ? 'local' : 'en tu comunidad';
      return `${hit.name} (${where})`;
    });

  const [trainsRes, trafficRes, weatherOrigen, weatherDestino, festivoRes, agendaRes] =
    await Promise.all([
      (async (): Promise<
        { ok: true; trains: RenfeTrain[]; total: number } | { ok: false; error: string }
      > => {
        try {
          const r = await searchTrains({
            origin: origen,
            destination: destino,
            date: fecha,
            ...(desde ? { after: desde } : {}),
            limit: 8,
          });
          return { ok: true, ...r };
        } catch (err) {
          const raw = err instanceof Error ? err.message : String(err);
          // Los StepError de Renfe ya dicen el paso que falló; lo demás, en palabras llanas.
          const msg = /^(fecha|after|paso|la fecha)/.test(raw) ? raw : renfeFailureText(raw);
          log.warn('prepara-viaje: Renfe falló', { err: raw.slice(0, 200) });
          return { ok: false, error: msg };
        }
      })(),
      (async (): Promise<
        { ok: true; lines: string[]; scope: string; publicado: Date | null } | { ok: false }
      > => {
        try {
          return { ok: true, ...(await traffic(roads)) };
        } catch (err) {
          log.warn('prepara-viaje: la DGT falló', { err: String(err).slice(0, 200) });
          return { ok: false };
        }
      })(),
      weatherDay(origen, fecha),
      weatherDay(destino, fecha),
      (async (): Promise<string | null> => {
        try {
          return await festivo(fecha);
        } catch (err) {
          log.warn('prepara-viaje: festivos falló', { err: String(err).slice(0, 200) });
          return null;
        }
      })(),
      (async (): Promise<{ events: AgendaEvent[]; reason?: string }> => {
        try {
          return await dayEvents(fecha);
        } catch (err) {
          log.warn('prepara-viaje: el calendario falló', { err: String(err).slice(0, 200) });
          return { events: [], reason: 'no pude leer el calendario ahora mismo' };
        }
      })(),
    ]);

  const trains = trainsRes.ok ? trainsRes.trains : [];
  const total = trainsRes.ok ? trainsRes.total : 0;
  const events = agendaRes.events;
  const conflicts: string[] = [];

  // Choques: eventos que se pisan con la ventana de un tren (horas de Madrid).
  const dayEventsList: string[] = [];
  for (const e of events) {
    const s = madridWall(e.start);
    const en = madridWall(e.end);
    const title = e.location ? `${e.title} (${e.location})` : e.title;
    if (e.allDay) {
      if (s.day <= fecha && fecha < en.day)
        dayEventsList.push(`• todo el día: ${title} (ese día lo tienes ocupado)`);
      continue;
    }
    // Minutos desde las 00:00 de Madrid del día del viaje: un evento que viene del
    // día anterior o sigue al siguiente también se cruza bien.
    const dayOffset = (day: string): number =>
      Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${fecha}T12:00:00Z`)) / DAY_MS) *
      1440;
    const evStart = dayOffset(s.day) + s.mins;
    const evEnd = dayOffset(en.day) + en.mins;
    const overlapsTrain = (t: RenfeTrain): boolean => {
      const dep = hhmmToMins(t.salida);
      const arr = hhmmToMins(t.llegada);
      const end = arr < dep ? arr + 1440 : arr; // llega pasada la medianoche
      return evStart < end && evEnd > dep;
    };
    const hit = trains.find(overlapsTrain);
    const when =
      s.day === fecha && en.day === fecha
        ? `${fmtMins(s.mins)}–${fmtMins(en.mins)}`
        : `${fmtMins(s.mins)} (${s.day === fecha ? 'ese día' : s.day})`;
    dayEventsList.push(
      hit
        ? `• ${when} ${title} — CHOCA con el tren de las ${hit.salida} (llega ${hit.llegada})`
        : `• ${when} ${title}`,
    );
    if (hit) conflicts.push(`${e.title} choca con el tren de las ${hit.salida}`);
  }

  const head = `Viaje ${origen} → ${destino}, ${fechaLarga(fecha)}${desde ? `, desde las ${desde}` : ''}.`;
  const sections: string[] = [head];

  if (!trainsRes.ok) {
    sections.push(
      `Trenes Renfe: no pude mirarlos: ${trainsRes.error}. Míralos en renfe.com; no te doy horarios sin haberlos visto.`,
    );
  } else if (trains.length === 0) {
    sections.push(
      `Trenes Renfe: Renfe no muestra trenes ${origen} → ${destino} ese día${desde ? ` desde las ${desde}` : ''}. Míralo en renfe.com por si la venta aún no está abierta.`,
    );
  } else {
    sections.push(
      [
        `Trenes Renfe (${trains.length} de ${total} trenes, según Renfe en este momento):`,
        formatTrains(trains),
        'Sin compra de billetes: los compras tú en renfe.com.',
      ].join('\n'),
    );
  }

  if (!trafficRes.ok) {
    sections.push('Carretera: no pude consultar el tráfico de la DGT ahora mismo.');
  } else {
    const hora = trafficRes.publicado
      ? `DGT, ${fmtMins(madridWall(trafficRes.publicado.getTime()).mins)}`
      : 'DGT';
    const que =
      trafficRes.lines.length === 0
        ? `Ahora mismo la DGT no tiene ninguna incidencia en ${trafficRes.scope}.`
        : `${trafficRes.lines.length} ${trafficRes.lines.length === 1 ? 'incidencia' : 'incidencias'}:\n${trafficRes.lines.join('\n')}`;
    const cuando =
      daysAhead > 0 ? ' Esto es ahora, no el día del viaje: míralo de nuevo antes de salir.' : '';
    sections.push(`Carretera (${hora}, ${trafficRes.scope}): ${que}${cuando}`);
  }

  const weatherLines: string[] = [];
  if (daysAhead > 6) {
    weatherLines.push('El tiempo solo llega a 7 días: para ese día aún no hay previsión.');
  } else {
    if (weatherOrigen) weatherLines.push(`Tiempo en ${weatherOrigen}.`);
    else weatherLines.push(`Tiempo en ${origen}: no lo pude consultar.`);
    if (weatherDestino) weatherLines.push(`Tiempo en ${weatherDestino}.`);
    else weatherLines.push(`Tiempo en ${destino}: no lo pude consultar.`);
  }
  sections.push(weatherLines.join('\n'));

  if (festivoRes) sections.push(`Ese día es festivo: ${festivoRes}.`);
  if (agendaRes.reason && events.length === 0) {
    sections.push(`Agenda ese día: ${agendaRes.reason}.`);
  } else if (dayEventsList.length === 0) {
    sections.push('Agenda ese día: nada apuntado.');
  } else {
    sections.push(`Agenda ese día:\n${dayEventsList.join('\n')}`);
  }

  return {
    text: sections.join('\n\n'),
    details: {
      trains,
      total,
      ...(trainsRes.ok ? {} : { trainsError: trainsRes.error }),
      events,
      conflicts,
      roads,
      festivo: festivoRes,
    },
  };
}

const Params = lazySchema(() =>
  Type.Object({
    origen: Type.String({ description: 'Ciudad o estación de origen, p. ej. "Oviedo".' }),
    destino: Type.String({ description: 'Ciudad o estación de destino, p. ej. "Madrid".' }),
    fecha: Type.String({ description: 'Fecha del viaje, YYYY-MM-DD (no puede ser pasada).' }),
    desde: Type.Optional(
      Type.String({ description: 'Solo trenes que salen desde esta hora, HH:MM (24 h).' }),
    ),
    carreteras: Type.Optional(
      Type.Array(Type.String(), {
        description:
          'Carreteras a mirar en la DGT (A-8, AS-II…). Vacías = las de PA_VIAJE_CARRETERAS o la provincia del dueño.',
      }),
    ),
  }),
);

export function createPreparaViajeTool(
  deps: PreparaViajeDeps = {},
): AgentTool<ReturnType<typeof Params>> {
  return {
    name: 'prepara_viaje',
    label: 'Prepara el viaje',
    description: [
      'Plan a day trip by train and/or car: Renfe trains (read-only, no booking), live DGT road incidents, weather at origin and destination, public holidays, and calendar events that day, flagging events that clash with a train.',
      'Use it for «/viaje Oviedo Madrid 2026-12-20», «prepárame el viaje a Madrid el sábado», «¿qué trenes hay el viernes y qué tengo ese día?».',
      'Pass the date already resolved (YYYY-MM-DD) using the <now> block. If the trains section says Renfe could not be read, say so with the step that failed; never invent a timetable.',
    ].join(' '),
    parameters: Params(),
    executionMode: 'parallel',
    execute: async (_id, args) => {
      const { text, details } = await preparaViaje(
        {
          origen: args.origen,
          destino: args.destino,
          fecha: args.fecha,
          ...(args.desde ? { desde: args.desde } : {}),
          ...(args.carreteras ? { carreteras: args.carreteras } : {}),
        },
        deps,
      );
      return { content: [{ type: 'text', text }], details };
    },
  };
}
