/**
 * node --import tsx qa/bench-toolset.ts [--details]
 *
 * Mide la selección local sin invocar herramientas ni modelos. En lean el
 * modelo emite un nombre o lote (cargador). La precarga por texto es otra
 * ruta, activa en full y desactivada en el daemon lean. Se miden por separado.
 * Cada caso admite alternativas indicadas explícitamente en la tercera
 * columna. Una ausencia o un exceso fuera de esa lista falla la batería.
 */
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { CAPABILITIES } from '../src/core/capabilities.js';
import { LOADER_TOOL_NAME, MAX_LOADED_TOOLS, ToolLoadout } from '../src/core/toolset.js';

const names = [
  ...CAPABILITIES.map((c) => c.name).filter((n) => n !== LOADER_TOOL_NAME),
  'web',
  'mcp_demo_listItems',
  ...Array.from({ length: 19 }, (_, i) => `mcp_demo_${i}`),
];
const tools = names.map((name) => ({ name }) as AgentTool);

type Case = [input: string, required: string[], allowed?: string[]];
const requests: Case[] = [
  ['agenda, correo, tiempo', ['agenda', 'correo', 'tiempo']],
  ['resumen_pdf; gastos', ['resumen_pdf', 'gastos']],
  ['browser\nmedia', ['browser', 'media']],
  ['correo', ['correo']],
  ['desktop_finanzas', []],
  ['tiempo, herramienta_ausente', ['tiempo']],
  ['calendario', ['agenda', 'calendar', 'google']],
  ['finanzas', ['gastos', 'ahorro', 'divisas']],
  ['GRUPO:correo', ['correo', 'cuentas', 'correo_reglas', 'conexiones_leer']],
  ['group:media', ['media', 'book', 'spotify', 'resumen_video']],
  ['mcp_demo_listItems', ['mcp_demo_listItems']],
  ['MCP_DEMO_LISTITEMS', ['mcp_demo_listItems']],
  ['decisión, gestión', ['decision', 'gestion']],
  ['resumen pdf, OCR-local', ['resumen_pdf', 'ocr_local']],
  ['correo y agenda', ['correo', 'agenda']],
  ['email, weather', ['correo', 'tiempo']],
  ['tasks and expenses', ['tareas', 'gastos']],
  ['shopping list, traffic', ['compra', 'trafico']],
  ['clima, tráfico, trenes', ['tiempo', 'trafico', 'renfe_cli']],
  ['suscripciones, gastos', ['ahorro', 'gastos']],
];

