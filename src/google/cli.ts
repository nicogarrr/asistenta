/** Alta Google en el PC. Guardar un cliente de escritorio no da acceso a ninguna cuenta. */
import { readFile } from 'node:fs/promises';
import {
  CLI_GOOGLE,
  GOOGLE_KEYS,
  GoogleAuth,
  type GoogleDeps,
  googleLocalVault,
  guardarParGoogle,
  parseClientJson,
  startLoopbackFlow,
} from './oauth.js';

export interface GoogleCliDeps extends GoogleDeps {
  print: (line: string) => void;
  readText?: (file: string) => Promise<string>;
}

export const GOOGLE_CLI_HELP = [
  'Google en el PC (docs/google.md):',
  '  pa google importar <ruta del JSON>    guardar el cliente sin pedir permisos',
  '  pa google conectar calendario         leer el calendario (por defecto)',
  '  pa google conectar editar-calendario  crear, mover y borrar eventos con tu aprobación',
  '  pa google conectar contactos          buscar contactos',
  '  pa google conectar drive              buscar y leer archivos',
  '  pa google estado | pa google desconectar',
  'Para varias funciones, nómbralas juntas: pa google conectar calendario drive.',
  'Para Gmail: pa conexiones oauth conectar gmail (con PA_CONECTORES_OAUTH=1).',
].join('\n');

async function importarCliente(deps: GoogleCliDeps, file: string): Promise<void> {
  const leer = deps.readText ?? ((ruta: string) => readFile(ruta, 'utf8'));
  const texto = await leer(file).catch(() => {
    throw new Error('No he podido leer el JSON del cliente. Comprueba la ruta y los permisos.');
  });
  const { clientId, clientSecret } = parseClientJson(texto);
  const { vault } = deps;
  if (
    (await vault.get(GOOGLE_KEYS.clientId)) === clientId &&
    (await vault.get(GOOGLE_KEYS.clientSecret)) === clientSecret
  )
    return;
  if (await vault.get(GOOGLE_KEYS.refreshToken)) {
    throw new Error(
      'Ya hay una cuenta vinculada a otro cliente. No he cambiado el cliente ni sus permisos. Compruébalo con «pa google estado».',
    );
  }
  await guardarParGoogle(vault, {
    [GOOGLE_KEYS.clientId]: clientId,
    [GOOGLE_KEYS.clientSecret]: clientSecret,
  });
}

function descripcion(scopes: string[]): string {
  return Object.values(CLI_GOOGLE)
    .filter((permiso) => scopes.includes(permiso.scope))
    .map((permiso) => permiso.nombre)
    .join(', ');
}

type Orden =
  | { accion: 'estado' }
  | { accion: 'desconectar' }
  | { accion: 'importar'; file: string }
  | { accion: 'conectar'; scopes: string[]; file?: string };

function interpretar([sub, ...rest]: string[]): Orden | undefined {
  if (sub === 'estado' || sub === 'desconectar') return rest.length ? undefined : { accion: sub };
  // Solo rutas locales: no abrir URL ni recursos UNC al importar en Windows.
  const [ruta] = rest;
  const file =
    rest.length === 1 && ruta?.trim() && !/^(?:-|[\\/]{2}|[a-z][\w+.-]*:\/\/)/i.test(ruta)
      ? ruta
      : undefined;
  if (sub === 'importar') return file ? { accion: sub, file } : undefined;
  if (sub !== 'conectar') return;
  // El formato anterior «conectar [cliente.json]» ahora solo lee el calendario.
  if (!rest.length || (file && /\.json$/i.test(file))) {
    return { accion: sub, file, scopes: [CLI_GOOGLE.calendario.scope] };
  }
  const scopes = new Set<string>();
  for (const id of rest) {
    if (id === 'gmail' || !Object.hasOwn(CLI_GOOGLE, id)) return;
    scopes.add(CLI_GOOGLE[id as keyof typeof CLI_GOOGLE].scope);
  }
  if (scopes.size !== rest.length) return;
  return { accion: sub, scopes: [...scopes] };
}

export async function googleCommand(args: string[], given?: GoogleCliDeps): Promise<number> {
  const orden = interpretar(args);
  if (!orden) {
    (given?.print ?? ((l: string) => process.stderr.write(`${l}\n`)))(GOOGLE_CLI_HELP);
    return 2;
  }
  const deps = given ?? {
    vault: await googleLocalVault(),
    print: (line: string) => console.log(line),
  };
  const auth = new GoogleAuth(deps);
  try {
    if (orden.accion === 'estado') {
      if (!(await auth.connected())) {
        deps.print(
          'Tu cuenta de Google no está conectada. Elige la función, por ejemplo «pa google conectar calendario» (docs/google.md).',
        );
        return 1;
      }
      await auth.accessToken();
      const lista = descripcion(await auth.scopes());
      deps.print(
        lista
          ? `Google: permisos registrados para ${lista}. No he comprobado la lectura de datos.`
          : 'No encuentro permisos reconocidos. Comprueba la conexión en docs/google.md.',
      );
      return lista ? 0 : 1;
    }
    if (orden.accion === 'desconectar') {
      const was = await auth.disconnect();
      deps.print(
        was
          ? 'He solicitado la retirada del permiso a Google y lo he borrado de la bóveda.'
          : 'Google no estaba conectado.',
      );
      return 0;
    }
    if (orden.file) await importarCliente(deps, orden.file);
    if (orden.accion === 'importar') {
      deps.print(
        'Cliente de escritorio guardado sin pedir permisos. Elige qué conectar: por ejemplo, «pa google conectar calendario» o «pa google conectar drive».',
      );
      return 0;
    }
    const { scopes } = orden;
    const flow = await startLoopbackFlow(deps, { scopes });
    deps.print(
      `Abre este enlace en el navegador de este PC. Permisos solicitados: ${descripcion(scopes)}.`,
    );
    deps.print(flow.url);
    const { scopes: concedidos } = await flow.done;
    deps.print(
      `Permisos registrados: ${descripcion(concedidos)}. No he comprobado la lectura de datos.`,
    );
    return 0;
  } catch (err) {
    deps.print(
      err instanceof Error && err.message ? err.message : 'No he podido conectar con Google.',
    );
    return 1;
  }
}
