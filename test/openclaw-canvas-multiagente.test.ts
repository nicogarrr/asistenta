import { describe, expect, it } from 'vitest';
import { CANVAS_PROTOCOL_VERSION, validateCanvasMessage } from '../src/canvas/protocol.js';
import { CanvasStore } from '../src/canvas/store.js';
import { AgentRegistry } from '../src/multiagente/bindings.js';
import { LaneQueue } from '../src/multiagente/lanes.js';
import {
  channelSessionKey,
  cronSessionKey,
  isThreadOf,
  mainSessionKey,
  parseSessionKey,
  sessionBelongsToAgent,
  subagentSessionKey,
} from '../src/multiagente/session-key.js';
import { SubagentCoordinator } from '../src/multiagente/subagentes.js';

const SESSION = 'agent:main:telegram:direct:12345';

function present(revision: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'canvas.present',
    version: CANVAS_PROTOCOL_VERSION,
    sessionKey: SESSION,
    canvasId: 'resumen',
    revision,
    panels: [
      {
        id: 'estado',
        title: 'Estado',
        components: [
          { kind: 'heading', text: 'Hoy', level: 2 },
          { kind: 'metric', label: 'Tareas', value: '3' },
          { kind: 'list', items: ['Correo', 'Agenda'] },
          { kind: 'button', actionId: 'confirmar' },
        ],
        actions: [
          {
            id: 'confirmar',
            label: 'Confirmar',
            fields: [{ name: 'nota', type: 'string', maxLength: 20 }],
          },
        ],
      },
    ],
    ...extra,
  };
}

describe('canvas: protocolo validado sin HTML arbitrario', () => {
  it('acepta un present declarativo y lo guarda por sesión', () => {
    const store = new CanvasStore();
    const result = store.apply(present(1));
    expect(result.ok).toBe(true);
    expect(store.get(SESSION)?.panels[0]?.title).toBe('Estado');
  });

  it('rechaza componentes html/script/iframe y texto con HTML o javascript:', () => {
    for (const component of [
      { kind: 'html', html: '<b>hola</b>' },
      { kind: 'script', code: 'alert(1)' },
      { kind: 'iframe', src: 'https://example.com' },
      { kind: 'text', text: '<img src=x onerror=alert(1)>' },
      { kind: 'text', text: 'javascript:alert(1)' },
    ]) {
      const message = present(1, {
        panels: [{ id: 'p', title: 'P', components: [component] }],
      });
      const validated = validateCanvasMessage(message);
      expect(validated.ok, JSON.stringify(component)).toBe(false);
    }
  });

  it('rechaza botones sin acción declarada, paneles duplicados y versión mala', () => {
    const sinAccion = present(1, {
      panels: [{ id: 'p', title: 'P', components: [{ kind: 'button', actionId: 'inventada' }] }],
    });
    expect(validateCanvasMessage(sinAccion).ok).toBe(false);

    const duplicado = present(1);
    (duplicado.panels as unknown[]).push((duplicado.panels as unknown[])[0]);
    expect(validateCanvasMessage(duplicado).ok).toBe(false);

    expect(validateCanvasMessage(present(1, { version: 99 })).ok).toBe(false);
    expect(validateCanvasMessage({ type: 'canvas.eval' }).ok).toBe(false);
  });

  it('una revisión obsoleta no pisa el canvas nuevo; patch y dismiss funcionan', () => {
    const store = new CanvasStore();
    expect(store.apply(present(2)).ok).toBe(true);
    const stale = store.apply(present(1));
    expect(stale).toMatchObject({ ok: false, stale: true });

    const patch = store.apply({
      type: 'canvas.patch',
      version: CANVAS_PROTOCOL_VERSION,
      sessionKey: SESSION,
      canvasId: 'resumen',
      revision: 3,
      upsertPanels: [{ id: 'extra', title: 'Extra', components: [{ kind: 'divider' }] }],
      removePanelIds: ['estado'],
    });
    expect(patch.ok).toBe(true);
    expect(store.get(SESSION)?.panels.map((p) => p.id)).toEqual(['extra']);

    const dismiss = store.apply({
      type: 'canvas.dismiss',
      version: CANVAS_PROTOCOL_VERSION,
      sessionKey: SESSION,
      canvasId: 'resumen',
      revision: 4,
    });
    expect(dismiss.ok).toBe(true);
    expect(store.get(SESSION)?.dismissed).toBe(true);
  });

  it('acciones: solo las declaradas, payload tipado y eventId idempotente', () => {
    const store = new CanvasStore();
    store.apply(present(1));
    const action = {
      type: 'canvas.action',
      version: CANVAS_PROTOCOL_VERSION,
      sessionKey: SESSION,
      canvasId: 'resumen',
      panelId: 'estado',
      actionId: 'confirmar',
      eventId: 'evt-1',
      payload: { nota: 'vale' },
    };
    const first = store.dispatchAction(action);
    expect(first).toMatchObject({ ok: true, event: { payload: { nota: 'vale' } } });
    expect(store.dispatchAction(action)).toMatchObject({ ok: true, duplicate: true });

    expect(store.dispatchAction({ ...action, eventId: 'evt-2', actionId: 'borrar-todo' }).ok).toBe(
      false,
    );
    expect(store.dispatchAction({ ...action, eventId: 'evt-3', payload: { nota: 42 } }).ok).toBe(
      false,
    );
    expect(store.dispatchAction({ ...action, eventId: 'evt-4', payload: { otro: 'x' } }).ok).toBe(
      false,
    );
    expect(
      store.dispatchAction({
        ...action,
        eventId: 'evt-5',
        payload: { nota: 'x'.repeat(21) },
      }).ok,
    ).toBe(false);
  });
});

