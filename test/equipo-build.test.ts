import { describe, expect, it } from 'vitest';
import {
  buildEquipoPrompts,
  EQUIPO_DEFAULT_LIMITS,
  type EquipoRunner,
  parsePlan,
  parsePropuestas,
  runEquipoBuild,
  validarRutaPropuesta,
} from '../src/core/equipo-build.js';
import { createEquipoTool, EQUIPO_TOOL_NAME, equipoResultText } from '../src/tools/equipo.js';

/** Runner en memoria: registra las llamadas y responde segun el rol.
 *  La revision (segunda llamada planner en adelante) responde «OK» por defecto. */
function fakeRunner(respuestas: Partial<Record<string, { text: string; error?: string }>>): {
  runner: EquipoRunner;
  llamadas: Array<{ task: string; role: string }>;
} {
  const llamadas: Array<{ task: string; role: string }> = [];
  let plannerCalls = 0;
  return {
    llamadas,
    runner: {
      run: async ({ task, role }) => {
        llamadas.push({ task, role });
        if (role === 'planner') {
          plannerCalls++;
          if (plannerCalls > 1) return respuestas['planner:revision'] ?? { text: 'OK' };
        }
        const r = respuestas[role];
        if (!r) return { text: '', error: `sin respuesta para ${role}` };
        return r;
      },
    },
  };
}

const EXPLORER_OK = { text: 'Hechos: src/a.ts exporta f(); lo usan src/b.ts y src/c.ts.' };
const PLANNER_OK = { text: '1. Cambiar f() en src/a.ts\n2. Actualizar los usos en src/b.ts' };
const IMPLEMENTER_OK = {
  text: 'Archivo: src/a.ts\n```ts\nexport function f() {\n  return 2;\n}\n```\n\nPrueba: test/a.test.ts',
};

describe('parsePlan', () => {
  it('acepta «1.», «2)», «Paso 3:» y encabezados markdown', () => {
    const { pasos, resto } = parsePlan(
      'Intro que se ignora.\n1. Primero\n2) Segundo\nPaso 3: Tercero\n## 4. Cuarto',
    );
    expect(pasos).toEqual(['Primero', 'Segundo', 'Tercero', 'Cuarto']);
    expect(resto).toEqual([]);
  });

  it('junta las lineas de continuacion con su paso', () => {
    const { pasos } = parsePlan('1. Cambiar f\narchivos: src/a.ts\n2. Probar');
    expect(pasos[0]).toBe('Cambiar f\narchivos: src/a.ts');
    expect(pasos[1]).toBe('Probar');
  });

  it('corta en el tope y devuelve el resto', () => {
    const texto = Array.from({ length: 8 }, (_, i) => `${i + 1}. Paso ${i + 1}`).join('\n');
    const { pasos, resto } = parsePlan(texto, EQUIPO_DEFAULT_LIMITS.maxPasos);
    expect(pasos).toHaveLength(EQUIPO_DEFAULT_LIMITS.maxPasos);
    expect(resto).toEqual(['Paso 7', 'Paso 8']);
  });

  it('sin numeracion no hay pasos', () => {
    expect(parsePlan('Un parrafo sin numerar.\nOtro parrafo.').pasos).toEqual([]);
  });
});

describe('validarRutaPropuesta', () => {
  it('acepta rutas relativas limpias y normaliza separadores', () => {
    expect(validarRutaPropuesta('src/core/a.ts')).toBe('src/core/a.ts');
    expect(validarRutaPropuesta('src\\tools\\b.ts')).toBe('src/tools/b.ts');
    expect(validarRutaPropuesta('  "src/c.ts"  ')).toBe('src/c.ts');
  });

  it('rechaza absolutas, unidad Windows, home y salidas del repo', () => {
    expect(validarRutaPropuesta('/etc/passwd')).toBeNull();
    expect(validarRutaPropuesta('C:\\Windows\\x.ts')).toBeNull();
    expect(validarRutaPropuesta('~/.ssh/id')).toBeNull();
    expect(validarRutaPropuesta('../fuera.ts')).toBeNull();
    expect(validarRutaPropuesta('src/../../fuera.ts')).toBeNull();
  });

  it('rechaza secretos y estado del propio agente', () => {
    expect(validarRutaPropuesta('.env')).toBeNull();
    expect(validarRutaPropuesta('config/.env.local')).toBeNull();
    expect(validarRutaPropuesta('src/vault.ts')).toBeNull();
    expect(validarRutaPropuesta('datos/credentials/x.json')).toBeNull();
    expect(validarRutaPropuesta('cert/clave.pem')).toBeNull();
    // Pero un nombre que solo contiene «vault» no es el vault.
    expect(validarRutaPropuesta('src/core/vault-file-lock.ts')).toBe('src/core/vault-file-lock.ts');
  });
});

