// Guarda de arquitectura con trinquete (fase 0/1 del troceo de cli.ts,
// auditoría 2026-12-12): cli.ts y serveCommand solo pueden bajar, el
// fan-out de cli.ts no puede crecer y no pueden aparecer ciclos nuevos
// ni más grandes. Uso: node qa/arquitectura.mjs [--json]
// Sale 1 si alguna cifra supera su presupuesto. Al bajar una cifra de
// verdad, baja también su presupuesto aquí en la misma PR: el trinquete
// es el mecanismo que impide que el monolito vuelva a crecer en silencio.
//
// Medición por texto (regex sobre import/export-from/import() relativos),
// igual que la auditoría: puede perder imports construidos dinámicamente.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(join(dirname(fileURLToPath(import.meta.url)), '..'));

// Presupuestos = cifra medida al cerrar la fase 1 (cola pura fuera).
// Solo se bajan; subirlos exige justificarlo en la PR que lo haga.
// Subida justificada (fusión ronda 1, 2026-12-12): la fase 1 se rebasó
// sobre un main que ya traía memoria (#2626), voz/Telegram (#2627),
// árbitro (#2624), integraciones (#2625) y PWA (#2631), cuyo cableado
// en cli.ts (+275 líneas, +4 fan-out, +1 ciclo) no existía al medir el
// presupuesto original. Presupuesto = cifra medida tras la fusión; el
// trinquete sigue impidiendo crecer desde aquí.
// Segunda medición en la misma fusión: entraron además #2637/#2639/#2646.
// Subida justificada (fusión ronda 2, 2026-12-12): entraron los frentes
// Muse #2630/#2634/#2638/#2643/#2644/#2649. Antes de subir, se extrajo el
// cableado de proactividad a daemon/proactividad-wiring.ts, la nota de
// seguimiento a seguimiento/nota.ts y se rompió el ciclo nuevo de
// conexiones (flag.ts): cli bajó de 13.816 a 13.680. Lo que queda (+77
// líneas, +3 fan-out) es el cableado mínimo de esos frentes en serveCommand
// (store, wiring, superficies del dueño); presupuesto = cifra medida tras
// la extracción, el trinquete sigue impidiendo crecer desde aquí.
// Bajada (troceo fase 2, 2026-12-12): briefingDeps, el registro de
// herramientas por hilo (threadTools + interfaz Thread), los comandos
// /correo /ocr /link /ojo /ignora /avisos /ignorados y la tool delegate
// salieron de cli.ts a daemon/briefing-deps.ts, daemon/thread-tools.ts,
// daemon/comandos-correo-ojo.ts y daemon/delegate-tool.ts, sin cambiar
// comportamiento. Presupuesto = cifra medida tras la extracción (cli.ts
// venía en 13.687, ya por encima del presupuesto anterior por #2652).
// Re-medido al rebasar sobre #2653 (huérfanos: tarea_navegador entra en
// daemon/thread-tools.ts, no en cli.ts) y #2654 (duplicados): 12.189 /
// 10.256 / 410; presupuesto bajado a la cifra medida.
// Bajada (troceo fase 3, 2026-12-13): el turno del daemon (runTurnInner,
// ~1.100 líneas) salió de cli.ts a daemon/run-turn.ts con dependencias
// inyectadas, sin cambiar comportamiento. Presupuesto = cifra medida tras
// la extracción: 11.079 / 9.209 / 401.
// Bajada (troceo fase 5, 2026-12-13; la fase 4, subsistemas de fondo,
// va en paralelo en otro frente): los comandos /routine /routines
// /previsto /trigger /cron /agenda /viaje salieron a
// daemon/comandos-rutinas.ts y /vigila /vigilando /vigilancias /precio
// /compara /investiga (+ resumen semanal y aviso de fallo del modelo) a
// daemon/comandos-vigila.ts, con dependencias inyectadas (getters para
// las tardías), sin cambiar comportamiento. Main venía en 11.097 / 9.221 /
// 402 (ya por encima del presupuesto por el onboarding personal #2666);
// presupuesto = cifra medida tras la extracción y el rebase sobre
// #2667–#2671 (cableado nuevo en cli.ts): 9.939 / 8.121 / 389 (tras fusionarse en main la extracción de la bandeja).
// Bajada (troceo fase 4, 2026-12-13): briefing diario/proactividad,
// gimnasio, evolución, consolidación, retención y sus temporizadores
// salieron a daemon/subsistemas-fondo.ts con dependencias inyectadas
// (la parte de la fase 4 que no solapa con las fases 5/6 ya fusionadas).
// Presupuesto = cifra medida tras la extracción: 9.532 / 7.751 / 378.
// Bajada (cableado R4, 2026-12-13): timer de compromisos fuera de cli.ts
// (seguimiento/avisos.ts) y diario de rutinas dentro: 9.511 / 7.750 / 377.
// Bajada (troceo fase 7, 2026-12-13): los comandos de servicios y del
// dueño (modelo/google/biblioteca/intenciones/invitación/noticias/metas/
// spotify/tailscale/obsidian/atajos/iphone/voz/altavoz/recordatorios)
// salieron a daemon/comandos-varios.ts y los personales (memoria/exportar/
// perfil/calendario/skills/voice/steer/btw/compra) a
// daemon/comandos-personales.ts, con dependencias inyectadas (ninguna
// tardía) y sin cambiar comportamiento. Presupuesto = cifra medida tras
// la extracción: 8.264 / 6.569 / 357.
// Bajada (troceo fase 8, 2026-12-13): vista en directo, /camera, /mic,
// /play, /status, /help, /conexiones, /funciones, /expertos y /start
// salieron a daemon/comandos-directo.ts con dependencias inyectadas
// (mapas liveViews/statusOn compartidos), sin cambiar comportamiento.
// Presupuesto = cifra medida tras la extracción: 7.886 / 6.213 / 354.
// Bajada (troceo fase 9, 2026-12-13): captura del PC/página/tele,
// /screen, /watch, /topic, /topics y /learn salieron a
// daemon/comandos-pantalla-temas.ts con dependencias inyectadas
// (startLiveView/stopLiveView/enqueue tardías, por getter).
// Presupuesto = cifra medida tras la extracción: 7.528 / 5.860 / 353.
// Bajada (PR5, 2026-12-18): comandos locales (evolve/openGym/conexiones/
// vault/doctor/chat/run/pausa) a daemon/comandos-locales.ts, registro de
// canales a daemon/canales-serve.ts y pantalla/voz/presupuesto/expertos a
// daemon/superficie-serve.ts. Main venía en 7.780/6.048/362 (por encima
// del presupuesto por el cableado OpenClaw); presupuesto = cifra medida
// tras la extracción: 6.879/5.858/333.
// Bajada (PR5 continuación, 2026-12-18): bootstrap de almacenes de
// serveCommand a daemon/serve-stores.ts y último ciclo SCC roto
// (daemon-control <-> windows-daemon-control) con el contrato en
// daemon-control-shared.ts. Presupuesto = cifra medida: 6.704/5.717/311,
// ciclos 0.
const BUDGET = {
  cliLines: 6_704,
  serveLines: 5_717,
  cliFanout: 311,
  sccCount: 0,
  sccMaxSize: 0,
};

