/**
 * Conector de Calendario (P4), solo lectura. Lee los próximos eventos del calendario principal
 * de Google con el token de UNA ficha, pasando siempre por `conToken` (estado, alcance, tope
 * horario y registro de uso). Devuelve lo mínimo (título y horas); nunca asistentes, enlaces,
 * ubicaciones ni descripciones. Solo hace GET a la API de calendario de Google.
 */
import { googleFetch } from '../google/oauth.js';
import {
  ConexionDenegada,
  ProveedorNoAutoriza,
  type RegistroConexiones,
  type ResolverVinculada,
} from './ficha.js';

export const CALENDARIO_URL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
export const CALENDARIO_DIAS = 14;
export const CALENDARIO_MAX_EVENTOS = 50;
const DIA_MS = 86_400_000;
const TITULO_MAX = 120;

export interface EventoResumen {
  titulo: string;
  /** ISO si tiene hora; `YYYY-MM-DD` si es de día completo. */
  inicio: string;
  fin: string | null;
}

export interface CalendarioDeps {
  fetch?: typeof fetch;
  now?: () => number;
  /** Ficha vinculada a Google OAuth: resuelve el access token vigente. */
  resolverVinculada?: ResolverVinculada;
}

const texto = (v: unknown): string => (typeof v === 'string' ? v : '');
const momento = (t: unknown): string => {
  const o = (t ?? {}) as { date?: unknown; dateTime?: unknown };
  const dia = texto(o.date);
  if (/^\d{4}-\d{2}-\d{2}$/.test(dia)) return dia;
  const hora = texto(o.dateTime);
  return Number.isFinite(Date.parse(hora)) ? hora : '';
};

/** Eventos de la API → resumen mínimo; descarta los cancelados y los que no tienen inicio válido. */
export function resumirEventos(items: unknown[]): EventoResumen[] {
  const fuera: EventoResumen[] = [];
  for (const raw of items) {
    const e = (raw ?? {}) as {
      status?: unknown;
      summary?: unknown;
      start?: unknown;
      end?: unknown;
    };
    if (e.status === 'cancelled') continue;
    const inicio = momento(e.start);
    if (!inicio) continue;
    const titulo = texto(e.summary).trim().slice(0, TITULO_MAX) || '(sin título)';
    fuera.push({ titulo, inicio, fin: momento(e.end) || null });
    if (fuera.length >= CALENDARIO_MAX_EVENTOS) break;
  }
  return fuera;
}

export async function leerCalendario(
  registro: RegistroConexiones,
  fichaId: string,
  deps: CalendarioDeps = {},
): Promise<EventoResumen[]> {
  if (registro.ver(fichaId)?.conector !== 'calendario') {
    throw new ConexionDenegada('Esa ficha no es de Calendario.');
  }
  const ahora = (deps.now ?? Date.now)();
  return registro.conToken(
    fichaId,
    {
      accion: 'leer',
      motivo: 'Próximos eventos del calendario',
      resolverVinculada: deps.resolverVinculada,
    },
    async (token) => {
      const url = new URL(CALENDARIO_URL);
      url.searchParams.set('timeMin', new Date(ahora).toISOString());
      url.searchParams.set('timeMax', new Date(ahora + CALENDARIO_DIAS * DIA_MS).toISOString());
      url.searchParams.set('singleEvents', 'true');
      url.searchParams.set('orderBy', 'startTime');
      url.searchParams.set('maxResults', String(CALENDARIO_MAX_EVENTOS));
      // Solo los campos que se usan: lo demás ni se pide.
      url.searchParams.set('fields', 'items(status,summary,start,end)');
      let res: Response;
      try {
        res = await googleFetch(deps, url.toString(), {
          method: 'GET',
          headers: { authorization: `Bearer ${token}` },
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        throw new Error('No he podido leer el calendario: no hay conexión o Google no responde.');
      }
      if (res.status === 401) throw new ProveedorNoAutoriza();
      if (res.status === 403)
        throw new Error('Google no da permiso de calendario a esta conexión.');
      if (!res.ok) throw new Error(`Google respondió ${res.status} al leer el calendario.`);
      const json = (await res.json().catch(() => ({}))) as { items?: unknown };
      return resumirEventos(Array.isArray(json.items) ? json.items : []);
    },
  );
}