describe('parsePropuestas', () => {
  it('parsea el contrato «Archivo: …» + bloque de codigo', () => {
    const { propuestas, descartadas } = parsePropuestas(IMPLEMENTER_OK.text, 1);
    expect(descartadas).toBe(0);
    expect(propuestas).toHaveLength(1);
    expect(propuestas[0]?.path).toBe('src/a.ts');
    expect(propuestas[0]?.contenido).toContain('return 2;');
    expect(propuestas[0]?.paso).toBe(1);
    expect(propuestas[0]?.recortado).toBe(false);
  });

  it('acepta la cabecera ```path=… sin linea «Archivo:»', () => {
    const { propuestas } = parsePropuestas('```path=src/b.ts\ncontenido\n```', 2);
    expect(propuestas[0]?.path).toBe('src/b.ts');
    expect(propuestas[0]?.paso).toBe(2);
  });

  it('descarta rutas hostiles y contenido vacio, y los cuenta', () => {
    const { propuestas, descartadas } = parsePropuestas(
      'Archivo: ../fuera.ts\n```\nmalo\n```\nArchivo: src/ok.ts\n```\n   \n```',
      1,
    );
    expect(propuestas).toHaveLength(0);
    expect(descartadas).toBe(2);
  });

  it('un bloque sin cerrar al final se descarta contado', () => {
    const { propuestas, descartadas } = parsePropuestas('Archivo: src/a.ts\n```ts\nsin cerrar', 1);
    expect(propuestas).toHaveLength(0);
    expect(descartadas).toBe(1);
  });

  it('respeta el tope de archivos', () => {
    const bloques = [0, 1, 2].map((i) => `Archivo: src/f${i}.ts\n\`\`\`\nx${i}\n\`\`\``).join('\n');
    const { propuestas, descartadas } = parsePropuestas(bloques, 1, {
      ...EQUIPO_DEFAULT_LIMITS,
      maxArchivos: 2,
    });
    expect(propuestas).toHaveLength(2);
    expect(descartadas).toBe(1);
  });
});

