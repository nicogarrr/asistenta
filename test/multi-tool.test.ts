import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { afterAll, describe, expect, it } from 'vitest';
import { Type } from '../src/core/lazy-schema.js';
import { Gate, type ToolCall } from '../src/permissions.js';
import { createMultiTool, MULTI_MAX_STEPS } from '../src/tools/multi.js';

const ran: string[] = [];
const mk = (name: string, fail = false): AgentTool =>
  ({
    name,
    label: name,
    description: name,
    parameters: Type.Object({ q: Type.String() }),
    execute: async (_id: string, a: { q: string }) => {
      ran.push(`${name}:${a.q}`);
      if (fail) throw new Error('roto');
      return { content: [{ type: 'text', text: `${name} dice ${a.q}` }], details: {} };
    },
  }) as unknown as AgentTool;

function build(opts: { deny?: string; settled?: Array<[string, boolean]> } = {}) {
  const tools = [
    mk('uno'),
    mk('dos'),
    mk('malo', true),
    mk('done'),
    mk('varias'),
    mk('delegate'),
    mk('preguntar'),
  ];
  const checked: ToolCall[] = [];
  return {
    checked,
    tool: createMultiTool({
      tools: () => tools,
      check: async (c) => {
        checked.push(c);
        return c.tool === opts.deny
          ? { verdict: 'deny', reason: 'no permitido' }
          : { verdict: 'allow', reason: 'ok' };
      },
      settle: (c, e) => opts.settled?.push([c.tool, e]),
      actor: 'local',
    }),
  };
}
const run = async (t: ReturnType<typeof build>['tool'], pasos: unknown[]) =>
  ((await t.execute('x', { pasos } as never)).content[0] as { text: string }).text;

describe('varias', () => {
  it('ejecuta los pasos en orden y pasa cada uno por la puerta con su herramienta', async () => {
    ran.length = 0;
    const b = build();
    const out = await run(b.tool, [
      { tool: 'uno', args: { q: 'a' } },
      { tool: 'dos', args: { q: 'b' } },
    ]);
    expect(ran).toEqual(['uno:a', 'dos:b']);
    expect(b.checked.map((c) => c.tool)).toEqual(['uno', 'dos']);
    expect(out).toContain('uno dice a');
    expect(out).toContain('Hechos los 2 pasos');
  });

  it('un paso bloqueado por la puerta para la secuencia y no corre ni él ni los siguientes', async () => {
    ran.length = 0;
    const b = build({ deny: 'dos' });
    const out = await run(b.tool, [
      { tool: 'uno', args: { q: 'a' } },
      { tool: 'dos', args: { q: 'b' } },
      { tool: 'uno', args: { q: 'c' } },
    ]);
    expect(ran).toEqual(['uno:a']);
    expect(out).toContain('paso 2 de 3');
    expect(out).toContain('NO se ejecutaron');
    expect(out).toContain('no permitido');
  });

  it('un fallo para la secuencia y se avisa a la puerta como error', async () => {
    ran.length = 0;
    const settled: Array<[string, boolean]> = [];
    const b = build({ settled });
    const out = await run(b.tool, [
      { tool: 'malo', args: { q: 'a' } },
      { tool: 'uno', args: { q: 'b' } },
    ]);
    expect(ran).toEqual(['malo:a']);
    expect(settled).toEqual([['malo', true]]);
    expect(out).toContain('falló (roto)');
  });

  it('argumentos que no cuadran con el esquema no llegan a la puerta ni a la herramienta', async () => {
    ran.length = 0;
    const b = build();
    const out = await run(b.tool, [{ tool: 'uno', args: { q: { x: 1 } } }]);
    expect(ran).toEqual([]);
    expect(b.checked).toEqual([]);
    expect(out).toContain('argumentos inválidos');
  });

  it('no se llama a sí misma, ni done, ni una herramienta que no existe', async () => {
    for (const name of ['varias', 'done', 'preguntar', 'delegate', 'fantasma']) {
      ran.length = 0;
      const b = build();
      const out = await run(b.tool, [{ tool: name, args: { q: 'x' } }]);
      expect(ran).toEqual([]);
      expect(b.checked).toEqual([]);
      expect(out).toContain('no disponible');
    }
  });

  it('el esquema limita el número de pasos', () => {
    const b = build();
    const params = b.tool.parameters as { properties: { pasos: { maxItems: number } } };
    expect(params.properties.pasos.maxItems).toBe(MULTI_MAX_STEPS);
  });
});

describe('varias en la puerta real', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pa-multi-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it('la llamada exterior no pregunta, y un paso con efecto sí pregunta por sí mismo', async () => {
    const asked: string[] = [];
    const gate = new Gate({
      dbPath: join(dir, 'g.db'),
      grantWindowMs: 0,
      approver: (c: ToolCall) => {
        asked.push(c.tool);
        return false;
      },
    });
    const outer = await gate.check('s1', {
      tool: 'varias',
      args: { pasos: [{ tool: 'fantasma', args: {} }] },
      actor: 'local',
    });
    expect(outer, outer.reason).toMatchObject({ verdict: 'allow' });
    expect(asked).toEqual([]);
    const inner = await gate.check('s1', { tool: 'fantasma', args: {}, actor: 'local' });
    expect(inner.verdict).toBe('deny');
    expect(asked).toEqual(['fantasma']);
  });
});
