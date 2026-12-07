/**
 * Conector de GitHub (P5), solo lectura y solo repos elegidos. Lista las PR abiertas de UN repo
 * con el token de una ficha, siempre por `conToken` (estado, alcance `leer`, repo entre los
 * elegidos, tope horario, registro de uso sin token). Una ficha sin repos elegidos no sirve:
 * aquí «sin restricción» nunca significa «todos los repos». Devuelve número, título, estado y
 * fecha; nunca cuerpos, autores ni enlaces. Solo GET a api.github.com.
 */
import { ConexionDenegada, ProveedorNoAutoriza, type RegistroConexiones } from './ficha.js';

export const GITHUB_API = 'https://api.github.com';
export const GITHUB_MAX_PR = 30;
const TITULO_MAX = 120;
/** `dueño/repo` con los caracteres que GitHub permite; nada de rutas ni `..`. */
const REPO_VALIDO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

export interface PrResumen {
  numero: number;
  titulo: string;
  borrador: boolean;
  actualizada: string | null;
}

export interface GithubDeps {
  fetch?: typeof fetch;
}

export function repoValido(repo: string): boolean {
  const [, nombre = ''] = repo.split('/');
  return REPO_VALIDO.test(repo) && nombre !== '.' && nombre !== '..';
}

export function resumirPrs(items: unknown[]): PrResumen[] {
  const fuera: PrResumen[] = [];
  for (const raw of items) {
    const p = (raw ?? {}) as {
      number?: unknown;
      title?: unknown;
      draft?: unknown;
      updated_at?: unknown;
    };
    if (typeof p.number !== 'number' || !Number.isInteger(p.number) || p.number < 1) continue;
    const titulo = (typeof p.title === 'string' ? p.title : '').trim().slice(0, TITULO_MAX);
    const fecha = typeof p.updated_at === 'string' && Number.isFinite(Date.parse(p.updated_at));
    fuera.push({
      numero: p.number,
      titulo: titulo || '(sin título)',
      borrador: p.draft === true,
      actualizada: fecha ? (p.updated_at as string) : null,
    });
    if (fuera.length >= GITHUB_MAX_PR) break;
  }
  return fuera;
}

export async function leerPrsAbiertas(
  registro: RegistroConexiones,
  fichaId: string,
  repo: string,
  deps: GithubDeps = {},
): Promise<PrResumen[]> {
  const ficha = registro.ver(fichaId);
  if (ficha?.conector !== 'github') throw new ConexionDenegada('Esa ficha no es de GitHub.');
  if (ficha.recursos.length === 0) {
    throw new ConexionDenegada('Esta conexión no tiene repos elegidos: elige cuáles se leen.');
  }
  if (!repoValido(repo)) throw new ConexionDenegada('Nombre de repo no válido.');
  return registro.conToken(
    fichaId,
    { accion: 'leer', recurso: repo, motivo: `PR abiertas de ${repo}` },
    async (token) => {
      const url = new URL(`${GITHUB_API}/repos/${repo}/pulls`);
      url.searchParams.set('state', 'open');
      url.searchParams.set('per_page', String(GITHUB_MAX_PR));
      let res: Response;
      try {
        res = await (deps.fetch ?? fetch)(url.toString(), {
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
        throw new Error('No he podido leer GitHub: no hay conexión o GitHub no responde.');
      }
      if (res.status === 401) throw new ProveedorNoAutoriza();
      if (res.status === 403 || res.status === 404) {
        throw new Error('GitHub no da acceso a ese repo con esta conexión.');
      }
      if (!res.ok) throw new Error(`GitHub respondió ${res.status} al leer las PR.`);
      const json = (await res.json().catch(() => [])) as unknown;
      return resumirPrs(Array.isArray(json) ? json : []);
    },
  );
}