describe('runEquipoBuild', () => {
  it('objetivo vacío: ni una llamada a subagente y error confesado', async () => {
    const { runner, llamadas } = fakeRunner({});
    const r = await runEquipoBuild('   ', undefined, runner);
    expect(llamadas).toHaveLength(0);
    expect(r.error).toContain('vacío');
    expect(r.propuestas).toHaveLength(0);
  });

  it('las pistas llegan a explorer, planner e implementer, no solo al explorer', () => {
    const prompts = buildEquipoPrompts('migrar a ESM', 'usa vitest, no toques cli.ts');
    for (const prompt of [
      prompts.explorer,
      prompts.planner('hechos'),
      prompts.implementer('paso', 1, 1, 'contexto'),
    ]) {
      expect(prompt).toContain('usa vitest, no toques cli.ts');
    }
  });

  it('cancelado tras el último paso confiesa que la revisión no se hizo', async () => {
    const ctrl = new AbortController();
    let implementaciones = 0;
    const base = fakeRunner({
      explorer: EXPLORER_OK,
      planner: PLANNER_OK,
      implementer: IMPLEMENTER_OK,
    });
    const runner: EquipoRunner = {
      run: async (req) => {
        const r = await base.runner.run(req);
        if (req.role === 'implementer') {
          implementaciones++;
          if (implementaciones === 2) ctrl.abort(); // tras el último paso, antes de revisar
        }
        return r;
      },
    };
    const r = await runEquipoBuild('x', undefined, runner, { signal: ctrl.signal });
    expect(r.revision).toBeUndefined();
    expect(r.fallos.map((f) => f.fase)).toContain('reviewer');
    expect(equipoResultText(r)).toContain('sin revisar');
  });

  it('un fallo de la revisión se anota como reviewer, no como planner', async () => {
    const { runner } = fakeRunner({
      explorer: EXPLORER_OK,
      planner: PLANNER_OK,
      implementer: IMPLEMENTER_OK,
      'planner:revision': { text: '', error: 'timeout' },
    });
    const r = await runEquipoBuild('x', undefined, runner);
    expect(r.revision).toBeUndefined();
    expect(r.fallos.map((f) => f.fase)).toEqual(['reviewer']);
    expect(equipoResultText(r)).toContain('reviewer: timeout');
  });

  it('la revisión también recibe las pistas del usuario', async () => {
    const { runner, llamadas } = fakeRunner({
      explorer: EXPLORER_OK,
      planner: PLANNER_OK,
      implementer: IMPLEMENTER_OK,
    });
    await runEquipoBuild('x', 'usa vitest, no toques cli.ts', runner);
    const revision = llamadas[llamadas.length - 1];
    expect(revision?.role).toBe('planner'); // la revisión corre con rol planner
    expect(revision?.task).toContain('usa vitest, no toques cli.ts');
  });

  it('corre explorer -> planner -> implementer por paso, en orden', async () => {
    const { runner, llamadas } = fakeRunner({
      explorer: EXPLORER_OK,
      planner: PLANNER_OK,
      implementer: IMPLEMENTER_OK,
    });
    const r = await runEquipoBuild('cambiar f', undefined, runner);
    expect(r.error).toBeUndefined();
    expect(llamadas.map((l) => l.role)).toEqual([
      'explorer',
      'planner',
      'implementer',
      'implementer',
      'planner', // revision cruzada
    ]);
    expect(r.plan).toHaveLength(2);
    expect(r.propuestas).toHaveLength(2);
    // El planner recibe los hechos del explorador; el implementer, su paso.
    expect(llamadas[1]?.task).toContain('src/a.ts exporta f()');
    expect(llamadas[2]?.task).toContain('Paso 1: Cambiar f() en src/a.ts');
  });

  it('si el explorador falla, para y no llama al planner', async () => {
    const { runner, llamadas } = fakeRunner({
      explorer: { text: '', error: 'timeout' },
      planner: PLANNER_OK,
    });
    const r = await runEquipoBuild('x', undefined, runner);
    expect(r.error).toBe('timeout');
    expect(llamadas).toHaveLength(1);
    expect(r.propuestas).toHaveLength(0);
  });

  it('si el planner no numera, es un error con su respuesta recortada', async () => {
    const { runner } = fakeRunner({
      explorer: EXPLORER_OK,
      planner: { text: 'haría varias cosas sin orden' },
    });
    const r = await runEquipoBuild('x', undefined, runner);
    expect(r.error).toMatch(/plan numerado/i);
    expect(r.error).toContain('haría varias cosas');
  });

  it('un paso implementer que falla se anota y el build sigue', async () => {
    let n = 0;
    const { runner, llamadas } = fakeRunner({
      explorer: EXPLORER_OK,
      planner: PLANNER_OK,
      implementer: IMPLEMENTER_OK,
    });
    const original = runner.run;
    runner.run = async (req) => {
      if (req.role === 'implementer') {
        n++;
        if (n === 1) {
          llamadas.push({ task: req.task, role: req.role });
          return { text: '', error: 'caido' };
        }
      }
      return original(req);
    };
    const r = await runEquipoBuild('x', undefined, runner);
    expect(llamadas.filter((l) => l.role === 'implementer')).toHaveLength(2);
    expect(r.fallos.some((f) => f.fase === 'implementer' && f.paso === 1)).toBe(true);
    expect(r.propuestas).toHaveLength(1);
  });

  it('los pasos por encima del tope quedan listados sin implementar', async () => {
    const plan = Array.from({ length: 8 }, (_, i) => `${i + 1}. Paso ${i + 1}`).join('\n');
    const { runner, llamadas } = fakeRunner({
      explorer: EXPLORER_OK,
      planner: { text: plan },
      implementer: IMPLEMENTER_OK,
    });
    const r = await runEquipoBuild('x', undefined, runner);
    expect(llamadas.filter((l) => l.role === 'implementer')).toHaveLength(
      EQUIPO_DEFAULT_LIMITS.maxPasos,
    );
    expect(r.pasosSinImplementar).toEqual(['Paso 7', 'Paso 8']);
  });

  it('con la señal ya abortada no llama a nadie', async () => {
    const { runner, llamadas } = fakeRunner({ explorer: EXPLORER_OK });
    const ac = new AbortController();
    ac.abort();
    const r = await runEquipoBuild('x', undefined, runner, { signal: ac.signal });
    expect(r.error).toMatch(/cancelado/i);
    expect(llamadas).toHaveLength(0);
  });
});

