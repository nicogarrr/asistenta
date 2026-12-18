import { type OrbitServer, startOrbitServer } from './server.js';

export const ORBIT_USAGE =
  'pa orbit [--puerto N] [--tareas] [--abrir]   interfaz espacial tipo Jarvis: webcam, voz, gestos de mano y paneles flotantes (solo en este PC; --abrir abre su página en el navegador)';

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
    const config: Parameters<typeof startOrbitServer>[0] = { port };
    if (conTareas) {
      const { orbitConTareas } = await import('./tareas.js');
      const tools = orbitConTareas(deps.env ?? process.env, deps.stateDir, port);
      if (!tools) {
        print('Para --tareas necesitas el panel local con su token y un puerto distinto de Orbit.');
        return 1;
      }
      config.tools = tools;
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
    if (conTareas) {
      print(
        'Escribe «tareas» para consultar los recuentos. Los gestos por CDN están desactivados.',
      );
      print('El dictado puede usar un servicio del navegador. Ctrl+C para parar.');
    } else {
      print('Di o escribe «tareas, correo, resultados y música».');
      print(
        'Con cámara y gestos: pinza para clicar y barrido para cerrar todo. Ctrl+C para parar.',
      );
    }
    await (deps.waitStop ?? defaultWait)();
    return 0;
  } catch (err) {
    print(err instanceof Error ? err.message : String(err));
    return 1;
  } finally {
    await server?.close();
  }
}
