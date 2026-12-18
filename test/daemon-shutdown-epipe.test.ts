import { afterEach, describe, expect, it, vi } from 'vitest';
import { startCalendarTriggers } from '../src/calendar-trigger.js';
import { log } from '../src/log.js';

describe('Resiliencia del daemon ante EPIPE y parada de temporizadores', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('log.warn no lanza ni tumba el proceso cuando process.stdout.write falla con EPIPE', () => {
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => {
      throw Object.assign(new Error('EPIPE: broken pipe, write'), { code: 'EPIPE' });
    });

    expect(() => log.warn('aviso tras tubería rota', { prueba: true })).not.toThrow();
    // Tras detectar EPIPE, futuras escrituras no vuelven a invocar stdout.write.
    const callsAfterFirst = writeSpy.mock.calls.length;
    expect(() => log.warn('segundo aviso ignorado en stdout', { prueba: true })).not.toThrow();
    expect(writeSpy.mock.calls.length).toBe(callsAfterFirst);
  });

  it('startCalendarTriggers().stop() detiene futuros ticks', async () => {
    vi.useFakeTimers();
    const tick = vi.fn(async () => 0);
    const handle = startCalendarTriggers(tick, 1_000);

    await vi.advanceTimersByTimeAsync(2_500);
    expect(tick).toHaveBeenCalledTimes(2);

    handle.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(tick).toHaveBeenCalledTimes(2);
  });
});
