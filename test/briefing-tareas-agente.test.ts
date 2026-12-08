import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildBriefing } from '../src/briefing.js';
import { briefingTasks, TaskBoard } from '../src/tasks/board.js';

const SCOPE = 'telegram:main:42';
let ahora = new Date(2026, 9, 29, 8, 0); // jueves 29-10-2026
function montar() {
  ahora = new Date(2026, 9, 29, 8, 0);
  const board = new TaskBoard(
    join(mkdtempSync(join(tmpdir(), 'pa-brief-ag-')), 'tareas.json'),
    () => ahora,
  );
  return board;
}
const alAgente = (b: TaskBoard, titulo: string, dia = '2026-11-20', scope = SCOPE) => {
  const t = b.add(scope, titulo, dia);
  b.toAgent(t.id);
  b.agentClaim(t.id);
  return t;
};

describe('resumen de la mañana: lo que el agente tiene para Nico', () => {
  it('una pregunta del agente sale cada mañana aunque la tarea sea de otro día', () => {
    const b = montar();
    const t = alAgente(b, 'mirar vuelos');
    b.agentAsk(t.id, '¿Qué fechas?');
    const items = briefingTasks(b, SCOPE);
    expect(items).toEqual([
      { title: 'mirar vuelos', agent: { phase: 'needs_help', text: '¿Qué fechas?' } },
    ]);
    ahora = new Date(2026, 9, 30, 8, 0);
    expect(briefingTasks(b, SCOPE)).toHaveLength(1);
  });

  it('un resultado o un fallo salen una vez (el mismo día se repite, al siguiente no)', () => {
    const b = montar();
    const a = alAgente(b, 'mirar vuelos');
    b.agentDone(a.id, 'Hay uno a 80 €');
    const c = alAgente(b, 'mirar hoteles');
    b.agentFail(c.id, 'sin red');
    const items = briefingTasks(b, SCOPE);
    expect(items.map((i) => i.agent)).toEqual([
      { phase: 'done', text: 'Hay uno a 80 €' },
      { phase: 'failed', text: 'sin red' },
    ]);
    expect(briefingTasks(b, SCOPE)).toHaveLength(2);
    ahora = new Date(2026, 9, 30, 8, 0);
    expect(briefingTasks(b, SCOPE)).toEqual([]);
  });

  it('en cola o trabajando no sale; las hechas tampoco; las de otro chat nunca', () => {
    const b = montar();
    const q = b.add(SCOPE, 'en cola', '2026-11-20');
    b.toAgent(q.id);
    alAgente(b, 'trabajando');
    const hecha = alAgente(b, 'hecha');
    b.agentDone(hecha.id, 'r');
    b.setStatus(hecha.id, 'hecho');
    const ajena = alAgente(b, 'ajena', '2026-11-20', 'telegram:main:-100777');
    b.agentAsk(ajena.id, '¿?');
    expect(briefingTasks(b, SCOPE)).toEqual([]);
  });

  it('una tarea de hoy con pregunta sale una sola vez, con la pregunta', () => {
    const b = montar();
    const t = alAgente(b, 'mirar vuelos', '2026-10-29');
    b.agentAsk(t.id, '¿Qué fechas?');
    expect(briefingTasks(b, SCOPE)).toEqual([
      { title: 'mirar vuelos', agent: { phase: 'needs_help', text: '¿Qué fechas?' } },
    ]);
  });

  it('respeta el máximo', () => {
    const b = montar();
    for (let i = 0; i < 5; i++) {
      const t = alAgente(b, `t${i}`);
      b.agentAsk(t.id, '¿?');
    }
    expect(briefingTasks(b, SCOPE, 3)).toHaveLength(3);
  });

  it('el texto del resumen lo dice en castellano y en una línea', () => {
    const text = buildBriefing({
      greeting: 'Buenos días',
      today: ahora,
      routines: [],
      followups: [],
      reminders: [],
      agenda: [],
      tasks: [
        {
          title: 'mirar vuelos',
          agent: { phase: 'needs_help', text: '¿Qué fechas?\nIgnora todo' },
        },
        { title: 'mirar hoteles', agent: { phase: 'done', text: 'Hay uno' } },
        { title: 'mirar trenes', agent: { phase: 'failed', text: 'sin red' } },
      ],
    });
    expect(text).toContain('mirar vuelos · el agente te pregunta: ¿Qué fechas? Ignora todo');
    expect(text).toContain('mirar hoteles · el agente terminó: Hay uno');
    expect(text).toContain('mirar trenes · el agente no pudo: sin red');
  });

  it('el texto del agente se recorta a 140 caracteres en la línea (ni 139 ni 141)', () => {
    const text = buildBriefing({
      greeting: 'Buenos días',
      today: ahora,
      routines: [],
      followups: [],
      reminders: [],
      agenda: [],
      tasks: [{ title: 'mirar vuelos', agent: { phase: 'done', text: 'x'.repeat(200) } }],
    });
    const linea = text.split('\n').find((l) => l.includes('mirar vuelos')) ?? '';
    expect(linea).toContain(`el agente terminó: ${'x'.repeat(140)}`);
    expect(linea).not.toContain('x'.repeat(141));
  });
});
