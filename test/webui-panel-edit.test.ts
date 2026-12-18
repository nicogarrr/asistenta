import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { Routine } from '../src/db.js';
import { GOAL_ROUTINE_PREFIX } from '../src/goals/runner.js';
import { type Goal, GoalStore } from '../src/goals/store.js';
import { TaskBoard } from '../src/tasks/board.js';
import { REMINDER_PREFIX } from '../src/tools/reminder.js';
import { renderPage } from '../src/webui/page.js';
import {
  editarMetaPanel,
  editarRutinaPanel,
  editarTareaPanel,
  type MetaPanelAccion,
} from '../src/webui/panel-edit.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';

const DUENO = 7;
const OTRO = 'telegram:dm:99#main';
const MIO = `telegram:dm:${DUENO}#main`;

/** La herramienta `objetivo` reducida al almacén: sus reglas, sin modelo. */
function runReal(store: GoalStore) {
  return async (goal: Goal, action: MetaPanelAccion, paso?: number) => {
    try {
      if (action === 'pausar') store.pause(goal.id);
      else if (action === 'reanudar') store.resume(goal.id);
      else if (action === 'cancelar') store.cancel(goal.id);
      else if (action === 'avance') {
        const plan = goal.plan.map((s, i) => (i === (paso ?? 0) - 1 ? { ...s, done: true } : s));
        store.updatePlan(goal.id, plan);
      }
      return { text: 'hecho', error: false };
    } catch (err) {
      return { text: err instanceof Error ? err.message : String(err), error: true };
    }
  };
}

function meta(store: GoalStore, scope: string, title = 'meta'): Goal {
  return store.propose({
    scope,
    title,
    verbatim: title,
    plan: [
      { text: 'paso uno', done: false },
      { text: 'paso dos', done: false },
    ],
    cadence: '0 9 * * *',
  });
}

function tablero(): TaskBoard {
  const board = new TaskBoard(
    join(mkdtempSync(join(tmpdir(), 'pa-panel-edit-')), 'tareas.json'),
    () => new Date(2026, 9, 28, 9, 0), // miércoles 28-10-2026
  );
  board.add(`telegram:dm:${DUENO}`, 'llamar al banco', '2026-10-29', '10:00');
  board.add(`telegram:dm:${DUENO}`, 'sacar la basura', '2026-10-29', undefined, 'semanal');
  board.add('telegram:group:-5', 'cosa del grupo', '2026-10-29');
  board.add(`telegram:dm:99`, 'de otra persona', '2026-10-29');
  return board;
}

function rutina(over: Partial<Routine>): Routine {
  return {
    id: 'r1',
    scope: MIO,
    name: 'resumen',
    kind: 'schedule',
    params: null,
    steps: null,
    prompt: 'resume el día',
    schedule: '0 8 * * *',
    enabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    lastRunAt: null,
    ...over,
  };
}

