import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const compareFrames = vi.fn();
vi.mock('../src/screen/verify.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/screen/verify.js')>();
  return { ...real, compareFrames: (...args: unknown[]) => compareFrames(...args) };
});

import type { Config } from '../src/config.js';
import type { Screenshot } from '../src/screen/verify.js';
import { type ActionGate, createComputerTool, type ScreenBackend } from '../src/tools/computer.js';

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    screenshotMaxEdge: 1280,
    screenshotQuality: 80,
    verifyActions: true,
    verifySettleMs: 1,
    ...overrides,
  } as Config;
}

function fake() {
  const calls: string[] = [];
  let shots = 0;
  const backend: ScreenBackend = {
    screenshot: async (): Promise<Screenshot> => {
      shots += 1;
      calls.push('screenshot');
      return {
        image: Buffer.from(`frame-${shots}`),
        mimeType: 'image/jpeg',
        width: 1280,
        height: 720,
        nativeWidth: 1920,
        nativeHeight: 1080,
      };
    },
    click: async (x, y) => {
      calls.push(`click:${x},${y}`);
    },
    move: async (x, y) => {
      calls.push(`move:${x},${y}`);
    },
    drag: async (x, y, toX, toY) => {
      calls.push(`drag:${x},${y}->${toX},${toY}`);
    },
    type: async (text) => {
      calls.push(`type:${text}`);
    },
    key: async (key) => {
      calls.push(`key:${key}`);
    },
    screenSize: async () => ({ width: 1920, height: 1080 }),
  };
  return { backend, calls };
}

const allowAll: ActionGate = () => ({ verdict: 'allow', reason: '' });

beforeEach(() => {
  compareFrames.mockReset();
  compareFrames.mockResolvedValue({
    changed: true,
    ratio: 0.2,
    localRatio: 0.5,
    movedAway: false,
    verdict: 'VERIFICACION: la accion ha tenido efecto (20% de la imagen).',
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('computer · FrameBaseline wiring in verify', () => {
  it('la segunda acción reutiliza el frame posterior como before (una captura menos)', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const { backend, calls } = fake();
    const tool = createComputerTool(makeConfig(), backend, allowAll);

    await tool.execute('c1', { action: 'click', x: 640, y: 360 });
    expect(calls).toEqual(['screenshot', 'click:640,360', 'screenshot']);
    expect(compareFrames).toHaveBeenLastCalledWith(Buffer.from('frame-1'), Buffer.from('frame-2'), {
      at: { x: 640, y: 360 },
      radius: 48,
    });

    calls.length = 0;
    await tool.execute('c2', { action: 'click', x: 640, y: 360 });
    // No hay captura previa: se reutiliza frame-2 como before y solo se captura el after.
    expect(calls).toEqual(['click:640,360', 'screenshot']);
    expect(compareFrames).toHaveBeenLastCalledWith(Buffer.from('frame-2'), Buffer.from('frame-3'), {
      at: { x: 640, y: 360 },
      radius: 48,
    });
  });

  it('no reutiliza una captura vieja: vuelve a capturar el before', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { backend, calls } = fake();
    const tool = createComputerTool(makeConfig(), backend, allowAll);

    await tool.execute('c1', { action: 'click', x: 10, y: 10 });
    calls.length = 0;
    now += 501;
    await tool.execute('c2', { action: 'click', x: 10, y: 10 });
    expect(calls).toEqual(['screenshot', 'click:10,10', 'screenshot']);
  });

  it('un screenshot ROI limpia la memoria y nunca se recuerda el recorte', async () => {
    const { backend, calls } = fake();
    const tool = createComputerTool(makeConfig(), backend, allowAll);
    await tool.execute('c1', { action: 'click', x: 10, y: 10 });
    calls.length = 0;
    // roi = frame completo: captureRoi devuelve la captura entera sin recortar.
    await tool.execute('s', {
      action: 'screenshot',
      roi: { x: 0, y: 0, width: 1280, height: 720 },
    });
    calls.length = 0;
    await tool.execute('c2', { action: 'click', x: 10, y: 10 });
    expect(calls).toEqual(['screenshot', 'click:15,15', 'screenshot']);
  });
});
