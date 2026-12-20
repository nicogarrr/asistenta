import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import { orbitPage } from '../src/orbit/page.js';

function setup(fallaAlArrancar = false) {
  const { document } = parseHTML(orbitPage());
  const recognitions: Recognition[] = [];
  const timers: (() => void)[] = [];
  class Recognition {
    onerror: (event: { error: string }) => void = () => {};
    start() {
      if (fallaAlArrancar) throw new Error('dictado no disponible');
    }
    abort() {}
    constructor() {
      recognitions.push(this);
    }
  }
  runInNewContext(document.querySelector('script')?.textContent ?? '', {
    window: Object.assign(new EventTarget(), { SpeechRecognition: Recognition }),
    location: { search: '?t=prueba', host: 'orbit.invalid', protocol: 'https:' },
    document,
    URLSearchParams,
    AbortController,
    setTimeout: (callback: () => void) => timers.push(callback),
    clearTimeout: () => {},
    fetch: async () => ({ ok: true, json: async () => ({}) }),
  });
  const button = document.getElementById('manos-libres');
  button?.click();
  return { button, recognitions, timers };
}

describe('Orbit: fallos del dictado en Manos libres', () => {
  for (const error of ['not-allowed', 'service-not-allowed']) {
    it(`desactiva el modo sin reintentar tras ${error}`, () => {
      const d = setup();
      d.recognitions[0]?.onerror({ error });
      expect(d.button?.getAttribute('aria-pressed')).toBe('false');
      expect(d.timers).toHaveLength(0);
    });
  }

  it('desactiva el modo si el dictado no arranca', () => {
    const d = setup(true);
    expect(d.button?.getAttribute('aria-pressed')).toBe('false');
    expect(d.timers).toHaveLength(0);
  });

  it('conserva el reintento tras no detectar voz', () => {
    const d = setup();
    d.recognitions[0]?.onerror({ error: 'no-speech' });
    expect(d.button?.getAttribute('aria-pressed')).toBe('true');
    expect(d.timers).toHaveLength(1);
    d.timers[0]?.();
    expect(d.recognitions).toHaveLength(2);
  });
});