describe('session keys jerárquicas', () => {
  it('construye y parsea main/canal/hilo/subagente/cron', () => {
    expect(mainSessionKey('main')).toBe('agent:main:main');
    const direct = channelSessionKey({
      agentId: 'main',
      channel: 'telegram',
      kind: 'direct',
      id: '12345',
    });
    expect(direct).toBe(SESSION);
    const thread = channelSessionKey({
      agentId: 'main',
      channel: 'telegram',
      kind: 'group',
      id: 'grupo1',
      threadId: 'hilo9',
    });
    expect(parseSessionKey(thread)).toMatchObject({
      agentId: 'main',
      scope: 'telegram',
      kind: 'group',
      id: 'grupo1',
      threadId: 'hilo9',
    });
    expect(isThreadOf(thread, 'agent:main:telegram:group:grupo1')).toBe(true);
    expect(parseSessionKey(subagentSessionKey('main', 'sub-1'))).toMatchObject({
      kind: 'subagent',
      id: 'sub-1',
    });
    expect(parseSessionKey(cronSessionKey('main', 'resumen-diario'))).toMatchObject({
      kind: 'cron',
    });
  });

  it('rechaza claves mal formadas o que se cuelan en otro agente', () => {
    for (const bad of [
      '',
      'main',
      'agent:main',
      'agent:Main:main',
      'agent:main:telegram:direct',
      'agent:main:telegram:direct:../otro',
      'agent:main:telegram:direct:1:thread',
      'agent:main:desconocido:direct:1:extra:2',
      'user:main:main',
    ]) {
      expect(parseSessionKey(bad), bad).toBeUndefined();
    }
    expect(sessionBelongsToAgent(SESSION, 'main')).toBe(true);
    expect(sessionBelongsToAgent(SESSION, 'otro')).toBe(false);
    expect(() =>
      channelSessionKey({ agentId: 'a/b', channel: 'web', kind: 'direct', id: '1' }),
    ).toThrow();
  });
});

