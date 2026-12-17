/**
 * Banco de medidas del equipo de build (EXPLORER -> PLANNER -> IMPLEMENTER).
 * NO cambia comportamiento: mide el orquestador con un runner falso instantáneo
 * y corpus sintético determinista. Modelo falso en todo: mide el código.
 *
 * Qué mide y por qué (cada número sale en la tabla del runner):
 * - prompts_chars: tamaño REAL de los prompts por fase con contexto saturado
 *   (exploración de 100 KB). Es el coste de tokens por fase, con tope.
 * - parser_ms: parsePlan y parsePropuestas sobre el peor caso (12 archivos de
 *   60 000 chars, 720 KB de texto hijo). El parseo es datos hostiles: tiene que
 *   ser rápido y acotado aunque el hijo devuelva una barbaridad.
 * - orquestacion_ms: runEquipoBuild completo (6 pasos, runner instantáneo):
 *   el coste propio del orquestador, sin modelo.
 * - hilo_chars ANTES/DESPUÉS: lo que entra en el transcript del hilo principal.
 *   ANTES = flujo manual de hoy: 3+ resultados de `delegate` sueltos, cada uno
 *   con el texto crudo del hijo (sin tope de conjunto). DESPUÉS = una llamada a
 *   `equipo` cuyo resultado va acotado por archivo y en total.
 * - schema_chars: peso de la definición de la tool `equipo` en el contexto por
 *   turno cuando está cargada (diferida: 0 hasta que el texto la pide).
 *
 * Librería pura; runner: npx vitest run test/equipo-bench.test.ts.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  buildEquipoPrompts,
  claveBuild,
  EQUIPO_DEFAULT_LIMITS,
  type EquipoBuildState,
  type EquipoJournalLike,
  parsePlan,
  parsePropuestas,
  runEquipoBuild,
} from '../src/core/equipo-build.js';
import { EQUIPO_JOURNAL_KEEP, EquipoJournal } from '../src/core/equipo-journal.js';
import { createEquipoTool, equipoResultText } from '../src/tools/equipo.js';

const L = EQUIPO_DEFAULT_LIMITS;

/** Corpus determinista: 12 archivos de exactamente `maxArchivoChars`. */
export function corpusImplementer(archivos = L.maxArchivos, chars = L.maxArchivoChars): string {
  const partes: string[] = [];
  for (let i = 0; i < archivos; i++) {
    const cuerpo = `${`// archivo ${i}\n`.padEnd(chars - 1, 'x')}\n`;
    partes.push(`Archivo: src/mod/f${i}.ts\n\`\`\`ts\n${cuerpo}\`\`\``);
  }
  return partes.join('\n\n');
}

/** Plan de `pasos` pasos con texto realista (60-90 chars por paso). */
export function corpusPlan(pasos = 500): string {
  return Array.from(
    { length: pasos },
    (_, i) => `${i + 1}. Ajustar el módulo ${i} para el objetivo y cubrirlo con su test`,
  ).join('\n');
}

function medir(reps: number, f: () => void): number {
  // Calentamiento: una pasada fuera de cronómetro.
  f();
  const t0 = performance.now();
  for (let i = 0; i < reps; i++) f();
  return (performance.now() - t0) / reps;
}

export interface EquipoBenchResult {
  prompts: {
    explorer: number;
    planner: number;
    implementer: number;
    revision: number;
    /** Planner con pistas saturadas (1 MB): el tope maxObjetivoChars aguanta. */
    plannerConPistas: number;
  };
  parser: { planMs: number; propuestasMs: number };
  orquestacionMs: number;
  hilo: { antes: number; despues: number };
  schemaChars: number;
  /** Llamadas a subagente: build completo vs. retomado tras caída a mitad. */
  reanudacion: { completo: number; trasCaida: number };
  /** Métricas por fase de un build de 6 pasos: una por llamada a subagente. */
  metricas: { llamadas: number; promptCharsMin: number };
  /** Tamaño del diario en disco: un estado saturado y el peor caso (KEEP builds). */
  diario: { estadoSaturadoBytes: number; peorCasoBytes: number };
  /** Escritura del diario por build de 6 pasos: n.º de guardados y bytes totales. */
  diarioEscritura: { saves: number; bytes: number };
}

