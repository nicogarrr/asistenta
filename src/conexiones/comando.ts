/**
 * `pa conexiones` y `pa conexiones conectar github <dueño/repo…> [--si]`.
 * El token NUNCA va en los argumentos ni en el chat: se lee sin eco (terminal) o por pipe.
 * Sin terminal y sin --si no hay forma de confirmar, así que se cancela sin guardar nada.
 */

import type { GoogleVault } from '../google/oauth.js';
import { conectarGithub, conectarGmail, conectarMensajeria } from './conectar.js';
import { diagnosticarConexiones, textoDiagnostico } from './diagnostico.js';
import { ConexionDenegada, type RegistroConexiones } from './ficha.js';
import { buscarGmailOAuth, textoCorreosOAuth } from './gmail-oauth.js';
import {
  buscarDriveOAuth,
  CATALOGO_OAUTH,
  type ConectorId,
  conectoresEncendidos,
  descriptor,
  exigirEncendidos,
  exigirSoloLectura,
  leerCalendarioOAuth,
  leerDriveOAuth,
  scopesConsentimiento,
  textoEstadoConectores,
} from './oauth-marco.js';
import { vistaConexiones, vistaHistorial } from './panel.js';

export const USO_CONEXIONES =
  'Uso: pa conexiones                               ver las cuentas conectadas\n' +
  '     pa conexiones historial                     los últimos usos de tus cuentas\n' +
  '     pa conexiones diagnostico                   semáforo y único paso siguiente por cuenta (sin red ni secretos)\n' +
  '     pa conexiones desconectar <id> [--si]        revoca esa ficha y borra su token local\n' +
  '     pa conexiones conectar github dueño/repo…   conectar GitHub (solo lectura, solo esos repos)\n' +
  '     pa conexiones conectar gmail tu@gmail.com   conectar Gmail (solo lectura, solo bajo petición; contraseña de aplicación)\n' +
  '     pa conexiones conectar mensajeria           conectar un bot de Telegram dedicado (solo canal/chat/fecha; tras PA_CONECTORES_REALES=1)\n' +
  '     pa conexiones oauth                         estado de los conectores OAuth readonly (tras PA_CONECTORES_OAUTH=1, apagado por defecto)\n' +
  '     pa conexiones oauth conectar gmail|calendario|drive   solo lectura; para conservar varias, nómbralas juntas\n' +
  '     pa conexiones oauth gmail [texto]           buscar en Gmail por API (remitente/asunto/extracto; nunca el cuerpo)\n' +
  '     pa conexiones oauth calendario [texto]      próximos eventos de Google Calendar (solo lectura)\n' +
  '     pa conexiones oauth drive <texto>           buscar archivos en Google Drive (solo lectura)\n' +
  '     pa conexiones oauth drive leer <id>         leer un archivo de Drive por su id (solo lectura)\n' +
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
  /** Solo para pruebas: sustituye la lectura IMAP de Gmail. */
  buscarCorreo?: import('./gmail.js').BuscarCorreo;
  /** Marco OAuth readonly: entorno (flag) y bóveda. Sin inyectar, la bóveda real se carga al usarlo. */
  env?: NodeJS.ProcessEnv;
  vault?: GoogleVault;
  /** Solo para pruebas: sustituye el flujo loopback de consentimiento. */
  flujoOAuth?: (scopes: string[]) => Promise<{ url: string; done: Promise<{ scopes: string[] }> }>;
}

const IDS_OAUTH: readonly string[] = CATALOGO_OAUTH.map((c) => c.id);

/**
 * `pa conexiones oauth …`: estado sin secretos, consentimiento explícito por
 * conector y lecturas Gmail/Calendar/Drive por API. Todo tras
 * PA_CONECTORES_OAUTH=1: con el flag apagado, `conectar` y las lecturas se
 * niegan sin tocar red ni bóveda; `oauth` a secas
 * solo explica el estado (apagado) y qué habría que autorizar.
 */
