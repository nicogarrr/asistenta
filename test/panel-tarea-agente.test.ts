import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TaskBoard } from '../src/tasks/board.js';
import { renderPage } from '../src/webui/page.js';
import { editarTareaPanel } from '../src/webui/panel-edit.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';
import { panelTareas } from '../src/webui/tareas.js';

const DUENO = 42;
const PRIV = 'telegram:main:42';
const now = () => new Date(2026, 9, 28, 9, 0);

function tablero() {
  const board = new TaskBoard(
    join(mkdtempSync(join(tmpdir(), 'pa-panel-ag-')), 'tareas.json'),
    now,
  );
  board.add(PRIV, 'mirar vuelos', '2026-10-29');
  board.add(PRIV, 'pagar IBI', '2026-10-29');
  board.add('telegram:main:-100777', 'del grupo', '2026-10-29');
  board.add('telegram:main:43', 'de otra persona', '2026-10-29');
  return board;
}

describe('panel: pasar una tarea al agente', () => {
  it('la deja en cola, sin tocar su estado, con el chatKey real del dueño', () => {
    const board = tablero();
    const r = editarTareaPanel({ board, ownerId: DUENO }, 1, 'agente');
    expect(r).toEqual({ ok: true, mensaje: '«mirar vuelos» pasada al agente.' });
    expect(board.all().find((t) => t.id === 1)?.agent?.phase).toBe('queued');
    expect(board.all().find((t) => t.id === 1)?.status).toBe('pendiente');
  });

  it('una hecha o una que el agente ya tiene da 409; una ajena, 404; sin dueño, 503', () => {
    const board = tablero();
    board.setStatus(2, 'hecho');
    expect(editarTareaPanel({ board, ownerId: DUENO }, 2, 'agente').estado).toBe(409);
    editarTareaPanel({ board, ownerId: DUENO }, 1, 'agente');
    expect(editarTareaPanel({ board, ownerId: DUENO }, 1, 'agente').estado).toBe(409);
    board.agentClaim(1);
    expect(editarTareaPanel({ board, ownerId: DUENO }, 1, 'agente').estado).toBe(409);
    expect(editarTareaPanel({ board, ownerId: DUENO }, 3, 'agente').estado).toBe(404);
    expect(editarTareaPanel({ board, ownerId: DUENO }, 4, 'agente').estado).toBe(404);
    expect(board.all().find((t) => t.id === 3)?.agent).toBeUndefined();
    expect(editarTareaPanel({ board, ownerId: undefined }, 1, 'agente').estado).toBe(503);
  });

  it('con el resultado ya dado (done) o un fallo, se puede volver a pasar', () => {
    const board = tablero();
    board.toAgent(1);
    board.agentClaim(1);
    board.agentDone(1, 'Hay uno a 80 €');
    expect(editarTareaPanel({ board, ownerId: DUENO }, 1, 'agente').ok).toBe(true);
    expect(board.all().find((t) => t.id === 1)?.agent?.phase).toBe('queued');
  });

  it('la tarjeta enseña el estado del agente y solo de lo del dueño', () => {
    const board = tablero();
    board.toAgent(1);
    board.toAgent(2);
    board.agentClaim(2);
    board.agentAsk(2, '¿Cuánto?');
    const filas = panelTareas(board, DUENO).tareas;
    expect(filas.map((f) => [f.titulo, f.agenteFase, f.agente])).toEqual([
      ['mirar vuelos', 'queued', 'en cola con el agente'],
      ['pagar IBI', 'needs_help', 'el agente te pregunta: ¿Cuánto?'],
    ]);
    expect(JSON.stringify(panelTareas(board, DUENO))).not.toMatch(/grupo|otra persona/);
  });

  it('el texto del agente en la tarjeta va a una línea y recortado', () => {
    const board = tablero();
    board.toAgent(1);
    board.agentClaim(1);
    board.agentAsk(1, `${'q'.repeat(300)}\nlínea dos`);
    const fila = panelTareas(board, DUENO).tareas.find((t) => t.id === 1);
    expect(fila?.agente).not.toContain('\n');
    expect((fila?.agente ?? '').length).toBeLessThan(200);
  });

  it('una tarea sin agente no trae campos de agente', () => {
    const fila = panelTareas(tablero(), DUENO).tareas[0];
    expect(fila).not.toHaveProperty('agente');
    expect(fila).not.toHaveProperty('agenteFase');
  });

  it('la página trae el botón «Al agente» solo para lo que no está con el agente', () => {
    const html = renderPage();
    expect(html).toContain("'/api/tareas/' + t.id + '/agente'");
    expect(html).toContain('Al agente');
    expect(html).toContain(
      "if (!t.agenteFase || t.agenteFase === 'done' || t.agenteFase === 'failed') {",
    );
  });
});

describe('panel: ruta HTTP real', () => {
  function servir(panelEdit: boolean) {
    const board = tablero();
    const auditoria: string[] = [];
    const deps: WebUiDeps = {
      token: 'test-only',
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({}),
      panelEdit,
      taskPanel: (id, accion) => editarTareaPanel({ board, ownerId: DUENO }, id, accion),
      panelAudit: (action, target) => {
        auditoria.push(`${action} ${target}`);
      },
    };
    return { board, deps, auditoria };
  }
  const post = (url: string, token = 'test-only') =>
    fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: '{}' });

  it('200 y registro en el ledger; 404 de una ajena; 409 la segunda vez', async () => {
    const { board, deps, auditoria } = servir(true);
    const ui = await startWebUi(deps);
    try {
      expect((await post(`${ui.url}/api/tareas/1/agente`)).status).toBe(200);
      expect(board.all().find((t) => t.id === 1)?.agent?.phase).toBe('queued');
      expect((await post(`${ui.url}/api/tareas/1/agente`)).status).toBe(409);
      expect((await post(`${ui.url}/api/tareas/3/agente`)).status).toBe(404);
      expect(auditoria).toEqual(['panel:tarea:agente tarea:1']);
    } finally {
      await ui.close();
    }
  });

  it('con PA_PANEL_EDIT apagado, 403; sin Bearer, 401; no cambia nada', async () => {
    const { board, deps } = servir(false);
    const ui = await startWebUi(deps);
    try {
      expect((await post(`${ui.url}/api/tareas/1/agente`)).status).toBe(403);
      expect((await post(`${ui.url}/api/tareas/1/agente`, 'otro')).status).toBe(401);
      expect(board.all().find((t) => t.id === 1)?.agent).toBeUndefined();
    } finally {
      await ui.close();
    }
  });
});