describe('panel editable: metas', () => {
  it('pausa una meta activa del dueño y reanuda una pausada', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new GoalStore({ db });
      const g = meta(store, MIO);
      store.activate(g.id, null);
      expect(
        (await editarMetaPanel({ store, ownerId: DUENO, run: runReal(store) }, g.id, 'pausar')).ok,
      ).toBe(true);
      expect(store.read(g.id)?.status).toBe('paused');
      expect(
        (await editarMetaPanel({ store, ownerId: DUENO, run: runReal(store) }, g.id, 'reanudar'))
          .ok,
      ).toBe(true);
      expect(store.read(g.id)?.status).toBe('active');
    } finally {
      db.close();
    }
  });

  it('un id de otro chat o inexistente da 404 y no toca nada', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new GoalStore({ db });
      const ajena = meta(store, OTRO);
      const r = await editarMetaPanel(
        { store, ownerId: DUENO, run: runReal(store) },
        ajena.id,
        'pausar',
      );
      expect(r).toEqual({ ok: false, mensaje: expect.any(String), estado: 404 });
      expect(store.read(ajena.id)?.status).toBe('proposed');
      expect(
        (
          await editarMetaPanel(
            { store, ownerId: DUENO, run: runReal(store) },
            'no-existe',
            'pausar',
          )
        ).estado,
      ).toBe(404);
    } finally {
      db.close();
    }
  });

  it('cancelar exige el segundo toque', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new GoalStore({ db });
      const g = meta(store, MIO);
      store.activate(g.id, null);
      const deps = { store, ownerId: DUENO, run: runReal(store) };
      expect((await editarMetaPanel(deps, g.id, 'cancelar')).estado).toBe(409);
      expect(store.read(g.id)?.status).toBe('active');
      expect((await editarMetaPanel(deps, g.id, 'cancelar', { confirmado: true })).ok).toBe(true);
      expect(store.read(g.id)?.status).toBe('cancelled');
    } finally {
      db.close();
    }
  });

  it('pausar una meta bloqueada no la reanuda ni la mueve', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new GoalStore({ db });
      const g = meta(store, MIO);
      store.activate(g.id, null);
      store.block(g.id, '¿qué hago con esto?');
      expect(store.read(g.id)?.status).toBe('blocked');
      const deps = { store, ownerId: DUENO, run: runReal(store) };
      expect((await editarMetaPanel(deps, g.id, 'pausar')).estado).toBe(409);
      expect(store.read(g.id)?.status).toBe('blocked');
      // Reanudarla tampoco: espera tu respuesta en el chat, no un toque.
      const r = await editarMetaPanel(deps, g.id, 'reanudar');
      expect(r.estado).toBe(409);
      expect(r.mensaje).toMatch(/Respóndeme en el chat/);
      expect(store.read(g.id)?.status).toBe('blocked');
    } finally {
      db.close();
    }
  });

  it('reanudar con 3 activas choca con el tope', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new GoalStore({ db });
      const [a, b, c] = [meta(store, MIO, 'a'), meta(store, MIO, 'b'), meta(store, MIO, 'c')];
      const d = meta(store, MIO, 'd');
      for (const g of [a, b, d]) store.activate(g.id, null);
      store.pause(d.id);
      store.activate(c.id, null);
      // Ahora hay 3 activas (a, b, c) y d en pausa: reanudarla es la cuarta.
      const r = await editarMetaPanel(
        { store, ownerId: DUENO, run: runReal(store) },
        d.id,
        'reanudar',
      );
      expect(r.estado).toBe(409);
      expect(r.mensaje).toMatch(/3 objetivos activos/);
      expect(store.read(d.id)?.status).toBe('paused');
    } finally {
      db.close();
    }
  });

  it('marca un paso; paso fuera de rango da 400 y en meta cerrada 409', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new GoalStore({ db });
      const g = meta(store, MIO);
      store.activate(g.id, null);
      const deps = { store, ownerId: DUENO, run: runReal(store) };
      expect((await editarMetaPanel(deps, g.id, 'avance', { paso: 1 })).ok).toBe(true);
      expect(store.read(g.id)?.plan[0]?.done).toBe(true);
      expect((await editarMetaPanel(deps, g.id, 'avance', { paso: 3 })).estado).toBe(400);
      expect((await editarMetaPanel(deps, g.id, 'avance', { paso: 0 })).estado).toBe(400);
      store.complete(g.id);
      expect((await editarMetaPanel(deps, g.id, 'avance', { paso: 2 })).estado).toBe(409);
      expect(store.read(g.id)?.plan[1]?.done).toBe(false);
    } finally {
      db.close();
    }
  });

  it('sin dueño configurado no edita (503)', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      const store = new GoalStore({ db });
      const g = meta(store, MIO);
      expect(
        (await editarMetaPanel({ store, ownerId: undefined, run: runReal(store) }, g.id, 'pausar'))
          .estado,
      ).toBe(503);
    } finally {
      db.close();
    }
  });
});

