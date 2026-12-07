/**
 * `pa conexiones` y `pa conexiones conectar github <dueño/repo…> [--si]`.
 * El token NUNCA va en los argumentos ni en el chat: se lee sin eco (terminal) o por pipe.
 * Sin terminal y sin --si no hay forma de confirmar, así que se cancela sin guardar nada.
 */

import { conectarGithub } from './conectar.js';
import { ConexionDenegada, type RegistroConexiones } from './ficha.js';
import { vistaConexiones, vistaHistorial } from './panel.js';

export const USO_CONEXIONES =
  'Uso: pa conexiones                               ver las cuentas conectadas\n' +
  '     pa conexiones historial                     los últimos usos de tus cuentas\n' +
  '     pa conexiones conectar github dueño/repo…   conectar GitHub (solo lectura, solo esos repos)\n' +
  '     El token se pide sin que se vea (o por pipe: echo $TOKEN | pa conexiones conectar github dueño/repo --si).\n' +
  '     No lo pegues en el chat ni lo pongas como argumento.';

export interface ComandoDeps {
  registro: RegistroConexiones;
  leerToken: () => Promise<string>;
  /** Pregunta sí/no en la terminal; null si no hay terminal. */
  preguntar: ((texto: string) => Promise<boolean>) | null;
  out: (texto: string) => void;
  err: (texto: string) => void;
  fetch?: typeof fetch;
}

export async function comandoConexiones(args: readonly string[], d: ComandoDeps): Promise<number> {
  if (args.length === 0 || (args.length === 1 && args[0] === 'listar')) {
    d.out(`${vistaConexiones(d.registro).text}\n`);
    return 0;
  }
  if (args.length === 1 && args[0] === 'historial') {
    d.out(`${vistaHistorial(d.registro).text}\n`);
    return 0;
  }
  if (args[0] !== 'conectar' || args[1] !== 'github') {
    d.err(`${USO_CONEXIONES}\n`);
    return 2;
  }
  const resto = args.slice(2);
  const si = resto.includes('--si');
  const repos = resto.filter((a) => a !== '--si');
  if (repos.some((r) => r.startsWith('-'))) {
    d.err(`${USO_CONEXIONES}\n`);
    return 2;
  }
  try {
    const r = await conectarGithub(repos, {
      registro: d.registro,
      leerToken: d.leerToken,
      decir: (t) => d.out(`${t}\n`),
      fetch: d.fetch,
      confirmar: async (texto) => {
        if (si) {
          d.out(`${texto} (confirmado con --si)\n`);
          return true;
        }
        if (!d.preguntar) {
          d.err('No hay terminal para confirmar: repite con --si si estás de acuerdo.\n');
          return false;
        }
        return d.preguntar(texto);
      },
    });
    return r.conectada ? 0 : 1;
  } catch (e) {
    d.err(
      `${e instanceof ConexionDenegada || e instanceof Error ? e.message : 'Error al conectar.'}\n`,
    );
    return 1;
  }
}
