import { describe, expect, it } from 'vitest';
import {
  decideHarness,
  isFrontierModel,
  parseHarnessSetting,
  resolveHarness,
} from '../src/core/harness.js';

describe('harness: parseHarnessSetting', () => {
  it('acepta los tres valores y cae en auto con vacío o basura', () => {
    expect(parseHarnessSetting('lean')).toBe('lean');
    expect(parseHarnessSetting('FULL')).toBe('full');
    expect(parseHarnessSetting('  Auto ')).toBe('auto');
    expect(parseHarnessSetting(undefined)).toBe('auto');
    expect(parseHarnessSetting('')).toBe('auto');
    expect(parseHarnessSetting('turbo')).toBe('auto');
  });
});

describe('harness: isFrontierModel', () => {
  it('considera fuerte al que razona o tiene ventana amplia', () => {
    expect(isFrontierModel({ reasoning: true, contextWindow: 64_000 })).toBe(true);
    expect(isFrontierModel({ reasoning: false, contextWindow: 200_000 })).toBe(true);
    expect(isFrontierModel({ reasoning: false, contextWindow: 1_048_576 })).toBe(true);
  });

  it('considera débil/local al de ventana corta y sin razonamiento', () => {
    expect(isFrontierModel({ reasoning: false, contextWindow: 65_536 })).toBe(false);
    expect(isFrontierModel({ reasoning: false, contextWindow: 131_072 })).toBe(false);
  });
});

describe('harness: decideHarness', () => {
  const weak = { id: 'llama-local', reasoning: false, contextWindow: 65_536 };
  const strong = { id: 'claude', reasoning: true, contextWindow: 200_000 };

  it('fuerza lean o full sin mirar el modelo', () => {
    expect(decideHarness('lean', weak).mode).toBe('lean');
    expect(decideHarness('full', strong).mode).toBe('full');
  });

  it('auto elige lean para modelos fuertes y full para débiles', () => {
    const lean = decideHarness('auto', strong);
    expect(lean.mode).toBe('lean');
    expect(lean.reason).toContain('auto');

    const full = decideHarness('auto', weak);
    expect(full.mode).toBe('full');
    expect(full.reason).toContain('auto');
  });
});

describe('harness: resolveHarness', () => {
  it('respeta PA_HARNESS por encima del modelo', () => {
    expect(resolveHarness({ PA_HARNESS: 'full' }, {}).mode).toBe('full');
    expect(resolveHarness({ PA_HARNESS: 'lean' }, {}).mode).toBe('lean');
  });

  it('auto por defecto decide según el modelo activo y deja rastro', () => {
    const decision = resolveHarness({}, {});
    expect(decision.requested).toBe('auto');
    expect(['lean', 'full']).toContain(decision.mode);
    expect(decision.reason.length).toBeGreaterThan(0);
  });
});
