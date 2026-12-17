import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { GoalStore } from '../src/goals/store.js';
import { createOwnerGoalsReader, ownerGoals } from '../src/webui/goals.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';

describe('panel goals read-only', () => {
  it('returns explicit unavailable during startup, then serves the initialized store', async () => {
    const reader = createOwnerGoalsReader();
    const deps: WebUiDeps = {
      token: 'test-only',
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({}),
      goals: () => reader.read(),
    };
    const ui = await startWebUi(deps);
    try {
      const headers = { Authorization: 'Bearer test-only' };
      expect(reader.read()).toBeNull();
      const early = await fetch(`${ui.url}/api/goals`, { headers });
      expect(early.status).toBe(503);
      expect(await early.json()).toEqual({ error: 'Objetivos aún no disponibles' });
      reader.initialize({ list: () => [] }, 12);
      const ready = await fetch(`${ui.url}/api/goals`, { headers });
      expect(ready.status).toBe(200);
      expect(await ready.json()).toEqual([]);
    } finally {
      await ui.close();
    }
  });
  it('filters exact owner chats, preserves threads and omits verbatim', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new GoalStore({ db });
      for (const scope of [
        'telegram:dm:12#main',
        'telegram:dm:12#viaje',
        'telegram:dm:123#main',
        'telegram:group:12#main',
      ])
        store.propose({
          scope,
          title: '<img onerror=alert(1)>',
          verbatim: 'private original',
          plan: [{ text: 'Paso', done: false }],
          cadence: '0 9 * * *',
        });
      const before = store.list();
      const result = ownerGoals(store, 12);
      expect(result).toHaveLength(2);
      expect(result.map((g) => g.thread).sort()).toEqual(['main', 'viaje']);
      expect(result.find((g) => g.thread === 'main')?.panelChatAvailable).toBe(true);
      expect(result.find((g) => g.thread === 'viaje')?.panelChatAvailable).toBe(false);
      expect(JSON.stringify(result)).not.toContain('private original');
      expect(store.list()).toEqual(before);
      expect(() => ownerGoals(store, undefined)).toThrow();
    } finally {
      db.close();
    }
  });
  it('only links the exact panel scope or the connected Telegram account of the verified owner', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new GoalStore({ db });
      const ambitos = [
        ['panel', 'telegram:dm:12#main'],
        ['mismo bot', 'telegram:main:12#main'],
        ['mismo bot con hilo', 'telegram:main:12:8#t8'],
        ['otro bot del propietario', 'telegram:otra:12#main'],
        ['otro hilo del panel', 'telegram:dm:12#viaje'],
        ['otro usuario', 'telegram:main:123#main'],
        ['grupo con id negativo', 'telegram:main:-12#main'],
        ['grupo anterior', 'telegram:group:12#main'],
      ] as const;
      for (const [title, scope] of ambitos) {
        const g = store.propose({
          scope,
          title,
          verbatim: 'dato privado sin exponer',
          plan: [{ text: 'Paso', done: false }],
          cadence: '0 9 * * *',
        });
        store.activate(g.id, null);
        store.block(g.id, '¿A o B?');
      }
      const bot = { account: 'main', username: 'AsistentaPrueba_bot' };
      const resultado = ownerGoals(store, 12, bot);
      expect(resultado).toHaveLength(5);
      expect(resultado.filter((g) => g.panelChatAvailable).map((g) => g.title)).toEqual(['panel']);
      expect(
        resultado
          .filter((g) => g.telegramAnswer)
          .map((g) => g.title)
          .sort(),
      ).toEqual(['mismo bot', 'mismo bot con hilo']);
      expect(resultado.find((g) => g.title === 'mismo bot')?.telegramAnswer).toEqual({
        bot: bot.username,
      });
      expect(
        ownerGoals(store, 12, { ...bot, username: '../otro' }).find((g) => g.title === 'mismo bot')
          ?.telegramAnswer,
      ).toEqual({ bot: null });
      expect(ownerGoals(store, 123, bot).map((g) => g.title)).toEqual(['otro usuario']);
      expect(() => ownerGoals(store, undefined, bot)).toThrow();

      const ui = await startWebUi({
        token: 'test-only',
        status: () => ({}),
        sessions: () => [],
        memory: () => [],
        auditVerify: () => ({}),
        goals: () => ownerGoals(store, 12, bot),
      });
      try {
        const request = (token: string) =>
          fetch(`${ui.url}/api/goals?owner=123`, {
            headers: { Authorization: `Bearer ${token}` },
          });
        const ajeno = await request('token-distinto');
        expect(ajeno.status).toBe(401);
        expect(await ajeno.text()).not.toContain('AsistentaPrueba_bot');
        const res = await request('test-only');
        expect(res.status).toBe(200);
        const texto = await res.text();
        expect(texto).not.toContain('otro usuario');
        expect(texto).not.toContain('grupo');
        expect(texto).not.toContain('dato privado sin exponer');
        expect(JSON.parse(texto)).toEqual(resultado);
      } finally {
        await ui.close();
      }
    } finally {
      db.close();
    }
  });

  it('requires Bearer, ignores caller scope and never accepts writes', async () => {
    let calls = 0;
    const deps: WebUiDeps = {
      token: 'test-only',
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({}),
      goals: () => {
        calls++;
        return [{ id: 'owned' }];
      },
    };
    const ui = await startWebUi(deps);
    try {
      expect((await fetch(`${ui.url}/api/goals`)).status).toBe(401);
      expect(calls).toBe(0);
      const res = await fetch(`${ui.url}/api/goals?scope=foreign`, {
        headers: { Authorization: 'Bearer test-only' },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual([{ id: 'owned' }]);
      expect(
        (
          await fetch(`${ui.url}/api/goals`, {
            method: 'POST',
            headers: { Authorization: 'Bearer test-only' },
          })
        ).status,
      ).toBe(405);
      expect(calls).toBe(1);
    } finally {
      await ui.close();
    }
  });
  it('returns unavailable when not wired and opaque error when owner cannot resolve', async () => {
    const deps: WebUiDeps = {
      token: 'test-only',
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({}),
    };
    for (const configured of [false, true]) {
      const ui = await startWebUi({
        ...deps,
        ...(configured
          ? {
              goals: () => {
                throw new Error('secret');
              },
            }
          : {}),
      });
      try {
        const res = await fetch(`${ui.url}/api/goals`, {
          headers: { Authorization: 'Bearer test-only' },
        });
        expect(res.status).toBe(configured ? 500 : 503);
        expect(await res.text()).not.toContain('secret');
      } finally {
        await ui.close();
      }
    }
  });
});
