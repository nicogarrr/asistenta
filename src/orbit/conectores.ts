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
import { leerPrsAbiertas } from '../conexiones/github.js';
import { type BuscarCorreo, leerCorreo } from '../conexiones/gmail.js';
import { buscarGmailOAuth } from '../conexiones/gmail-oauth.js';
import { leerCalendarioOAuth } from '../conexiones/oauth-marco.js';
import { GoogleAuth, GoogleNotConnectedError, type GoogleVault } from '../google/oauth.js';
import { type SpotifyDeps, spotifyDo } from '../spotify.js';
import { lineaLimpia } from '../tools/conexiones-leer.js';
import { filtrarArchivos, filtrarImagenes, type OrbitAsistenteBridge } from './asistente.js';
import type { OrbitPanel, OrbitTool } from './core.js';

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
  leerPrs?: typeof leerPrsAbiertas;
  asistente?: OrbitAsistenteBridge;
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

const FORMATO_CORREO = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' });
const ENLACE_GMAIL = 'https://mail.google.com/mail/';

function panelCorreo(
  correos: { de: string; asunto: string; fecha: string | null; leido: boolean }[],
  sinLeer: boolean,
): OrbitPanel {
  if (correos.length === 0)
    return panel(
      'correo',
      'Correo',
      [sinLeer ? 'No tienes correos sin leer.' : 'Tu bandeja está vacía.'],
      ENLACE_GMAIL,
    );
  const filas = correos.slice(0, MAX_LINEAS - 1).map((c) => {
    // Muestra un nombre, no una dirección completa en una interfaz que puede estar a la vista.
    const remitente = lineaLimpia(c.de)
      .replace(/<[^<>]*>/g, ' ')
      .replace(/([a-z0-9._%+-]+)@[a-z0-9.-]+/gi, '$1')
      .replace(/^[\s"]+|[\s"]+$/g, '')
      .slice(0, 100);
    const fecha = c.fecha ? Date.parse(c.fecha) : Number.NaN;
    return {
      remitente: remitente || 'Remitente',
      asunto: lineaLimpia(c.asunto).slice(0, 300) || 'Sin asunto',
      fecha: Number.isFinite(fecha) ? FORMATO_CORREO.format(fecha) : null,
      leido: c.leido,
    };
  });
  const singular = filas.length === 1;
  return {
    ...panel(
      'correo',
      'Correo',
      [
        `${filas.length} ${singular ? 'correo' : 'correos'} ${sinLeer ? 'sin leer' : singular ? 'reciente' : 'recientes'}`,
        ...filas.map((f) => `${f.asunto} · ${f.remitente}`),
      ],
      ENLACE_GMAIL,
    ),
    correo: filas,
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
          return panelCorreo(correos, sinLeer);
        }
        if (deps.googleVault && (deps.env ?? process.env).PA_CONECTORES_OAUTH === '1') {
          const correos = await buscarGmailOAuth(
            { vault: deps.googleVault, fetch: deps.fetchFn, now: deps.now, env: deps.env },
            { sinLeer, limite: MAX_LINEAS - 1 },
          );
          // Sin extracto: Orbit muestra cabeceras, no contenido.
          return panelCorreo(correos, sinLeer);
        }
      } catch (e) {
        return panel('correo', 'Correo', [motivo(e)]);
      }
      return panel('correo', 'Correo', [
        'No hay correo conectado. Abre «Conectar cuentas → Gmail» para ver cómo autorizar la lectura.',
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

function toolGithub(deps: OrbitConectoresDeps): OrbitTool {
  const leerPrs = deps.leerPrs ?? leerPrsAbiertas;
  return {
    intent: 'github',
    soloLocal: true,
    run: async () => {
      const ficha = deps.registro
        .listar()
        .find((f) => f.conector === 'github' && f.estado === 'conectada');
      if (!ficha || ficha.recursos.length === 0) {
        return panel('github', 'GitHub', [
          'No hay GitHub conectado. Usa /conexiones → Conectar una app → GitHub o «pa conexiones conectar github dueño/repo».',
        ]);
      }
      const lineas: string[] = [];
      for (const repo of ficha.recursos.slice(0, 3)) {
        try {
          const prs = await leerPrs(deps.registro, ficha.id, repo, { fetch: deps.fetchFn });
          for (const pr of prs) {
            const borrador = pr.borrador ? ' [borrador]' : '';
            lineas.push(`#${pr.numero} ${pr.titulo}${borrador} (${repo})`);
            if (lineas.length >= MAX_LINEAS) break;
          }
        } catch (e) {
          lineas.push(`${repo}: ${motivo(e)}`);
        }
        if (lineas.length >= MAX_LINEAS) break;
      }
      if (lineas.length === 0) {
        lineas.push('No hay PRs abiertas en los repositorios conectados.');
      }
      return panel('github', 'GitHub', lineas);
    },
  };
}

/** Herramienta de resultados respaldada por Asistenta (o mensaje honesto si no está conectada). */
export function orbitToolResultados(asistente?: OrbitAsistenteBridge): OrbitTool {
  if (!asistente) {
    return {
      intent: 'resultados',
      soloLocal: true,
      run: async () =>
        panel('resultados', 'Resultados', ['Sin fuente de resultados conectada todavía.']),
    };
  }
  return {
    intent: 'resultados',
    soloLocal: true,
    run: async (orden, signal) => {
      const r = await asistente.chat(orden, signal);
      if (!r.ok) {
        return {
          ...panel('resultados', 'Resultados', [motivo(new Error(r.error))]),
          fuente: 'asistente',
        };
      }
      const rawLineas = r.text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const imagenes = filtrarImagenes(r.images);
      const archivos = filtrarArchivos(r.files);
      return {
        ...panel(
          'resultados',
          'Resultados',
          rawLineas.length > 0 ? rawLineas : ['Sin datos de resultados.'],
        ),
        fuente: 'asistente',
        ...(imagenes ? { imagenes } : {}),
        ...(archivos ? { archivos } : {}),
      };
    },
  };
}

function toolResultados(deps: OrbitConectoresDeps): OrbitTool {
  return orbitToolResultados(deps.asistente);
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
 * GitHub lee PRs en solo lectura y resultados delega en Asistenta si está conectada.
 * Todas `soloLocal`: la página se sirve con CSP local y sin scripts de terceros.
 */
export function orbitToolsConectores(deps: OrbitConectoresDeps): OrbitTool[] {
  const tareas: OrbitTool = deps.tareas ?? {
    intent: 'tareas',
    soloLocal: true,
    run: async () =>
      panel('tareas', 'Tareas abiertas', [
        'Tareas no disponibles: el panel local no está en marcha o su token no coincide. Arranca Asistenta y vuelve a abrir Orbit.',
      ]),
  };
  return [
    tareas,
    toolCorreo(deps),
    toolCalendario(deps),
    toolGithub(deps),
    toolResultados(deps),
    toolMusica(deps),
  ];
}
