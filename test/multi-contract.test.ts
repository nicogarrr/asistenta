import type { AgentTool } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';
import { Type } from '../src/core/lazy-schema.js';
import { createMultiTool, MULTI_STEP_CHARS } from '../src/tools/multi.js';

/** Contrato de salida de `varias`: da igual qué devuelva cada paso, el texto final
 * es válido (sin surrogate suelto), cada paso respeta el tope y nada lanza. */
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const EMOJI = '😀';

const tool = (name: string, make: () => string, mode: 'ok' | 'soft' | 'throw'): AgentTool =>
  ({
    name,
    label: name,
    description: name,
    parameters: Type.Object({}),
    execute: async () => {
      const text = make();
      if (mode === 'throw') throw new Error(text);
      return {
        content: [{ type: 'text', text }],
        details: {},
        ...(mode === 'soft' ? { isError: true } : {}),
      };
    },
  }) as unknown as AgentTool;

async function out(text: () => string, mode: 'ok' | 'soft' | 'throw') {
  const t = createMultiTool({
    tools: () => [tool('x', text, mode)],
    check: async () => ({ verdict: 'allow', reason: 'ok' }),
    settle: () => {},
    actor: 'local',
  });
  const r = await t.execute('c', { pasos: [{ tool: 'x', args: {} }] } as never);
  return (r.content[0] as { text: string }).text;
}

describe('varias: contrato de salida', () => {
  for (const mode of ['ok', 'soft', 'throw'] as const) {
    it(`[${mode}] el emoji a cualquier distancia del tope nunca deja medio emoji`, async () => {
      for (let pad = MULTI_STEP_CHARS - 4; pad <= MULTI_STEP_CHARS + 2; pad++) {
        const text = await out(() => `${'a'.repeat(pad)}${EMOJI.repeat(3)}fin`, mode);
        expect(LONE.test(text), `pad=${pad}`).toBe(false);
      }
    });

    it(`[${mode}] texto vacío, enorme y solo-emoji: no lanza y el paso respeta el tope`, async () => {
      for (const make of [
        () => '',
        () => 'z'.repeat(MULTI_STEP_CHARS * 5),
        () => EMOJI.repeat(MULTI_STEP_CHARS),
      ]) {
        const text = await out(make, mode);
        expect(LONE.test(text)).toBe(false);
        expect(text.length).toBeLessThanOrEqual(MULTI_STEP_CHARS + 200);
      }
    });
  }
});
