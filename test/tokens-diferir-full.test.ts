import { readFileSync } from 'node:fs';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';
import { harnessToolOptions, resolveHarness } from '../src/core/harness.js';
import { LOADER_TOOL_NAME, ToolLoadout } from '../src/core/toolset.js';
import { envSwitchOn } from '../src/env-flags.js';

const tool = (name: string) =>
  ({
    name,
    label: name,
    description: name,
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
  }) as unknown as AgentTool;

// Núcleo universal + diferidas reales del catálogo (navegador, shell, correo…).
const ALL = [
  'read',
  'list',
  'fetch',
  'web',
  'done',
  'preguntar',
  'memory',
  'reminder',
  'browser',
  'shell',
  'computer',
  'correo',
  'agenda',
].map(tool);
const names = (l: ToolLoadout) => l.active().map((t) => t.name);

describe('diferir herramientas en modo completo (frente tokens)', () => {
  it('full difiere con precarga por patrón; lean difiere sin precarga', () => {
    expect(harnessToolOptions({ mode: 'full' }, {})).toEqual({
      deferTools: true,
      autoLoadTools: true,
    });
    expect(harnessToolOptions({ mode: 'lean' }, {})).toEqual({
      deferTools: true,
      autoLoadTools: false,
    });
  });

  it('PA_DIFERIR_HERRAMIENTAS=0 es el escape a eager total en cualquier modo', () => {
    for (const mode of ['full', 'lean'] as const) {
      expect(harnessToolOptions({ mode }, { PA_DIFERIR_HERRAMIENTAS: '0' }).deferTools).toBe(false);
      expect(harnessToolOptions({ mode }, { PA_DIFERIR_HERRAMIENTAS: 'no' }).deferTools).toBe(
        false,
      );
      expect(harnessToolOptions({ mode }, { PA_DIFERIR_HERRAMIENTAS: '1' }).deferTools).toBe(true);
    }
    // Registrado para `pa doctor`, encendido por defecto.
    expect(envSwitchOn('PA_DIFERIR_HERRAMIENTAS', {})).toBe(true);
    expect(envSwitchOn('PA_DIFERIR_HERRAMIENTAS', { PA_DIFERIR_HERRAMIENTAS: '0' })).toBe(false);
  });

  it('auto con modelo débil cae en full y aun así difiere (antes: todo eager)', () => {
    const decision = resolveHarness({ PA_HARNESS: 'full' }, {});
    expect(decision.mode).toBe('full');
    expect(harnessToolOptions(decision, {})).toEqual({ deferTools: true, autoLoadTools: true });
  });

  it('en full, un «hola» solo manda el núcleo mínimo y el cargador', () => {
    const l = new ToolLoadout(ALL);
    expect(l.loadFor('hola, ¿qué tal?')).toEqual([]);
    expect(names(l)).toEqual([
      'read',
      'list',
      'fetch',
      'web',
      'done',
      'preguntar',
      'memory',
      'reminder',
      LOADER_TOOL_NAME,
    ]);
  });

  it('en full, el patrón precarga sin indirección: el modelo débil no usa el cargador', () => {
    const l = new ToolLoadout(ALL);
    const added = l.loadFor('mira los trenes en renfe.com a Barcelona');
    expect(added).toContain('browser');
    expect(names(l)).toContain('browser');
    // Y lo no pedido sigue fuera: no se paga su esquema.
    expect(names(l)).not.toContain('computer');
    expect(names(l)).not.toContain('correo');
  });

  it('si el patrón no acierta, el cargador descubre la diferida por nombre y por grupo', async () => {
    const l = new ToolLoadout(ALL);
    l.loadFor('haz eso que te dije ayer');
    expect(names(l)).not.toContain('shell');
    const loader = l.active().find((t) => t.name === LOADER_TOOL_NAME) as AgentTool;
    // El catálogo del cargador nombra las diferidas: descubrimiento sin esquemas.
    expect(loader.description).toContain('shell');
    await loader.execute('1', { nombre: 'shell' } as never);
    expect(names(l)).toContain('shell');
  });

  it('ninguna capacidad se pierde: toda diferida es cargable y el núcleo no se difiere', () => {
    const l = new ToolLoadout(ALL);
    for (const t of ALL) {
      const isCore = names(new ToolLoadout(ALL)).includes(t.name);
      if (!isCore) expect(l.load(t.name)).toBe(true);
    }
    expect(names(l)).toEqual(expect.arrayContaining(ALL.map((t) => t.name)));
  });

  it('daemon y pa chat/run usan la misma decisión (sin eager escondido en local)', () => {
    // Troceo PR5: daemon en cli.ts; chat/run en comandos-locales.
    const cli =
      readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8') +
      readFileSync(new URL('../src/daemon/comandos-locales.ts', import.meta.url), 'utf8');
    // Tres sitios de creación de agente con harness: chat, run y daemon.
    expect(cli.match(/harnessToolOptions\(harness, process\.env\)/g)).toHaveLength(3);
    expect(cli).not.toContain("deferTools: harness.mode === 'lean'");
  });
});
