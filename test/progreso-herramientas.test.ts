import { describe, expect, it } from 'vitest';
import { describeToolStart } from '../src/core/agent.js';
import { TOOL_ABILITIES } from '../src/funciones.js';

/** La nota de progreso («Sigo en ello (2 min): …») cuenta qué hace el asistente. Una
 * herramienta sin frase propia salía como «usando gasolineras» o «usando iphone_pantalla»:
 * el identificador interno pegado en un mensaje en español, sin decir nada real. */
describe('nota de progreso: cada herramienta tiene frase propia', () => {
  for (const tool of Object.keys(TOOL_ABILITIES)) {
    it(`${tool}: no cae en «usando <nombre interno>»`, () => {
      const text = describeToolStart(tool, {});
      expect(text).not.toBe(`usando ${tool}`);
      expect(text).not.toMatch(/_/);
      expect(text).not.toBe('trabajando en tu petición');
      expect(text.trim().length).toBeGreaterThan(5);
    });
  }

  it('una herramienta desconocida no pega su identificador tal cual', () => {
    expect(describeToolStart('mcp__algo_raro', {})).not.toMatch(/_/);
  });
});
