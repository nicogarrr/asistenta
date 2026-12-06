import { describe, expect, it, vi } from 'vitest';
import type { Inbound } from '../src/channels/types.js';
import { audioCaption, beginInbound } from '../src/daemon/inbound.js';

const CODE = 'A'.repeat(43);

describe('pie de audio con /link', () => {
  it('audioCaption no devuelve nunca un /link, con o sin @bot y en cualquier caja', () => {
    for (const t of [
      `/link ${CODE}`,
      `  /LINK ${CODE}`,
      `/link@mi_bot ${CODE}`,
      '/link',
      `/link\n${CODE}`,
    ])
      expect(audioCaption(t), t).toBeUndefined();
  });

  it('conserva el resto de pies, incluido /play, y vacío es undefined', () => {
    expect(audioCaption(' /play ')).toBe('/play');
    expect(audioCaption('hola')).toBe('hola');
    expect(audioCaption('/linkedin')).toBe('/linkedin');
    expect(audioCaption('   ')).toBeUndefined();
  });

  it('beginInbound no entrega el código a recordAudio', () => {
    const recordAudio = vi.fn();
    beginInbound(
      {
        channel: 'telegram',
        account: 'bot',
        chatId: '1',
        userId: '1',
        text: `/link ${CODE}`,
        messageId: '9',
        audioFileId: 'f',
      } as Inbound,
      'k',
      {
        seen: new Map(),
        log: { info: vi.fn(), warn: vi.fn() },
        emitMessageTrigger: vi.fn(async () => {}),
        setLastChat: vi.fn(),
        recordAudio,
      },
    );
    expect(recordAudio).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(recordAudio.mock.calls)).not.toContain(CODE);
  });
});
