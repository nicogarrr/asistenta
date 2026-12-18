import { join } from 'node:path';
import { puenteActivo } from '../movil/puente.js';
import { paths } from '../paths.js';
import { crearPuenteAsistente } from './asistente.js';
import { orbitConectoresActivos } from './conectores.js';
import { orbitToolsPorDefecto } from './core.js';
import { type OrbitServer, startOrbitServer } from './server.js';
import { crearPuenteStardive, orbitToolMovil } from './stardive.js';
import { orbitVozLiveActivo } from './voz-live.js';

export const ORBIT_USAGE =
  'pa orbit [--puerto N] [--asistente] [--sin-asistente] [--tareas] [--conectores] [--voz-live] [--abrir]   interfaz espacial tipo Jarvis: webcam, voz, gestos de mano, Asistenta real y paneles flotantes (solo en este PC; --conectores lee tareas/correo/calendario/Spotify en solo lectura, --voz-live habla por /api/voz/live del panel, --abrir abre su página en el navegador)';

export interface OrbitDeps {
  env?: NodeJS.ProcessEnv;
  stateDir?: string;
  start?: typeof startOrbitServer;
  print?: (line: string) => void;
  /** Abre la dirección de Orbit en el navegador (--abrir); false si no se pudo. */
  open?: (url: string) => Promise<boolean>;
  waitStop?: () => Promise<void>;
}

const defaultWait = (): Promise<void> =>
  new Promise((resolve) => {
    process.once('SIGINT', () => resolve());
    process.once('SIGTERM', () => resolve());
  });

