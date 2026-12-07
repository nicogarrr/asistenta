/**
 * Lista blanca de Telegram en las otras dos entradas que abren turno o contestan:
 * el botón «Sí / No» de una respuesta (equivale a escribirlo) y el mensaje editado.
 * Un id no permitido no genera `Inbound` ni nota de «mensaje editado». Las
 * aprobaciones por botón (approval-buttons.test.ts) y las reacciones (tg24) ya tenían
 * su caso de id no permitido; estas dos no. Bot API falsa.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => {
  const listeners = new Map<string, (ctx: unknown) => unknown>();
  class FakeBot {
    api = {
      config: { use: () => {} },
      setMyCommands: async () => true,
      setChatMenuButton: async () => true,
      getMe: async () => ({ id: 1, username: 'bot' }),
      editMessageReplyMarkup: async () => true,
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

async function open() {
  const got: Inbound[] = [];
  const channel = new TelegramChannel({ token: 't', allowedUserIds: [7] });
  await channel.start({ onMessage: (i: Inbound) => void got.push(i), log: () => {} } as never);
  return { got, channel };
}

const chat = { id: 42, type: 'private' };

async function pressYes(userId: number) {
  const answers: string[] = [];
  await harness.listeners.get('callback_query:data')?.({
    callbackQuery: { data: 'qr:si', message: { message_id: 5, chat, date: 0 } },
    from: { id: userId },
    chat,
    answerCallbackQuery: async (o: { text?: string }) => void answers.push(o.text ?? ''),
  });
  return answers;
}

async function edit(userId: number) {
  const replies: string[] = [];
  await harness.listeners.get('edited_message')?.({
    editedMessage: { message_id: 9, date: 0, chat, text: 'hola corregido' },
    from: { id: userId },
    chat,
    reply: async (t: string) => void replies.push(t),
  });
  return replies;
}

afterEach(() => harness.listeners.clear());

describe('lista blanca: botón Sí/No y mensaje editado', () => {
  it('control: el botón «Sí» del id permitido entra como «Sí»', async () => {
    const { got } = await open();
    await pressYes(7);
    expect(got.map((i) => i.text)).toEqual(['Sí']);
  });

  it('el botón «Sí» de un id no permitido no abre turno y se le dice que es privado', async () => {
    const { got } = await open();
    const answers = await pressYes(999);
    expect(got).toHaveLength(0);
    expect(answers).toEqual(['Este asistente es privado.']);
  });

  it('control: un mensaje editado del id permitido recibe la nota', async () => {
    await open();
    expect((await edit(7)).length).toBe(1);
  });

  it('un mensaje editado de un id no permitido no recibe nada', async () => {
    const { got } = await open();
    expect(await edit(999)).toEqual([]);
    expect(got).toHaveLength(0);
  });
});
