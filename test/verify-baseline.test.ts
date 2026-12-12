import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BASELINE_MAX_AGE_MS,
  FrameBaseline,
  reusableBaseline,
  type Screenshot,
  type TimedScreenshot,
} from '../src/screen/verify.js';

/** Reutilizar la última captura como `before` ahorra una captura por acción, pero
 * solo si es muy reciente y de la misma pantalla: una foto vieja haría ver como
 * cambio algo que la acción no provocó. */
function shot(over: Partial<Screenshot> = {}): Screenshot {
  return {
    image: Buffer.from('jpeg-bytes'),
    mimeType: 'image/jpeg',
    width: 1280,
    height: 720,
    nativeWidth: 1920,
    nativeHeight: 1080,
    ...over,
  };
}

function timed(over: Partial<TimedScreenshot> = {}): TimedScreenshot {
  return { ...shot(), takenAt: 1000, ...over };
}

describe('verify · reusableBaseline', () => {
  it('reutiliza una captura reciente de la misma pantalla', () => {
    const reused = reusableBaseline(timed(), { nativeWidth: 1920, nativeHeight: 1080 }, 1200);
    expect(reused).not.toBeNull();
    expect(reused?.width).toBe(1280);
    expect(reused?.image.equals(Buffer.from('jpeg-bytes'))).toBe(true);
  });

  it('rechaza una captura más vieja que el límite', () => {
    const old = timed({ takenAt: 1000 });
    expect(
      reusableBaseline(
        old,
        { nativeWidth: 1920, nativeHeight: 1080 },
        1000 + DEFAULT_BASELINE_MAX_AGE_MS + 1,
      ),
    ).toBeNull();
  });

  it('rechaza otra geometría de escritorio', () => {
    expect(reusableBaseline(timed(), { nativeWidth: 2560, nativeHeight: 1440 }, 1100)).toBeNull();
  });

  it('rechaza una captura vacía o sin geometría', () => {
    expect(
      reusableBaseline(
        timed({ image: Buffer.alloc(0) }),
        { nativeWidth: 1920, nativeHeight: 1080 },
        1100,
      ),
    ).toBeNull();
    expect(
      reusableBaseline(timed({ nativeWidth: 0 }), { nativeWidth: 0, nativeHeight: 1080 }, 1100),
    ).toBeNull();
  });

  it('sin captura devuelve null', () => {
    expect(reusableBaseline(null, { nativeWidth: 1920, nativeHeight: 1080 })).toBeNull();
  });
});

describe('verify · FrameBaseline', () => {
  it('recuerda y reutiliza; una consulta fallida limpia la memoria', () => {
    const baseline = new FrameBaseline();
    baseline.remember(shot(), 1000);
    expect(baseline.has).toBe(true);
    expect(baseline.reuse({ nativeWidth: 1920, nativeHeight: 1080 }, 1100)?.width).toBe(1280);
    // Sigue disponible para una segunda consulta mientras sea reciente.
    expect(baseline.reuse({ nativeWidth: 1920, nativeHeight: 1080 }, 1200)?.width).toBe(1280);
    // Otra pantalla: null y se olvida para no devolver algo obsoleto.
    expect(baseline.reuse({ nativeWidth: 1280, nativeHeight: 800 }, 1300)).toBeNull();
    expect(baseline.has).toBe(false);
  });

  it('una captura recortada (sin geometría válida) no se recuerda', () => {
    const baseline = new FrameBaseline();
    baseline.remember({ ...shot(), nativeWidth: 0, nativeHeight: 0 });
    expect(baseline.has).toBe(false);
  });
});
