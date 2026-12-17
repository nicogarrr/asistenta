import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { afterEach, describe, expect, it } from 'vitest';
import { retryRecoveryNote } from '../src/core/retry.js';
import { boundSubagentContext, SUBAGENT_MAX_CONTEXT_CHARS } from '../src/core/subagent.js';
import { LOADED_TOOL_IDLE_TURNS, MAX_LOADED_TOOLS, ToolLoadout } from '../src/core/toolset.js';
import { DEFAULT_FETCH_MAX_CHARS } from '../src/tools/fetch.js';
import { listTool, MAX_LIST_ENTRIES } from '../src/tools/fs.js';
import { OutputCollector } from '../src/tools/shell.js';

const tool = (name: string) =>
  ({
    name,
    label: name,
    description: name,
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
  }) as unknown as AgentTool;

// Nombres diferidos reales del catálogo (grupo organizacion + otros).
const DEFERRED = [
  'rutina',
  'latido',
  'tareas',
  'temas',
  'objetivo',
  'compromisos',
  'gestion',
  'delegate',
  'decision',
  'skills',
  'browser',
  'correo',
  'shell',
  'computer',
];

describe('ToolLoadout: presupuesto de cargadas', () => {
  it('cargar por encima del tope desaloja la menos recientemente pedida', () => {
    const l = new ToolLoadout(['read', ...DEFERRED].map(tool));
    for (const n of DEFERRED.slice(0, MAX_LOADED_TOOLS)) l.load(n);
    expect(l.loaded).toHaveLength(MAX_LOADED_TOOLS);
    l.load('browser');
    expect(l.loaded).toHaveLength(MAX_LOADED_TOOLS);
    expect(l.loaded).not.toContain('rutina');
    expect(l.loaded).toContain('browser');
    // La desalojada se puede recargar: el cargador sigue presente.
    expect(l.active().map((t) => t.name)).toContain('cargar_herramienta');
    expect(l.load('rutina')).toBe(true);
    expect(l.loaded).toContain('rutina');
  });

  it('volver a pedir una cargada la protege del desalojo', async () => {
    const l = new ToolLoadout(['read', ...DEFERRED].map(tool));
    for (const n of DEFERRED.slice(0, MAX_LOADED_TOOLS)) l.load(n);
    const loader = l.active().find((t) => t.name === 'cargar_herramienta') as AgentTool;
    await loader.execute('1', { nombre: 'rutina' } as never);
    l.load('browser');
    expect(l.loaded).toContain('rutina');
    expect(l.loaded).not.toContain('latido');
  });

  it('un grupo no se desaloja a sí mismo aunque supere el tope', () => {
    const l = new ToolLoadout(['read', ...DEFERRED].map(tool));
    l.load('browser');
    const added = l.loadGroup('organizacion');
    expect(added.length).toBeGreaterThan(0);
    for (const n of added) expect(l.loaded).toContain(n);
  });

  it('lo no vuelto a pedir caduca tras los turnos de inactividad', () => {
    const l = new ToolLoadout(['read', 'browser', 'correo'].map(tool));
    l.load('browser');
    for (let i = 0; i <= LOADED_TOOL_IDLE_TURNS; i++) l.active();
    expect(l.loaded).not.toContain('browser');
    expect(l.active().map((t) => t.name)).toContain('cargar_herramienta');
  });

  it('loadFor refresca la caducidad de lo que el mensaje vuelve a pedir', () => {
    const l = new ToolLoadout(['read', 'browser'].map(tool));
    l.load('browser');
    for (let i = 0; i < LOADED_TOOL_IDLE_TURNS - 1; i++) l.active();
    l.loadFor('mira renfe.com otra vez');
    for (let i = 0; i < LOADED_TOOL_IDLE_TURNS - 1; i++) l.active();
    expect(l.loaded).toContain('browser');
  });
});

describe('salidas acotadas sin perder el dato decisivo', () => {
  const originalDir = process.cwd();
  let dir: string | undefined;
  afterEach(() => {
    process.chdir(originalDir);
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('list acota directorios enormes con cabeza, cola y conteo', async () => {
    dir = mkdtempSync(join(tmpdir(), 'pa-list-'));
    for (let i = 0; i < MAX_LIST_ENTRIES + 100; i++) {
      writeFileSync(join(dir, `f${String(i).padStart(4, '0')}.txt`), 'x');
    }
    process.chdir(dir);
    const r = (await listTool.execute('1', { path: '.' } as never)) as {
      content: { text: string }[];
      details: { count: number; omitted: number };
    };
    const text = r.content[0]?.text ?? '';
    expect(r.details.count).toBe(MAX_LIST_ENTRIES + 100);
    expect(r.details.omitted).toBe(100);
    expect(text).toContain('f0000.txt');
    expect(text).toContain(`f${String(MAX_LIST_ENTRIES + 99).padStart(4, '0')}.txt`);
    expect(text).toContain('100 entradas omitidas');
    expect(text.length).toBeLessThan(6_000);
  });

  it('list no toca directorios normales', async () => {
    dir = mkdtempSync(join(tmpdir(), 'pa-list-'));
    writeFileSync(join(dir, 'a.txt'), 'x');
    process.chdir(dir);
    const r = (await listTool.execute('1', { path: '.' } as never)) as {
      content: { text: string }[];
    };
    expect(r.content[0]?.text).toBe('a.txt');
  });

  it('shell: stdout+stderr acotados conservan el error de la cola', () => {
    const log = `${Array.from({ length: 2000 }, (_, i) => `[${i}] building module-${i} ok`).join('\n')}\nERR! build failed: XYZ\n`;
    const out = new OutputCollector();
    out.push(Buffer.from(log));
    const err = new OutputCollector();
    err.push(Buffer.from(log));
    expect(out.text()).toContain('ERR! build failed: XYZ');
    // Dos flujos a la vez quedan junto al tope genérico de resultado (16k,
    // marcadores incluidos); con 6 KB por extremo sumaban ~24,8k medidos.
    expect(out.text().length + err.text().length).toBeLessThanOrEqual(17_000);
  });

  it('fetch por defecto queda bajo el recorte genérico de 16k', () => {
    expect(DEFAULT_FETCH_MAX_CHARS).toBeLessThan(16_000);
  });
});

describe('subagente y reintento acotados', () => {
  it('contexto largo se recorta cabeza+cola con nota, no se rechaza', () => {
    const ctx = `INICIO ${'a'.repeat(6000)} FINAL-DECISIVO`;
    const bounded = boundSubagentContext(ctx);
    expect(bounded.length).toBeLessThanOrEqual(SUBAGENT_MAX_CONTEXT_CHARS);
    expect(bounded).toContain('INICIO');
    expect(bounded).toContain('FINAL-DECISIVO');
    expect(bounded).toContain('omitidos');
    expect(boundSubagentContext('corto')).toBe('corto');
  });

  it('la nota de reintento acota acciones larguísimas', () => {
    const note = retryRecoveryNote([{ tool: 'shell', action: 'x'.repeat(2000), ok: true }]);
    expect(note.length).toBeLessThan(600);
    expect(note).toContain('shell');
    expect(note).toContain('…');
  });
});
