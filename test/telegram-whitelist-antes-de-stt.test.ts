/**
 * Un remitente que no está en la lista blanca no llega ni al orquestador ni al STT:
 * ni texto, ni nota de voz, ni audio, ni vídeo, ni foto, ni documento producen un
 * `Inbound`, y no se pide ningún archivo a Telegram (getFile), que es lo que precede a
 * descargar y transcribir. Antes solo lo cubrían tests de texto; la voz es la vía cara
 * (descarga + modelo de voz), así que es la que hay que fijar. Bot API falsa.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => {
  const listeners = new Map<string, (ctx: unknown) => unknown>();
  const getFile = vi.fn(async () => ({ file_path: 'x' }));
  class FakeBot {
    api = {
      config: { use: () => {} },
      setMyCommands: async () => true,
      setChatMenuButton: async () => true,
      getMe: async () => ({ id: 1, username: 'bot' }),
      getFile,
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
  return { listeners, getFile, FakeBot, Plain };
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

const BODIES: Record<string, Record<string, unknown>> = {
  texto: { text: 'hola' },
  voz: { voice: { file_id: 'v', file_unique_id: 'v', duration: 3, mime_type: 'audio/ogg' } },
  audio: { audio: { file_id: 'a', file_unique_id: 'a', duration: 3, mime_type: 'audio/mpeg' } },
  nota_de_video: { video_note: { file_id: 'n', file_unique_id: 'n', length: 240, duration: 3 } },
  foto: { photo: [{ file_id: 'p', file_unique_id: 'p', width: 10, height: 10 }] },
  documento: { document: { file_id: 'd', file_unique_id: 'd', mime_type: 'audio/ogg' } },
};

async function open(userId: number, allowed: number[]) {
  const got: Inbound[] = [];
  const replies: string[] = [];
  const channel = new TelegramChannel({ token: 't', allowedUserIds: allowed });
  await channel.start({ onMessage: (i: Inbound) => void got.push(i), log: () => {} } as never);
  const chat = { id: userId, type: 'private' };
  const send = async (message: Record<string, unknown>) => {
    await harness.listeners.get('message')?.({
      message: { message_id: 11, date: 0, chat, ...message },
      from: { id: userId },
      chat,
      me: { id: 1, username: 'bot' },
      reply: async (t: string) => void replies.push(t),
    });
  };
  return { got, send, replies, channel };
}

afterEach(() => {
  harness.listeners.clear();
  harness.getFile.mockClear();
});

describe('lista blanca de Telegram antes de orquestador y STT', () => {
  for (const [name, body] of Object.entries(BODIES)) {
    it(`${name} de un id no permitido: sin Inbound y sin getFile`, async () => {
      const { got, send, replies } = await open(999, [7]);
      await send(body);
      expect(got).toHaveLength(0);
      expect(harness.getFile).not.toHaveBeenCalled();
      expect(replies).toEqual(['Este asistente es privado.']);
    });
  }

  it('control: la nota de voz del id permitido sí entra como audio', async () => {
    const { got, send } = await open(7, [7]);
    await send(BODIES.voz as Record<string, unknown>);
    expect(got).toHaveLength(1);
    expect(got[0]?.audioFileId).toBe('v');
  });
});
