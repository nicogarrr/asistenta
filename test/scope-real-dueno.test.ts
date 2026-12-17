import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ownerBrowserProfileKey } from '../src/browser/service.js';
import { GoalStore } from '../src/goals/store.js';
import { MemoryStore, panelMemoryEntries, panelMemoryReadScopes } from '../src/memory.js';
import { isOwnerPrivateScope } from '../src/owner-scope.js';
import { panelContextoDeHilos } from '../src/webui/contexto.js';
import { ownerGoals } from '../src/webui/goals.js';
import { editarMetaPanel } from '../src/webui/panel-edit.js';

describe('clave real telegram:<cuenta>:<id> del dueño (y la antigua sigue valiendo)', () => {
  it('isOwnerPrivateScope: privado sí; grupo, otro, prefijo y vacío no', () => {
    for (const ok of [
      'telegram:main:42',
      'telegram:main:42#main',
      'telegram:main:42#viajes',
      'telegram:otra:42#x',
      'telegram:main:42:7#tema',
      'telegram:main:42:7',
      'telegram:dm:42',
      'telegram:dm:42#main',
    ]) {
      expect(isOwnerPrivateScope(ok, 42), ok).toBe(true);
    }
    for (const no of [
      'telegram:main:421#main',
      'telegram:main:4#main',
      'telegram:main:-42#main',
      'telegram:main:-10042',
      'telegram:group:42',
      'telegram:group:42#main',
      'telegram:dm:421#main',
      'telegram:dm:99',
      'whatsapp:main:42',
      'local',
      '',
    ]) {
      expect(isOwnerPrivateScope(no, 42), no).toBe(false);
    }
    expect(isOwnerPrivateScope('telegram:main:42', '')).toBe(false);
  });

  it('perfil del navegador compartido: hilos del DM con clave real o antigua', () => {
    expect(ownerBrowserProfileKey('telegram:main:42#main', 42)).toBe('dueno');
    expect(ownerBrowserProfileKey('telegram:main:42#viajes', 42)).toBe('dueno');
    expect(ownerBrowserProfileKey('telegram:dm:42#main', 42)).toBe('dueno');
    expect(ownerBrowserProfileKey('telegram:main:42', 42)).toBeUndefined(); // sin hilo, como antes
    expect(ownerBrowserProfileKey('telegram:main:43#main', 42)).toBeUndefined();
    expect(ownerBrowserProfileKey('telegram:main:421#main', 42)).toBeUndefined();
    expect(ownerBrowserProfileKey('telegram:main:-100123#main', 42)).toBeUndefined();
    expect(ownerBrowserProfileKey('telegram:group:42#main', 42)).toBeUndefined();
    expect(ownerBrowserProfileKey('telegram:main:42#main', null)).toBeUndefined();
  });

  it('metas del panel: las del dueño con cualquiera de las dos formas, nunca grupo ni ajeno', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new GoalStore({ db });
      const mk = (scope: string) =>
        store.propose({
          scope,
          title: scope,
          verbatim: scope,
          plan: [{ text: 'a', done: false }],
          cadence: '0 9 * * *',
        });
      for (const s of [
        'telegram:main:42#main',
        'telegram:dm:42#viajes',
        'telegram:main:43#main',
        'telegram:main:-100777#main',
        'telegram:group:42#main',
        'telegram:main:421#main',
      ]) {
        mk(s);
      }
      expect(
        ownerGoals(store, 42)
          .map((g) => g.scope)
          .sort(),
      ).toEqual(['telegram:dm:42#viajes', 'telegram:main:42#main']);
    } finally {
      db.close();
    }
  });

  it('memoria del panel sin ámbito: lee lo antiguo y lo que Telegram guarda con la clave real', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-scope-real-'));
    try {
      const memory = new MemoryStore(dir, { porTema: true });
      memory.remember('telegram:dm:42#main', 'dato antiguo', { tema: 'casa' });
      memory.remember('telegram:main:42#main', 'dato real', { tema: 'casa' });
      memory.remember('telegram:main:42#viajes', 'dato de otro hilo', { tema: 'casa' });
      memory.remember('telegram:main:43#main', 'dato ajeno', { tema: 'casa' });
      memory.remember('telegram:main:-100777#main', 'dato grupo', { tema: 'casa' });
      memory.remember('telegram:main:421#main', 'dato prefijo', { tema: 'casa' });
      expect(panelMemoryReadScopes(memory, undefined, 42).sort()).toEqual([
        'telegram:dm:42#main',
        'telegram:main:42#main',
      ]);
      expect(
        panelMemoryEntries(memory, undefined, 42)
          .map((e) => e.text)
          .sort(),
      ).toEqual(['dato antiguo', 'dato real']);
      // con ámbito elegido no se mezcla nada
      expect(panelMemoryEntries(memory, 'telegram:main:43#main', 42).map((e) => e.text)).toEqual([
        'dato ajeno',
      ]);
      // sin dueño: solo `local`
      expect(panelMemoryReadScopes(memory, undefined, undefined)).toEqual(['local']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('editar una meta desde el panel: la del dueño con clave real sí; grupo y ajena, 404', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new GoalStore({ db });
      const mk = (scope: string) =>
        store.propose({
          scope,
          title: scope,
          verbatim: scope,
          plan: [{ text: 'a', done: false }],
          cadence: '0 9 * * *',
        });
      const mia = mk('telegram:main:42#main');
      const vieja = mk('telegram:dm:42#main');
      const grupo = mk('telegram:main:-100777#main');
      const ajena = mk('telegram:main:421#main');
      const deps = { store, ownerId: 42, run: async () => ({ text: 'ok' }) };
      expect((await editarMetaPanel(deps as never, mia.id, 'pausar')).estado).not.toBe(404);
      expect((await editarMetaPanel(deps as never, vieja.id, 'pausar')).estado).not.toBe(404);
      expect((await editarMetaPanel(deps as never, grupo.id, 'pausar')).estado).toBe(404);
      expect((await editarMetaPanel(deps as never, ajena.id, 'pausar')).estado).toBe(404);
    } finally {
      db.close();
    }
  });
});

describe('panel Contexto con clave real', () => {
  it('detalla los hilos privados del dueño (real y antigua); grupo y ajenos solo se cuentan', () => {
    const hilo = (chatKey: string, name: string) =>
      ({
        chatKey,
        name,
        label: name,
        active: false,
        agent: {
          modelId: 'm',
          compactions: 0,
          compaction: { triggerTokens: 1 },
          agent: { state: { tools: [], messages: [], model: { contextWindow: 10 } } },
        },
      }) as never;
    const r = panelContextoDeHilos(
      [
        hilo('telegram:main:42', 'real'),
        hilo('telegram:dm:42', 'antiguo'),
        hilo('telegram:main:-100777', 'grupo'),
        hilo('telegram:main:421', 'ajeno'),
      ],
      42,
      1000,
      {},
    );
    expect(r.hilos.map((h) => h.titulo).sort()).toEqual(['antiguo', 'real']);
    expect(r.otros).toBe(2);
  });
});
