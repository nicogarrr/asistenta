/**
 * Prueba explícita de lectura desde /conexiones. Nunca la llama una vista pasiva.
 * Un toque, una ficha, un destino fijo. El panel solo recibe mensajes cerrados,
 * no respuestas del proveedor, títulos, identificadores externos ni errores crudos.
 */
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { GoogleAuth, type GoogleVault, googleFetch } from '../google/oauth.js';
import { paths } from '../paths.js';
import { portableSecretsFile, vaultBackend } from '../vault.js';
import { CALENDARIO_URL } from './calendario.js';
import { estadoFichaLocal } from './diagnostico.js';
import { DRIVE_URL } from './drive.js';
import { type Conector, ConexionDenegada, type Ficha, type RegistroConexiones } from './ficha.js';
import { GITHUB_API, repoValido } from './github.js';
import { type BuscarCorreo, buscarPorDefecto, leerCorreo } from './gmail.js';
import { probarBotTelegram } from './mensajeria.js';
import { exigirEncendidos, exigirSoloLectura, scopesConsentimiento } from './oauth-marco.js';

export interface PruebaDeps {
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  googleVault?: GoogleVault;
  buscarCorreo?: BuscarCorreo;
  revision?: () => string;
}

const GOOGLE = {
  gmail:
    'https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1&fields=resultSizeEstimate',
  calendario: `${CALENDARIO_URL}?maxResults=1&fields=kind`,
  drive: `${DRIVE_URL}?pageSize=1&fields=kind`,
};

async function bovedaGoogle(): Promise<GoogleVault> {
  const { vaultGet, vaultSet, vaultDelete } = await import('../vault.js');
  return { get: vaultGet, set: vaultSet, delete: vaultDelete };
}

export const MOTIVO_PRUEBA = 'Prueba de lectura solicitada en /conexiones';
const SIN_PERMISO = 'Falta el permiso de lectura de esta app. Revisa «Cómo reconectar» en el PC.';
const NO_DISPONIBLE =
  'Este botón ya no es válido. Vuelve a abrir la ficha y pulsa «Probar lectura».';
const SIN_PRUEBA = 'No he podido comprobar la lectura. Vuelve a intentarlo en unos minutos.';
// Solo un reto por panel, en memoria y breve: un callback viejo o repetido
// no puede iniciar otra prueba ni cambiar la app, la cuenta o los recursos.
interface Reto {
  nonce: string;
  vence: number;
  ficha: Ficha;
  revision: string;
}
const retos = new WeakMap<RegistroConexiones, Reto>();
const enCurso = new WeakMap<RegistroConexiones, Set<string>>();

// El cliente de Google puede cambiar sin cambiar el id de la ficha. Solo se
// consultan metadatos del fichero, nunca su contenido. Si se reescribe por
// otra app, se necesita un botón nuevo, no volver a autorizar la cuenta.
function revisionLocal(): string {
  const archivo = vaultBackend() === 'dpapi' ? paths.vault : portableSecretsFile();
  const st = statSync(archivo, { throwIfNoEntry: false, bigint: true });
  return st ? `${st.ino}:${st.ctimeNs}:${st.mtimeNs}` : 'sin-fichero';
}

export function prepararPrueba(
  registro: RegistroConexiones,
  ficha: Ficha,
  deps: PruebaDeps,
): string | undefined {
  retos.delete(registro);
  try {
    if (!admitePrueba(ficha, deps.env) || !registro.mismaFichaDeLectura(ficha)) return;
    const nonce = randomBytes(16).toString('hex');
    retos.set(registro, {
      nonce,
      ficha,
      vence: Date.now() + 120_000,
      revision: (deps.revision ?? revisionLocal)(),
    });
    return nonce;
  } catch {
    return;
  }
}

export function admitePrueba(f: Ficha, env?: NodeJS.ProcessEnv): boolean {
  const estado = estadoFichaLocal(f, env);
  return (
    (estado === 'conectada' || estado === 'sin_verificar') &&
    f.alcances.includes('leer') &&
    (f.conector !== 'github' || repoValido(f.recursos[0] ?? ''))
  );
}

