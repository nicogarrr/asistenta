import type { AgentTool } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_PROMPT } from '../src/core/prompt.js';
import { ToolLoadout } from '../src/core/toolset.js';
import { createBrowserTool } from '../src/tools/browser.js';
import { createComputerTool } from '../src/tools/computer.js';
import { createGestionTool } from '../src/tools/gestion.js';
import { createMemoryTool } from '../src/tools/memory.js';
import { createReminderTool } from '../src/tools/reminder.js';
import { createSkillsTool } from '../src/tools/skills.js';
import { createTvTool } from '../src/tools/tv.js';

function schemaChars(tool: { description: string; parameters: unknown }): number {
  return tool.description.length + JSON.stringify(tool.parameters).length;
}

const dummyTool = (name: string) =>
  ({
    name,
    label: name,
    description: name,
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
  }) as unknown as AgentTool;

describe('token economy levelup: prompt & heavy tool schemas', () => {
  it('SYSTEM_PROMPT stays below 7_200 chars', () => {
    expect(SYSTEM_PROMPT.length).toBeLessThan(7_200);
    expect(SYSTEM_PROMPT.length).toBeGreaterThan(5_000);
  });

  it('heavy domain tools and eager tools have compacted descriptions and parameter schemas', () => {
    const tv = createTvTool({} as never);
    const browser = createBrowserTool({} as never, () => 's');
    const computer = createComputerTool(
      { screenshotMaxEdge: 1280, screenshotQuality: 80 } as never,
      {} as never,
    );
    const gestion = createGestionTool({} as never);
    const skills = createSkillsTool({} as never);
    const reminder = createReminderTool({} as never);
    const memory = createMemoryTool({} as never, () => 's');

    expect(schemaChars(tv)).toBeLessThan(4_000);
    expect(tv.description.length).toBeLessThan(2_000);

    expect(schemaChars(browser)).toBeLessThan(4_400);
    expect(browser.description.length).toBeLessThan(2_000);

    expect(schemaChars(computer)).toBeLessThan(3_600);
    expect(computer.description.length).toBeLessThan(1_300);

    expect(schemaChars(gestion)).toBeLessThan(3_100);
    expect(gestion.description.length).toBeLessThan(1_100);

    expect(schemaChars(skills)).toBeLessThan(2_750);
    expect(skills.description.length).toBeLessThan(1_100);

    expect(schemaChars(reminder)).toBeLessThan(1_400);
    expect(reminder.description.length).toBeLessThan(700);

    expect(schemaChars(memory)).toBeLessThan(1_850);
    expect(memory.description.length).toBeLessThan(500);
  });
});

describe('ToolLoadout cargar_herramienta for base and already-active tools', () => {
  const all = ['read', 'fetch', 'memory', 'browser', 'media'].map(dummyTool);

  it('tells the model a base tool is already available instead of "No existe"', async () => {
    const loadout = new ToolLoadout(all);
    const v0 = loadout.version;
    const loader = loadout.active().find((t) => t.name === 'cargar_herramienta') as AgentTool;

    const res = await loader.execute('1', { nombre: 'read' } as never);
    const text = (res.content[0] as { text: string }).text;
    expect(text).not.toContain('No existe');
    expect(text).toContain('read');
    expect(text).toContain('disponible');
    expect(res.details).toMatchObject({ loaded: false, names: [], alreadyActive: ['read'] });
    expect(loadout.version).toBe(v0);
  });

  it('tells the model an already-loaded deferred tool is already available', async () => {
    const loadout = new ToolLoadout(all);
    loadout.load('browser');
    const loader = loadout.active().find((t) => t.name === 'cargar_herramienta') as AgentTool;

    const res = await loader.execute('1', { nombre: 'browser' } as never);
    const text = (res.content[0] as { text: string }).text;
    expect(text).not.toContain('No existe');
    expect(text).toContain('browser');
    expect(text).toContain('disponible');
    expect(res.details).toMatchObject({ loaded: false, names: [], alreadyActive: ['browser'] });
  });

  it('loads pending tools while acknowledging base tools in a mixed call, and still rejects unknown ones', async () => {
    const loadout = new ToolLoadout(all);
    const loader = loadout.active().find((t) => t.name === 'cargar_herramienta') as AgentTool;

    const mixed = await loader.execute('1', { nombre: 'memory, browser' } as never);
    const mixedText = (mixed.content[0] as { text: string }).text;
    expect(mixedText).not.toContain('No existe');
    expect(mixedText).toContain('browser');
    expect(mixedText).toContain('memory');
    expect(mixed.details).toMatchObject({
      loaded: true,
      names: ['browser'],
      alreadyActive: ['memory'],
    });

    const unk = await loader.execute('2', { nombre: 'shell' } as never);
    const unkText = (unk.content[0] as { text: string }).text;
    expect(unkText).toContain('No existe');
  });
});