describe('lanes: serie por sesión, paralelo solo explícito', () => {
  it('serializa dentro de la sesión y paraleliza entre sesiones', async () => {
    const lanes = new LaneQueue();
    const order: string[] = [];
    const task = (name: string, ms: number) => async () => {
      order.push(`start:${name}`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`end:${name}`);
      return name;
    };
    const results = await Promise.all([
      lanes.enqueue(SESSION, task('a', 30)),
      lanes.enqueue(SESSION, task('b', 0)),
      lanes.enqueue('agent:main:web:direct:9', task('c', 0)),
    ]);
    expect(results).toEqual(['a', 'b', 'c']);
    // b espera a a (misma sesión); c no espera a nadie (otra sesión).
    expect(order.indexOf('start:b')).toBeGreaterThan(order.indexOf('end:a'));
    expect(order.indexOf('start:c')).toBeLessThan(order.indexOf('end:a'));
  });

  it('una lane nombrada con maxConcurrent corre en paralelo y un fallo no la atasca', async () => {
    const lanes = new LaneQueue();
    let running = 0;
    let peak = 0;
    const job = async (fail: boolean) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 10));
      running -= 1;
      if (fail) throw new Error('boom');
      return 'ok';
    };
    const settled = await Promise.allSettled([
      lanes.enqueue(SESSION, () => job(true), { lane: 'media', maxConcurrent: 3 }),
      lanes.enqueue(SESSION, () => job(false), { lane: 'media', maxConcurrent: 3 }),
      lanes.enqueue(SESSION, () => job(false), { lane: 'media', maxConcurrent: 3 }),
      lanes.enqueue(SESSION, async () => 'después del fallo'),
    ]);
    expect(peak).toBe(3);
    expect(settled.map((s) => s.status)).toEqual([
      'rejected',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]);
    await lanes.drain();
    expect(lanes.stats()).toEqual([]);
  });
});

describe('bindings: agente aislado por canal/cuenta/par', () => {
  const registry = new AgentRegistry(
    [
      { id: 'main', workspaceDir: '/tmp/pa/main/ws', stateDir: '/tmp/pa/main/state' },
      {
        id: 'trabajo',
        workspaceDir: '/tmp/pa/trabajo/ws',
        stateDir: '/tmp/pa/trabajo/state',
        toolsAllow: ['correo', 'agenda'],
        toolsDeny: ['agenda'],
      },
    ],
    [
      { agentId: 'trabajo', match: { channel: 'telegram', accountId: 'empresa' } },
      {
        agentId: 'main',
        match: { channel: 'telegram', accountId: 'empresa', peerKind: 'direct', peerId: 'jefe' },
      },
    ],
    'main',
  );

  it('gana el binding más específico; sin binding, el por defecto', () => {
    expect(registry.resolveAgent({ channel: 'telegram', accountId: 'empresa' }).id).toBe('trabajo');
    expect(
      registry.resolveAgent({
        channel: 'telegram',
        accountId: 'empresa',
        peerKind: 'direct',
        peerId: 'jefe',
      }).id,
    ).toBe('main');
    expect(registry.resolveAgent({ channel: 'web' }).id).toBe('main');
  });

  it('aislamiento: sesiones, rutas y herramientas del agente', () => {
    const ctx = registry.context('trabajo');
    expect(() => ctx.assertOwnsSession('agent:trabajo:telegram:direct:1')).not.toThrow();
    expect(() => ctx.assertOwnsSession(SESSION)).toThrow(/no pertenece/);
    expect(ctx.workspacePath('notas', 'hoy.md')).toBe('/tmp/pa/trabajo/ws/notas/hoy.md');
    expect(() => ctx.workspacePath('..', 'main', 'secreto')).toThrow(/fuera/);
    expect(() => ctx.statePath('/etc/passwd')).toThrow(/fuera/);
    expect(ctx.canUseTool('correo')).toBe(true);
    expect(ctx.canUseTool('agenda')).toBe(false); // deny gana a allow
    expect(ctx.canUseTool('shell')).toBe(false); // fuera de la allowlist
  });

  it('rechaza agentes que comparten workspace o estado', () => {
    expect(
      () =>
        new AgentRegistry([
          { id: 'a', workspaceDir: '/tmp/x', stateDir: '/tmp/a-state' },
          { id: 'b', workspaceDir: '/tmp/x', stateDir: '/tmp/b-state' },
        ]),
    ).toThrow(/workspace compartido/);
  });
});

