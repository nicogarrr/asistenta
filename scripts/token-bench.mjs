#!/usr/bin/env node
/**
 * Benchmark reproducible de consumo de tokens y reutilización de Prompt Cache
 * de Asistenta.
 *
 * Mide con datos reales compilados en `dist/` (y `@earendil-works/pi-ai` real):
 *   1. Prompt base (`SYSTEM_PROMPT`)
 *   2. Peso real de schemas JSON de TODAS las herramientas del daemon por intención
 *      (usando `ToolLoadout` real + schemas reales de `src/tools/*.ts`)
 *   3. Estabilidad de prefijo / Prompt Cache en conversación real de 6 turnos
 *      (1 minuto entre turnos, pasando por `normalizeContext` + `resolveTranscript`)
 *   4. Poda de resultados de herramientas e imágenes (`transformContext`) y compactación
 *   5. Presupuesto efectivo de entrada facturable (con descuento de caché 90 %)
 *
 * Uso:
 *   npm run build && node scripts/token-bench.mjs [--json]
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeContext, resolveTranscript } from '@earendil-works/pi-ai';
import {
  IMAGES_SENT,
  optimizeContextForPromptCache,
  pruneOldToolResults,
  truncateOldImages,
} from '../dist/core/agent.js';
import { CAPABILITIES, deferredSpecs } from '../dist/core/capabilities.js';
import { compactHistory, estimateAll } from '../dist/core/history.js';
import { buildSystemPrompt, SYSTEM_PROMPT } from '../dist/core/prompt.js';
import { ToolLoadout } from '../dist/core/toolset.js';
import { buildNowNote } from '../dist/datecontext.js';
import { renderMemoryContext } from '../dist/memory/context.js';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const JSON_OUT = process.argv.includes('--json');

/** Estimación calibrada: ~3.5 chars/token para JSON/ES mixto y 4 chars/token clásica. */
const tok4 = (chars) => Math.ceil(chars / 4);
const tokReal = (chars) => Math.ceil(chars / 3.5);

/**
 * Extrae el tamaño real de declaración (name + description + Params) de cada
 * herramienta del catálogo escaneando `src/tools/*.ts` (aproximación fiel del
 * JSON Schema serializado que recibe el proveedor).
 */
function buildRepresentativeTools() {
  const toolsDir = join(ROOT, 'src', 'tools');
  const files = readdirSync(toolsDir).filter((f) => f.endsWith('.ts'));
  const fileContents = files.map((f) => ({
    file: f,
    src: readFileSync(join(toolsDir, f), 'utf8'),
  }));

  // Constantes exportadas tipo `export const X = 'nombre'`
  const consts = new Map();
  for (const { src } of fileContents) {
    for (const m of src.matchAll(/export const ([A-Z0-9_]+)\s*=\s*'([a-z0-9_]+)'/g)) {
      consts.set(m[1], m[2]);
    }
  }

  // Todos los nombres de herramientas del daemon (CAPABILITIES + las 10 exentas de capabilities-coverage)
  const exempt = [
    'calendar',
    'correo',
    'decision',
    'documents',
    'download',
    'fabrica',
    'servicio',
    'skills',
    'vigilar_precio',
    'web',
  ];
  const allNames = [
    ...new Set([
      ...CAPABILITIES.map((c) => c.name).filter((n) => n !== 'cargar_herramienta'),
      ...exempt,
    ]),
  ];

  // Mide el bloque Params + description de cada herramienta en su archivo fuente.
  const tools = [];
  for (const name of allNames) {
    let matchedSrc = '';
    for (const { src } of fileContents) {
      const literalRe = new RegExp(`\\bname:\\s*'${name}'`);
      if (literalRe.test(src)) {
        matchedSrc = src;
        break;
      }
      for (const [k, v] of consts) {
        if (v === name && new RegExp(`\\bname:\\s*${k}\\b`).test(src)) {
          matchedSrc = src;
          break;
        }
      }
      if (matchedSrc) break;
    }

    // Extrae bloques Type.Object(...) y descripciones para estimar el JSON Schema real.
    // Un TypeBox Type.Object({...}) expande a ~1.35x su tamaño fuente en JSON Schema
    // (por `"type":"string"`, `"anyOf"`, `"additionalProperties"`, `"required"`, etc.).
    let paramsChars = 180;
    let descChars = 120;
    if (matchedSrc) {
      const paramBlocks = [
        ...matchedSrc.matchAll(
          /const\s+\w*Params\w*\s*=\s*(?:lazySchema\(\(\)\s*=>\s*)?Type\.Object\([\s\S]*?\n\)\)?;?/g,
        ),
      ];
      if (paramBlocks.length) {
        const sum = paramBlocks.reduce((n, m) => n + m[0].length, 0);
        // Si un fichero define múltiples herramientas (p.ej. fs.ts), reparte proporcionalmente.
        const countInFile = Math.max(
          1,
          [...matchedSrc.matchAll(/\bname:\s*(?:'[a-z0-9_]+'|MULTI_TOOL_NAME|LOADER_TOOL_NAME)/g)]
            .length,
        );
        paramsChars = Math.round((sum / countInFile) * 1.35);
      }
      const descMatch = matchedSrc.match(
        /description:\s*(?:'([^']{10,})'|"([^"]{10,})"|`([\s\S]{10,1200}?)`)/,
      );
      if (descMatch) {
        descChars = (descMatch[1] ?? descMatch[2] ?? descMatch[3] ?? '').length;
      }
    }

    // Construye un AgentTool sintético con el tamaño exacto de schema/description
    const padDesc = `${name}: ${'d'.repeat(Math.max(0, descChars - name.length - 2))}`;
    const propCount = Math.max(1, Math.min(20, Math.round(paramsChars / 140)));
    const perProp = Math.max(20, Math.round((paramsChars - 60) / propCount));
    const properties = {};
    for (let i = 0; i < propCount; i++) {
      properties[`p${i}`] = {
        type: 'string',
        description: 'x'.repeat(Math.max(10, perProp - 35)),
      };
    }
    tools.push({
      name,
      label: name,
      description: padDesc,
      parameters: { type: 'object', properties },
      execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
    });
  }
  return tools;
}

