import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { createWakeLifecycle } from '../src/daemon/voz-wake.js';
import { WakeWordListener, type WakeWordOptions } from '../src/voice/wake.js';

const config: Config['voiceWake'] = { engine: 'oww', owwModel: 'fixture.onnx', owwThreshold: 0.65 };
function harness(desktop = true) {
  const actions: string[] = [];
  const endSession = vi.fn((reason: string) => {
    actions.push(`session:${reason}`);
  });
  const handleWake = vi.fn(async (_heard: string) => {});
  const notifyStopped = vi.fn(async (_text: string) => {});
  const audio = vi.fn((_pcm: Float32Array) => {});
  let options: WakeWordOptions | undefined;
  const listener = new WakeWordListener({});
  let running = false;
  vi.spyOn(listener, 'isRunning').mockImplementation(() => running);
  vi.spyOn(listener, 'start').mockImplementation(async () => {
    actions.push('start');
    running = true;
  });
  vi.spyOn(listener, 'stop').mockImplementation(async () => {
    actions.push('stop');
    running = false;
  });
  const makeListener = vi.fn((opts: WakeWordOptions) => {
    options = opts;
    return listener;
  });
  const control = createWakeLifecycle({
    desktop,
    wakeWord: 'prueba',
    modelDir: '/modelos',
    config: () => config,
    handleWake,
    endSession,
    notifyStopped,
    audio,
    score: async () => 1,
    makeListener,
  });
  return {
    control,
    listener,
    actions,
    handleWake,
    endSession,
    notifyStopped,
    audio,
    makeListener,
    options: () => options,
  };
}

describe('ciclo de vida del oyente de activación', () => {
  it('crea el oyente al arrancar y comparte audio y aviso con los consumidores actuales', async () => {
    const h = harness();
    expect(h.control.currentWake()).toBeNull();
    await h.control.startWake();
    expect(h.control.currentWake()).toBe(h.listener);
    expect(h.options()).toMatchObject({
      word: 'prueba',
      engine: 'oww',
      initialPrompt: 'prueba',
      oww: { wordModelFile: 'fixture.onnx', threshold: 0.65 },
    });
    const pcm = new Float32Array(2);
    h.options()?.onAudio?.(pcm);
    h.options()?.onWake?.('prueba, pregunta');
    expect(h.audio).toHaveBeenCalledWith(pcm);
    expect(h.handleWake).toHaveBeenCalledWith('prueba, pregunta');
    h.options()?.onError?.(new Error('fixture'));
    h.options()?.onError?.(new Error('fixture'));
    expect(h.endSession.mock.calls.filter(([reason]) => reason === 'fallo')).toHaveLength(2);
    expect(h.notifyStopped).toHaveBeenCalledTimes(1);
    await h.control.stopWake();
    expect(h.control.currentWake()).toBeNull();
  });

  it('cede el micro y lo devuelve aun si falla otro capturador', async () => {
    const h = harness();
    await h.control.startWake();
    await expect(
      h.control.withMicrophone(async () => {
        h.actions.push('prestado');
        throw new Error('fixture');
      }),
    ).rejects.toThrow('fixture');
    expect(h.actions).toEqual(['start', 'session:apagado', 'stop', 'prestado', 'start']);
    expect(h.control.currentWake()?.isRunning()).toBe(true);
  });

  it('en servidor no intenta crear un oyente ni tocar el micrófono', async () => {
    const h = harness(false);
    await expect(h.control.startWake()).rejects.toThrow('modo servidor');
    expect(h.makeListener).not.toHaveBeenCalled();
    await expect(h.control.withMicrophone(async () => 'sin micro')).resolves.toBe('sin micro');
    expect(h.actions).toEqual([]);
  });
});
