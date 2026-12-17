import { describe, expect, it } from 'vitest';
import { tareasAgenteTickMs } from '../src/daemon/tareas-agente.js';

describe('PA_TAREAS_AGENTE_TICK_MS', () => {
  it('sin definir o mal puesto: 60 s, como siempre', () => {
    for (const v of [undefined, '', '  ', 'abc', '-5', '0', 'NaN', '1e999', '12.5x']) {
      expect(tareasAgenteTickMs({ PA_TAREAS_AGENTE_TICK_MS: v }), String(v)).toBe(60_000);
    }
    expect(tareasAgenteTickMs({})).toBe(60_000);
  });
  it('un valor válido se respeta, con suelo de 500 ms y techo de 1 hora', () => {
    expect(tareasAgenteTickMs({ PA_TAREAS_AGENTE_TICK_MS: '2000' })).toBe(2000);
    expect(tareasAgenteTickMs({ PA_TAREAS_AGENTE_TICK_MS: ' 2000 ' })).toBe(2000);
    expect(tareasAgenteTickMs({ PA_TAREAS_AGENTE_TICK_MS: '500' })).toBe(500);
    expect(tareasAgenteTickMs({ PA_TAREAS_AGENTE_TICK_MS: '499' })).toBe(500);
    expect(tareasAgenteTickMs({ PA_TAREAS_AGENTE_TICK_MS: '3600000' })).toBe(3_600_000);
    expect(tareasAgenteTickMs({ PA_TAREAS_AGENTE_TICK_MS: '3600001' })).toBe(3_600_000);
  });
});
