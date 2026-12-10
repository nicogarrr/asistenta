import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  claveBuild,
  type EquipoJournalLike,
  type EquipoRunner,
  runEquipoBuild,
} from '../src/core/equipo-build.js';
import {
  EQUIPO_JOURNAL_KEEP,
  EQUIPO_JOURNAL_MAX_AGE_MS,
  type EquipoBuildState,
  EquipoJournal,
} from '../src/core/equipo-journal.js';
import { createEquipoTool } from '../src/tools/equipo.js';

let dir: string;
let journal: EquipoJournal;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'equipo-journal-test-'));
  journal = new EquipoJournal(join(dir, 'equipo-builds.json'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function state(parcial: Partial<EquipoBuildState>): EquipoBuildState {
  return { clave: 'k1', startedAt: Date.now(), ...parcial };
}

/** Runner en memoria: cuenta las llamadas por rol (la revisión es la 2.ª del planner). */
function okRunner() {
  const llamadas: string[] = [];
  const runner: EquipoRunner = {
    run: async ({ task, role }) => {
      // La revisión cruzada también habla con el rol planner: se distingue por la tarea.
      if (role === 'planner' && task.startsWith('Revisa estas propuestas')) {
        llamadas.push('revision');
        return { text: 'OK' };
      }
      llamadas.push(role);
      if (role === 'explorer') return { text: 'Hechos: src/a.ts exporta f().' };
      if (role === 'planner') return { text: '1. Cambiar f()\n2. Probar f()' };
      return { text: `Archivo: src/a.ts\n\`\`\`ts\nexport const f = 1;\n\`\`\`` };
    },
  };
  return { runner, llamadas };
}

describe('EquipoJournal', () => {
  it('sin diario devuelve vacío; guarda, lee y borra', () => {
    expect(journal.get('k1')).toBeUndefined();
    journal.save(state({ exploracion: 'e' }));
    expect(journal.get('k1')?.exploracion).toBe('e');
    journal.remove('k1');
    expect(journal.get('k1')).toBeUndefined();
  });

  it('save pisa la entrada anterior con la misma clave', () => {
    journal.save(state({ exploracion: 'e1' }));
    journal.save(state({ exploracion: 'e2' }));
    expect(journal.get('k1')?.exploracion).toBe('e2');
  });

  it('descarta entradas de más de 24 h', () => {
    journal.save(state({ startedAt: Date.now() - EQUIPO_JOURNAL_MAX_AGE_MS - 1000 }));
    expect(journal.get('k1')).toBeUndefined();
  });

  it('retiene como mucho KEEP builds distintos', () => {
    for (let i = 0; i < EQUIPO_JOURNAL_KEEP + 2; i++) {
      journal.save(state({ clave: `k${i}` }));
    }
    expect(journal.get('k0')).toBeUndefined();
    expect(journal.get(`k${EQUIPO_JOURNAL_KEEP + 1}`)).toBeDefined();
  });

  it('un fichero ilegible o corrupto se lee como vacío, sin lanzar', () => {
    const path = join(dir, 'equipo-builds.json');
    writeFileSync(path, 'esto no es json', 'utf8');
    expect(journal.get('k1')).toBeUndefined();
    journal.save(state({ exploracion: 'e' }));
    expect(journal.get('k1')?.exploracion).toBe('e');
  });

  it('claveBuild es estable y distingue pistas', () => {
    expect(claveBuild('o', 'p')).toBe(claveBuild('o', 'p'));
    expect(claveBuild('o', 'p')).not.toBe(claveBuild('o', 'p2'));
    // Pistas vacías y sin pistas son la misma petición: misma clave.
    expect(claveBuild('o', undefined)).toBe(claveBuild('o', ''));
  });
});

describe('reanudación de un build', () => {
  it('sin estado previo hace todas las fases y vacía el diario', async () => {
    const { runner, llamadas } = okRunner();
    await runEquipoBuild('o', undefined, runner, { journal });
    expect(llamadas).toEqual(['explorer', 'planner', 'implementer', 'implementer', 'revision']);
    expect(journal.get(claveBuild('o', undefined))).toBeUndefined();
  });

  it('con exploración guardada no repite el explorer', async () => {
    journal.save(state({ clave: claveBuild('o', undefined), exploracion: 'vieja' }));
    const { runner, llamadas } = okRunner();
    const r = await runEquipoBuild('o', undefined, runner, { journal });
    expect(llamadas).toEqual(['planner', 'implementer', 'implementer', 'revision']);
    expect(r.exploracion).toBe('vieja');
    expect(r.reanudado).toContain('explorer');
  });

  it('con pasos ya implementados no repite el implementer: 5 llamadas pasan a 2', async () => {
    journal.save(
      state({
        clave: claveBuild('o', undefined),
        exploracion: 'vieja',
        plan: ['Cambiar f()', 'Probar f()'],
        propuestas: [
          { path: 'src/a.ts', contenido: 'export const f = 1;', paso: 1, recortado: false },
        ],
      }),
    );
    const { runner, llamadas } = okRunner();
    const r = await runEquipoBuild('o', undefined, runner, { journal });
    expect(llamadas).toEqual(['implementer', 'revision']);
    expect(r.propuestas.map((p) => p.paso)).toEqual([1, 2]);
    expect(r.reanudado?.[0]).toBe('explorer');
    expect(r.reanudado?.[1]).toBe('planner');
    expect(r.reanudado?.[2]).toMatch(/^implementer/);
  });

  it('con revisión ya hecha no repite nada y la devuelve', async () => {
    journal.save(
      state({
        clave: claveBuild('o', undefined),
        exploracion: 'e',
        plan: ['Cambiar f()'],
        propuestas: [{ path: 'src/a.ts', contenido: 'x', paso: 1, recortado: false }],
        revision: { limpia: true, notas: '', reparados: [] },
      }),
    );
    const { runner, llamadas } = okRunner();
    const r = await runEquipoBuild('o', undefined, runner, { journal });
    expect(llamadas).toEqual([]);
    expect(r.revision?.limpia).toBe(true);
    expect(r.reanudado).toContain('revision');
  });

  it('cortado por la señal deja el diario para retomarlo', async () => {
    const ctrl = new AbortController();
    let revisiones = 0;
    const base = okRunner();
    const runner: EquipoRunner = {
      run: async (req) => {
        const r = await base.runner.run(req);
        if (base.llamadas[base.llamadas.length - 1] === 'revision') {
          revisiones++;
          ctrl.abort();
        }
        return r;
      },
    };
    await runEquipoBuild('o', undefined, runner, { journal, signal: ctrl.signal });
    expect(revisiones).toBe(1);
    expect(journal.get(claveBuild('o', undefined))).toBeDefined();
  });

  it('otro objetivo no ve el estado de este', async () => {
    journal.save(state({ clave: claveBuild('otro', undefined), exploracion: 'ajena' }));
    const { runner, llamadas } = okRunner();
    await runEquipoBuild('o', undefined, runner, { journal });
    expect(llamadas[0]).toBe('explorer');
  });

  it('otro chat con el MISMO objetivo no ve el estado de este; el chat original sí retoma', async () => {
    journal.save(state({ clave: claveBuild('o', undefined, 'chat-a'), exploracion: 'del chat A' }));
    const otroChat = okRunner();
    await runEquipoBuild('o', undefined, otroChat.runner, { journal, sesion: 'chat-b' });
    expect(otroChat.llamadas[0]).toBe('explorer'); // empieza de cero
    const mismoChat = okRunner();
    const r = await runEquipoBuild('o', undefined, mismoChat.runner, {
      journal,
      sesion: 'chat-a',
    });
    expect(r.reanudado).toContain('explorer');
    expect(r.exploracion).toBe('del chat A');
  });

  it('las métricas de antes de la caída se conservan al retomar', async () => {
    journal.save(
      state({
        clave: claveBuild('o', undefined),
        exploracion: 'e',
        plan: ['Cambiar f()'],
        propuestas: [{ path: 'src/a.ts', contenido: 'x', paso: 1, recortado: false }],
        metricas: [
          { fase: 'explorer', ms: 1200, promptChars: 300 },
          { fase: 'implementer:1', ms: 3400, promptChars: 6000 },
        ],
      }),
    );
    const { runner, llamadas } = okRunner();
    const r = await runEquipoBuild('o', undefined, runner, { journal });
    // Solo falta la revisión: las dos fases hechas traen su tiempo de antes.
    expect(llamadas).toEqual(['revision']);
    expect(r.metricas?.map((m) => m.fase)).toEqual(['explorer', 'implementer:1', 'revision']);
    expect(r.metricas?.[0]?.ms).toBe(1200);
  });

  it('un journal que lanza al leer no tumba el build', async () => {
    const roto: EquipoJournalLike = {
      get: () => {
        throw new Error('disco roto');
      },
      save: () => {},
      remove: () => {},
    };
    const { runner, llamadas } = okRunner();
    const r = await runEquipoBuild('o', undefined, runner, { journal: roto });
    expect(llamadas.length).toBe(5);
    expect(r.plan.length).toBe(2);
  });
});

describe('tool equipo con diario (e2e)', () => {
  const EXPLORER = 'Hechos: src/a.ts exporta f().';
  const PLAN = '1. Cambiar f()\n2. Probar f()';
  const ARCHIVO = 'Archivo: src/a.ts\n```ts\nexport const f = 1;\n```';

  function delegateQueCaeEnElPaso2(ctrl: AbortController) {
    const llamadas: Array<{ task: string; role?: string }> = [];
    const tool = {
      name: 'delegate',
      label: 'Delegar',
      description: '',
      parameters: {},
      execute: async (_id: string, args: { task: string; role?: string }) => {
        llamadas.push(args);
        if (args.task.includes('Revisa estas propuestas')) {
          return { content: [{ type: 'text', text: 'OK' }], details: {} };
        }
        if (args.role === 'explorer') {
          return { content: [{ type: 'text', text: EXPLORER }], details: {} };
        }
        if (args.role === 'planner') {
          return { content: [{ type: 'text', text: PLAN }], details: {} };
        }
        // Segundo paso del implementer: aquí «cae» el daemon (la llamada muere
        // con él y la señal corta lo que quede de build).
        if (llamadas.filter((l) => l.role === 'implementer').length === 2) {
          ctrl.abort();
          return { content: [{ type: 'text', text: '' }], details: { error: 'murió' } };
        }
        return { content: [{ type: 'text', text: ARCHIVO }], details: {} };
      },
    };
    return { tool, llamadas };
  }

  it('cae a mitad, retoma la misma petición y lo confiesa en el texto', async () => {
    const ctrl1 = new AbortController();
    const caida = delegateQueCaeEnElPaso2(ctrl1);
    const equipo1 = createEquipoTool({
      tools: () => [caida.tool as never],
      journal,
    });
    const r1 = await equipo1.execute('1', { objetivo: 'cambiar f' }, ctrl1.signal);
    expect((r1.content[0] as { text: string }).text).toContain('Incidencias');
    // El diario guardó lo hecho: exploración, plan y el paso 1.
    expect(journal.get(claveBuild('cambiar f', undefined))).toBeDefined();

    // Misma petición tras el reinicio: solo repite lo que faltaba.
    const ctrl2 = new AbortController();
    const retoma = delegateQueCaeEnElPaso2(ctrl2);
    const equipo2 = createEquipoTool({
      tools: () => [retoma.tool as never],
      journal,
    });
    const r2 = await equipo2.execute('2', { objetivo: 'cambiar f' }, ctrl2.signal);
    const roles = retoma.llamadas.map((l) => l.role ?? 'revision');
    expect(roles).toEqual(['implementer', 'planner']); // paso 2 + revisión
    const text = (r2.content[0] as { text: string }).text;
    expect(text).toContain('Build retomado tras un reinicio');
    expect(text).toContain('explorer');
    expect(text).toContain('implementer');
    // Build terminado: el diario queda vacío para no retomar resultados viejos.
    expect(journal.get(claveBuild('cambiar f', undefined))).toBeUndefined();
  });
});
