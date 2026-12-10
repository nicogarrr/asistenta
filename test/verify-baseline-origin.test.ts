import { describe, expect, it } from 'vitest';
import { FrameBaseline, reusableBaseline, type TimedScreenshot } from '../src/screen/verify.js';

/** Multi-monitor: a fresh frame from the left monitor is not a valid `before`
 * for the right one when both desktops happen to share width and height. */
function shot(over: Partial<TimedScreenshot> = {}): TimedScreenshot {
  return {
    image: Buffer.from('jpeg-bytes'),
    mimeType: 'image/jpeg',
    width: 1280,
    height: 720,
    nativeWidth: 1920,
    nativeHeight: 1080,
    takenAt: 1000,
    ...over,
  };
}

describe('verify · baseline virtual-desktop origin', () => {
  it('reutiliza una captura del MISMO origen (incluido negativo)', () => {
    const previous = shot({ originX: -1920, originY: 0 });
    expect(
      reusableBaseline(
        previous,
        {
          nativeWidth: 1920,
          nativeHeight: 1080,
          originX: -1920,
          originY: 0,
        },
        1100,
      ),
    ).not.toBeNull();
  });

  it('rechaza la captura si el origen del escritorio virtual cambió', () => {
    const previous = shot({ originX: -1920, originY: 0 });
    expect(
      reusableBaseline(
        previous,
        {
          nativeWidth: 1920,
          nativeHeight: 1080,
          originX: 0,
          originY: 0,
        },
        1100,
      ),
    ).toBeNull();
    expect(
      reusableBaseline(
        shot({ originX: 0, originY: -1080 }),
        { nativeWidth: 1920, nativeHeight: 1080 },
        1100,
      ),
    ).toBeNull();
  });

  it('sin origen equivale a (0,0) y no invalida las capturas de siempre', () => {
    expect(
      reusableBaseline(
        shot(),
        { nativeWidth: 1920, nativeHeight: 1080, originX: 0, originY: 0 },
        1100,
      ),
    ).not.toBeNull();
    expect(
      reusableBaseline(
        shot({ originX: 0, originY: 0 }),
        { nativeWidth: 1920, nativeHeight: 1080 },
        1100,
      ),
    ).not.toBeNull();
  });

  it('FrameBaseline olvida la captura al fallar por origen distinto', () => {
    const baseline = new FrameBaseline();
    baseline.remember(shot({ originX: -1920, originY: 0 }), 1000);
    expect(
      baseline.reuse({ nativeWidth: 1920, nativeHeight: 1080, originX: 0, originY: 0 }, 1100),
    ).toBeNull();
    expect(baseline.has).toBe(false);
  });
});
