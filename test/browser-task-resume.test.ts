import { describe, expect, it } from 'vitest';
import {
  type BrowserStep,
  BrowserTaskJournal,
  MemoryBrowserTaskStore,
} from '../src/core/browser-task.js';
import { verifyReceipts } from '../src/core/receipt-chain.js';

const STEPS: BrowserStep[] = [
  { id: 'abrir', label: 'Abrir ejemplo.es', kind: 'navigate', origin: 'https://ejemplo.es' },
  {
    id: 'rellenar',
    label: 'Rellenar contraseña',
    kind: 'fill-vault',
    origin: 'https://ejemplo.es',
    vaultRef: { key: 'site:ejemplo.es:password', purpose: 'rellenar el campo de contraseña' },
  },
  {
    id: 'enviar',
    label: 'Enviar formulario de acceso',
    kind: 'submit',
    origin: 'https://ejemplo.es',
  },
  { id: 'comprobar', label: 'Comprobar que entró', kind: 'read', origin: 'https://ejemplo.es' },
];

function journal(store = new MemoryBrowserTaskStore()): BrowserTaskJournal {
  let tick = 1_000;
  let n = 0;
  return new BrowserTaskJournal(store, { now: () => tick++, newId: () => `id-${n++}` });
}

describe('tarea de navegador reanudable', () => {
  it('pausa por aprobación y reanuda saltando los pasos ya hechos, con recibos íntegros', async () => {
    const store = new MemoryBrowserTaskStore();
    const first = journal(store);
    const task = await first.create('Entrar en ejemplo.es', STEPS);
    await first.beginStep(task.id, 'abrir');
    await first.completeStep(task.id, 'abrir');
    await first.pauseForApproval(task.id, 'ap-1');

    // «Reinicio del daemon»: otro journal sobre el mismo store.
    const second = journal(store);
    const plan = await second.resume(task.id);
    expect(plan.skippedCompleted).toEqual(['abrir']);
    expect(plan.nextSteps.map((s) => s.id)).toEqual(['rellenar', 'enviar', 'comprobar']);
    expect(plan.needsConfirmation).toBeUndefined();
    expect(plan.state.status).toBe('running');
    expect(verifyReceipts(plan.state.receipts)).toEqual({ ok: true });
    expect(plan.state.receipts.map((r) => r.kind)).toEqual([
      'created',
      'step-started',
      'step-done',
      'paused-approval',
      'resumed',
    ]);
    // El diario persistido nombra la clave del vault, nunca un valor.
    expect(JSON.stringify(plan.state)).toContain('site:ejemplo.es:password');
  });

  it('un submit en vuelo no se reintenta solo: pide confirmación a Nicolás', async () => {
    const j = journal();
    const task = await j.create('Entrar en ejemplo.es', STEPS);
    await j.beginStep(task.id, 'abrir');
    await j.completeStep(task.id, 'abrir');
    await j.beginStep(task.id, 'rellenar');
    await j.completeStep(task.id, 'rellenar');
    await j.beginStep(task.id, 'enviar');
    // Corte aquí: no se sabe si el envío llegó.

    const plan = await j.resume(task.id);
    expect(plan.state.status).toBe('needs-confirmation');
    expect(plan.needsConfirmation?.id).toBe('enviar');
    expect(plan.nextSteps.map((s) => s.id)).toEqual(['comprobar']);

    const confirmed = await j.confirmInFlight(task.id, true);
    expect(confirmed.needsConfirmation).toBeUndefined();
    expect(confirmed.skippedCompleted).toContain('enviar');
    expect(confirmed.nextSteps.map((s) => s.id)).toEqual(['comprobar']);
  });

  it('si Nicolás confirma que no se ejecutó, el paso vuelve a la cola', async () => {
    const j = journal();
    const task = await j.create('Entrar en ejemplo.es', STEPS);
    await j.beginStep(task.id, 'enviar');
    const plan = await j.confirmInFlight(task.id, false);
    expect(plan.nextSteps.map((s) => s.id)).toContain('enviar');
    expect(plan.skippedCompleted).not.toContain('enviar');
  });

  it('un paso idempotente en vuelo sí se reintenta sin preguntar', async () => {
    const j = journal();
    const task = await j.create('Entrar en ejemplo.es', STEPS);
    await j.beginStep(task.id, 'abrir');
    const plan = await j.resume(task.id);
    expect(plan.needsConfirmation).toBeUndefined();
    expect(plan.nextSteps[0]?.id).toBe('abrir');
  });

  it('rechaza pasos fill-vault sin referencia, con valor, o diario manipulado', async () => {
    const j = journal();
    await expect(j.create('X', [{ id: 'a', label: 'A', kind: 'fill-vault' }])).rejects.toThrow(
      /no nombra referencia/,
    );
    await expect(
      j.create('X', [
        {
          id: 'a',
          label: 'A',
          kind: 'fill-vault',
          vaultRef: { key: 'site:ejemplo.es:password', purpose: 'x', value: 'hunter2' } as never,
        },
      ]),
    ).rejects.toThrow(/nunca el valor/);

    const store = new MemoryBrowserTaskStore();
    const jj = journal(store);
    const task = await jj.create('Entrar', STEPS);
    const stored = await store.load(task.id);
    if (!stored) throw new Error('sin estado');
    stored.receipts[0] = { ...stored.receipts[0], summary: 'inventado' } as never;
    await store.save(stored);
    await expect(jj.resume(task.id)).rejects.toThrow(/rota/);
  });

  it('completar todos los pasos cierra la tarea y no se repite un paso hecho', async () => {
    const j = journal();
    const task = await j.create('Entrar en ejemplo.es', STEPS);
    for (const step of STEPS) {
      await j.beginStep(task.id, step.id);
      await j.completeStep(task.id, step.id);
    }
    const plan = await j.resume(task.id);
    expect(plan.state.status).toBe('done');
    expect(plan.nextSteps).toEqual([]);
    await expect(j.beginStep(task.id, 'abrir')).rejects.toThrow(/ya estaba completado/);
  });
});