const prompts: Case[] = [
  ['Revisa el correo y añade una cita a la agenda', ['correo', 'agenda'], ['calendar', 'google']],
  ['Qué tengo mañana y qué tiempo hará en Oviedo', ['agenda', 'tiempo'], ['calendar']],
  ['El precio de la luz y mis gastos de noviembre', ['luz', 'gastos']],
  ['Revisa mi lista de la compra y mis tareas', ['compra', 'tareas']],
  ['Revisa mis compromisos con fecha y mis decisiones', ['compromisos', 'decision']],
  ['Avísame si baja el precio del monitor', ['vigilar_precio']],
  ['Pon la tele y sube el volumen', ['tv']],
  ['Lee el texto de la pantalla', ['computer', 'ocr']],
  ['¿Habrá atasco y lluvia mañana?', ['trafico', 'tiempo']],
  ['¿Qué trenes salen de Atocha?', ['renfe_cli'], ['datos_es', 'browser']],
  ['¿A qué hora sale el tren a Sevilla?', ['renfe_cli'], ['datos_es', 'browser', 'prepara_viaje']],
  ['Compara las gasolineras para repostar', ['gasolineras']],
  ['Busca en mis documentos el contrato', ['documents']],
  ['¿Cuánto gasté en suscripciones?', ['gastos', 'ahorro']],
  ['¿Va a llover? Mira también el tráfico', ['tiempo', 'trafico']],
  [
    'Dime los horarios de Renfe y revisa los avisos de GitHub',
    ['renfe_cli', 'github_avisos'],
    ['datos_es', 'browser', 'conexiones_leer'],
  ],
  ['What is the weather tomorrow? Check my calendar', ['tiempo', 'calendar'], ['agenda', 'google']],
  ['Find my train and check the traffic', ['renfe_cli', 'trafico'], ['datos_es', 'browser']],
  ['Show my tasks and shopping list', ['tareas', 'compra']],
  ['Summarize this PDF and check my inbox', ['resumen_pdf', 'correo']],
  ['Create a recurring routine and list my commitments', ['rutina', 'compromisos']],
  ['Check my expenses and subscriptions', ['gastos', 'ahorro']],
  ['Show me my meeting schedule and unread emails', ['calendar', 'correo'], ['agenda', 'google']],
  ['Mira mis emails y el weather de mañana', ['correo', 'tiempo']],
  ['¿Todo bien?', []],
  ['Buenos días a todos', []],
  ['Gracias por los comentarios', []],
  ['Vamos a intentarlo de nuevo, sin prisas', []],
  ['Explícame el método científico', []],
  ['Qué idea tan excelente', []],
  ['Redacta un mensaje breve', []],
  ['Hablemos de programación', []],
  ['Dame varios ejemplos', []],
  ['Me gusta el entrenamiento de hoy', ['opengym']],
  ['¿Cuánto tiempo queda para las seis?', []],
  ['No hace falta, gracias', []],
];

async function request(loadout: ToolLoadout, nombre: string) {
  const loader = loadout.active().find((t) => t.name === LOADER_TOOL_NAME);
  if (!loader) throw new Error('Falta el cargador');
  const result = await loader.execute('bench', { nombre } as never);
  return result.details as { names: string[]; alreadyActive?: string[]; deferred?: string[] };
}

async function evaluate(cases: Case[], mode: 'loader' | 'pattern') {
  const misses = [];
  let required = 0;
  let missing = 0;
  let extra = 0;
  for (const [input, targets, allowed = []] of cases) {
    const loadout = new ToolLoadout(tools);
    if (mode === 'loader') await request(loadout, input);
    else loadout.loadFor(input);
    const absent = targets.filter((t) => !loadout.loaded.includes(t));
    const surplus = loadout.loaded.filter((t) => !targets.includes(t) && !allowed.includes(t));
    if (absent.length || surplus.length) misses.push({ input, absent, surplus });
    required += targets.length;
    missing += absent.length;
    extra += surplus.length;
  }
  return {
    cases: cases.length,
    exact: cases.length - misses.length,
    required,
    missing,
    extra,
    ...(process.argv.includes('--details') ? { misses } : {}),
  };
}

const batches = [
  'organizacion',
  'espana',
  'mcp',
  'escritorio, navegador, finanzas, agenda, tiempo, correo',
  'tiempo, organizacion, agenda',
  'rutina, latido, tareas, temas, objetivo, compromisos, gestion, delegate, decision, skills, browser, shell',
];
const budget = [];
for (const batch of batches) {
  const loadout = new ToolLoadout(tools);
  const result = await request(loadout, batch);
  const announced = [...result.names, ...(result.alreadyActive ?? [])];
  budget.push({
    batch,
    active: loadout.loaded.length,
    over: Math.max(0, loadout.loaded.length - MAX_LOADED_TOOLS),
    unavailable: announced.filter((n) => !loadout.loaded.includes(n)).length,
    deferred: result.deferred?.length ?? 0,
  });
}
const loader = await evaluate(requests, 'loader');
const pattern = await evaluate(prompts, 'pattern');
console.log(JSON.stringify({ loader, pattern, budget }, null, 2));
if (
  loader.exact !== loader.cases ||
  pattern.exact !== pattern.cases ||
  budget.some((b) => b.over || b.unavailable)
)
  process.exitCode = 1;
