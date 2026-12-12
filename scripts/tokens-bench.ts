/**
 * Batería reproducible de tokens de contexto/memoria/historial (frente A).
 *
 * Corpus sintético determinista (sin datos del dueño): 60 recuerdos de temas
 * mezclados, perfil de 25 hechos e historial largo multi-turno con resultados
 * de herramienta grandes. Mide con el mismo estimador que usa producción
 * (estimateTokens: 4 chars/token, src/core/history.ts), así que las cifras
 * son comparables antes/después aunque el proveedor cuente distinto.
 *
 * Uso: npx tsx scripts/tokens-bench.ts
 * Imprime JSON: tokens por tarea (charla corta, tarea con memoria, tarea
 * larga) en modo clásico y en modo selectivo (si el código lo soporta; en el
 * árbol anterior al frente A el tercer argumento se ignora y ambos coinciden),
 * más las comprobaciones de calidad (hecho relevante completo, reglas
 * aprendidas presentes, decisiones del usuario intactas en el resumen).
 */
import { compactHistory, estimateAll, renderForSummary } from '../src/core/history.js';
import { buildSystemPrompt } from '../src/core/prompt.js';
import { dedupeContextNote } from '../src/daemon/context-note.js';
import { renderMemoryContext } from '../src/memory/context.js';
import { buildMemoryPromptSection } from '../src/memory/prompt.js';
import type { MemoryEntry } from '../src/memory.js';

const tok = (s: string) => Math.ceil(s.length / 4);

const TEMAS: Array<[string, string]> = [
  [
    'piso',
    'El piso de Gijón en la calle Corrida cuesta 185.000 euros, tiene tres habitaciones y garaje incluido',
  ],
  [
    'piso',
    'El piso de Oviedo cerca del parque San Francisco pide 210.000 euros y no tiene ascensor',
  ],
  [
    'trabajo',
    'La oferta de ingeniero de datos en remoto paga 42.000 euros y pide experiencia con dbt y Airflow',
  ],
  [
    'inversion',
    'La tesis de Inditex espera un margen operativo del 18 por ciento y recompra de acciones este año',
  ],
  ['familia', 'El cumpleaños de su madre es el 14 de marzo y le gustan las flores de temporada'],
  [
    'salud',
    'En press banca levanta 53 kg y entrena tres días por semana en el gimnasio del barrio',
  ],
  [
    'viaje',
    'El vuelo a Lisboa sale el viernes a las 18:27 y el hotel está junto a la estación de Rossio',
  ],
  [
    'coche',
    'El coche pasa la ITV en noviembre y el taller de confianza está en el polígono de Somonte',
  ],
  ['idiomas', 'Está aprendiendo portugués brasileño con una clase semanal los martes por la tarde'],
  [
    'cocina',
    'La receta de fabada de su abuela lleva compango de Tineo y se cuece a fuego lento tres horas',
  ],
];

function corpus(): MemoryEntry[] {
  const out: MemoryEntry[] = [];
  for (let i = 0; i < 60; i++) {
    const [tag, base] = TEMAS[i % TEMAS.length] as [string, string];
    out.push({
      id: `m${i}`,
      date: `2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`,
      text: `${base} (apunte ${i} de seguimiento con detalle suficiente para pasar de ochenta caracteres).`,
      tags: [tag],
      supersedes: [],
      supersededBy: null,
    } as MemoryEntry);
  }
  // Reglas aprendidas (pineadas): deben ir siempre completas.
  for (let i = 0; i < 3; i++) {
    out.push({
      id: `regla${i}`,
      date: '2026-12-01',
      text: `Regla aprendida ${i}: no repetir la pregunta cuando ya consta la respuesta en la conversación.`,
      tags: ['aprendido'],
      supersedes: [],
      supersededBy: null,
    } as MemoryEntry);
  }
  return out;
}

const PERFIL = Array.from({ length: 25 }, (_, i) => {
  const [tag, base] = TEMAS[i % TEMAS.length] as [string, string];
  return `- [p${i}] (2026-11-0${1 + (i % 9)}) #${tag} ${base}.`;
}).join('\n');

const profileStub = {
  render: () => PERFIL,
  load: () => Array.from({ length: 25 }, () => ({ supersededBy: null })),
};

