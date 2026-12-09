/**
 * Un turno que nadie está mirando (rutina, tick de objetivo) no publica código:
 * ni merge, ni release, ni push a main o de un tag, ni publicar un paquete.
 * Idea tomada de Hermes Agent 1.0 (NousResearch/hermes-agent, MIT, © 2025 Nous Research);
 * esta es una implementación propia sobre la gate de Asistenta.
 *
 * LÍMITE DECLARADO: esto es una BARRERA DE INTENCIÓN sobre el texto de la orden, no un muro.
 * Quien quiera esquivarla puede (un script en un fichero, `eval`, base64, un alias, otro
 * programa que llame a git). El muro real es lo que permite el token (sin permiso de escritura
 * en main ni de merge) y la protección de rama del repositorio. Solo mira la tool `shell`:
 * los subagentes no tienen `shell` ni `computer` (SUBAGENT_DENIED_TOOLS), pero la tool
 * `computer` del hilo puede teclear en un terminal y eso no se ve aquí.
 */

const MAIN_BRANCHES = new Set(['main', 'master', 'trunk', 'develop', 'production', 'release']);

/** Quita comillas y barras invertidas dentro de la palabra: `g"i"t` y `\git` son `git`. */
function clean(t: string): string {
  // Una barra invertida al principio (`\git`) se quita; las de dentro son de una ruta de Windows.
  return t.replace(/["'`]/g, '').replace(/^\\+/, '');
}

/** Nombre del ejecutable: `/usr/bin/git`, `C:\Git\git.exe` y `GIT` valen `git`. */
function base(t: string): string {
  const last = t.split(/[\\/]/).pop() ?? t;
  return last.toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
}

const EXEC_NAMES = new Set(['git', 'gh', 'npm', 'pnpm', 'yarn', 'bun', 'cargo', 'twine']);

/**
 * `G=git; $G merge x`: sustituye `$G` y `${G}` por su valor cuando el valor es un programa
 * que vigilamos (o una ruta a él). Solo asignaciones escritas en la propia orden.
 */
function expandVars(command: string): string {
  const vars = new Map<string, string>();
  for (const m of command.matchAll(
    /(?:^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s;&|()]*)/g,
  )) {
    const value = clean(m[2] ?? '');
    if (EXEC_NAMES.has(base(value)) || /^(curl|wget)$/.test(base(value)))
      vars.set(m[1] as string, value);
  }
  let out = command;
  for (const [name, value] of vars) {
    out = out.replace(new RegExp(`\\$\\{${name}\\}|\\$${name}(?![A-Za-z0-9_])`, 'g'), value);
  }
  return out;
}

function segments(command: string): string[][] {
  return expandVars(command)
    .replace(/\$\(|[()`]/g, ';')
    .split(/&&|\|\||[;|\n&]/)
    .map((s) =>
      s
        .trim()
        .split(/\s+/)
        .map(clean)
        .filter((t) => t !== ''),
    )
    .filter((t) => t.length > 0);
}

/** Subcomando de git saltando opciones globales (`git -C dir -c x=y --no-pager push …`). */
function gitSub(tokens: string[], at: number): { sub: string; rest: string[] } | null {
  let i = at + 1;
  while (i < tokens.length) {
    const t = tokens[i] as string;
    if (t === '-C' || t === '-c' || t === '--git-dir' || t === '--work-tree') i += 2;
    else if (t.startsWith('-')) i += 1;
    else break;
  }
  const sub = tokens[i];
  return sub ? { sub: sub.toLowerCase(), rest: tokens.slice(i + 1) } : null;
}

/** Algo que parece un tag de versión (v1.0, 1.2.3, v2.0.0-rc1). */
const VERSION_TAG = /^v?\d+(\.\d+)+/i;

function pushDenial(rest: string[]): string | null {
  const flags = rest.filter((t) => t.startsWith('-'));
  if (
    flags.some(
      (f) => /^--(all|mirror|tags|follow-tags|force|force-with-lease)/.test(f) || f === '-f',
    )
  )
    return 'push con --all, --mirror, --tags o --force';
  const refs = rest.filter((t) => !t.startsWith('-'));
  // `git push` / `git push origin`: empuja la rama actual, que puede ser main.
  if (refs.length < 2) return 'push sin rama explícita (puede ser main)';
  for (const spec of refs.slice(1)) {
    const dst = (spec.includes(':') ? (spec.split(':').pop() ?? '') : spec).replace(
      /^(refs\/heads\/|\+)/,
      '',
    );
    if (dst === '' || dst === 'HEAD' || MAIN_BRANCHES.has(dst.toLowerCase()))
      return `push a ${dst || 'la rama actual'}`;
    if (/^(refs\/)?tags?\//i.test(dst) || VERSION_TAG.test(dst)) return 'push de un tag';
  }
  return null;
}

/** Opciones de gh que llevan valor aparte: no son el subcomando. */
const GH_VALUE_FLAGS = new Set(['-r', '--repo', '--hostname', '-h']);

function ghWords(rest: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const t = (rest[i] as string).toLowerCase();
    if (GH_VALUE_FLAGS.has(t)) i += 1;
    else if (t.startsWith('-')) continue;
    else out.push(t);
  }
  return out;
}

const MERGE_PATH = /(^|\/)merges?(\/|\?|$)|mergePullRequest|enablePullRequestAutoMerge/i;

/** ¿La orden escribe (no es un GET)? Vale para curl, wget y `gh api`. */
function writesHttp(tokens: string[]): boolean {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] as string;
    const lowered = t.toLowerCase();
    let method: string | undefined;
    if (/^-x./.test(lowered) && !lowered.startsWith('--')) method = lowered.slice(2);
    else if (['-x', '--request', '--method'].includes(lowered))
      method = tokens[i + 1]?.toLowerCase();
    else if (/^--(request|method)=/.test(lowered)) method = lowered.split('=')[1];
    if (method !== undefined && !['get', 'head'].includes(method)) return true;
    if (
      /^--(data|data-raw|data-binary|data-urlencode|form|json|upload-file|post-data|post-file|input)(=|$)/.test(
        lowered,
      ) ||
      ['-d', '-f', '-t', '--field', '--raw-field'].includes(lowered) ||
      /^-d./.test(lowered)
    )
      return true;
  }
  return false;
}

/** Motivo (en castellano) si la orden publica o fusiona; null si no. */
export function autonomousShipDenial(command: string): string | null {
  for (const tokens of segments(command)) {
    const names = tokens.map(base);
    for (let at = 0; at < names.length; at++) {
      const name = names[at];
      if (name === 'git') {
        const g = gitSub(tokens, at);
        if (g?.sub === 'merge') return 'git merge';
        if (g?.sub === 'pull') return 'git pull (fusiona)';
        if (g?.sub === 'push') {
          const why = pushDenial(g.rest);
          if (why) return why;
        }
      } else if (name === 'gh') {
        const rest = tokens.slice(at + 1);
        const w = ghWords(rest);
        const [a, b] = w;
        if (a === 'pr' && b === 'merge') return 'gh pr merge';
        if (a === 'release' && ['create', 'upload', 'edit', 'delete'].includes(b ?? ''))
          return `gh release ${b}`;
        if (a === 'workflow' && b === 'run') return 'gh workflow run';
        if (a === 'api') {
          if (rest.some((t) => MERGE_PATH.test(t))) return 'gh api (merge)';
          const write = writesHttp(rest);
          if (write && rest.some((t) => /\/(releases|git\/refs)(\/|\?|$)/i.test(t)))
            return 'gh api (release o refs)';
        }
      } else if (
        name === 'curl' ||
        name === 'wget' ||
        name === 'http' ||
        name === 'https' ||
        name === 'xh'
      ) {
        const rest = tokens.slice(at + 1);
        if (rest.some((t) => /api\.github\.com/i.test(t))) {
          if (writesHttp(rest)) return 'escritura en api.github.com';
        }
      } else if (['npm', 'pnpm', 'yarn', 'bun', 'cargo', 'twine'].includes(name ?? '')) {
        const after = names.slice(at + 1);
        if (after.includes('publish')) return `${name} publish`;
        if (name === 'twine' && after.includes('upload')) return 'twine upload';
      }
    }
  }
  return null;
}
