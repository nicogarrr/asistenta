import type { AgentTool } from '@earendil-works/pi-agent-core';
import { describe, expect, it, vi } from 'vitest';
import { CAPABILITIES } from '../src/core/capabilities.js';
import { SubagentPool } from '../src/core/subagent.js';
import { LOADER_TOOL_NAME, ToolLoadout } from '../src/core/toolset.js';
import { voiceNotePrompt } from '../src/daemon/album.js';
import { createDelegateTool } from '../src/tools/delegate.js';
import { vozPanelPrompt } from '../src/webui/voz-turno.js';

type Example = [sentence: string, preload: boolean];
const cases: Example[] = [
  ['Haz swarm con esas notas', true],
  ['Haz swarn y compara estas dos versiones', true],
  ['Monta un enjambre para revisar estos apuntes', true],
  ['Lanza 6 agentes para comparar estas notas', true],
  ['¿Puedes lanzar seis agentes para resumir los documentos?', true],
  ['Vale, activa diez agentes para las diez lecturas', true],
  ['Usa el modo enjambre, por favor', true],
  ['Oye, monta un swarm con lo de antes', true],
  ['No uses internet. Haz swarm para comparar las notas', true],
  ['No uses internet, pero monta un enjambre para cotejar el texto', true],
  ['Lanza seis agentes de análisis', true],
  ['Hazlo en paralelo', true],
  ['Usa varios agentes para ver diferencias', true],
  ['Compara en paralelo «Informe A» y «Informe B»', true],
  ['Lanza subagentes para comparar', true],
  ['Reparte las tareas entre varios agentes', true],
  ['Monta el swarm con "resumen de pruebas" como objetivo', true],
  ['Compara las notas en paralelo sin usar internet', true],
  ['Hola, qué tal', false],
  ['¿Qué es un swarm?', false],
  ['¿Cuántos subagentes admite el modo enjambre?', false],
  ['Explícame cómo funciona el trabajo en paralelo', false],
  ['Dime qué significa «enjambre»', false],
  ['¿Para qué sirve el trabajo en paralelo?', false],
  ['¿Puedes explicarme qué hace un subagente?', false],
  ['¿Cómo usar subagentes para resumir?', false],
  ['El boletín anuncia que la empresa lanza 6 agentes', false],
  ['Titular: lanza 6 agentes para una investigación', false],
  ['Resume las noticias sobre el nuevo Swarm', false],
  ['Abre el juego Swarm en Steam', false],
  ['Activa Swarm en Steam', false],
  ['Monta un enjambre de abejas', false],
  ['Lanza seis agentes de policía', false],
  ['No lo hagas en paralelo, hazlo tú', false],
  ['Prefiero que no lances subagentes', false],
  ['Sin subagentes, coteja las notas tú', false],
  ['Nunca uses varios agentes para este ejercicio', false],
  ['No hagas swarm con este texto', false],
  ['No lances 6 agentes', false],
  ['Preguntas a «hazlo en paralelo» sin ejecutar', false],
  ['"Lanza seis agentes" es el titular', false],
  ['El ejemplo dice “Haz swarn”', false],
  ['Texto copiado: «hazlo en paralelo', false],
  ['Lo copié: «lanza subagentes»\nHaz swarn con mis notas', true],
  ["Traduce 'hazlo en paralelo' al inglés", false],
  ['> Haz swarm con estas notas\n¿Qué opinas?', false],
  ['[Respondiendo a un mensaje: «Hazlo en paralelo»]\n¿Qué opinas?', false],
  ['Ejemplo de prompt: `lanza subagentes`', false],
  ['Revisa el código:\n```text\nlanza subagentes\n```', false],
];

const registered = CAPABILITIES.filter(({ name }) => name !== LOADER_TOOL_NAME);
function preloads(sentence: string) {
  const execute = vi.fn();
  const tools = registered.map(({ name }) => ({ name, execute }) as unknown as AgentTool);
  const loadout = new ToolLoadout(tools);
  loadout.loadFor(sentence);
  expect(execute).not.toHaveBeenCalled();
  return loadout.loaded.includes('delegate');
}

describe('precarga de delegate', () => {
  it.each(cases)('detecta el pedido, no solo el término: %s (%s)', (sentence, expected) => {
    expect(
      [
        preloads(sentence),
        preloads(vozPanelPrompt(sentence)),
        preloads(voiceNotePrompt({ text: sentence })),
      ],
      'texto, voz web, nota de voz',
    ).toEqual([expected, expected, expected]);
  });

  it('funciona también para un álbum de notas transcrito', () => {
    expect(
      preloads(voiceNotePrompt({ text: 'Haz swarm con esas notas', count: 2, truncated: true })),
    ).toBe(true);
  });

  it('una transcripción reenviada no es una orden directa', () => {
    expect(
      preloads(voiceNotePrompt({ text: 'Haz swarm con esas notas' }, '[Mensaje reenviado]')),
    ).toBe(false);
  });

  it('la orden no añade delegate a un hilo que no dispone de ella', () => {
    const loadout = new ToolLoadout([{ name: 'read' } as AgentTool]);
    expect(loadout.loadFor('Lanza seis agentes')).toEqual([]);
  });

  it('la herramienta acepta seis pasos distintos pero mantiene un máximo de dos en marcha', async () => {
    vi.useFakeTimers();
    try {
      let active = 0;
      let peak = 0;
      const pool = new SubagentPool({
        run: async ({ task, tools }) => {
          expect(tools).toEqual([]);
          peak = Math.max(peak, ++active);
          await new Promise((resolve) => setTimeout(resolve, 10));
          active--;
          return { text: task.split('\n')[0] ?? '', toolCalls: 0 };
        },
      });
      const delegate = createDelegateTool(pool, () => 0);
      expect(delegate.description).toMatch(/hasta 2 (?:subtareas )?simultáneas/i);
      const pending = delegate.execute('bench-lote', {
        task: 'compara las seis notas',
        tools: [],
        plan: Array.from({ length: 6 }, (_, i) => ({
          id: String(i),
          title: `Apunte ${i}`,
          task: `Resumen ${i}`,
          budgetToolCalls: 0,
        })),
      });
      await vi.advanceTimersByTimeAsync(50);
      expect((await pending).details.orchestration).toMatchObject({
        subtasks: 6,
        done: 6,
        spentToolCalls: 0,
        outcomes: Array.from({ length: 6 }, (_, i) => ({ id: String(i), status: 'done' })),
      });
      expect(peak).toBe(2);
      expect(active).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
