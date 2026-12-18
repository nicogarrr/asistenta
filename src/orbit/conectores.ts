/**
 * Conectores reales de Orbit (PR7): tareas, correo, calendario y Spotify en
 * SOLO LECTURA, tras flag apagado por defecto (`--conectores` o
 * `PA_ORBIT_CONECTORES=1` exacto; lo decide cli.ts, aquí solo se construyen).
 *
 * - Reutiliza los conectores que ya existen (`src/conexiones/`, `src/spotify.ts`,
 *   el resumen de tareas del panel): ni una segunda vía a las cuentas.
 * - Sin cuenta conectada el panel lo dice y da el paso exacto; nunca finge
 *   una bandeja vacía ni un «no suena nada» sin haber preguntado.
 * - Escribir no existe aquí: poner música, enviar correo o crear eventos
 *   pasan por la Gate del daemon (chat/panel), no por Orbit. Spotify solo
 *   lee qué suena y deja el enlace de búsqueda para tu clic.
 * - Todo lo leído es de terceros: líneas limpias, con tope y sin cuerpos.
 */
import { leerCalendario } from '../conexiones/calendario.js';
import { ConexionDenegada, type RegistroConexiones } from '../conexiones/ficha.js';
import { type BuscarCorreo, leerCorreo } from '../conexiones/gmail.js';
import { buscarGmailOAuth } from '../conexiones/gmail-oauth.js';
import { leerCalendarioOAuth } from '../conexiones/oauth-marco.js';
import { GoogleAuth, GoogleNotConnectedError, type GoogleVault } from '../google/oauth.js';
import { type SpotifyDeps, spotifyDo } from '../spotify.js';
import { lineaLimpia } from '../tools/conexiones-leer.js';
import { type OrbitPanel, type OrbitTool, orbitToolsPorDefecto } from './core.js';

export const FLAG_ORBIT_CONECTORES = 'PA_ORBIT_CONECTORES';

export function orbitConectoresActivos(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[FLAG_ORBIT_CONECTORES] === '1';
}

const MAX_LINEAS = 6;

export interface OrbitConectoresDeps {
  registro: RegistroConexiones;
  env?: NodeJS.ProcessEnv;
  /** Herramienta de tareas del panel (orbitToolTareas); null = panel no disponible. */
  tareas?: OrbitTool | null;
  /** Bóveda Google para Gmail/Calendar por OAuth (solo con PA_CONECTORES_OAUTH=1). */
  googleVault?: GoogleVault;
  /** Deps de Spotify (env + bóveda); sin ellas el panel dice cómo conectarlo. */
  spotify?: SpotifyDeps;
  buscarCorreo?: BuscarCorreo;
  fetchFn?: typeof fetch;
  now?: () => number;
}

const panel = (
  intent: OrbitPanel['intent'],
  titulo: string,
  lineas: string[],
  url?: string,
): OrbitPanel => ({
  id: intent,
  intent,
  titulo,
  lineas: lineas.slice(0, MAX_LINEAS).map((l) => lineaLimpia(l) || '—'),
  ...(url ? { url } : {}),
});

const motivo = (e: unknown): string =>
  lineaLimpia(e instanceof Error ? e.message : 'No he podido leer esa cuenta.');

function resolverVinculada(deps: OrbitConectoresDeps) {
  if (!deps.googleVault) return undefined;
  const vault = deps.googleVault;
  return async (): Promise<string | undefined> => {
    if ((deps.env ?? process.env).PA_CONECTORES_OAUTH !== '1') {
      throw new ConexionDenegada(
        'Los conectores OAuth están apagados (PA_CONECTORES_OAUTH no vale 1): no se lee nada.',
      );
    }
    try {
      return await new GoogleAuth({ vault, fetch: deps.fetchFn, now: deps.now }).accessToken();
    } catch (e) {
      if (e instanceof GoogleNotConnectedError) return undefined;
      throw e;
    }
  };
}

function toolCorreo(deps: OrbitConectoresDeps): OrbitTool {
  return {
    intent: 'correo',
    soloLocal: true,
    run: async (orden) => {
      const sinLeer = /\b(sin leer|no le[ií]dos?|unread)\b/i.test(orden);
      const ficha = deps.registro
        .listar()
        .find((f) => f.conector === 'gmail' && f.estado === 'conectada' && !f.vinculada);
      try {
        if (ficha) {
          const correos = await leerCorreo(
            deps.registro,
            ficha.id,
            sinLeer ? { sinLeer: true } : {},
            { buscar: deps.buscarCorreo },
          );
          if (correos.length === 0)
            return panel('correo', 'Correo', [
              sinLeer ? 'No tienes correos sin leer.' : 'Tu bandeja está vacía.',
            ]);
          return panel('correo', 'Correo', [
            `${correos.length} correo${correos.length === 1 ? '' : 's'}${sinLeer ? ' sin leer' : ` reciente${correos.length === 1 ? '' : 's'}`}:`,
            ...correos
              .slice(0, MAX_LINEAS - 1)
              .map((c) => `${c.leido ? '' : '(sin leer) '}${c.de}: ${c.asunto}`),
          ]);
        }
        if (deps.googleVault && (deps.env ?? process.env).PA_CONECTORES_OAUTH === '1') {
          const correos = await buscarGmailOAuth(
            { vault: deps.googleVault, fetch: deps.fetchFn, now: deps.now, env: deps.env },
            { sinLeer, limite: MAX_LINEAS - 1 },
          );
          if (correos.length === 0)
            return panel('correo', 'Correo', [
              sinLeer ? 'No tienes correos sin leer.' : 'Tu bandeja está vacía.',
            ]);
          return panel('correo', 'Correo', [
            `${correos.length} correo${correos.length === 1 ? '' : 's'}${sinLeer ? ' sin leer' : ''}:`,
            // Sin extracto: Orbit muestra cabeceras, no contenido.
            ...correos.map((c) => `${c.leido ? '' : '(sin leer) '}${c.de}: ${c.asunto}`),
          ]);
        }
      } catch (e) {
        return panel('correo', 'Correo', [motivo(e)]);
      }
      return panel('correo', 'Correo', [
        'Sin cuenta de correo conectada. Conéctala en Asistenta con /conexiones (Gmail, solo lectura) y vuelve a abrir Orbit con --conectores.',
      ]);
    },
  };
}