async function comandoOauth(args: readonly string[], d: ComandoDeps): Promise<number> {
  const env = d.env ?? process.env;
  const vault =
    d.vault ??
    (conectoresEncendidos(env)
      ? await (await import('../google/oauth.js')).googleLocalVault()
      : // Apagado: ni se abre la bóveda real; el estado no necesita valores.
        { get: async () => undefined, set: async () => {}, delete: async () => false });
  const deps = { vault, fetch: d.fetch, env };
  try {
    if (args.length === 0 || (args.length === 1 && args[0] === 'estado')) {
      d.out(`${await textoEstadoConectores(deps)}\n`);
      return 0;
    }
    const ids = args.slice(1);
    if (
      args[0] === 'conectar' &&
      ids.length &&
      ids.every((id): id is ConectorId => IDS_OAUTH.includes(id)) &&
      ids.length === new Set(ids).size &&
      (ids.length === 1 || !ids.includes('mensajeria'))
    ) {
      exigirEncendidos(env);
      if (ids[0] === 'mensajeria') {
        const id = ids[0];
        d.out(`${descriptor(id).lee}\n`);
        for (const paso of descriptor(id).autorizacion) d.out(`- ${paso}\n`);
        d.out(
          'Comando exacto en el PC: pa conexiones conectar mensajeria (token del bot dedicado sin eco; exige PA_CONECTORES_REALES=1).\n',
        );
        return 0;
      }
      const scopes = ids.flatMap(scopesConsentimiento);
      exigirSoloLectura({ metodo: 'GET', scopes });
      const flujo = d.flujoOAuth
        ? await d.flujoOAuth(scopes)
        : await (await import('../google/oauth.js')).startLoopbackFlow(deps, {
            scopes,
            marco: true,
          });
      const nombres = ids.map((id) => descriptor(id).nombre).join(', ');
      const casillas = ids.length === 1 ? 'la casilla' : 'las casillas';
      d.out(
        `Abre este enlace en el navegador de este mismo PC y acepta SOLO ${casillas} de ${nombres} (scope ${scopes.join(' ')}):\n`,
      );
      d.out(`${flujo.url}\n`);
      const { scopes: concedidos } = await flujo.done;
      // Una respuesta válida de Google puede incluir solo permisos anteriores.
      // No confirmar la ficha pedida si no se ha concedido su permiso de lectura.
      if (!scopes.every((s) => concedidos.includes(s))) {
        d.err(
          `Google no concedió el permiso de lectura solicitado. Repite «pa conexiones oauth conectar ${ids.join(' ')}» y acepta solo lo que has elegido.\n`,
        );
        return 1;
      }
      // Ficha vinculada: el diagnóstico y la búsqueda unificada ven la cuenta
      // sin duplicar el token (el refresh vive solo en la bóveda Google).
      for (const id of ids) {
        const previa = d.registro
          .listar()
          .find(
            (f) => f.conector === id && f.vinculada === 'google_oauth' && f.estado !== 'revocada',
          );
        if (previa?.estado === 'pendiente' || previa?.estado === 'caducada') {
          if (previa.estado === 'caducada') {
            const nueva = d.registro.crear(id, 'Google (OAuth solo lectura)');
            d.registro.confirmarVinculada(nueva.id);
          } else {
            d.registro.confirmarVinculada(previa.id);
          }
        } else if (!previa) {
          const nueva = d.registro.crear(id, 'Google (OAuth solo lectura)');
          d.registro.confirmarVinculada(nueva.id);
        }
      }
      d.out(`Permiso de lectura registrado: ${nombres}. Compruébalo con «pa conexiones oauth».\n`);
      return 0;
    }
    if (args[0] === 'gmail') {
      const texto = args.slice(1).join(' ').trim();
      const correos = await buscarGmailOAuth(deps, texto ? { asunto: texto } : {});
      d.out(`${textoCorreosOAuth(correos)}\n`);
      return 0;
    }
    if (args[0] === 'calendario') {
      const texto = args.slice(1).join(' ').trim();
      d.out(`${await leerCalendarioOAuth(deps, texto || undefined)}\n`);
      return 0;
    }
    if (args[0] === 'drive') {
      if (args[1] === 'leer' && args.length === 3 && args[2]) {
        d.out(`${await leerDriveOAuth(deps, args[2])}\n`);
        return 0;
      }
      const texto = args.slice(1).join(' ').trim();
      if (!texto || args[1] === 'leer') {
        d.err(`${USO_CONEXIONES}\n`);
        return 2;
      }
      d.out(`${await buscarDriveOAuth(deps, texto)}\n`);
      return 0;
    }
    d.err(`${USO_CONEXIONES}\n`);
    return 2;
  } catch (e) {
    d.err(`${e instanceof Error ? e.message : 'Error en los conectores OAuth.'}\n`);
    return 1;
  }
}

