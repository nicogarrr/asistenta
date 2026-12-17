// biome-ignore assist/source/organizeImports: orden de carga exigido - fija PA_STATE_DIR antes de que paths.ts cargue
import { FACTORY_TEST_STATE_DIR } from './factory-test-env.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { commandFromCallback } from '../src/channels/telegram-shared.js';
import {
  barraAvance,
  idCorto,
  metasComando,
  metasDelChat,
  metasVista,
  parseMetasOrden,
  resolverMeta,
} from '../src/goals/metas.js';
import { type Goal, GoalStore, MAX_ACTIVE_GOALS } from '../src/goals/store.js';
import { createGoalTool } from '../src/tools/goal.js';

afterAll(() => {
  rmSync(FACTORY_TEST_STATE_DIR, { recursive: true, force: true });
});

const CHAT = 'telegram:dm:42';
const SCOPE = `${CHAT}#main`;

function setup() {
  const goals = new GoalStore({
    db: new DatabaseSync(join(mkdtempSync(join(tmpdir(), 'pa-metas-')), 'g.db')),
  });
  const rutinas: Array<{ name: string; enabled: boolean }> = [];
  const borradas: string[] = [];
  const llamadas: string[] = [];
  const nueva = (title: string, scope = SCOPE, pasos = 3): Goal =>
    goals.propose({
      scope,
      title,
      verbatim: `quiero ${title}`,
      plan: Array.from({ length: pasos }, (_, i) => ({ text: `paso ${i + 1}`, done: false })),
      cadence: '0 9 * * *',
    });
  const deps = {
    list: () => goals.list(),
    run: async (goal: Goal, action: 'activar' | 'pausar' | 'reanudar' | 'cancelar') => {
      llamadas.push(`${action}:${goal.id}`);
      const tool = createGoalTool({
        goals,
        scopeOf: () => goal.scope,
        store: {
          saveRoutine: (r) => {
            rutinas.push({ name: r.name, enabled: r.enabled !== false });
            return {} as never;
          },
          deleteRoutine: (_s, n) => {
            borradas.push(n);
            return true;
          },
        },
        sync: () => {},
        workstreams: { create: () => 'w', update: () => {}, forget: () => {} },
        humanRepliedAfter: () => false,
      });
      try {
        const out = await tool.execute('m', { action, id: goal.id } as never);
        return {
          text: out.content.map((c) => ('text' in c ? c.text : '')).join('\n'),
          error: out.isError === true,
        };
      } catch (err) {
        return { text: err instanceof Error ? err.message : String(err), error: true };
      }
    },
  };
  return { goals, nueva, deps, rutinas, borradas, llamadas };
}