describe('revision cruzada', () => {
  /** Runner que distingue la llamada de plan de la de revision (ambas rol planner). */
  function runnerConRevision(respuestaRevision: { text: string; error?: string }) {
    const llamadas: Array<{ task: string; role: string }> = [];
    let plannerCalls = 0;
    const implementadas: string[] = [];
    const runner: EquipoRunner = {
      run: async ({ task, role }) => {
        llamadas.push({ task, role });
        if (role === 'explorer') return EXPLORER_OK;
        if (role === 'planner') {
          plannerCalls++;
          return plannerCalls === 1 ? PLANNER_OK : respuestaRevision;
        }
        // Implementer: anota si la tarea trae notas de revision.
        implementadas.push(
          task.includes('Problemas senalados por la revision') ? 'con-notas' : 'limpia',
        );
        return IMPLEMENTER_OK;
      },
    };
    return { runner, llamadas, implementadas };
  }

  it('con «OK» no repara nada y queda constancia', async () => {
    const { runner, llamadas, implementadas } = runnerConRevision({ text: 'OK' });
    const r = await runEquipoBuild('x', undefined, runner);
    expect(r.revision?.limpia).toBe(true);
    expect(r.revision?.reparados).toEqual([]);
    expect(implementadas).toEqual(['limpia', 'limpia']);
    // explorer + planner + 2 implementer + revision = 5 llamadas.
    expect(llamadas).toHaveLength(5);
  });

  it('con problemas que nombran un archivo repara solo ese paso y sustituye su propuesta', async () => {
    const { runner, implementadas } = runnerConRevision({
      text: '1. src/a.ts: la funcion f no compila, falta un tipo.',
    });
    const r = await runEquipoBuild('x', undefined, runner);
    expect(r.revision?.limpia).toBe(false);
    // IMPLEMENTER_OK propone src/a.ts en ambos pasos; las notas nombran src/a.ts,
    // asi que ambos pasos (1 y 2) tienen un archivo nombrado: se re-proponen esos.
    expect(implementadas.filter((t) => t === 'con-notas').length).toBeGreaterThanOrEqual(1);
    expect(r.revision?.reparados).toEqual([1, 2]);
    // Las propuestas viejas se sustituyeron: mismo numero que sin reparar.
    expect(r.propuestas).toHaveLength(2);
  });

  it('con problemas que no nombran archivo re-propone todos los pasos con propuestas', async () => {
    const { runner, implementadas } = runnerConRevision({
      text: '1. El plan pide tipos estrictos y las propuestas no los ponen.',
    });
    const r = await runEquipoBuild('x', undefined, runner);
    expect(implementadas.filter((t) => t === 'con-notas')).toHaveLength(2);
    expect(r.revision?.reparados).toEqual([1, 2]);
  });

  it('SELECTIVIDAD (mata el mutante R2): las notas nombran solo src/b.ts y SOLO se re-propone ese paso', async () => {
    // Cada paso propone un archivo distinto: si el mapeo notas->paso se rompe
    // y se re-proponen todos, este test falla (reparados seria [1, 2]).
    const llamadas: Array<{ task: string; role: string }> = [];
    let plannerCalls = 0;
    const runner: EquipoRunner = {
      run: async ({ task, role }) => {
        llamadas.push({ task, role });
        if (role === 'explorer') return EXPLORER_OK;
        if (role === 'planner') {
          plannerCalls++;
          return plannerCalls === 1
            ? PLANNER_OK
            : { text: '1. src/b.ts: los usos de f no compilan, falta el tipo.' };
        }
        // El prompt lleva «Paso N: <texto>»; el contexto trae el plan con «2. ...».
        if (task.includes('Paso 2:')) {
          return {
            text: 'Archivo: src/b.ts\n```ts\nimport { f } from "./a.js";\nexport const g = f();\n```',
          };
        }
        return IMPLEMENTER_OK; // propone src/a.ts
      },
    };
    const r = await runEquipoBuild('x', undefined, runner);
    expect(r.revision?.reparados).toEqual([2]);
    // Paso 1 NO se re-hizo: 2 implementer de la pasada inicial + 1 re-propuesta.
    expect(llamadas.filter((l) => l.role === 'implementer')).toHaveLength(3);
    // La propuesta del paso 1 sobrevive; la del paso 2 se sustituyó.
    expect(r.propuestas.map((p) => p.path).sort()).toEqual(['src/a.ts', 'src/b.ts']);
    expect(r.propuestas.find((p) => p.path === 'src/b.ts')?.paso).toBe(2);
  });

  it('con maxReparaciones 0 no hay revision', async () => {
    const { runner, llamadas } = runnerConRevision({ text: 'OK' });
    const r = await runEquipoBuild('x', undefined, runner, {
      limits: { ...EQUIPO_DEFAULT_LIMITS, maxReparaciones: 0 },
    });
    expect(r.revision).toBeUndefined();
    expect(llamadas).toHaveLength(4); // sin la llamada de revision
  });

  it('si la revision falla, las propuestas quedan y se anota la incidencia', async () => {
    const { runner } = runnerConRevision({ text: '', error: 'timeout' });
    const r = await runEquipoBuild('x', undefined, runner);
    expect(r.revision).toBeUndefined();
    expect(r.propuestas).toHaveLength(2);
    expect(r.fallos.some((f) => f.error.includes('timeout'))).toBe(true);
  });
});