export async function comandoConexiones(args: readonly string[], d: ComandoDeps): Promise<number> {
  if (args.length === 0 || (args.length === 1 && args[0] === 'listar')) {
    d.out(`${vistaConexiones(d.registro, undefined, d.env).text}\n`);
    return 0;
  }
  if (args.length === 1 && args[0] === 'historial') {
    d.out(`${vistaHistorial(d.registro).text}\n`);
    return 0;
  }
  if (args.length === 1 && args[0] === 'diagnostico') {
    d.out(`${textoDiagnostico(diagnosticarConexiones(d.registro, d.env ?? process.env))}\n`);
    return 0;
  }
  if (args[0] === 'desconectar') {
    const id = (args[1] ?? '').trim();
    const si = args.includes('--si');
    const ficha = id ? d.registro.ver(id) : undefined;
    if (!ficha || args.length > 3 || (args.length === 3 && !si)) {
      d.err(
        ficha
          ? `${USO_CONEXIONES}\n`
          : 'No existe esa conexión: mira los id con «pa conexiones».\n',
      );
      return 2;
    }
    const texto = ficha.vinculada
      ? `Se revocará la ficha local de ${ficha.conector}, no el permiso en Google. ¿Seguro?`
      : `Desconectar ${ficha.conector} (${ficha.cuenta || ficha.id}): se revoca la ficha y se borra su token local. ¿Seguro?`;
    let confirmado = false;
    if (si) {
      d.out(`${texto} (confirmado con --si)\n`);
      confirmado = true;
    } else if (d.preguntar) {
      confirmado = await d.preguntar(texto);
    } else {
      d.err('No hay terminal para confirmar: repite con --si si estás de acuerdo.\n');
    }
    if (!confirmado) {
      d.out('Cancelado: no se ha desconectado nada.\n');
      return 1;
    }
    const r = await d.registro.revocar(id);
    if (ficha.vinculada) {
      d.out(
        'Ficha local revocada. Para retirar el permiso compartido de Google: «pa google desconectar».\n',
      );
      if (!r.tokenBorrado) d.out('Borrado local sin confirmar. Reintenta el mismo comando.\n');
    } else {
      d.out(
        `Desconectada: ficha revocada, token local ${r.tokenBorrado ? 'borrado' : 'SIN borrar (reintenta el mismo comando)'}, ` +
          `proveedor: ${r.proveedor}.\n`,
      );
    }
    return r.tokenBorrado ? 0 : 1;
  }
  if (args[0] === 'oauth') {
    return comandoOauth(args.slice(1), d);
  }
  if (
    args[0] !== 'conectar' ||
    (args[1] !== 'github' && args[1] !== 'gmail' && args[1] !== 'mensajeria')
  ) {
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
  const comun = {
    registro: d.registro,
    leerToken: d.leerToken,
    decir: (t: string) => d.out(`${t}\n`),
    fetch: d.fetch,
    confirmar: async (texto: string) => {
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
  };
  try {
    if (args[1] === 'mensajeria' && repos.length !== 0) {
      d.err(`${USO_CONEXIONES}\n`);
      return 2;
    }
    if (args[1] === 'gmail' && repos.length !== 1) {
      d.err(`${USO_CONEXIONES}\n`);
      return 2;
    }
    const r =
      args[1] === 'gmail'
        ? await conectarGmail(repos[0] ?? '', { ...comun, buscar: d.buscarCorreo })
        : args[1] === 'mensajeria'
          ? await conectarMensajeria({ ...comun, env: d.env })
          : await conectarGithub(repos, comun);
    return r.conectada ? 0 : 1;
  } catch (e) {
    d.err(
      `${e instanceof ConexionDenegada || e instanceof Error ? e.message : 'Error al conectar.'}\n`,
    );
    return 1;
  }
}
