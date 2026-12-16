import type { AgentTool } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';
import { CAPABILITIES } from '../src/core/capabilities.js';
import {
  LOADED_TOOL_IDLE_TURNS,
  LOADER_TOOL_NAME,
  MAX_LOADED_TOOLS,
  ToolLoadout,
} from '../src/core/toolset.js';

const tool = (name: string) => ({ name }) as AgentTool;
const group = Array.from({ length: MAX_LOADED_TOOLS + 3 }, (_, i) => `mcp_demo_${i}`);
const tools = [...group, 'tiempo', 'correo', 'read'].map(tool);

async function request(loadout: ToolLoadout, nombre: string) {
  const loader = loadout.active(false).find((t) => t.name === LOADER_TOOL_NAME);
  if (!loader) throw new Error('Falta el cargador');
  const res = await loader.execute('id', { nombre } as never);
  return {
    text: JSON.stringify(res.content),
    details: res.details as {
      names: string[];
      alreadyActive?: string[];
      deferred?: string[];
      unknown?: string[];
    },
  };
}

describe('presupuesto estricto de herramientas diferidas', () => {
  it.each(['group', 'pattern'] as const)(
    'acota %s y conserva lo que ya estaba en el lote',
    (mode) => {
      const l = new ToolLoadout(tools);
      l.load('tiempo');
      l.load('mcp_demo_1');
      const load = () => (mode === 'group' ? l.loadGroup('mcp') : l.loadFor('Herramientas MCP'));
      expect(load()).toHaveLength(MAX_LOADED_TOOLS - 1);
      expect(l.loaded).toHaveLength(MAX_LOADED_TOOLS);
      expect(l.loaded).toEqual(expect.arrayContaining(group.slice(0, MAX_LOADED_TOOLS)));
      expect(l.loaded[0]).toBe('mcp_demo_1');
      const v = l.version;
      expect(load()).toEqual([]);
      expect(l.version).toBe(v);
    },
  );

  it('reserva sitio para nombres concretos y publica un único recibo veraz', async () => {
    const l = new ToolLoadout(tools);
    l.load('tiempo');
    l.registerExtra(tool('informe'));
    const { details, text } = await request(
      l,
      'mcp, correo, tiempo, weather, correo, read, informe, ausente',
    );
    expect(details.names).toEqual(['correo', ...group.slice(0, MAX_LOADED_TOOLS - 2)]);
    expect(details.alreadyActive).toEqual(['read', 'informe', 'tiempo']);
    expect(details.deferred).toEqual(group.slice(MAX_LOADED_TOOLS - 2));
    expect(details.unknown).toEqual(['ausente']);
    expect(text).toContain('Pide después por nombre');
    expect(l.loaded).toHaveLength(MAX_LOADED_TOOLS);
    const active = l.active(false).map((t) => t.name);
    for (const n of [...details.names, ...(details.alreadyActive ?? [])])
      expect(active).toContain(n);
    for (const n of details.deferred ?? []) expect(active).not.toContain(n);
    const next = await request(l, details.deferred?.join(',') ?? '');
    expect(next.details.names).toEqual(details.deferred);
    expect(l.loaded).toHaveLength(MAX_LOADED_TOOLS);
  });

  it('una lista explícita grande deja sus últimos nombres pendientes, nunca disponibles', async () => {
    const l = new ToolLoadout(tools);
    const { details } = await request(l, group.join(', '));
    expect(l.loaded).toEqual(group.slice(0, MAX_LOADED_TOOLS));
    expect(details.names).toEqual(l.loaded);
    expect(details.deferred).toEqual(group.slice(MAX_LOADED_TOOLS));
    expect(details.unknown).toBeUndefined();
  });

  it('el uso real dentro del turno refresca el LRU sin reordenar lo enviado', () => {
    const l = new ToolLoadout(tools);
    l.loadGroup('mcp');
    const before = l.loaded;
    const version = l.version;
    l.markUsed('mcp_demo_0');
    l.markUsed('correo'); // No activa una herramienta oculta.
    l.markUsed('read');
    expect(l.loaded).toEqual(before);
    expect(l.version).toBe(version);
    l.load('tiempo');
    expect(l.loaded).toEqual([...before.filter((n) => n !== 'mcp_demo_1'), 'tiempo']);
  });

  it('cada turno envejece las herramientas una sola vez, aunque cambie el catálogo', () => {
    const l = new ToolLoadout(tools);
    l.load('tiempo');
    l.load('correo');
    for (let i = 0; i < LOADED_TOOL_IDLE_TURNS; i++) l.active();
    l.markUsed('tiempo');
    for (let i = 0; i <= LOADED_TOOL_IDLE_TURNS; i++) l.active(false);
    expect(l.loaded).toEqual(['tiempo', 'correo']);
    l.active();
    expect(l.loaded).toEqual(['tiempo']);
  });
});

describe('resolución de nombres y precarga en español e inglés', () => {
  it('separa herramienta y grupo homónimo, tolera acentos y conserva las mayúsculas reales', async () => {
    const l = new ToolLoadout(
      ['correo', 'correo_reglas', 'cuentas', 'mcp_demo_getItems', 'gestion', 'resumen_pdf'].map(
        tool,
      ),
    );
    expect(
      (await request(l, 'email y gestión; Resumen-PDF and MCP_DEMO_GETITEMS')).details.names,
    ).toEqual(['correo', 'gestion', 'resumen_pdf', 'mcp_demo_getItems']);
    const { details } = await request(l, 'GRUPO: correo, correo');
    expect(details.alreadyActive).toEqual(['correo']);
    expect(details.names).toEqual(['correo_reglas', 'cuentas']);
  });

  it('ante una colisión exige el identificador exacto en vez de adivinar', async () => {
    const l = new ToolLoadout(['mcp_a_ABC', 'mcp_a_abc'].map(tool));
    expect((await request(l, 'MCP_A_ABC')).details.unknown).toEqual(['MCP_A_ABC']);
    expect(l.loaded).toEqual([]);
    expect((await request(l, 'mcp_a_ABC')).details.names).toEqual(['mcp_a_ABC']);
  });

  it('no añade herramientas por fragmentos de palabras corrientes', () => {
    const l = new ToolLoadout(CAPABILITIES.filter((c) => c.deferred).map((c) => tool(c.name)));
    expect(
      l.loadFor('Gracias a todos por los comentarios, excelente método de programación.'),
    ).toEqual([]);
    expect(l.loadFor('¿Cuánto tiempo falta para llegar?')).toEqual([]);
    expect(l.loadFor('Avísame si baja el precio del monitor')).toEqual(['vigilar_precio']);
    expect(l.loadFor('Summarize this PDF. Check my inbox and expenses.')).toEqual([
      'resumen_pdf',
      'gastos',
      'correo',
    ]);
  });
});