export async function medirEquipo(): Promise<EquipoBenchResult> {
  // 1) Tamaño real de los prompts por fase con la exploración saturada (100 KB).
  const exploracionGrande = `Hechos: ${'x'.repeat(100_000)}`;
  const prompts = buildEquipoPrompts('Objetivo de prueba con algo de texto', undefined);
  const promptExplorer = prompts.explorer.length;
  const promptPlanner = prompts.planner(exploracionGrande).length;
  // Las pistas entran en las tres fases (#2588): saturadas no pueden inflar el prompt.
  const promptsConPistas = buildEquipoPrompts(
    'Objetivo de prueba con algo de texto',
    'p'.repeat(1_000_000),
  );
  const promptPlannerConPistas = promptsConPistas.planner(exploracionGrande).length;
  const promptImplementer = prompts.implementer(
    'Paso 1 de prueba',
    1,
    L.maxPasos,
    exploracionGrande,
  ).length;

  // 2) Parser en el peor caso.
  const textoHijo = corpusImplementer();
  const planGrande = corpusPlan();
  const planMs = medir(200, () => parsePlan(planGrande, L.maxPasos));
  const propuestasMs = medir(50, () => parsePropuestas(textoHijo, 1));

  // 3) Orquestación completa con runner instantáneo (incluye revisión cruzada,
  //    que aquí responde «OK»). Se registran los prompts reales por fase.
  const plan6 = corpusPlan(6);
  const promptPorFase = new Map<string, number>();
  const runner = {
    run: async ({ task, role }: { task: string; role: string }) => {
      const fase = task.includes('Revisa estas propuestas') ? 'revision' : role;
      promptPorFase.set(fase, Math.max(promptPorFase.get(fase) ?? 0, task.length));
      if (fase === 'revision') return { text: 'OK' };
      if (role === 'explorer') return { text: 'Hechos de prueba.' };
      if (role === 'planner') return { text: plan6 };
      return { text: corpusImplementer(2, 2_000) };
    },
  };
  const orquestacionMs = await (async () => {
    await runEquipoBuild('x', undefined, runner);
    const t0 = performance.now();
    await runEquipoBuild('x', undefined, runner);
    return performance.now() - t0;
  })();

  // 4) Lo que entra en el hilo principal: ANTES = resultados crudos de 8
  //    delegate sueltos (explorer + planner + 6 implementer con 2 archivos
  //    de 2 000 chars cada uno). DESPUÉS = el texto acotado de `equipo`.
  const crudoImplementer = corpusImplementer(2, 2_000);
  const antes = exploracionGrande.length + plan6.length + 6 * crudoImplementer.length;
  const build = await runEquipoBuild('x', undefined, runner);
  const despues = equipoResultText(build).length;
  const metricasBuild = build.metricas ?? [];

  // 5) Peso del schema de la tool (cuando está cargada; diferida = 0 por turno).
  const tool = createEquipoTool({ tools: () => [] });
  const schemaChars = JSON.stringify({
    name: tool.name,
    label: tool.label,
    description: tool.description,
    parameters: tool.parameters,
  }).length;

  // 6) Reanudación tras caída: llamadas a subagente con diario en memoria.
  //    Build completo de 6 pasos = explorer + planner + 6 implementer + revisión.
  //    Tras una caída con la mitad de los pasos hechos, solo faltan 3 + revisión.
  const diario = new Map<string, EquipoBuildState>();
  const journalMem: EquipoJournalLike = {
    get: (k) => diario.get(k),
    save: (s) => {
      diario.set(s.clave, s);
    },
    remove: (k) => {
      diario.delete(k);
    },
  };
  let llamadas = 0;
  const runnerCuenta = {
    run: async (req: { task: string; role: 'explorer' | 'planner' | 'implementer' }) => {
      llamadas++;
      return runner.run(req);
    },
  };
  llamadas = 0;
  await runEquipoBuild('reanudacion', undefined, runnerCuenta, { journal: journalMem });
  const completo = llamadas;
  // Caída simulada: el diario guardó exploración, plan y los 3 primeros pasos.
  journalMem.save({
    clave: claveBuild('reanudacion', undefined),
    startedAt: Date.now(),
    exploracion: 'Hechos de prueba.',
    plan: parsePlan(plan6, L.maxPasos).pasos,
    propuestas: [1, 2, 3].flatMap(
      (paso) => parsePropuestas(corpusImplementer(2, 2_000), paso).propuestas,
    ),
    fallos: [],
  });
  llamadas = 0;
  await runEquipoBuild('reanudacion', undefined, runnerCuenta, { journal: journalMem });
  const trasCaida = llamadas;

  // 7) Tamaño del diario en disco: un estado saturado (exploración al tope +
  //    12 propuestas de 60 KB + métricas) y el peor caso (KEEP builds a la vez).
  const estadoSaturado = JSON.stringify({
    clave: 'x',
    startedAt: Date.now(),
    exploracion: 'x'.repeat(L.maxContextoChars),
    plan: parsePlan(plan6, L.maxPasos).pasos,
    propuestas: parsePropuestas(corpusImplementer(), 1).propuestas,
    fallos: [],
    metricas: Array.from({ length: 9 }, (_, i) => ({
      fase: `implementer:${i}`,
      ms: 1000,
      promptChars: 6000,
    })),
    revision: { limpia: false, notas: 'x'.repeat(L.maxContextoChars), reparados: [1, 2] },
  }).length;

  // 8) Escritura del diario por build: guarda tras explorer, planner y cada
  //    paso; cada guardado reescribe el fichero entero. Se mide con un diario
  //    real en disco (tmpdir) contando los bytes de cada save.
  const dirTmp = mkdtempSync(join(tmpdir(), 'equipo-bench-journal-'));
  let bytesEscritos = 0;
  let saves = 0;
  try {
    const journalReal = new EquipoJournal(join(dirTmp, 'equipo-builds.json'));
    const journalCuenta = {
      get: (k: string) => journalReal.get(k),
      remove: (k: string) => journalReal.remove(k),
      save: (s: Parameters<EquipoJournal['save']>[0]) => {
        saves++;
        bytesEscritos += JSON.stringify(s).length;
        journalReal.save(s);
      },
    };
    await runEquipoBuild('escritura-diario', undefined, runner, { journal: journalCuenta });
  } finally {
    rmSync(dirTmp, { recursive: true, force: true });
  }

  return {
    prompts: {
      explorer: promptExplorer,
      planner: promptPlanner,
      implementer: promptImplementer,
      revision: promptPorFase.get('revision') ?? 0,
      plannerConPistas: promptPlannerConPistas,
    },
    parser: { planMs, propuestasMs },
    orquestacionMs,
    hilo: { antes, despues },
    schemaChars,
    reanudacion: { completo, trasCaida },
    metricas: {
      llamadas: metricasBuild.length,
      promptCharsMin: Math.min(...metricasBuild.map((m) => m.promptChars)),
    },
    diario: {
      estadoSaturadoBytes: estadoSaturado,
      peorCasoBytes: estadoSaturado * EQUIPO_JOURNAL_KEEP,
    },
    diarioEscritura: { saves, bytes: bytesEscritos },
  };
}

