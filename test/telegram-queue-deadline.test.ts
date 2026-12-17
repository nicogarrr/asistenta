import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backoffFor, sendDefinitelyFailed, sendMayHaveArrived } from '../src/channels/telegram.js';
import {
  SendLanes,
  type SendLanesOptions,
  TelegramQueueDeadlineError,
} from '../src/channels/telegram-send-lanes.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function createLanes(overrides: Partial<SendLanesOptions> = {}) {
  return new SendLanes({ retryAfterMs: () => null, globalGapMs: 0, ...overrides });
}

describe('Telegram: vencimiento antes de iniciar el envío', () => {
  it('vence esperando un cupo ocupado y no envía al liberarlo', async () => {
    const lanes = createLanes({ maxInFlight: 1 });
    let release!: () => void;
    const first = lanes.run(
      '1',
      'normal',
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    const stale = vi.fn(async () => 'atrasado');
    const result = lanes.run('2', 'alta', stale, { deadline: Date.now() + 5_000 });
    const outcome = result.then(
      () => 'sent',
      (error: Error) => error.name,
    );
    await vi.advanceTimersByTimeAsync(4_999);
    expect(lanes.queued).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(lanes.queued).toBe(0);
    release();
    await first;
    expect(await outcome).toBe('TelegramQueueDeadlineError');
    expect(stale).not.toHaveBeenCalled();
    await expect(lanes.run('2', 'alta', async () => 'nuevo')).resolves.toBe('nuevo');
  });

  it('no inicia al llegar al mismo tiempo el hueco y el plazo', async () => {
    const lanes = createLanes({ perChatGapMs: 1_100 });
    await lanes.run('1', 'alta', async () => 'primero');
    const stale = vi.fn(async () => 'atrasado');
    const result = lanes.run('1', 'alta', stale, { deadline: Date.now() + 1_100 });
    const outcome = result.then(
      () => 'sent',
      (error: Error) => error.name,
    );
    await vi.advanceTimersByTimeAsync(1_100);
    expect(await outcome).toBe('TelegramQueueDeadlineError');
    expect(stale).not.toHaveBeenCalled();
  });

  it('reconoce que no salió y que no debe volverse a encolar la misma llamada', () => {
    const expired = new TelegramQueueDeadlineError();
    expect(sendDefinitelyFailed(expired)).toBe(true);
    expect(sendMayHaveArrived(expired)).toBe(false);
    expect(backoffFor(expired, 0)).toBeNull();
  });

  it('no cambia el resultado de una llamada ya iniciada', async () => {
    const lanes = createLanes();
    const result = lanes.run(
      '1',
      'alta',
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        return 'enviado';
      },
      { deadline: Date.now() + 200 },
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(result).resolves.toBe('enviado');
  });
});
