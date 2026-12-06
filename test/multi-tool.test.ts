import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { afterAll, describe, expect, it } from 'vitest';
import { Type } from '../src/core/lazy-schema.js';
import { Gate, type ToolCall } from '../src/permissions.js';
import { createMultiTool, MULTI_MAX_STEPS, MULTI_STEP_CHARS } from '../src/tools/multi.js';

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

interface BuildOpts {
  deny?: string;
  settled?: Array<[string, boolean]>;
  guard?: (tool: string) => string | null;
  /** Aborta la señal mientras la puerta decide. */
  abortDuringCheck?: AbortController;
  /** Herramienta que devuelve isError sin lanzar. */
  softError?: string;
}

function build(opts: BuildOpts = {}) {
  const soft = {
    name: 'blando',
    label: 'blando',
    description: 'devuelve isError sin lanzar',
    parameters: Type.Object({ q: Type.String() }),
    execute: async (_id: string, a: { q: string }) => {
      ran.push(`blando:${a.q}`);
      return { content: [{ type: 'text', text: 'fallo suave' }], details: {}, isError: true };
    },
  } as unknown as AgentTool;
  const tools = [
    soft,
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
      guard: opts.guard ? (t) => (opts.guard as (t: string) => string | null)(t) : undefined,
      check: async (c) => {
        checked.push(c);
        opts.abortDuringCheck?.abort();
        return c.tool === opts.deny
          ? { verdict: 'deny', reason: 'no permitido' }
          : { verdict: 'allow', reason: 'ok' };
      },
      settle: (c, e) => opts.settled?.push([c.tool, e]),
      actor: 'local',
    }),
  };
}
const run = async (t: ReturnType<typeof build>['tool'], pasos: unknown[], signal?: AbortSignal) =>
  ((await t.execute('x', { pasos } as never, signal)).content[0] as { text: string }).text;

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
    const params = b.tool.parameters as unknown as { properties: { pasos: { maxItems: number } } };
    expect(params.properties.pasos.maxItems).toBe(MULTI_MAX_STEPS);
  });
});

describe('varias: control del turno', () => {
  it('si el turno se aborta mientras la puerta decide, el paso permitido NO se ejecuta', async () => {
    ran.length = 0;
    const settled: Array<[string, boolean]> = [];
    const ac = new AbortController();
    const b = build({ abortDuringCheck: ac, settled });
    const out = await run(
      b.tool,
      [
        { tool: 'uno', args: { q: 'a' } },
        { tool: 'dos', args: { q: 'b' } },
      ],
      ac.signal,
    );
    expect(ran).toEqual([]);
    expect(settled).toEqual([['uno', true]]);
    expect(out).toContain('cancelado');
  });

  it('un resultado con isError (sin lanzar) para la secuencia y la puerta lo cuenta como fallo', async () => {
    ran.length = 0;
    const settled: Array<[string, boolean]> = [];
    const b = build({ settled });
    const out = await run(b.tool, [
      { tool: 'uno', args: { q: 'a' } },
      { tool: 'blando', args: { q: 'b' } },
      { tool: 'dos', args: { q: 'c' } },
    ]);
    expect(ran).toEqual(['uno:a', 'blando:b']);
    expect(settled).toEqual([
      ['uno', false],
      ['blando', true],
    ]);
    expect(out).toContain('devolvió un error');
    expect(out).toContain('NO se ejecutaron');
  });

  it('cada paso pasa por la guarda de bucles; si ordena parar, ese paso ni llega a la puerta', async () => {
    ran.length = 0;
    const seen: string[] = [];
    const b = build({
      guard: (t) => {
        seen.push(t);
        return seen.length >= 3 ? 'Te detuve por bucle. Más texto' : null;
      },
    });
    const out = await run(b.tool, [
      { tool: 'uno', args: { q: 'a' } },
      { tool: 'uno', args: { q: 'a' } },
      { tool: 'uno', args: { q: 'a' } },
      { tool: 'uno', args: { q: 'a' } },
    ]);
    expect(seen).toEqual(['uno', 'uno', 'uno']);
    expect(ran).toEqual(['uno:a', 'uno:a']);
    expect(b.checked).toHaveLength(2);
    expect(out).toContain('guarda de bucles');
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
  it('el recorte de un paso largo no deja medio emoji (surrogate suelto) antes de «…»', async () => {
    const largo = {
      name: 'largo',
      label: 'largo',
      description: 'texto largo',
      parameters: Type.Object({ q: Type.String() }),
      // El emoji (2 unidades UTF-16) cae justo a caballo del limite de recorte.
      execute: async () => ({
        content: [{ type: 'text', text: `${'x'.repeat(MULTI_STEP_CHARS - 1)}🎤 y mas texto` }],
        details: {},
      }),
    } as unknown as AgentTool;
    const tool = createMultiTool({
      tools: () => [largo],
      check: async () => ({ verdict: 'allow', reason: 'ok' }),
      settle: () => {},
      actor: 'local',
    });
    const out = await run(tool as never, [{ tool: 'largo', args: { q: 'a' } }]);
    expect(out).toContain('… [recortado]');
    expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(out)).toBe(false);
  });
});
