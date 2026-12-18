/**
 * `pa panel`: abre el panel web en el navegador, ya con su token (Nico, 31 oct:
 * «actívalo por defecto»). El panel está encendido por defecto en 127.0.0.1:8787 con
 * un token guardado; aquí se abre `#paToken=…` una vez y la página lo canjea
 * por una cookie de sesión HttpOnly (sesion.ts) y lo quita de la barra de
 * direcciones: el token no queda guardado en el navegador. Nunca se imprime
 * ni se registra.
 */
import { spawn } from 'node:child_process';
import { panelStartPlan } from './panel-doctor.js';
import { ensurePanelToken, panelTokenPath } from './panel-token.js';

export interface PanelOpenDeps {
  env: NodeJS.ProcessEnv;
  stateDir: string;
  /** Abre la dirección en el navegador; false si no se pudo. */
  open: (url: string) => Promise<boolean>;
  print: (line: string) => void;
}

export async function panelCommand(
  deps: PanelOpenDeps,
  args: readonly string[] = [],
): Promise<number> {
  // Destino opcional, lista cerrada: sin argumento el panel, «voz» la pantalla
  // de llamada (/voz) que abre «Llamar a Asistenta» en la bandeja de Windows.
  // Nada de rutas libres: el token va en el fragmento de la dirección que se abre.
  const destino = args.length === 0 ? '' : args.length === 1 && args[0] === 'voz' ? 'voz' : null;
  if (destino === null) {
    deps.print('Uso: pa panel [voz]   abre el panel local, o la pantalla de voz con «voz».');
    return 1;
  }
  const plan = panelStartPlan(deps.env, () => ensurePanelToken(deps.stateDir));
  if (plan.kind === 'off') {
    deps.print(
      'El panel está apagado (PA_WEB_PORT=0 en .env). Quita esa línea y reinicia Asistenta para encenderlo.',
    );
    return 1;
  }
  if (plan.kind === 'problem') {
    deps.print(plan.message);
    return 1;
  }
  const base = `http://127.0.0.1:${plan.port}/${destino}`;
  const opened = await deps.open(`${base}#paToken=${encodeURIComponent(plan.token)}`);
  if (!opened) {
    deps.print(
      plan.tokenAuto
        ? `No he podido abrir el navegador. Abre ${base} y pega el token que hay en ${panelTokenPath(deps.stateDir)}.`
        : `No he podido abrir el navegador. Abre ${base} y pega tu PA_WEB_TOKEN.`,
    );
    return 1;
  }
  deps.print(
    destino === 'voz'
      ? `Abriendo la llamada: ${base} (si no carga, enciende Asistenta con «pa iniciar»).`
      : `Abriendo el panel: ${base} (si no carga, enciende Asistenta con «pa iniciar»).`,
  );
  return 0;
}

/** Abre una dirección con el navegador del sistema, sin consola ni shell. */
export function openInBrowser(
  url: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const [cmd, args] =
    platform === 'win32'
      ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
      : platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}