describe('/metas: avance y botones sin pasar por el modelo', () => {
  it('barraAvance: nunca «llena» con algo pendiente, llena solo si todo está hecho', () => {
    expect(barraAvance([])).toBe('sin plan');
    expect(barraAvance([{ done: false }, { done: false }])).toBe('░░░░░░░░ 0/2');
    expect(barraAvance([{ done: true }, { done: false }])).toBe('▓▓▓▓░░░░ 1/2');
    const casiTodo = Array.from({ length: 20 }, (_, i) => ({ done: i < 19 }));
    expect(barraAvance(casiTodo)).toBe('▓▓▓▓▓▓▓░ 19/20');
    expect(barraAvance([{ done: true }, { done: true }])).toBe('▓▓▓▓▓▓▓▓ 2/2');
  });

  it('la vista lista solo las metas vivas de ESTE chat, con avance y botones por estado', () => {
    const { goals, nueva } = setup();
    const a = nueva('aprender inglés');
    const b = nueva('mudanza');
    const ajena = nueva('de otro chat', 'telegram:dm:99#main');
    const cerrada = nueva('ya hecha');
    goals.activate(a.id, null);
    goals.pause(a.id);
    goals.activate(cerrada.id, null);
    goals.complete(cerrada.id);
    const vivas = metasDelChat(goals.list(), CHAT);
    expect(vivas.map((g) => g.title)).toEqual(['aprender inglés', 'mudanza']);
    const v = metasVista(vivas);
    expect(v.text).toContain('Tus metas (2)');
    expect(v.text).not.toContain('de otro chat');
    expect(v.text).not.toContain('ya hecha');
    expect(v.text).toContain('⏸ en pausa');
    expect(v.text).toContain('propuesta, espera tu sí');
    const cmds = v.buttons.map((x) => commandFromCallback(x.action));
    expect(cmds).toEqual([
      `/metas reanudar ${idCorto(a)}`,
      `/metas cancelar ${idCorto(a)}`,
      `/metas activar ${idCorto(b)}`,
      `/metas cancelar ${idCorto(b)}`,
    ]);
    expect(ajena.id).toBeDefined();
  });

  it('sin metas: lo dice y no inventa botones', () => {
    const v = metasVista([]);
    expect(v.buttons).toEqual([]);
    expect(v.text).toContain('No tienes metas');
  });

  it('una meta bloqueada enseña su pregunta y no ofrece reanudar', () => {
    const { goals, nueva } = setup();
    const g = nueva('viaje');
    goals.activate(g.id, null);
    goals.block(g.id, '¿Hotel o apartamento?');
    const v = metasVista(metasDelChat(goals.list(), CHAT));
    expect(v.text).toContain('¿Hotel o apartamento?');
    expect(v.buttons.map((b) => commandFromCallback(b.action))).toEqual([
      `/metas cancelar ${idCorto(g)}`,
    ]);
  });

  it('parseMetasOrden y resolverMeta: solo acciones conocidas, prefijo único', () => {
    expect(parseMetasOrden('')).toEqual({ kind: 'lista' });
    expect(parseMetasOrden('pausar abcd1234')).toEqual({
      kind: 'accion',
      accion: 'pausar',
      id: 'abcd1234',
    });
    for (const mal of ['borrar abcd1234', 'pausar', 'pausar ab', 'pausar a b c']) {
      expect(parseMetasOrden(mal).kind, mal).toBe('mal');
    }
    const { nueva } = setup();
    const a = nueva('a');
    const b = nueva('b');
    expect(resolverMeta([a, b], idCorto(a))?.id).toBe(a.id);
    expect(resolverMeta([a, b], 'ab')).toBeNull();
    expect(resolverMeta([a, b], '0000')).toBeNull();
    // Dos ids que comparten prefijo: no se elige ninguno. Un prefijo de 1 a 3 caracteres tampoco vale.
    const x = { ...a, id: 'abcd0001-aaaa' };
    const y = { ...b, id: 'abcd0002-bbbb' };
    expect(resolverMeta([x, y], 'abcd')).toBeNull();
    expect(resolverMeta([x, y], 'abcd0001')?.id).toBe(x.id);
    expect(resolverMeta([x], 'a')).toBeNull();
    expect(resolverMeta([x], 'abc')).toBeNull();
    expect(resolverMeta([x], 'abcd')?.id).toBe(x.id);
  });

  it('activar pide confirmación y NO activa; solo «activarsi» activa, con sus efectos', async () => {
    const { goals, nueva, deps, rutinas, llamadas } = setup();
    const g = nueva('mudanza');
    const pide = await metasComando(`activar ${idCorto(g)}`, CHAT, deps);
    expect(pide.text).toContain('Vas a activar «mudanza»');
    expect(pide.text).toContain('quiero mudanza');
    expect(pide.text).toContain('1. paso 1');
    expect(pide.buttons.map((b) => commandFromCallback(b.action))).toContain(
      `/metas activarsi ${idCorto(g)}`,
    );
    expect(goals.read(g.id)?.status).toBe('proposed');
    expect(llamadas).toEqual([]);
    const hecho = await metasComando(`activarsi ${idCorto(g)}`, CHAT, deps);
    expect(hecho.text).toContain('activado');
    expect(goals.read(g.id)?.status).toBe('active');
    expect(rutinas).toEqual([{ name: expect.stringContaining(g.id), enabled: true }]);
  });

  it('cancelar pide confirmación; «cancelarsi» cancela y borra la rutina', async () => {
    const { goals, nueva, deps, borradas } = setup();
    const g = nueva('mudanza');
    goals.activate(g.id, null);
    const pide = await metasComando(`cancelar ${idCorto(g)}`, CHAT, deps);
    expect(pide.text).toContain('¿Cancelar «mudanza»?');
    expect(goals.read(g.id)?.status).toBe('active');
    await metasComando(`cancelarsi ${idCorto(g)}`, CHAT, deps);
    expect(goals.read(g.id)?.status).toBe('cancelled');
    expect(borradas).toHaveLength(1);
  });

  it('pausar y reanudar cambian el estado y la rutina', async () => {
    const { goals, nueva, deps, rutinas } = setup();
    const g = nueva('mudanza');
    goals.activate(g.id, null);
    await metasComando(`pausar ${idCorto(g)}`, CHAT, deps);
    expect(goals.read(g.id)?.status).toBe('paused');
    await metasComando(`reanudar ${idCorto(g)}`, CHAT, deps);
    expect(goals.read(g.id)?.status).toBe('active');
    expect(rutinas.map((r) => r.enabled)).toEqual([false, true]);
  });

  it('una meta bloqueada sí se puede cancelar con confirmación', async () => {
    const { goals, nueva, deps } = setup();
    const g = nueva('viaje');
    goals.activate(g.id, null);
    goals.block(g.id, '¿Hotel o apartamento?');
    await metasComando(`cancelarsi ${idCorto(g)}`, CHAT, deps);
    expect(goals.read(g.id)?.status).toBe('cancelled');
  });

  it('una meta BLOQUEADA no se reanuda desde /metas (ni llega a la herramienta)', async () => {
    const { goals, nueva, deps, llamadas } = setup();
    const g = nueva('viaje');
    goals.activate(g.id, null);
    goals.block(g.id, '¿Hotel o apartamento?');
    const r = await metasComando(`reanudar ${idCorto(g)}`, CHAT, deps);
    expect(r.text).toContain('Respóndeme en el chat');
    expect(goals.read(g.id)?.status).toBe('blocked');
    expect(llamadas).toEqual([]);
  });

  it('un segundo toque sobre una meta que ya cambió no hace nada raro (estado viejo)', async () => {
    const { goals, nueva, deps, llamadas } = setup();
    const g = nueva('mudanza');
    goals.activate(g.id, null);
    const r = await metasComando(`activarsi ${idCorto(g)}`, CHAT, deps);
    expect(r.text).toContain('ya no aplica');
    expect(llamadas).toEqual([]);
    const p = await metasComando(`reanudar ${idCorto(g)}`, CHAT, deps);
    expect(p.text).toContain('ya no aplica');
  });

  it('una meta de otro chat no se toca aunque se conozca su id', async () => {
    const { goals, nueva, deps, llamadas } = setup();
    const ajena = nueva('ajena', 'telegram:dm:99#main');
    const r = await metasComando(`cancelarsi ${idCorto(ajena)}`, CHAT, deps);
    expect(r.text).toContain('no es de este chat');
    expect(goals.read(ajena.id)?.status).toBe('proposed');
    expect(llamadas).toEqual([]);
  });

  it('el tope de metas activas se respeta y se cuenta como error, no como éxito', async () => {
    const { goals, nueva, deps } = setup();
    for (let i = 0; i < MAX_ACTIVE_GOALS; i++) goals.activate(nueva(`activa ${i}`).id, null);
    const extra = nueva('una más');
    const r = await metasComando(`activarsi ${idCorto(extra)}`, CHAT, deps);
    expect(r.text).toContain('No se pudo');
    expect(goals.read(extra.id)?.status).toBe('proposed');
  });

  it('los botones caben en el callback de Telegram y vuelven como la misma orden', () => {
    const { nueva } = setup();
    const g = nueva('x');
    const v = metasVista([g]);
    expect(v.buttons.length).toBeGreaterThan(0);
    for (const b of v.buttons) expect(b.action.length).toBeLessThanOrEqual(64);
  });

  it('cli.ts: /metas es solo del dueño y está registrado', () => {
    const cli = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');
    expect(cli).toContain("{ names: ['metas']");
    const varios = readFileSync(
      new URL('../src/daemon/comandos-varios.ts', import.meta.url),
      'utf8',
    );
    const i = varios.indexOf('const cmdMetas');
    expect(varios.slice(i, i + 400)).toContain('isOwnerDm(inbound, vigilanteOwnerId)');
    expect(cli).toContain('humanRepliedAfter: () => false');
  });
});
