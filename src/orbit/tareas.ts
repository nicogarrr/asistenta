import { request } from '../node-http.js';
import { panelStartPlan } from '../panel-doctor.js';
import { readPanelToken } from '../panel-token.js';
import { paths } from '../paths.js';
import type { ResumenTareas } from '../webui/tareas.js';
import { type OrbitTool, orbitToolsPorDefecto } from './core.js';

const MAX_BYTES = 1024;

function valido(datos: unknown): datos is ResumenTareas {
  if (!datos || typeof datos !== 'object') return false;
  const { hoy, semana, anteriores, enCurso, esperanRespuesta } = datos as ResumenTareas;
  const numeros = [hoy, semana, anteriores, enCurso, esperanRespuesta];
  return (
    Object.keys(datos).length === numeros.length &&
    numeros.every((n) => Number.isSafeInteger(n) && n >= 0) &&
    Number.isSafeInteger(semana + anteriores) &&
    hoy <= semana &&
    enCurso <= semana + anteriores &&
    esperanRespuesta <= semana + anteriores
  );
}

// node:http con dirección literal y agente propio: no hay proxy de entorno ni
// seguimiento de Location. Ni la orden ni la identidad del navegador salen de Orbit.
async function leerResumen(
  port: number,
  token: string,
  sesion: AbortController,
  signal?: AbortSignal,
): Promise<ResumenTareas | null> {
  const tope = AbortSignal.timeout(1500);
  const corte = AbortSignal.any([sesion.signal, tope, ...(signal ? [signal] : [])]);
  const respuesta = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        method: 'GET',
        path: '/api/tareas?vista=resumen',
        agent: false,
        signal: corte,
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      },
      resolve,
    );
    req.once('error', reject);
    req.end();
  });
  const tipo = respuesta.headers['content-type']?.split(';')[0]?.trim();
  if (respuesta.statusCode !== 200 || tipo !== 'application/json') {
    respuesta.destroy();
    if (respuesta.statusCode === 401 || respuesta.statusCode === 403) sesion.abort();
    return null;
  }
  const trozos: Buffer[] = [];
  let recibidos = 0;
  for await (const trozo of respuesta) {
    recibidos += trozo.length;
    if (recibidos > MAX_BYTES) return null;
    trozos.push(trozo);
  }
  corte.throwIfAborted();
  const datos: unknown = JSON.parse(Buffer.concat(trozos).toString('utf8'));
  return valido(datos) ? datos : null;
}

/** Herramienta de tareas sola (la reutilizan --tareas y --conectores). */
export function orbitToolTareas(
  env: NodeJS.ProcessEnv,
  stateDir = paths.state,
  puertoOrbit?: number,
): OrbitTool | null {
  const configuracion = () => panelStartPlan(env, () => readPanelToken(stateDir));
  const panel = configuracion();
  if (panel.kind !== 'start' || panel.port === puertoOrbit) return null;
  const sesion = new AbortController();
  // Si el token guardado cambia o desaparece, tampoco se reutiliza el anterior
  // aunque el daemon siga activo. Una sesión revocada no se renueva en silencio.
  const vigente = (): boolean => {
    if (sesion.signal.aborted) return false;
    const c = configuracion();
    if (c.kind !== 'start' || c.port !== panel.port || c.token !== panel.token) sesion.abort();
    return !sesion.signal.aborted;
  };
  const tareas: OrbitTool = {
    intent: 'tareas',
    soloLocal: true,
    run: async (_orden, signal) => {
      // Una revocación, un panel antiguo o sin conexión no equivalen a «cero».
      const r = vigente()
        ? await leerResumen(panel.port, panel.token, sesion, signal).catch(() => null)
        : null;
      return {
        id: 'tareas',
        intent: 'tareas',
        titulo: 'Tareas abiertas',
        // Solo la primera línea se pronuncia; las demás solo llevan enteros.
        lineas:
          r && vigente()
            ? [
                'Panel: tus chats privados y tareas locales.',
                `Hoy: ${r.hoy}`,
                `Esta semana: ${r.semana} (incluye hoy)`,
                `Semanas anteriores: ${r.anteriores}`,
                `En curso: ${r.enCurso}`,
                `Esperan tu respuesta: ${r.esperanRespuesta}`,
              ]
            : ['Tareas no disponibles. Revisa el panel local y vuelve a abrir Orbit.'],
      };
    },
  };
  return tareas;
}

/** Solo se crea con --tareas. Credencial fija por sesión: no sigue una rotación. */
export function orbitConTareas(
  env: NodeJS.ProcessEnv,
  stateDir = paths.state,
  puertoOrbit?: number,
): OrbitTool[] | null {
  const tareas = orbitToolTareas(env, stateDir, puertoOrbit);
  if (!tareas) return null;
  return orbitToolsPorDefecto().map((t) => (t.intent === 'tareas' ? tareas : t));
}
