/**
 * Batería reproducible de tokens de esquemas en modo full y `pa chat`/`pa run`
 * (frente tokens: diferir herramientas en modo completo).
 *
 * Mide con las herramientas reales de la lista local (`baseTools`, la misma de
 * `pa chat` y `pa run`) y el estimador de producción (4 caracteres/token):
 * - eager: todos los esquemas en cada turno (antes en full y en local).
 * - full diferido: núcleo mínimo + cargador, con precarga por patrón del
 *   mensaje (`ToolLoadout.loadFor`, lo que hace el agente en full).
 * - lean diferido: núcleo mínimo + cargador, sin precarga.
 * Y cuenta el catálogo del daemon (diferidas totales) para escalar la cifra:
 * en el daemon la lista es mucho más larga que la local.
 *
 * Uso: npx tsx scripts/tokens-full-bench.ts
 */
import { loadConfig } from '../src/config.js';
import { CAPABILITIES } from '../src/core/capabilities.js';
import { baseTools } from '../src/core/tool-registry.js';
import { DEFERRED_DEFAULTS, ToolLoadout } from '../src/core/toolset.js';
import { delegateTool } from '../src/daemon/delegate-tool.js';

interface ToolLike {
  name: string;
  description?: string;
  parameters?: unknown;
}

function size(tools: readonly ToolLike[]): { n: number; chars: number; tok: number } {
  const chars = tools.reduce(
    (acc, t) =>
      acc +
      JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }).length,
    0,
  );
  return { n: tools.length, chars, tok: Math.ceil(chars / 4) };
}

const config = loadConfig();
const tools = baseTools({
  config,
  // La pantalla solo se usa al ejecutar `computer`, no para medir su esquema.
  screen: {} as never,
  computerGate: async () => ({ verdict: 'allow' }) as never,
  delegate: delegateTool(config),
  onFactoryChange: () => {},
});

const prompts = [
  'hola, ¿qué tal?',
  'ejecuta ls en la terminal y dime qué hay',
  'haz una captura de pantalla',
  'escribe un fichero con el resumen',
];

const eager = size(tools);
const tareas = prompts.map((prompt) => {
  const full = new ToolLoadout(tools);
  const precargadas = full.loadFor(prompt);
  const lean = new ToolLoadout(tools);
  return {
    prompt,
    precargadas,
    eagerTok: eager.tok,
    fullTok: size(full.active()).tok,
    leanTok: size(lean.active()).tok,
  };
});

console.log(
  JSON.stringify(
    {
      listaLocal: { herramientas: tools.map((t) => t.name), eager },
      tareas,
      catalogoDaemon: {
        capacidades: CAPABILITIES.length,
        diferidas: Object.keys(DEFERRED_DEFAULTS).length,
      },
    },
    null,
    2,
  ),
);