/** `pa orbit`: arranca la interfaz espacial en loopback con token. */
export async function orbitCommand(args: string[], deps: OrbitDeps = {}): Promise<number> {
  const print = deps.print ?? ((l: string) => console.log(l));
  const env = deps.env ?? process.env;
  const stateDir = deps.stateDir ?? paths.state;
  let port = 8791;
  const pi = args.indexOf('--puerto');
  if (pi >= 0) {
    port = Number(args[pi + 1]);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      print('El puerto tiene que ser un número entre 1024 y 65535.');
      return 1;
    }
  }
  let server: OrbitServer | undefined;
  try {
    const conTareas = args.includes('--tareas');
    const conConectores = args.includes('--conectores') || orbitConectoresActivos(env);
    const conVozLive = args.includes('--voz-live') || orbitVozLiveActivo(env);
    const soloTareas =
      conTareas && !conConectores && !args.includes('--asistente') && !args.includes('--abrir');
    const config: Parameters<typeof startOrbitServer>[0] = { port };

    if (!args.includes('--sin-asistente') && !soloTareas) {
      const asistente = crearPuenteAsistente(env, stateDir, port);
      if (asistente) config.asistente = asistente;
    }
    if (!soloTareas) {
      const stardive = crearPuenteStardive(env);
      if (stardive) config.stardive = stardive;
    }

    if (conConectores) {
      // Conectores reales en solo lectura, tras flag: reutiliza el registro
      // de /conexiones, la bóveda y Spotify tal cual los usa el daemon.
      const [{ RegistroConexiones, vaultTokenStore }, persistencia, vault, conectores, tareas] =
        await Promise.all([
          import('../conexiones/ficha.js'),
          import('../conexiones/persistencia.js'),
          import('../vault.js'),
          import('./conectores.js'),
          import('./tareas.js'),
        ]);
      const registro = new RegistroConexiones({
        tokens: vaultTokenStore({
          vaultGet: vault.vaultGet,
          vaultSet: vault.vaultSet,
          vaultDelete: vault.vaultDelete,
        }),
        persistencia: persistencia.persistenciaEnFichero(join(stateDir, 'conexiones.json')),
        persistenciaUsos: persistencia.persistenciaUsosEnFichero(
          join(stateDir, 'conexiones-usos.json'),
        ),
      });
      const googleVault = await (await import('../google/oauth.js'))
        .googleLocalVault()
        .catch(() => undefined);
      const toolsConectores = conectores.orbitToolsConectores({
        registro,
        env,
        tareas: tareas.orbitToolTareas(env, stateDir, port),
        ...(config.asistente ? { asistente: config.asistente } : {}),
        ...(googleVault ? { googleVault } : {}),
        spotify: {
          env,
          vault: {
            get: vault.vaultGet,
            set: vault.vaultSet,
            delete: vault.vaultDelete,
          },
        },
      });
      config.conectoresActivos = true;
      config.tools =
        config.stardive || puenteActivo(env)
          ? [...toolsConectores, orbitToolMovil(env)]
          : toolsConectores;
    } else if (conTareas) {
      const { orbitConTareas } = await import('./tareas.js');
      const tools = orbitConTareas(env, stateDir, port);
      if (!tools) {
        print('Para --tareas necesitas el panel local con su token y un puerto distinto de Orbit.');
        return 1;
      }
      const conMovil =
        !soloTareas && puenteActivo(env)
          ? tools.map((t) => (t.intent === 'movil' ? orbitToolMovil(env) : t))
          : tools;
      if (!soloTareas && config.asistente) {
        const { orbitToolResultados } = await import('./conectores.js');
        const resultadosTool = orbitToolResultados(config.asistente);
        config.tools = conMovil.map((t) => (t.intent === 'resultados' ? resultadosTool : t));
      } else {
        config.tools = conMovil;
      }
    } else if ((!soloTareas && puenteActivo(env)) || config.asistente) {
      let tools = orbitToolsPorDefecto();
      if (!soloTareas && puenteActivo(env)) {
        tools = tools.map((t) => (t.intent === 'movil' ? orbitToolMovil(env) : t));
      }
      if (config.asistente) {
        const { orbitToolResultados } = await import('./conectores.js');
        const resultadosTool = orbitToolResultados(config.asistente);
        tools = tools.map((t) => (t.intent === 'resultados' ? resultadosTool : t));
      }
      config.tools = tools;
    }

    const autoVozLive = !soloTareas && env.PA_VOZ_LIVE === '1';
    if (conVozLive || autoVozLive) {
      // El puente pide sesiones al panel con su token (solo servidor a
      // servidor): si el panel no está configurado, Hablar sigue con el
      // dictado del navegador y se dice por qué cuando se pidió explícitamente.
      const [{ panelStartPlan }, { readPanelToken }] = await Promise.all([
        import('../panel-doctor.js'),
        import('../panel-token.js'),
      ]);
      const panel = panelStartPlan(env, () => readPanelToken(stateDir));
      if (panel.kind === 'start' && panel.port !== port) {
        config.vozLive = { port: panel.port, token: panel.token };
      } else if (conVozLive) {
        print(
          'Voz en vivo no disponible: necesitas el panel local en marcha (con PA_VOZ_LIVE=1) y un puerto distinto de Orbit. Hablar usará el dictado del navegador.',
        );
      }
    }

    server = await (deps.start ?? startOrbitServer)(config);
    const direccion = `http://127.0.0.1:${server.port}/?t=${server.token}`;
    print('Orbit listo. Abre en el navegador de este PC:');
    print(`  ${direccion}`);
    if (args.includes('--abrir')) {
      // Lo usa «Abrir Orbit» de la bandeja de Windows: Orbit no tiene una
      // dirección fija (token por arranque), así que se abre a sí mismo en el
      // navegador en vez de que la bandeja lea o pase el token.
      const open = deps.open ?? (await import('../panel-abrir.js')).openInBrowser;
      if (!(await open(direccion)))
        print('No he podido abrir el navegador: abre la dirección de arriba a mano.');
    }

    const subsistemas: string[] = [];
    if (config.asistente) subsistemas.push('Asistenta real');
    if (config.conectoresActivos) subsistemas.push('Conectores');
    if (config.vozLive) subsistemas.push('Voz en vivo');
    if (config.stardive) subsistemas.push('Stardive');
    if (subsistemas.length > 0) {
      print(`Subsistemas conectados: ${subsistemas.join(', ')}.`);
    }

    if (conConectores) {
      print(
        'Di o escribe «tareas, correo, calendario y música»: solo lectura, con tus cuentas conectadas.',
      );
    } else if (conTareas) {
      print('Escribe «tareas» para consultar los recuentos.');
    } else {
      print(
        'Di o escribe «tareas, correo, calendario y música» o pregunta cualquier cosa a Asistenta.',
      );
    }
    print(
      config.vozLive
        ? 'Hablar usa la voz en vivo del panel (/api/voz/live). Con cámara: pinza para clicar y barrido para cerrar todo. Ctrl+C para parar.'
        : 'Con cámara y gestos locales: pinza para clicar y barrido para cerrar todo. Ctrl+C para parar.',
    );
    await (deps.waitStop ?? defaultWait)();
    return 0;
  } catch (err) {
    print(err instanceof Error ? err.message : String(err));
    return 1;
  } finally {
    await server?.close();
  }
}