const walk = (d) =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n).split('\\').join('/');
    return statSync(p).isDirectory()
      ? walk(p)
      : p.endsWith('.ts') && !p.endsWith('.d.ts')
        ? [p]
        : [];
  });

const files = walk('src');
const fileSet = new Set(files);
const texts = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]));

function specifiers(text) {
  const out = new Set();
  for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*)'(\.[^']+)'/g)) out.add(m[1]);
  return out;
}

function resolve(from, spec) {
  const base = normalize(join(dirname(from), spec))
    .split('\\')
    .join('/');
  return (
    [base.replace(/\.js$/, '.ts'), `${base}.ts`, `${base}/index.ts`].find((c) => fileSet.has(c)) ??
    null
  );
}

// Grafo de módulos y SCC (Tarjan iterativo: el grafo tiene ~700 nodos).
const graph = new Map();
for (const f of files) {
  const edges = new Set();
  for (const spec of specifiers(texts.get(f))) {
    const target = resolve(f, spec);
    if (target && target !== f) edges.add(target);
  }
  graph.set(f, [...edges]);
}

function stronglyConnected(graph) {
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const result = [];
  let counter = 0;
  for (const root of graph.keys()) {
    if (index.has(root)) continue;
    const work = [[root, 0]];
    while (work.length) {
      const frame = work[work.length - 1];
      const [node, childPos] = frame;
      if (childPos === 0) {
        index.set(node, counter);
        low.set(node, counter);
        counter += 1;
        stack.push(node);
        onStack.add(node);
      }
      const children = graph.get(node) ?? [];
      if (childPos < children.length) {
        frame[1] += 1;
        const child = children[childPos];
        if (!index.has(child)) work.push([child, 0]);
        else if (onStack.has(child)) low.set(node, Math.min(low.get(node), index.get(child)));
      } else {
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1][0];
          low.set(parent, Math.min(low.get(parent), low.get(node)));
        }
        if (low.get(node) === index.get(node)) {
          const scc = [];
          let member;
          do {
            member = stack.pop();
            onStack.delete(member);
            scc.push(member);
          } while (member !== node);
          if (scc.length > 1) result.push(scc);
        }
      }
    }
  }
  return result;
}

const cli = texts.get('src/cli.ts');
const cliLines = cli.split('\n').length;
const serveStart = cli.indexOf('async function serveCommand');
const serveEnd = cli.indexOf('\n/**\n * True only when node was asked to run THIS file.');
const serveLines =
  serveStart >= 0 && serveEnd > serveStart
    ? cli.slice(serveStart, serveEnd).split('\n').length
    : Number.POSITIVE_INFINITY;
const cliFanout = new Set(
  [...specifiers(cli)].map((spec) => resolve('src/cli.ts', spec)).filter(Boolean),
).size;
const sccs = stronglyConnected(graph);
const metrics = {
  cliLines,
  serveLines,
  cliFanout,
  sccCount: sccs.length,
  sccMaxSize: sccs.reduce((max, scc) => Math.max(max, scc.length), 0),
};

const violations = Object.entries(BUDGET)
  .filter(([key, budget]) => metrics[key] > budget)
  .map(([key, budget]) => `${key}: ${metrics[key]} > presupuesto ${budget}`);

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ metrics, budget: BUDGET, violations, sccs }, null, 2));
} else {
  console.log(
    `arquitectura: cli.ts ${metrics.cliLines}/${BUDGET.cliLines} líneas, ` +
      `serveCommand ${metrics.serveLines}/${BUDGET.serveLines}, ` +
      `fan-out ${metrics.cliFanout}/${BUDGET.cliFanout}, ` +
      `ciclos ${metrics.sccCount}/${BUDGET.sccCount} (mayor ${metrics.sccMaxSize}/${BUDGET.sccMaxSize})`,
  );
  for (const scc of sccs) console.log(`  ciclo: ${scc.join(' -> ')}`);
  for (const v of violations) console.error(`  VIOLACIÓN ${v}`);
}
process.exit(violations.length ? 1 : 0);