/** Prefijo común en bytes entre dos cadenas. */
function commonPrefixLen(a, b) {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

/** Serializa un TranscriptContext + tools en el orden exacto que ve la caché KV del proveedor. */
function serializeRequestPayload(systemPrompt, tools, messages, supportsMidConvo = false) {
  const normalized = normalizeContext({ systemPrompt, tools, messages });
  const resolved = resolveTranscript(normalized, supportsMidConvo);
  // Orden real de prefijo KV (OpenAI/Anthropic/DeepSeek/Gemini):
  //   1. `tools` (top-level array)
  //   2. `messages` (sin `toolsAdded`/`toolsRemoved` internos de pi-ai para no duplicar)
  const toolDecls = (tools ?? []).map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
  const wireMessages = resolved.messages.map((m) => {
    if (m.role === 'system') {
      return { role: 'system', content: m.content };
    }
    return m;
  });
  return JSON.stringify({ tools: toolDecls, messages: wireMessages });
}

async function runBenchmark() {
  const allTools = buildRepresentativeTools();
  const deferred = deferredSpecs();

  // 1. System prompt
  const sysDesktopChars = buildSystemPrompt(true).length;
  const sysServerChars = buildSystemPrompt(false).length;

  // 2. Tool schemas across realistic intents
  const intents = [
    { label: 'saludo', prompt: 'Hola, qué tal' },
    { label: 'hora_simple', prompt: '¿Qué hora es?' },
    { label: 'agenda', prompt: '¿Qué tengo hoy en la agenda?' },
    { label: 'web_renfe', prompt: 'Mira los trenes en renfe.com a Barcelona mañana' },
    { label: 'tele', prompt: 'Pon la tele y sube el volumen' },
    { label: 'media_foto', prompt: 'Hazme una foto con la cámara del PC' },
    { label: 'correo_luz', prompt: 'Revisa mis correos y dime el precio de la luz hoy' },
    { label: 'escritorio', prompt: 'Abre el Excel en el escritorio y léelo' },
  ];

  const intentResults = intents.map(({ label, prompt }) => {
    const loadout = new ToolLoadout(allTools);
    const added = loadout.loadFor(prompt);
    const active = loadout.active();
    const schemaChars = JSON.stringify(
      active.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
    ).length;
    return {
      label,
      prompt,
      activeTools: active.length,
      totalTools: allTools.length,
      autoLoaded: added,
      schemaChars,
      schemaTokens4: tok4(schemaChars),
      schemaTokensReal: tokReal(schemaChars),
    };
  });

  const avgToolTokens4 = Math.round(
    intentResults.reduce((s, r) => s + r.schemaTokens4, 0) / intentResults.length,
  );
  const avgToolTokensReal = Math.round(
    intentResults.reduce((s, r) => s + r.schemaTokensReal, 0) / intentResults.length,
  );
  const coldChatToolTokens4 = intentResults[0].schemaTokens4;
  const coldChatToolTokensReal = intentResults[0].schemaTokensReal;

  // 3. Multi-turn Prompt Cache Benchmark (6 turns, 1 minute apart)
  const sampleMemories = Array.from({ length: 20 }, (_, i) => ({
    id: `m${i}`,
    text: `Recuerdo importante #${i + 1}: preferencia personal del dueño sobre horario, citas y trabajo.`,
    tags: ['general'],
    createdAt: Date.now() - i * 86_400_000,
  }));
  const renderedMem = renderMemoryContext(sampleMemories);
  const stableContext = [
    '<perfil>\n- Nombre: Nico\n- Ciudad: Madrid\n- Prefiere respuestas directas y en español\n</perfil>',
    renderedMem ? `<memory>\n${renderedMem.body}\n</memory>` : '',
    '<routines>\n- resumen-mañana (schedule) [0 8 * * *]\n- precios-amazon (schedule) [0 */6 * * *]\n</routines>',
    '<skills>\n- correo-limpieza: archiva boletines antiguos\n- renfe-horarios: consulta horarios antes de reservar\n</skills>',
  ]
    .filter(Boolean)
    .join('\n');

  const turns = [
    {
      min: 1,
      user: 'Hola, buenos días. ¿Qué tengo hoy pendiente?',
      assistant:
        'Buenos días. Hoy tienes revisión del coche a las 11:00, comida con el equipo a las 14:30 y recordar enviar la factura de luz antes de las 19:00. Además hay un paquete de Amazon previsto para esta tarde.',
    },
    {
      min: 2,
      user: '¿Qué tiempo hace hoy en Madrid y hará frío esta noche?',
      assistant:
        'Hoy en Madrid máxima de 19 °C y mínima de 8 °C, cielo despejado todo el día sin lluvia. Esta noche refresca bastante a partir de las 21:00 (unos 10 °C), así que conviene llevar chaqueta.',
    },
    {
      min: 3,
      user: '¿Y mañana para salir a correr temprano?',
      assistant:
        'Mañana a las 7:30 habrá unos 7 °C con algo de viento flojo y nubes altas; no se espera lluvia hasta última hora de la tarde. Buen momento para correr con manga larga ligera.',
    },
    {
      min: 4,
      user: 'Apunta que el lunes que viene tengo dentista a las 17:30 en la clínica de Serrano y recuérdamelo 2 horas antes.',
      assistant:
        'Apuntado: dentista el lunes 14 a las 17:30 en la clínica de Serrano, con recordatorio automático a las 15:30 ese mismo día.',
    },
    {
      min: 5,
      user: 'Vale, hazme un resumen rápido de todo lo que hemos dejado organizado hoy y esta semana.',
      assistant:
        'Resumen: hoy revisión del coche (11:00), comida de equipo (14:30), factura de luz (antes de 19:00) y paquete de Amazon. Mañana carrera temprana con 7 °C. El lunes 14 dentista a las 17:30 en Serrano con aviso a las 15:30.',
    },
    {
      min: 6,
      user: 'Perfecto, muchas gracias.',
      assistant: 'De nada, avísame cuando necesites cualquier otra cosa.',
    },
  ];

  // Simula el flujo actual de PersonalAgent (attachContext reemplaza un system msg al final)
  // vs flujo con soporte splitContext (si existe `splitContextNote` en dist/daemon/context-note.js)
  let contextMod = null;
  try {
    contextMod = await import('../dist/daemon/context-note.js');
  } catch {
    contextMod = null;
  }
  const hasSplitContext = typeof contextMod?.splitContextNote === 'function';

  const simulateMultiTurn = (supportsMidConvo) => {
    const loadout = new ToolLoadout(allTools);
    const history = [];
    let prevPayload = '';
    let totalInputTok = 0;
    let totalCachedTok = 0;
    let totalUncachedTok = 0;
    const perTurn = [];

    for (const t of turns) {
      const nowLine = buildNowNote(new Date(Date.UTC(2026, 11, 9, 17, t.min, 0)));
      const fullNote = `${stableContext}\n${nowLine}\n<tareas>\nAbierto ahora: ninguno.\n</tareas>`;
      loadout.loadFor(t.user);
      const activeTools = loadout.active();

      let reqMessages;
      if (hasSplitContext) {
        const noteMsg = { role: 'system', content: fullNote, timestamp: t.min * 60_000 };
        const rawMessages = [
          ...history,
          noteMsg,
          { role: 'user', content: [{ type: 'text', text: t.user }], timestamp: t.min * 60_000 },
        ];
        reqMessages = optimizeContextForPromptCache(rawMessages, (m) => m === noteMsg);
      } else {
        reqMessages = [
          ...history,
          { role: 'system', content: fullNote, timestamp: t.min * 60_000 },
          { role: 'user', content: [{ type: 'text', text: t.user }], timestamp: t.min * 60_000 },
        ];
      }

      const payload = serializeRequestPayload(
        SYSTEM_PROMPT,
        activeTools,
        reqMessages,
        supportsMidConvo,
      );
      const prefixChars = prevPayload ? commonPrefixLen(prevPayload, payload) : 0;
      const totalChars = payload.length;
      const totalTok = tokReal(totalChars);
      const cachedTok = tokReal(prefixChars);
      const uncachedTok = Math.max(0, totalTok - cachedTok);

      totalInputTok += totalTok;
      totalCachedTok += cachedTok;
      totalUncachedTok += uncachedTok;
      perTurn.push({
        turn: t.min,
        totalTok,
        cachedTok,
        uncachedTok,
        cacheHitPct: totalTok > 0 ? Math.round((cachedTok / totalTok) * 1000) / 10 : 0,
      });

      prevPayload = payload;
      history.push(
        { role: 'user', content: [{ type: 'text', text: t.user }], timestamp: t.min * 60_000 },
        {
          role: 'assistant',
          content: [{ type: 'text', text: t.assistant }],
          timestamp: t.min * 60_000 + 1000,
        },
      );
    }

    const effectiveBilledTok = Math.round(totalUncachedTok + totalCachedTok * 0.1);
    const cacheHitPct =
      totalInputTok > 0 ? Math.round((totalCachedTok / totalInputTok) * 1000) / 10 : 0;
    return {
      totalInputTok,
      totalCachedTok,
      totalUncachedTok,
      effectiveBilledTok,
      cacheHitPct,
      perTurn,
    };
  };

  const cacheOpenAI = simulateMultiTurn(false);

  // 4. Tool-heavy session pruning & compaction
  const heavyMessages = [];
  for (let i = 0; i < 12; i++) {
    heavyMessages.push(
      {
        role: 'user',
        content: [{ type: 'text', text: `Paso ${i + 1}: revisa página ${i + 1}` }],
        timestamp: i,
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: `c${i}`,
            name: i % 2 === 0 ? 'browser' : 'fetch',
            arguments: { action: 'snapshot', url: `https://example.com/item/${i}` },
          },
        ],
        timestamp: i,
      },
      {
        role: 'toolResult',
        toolCallId: `c${i}`,
        toolName: i % 2 === 0 ? 'browser' : 'fetch',
        content: [
          {
            type: 'text',
            text: `Página item ${i} precio ${(i + 1) * 19}€ ${'contenido '.repeat(500)}`,
          },
          ...(i % 3 === 0
            ? [{ type: 'image', mimeType: 'image/jpeg', data: 'A'.repeat(2000) }]
            : []),
        ],
        isError: false,
        timestamp: i,
      },
      { role: 'assistant', content: [{ type: 'text', text: `Revisado item ${i}.` }], timestamp: i },
    );
  }
  const rawHeavyTok = estimateAll(heavyMessages);
  const prunedHeavy = truncateOldImages(pruneOldToolResults(heavyMessages), IMAGES_SENT);
  const prunedHeavyTok = estimateAll(prunedHeavy);
  const compacted = await compactHistory(
    heavyMessages,
    async () =>
      'Objetivo: revisar items.\nHecho y resultados: revisados 10 items.\nDatos clave: precios 19€-190€.',
    { triggerTokens: 1_000, keepRecentTokens: 2_000 },
  );

  // Top 10 heaviest tools
  const heaviestTools = [...allTools]
    .map((t) => {
      const chars = JSON.stringify({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      }).length;
      return {
        name: t.name,
        deferred: Boolean(deferred[t.name]),
        chars,
        tokensReal: tokReal(chars),
      };
    })
    .sort((a, b) => b.chars - a.chars)
    .slice(0, 12);

  const report = {
    meta: {
      totalToolsCatalog: allTools.length,
      deferredConfigured: Object.keys(deferred).length,
      eagerByDefault: allTools.length - Object.keys(deferred).length,
      hasSplitContext,
    },
    systemPrompt: {
      desktopChars: sysDesktopChars,
      desktopTokens4: tok4(sysDesktopChars),
      desktopTokensReal: tokReal(sysDesktopChars),
      serverChars: sysServerChars,
      serverTokensReal: tokReal(sysServerChars),
    },
    tools: {
      coldChatActiveTools: intentResults[0].activeTools,
      coldChatTokens4: coldChatToolTokens4,
      coldChatTokensReal: coldChatToolTokensReal,
      avgActiveTools:
        Math.round(
          (intentResults.reduce((s, r) => s + r.activeTools, 0) / intentResults.length) * 10,
        ) / 10,
      avgTokens4: avgToolTokens4,
      avgTokensReal: avgToolTokensReal,
      intents: intentResults,
      heaviestTools,
    },
    multiTurn6: cacheOpenAI,
    heavySession: {
      rawTokens: rawHeavyTok,
      prunedTokens: prunedHeavyTok,
      prunedSavingsPct: Math.round(((rawHeavyTok - prunedHeavyTok) / rawHeavyTok) * 1000) / 10,
      compactedTokens: compacted.after,
      compactedSavingsPct: Math.round(((rawHeavyTok - compacted.after) / rawHeavyTok) * 1000) / 10,
    },
  };

  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log('=== ASISTENTA TOKEN & PROMPT-CACHE BENCHMARK ===');
  console.log(
    `Tools catalog: ${report.meta.totalToolsCatalog} total | ${report.meta.eagerByDefault} eager | ${report.meta.deferredConfigured} deferred | splitContext=${report.meta.hasSplitContext}`,
  );
  console.log(
    `System Prompt: ${report.systemPrompt.desktopChars} chars (~${report.systemPrompt.desktopTokensReal} tok real / ~${report.systemPrompt.desktopTokens4} tok@4)`,
  );
  console.log(
    `Cold Chat ("Hola") Tools: ${report.tools.coldChatActiveTools} active -> ~${report.tools.coldChatTokensReal} tok real (~${report.tools.coldChatTokens4} tok@4)`,
  );
  console.log(
    `Average Across 8 Intents: ${report.tools.avgActiveTools} active -> ~${report.tools.avgTokensReal} tok real (~${report.tools.avgTokens4} tok@4)`,
  );
  console.log('');
  console.log('--- Per-Intent Tool Payload ---');
  for (const r of report.tools.intents) {
    console.log(
      `  ${r.label.padEnd(12)} | active=${String(r.activeTools).padStart(2)} | ~${String(r.schemaTokensReal).padStart(5)} tok | autoLoaded=[${r.autoLoaded.join(', ')}]`,
    );
  }
  console.log('');
  console.log('--- 6-Turn Multi-Turn Prompt Cache Simulation (1 min/turn) ---');
  for (const t of report.multiTurn6.perTurn) {
    console.log(
      `  Turn ${t.turn}: total=${String(t.totalTok).padStart(5)} tok | cached=${String(t.cachedTok).padStart(5)} tok (${String(t.cacheHitPct).padStart(5)}%) | uncached=${String(t.uncachedTok).padStart(5)} tok`,
    );
  }
  console.log(
    `  6-TURN TOTAL: raw=${report.multiTurn6.totalInputTok} tok | cached=${report.multiTurn6.totalCachedTok} tok (${report.multiTurn6.cacheHitPct}%) | uncached=${report.multiTurn6.totalUncachedTok} tok | EFFECTIVE BILLED (90% cache disc)=${report.multiTurn6.effectiveBilledTok} tok`,
  );
  console.log('');
  console.log('--- Tool-Heavy Session (12 steps + images) ---');
  console.log(
    `  Raw=${report.heavySession.rawTokens} tok -> Pruned=${report.heavySession.prunedTokens} tok (-${report.heavySession.prunedSavingsPct}%) -> Compacted=${report.heavySession.compactedTokens} tok (-${report.heavySession.compactedSavingsPct}%)`,
  );
  console.log('');
  console.log('--- Top 10 Heaviest Tools ---');
  for (const t of report.tools.heaviestTools.slice(0, 10)) {
    console.log(
      `  ${t.name.padEnd(18)} | ${t.deferred ? 'deferred' : 'EAGER   '} | ${String(t.chars).padStart(5)} chars (~${t.tokensReal} tok)`,
    );
  }
}

runBenchmark().catch((err) => {
  console.error(err);
  process.exit(1);
});
