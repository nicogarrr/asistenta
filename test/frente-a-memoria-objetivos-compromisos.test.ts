// biome-ignore assist/source/organizeImports: orden de carga exigido - fija PA_STATE_DIR antes que paths.ts
import { FACTORY_TEST_STATE_DIR } from './factory-test-env.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CompromisoStore } from '../src/seguimiento/compromisos.js';
import { renderSeguimientoNote } from '../src/seguimiento/nota.js';
import { buildContextNote, splitContextNote } from '../src/daemon/context-note.js';
import { Store } from '../src/db.js';
import { GoalStore } from '../src/goals/store.js';
import {
  ambitosCompartidosDueno,
  buscarConOrigen,
  esSuperficieDueno,
  explicarOrigen,
} from '../src/memory/superficies.js';
import { MemoryStore } from '../src/memory.js';
import { createGoalTool } from '../src/tools/goal.js';
import { createMemoryTool } from '../src/tools/memory.js';

void FACTORY_TEST_STATE_DIR;
const OWNER = 42;
const DM = `telegram:cuenta:${OWNER}#main`; // Telegram / panel / voz: mismo hilo privado
const HILO_RUTINA = `telegram:cuenta:${OWNER}#rutina-manana`;
const GRUPO = 'telegram:group:-100123#main';
const AJENO = 'telegram:cuenta:777#main';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'frente-a-'));
  dirs.push(d);
  return d;
}
const text = (r: { content: Array<{ type: string; text?: string }> }): string =>
  r.content.map((c) => c.text ?? '').join('\n');

describe('frente A · memoria compartida entre superficies', () => {
  it('superficies del dueño: DM, hilo/rutina y local sí; grupo y ajeno no', () => {
    expect(esSuperficieDueno(DM, OWNER)).toBe(true);
    expect(esSuperficieDueno(HILO_RUTINA, OWNER)).toBe(true);
    expect(esSuperficieDueno('local', OWNER)).toBe(true);
    expect(esSuperficieDueno(GRUPO, OWNER)).toBe(false);
    expect(esSuperficieDueno(AJENO, OWNER)).toBe(false);
    expect(esSuperficieDueno(DM, null)).toBe(false);
  });

  it('lo guardado por Telegram se busca y se explica desde la rutina; el grupo no lo ve', async () => {
    const memory = new MemoryStore(join(tmp(), 'memory'));
    const enDm = createMemoryTool(memory, () => DM, undefined, undefined, undefined, undefined, {
      ownerRead: () => memory.scopes(),
      ownerId: () => OWNER,
    });
    const guardado = await enDm.execute('1', {
      action: 'remember',
      text: 'Nicolás prefiere respuestas cortas por la mañana',
    } as never);
    const id = /Recordado \((m[0-9a-f]+)\)/.exec(text(guardado))?.[1] as string;
    expect(id).toBeTruthy();

    // Una rutina en un hilo del dueño comparte ámbitos con el DM.
    const compartidos = ambitosCompartidosDueno(HILO_RUTINA, memory.scopes(), OWNER);
    expect(compartidos).toContain(DM);
    expect(buscarConOrigen(memory, compartidos, 'respuestas cortas', OWNER)[0]?.scope).toBe(DM);

    const enRutina = createMemoryTool(
      memory,
      () => HILO_RUTINA,
      undefined,
      undefined,
      undefined,
      undefined,
      { ownerRead: () => memory.scopes(), ownerId: () => OWNER },
    );
    const recall = await enRutina.execute('2', {
      action: 'recall',
      query: 'respuestas cortas mañana',
    } as never);
    expect(text(recall)).toContain('respuestas cortas');
    expect(text(recall)).toContain('origen: tu chat privado del dueño');

    const explicado = await enRutina.execute('3', { action: 'explicar', id } as never);
    expect(text(explicado)).toContain('chat privado del dueño');
    expect(text(explicado)).toContain('Sigue vigente');

    // Sustitución: la explicación cuenta la cadena en los dos sentidos.
    const actualizado = await enDm.execute('4', {
      action: 'update',
      id,
      text: 'Nicolás prefiere respuestas detalladas por la mañana',
    } as never);
    expect(text(actualizado)).toContain('Actualizado');
    const cadena = explicarOrigen(memory, compartidos, id, OWNER) ?? '';
    expect(cadena).toContain('Ya no está vigente');
    expect(cadena).toContain('respuestas detalladas');

    // Desde un grupo, ni recall transversal ni explicación: no se filtra.
    const enGrupo = createMemoryTool(memory, () => GRUPO);
    const recallGrupo = await enGrupo.execute('5', {
      action: 'recall',
      query: 'respuestas detalladas mañana',
    } as never);
    expect(text(recallGrupo)).not.toContain('respuestas detalladas');
    const explicarGrupo = await enGrupo.execute('6', { action: 'explicar', id } as never);
    expect(text(explicarGrupo)).toContain('No hay nada');
  });
});

