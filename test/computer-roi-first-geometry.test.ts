import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { createComputerTool, type ScreenBackend } from '../src/tools/computer.js';

// Replace the crop operation only. The tool still obtains its source frame
// through the same screenshot interface, with no Windows or input side effects.
vi.mock('../src/screen/verify.js', async (load) => ({
  ...(await load<typeof import('../src/screen/verify.js')>()),
  captureRoi: async (screen: Pick<ScreenBackend, 'screenshot'>) => {
    const shot = await screen.screenshot();
    return {
      image: shot.image,
      mimeType: shot.mimeType,
      width: 3,
      height: 7,
      nativeWidth: Math.round((3 * shot.nativeWidth) / shot.width),
      nativeHeight: Math.round((7 * shot.nativeHeight) / shot.height),
    };
  },
}));

const matebook = { label: '3:2', width: 2160, height: 1440, originX: 0, originY: 0 };
const displays = [
  matebook,
  { label: '16:9', width: 1920, height: 1080, originX: 0, originY: 0 },
  { label: '16:10', width: 2560, height: 1600, originX: 0, originY: 0 },
  { label: '21:9', width: 3440, height: 1440, originX: 0, originY: 0 },
  { label: 'vertical', width: 1440, height: 2560, originX: 0, originY: 0 },
  {
    label: 'dos monitores, izquierda y arriba',
    width: 4080,
    height: 1560,
    originX: -1920,
    originY: -120,
  },
];

// Exercise independent rounded output sizes. The backend has already reported
// physical pixels; this does not emulate OS monitor-awareness or Windows DPI.
const cases = displays.flatMap((display) =>
  [640, 960, 1280, 1440, 1600].map((maxEdge) => ({ ...display, maxEdge })),
);

function rig(
  native: { width: number; height: number; originX: number; originY: number },
  maxEdge = 1280,
) {
  const factor = Math.min(1, maxEdge / Math.max(native.width, native.height));
  const frame = {
    width: Math.round(native.width * factor),
    height: Math.round(native.height * factor),
  };
  const click = vi.fn<ScreenBackend['click']>().mockResolvedValue(undefined);
  const screenSize = vi.fn<ScreenBackend['screenSize']>().mockResolvedValue(native);
  const screenshot = vi.fn<ScreenBackend['screenshot']>().mockResolvedValue({
    image: Buffer.from('fixture'),
    mimeType: 'image/jpeg',
    ...frame,
    nativeWidth: native.width,
    nativeHeight: native.height,
    originX: native.originX,
    originY: native.originY,
  });
  const backend: ScreenBackend = {
    screenshot,
    click,
    screenSize,
    move: async () => {},
    drag: async () => {},
    type: async () => {},
    key: async () => {},
  };
  const tool = createComputerTool({ verifyActions: false } as Config, backend, () => ({
    verdict: 'allow',
    reason: '',
  }));
  return { tool, click, screenSize, screenshot, frame };
}

const roi = { x: 277, y: 150, width: 3, height: 7 };

describe('computer · primera captura ROI y escritorio físico', () => {
  it.each(cases)('conserva ambos ejes: $label (límite $maxEdge px)', async (native) => {
    const { tool, click, frame, screenSize, screenshot } = rig(native, native.maxEdge);
    await tool.execute('s', { action: 'screenshot', roi });
    expect(screenshot).toHaveBeenCalledTimes(1);
    await tool.execute('c', { action: 'click', x: 1, y: 1, roi });
    expect(click).toHaveBeenCalledTimes(1);
    expect(click.mock.calls[0]?.slice(0, 2)).toEqual([
      native.originX + Math.round(((roi.x + 1) * native.width) / frame.width),
      native.originY + Math.round(((roi.y + 1) * native.height) / frame.height),
    ]);
    expect(screenSize).toHaveBeenCalledTimes(1);
  });

  it('una ROI posterior al cambio de origen no revalida la captura anterior', async () => {
    const { tool, click, screenSize, screenshot } = rig(matebook);
    await tool.execute('full', { action: 'screenshot' });
    const desktop = { width: 2160, height: 1440, originX: -1920, originY: -120 };
    screenshot.mockResolvedValue({
      image: Buffer.from('fixture'),
      mimeType: 'image/jpeg',
      width: 1280,
      height: 853,
      nativeWidth: desktop.width,
      nativeHeight: desktop.height,
      originX: desktop.originX,
      originY: desktop.originY,
    });
    screenSize.mockResolvedValue(desktop);
    await tool.execute('roi', { action: 'screenshot', roi });
    await expect(tool.execute('old', { action: 'click', x: 1, y: 1, roi })).rejects.toThrow(
      /ha cambiado/,
    );
    expect(click).not.toHaveBeenCalled();
    await tool.execute('new-full', { action: 'screenshot' });
    await tool.execute('new-click', { action: 'click', x: 1, y: 1, roi });
    expect(click.mock.calls[0]?.slice(0, 2)).toEqual([-1451, 135]);
  });

  it('rechaza la geometría nueva hasta la siguiente captura', async () => {
    const { tool, click, screenSize } = rig(matebook);
    screenSize.mockResolvedValue({ width: 1920, height: 1080, originX: 0, originY: 0 });
    await tool.execute('s', { action: 'screenshot', roi });
    await expect(tool.execute('c', { action: 'click', x: 1, y: 1, roi })).rejects.toThrow(
      /ha cambiado/,
    );
    expect(click).not.toHaveBeenCalled();
  });
});
