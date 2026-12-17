import { type OrbitServer, startOrbitServer } from './server.js';

export const ORBIT_USAGE =
  'pa orbit [--puerto N]   interfaz espacial tipo Jarvis: webcam, voz, gestos de mano y paneles flotantes (solo en este PC)';

export interface OrbitDeps {
  start?: typeof startOrbitServer;
  print?: (line: string) => void;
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
    server = await (deps.start ?? startOrbitServer)({ port });
    print('Orbit listo. Abre en el navegador de este PC:');
    print(`  http://127.0.0.1:${server.port}/?t=${server.token}`);
    print('Permite la cámara, di «tareas, correo, resultados y música»,');
    print('haz pinza para clicar y un barrido de mano para cerrar todo. Ctrl+C para parar.');
    print('La imagen de la webcam no sale de este equipo.');
    await (deps.waitStop ?? defaultWait)();
    return 0;
  } catch (err) {
    print(err instanceof Error ? err.message : String(err));
    return 1;
  } finally {
    await server?.close();
  }
}