function notaMemoria(entries: MemoryEntry[], query: string, selective: boolean) {
  const r = renderMemoryContext(entries, '2026-12-13', { query, selective } as never) as
    | (ReturnType<typeof renderMemoryContext> & { relevantBody?: string })
    | null;
  const rawSection = buildMemoryPromptSection({ profile: profileStub, memoryBody: r?.body });
  const rawRelevant = r?.relevantBody
    ? `<memoria_relevante>\n${r.relevantBody}\n</memoria_relevante>`
    : '';
  // Como en producción: la nota entera pasa por la deduplicación entre superficies.
  const nota = dedupeContextNote([rawSection, rawRelevant].filter(Boolean).join('\n'));
  const corte = nota.indexOf('<memoria_relevante>');
  const section = corte === -1 ? nota : nota.slice(0, corte).trimEnd();
  const relevant = corte === -1 ? '' : nota.slice(corte);
  return { section, relevant, render: r };
}

function historialLargo() {
  const msgs: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 30; i++) {
    msgs.push({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Turno ${i}: revisa el piso de Gijón y dime si baja de 185.000 euros, decisión: no pagar más de eso.`,
        },
      ],
    });
    msgs.push({
      role: 'assistant',
      content: [{ type: 'text', text: `He revisado el anuncio del turno ${i}. `.repeat(60) }],
    });
    msgs.push({
      role: 'toolResult',
      content: [{ type: 'text', text: `Resultado herramienta turno ${i}: `.repeat(200) }],
    });
  }
  return msgs as never[];
}

async function main() {
  const entries = corpus();
  const system = buildSystemPrompt(false);
  const tareas: Record<string, unknown> = {};

  for (const [nombre, query] of [
    ['charla_corta', 'hola, ¿qué tal?'],
    ['tarea_memoria', '¿qué piso de Gijón me gustaba y cuánto costaba?'],
    ['tarea_sin_memoria', 'escribe un haiku sobre la lluvia'],
  ] as const) {
    const clasico = notaMemoria(entries, query, false);
    const selectivo = notaMemoria(entries, query, true);
    tareas[nombre] = {
      query,
      clasico: {
        sistema: tok(system),
        perfil_y_memoria: tok(clasico.section),
        relevante: tok(clasico.relevant),
        total_contexto: tok(system) + tok(clasico.section) + tok(clasico.relevant) + tok(query),
      },
      selectivo: {
        sistema: tok(system),
        perfil_y_memoria: tok(selectivo.section),
        relevante: tok(selectivo.relevant),
        total_contexto: tok(system) + tok(selectivo.section) + tok(selectivo.relevant) + tok(query),
      },
      calidad: {
        // El hecho del piso de Gijón completo (no snippet de 80) en algún bloque.
        hecho_gijon_completo_clasico: (clasico.section + clasico.relevant).includes(
          'garaje incluido',
        ),
        hecho_gijon_completo_selectivo: (selectivo.section + selectivo.relevant).includes(
          'garaje incluido',
        ),
        reglas_aprendidas_clasico: (clasico.section.match(/Regla aprendida/g) ?? []).length,
        reglas_aprendidas_selectivo: (selectivo.section.match(/Regla aprendida/g) ?? []).length,
      },
    };
  }

  // Memoria sola (sin perfil que la duplique): el tope selectivo en estado puro.
  const memClasica = renderMemoryContext(entries, '2026-12-13');
  const memSelectiva = renderMemoryContext(entries, '2026-12-13', {
    query: 'hola, ¿qué tal?',
    selective: true,
  });
  tareas.memoria_sola = {
    clasica_tokens: tok(memClasica?.body ?? ''),
    selectiva_tokens: tok(memSelectiva?.body ?? ''),
    relevante_tokens: tok(memSelectiva?.relevantBody ?? ''),
  };

  const historial = historialLargo();
  const transcript = renderForSummary(historial);
  const compactado = await compactHistory(
    historial,
    async () =>
      'Objetivo: vigilar el piso de Gijón. Decisiones: no pagar más de 185.000 euros. '.repeat(8),
    { triggerTokens: 10_000, keepRecentTokens: 3_000 },
    async () => ['No pagar más de 185.000 euros por el piso de Gijón'],
  );
  tareas.tarea_larga = {
    mensajes: historial.length,
    historial_tokens_antes: estimateAll(historial),
    transcript_resumen_tokens: tok(transcript),
    // Resumen + extracción reciben el mismo transcript: dos llamadas.
    entrada_dos_llamadas_tokens: tok(transcript) * 2,
    historial_tokens_despues_compactar: compactado.after,
    compactado: compactado.compacted,
    calidad: {
      decision_usuario_en_transcript: transcript.includes('decisión: no pagar más de eso'),
      hechos_extraidos: compactado.facts.length,
    },
  };

  console.log(JSON.stringify({ estimador: 'chars/4 (estimateTokens)', tareas }, null, 2));
}

await main();