export function tablaEquipo(r: EquipoBenchResult): string {
  const kb = (n: number): string => `${(n / 1000).toFixed(1)} KB`;
  const ms = (n: number): string => `${n.toFixed(2)} ms`;
  return [
    '| medida | valor |',
    '| --- | --- |',
    `| prompt EXPLORER (chars) | ${r.prompts.explorer} |`,
    `| prompt PLANNER con exploración de 100 KB (chars) | ${r.prompts.planner} |`,
    `| prompt PLANNER con pistas de 1 MB (chars) | ${r.prompts.plannerConPistas} |`,
    `| prompt IMPLEMENTER con contexto de 100 KB (chars) | ${r.prompts.implementer} |`,
    `| prompt REVISIÓN (máximo observado, 12 propuestas) | ${r.prompts.revision} |`,
    `| parsePlan, plan de 500 pasos | ${ms(r.parser.planMs)} |`,
    `| parsePropuestas, 720 KB de texto hijo | ${ms(r.parser.propuestasMs)} |`,
    `| orquestación completa (6 pasos, runner instantáneo) | ${ms(r.orquestacionMs)} |`,
    `| hilo principal ANTES (delegate sueltos, crudo) | ${kb(r.hilo.antes)} |`,
    `| hilo principal DESPUÉS (una llamada equipo, acotada) | ${kb(r.hilo.despues)} |`,
    `| schema de la tool cuando está cargada | ${kb(r.schemaChars)} |`,
    `| llamadas a subagente, build completo de 6 pasos | ${r.reanudacion.completo} |`,
    `| llamadas retomando tras caída (3 de 6 pasos hechos) | ${r.reanudacion.trasCaida} |`,
    `| métricas por fase registradas en un build de 6 pasos | ${r.metricas.llamadas} |`,
    `| diario: un estado saturado en disco | ${kb(r.diario.estadoSaturadoBytes)} |`,
    `| diario: peor caso (${EQUIPO_JOURNAL_KEEP} builds saturados) | ${kb(r.diario.peorCasoBytes)} |`,
    `| diario: guardados por build de 6 pasos | ${r.diarioEscritura.saves} |`,
    `| diario: bytes escritos por build de 6 pasos | ${kb(r.diarioEscritura.bytes)} |`,
  ].join('\n');
}