describe('frente A · objetivos duraderos con actividad', () => {
  function harness(scope: string, ownerSurface: boolean) {
    const db = new DatabaseSync(join(tmp(), 'g.db'));
    const goals = new GoalStore({ db });
    const tool = createGoalTool({
      goals,
      scopeOf: () => scope,
      store: {
        saveRoutine: (r) => ({
          id: r.id ?? 'rutina-test',
          scope: r.scope,
          name: r.name,
          kind: r.kind,
          params: r.params ?? null,
          steps: r.steps ?? null,
          prompt: r.prompt ?? null,
          schedule: r.schedule ?? null,
          enabled: r.enabled ?? true,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          lastRunAt: null,
        }),
        deleteRoutine: () => true,
      },
      sync: () => {},
      workstreams: { create: () => 'ws1', forget: () => {}, update: () => {} },
      humanRepliedAfter: () => true,
      ownerSurface: () => ownerSurface,
      ownerId: () => OWNER,
    });
    return { goals, tool };
  }

  it('proponer → activar → registrar → actividad → cerrar con evidencia, entre superficies', async () => {
    const { goals, tool } = harness(DM, true);
    const propuesto = await tool.execute('1', {
      action: 'proponer',
      titulo: 'Preparar la mudanza a Asturias',
      objetivo: 'quiero mudarme a Asturias este año',
      pasos: ['buscar vivienda', 'firmar'],
      cadencia: '20 9 * * *',
    } as never);
    const id = /\(id: ([0-9a-f-]{36})\)/.exec(text(propuesto))?.[1] as string;
    expect(id).toBeTruthy();
    await tool.execute('2', { action: 'activar', id } as never);
    await tool.execute('3', { action: 'avance', id, paso: 1, nota: 'tres pisos vistos' } as never);
    await tool.execute('4', {
      action: 'registrar',
      id,
      tipo: 'retroceso',
      nota: 'el piso de Gijón se cayó',
    } as never);

    // Desde otra superficie del dueño (rutina) se ve, se busca y se lee la actividad.
    const otra = createGoalTool({
      goals,
      scopeOf: () => HILO_RUTINA,
      store: { saveRoutine: (r: never) => r, deleteRoutine: () => true },
      sync: () => {},
      workstreams: { create: () => 'ws1', forget: () => {}, update: () => {} },
      humanRepliedAfter: () => true,
      ownerSurface: () => true,
      ownerId: () => OWNER,
    });
    expect(text(await otra.execute('5', { action: 'listar' } as never))).toContain('mudanza');
    expect(
      text(await otra.execute('6', { action: 'buscar', query: 'asturias' } as never)),
    ).toContain('mudanza');
    const actividad = text(await otra.execute('7', { action: 'actividad', id } as never));
    expect(actividad).toContain('propuesto');
    expect(actividad).toContain('activado');
    expect(actividad).toContain('avance');
    expect(actividad).toContain('retroceso');

    // Cerrar sin evidencia no cierra; con evidencia sí, y queda registrado.
    const sinEvidencia = await otra.execute('8', { action: 'cerrar', id } as never);
    expect(sinEvidencia.isError).toBe(true);
    expect(goals.read(id)?.status).toBe('active');
    const cerrado = await otra.execute('9', {
      action: 'cerrar',
      id,
      nota: 'contrato firmado el 12 de diciembre',
    } as never);
    expect(text(cerrado)).toContain('cumplido y cerrado');
    expect(goals.read(id)?.status).toBe('done');
    expect(goals.activity(id).at(-1)?.kind).toBe('cerrado');
    expect(goals.activity(id).at(-1)?.text).toContain('contrato firmado');
  });

  it('un grupo no ve ni toca los objetivos del dueño', async () => {
    const { goals } = harness(DM, true);
    const goal = goals.propose({
      scope: DM,
      title: 'Objetivo privado',
      verbatim: 'privado',
      plan: [{ text: 'paso', done: false }],
      cadence: '20 9 * * *',
    });
    const enGrupo = createGoalTool({
      goals,
      scopeOf: () => GRUPO,
      store: { saveRoutine: (r: never) => r, deleteRoutine: () => true },
      sync: () => {},
      workstreams: { create: () => 'ws1', forget: () => {}, update: () => {} },
      humanRepliedAfter: () => true,
      ownerSurface: () => false,
      ownerId: () => OWNER,
    });
    expect(text(await enGrupo.execute('1', { action: 'listar' } as never))).not.toContain(
      'privado',
    );
    const estado = await enGrupo.execute('2', { action: 'estado', id: goal.id } as never);
    expect(estado.isError).toBe(true);
  });
});

describe('frente A · seguimiento en contexto (store unificado de main)', () => {
  it('el bloque de seguimiento entra en el contexto del dueño y no en el de un grupo', () => {
    const dir = tmp();
    const db = new DatabaseSync(join(dir, 's.db'));
    const goals = new GoalStore({ db });
    const compromisos = new CompromisoStore({ db });
    const goal = goals.propose({
      scope: DM,
      title: 'Objetivo visible',
      verbatim: 'visible',
      plan: [{ text: 'paso', done: false }],
      cadence: '20 9 * * *',
    });
    goals.activate(goal.id, null);
    compromisos.apuntar({ scope: DM, tipo: 'entrega', titulo: 'Paquete de libros' });
    const nota = renderSeguimientoNote({ goals, compromisos, ownerId: OWNER });
    expect(nota).toContain('<seguimiento>');
    expect(nota).toContain('Objetivo visible');
    expect(nota).toContain('Paquete de libros');

    const store = new Store(join(dir, 'db.sqlite'));
    const memory = new MemoryStore(join(dir, 'memory'));
    const dueno = buildContextNote(
      { key: DM, name: 'main' },
      store,
      memory,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'hola',
      true,
      undefined,
      { seguimientoNote: nota },
    );
    expect(dueno).toContain('<seguimiento>');
    // Es volátil: no rompe la caché del prefijo estable.
    expect(splitContextNote(dueno).stable).not.toContain('seguimiento');
    expect(splitContextNote(dueno).dynamic).toContain('Paquete de libros');
    const grupo = buildContextNote(
      { key: GRUPO, name: 'main' },
      store,
      memory,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'hola',
      false,
      undefined,
      { seguimientoNote: nota },
    );
    expect(grupo).not.toContain('<seguimiento>');
    store.close();
  });
});
