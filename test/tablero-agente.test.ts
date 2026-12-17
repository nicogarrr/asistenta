import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TaskBoard } from '../src/tasks/board.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const SCOPE = 'telegram:main:42';
function montar() {
  const dir = mkdtempSync(join(tmpdir(), 'tablero-ag-'));
  dirs.push(dir);
  const file = join(dir, 'tareas.json');
  let t = Date.parse('2026-12-08T10:00:00Z');
  const board = new TaskBoard(file, () => {
    t += 1000;
    return new Date(t);
  });
  return { board, file };
}
const nueva = (b: TaskBoard, titulo = 'mirar vuelos a Lisboa') =>
  b.add(SCOPE, titulo, '2026-12-09');

describe('tablero: tareas para el agente (estado aparte, el estado de la tarea no cambia)', () => {
  it('pasarla al agente la deja en cola y no toca pendiente/hecho', () => {
    const { board } = montar();
    const t = nueva(board);
    const r = board.toAgent(t.id);
    expect(r?.agent?.phase).toBe('queued');
    expect(r?.status).toBe('pendiente');
    expect(board.all(SCOPE)[0]?.agent?.phase).toBe('queued');
  });

  it('una tarea hecha no se pasa al agente, ni una que no existe', () => {
    const { board } = montar();
    const t = nueva(board);
    board.setStatus(t.id, 'hecho');
    expect(board.toAgent(t.id)).toBeUndefined();
    expect(board.toAgent(999)).toBeUndefined();
  });

  it('pasarla dos veces no reinicia ni pisa una que ya trabaja', () => {
    const { board } = montar();
    const t = nueva(board);
    board.toAgent(t.id);
    board.agentClaim(t.id);
    expect(board.toAgent(t.id)?.agent?.phase).toBe('working');
  });

  it('nextForAgent da la más antigua en cola, solo una, y solo de ese chat si se pide', () => {
    const { board } = montar();
    const a = nueva(board, 'a');
    const b = nueva(board, 'b');
    const otro = board.add('telegram:main:7', 'ajena', '2026-12-09');
    board.toAgent(b.id);
    board.toAgent(a.id);
    board.toAgent(otro.id);
    expect(board.nextForAgent()?.id).toBe(b.id);
    expect(board.nextForAgent(SCOPE)?.id).toBe(b.id);
    expect(board.nextForAgent('telegram:main:7')?.id).toBe(otro.id);
    expect(board.nextForAgent('telegram:main:99')).toBeUndefined();
  });

  it('nextForAgent no ofrece las hechas ni las que ya trabajan', () => {
    const { board } = montar();
    const a = nueva(board, 'a');
    const b = nueva(board, 'b');
    board.toAgent(a.id);
    board.toAgent(b.id);
    board.setStatus(a.id, 'hecho');
    expect(board.nextForAgent()?.id).toBe(b.id);
    board.agentClaim(b.id);
    expect(board.nextForAgent()).toBeUndefined();
  });

  it('agentClaim solo sirve desde la cola: dos ticks no cogen la misma', () => {
    const { board } = montar();
    const t = nueva(board);
    expect(board.agentClaim(t.id)).toBeUndefined();
    board.toAgent(t.id);
    expect(board.agentClaim(t.id)?.agent?.phase).toBe('working');
    expect(board.agentClaim(t.id)).toBeUndefined();
  });

  it('flujo: trabajando → necesita ayuda → respuesta vuelve a la cola → listo con resultado', () => {
    const { board } = montar();
    const t = nueva(board);
    board.toAgent(t.id);
    board.agentClaim(t.id);
    const q = board.agentAsk(t.id, '¿Qué fechas?');
    expect(q?.agent).toMatchObject({ phase: 'needs_help', question: '¿Qué fechas?' });
    expect(board.agentAsk(t.id, 'otra')).toBeUndefined();
    const r = board.agentAnswer(t.id, 'del 20 al 24');
    expect(r?.agent).toMatchObject({ phase: 'queued', answer: 'del 20 al 24' });
    expect(r?.agent?.question).toBeUndefined();
    board.agentClaim(t.id);
    const d = board.agentDone(t.id, 'Hay un vuelo a 80 €');
    expect(d?.agent).toMatchObject({ phase: 'done', result: 'Hay un vuelo a 80 €' });
    expect(d?.status).toBe('pendiente');
  });

  it('las transiciones fuera de orden se rechazan', () => {
    const { board } = montar();
    const t = nueva(board);
    expect(board.agentDone(t.id, 'x')).toBeUndefined();
    expect(board.agentAnswer(t.id, 'x')).toBeUndefined();
    expect(board.agentFail(t.id, 'x')).toBeUndefined();
    board.toAgent(t.id);
    expect(board.agentDone(t.id, 'x')).toBeUndefined();
    expect(board.agentAsk(t.id, 'x')).toBeUndefined();
  });

  it('fallo guarda el motivo; cancelar quita lo del agente de cualquier fase', () => {
    const { board } = montar();
    const t = nueva(board);
    board.toAgent(t.id);
    board.agentClaim(t.id);
    expect(board.agentFail(t.id, 'sin red')?.agent).toMatchObject({
      phase: 'failed',
      error: 'sin red',
    });
    expect(board.agentCancel(t.id)?.agent).toBeUndefined();
    expect(board.all(SCOPE)[0]?.agent).toBeUndefined();
  });

  it('los textos del agente se recortan', () => {
    const { board } = montar();
    const t = nueva(board);
    board.toAgent(t.id);
    board.agentClaim(t.id);
    const d = board.agentDone(t.id, 'x'.repeat(5000));
    expect((d?.agent?.result ?? '').length).toBeLessThanOrEqual(2000);
  });

  it('un fichero de antes (sin agent) se lee igual, y un agent corrupto se descarta', () => {
    const { board, file } = montar();
    const base = {
      scope: SCOPE,
      title: 't',
      day: '2026-12-09',
      status: 'pendiente',
      createdAt: 'a',
      updatedAt: 'a',
    };
    writeFileSync(
      file,
      JSON.stringify({
        nextId: 4,
        tasks: [
          { id: 1, ...base },
          { id: 2, ...base, agent: { phase: 'inventada', at: 'a' } },
          { id: 3, ...base, agent: 'basura' },
        ],
      }),
    );
    const all = board.all(SCOPE);
    expect(all.map((t) => t.agent)).toEqual([undefined, undefined, undefined]);
    board.toAgent(1);
    expect(JSON.parse(readFileSync(file, 'utf8')).tasks[0].agent.phase).toBe('queued');
  });

  it('una repetida hecha no hereda lo del agente en la siguiente', () => {
    const { board } = montar();
    const t = board.add(SCOPE, 'revisar precios', '2026-12-09', undefined, 'semanal');
    board.toAgent(t.id);
    const r = board.setStatus(t.id, 'hecho');
    expect(r?.next?.agent).toBeUndefined();
  });

  it('con la misma hora de entrada en cola, gana el número más bajo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tablero-ag-'));
    dirs.push(dir);
    const board = new TaskBoard(join(dir, 'tareas.json'), () => new Date('2026-12-08T10:00:00Z'));
    const a = nueva(board, 'a');
    const b = nueva(board, 'b');
    board.toAgent(b.id);
    board.toAgent(a.id);
    expect(board.nextForAgent()?.id).toBe(a.id);
  });

  it('cada texto del agente (question, answer, result, error) se recorta a 2000', () => {
    const { board } = montar();
    const largo = 'y'.repeat(5000);
    const t = nueva(board);
    board.toAgent(t.id);
    board.agentClaim(t.id);
    expect(board.agentAsk(t.id, largo)?.agent?.question?.length).toBeLessThanOrEqual(2000);
    expect(board.agentAnswer(t.id, largo)?.agent?.answer?.length).toBeLessThanOrEqual(2000);
    board.agentClaim(t.id);
    expect(board.agentDone(t.id, largo)?.agent?.result?.length).toBeLessThanOrEqual(2000);
    const u = nueva(board, 'otra');
    board.toAgent(u.id);
    board.agentClaim(u.id);
    expect(board.agentFail(u.id, largo)?.agent?.error?.length).toBeLessThanOrEqual(2000);
  });
});
