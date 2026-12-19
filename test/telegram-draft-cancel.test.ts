import { expect, it, vi } from 'vitest';
import { DraftStream } from '../src/daemon/telegram-stream.js';

it('descarta texto pendiente y conserva el id del borrador que ya estaba en vuelo', async () => {
  let finish = (_id: string) => {};
  const inFlight = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const publish = vi.fn(() => inFlight);
  const draft = new DraftStream({ stream: publish, delayMs: 0, minChars: 1 });
  draft.delta('Primer fragmento');
  await Promise.resolve();
  expect(publish).toHaveBeenCalledTimes(1);
  draft.delta(' pendiente');
  const discarded = draft.discard();
  draft.delta(' tardío');
  finish('101');
  await expect(discarded).resolves.toBe('101');
  expect(publish.mock.calls).toEqual([['Primer fragmento']]);
});

it('no publica un primer fragmento si se descarta antes de que arranque', async () => {
  const publish = vi.fn(async () => '101');
  const draft = new DraftStream({ stream: publish, delayMs: 0, minChars: 1 });
  draft.delta('Texto en cola');
  await expect(draft.discard()).resolves.toBeNull();
  expect(publish).not.toHaveBeenCalled();
});
