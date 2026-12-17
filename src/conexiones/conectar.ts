/**
 * Conectar una cuenta de GitHub por comando local (`pa conexiones conectar github <repos…>`),
 * sin OAuth y sin pegar nada en el chat. El token se lee sin eco (o por pipe), se prueba con una
 * lectura mínima de cada repo, se enseña lo que se podrá y no se podrá hacer, y SOLO con un sí
 * explícito se guarda en el vault local y la ficha pasa a `conectada` (solo lectura, solo esos
 * repos). Sin sí no queda nada: ni ficha ni token. El token no sale en ninguna salida ni error.
 */
import { ConexionDenegada, type Ficha, type RegistroConexiones } from './ficha.js';
import { exigirConectoresReales } from './flag.js';
import { GITHUB_API, repoValido } from './github.js';
import {
  type BuscarCorreo,
  buscarPorDefecto,
  claveDeAplicacion,
  cuentaGmail,
  direccionValida,
  esFalloDeAcceso,
  PLAZO_MS,
} from './gmail.js';
import { probarBotTelegram } from './mensajeria.js';

export const CONECTAR_MAX_REPOS = 10;

export interface ConectarDeps {
  registro: RegistroConexiones;
  /** Lee el token sin eco. Lanza si no hay. */
  leerToken: () => Promise<string>;
  /** Pide el sí. true solo si Nico lo da de forma explícita. */
  confirmar: (texto: string) => Promise<boolean>;
  decir: (texto: string) => void;
  fetch?: typeof fetch;
}

export type ResultadoConectar =
  | { conectada: true; ficha: Ficha }
  | { conectada: false; motivo: 'cancelada' };

/** Repos elegidos: válidos, sin repetir (sin distinguir mayúsculas), entre 1 y 10. */
export function reposElegidos(args: readonly string[]): string[] {
  const vistos = new Set<string>();
  const out: string[] = [];
  for (const [i, crudo] of args.entries()) {
    const repo = crudo.trim();
    // Sin eco: lo que falla puede ser un token pegado por error, y no debe salir por pantalla.
    if (!repoValido(repo))
      throw new ConexionDenegada(`El repo número ${i + 1} no es válido. Usa dueño/repo.`);
    const clave = repo.toLowerCase();
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    out.push(repo);
  }
  if (out.length === 0)
    throw new ConexionDenegada(
      'Di qué repos: pa conexiones conectar github dueño/repo [dueño/repo…].',
    );
  if (out.length > CONECTAR_MAX_REPOS)
    throw new ConexionDenegada(`Como mucho ${CONECTAR_MAX_REPOS} repos por conexión.`);
  return out;
}

interface Prueba {
  puedeEscribir: boolean;
}

