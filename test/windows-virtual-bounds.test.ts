import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { WindowsScreen } from '../src/screen/windows.js';
import { createComputerTool } from '../src/tools/computer.js';

/** JPEG SOF header fixture only; capture() reads the dimensions from it. */
function header(width: number, height: number): Buffer {
  const b = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  b.writeUInt16BE(height, 7);
  b.writeUInt16BE(width, 9);
  return b;
}

const virtualDesktop = {
  width: 1280,
  height: 360,
  nativeWidth: 3840,
  nativeHeight: 1080,
  originX: -1920,
  originY: 0,
};

function fakeScreen() {
  const scripts: string[] = [];
  const screen = new WindowsScreen(async (script) => {
    scripts.push(script);
    if (script.includes('PA_SIZE')) {
      return { stdout: 'PA_SIZE 3840x1080@-1920,0\n', stderr: '' };
    }
    const file = /\$bmp\.Save\('([^']+)'/.exec(script)?.[1];
    if (file) {
      writeFileSync(file, header(virtualDesktop.width, virtualDesktop.height));
      return {
        stdout: `PA_CAPTURE ${JSON.stringify(virtualDesktop)}\n`,
        stderr: '',
      };
    }
    return { stdout: '', stderr: '' };
  });
  return { screen, scripts };
}

const config = {
  screenshotMaxEdge: 1280,
  screenshotQuality: 80,
  verifyActions: false,
} as Config;

describe('VirtualBounds · escritorio virtual multi-monitor', () => {
  it('screenSize y screenshot llevan el origen negativo del escritorio virtual', async () => {
    const { screen } = fakeScreen();
    try {
      expect(await screen.screenSize()).toEqual({
        width: 3840,
        height: 1080,
        originX: -1920,
        originY: 0,
      });
      const shot = await screen.screenshot();
      expect(shot).toMatchObject({
        width: 1280,
        height: 360,
        nativeWidth: 3840,
        nativeHeight: 1080,
        originX: -1920,
        originY: 0,
      });
    } finally {
      await screen.dispose();
    }
  });

  it('un clic en la captura del monitor izquierdo se traduce a píxeles físicos negativos', async () => {
    const { screen, scripts } = fakeScreen();
    const tool = createComputerTool(config, screen);
    try {
      const shot = await tool.execute('s', { action: 'screenshot' });
      expect(shot.details).toMatchObject({ originX: -1920, originY: 0 });
      await tool.execute('c', { action: 'click', x: 100, y: 50 });
      expect(scripts.at(-1)).toContain('[PaDesktop]::SetCursorPos(-1620, 150)');
    } finally {
      await screen.dispose();
    }
  });
});