function toolCalendario(deps: OrbitConectoresDeps): OrbitTool {
  return {
    intent: 'calendario',
    soloLocal: true,
    run: async () => {
      const ficha = deps.registro
        .listar()
        .find((f) => f.conector === 'calendario' && f.estado === 'conectada');
      try {
        if (ficha) {
          const eventos = await leerCalendario(deps.registro, ficha.id, {
            fetch: deps.fetchFn,
            now: deps.now,
            resolverVinculada: resolverVinculada(deps),
          });
          if (eventos.length === 0)
            return panel('calendario', 'Calendario', ['No hay eventos en los próximos días.']);
          return panel('calendario', 'Calendario', [
            'Próximos eventos:',
            ...eventos
              .slice(0, MAX_LINEAS - 1)
              .map((e) => `${e.inicio.replace('T', ' ').slice(0, 16)} · ${e.titulo}`),
          ]);
        }
        if (deps.googleVault && (deps.env ?? process.env).PA_CONECTORES_OAUTH === '1') {
          const texto = await leerCalendarioOAuth({
            vault: deps.googleVault,
            fetch: deps.fetchFn,
            now: deps.now,
            env: deps.env,
          });
          const lineas = texto
            .split('\n')
            .map((l) => l.replace(/^•\s*/, '').trim())
            .filter(Boolean)
            .slice(0, MAX_LINEAS);
          return panel('calendario', 'Calendario', lineas.length ? lineas : ['Sin eventos.']);
        }
      } catch (e) {
        return panel('calendario', 'Calendario', [motivo(e)]);
      }
      return panel('calendario', 'Calendario', [
        'Sin cuenta de calendario conectada. Conéctala en Asistenta con /conexiones (Google Calendar, solo lectura) y vuelve a abrir Orbit con --conectores.',
      ]);
    },
  };
}

function toolMusica(deps: OrbitConectoresDeps): OrbitTool {
  return {
    intent: 'musica',
    soloLocal: true,
    run: async (orden) => {
      const q = orden.replace(/.*\b(pon|play|m[uú]sica|music|spotify)\b/i, '').trim();
      const url = `https://open.spotify.com/search/${encodeURIComponent(q || 'top hits')}`;
      if (!deps.spotify) {
        return panel(
          'musica',
          'Música',
          [
            'Spotify no está conectado en este Orbit. Conéctalo con /spotify conectar; mientras, el enlace busca en Spotify.',
          ],
          url,
        );
      }
      // Solo lectura: qué suena. «Pon X» no se ejecuta desde Orbit: controlar
      // la reproducción es escritura y pasa por la Gate del daemon.
      const estado = await spotifyDo(deps.spotify, { action: 'estado' });
      const lineas = [estado];
      if (q) {
        lineas.push(
          `Para poner «${lineaLimpia(q)}» pídeselo a Asistenta por chat o voz (pasa por su Gate); el enlace lo busca en Spotify.`,
        );
      }
      return panel('musica', 'Música', lineas, url);
    },
  };
}

/**
 * Herramientas con conectores reales. Tareas viene del panel (recuentos);
 * resultados sigue sin fuente y lo dice. Todas `soloLocal`: la página se
 * sirve con CSP local y sin scripts de terceros.
 */
export function orbitToolsConectores(deps: OrbitConectoresDeps): OrbitTool[] {
  const porDefecto = new Map(orbitToolsPorDefecto().map((t) => [t.intent, t]));
  const tareas: OrbitTool = deps.tareas ?? {
    intent: 'tareas',
    soloLocal: true,
    run: async () =>
      panel('tareas', 'Tareas abiertas', [
        'Tareas no disponibles: el panel local no está en marcha o su token no coincide. Arranca Asistenta y vuelve a abrir Orbit.',
      ]),
  };
  const resultados = porDefecto.get('resultados') as OrbitTool;
  return [
    tareas,
    toolCorreo(deps),
    toolCalendario(deps),
    { ...resultados, soloLocal: true },
    toolMusica(deps),
  ];
}