describe('tool equipo', () => {
  function fakeDelegate(salida: { text: string; error?: string }) {
    const llamadas: Array<{ task: string; role?: string }> = [];
    const tool = {
      name: 'delegate',
      label: 'Delegar',
      description: '',
      parameters: {},
      execute: async (_id: string, args: { task: string; role?: string }) => {
        llamadas.push(args);
        return {
          content: [{ type: 'text', text: salida.text }],
          details: salida.error !== undefined ? { error: salida.error } : {},
        };
      },
    };
    return { tool, llamadas };
  }

  it('sin delegate disponible avisa y no hace nada', async () => {
    const equipo = createEquipoTool({ tools: () => [] });
    const r = await equipo.execute('1', { objetivo: 'x' }, undefined);
    const text = (r.content[0] as { text: string }).text;
    expect(text).toContain('delegate');
    expect((r.details as { error?: string }).error).toBe('delegate-unavailable');
  });

  it('orquesta por delegate y consume presupuesto por fase', async () => {
    const porRol: Record<string, { text: string }> = {
      explorer: EXPLORER_OK,
      planner: PLANNER_OK,
      implementer: IMPLEMENTER_OK,
    };
    const llamadas: Array<{ task: string; role?: string }> = [];
    const delegate = {
      name: 'delegate',
      label: 'Delegar',
      description: '',
      parameters: {},
      execute: async (_id: string, args: { task: string; role?: string }) => {
        llamadas.push(args);
        // La llamada de revision se reconoce por su consigna y responde OK.
        const r = args.task.includes('Revisa estas propuestas')
          ? { text: 'OK' }
          : (porRol[args.role ?? ''] ?? { text: '' });
        return { content: [{ type: 'text', text: r.text }], details: {} };
      },
    };
    let consumido = 0;
    const equipo = createEquipoTool({
      tools: () => [delegate as never],
      consume: () => {
        consumido++;
      },
    });
    const r = await equipo.execute('1', { objetivo: 'cambiar f' }, undefined);
    expect(consumido).toBe(5); // explorer + planner + 2 pasos + revision
    expect(llamadas.map((l) => l.role)).toEqual([
      'explorer',
      'planner',
      'implementer',
      'implementer',
      'planner',
    ]);
    const text = (r.content[0] as { text: string }).text;
    expect(text).toContain('Plan del equipo');
    expect(text).toContain('src/a.ts');
    expect(text).toContain('NADA escrito');
  });

  it('la guarda de bucle para el build antes de llamar al hijo', async () => {
    const { tool, llamadas } = fakeDelegate({ text: 'nunca' });
    const equipo = createEquipoTool({
      tools: () => [tool as never],
      guard: () => 'demasiadas acciones seguidas',
    });
    const r = await equipo.execute('1', { objetivo: 'x' }, undefined);
    expect(llamadas).toHaveLength(0);
    expect((r.content[0] as { text: string }).text).toContain('demasiadas acciones');
  });
});