describe('subagentes: spawn/announce con presupuesto', () => {
  it('lanza con session key hija, anuncia al padre y liquida el presupuesto', async () => {
    const announcements: string[] = [];
    const coordinator = new SubagentCoordinator({
      runner: async ({ task }) => ({ text: `hecho: ${task}`, usage: { tokens: 40, toolCalls: 2 } }),
      parentBudget: { maxTokens: 100, maxToolCalls: 10 },
      onAnnounce: (a) => announcements.push(`${a.childId}:${a.status}:${a.text}`),
    });
    const { record, done } = coordinator.spawn({
      parentSessionKey: SESSION,
      task: 'revisa el correo',
      label: 'correo',
      budget: { maxTokens: 60, maxToolCalls: 5 },
    });
    expect(record.sessionKey).toMatch(/^agent:main:subagent:sub-/);
    expect(record.status).toBe('running');
    const finished = await done;
    expect(finished).toMatchObject({ status: 'done', resultText: 'hecho: revisa el correo' });
    expect(announcements).toEqual([`${record.id}:done:hecho: revisa el correo`]);
    expect(coordinator.drainAnnouncements(SESSION)).toHaveLength(1);
    expect(coordinator.drainAnnouncements(SESSION)).toHaveLength(0);
    // Reservó 60, gastó 40: al padre le quedan cargados 40.
    expect(coordinator.parentUsage(SESSION)).toEqual({ tokens: 40, toolCalls: 2 });
  });

  it('sin presupuesto del padre no lanza; pasarse marca budget-exceeded', async () => {
    const coordinator = new SubagentCoordinator({
      runner: async () => ({ text: 'caro', usage: { tokens: 999, toolCalls: 1 } }),
      parentBudget: { maxTokens: 100, maxToolCalls: 10 },
    });
    expect(() =>
      coordinator.spawn({
        parentSessionKey: SESSION,
        task: 'grande',
        budget: { maxTokens: 101, maxToolCalls: 1 },
      }),
    ).toThrow(/presupuesto del padre agotado/);

    const { done } = coordinator.spawn({
      parentSessionKey: SESSION,
      task: 'caro',
      budget: { maxTokens: 50, maxToolCalls: 5 },
    });
    expect((await done).status).toBe('budget-exceeded');
  });

  it('techo de profundidad, de hijos vivos y timeout con anuncio', async () => {
    const coordinator = new SubagentCoordinator({
      runner: () => new Promise(() => {}),
      maxDepth: 1,
      maxChildrenPerParent: 1,
    });
    expect(() =>
      coordinator.spawn({
        parentSessionKey: subagentSessionKey('main', 'sub-padre'),
        task: 'nieto',
        budget: { maxTokens: 10, maxToolCalls: 1 },
        depth: 1,
      }),
    ).toThrow(/profundidad máxima/);

    const { done } = coordinator.spawn({
      parentSessionKey: SESSION,
      task: 'lenta',
      budget: { maxTokens: 10, maxToolCalls: 1, timeoutMs: 20 },
    });
    expect(() =>
      coordinator.spawn({
        parentSessionKey: SESSION,
        task: 'otra',
        budget: { maxTokens: 10, maxToolCalls: 1 },
      }),
    ).toThrow(/demasiados subagentes vivos/);
    expect((await done).status).toBe('timeout');
    expect(coordinator.drainAnnouncements(SESSION)[0]?.status).toBe('timeout');
  });

  it('un runner que falla anuncia failed, no se traga el error', async () => {
    const coordinator = new SubagentCoordinator({
      runner: async () => {
        throw new Error('sin red');
      },
    });
    const { done } = coordinator.spawn({
      parentSessionKey: SESSION,
      task: 'x',
      budget: { maxTokens: 10, maxToolCalls: 1 },
    });
    expect(await done).toMatchObject({ status: 'failed', error: 'sin red' });
  });
});