describe('panel editable: tareas', () => {
  it('completa una pendiente y apunta la siguiente si se repite', () => {
    const board = tablero();
    const r = editarTareaPanel({ board, ownerId: DUENO }, 2, 'completar');
    expect(r.ok).toBe(true);
    expect(r.mensaje).toMatch(/La siguiente quedó para el 2026-11-05/);
    expect(board.all().find((t) => t.id === 2)?.status).toBe('hecho');
    expect(
      board.all().find((t) => t.title === 'sacar la basura' && t.status === 'pendiente')?.day,
    ).toBe('2026-11-05');
  });

  it('pospone a mañana; una hecha no se completa ni se pospone', () => {
    const board = tablero();
    expect(editarTareaPanel({ board, ownerId: DUENO }, 1, 'posponer')).toEqual({
      ok: true,
      mensaje: '«llamar al banco» pospuesta a mañana (2026-10-29).',
    });
    expect(board.all().find((t) => t.id === 1)?.day).toBe('2026-10-29');
    editarTareaPanel({ board, ownerId: DUENO }, 1, 'completar');
    expect(editarTareaPanel({ board, ownerId: DUENO }, 1, 'completar').estado).toBe(409);
    expect(editarTareaPanel({ board, ownerId: DUENO }, 1, 'posponer').estado).toBe(409);
  });

  it('una tarea de otro chat o del grupo da 404 y no se mueve', () => {
    const board = tablero();
    expect(editarTareaPanel({ board, ownerId: DUENO }, 3, 'completar').estado).toBe(404);
    expect(editarTareaPanel({ board, ownerId: DUENO }, 4, 'posponer').estado).toBe(404);
    expect(editarTareaPanel({ board, ownerId: DUENO }, 999, 'completar').estado).toBe(404);
    expect(board.all().find((t) => t.id === 3)?.status).toBe('pendiente');
  });
});

describe('panel editable: rutinas', () => {
  it('pausa y reanuda una rutina del dueño y avisa al runner', () => {
    const filas = [rutina({})];
    let syncs = 0;
    const deps = {
      list: () => filas,
      save: (r: Routine) => {
        filas[0] = r;
      },
      sync: () => {
        syncs++;
      },
      ownerId: DUENO,
    };
    expect(editarRutinaPanel(deps, 'resumen', 'pausar')).toEqual({
      ok: true,
      mensaje: 'Rutina «resumen» en pausa.',
    });
    expect(filas[0]?.enabled).toBe(false);
    expect(syncs).toBe(1);
    expect(editarRutinaPanel(deps, 'resumen', 'pausar').estado).toBe(409);
    expect(editarRutinaPanel(deps, 'resumen', 'reanudar').ok).toBe(true);
    expect(filas[0]?.enabled).toBe(true);
    expect(syncs).toBe(2);
  });

  it('no toca rutinas de objetivos, recordatorios ni de otros chats', () => {
    const filas = [
      rutina({ name: `${GOAL_ROUTINE_PREFIX}abc`, scope: MIO }),
      rutina({ name: `${REMINDER_PREFIX}pastilla`, scope: MIO }),
      rutina({ name: 'resumen', scope: OTRO }),
      rutina({ name: 'resumen', scope: 'telegram:group:-5#main' }),
    ];
    const deps = {
      list: () => filas,
      save: () => {
        throw new Error('no debería guardar');
      },
      sync: () => {
        throw new Error('no debería sincronizar');
      },
      ownerId: DUENO,
    };
    expect(editarRutinaPanel(deps, `${GOAL_ROUTINE_PREFIX}abc`, 'pausar').estado).toBe(404);
    expect(editarRutinaPanel(deps, `${REMINDER_PREFIX}pastilla`, 'pausar').estado).toBe(404);
    expect(editarRutinaPanel(deps, 'resumen', 'pausar').estado).toBe(404);
  });

  it('dos rutinas visibles con el mismo nombre no se elige ninguna (409)', () => {
    const filas = [rutina({ id: 'r1' }), rutina({ id: 'r2', scope: `telegram:dm:${DUENO}#viaje` })];
    expect(
      editarRutinaPanel(
        {
          list: () => filas,
          save: () => {
            throw new Error('no debería guardar');
          },
          sync: () => {
            throw new Error('no debería sincronizar');
          },
          ownerId: DUENO,
        },
        'resumen',
        'pausar',
      ).estado,
    ).toBe(409);
  });
});