describe('métricas en builds que fallan', () => {
  it('un fallo del planner devuelve y enseña los tiempos medidos hasta el fallo', async () => {
    const { runner } = fakeRunner({
      explorer: EXPLORER_OK,
      planner: { text: '', error: 'timeout' },
    });
    const r = await runEquipoBuild('x', undefined, runner);
    expect(r.error).toBe('timeout');
    expect(r.metricas?.map((m) => m.fase)).toEqual(['explorer', 'planner']);
    const text = equipoResultText(r);
    expect(text).toContain('Tiempos medidos hasta el fallo');
    expect(text).toContain('explorer');
    expect(text).toContain('planner');
  });
});

describe('equipoResultText', () => {
  it('nunca presenta las propuestas como aplicadas', async () => {
    const { runner } = fakeRunner({
      explorer: EXPLORER_OK,
      planner: PLANNER_OK,
      implementer: IMPLEMENTER_OK,
    });
    const r = await runEquipoBuild('x', undefined, runner);
    const text = equipoResultText(r);
    expect(text).not.toMatch(/hecho|aplicado|listo/i);
    expect(text).toContain('`write`');
  });

  it('marca el contenido recortado como no aplicable sin revisar', () => {
    const grande = { text: `Archivo: src/g.ts\n\`\`\`ts\n${'x'.repeat(70_000)}\n\`\`\`` };
    const { runner } = fakeRunner({
      explorer: EXPLORER_OK,
      planner: { text: '1. Unico' },
      implementer: grande,
    });
    return runEquipoBuild('x', undefined, runner).then((r) => {
      expect(r.propuestas[0]?.recortado).toBe(true);
      expect(equipoResultText(r)).toContain('RECORTADO');
    });
  });

  it('un build retomado dice qué fases no se repitieron, sin dar nada por hecho', () => {
    const text = equipoResultText({
      plan: ['Paso uno'],
      pasosSinImplementar: [],
      propuestas: [],
      fallos: [],
      exploracion: 'Hechos.',
      reanudado: ['explorer', 'planner'],
    });
    expect(text).toContain('Build retomado tras un reinicio');
    expect(text).toContain('explorer, planner');
    expect(text).not.toMatch(/hecho|aplicado|listo/i);
  });

  it('las incidencias salen listadas con su fase y su paso', () => {
    const text = equipoResultText({
      plan: ['Paso uno', 'Paso dos'],
      pasosSinImplementar: [],
      propuestas: [],
      fallos: [{ fase: 'implementer', paso: 2, error: 'timeout' }],
      exploracion: 'Hechos.',
    });
    expect(text).toContain('Incidencias:');
    expect(text).toContain('implementer (paso 2): timeout');
  });

  it('la revisión limpia dice OK y la que señala problemas enseña sus notas', () => {
    const base = {
      plan: ['Paso uno'],
      pasosSinImplementar: [],
      propuestas: [],
      fallos: [],
      exploracion: 'Hechos.',
    };
    expect(
      equipoResultText({ ...base, revision: { limpia: true, notas: '', reparados: [] } }),
    ).toContain('Revisión cruzada: OK');
    const conNotas = equipoResultText({
      ...base,
      revision: { limpia: false, notas: 'El paso 1 rompe el contrato', reparados: [1] },
    });
    expect(conNotas).toContain('señaló problemas');
    expect(conNotas).toContain('pasos 1');
    expect(conNotas).toContain('El paso 1 rompe el contrato');
  });

  it('el nombre de la tool es el publico', () => {
    expect(EQUIPO_TOOL_NAME).toBe('equipo');
  });
});
