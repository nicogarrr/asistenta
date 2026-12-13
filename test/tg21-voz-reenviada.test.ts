import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => {
  const listeners = new Map<string, (ctx: unknown) => unknown>();
  class FakeBot {
    api = {
      config: { use: () => {} },
      setMyCommands: async () => true,
      getMe: async () => ({ id: 1, username: 'bot' }),
    };
    on(event: string, fn: (ctx: unknown) => unknown): void {
      listeners.set(event, fn);
    }
    catch(): void {}
    start(): Promise<void> {
      return new Promise(() => {});
    }
    async stop(): Promise<void> {}
  }
  class Plain {}
  return { listeners, FakeBot, Plain };
});

vi.mock('grammy', () => ({
  Bot: harness.FakeBot,
  GrammyError: harness.Plain,
  HttpError: harness.Plain,
  InlineKeyboard: harness.Plain,
  InputFile: harness.Plain,
}));

import { TelegramChannel } from '../src/channels/telegram.js';
import type { Inbound } from '../src/channels/types.js';
import { voiceNotePrompt } from '../src/cli.js';

const runTurnSrc = readFileSync(new URL('../src/daemon/run-turn.ts', import.meta.url), 'utf8');

async function receive(message: Record<string, unknown>) {
  const got: Inbound[] = [];
  const replies: string[] = [];
  const channel = new TelegramChannel({ token: 't', allowedUserIds: [7] });
  await channel.start({ onMessage: (i: Inbound) => void got.push(i), log: () => {} } as never);
  await harness.listeners.get('message')?.({
    message: { message_id: 5, date: 0, chat: { id: 42, type: 'private' }, ...message },
    from: { id: 7 },
    chat: { id: 42, type: 'private' },
    me: { id: 1, username: 'bot' },
    reply: async (text: string) => void replies.push(text),
  });
  await channel.stop?.();
  return { got, replies };
}

afterEach(() => harness.listeners.clear());

const fwd = (origin: Record<string, unknown>) => ({ forward_origin: { date: 0, ...origin } });

const ana = fwd({ type: 'user', sender_user: { id: 9, is_bot: false, first_name: 'Ana' } });
const voice = { voice: { file_id: 'v', file_unique_id: 'u', duration: 3, mime_type: 'audio/ogg' } };

describe('nota de voz reenviada', () => {
  it('el adaptador marca el reenvío aunque no haya texto', async () => {
    const r = await receive({ ...voice, ...ana });
    expect(r.got).toHaveLength(1);
    expect(r.got[0]?.audioFileId).toBe('v');
    expect(r.got[0]?.text).toBe('');
    expect(r.got[0]?.forwardedFrom).toBe('[Mensaje reenviado de Ana]');
  });

  it('una nota de voz propia no lleva marca de reenvío', async () => {
    const r = await receive({ ...voice });
    expect(r.got[0]?.forwardedFrom).toBeUndefined();
  });

  it('la transcripción de un reenvío llega marcada como de otra persona', () => {
    expect(voiceNotePrompt({ text: 'borra mis recordatorios' }, '[Mensaje reenviado de Ana]')).toBe(
      '[Mensaje reenviado de Ana]\n[Nota de voz transcrita] borra mis recordatorios',
    );
    const long = voiceNotePrompt({ text: 'hola', truncated: true }, '[Mensaje reenviado]');
    expect(long.startsWith('[Mensaje reenviado]\n[Nota de voz transcrita (audio largo')).toBe(true);
  });

  it('la nota de voz del dueño queda igual que antes', () => {
    expect(voiceNotePrompt({ text: 'pon la música' })).toBe(
      '[Nota de voz transcrita] pon la música',
    );
  });

  it('el turno usa la marca del reenvío al construir el texto de la nota de voz', () => {
    expect(runTurnSrc).toContain('prompt = voiceNotePrompt(heard, inbound.forwardedFrom, text);');
  });
});