export async function comprobarLectura(
  registro: RegistroConexiones,
  conector: Conector,
  nonce: string,
  deps: PruebaDeps = {},
): Promise<string> {
  const reto = retos.get(registro);
  if (!reto || reto.nonce !== nonce || reto.ficha.conector !== conector) return NO_DISPONIBLE;
  const { ficha } = reto;
  const { id, vinculada } = ficha;
  // Los tres conectores de Google comparten la renovación de credenciales.
  const clave = vinculada ?? id;
  const pendientes = enCurso.get(registro) ?? new Set<string>();
  if (pendientes.has(clave)) return 'Hay una comprobación en curso. Espera al resultado.';
  enCurso.set(registro, pendientes);
  pendientes.add(clave);
  const vigente = () => {
    try {
      return (
        Date.now() < reto.vence &&
        admitePrueba(ficha, deps.env) &&
        registro.mismaFichaDeLectura(ficha) &&
        (deps.revision ?? revisionLocal)() === reto.revision
      );
    } catch {
      return false;
    }
  };
  try {
    if (!vigente()) return NO_DISPONIBLE;
    if (conector === 'gmail' && !vinculada) {
      await leerCorreo(
        registro,
        id,
        {},
        {
          buscar: (cuenta, filtro, _limite, plazo) => {
            if (!vigente()) throw new Error();
            return (deps.buscarCorreo ?? buscarPorDefecto)(cuenta, filtro, 1, plazo, true);
          },
        },
      );
      return vigente()
        ? 'Lectura IMAP comprobada. No he leído el cuerpo de ningún correo.'
        : NO_DISPONIBLE;
    }
    const recurso = conector === 'github' ? ficha.recursos[0] : undefined;
    const resultado = await registro.conToken(
      id,
      {
        accion: 'leer',
        recurso,
        motivo: MOTIVO_PRUEBA,
        resolverVinculada: async () => {
          if (conector === 'github' || conector === 'mensajeria')
            throw new ConexionDenegada(NO_DISPONIBLE);
          exigirEncendidos(deps.env);
          const scopes = scopesConsentimiento(conector);
          exigirSoloLectura({ metodo: 'GET', scopes });
          const auth = new GoogleAuth({
            vault: deps.googleVault ?? (await bovedaGoogle()),
            fetch: async (url, init) => {
              if (!vigente()) throw new ConexionDenegada(NO_DISPONIBLE);
              return (deps.fetch ?? fetch)(url, { ...init, redirect: 'error' });
            },
          });
          const concedidos = await auth.scopes();
          if (!vigente()) throw new ConexionDenegada(NO_DISPONIBLE);
          if (!scopes.every((s) => concedidos.includes(s))) throw new ConexionDenegada(SIN_PERMISO);
          return auth.accessToken();
        },
      },
      async (token) => {
        if (!vigente()) return NO_DISPONIBLE;
        if (conector === 'mensajeria') {
          await probarBotTelegram(token, deps.fetch);
          return 'Telegram ha reconocido el bot. No he consultado mensajes.';
        }
        const init: RequestInit = {
          method: 'GET',
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json',
            'user-agent': 'asistenta',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        };
        const res =
          conector === 'github'
            ? await (deps.fetch ?? fetch)(
                `${GITHUB_API}/repos/${recurso}/pulls?state=open&per_page=1`,
                init,
              )
            : await googleFetch(deps, GOOGLE[conector], init);
        if (res.status !== 200) await res.body?.cancel().catch(() => undefined);
        if (res.status === 401 || res.status === 403)
          return 'El proveedor ha denegado la lectura. Comprueba los permisos antes de reconectar.';
        if (res.status === 429) return 'Has alcanzado el límite del proveedor. Prueba más tarde.';
        if (res.status !== 200) return SIN_PRUEBA;
        const data = await res.json();
        if (conector === 'github') {
          return Array.isArray(data) &&
            (data.length === 0 ||
              (data.length === 1 && Number.isSafeInteger(data[0]?.number) && data[0].number > 0))
            ? 'Lectura de PR comprobada en el primer repositorio elegido.'
            : SIN_PRUEBA;
        }
        const valida =
          conector === 'gmail'
            ? Number.isSafeInteger(data?.resultSizeEstimate) && data.resultSizeEstimate >= 0
            : data?.kind === (conector === 'drive' ? 'drive#fileList' : 'calendar#events');
        return valida
          ? 'Lectura comprobada. No he solicitado el contenido de correos, eventos ni archivos.'
          : SIN_PRUEBA;
      },
    );
    return vigente() ? resultado : NO_DISPONIBLE;
  } catch (error) {
    if (!vigente()) return NO_DISPONIBLE;
    return error instanceof ConexionDenegada && error.message === SIN_PERMISO
      ? SIN_PERMISO
      : SIN_PRUEBA;
  } finally {
    if (retos.get(registro) === reto) retos.delete(registro);
    pendientes.delete(clave);
  }
}
