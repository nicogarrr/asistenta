import type { AgentTool } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';
import {
  DEFERRED_DEFAULTS,
  LOADER_TOOL_NAME,
  THREAD_ALLOW_TOOLS,
  ToolLoadout,
} from '../src/core/toolset.js';
import { Gate } from '../src/permissions.js';

const tool = (name: string) =>
  ({
    name,
    label: name,
    description: name,
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
  }) as unknown as AgentTool;
const all = ['read', 'fetch', 'browser', 'media', 'memory'].map(tool);
const names = (l: ToolLoadout) => l.active().map((t) => t.name);

describe('ToolLoadout', () => {
  it('starts without browser and media, with the loader', () => {
    expect(names(new ToolLoadout(all))).toEqual(['read', 'fetch', 'memory', 'cargar_herramienta']);
  });

  it('loads the browser when the message names a site, and keeps it', () => {
    const l = new ToolLoadout(all);
    expect(l.loadFor('mira los trenes en renfe.com a Barcelona')).toEqual(['browser']);
    expect(names(l)).toContain('browser');
    expect(l.loadFor('gracias')).toEqual([]);
    expect(names(l)).toContain('browser');
  });

  it('does not load anything for plain chat', () => {
    const l = new ToolLoadout(all);
    expect(l.loadFor('¿qué tengo hoy en el calendario?')).toEqual([]);
    expect(names(l)).not.toContain('media');
  });

  it('the loader tool loads by name and bumps the version', async () => {
    const l = new ToolLoadout(all);
    const v = l.version;
    const loader = l.active().find((t) => t.name === 'cargar_herramienta') as AgentTool;
    const r = await loader.execute('1', { nombre: 'media' } as never);
    expect(JSON.stringify(r.content)).toContain('cargada');
    expect(l.version).toBe(v + 1);
    expect(names(l)).toContain('media');
  });

  it('rejects unknown names and lists the available ones', async () => {
    const l = new ToolLoadout(all);
    const loader = l.active().find((t) => t.name === 'cargar_herramienta') as AgentTool;
    const r = await loader.execute('1', { nombre: 'shell' } as never);
    expect(JSON.stringify(r.content)).toContain('No existe');
    expect(JSON.stringify(r.content)).toContain('browser');
  });

  it('drops the loader once everything is loaded', () => {
    const l = new ToolLoadout(all);
    l.load('browser');
    l.load('media');
    expect(names(l)).not.toContain('cargar_herramienta');
  });
});

describe('loader and the permission gate', () => {
  const noApprover = async () => {
    throw new Error('the loader must not ask the user');
  };

  it('is allowed without asking under the real thread allow list', async () => {
    const gate = new Gate({ allow: THREAD_ALLOW_TOOLS, approver: noApprover });
    const d = await gate.check('s', {
      tool: LOADER_TOOL_NAME,
      args: { nombre: 'browser' },
      actor: 'asistenta',
    });
    expect(d.verdict).toBe('allow');
  });

  it('does not open the tools it loads: browser still needs approval', async () => {
    const gate = new Gate({ allow: THREAD_ALLOW_TOOLS, approver: async () => false });
    const d = await gate.check('s', {
      tool: 'browser',
      args: { action: 'navigate', url: 'https://example.com' },
      actor: 'asistenta',
    });
    expect(d.verdict).not.toBe('allow');
  });

  it('matches the usual sites without a TLD', () => {
    const l = new ToolLoadout(all);
    expect(l.loadFor('busca en google el precio del vuelo')).toEqual(['browser']);
  });
});

it('carga solo el controlador pedido sin perder PC explícito ni alternativas', () => {
  const make = () =>
    new ToolLoadout(
      ['computer', 'iphone_pantalla', 'iphone_orden', 'movil_control', 'tv'].map(tool),
    );
  expect(make().loadFor('captura de mi Android')).toEqual(['movil_control']);
  expect(make().loadFor('pantalla del iPhone')).toEqual(['movil_control']);
  expect(make().loadFor('captura de la tele')).toEqual(['tv']);
  expect(make().loadFor('pantalla del PC y del iPhone')).toContain('computer');
  expect(make().loadFor('mira el iPhone por WDA')).toContain('iphone_pantalla');
  expect(make().loadFor('gracias por los cambios')).toEqual([]);
  expect(
    make().loadFor('Usa solo movil_control, iPhone, acción estado. No uses navegador ni consola.'),
  ).toEqual(['movil_control']);
  expect(make().loadFor('abre Mapas en el iPhone con Stardive, no WDA')).toEqual(['movil_control']);
  expect(
    new ToolLoadout([tool('iphone_pantalla'), tool('iphone_orden')]).loadFor(
      'abre Mapas en el iPhone con Stardive',
    ),
  ).toEqual([]);
});

it('ni el catálogo ni el cargador reactivan la herramienta archivada', async () => {
  expect(Object.hasOwn(DEFERRED_DEFAULTS, 'iphone')).toBe(false);
  const l = new ToolLoadout(
    ['computer', 'iphone_pantalla', 'iphone_orden', 'movil_control'].map(tool),
  );
  const loader = l.active().find((t) => t.name === LOADER_TOOL_NAME) as AgentTool;
  const r = await loader.execute('legacy', { nombre: 'iphone' } as never);
  expect(JSON.stringify(r.content)).toContain('No existe');
  expect(names(l)).not.toContain('iphone');
});

it('precarga: OCR sin media, captura con media y aire también en inglés', () => {
  const make = () => new ToolLoadout(['media', 'ocr_local', 'aire', 'trafico'].map(tool));
  // Extraer texto de una imagen es ocr_local; media (cámara/micrófono) sobra.
  expect(make().loadFor('Extrae el texto de esta imagen escaneada')).toEqual(['ocr_local']);
  expect(make().loadFor('Extract the text from this scanned image')).toEqual(['ocr_local']);
  expect(make().loadFor('Lee el texto de la imagen del recibo')).toEqual(['ocr_local']);
  // Capturar o reproducir sí es media, aunque luego haya OCR.
  expect(make().loadFor('Haz una foto y extrae el texto')).toContain('media');
  expect(make().loadFor('¿Qué se ve en esta foto?')).toEqual(['media']);
  // La familia de aire en inglés, como weather/traffic.
  expect(make().loadFor('Check the pollen and the traffic')).toEqual(['aire', 'trafico']);
  expect(make().loadFor('How is the air quality today?')).toEqual(['aire']);
  expect(make().loadFor('¿Cómo está el polen hoy?')).toEqual(['aire']);
});