describe('panel editable: rutas HTTP contra el router real', () => {
  function cableado(): {
    deps: WebUiDeps;
    store: GoalStore;
    board: TaskBoard;
    auditoria: Array<{ action: string; target: string }>;
    db: DatabaseSync;
  } {
    const db = new DatabaseSync(':memory:');
    const store = new GoalStore({ db });
    const board = tablero();
    const filas = [rutina({})];
    const auditoria: Array<{ action: string; target: string }> = [];
    const deps: WebUiDeps = {
      token: 'test-only',
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({}),
      panelEdit: true,
      goalPanel: (id, accion, opts) =>
        editarMetaPanel({ store, ownerId: DUENO, run: runReal(store) }, id, accion, opts),
      taskPanel: (id, accion) => editarTareaPanel({ board, ownerId: DUENO }, id, accion),
      routinePanel: (nombre, accion) =>
        editarRutinaPanel(
          {
            list: () => filas,
            save: (r) => {
              filas[0] = r;
            },
            sync: () => {},
            ownerId: DUENO,
          },
          nombre,
          accion,
        ),
      panelAudit: (action, target) => {
        auditoria.push({ action, target });
      },
    };
    return { deps, store, board, auditoria, db };
  }

  it('exige Bearer, respeta el flag y registra cada cambio en el ledger', async () => {
    const { deps, store, auditoria, db } = cableado();
    try {
      const g = meta(store, MIO);
      store.activate(g.id, null);
      const ui = await startWebUi(deps);
      try {
        const headers = { Authorization: 'Bearer test-only' };
        const ruta = `${ui.url}/api/goals/${g.id}/pausar`;
        expect((await fetch(ruta, { method: 'POST' })).status).toBe(401);
        expect(store.read(g.id)?.status).toBe('active');
        const ok = await fetch(ruta, { method: 'POST', headers, body: '{}' });
        expect(ok.status).toBe(200);
        expect(await ok.json()).toEqual({ ok: true, mensaje: expect.any(String) });
        expect(store.read(g.id)?.status).toBe('paused');
        // El 401 sin credenciales también queda auditado (PR6), sin secreto.
        expect(auditoria).toEqual([
          { action: 'webui:401', target: `/api/goals/${g.id}/pausar` },
          { action: 'panel:meta:pausar', target: g.id },
        ]);
        // Un POST a la colección sigue siendo 405, como antes.
        expect((await fetch(`${ui.url}/api/goals`, { method: 'POST', headers })).status).toBe(405);
      } finally {
        await ui.close();
      }
      // Con el flag apagado, 403 y nada cambia.
      const apagado = await startWebUi({ ...deps, panelEdit: false });
      try {
        const headers = { Authorization: 'Bearer test-only' };
        const r = await fetch(`${apagado.url}/api/goals/${g.id}/reanudar`, {
          method: 'POST',
          headers,
          body: '{}',
        });
        expect(r.status).toBe(403);
        expect(await r.json()).toEqual({ error: expect.stringMatching(/PA_PANEL_EDIT/) });
        expect(store.read(g.id)?.status).toBe('paused');
        expect(auditoria).toHaveLength(2);
      } finally {
        await apagado.close();
      }
    } finally {
      db.close();
    }
  });

  it('sin dep cableada responde 503; un id ajeno, 404', async () => {
    const { deps, store, db } = cableado();
    try {
      const ajena = meta(store, OTRO);
      const ui = await startWebUi({ ...deps, goalPanel: undefined });
      try {
        const headers = { Authorization: 'Bearer test-only' };
        expect(
          (
            await fetch(`${ui.url}/api/goals/${ajena.id}/pausar`, {
              method: 'POST',
              headers,
              body: '{}',
            })
          ).status,
        ).toBe(503);
      } finally {
        await ui.close();
      }
      const ui2 = await startWebUi(deps);
      try {
        const headers = { Authorization: 'Bearer test-only' };
        const r = await fetch(`${ui2.url}/api/goals/${ajena.id}/pausar`, {
          method: 'POST',
          headers,
          body: '{}',
        });
        expect(r.status).toBe(404);
        expect(store.read(ajena.id)?.status).toBe('proposed');
      } finally {
        await ui2.close();
      }
    } finally {
      db.close();
    }
  });

  it('cancelar exige confirmado y avance exige un paso válido; tareas y rutinas por HTTP', async () => {
    const { deps, store, board, auditoria, db } = cableado();
    try {
      const g = meta(store, MIO);
      store.activate(g.id, null);
      const ui = await startWebUi(deps);
      try {
        const headers = { Authorization: 'Bearer test-only', 'Content-Type': 'application/json' };
        const post = (ruta: string, cuerpo: unknown) =>
          fetch(`${ui.url}${ruta}`, { method: 'POST', headers, body: JSON.stringify(cuerpo) });
        expect((await post(`/api/goals/${g.id}/avance`, {})).status).toBe(400);
        expect((await post(`/api/goals/${g.id}/avance`, { paso: 9 })).status).toBe(400);
        expect((await post(`/api/goals/${g.id}/cancelar`, {})).status).toBe(409);
        expect(store.read(g.id)?.status).toBe('active');
        expect((await post(`/api/goals/${g.id}/cancelar`, { confirmado: true })).status).toBe(200);
        expect(store.read(g.id)?.status).toBe('cancelled');
        // En una meta cerrada, avance ya no admite ni pasos válidos.
        expect((await post(`/api/goals/${g.id}/avance`, { paso: 1 })).status).toBe(409);
        const hecha = await post('/api/tareas/1/completar', {});
        expect(hecha.status).toBe(200);
        expect(board.all().find((t) => t.id === 1)?.status).toBe('hecho');
        expect((await post('/api/tareas/3/completar', {})).status).toBe(404);
        expect((await post('/api/tareas/4/posponer', {})).status).toBe(404);
        const rutina = await post('/api/routines/pausar', { nombre: 'resumen' });
        expect(rutina.status).toBe(200);
        expect((await post('/api/routines/pausar', { nombre: 'no-existe' })).status).toBe(404);
        expect((await post('/api/routines/pausar', {})).status).toBe(400);
        expect(auditoria.map((a) => a.action)).toEqual([
          'panel:meta:cancelar',
          'panel:tarea:completar',
          'panel:rutina:pausar',
        ]);
      } finally {
        await ui.close();
      }
    } finally {
      db.close();
    }
  });

  it('la página trae los botones de metas, tareas y rutinas', () => {
    const html = renderPage();
    expect(html).toContain("'/pausar'");
    expect(html).toContain("'/reanudar'");
    expect(html).toContain("'/cancelar'");
    expect(html).toContain("'/avance'");
    expect(html).toContain("'/api/tareas/' + t.id + '/completar'");
    expect(html).toContain("'/api/tareas/' + t.id + '/posponer'");
    expect(html).toContain("'/api/routines/' + (rutina.activa ? 'pausar' : 'reanudar')");
    expect(html).toContain('¿Seguro? Toca otra vez para cancelar');
    expect(html).not.toContain('Solo lectura: para cambiar un objetivo');
    expect(html).not.toContain('Solo lectura: para apuntar o cambiar una tarea');
    expect(html).not.toContain('Solo lectura: para crear o cambiar una rutina');
  });
});
