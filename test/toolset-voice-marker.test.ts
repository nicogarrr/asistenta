import type { AgentTool } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';
import { CAPABILITIES } from '../src/core/capabilities.js';
import {
  LOADED_TOOL_IDLE_TURNS,
  LOADER_TOOL_NAME,
  MAX_LOADED_TOOLS,
  ToolLoadout,
} from '../src/core/toolset.js';
import { vozPanelPrompt } from '../src/webui/voz-turno.js';

// Se prueba la precarga en full; no se ejecuta ninguna herramienta.
const tools = CAPABILITIES.filter((t) => t.name !== LOADER_TOOL_NAME).map(
  ({ name }) => ({ name }) as AgentTool,
);
const preload = (text: string) => new ToolLoadout(tools).loadFor(text);

describe('precarga con la marca real de /voz', () => {
  it.each([
    '¿Cuánto son once por nueve?',
    'Dame dos palabras con diéresis',
    'Gracias por la explicación corta',
    'Show the traffic near my office',
    'How far is Lisbon from Madrid?',
    '¿Qué tiempo hace en Avilés?',
    '¿Hay atasco en la autopista?',
    'Qué tal va el polen en León',
    'Pon el calendario de hoy',
    'Busca en github.com los ejemplos',
    'Haz clic en la pantalla del PC',
    'Mira el iPhone',
    'Check my Android screenshot',
    '¿Qué tengo en mi agenda el sábado?',
    'What is the weather in Dundee?',
    'Explícame por qué la Tierra es redonda',
  ])('elige las mismas herramientas que por escrito: %s', (body) => {
    const expected = preload(body);
    expect(expected).not.toContain('media');
    expect(preload(vozPanelPrompt(body))).toEqual(expected);
  });

  it.each([
    'Activa la cámara para la reunión',
    'Haz una foto del escritorio',
    'Reproduce la última nota de voz',
    'Play the last audio',
  ])('mantiene media cuando se pide: %s', (body) => {
    expect(preload(vozPanelPrompt(body))).toContain('media');
  });

  it('no borra el contexto anterior ni los corchetes de lo que se dijo', () => {
    const body = 'Mira [el tráfico]';
    const prefix = 'Consulta el tiempo en Oviedo. ';
    const loaded = preload(prefix + vozPanelPrompt(body));
    expect(loaded).toEqual(preload(prefix + body));
    expect(loaded).toEqual(expect.arrayContaining(['tiempo', 'trafico']));
  });

  it('no desaloja herramientas al alcanzar el límite', () => {
    const l = new ToolLoadout(tools);
    for (const { name } of tools) {
      if (name !== 'media') l.load(name);
      if (l.loaded.length === MAX_LOADED_TOOLS) break;
    }
    const before = l.loaded;
    expect(before).toHaveLength(MAX_LOADED_TOOLS);
    const version = l.version;
    expect(l.loadFor(vozPanelPrompt('Gracias'))).toEqual([]);
    expect(l.loaded).toEqual(before);
    expect(l.version).toBe(version);
  });

  it('la marca no reinicia la caducidad; después se puede volver a pedir media', () => {
    const l = new ToolLoadout(tools);
    l.loadFor(vozPanelPrompt('Reproduce mi audio'));
    l.active();
    for (let i = 0; i < LOADED_TOOL_IDLE_TURNS; i++) {
      l.loadFor(vozPanelPrompt('Gracias'));
      l.active();
    }
    expect(l.loaded).not.toContain('media');
    expect(l.loadFor(vozPanelPrompt('Reproduce mi audio'))).toContain('media');
  });
});