async function probarRepo(repo: string, token: string, f: typeof fetch): Promise<Prueba> {
  let res: Response;
  try {
    res = await f(`${GITHUB_API}/repos/${repo}`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'asistenta',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ConexionDenegada(
      'No he podido hablar con GitHub: no hay conexión o no responde. No he guardado nada.',
    );
  }
  if (res.status === 401)
    throw new ConexionDenegada('GitHub rechaza ese token (401). No he guardado nada.');
  if (res.status === 403 || res.status === 404)
    throw new ConexionDenegada(`Ese token no da acceso a ${repo}. No he guardado nada.`);
  if (!res.ok)
    throw new ConexionDenegada(
      `GitHub respondió ${res.status} al probar ${repo}. No he guardado nada.`,
    );
  const json = (await res.json().catch(() => ({}))) as {
    permissions?: { push?: unknown; admin?: unknown };
  };
  return { puedeEscribir: json.permissions?.push === true || json.permissions?.admin === true };
}

export async function conectarGithub(
  repos: readonly string[],
  deps: ConectarDeps,
): Promise<ResultadoConectar> {
  const elegidos = reposElegidos(repos);
  const token = (await deps.leerToken()).trim();
  if (token === '') throw new ConexionDenegada('Falta el token.');
  const limpio = (e: unknown): string =>
    (e instanceof Error ? e.message : String(e)).split(token).join('[oculto]');
  try {
    const f = deps.fetch ?? fetch;
    let escribe = false;
    for (const repo of elegidos) {
      const p = await probarRepo(repo, token, f);
      escribe = escribe || p.puedeEscribir;
      deps.decir(`Acceso comprobado a ${repo}.`);
    }
    if (escribe)
      deps.decir(
        'Ojo: este token también podría escribir. Asistenta solo leerá (v1 es de solo lectura), pero mejor crea uno de solo lectura.',
      );
    const si = await deps.confirmar(
      `Voy a poder: leer las PR de ${elegidos.join(', ')}. No podré: escribir, borrar ni mergear. ¿Confirmas?`,
    );
    if (!si) {
      deps.decir('Cancelado: no he guardado nada.');
      return { conectada: false, motivo: 'cancelada' };
    }
    const ficha = deps.registro.crear('github', 'GitHub');
    try {
      const conectada = await deps.registro.confirmar(ficha.id, {
        alcances: ['leer'],
        recursos: elegidos,
        token,
      });
      deps.decir(`GitHub conectada (solo lectura): ${elegidos.join(', ')}.`);
      return { conectada: true, ficha: conectada };
    } catch (e) {
      await deps.registro.revocar(ficha.id).catch(() => undefined);
      throw e;
    }
  } catch (e) {
    throw new ConexionDenegada(limpio(e));
  }
}

export interface ConectarGmailDeps extends ConectarDeps {
  buscar?: BuscarCorreo;
}

/**
 * Conectar Gmail (solo lectura, solo bajo petición): dirección como argumento, contraseña de
 * aplicación sin eco o por pipe. Se prueba con una lectura de un solo correo, se enseña lo que
 * se podrá y no se podrá hacer y SOLO con un sí explícito se guarda (el «No» es el valor por
 * defecto). Sin sí no queda nada. Ni la contraseña ni la dirección-con-clave salen en errores.
 */
export async function conectarGmail(
  direccion: string,
  deps: ConectarGmailDeps,
): Promise<ResultadoConectar> {
  const cuenta = direccion.trim();
  if (!direccionValida(cuenta))
    throw new ConexionDenegada('Di la dirección: pa conexiones conectar gmail tu@gmail.com.');
  const clave = claveDeAplicacion(await deps.leerToken());
  if (clave === '') throw new ConexionDenegada('Falta la contraseña de aplicación.');
  const limpio = (e: unknown): string =>
    (e instanceof Error ? e.message : String(e)).split(clave).join('[oculto]');
  try {
    try {
      await (deps.buscar ?? buscarPorDefecto)(cuentaGmail(cuenta, clave), {}, 1, PLAZO_MS, true);
    } catch (e) {
      if (esFalloDeAcceso(e))
        throw new ConexionDenegada('Gmail rechaza esa contraseña. No he guardado nada.');
      throw new ConexionDenegada(
        'No he podido hablar con Gmail: no hay conexión o no responde. No he guardado nada.',
      );
    }
    deps.decir(`Acceso comprobado a ${cuenta}.`);
    const si = await deps.confirmar(
      `Voy a poder: leer el remitente, el asunto y la fecha de tu correo de ${cuenta}, solo cuando me lo pidas. No podré: leer el contenido, enviar, borrar, archivar ni cambiar nada. ¿Confirmas?`,
    );
    if (!si) {
      deps.decir('Cancelado: no he guardado nada.');
      return { conectada: false, motivo: 'cancelada' };
    }
    const ficha = deps.registro.crear('gmail', cuenta);
    try {
      const conectada = await deps.registro.confirmar(ficha.id, {
        alcances: ['leer'],
        token: clave,
      });
      deps.decir(`Gmail conectada (solo lectura, solo bajo petición): ${cuenta}.`);
      return { conectada: true, ficha: conectada };
    } catch (e) {
      await deps.registro.revocar(ficha.id).catch(() => undefined);
      throw e;
    }
  } catch (e) {
    throw new ConexionDenegada(limpio(e));
  }
}

export interface ConectarMensajeriaDeps extends ConectarDeps {
  env?: Record<string, string | undefined>;
}

/**
 * Conectar mensajería (solo metadatos): token de un bot de Telegram DEDICADO
 * (segundo bot de BotFather, 0 €; nunca el del canal principal), sin eco o
 * por pipe, tras PA_CONECTORES_REALES=1 exacto. Con el flag apagado se niega
 * antes de pedir el token y sin tocar red. Se prueba con `getMe`, se enseña
 * lo que se podrá y no se podrá hacer y SOLO con un sí explícito se guarda.
 */
export async function conectarMensajeria(deps: ConectarMensajeriaDeps): Promise<ResultadoConectar> {
  exigirConectoresReales(deps.env);
  const token = (await deps.leerToken()).trim();
  if (token === '') throw new ConexionDenegada('Falta el token del bot dedicado.');
  const limpio = (e: unknown): string =>
    (e instanceof Error ? e.message : String(e)).split(token).join('[oculto]');
  try {
    const usuario = await probarBotTelegram(token, deps.fetch ?? fetch);
    deps.decir(`Acceso comprobado al bot ${usuario}.`);
    const si = await deps.confirmar(
      `Voy a poder: ver canal, chat y fecha de los mensajes que reciba ${usuario}, solo cuando me lo pidas y con PA_CONECTORES_REALES=1. No podré: leer el texto, responder, borrar ni tocar tu canal principal de Telegram. ¿Confirmas?`,
    );
    if (!si) {
      deps.decir('Cancelado: no he guardado nada.');
      return { conectada: false, motivo: 'cancelada' };
    }
    const ficha = deps.registro.crear('mensajeria', usuario);
    try {
      const conectada = await deps.registro.confirmar(ficha.id, {
        alcances: ['leer'],
        token,
      });
      deps.decir(`Mensajería conectada (solo metadatos): ${usuario}.`);
      return { conectada: true, ficha: conectada };
    } catch (e) {
      await deps.registro.revocar(ficha.id).catch(() => undefined);
      throw e;
    }
  } catch (e) {
    throw new ConexionDenegada(limpio(e));
  }
}
