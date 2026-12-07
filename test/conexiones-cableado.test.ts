import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => {
  const listeners = new Map<string, (ctx: unknown) => unknown>();
  const edits: string[] = [];
  const answers: Array<string | undefined> = [];
  class FakeBot {
    api = {
      config: { use: () => {} },
      setMyCommands: async () => true,
      editMessageText: async (_c: number, _m: number, text: string) => {
        edits.push(text);
        return true;
      },
      sendMessage: async (_c: number, text: string) => {
        edits.push(text);
        return { message_id: 1 };
      },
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
  return { listeners, edits, answers, FakeBot, Plain };
});

vi.mock('grammy', () => ({
  Bot: harness.FakeBot,
  GrammyError: harness.Plain,
  HttpError: harness.Plain,
  InlineKeyboard: harness.Plain,
  InputFile: harness.Plain,
}));

import { TelegramChannel } from '../src/channels/telegram.js';
import { TELEGRAM_COMMANDS } from '../src/channels/telegram-commands.js';

afterEach(() => {
  harness.listeners.clear();
  harness.edits.length = 0;
  harness.answers.length = 0;
});

async function pulsar(userId: number, data: string, onConexionesButton: unknown) {
  const channel = new TelegramChannel({ token: 't', allowedUserIds: [7] });
  await channel.start({ onMessage: () => {}, log: () => {}, onConexionesButton } as never);
  await harness.listeners.get('callback_query:data')?.({
    callbackQuery: { data, message: { chat: { id: 42, type: 'private' }, message_id: 9 } },
    from: { id: userId },
    answerCallbackQuery: async (o?: { text?: string }) => {
      harness.answers.push(o?.text);
      return true;
    },
  });
  await channel.stop?.();
}

describe('cableado de /conexiones', () => {
  it('un botón cx: de un usuario permitido llega al manejador y edita el mensaje con su vista', async () => {
    const llamadas: unknown[] = [];
    await pulsar(7, 'cx:rt', async (press: unknown) => {
      llamadas.push(press);
      return { text: 'vista de prueba', buttons: [] };
    });
    expect(llamadas).toEqual([{ channel: 'telegram', chatId: '42', userId: '7', data: 'cx:rt' }]);
    expect(harness.edits).toEqual(['vista de prueba']);
  });
  it('un usuario no permitido no llega al manejador', async () => {
    const llamadas: unknown[] = [];
    await pulsar(99, 'cx:rt', async (press: unknown) => {
      llamadas.push(press);
      return { text: 'no', buttons: [] };
    });
    expect(llamadas).toEqual([]);
    expect(harness.edits).toEqual([]);
  });
  it('sin manejador registrado el botón no hace nada ni revienta', async () => {
    await pulsar(7, 'cx:rt', undefined);
    expect(harness.edits).toEqual([]);
  });
  it('el comando está en el menú, en /help y en la tabla de comandos del daemon', () => {
    expect(TELEGRAM_COMMANDS.map((c) => c.command)).toContain('conexiones');
    const cli = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');
    expect(cli).toMatch(/names: \['conexiones'\], run: \(inbound\) => cmdConexiones\(inbound\)/);
    expect(cli).toMatch(
      /onConexionesButton: \(press\) =>\s+atenderConexiones\(\{\s+owner: isOwnerDm\(press, vigilanteOwnerId\)/,
    );
    // El comando exige dueño en privado, no un owner fijo a true.
    expect(cli).toMatch(
      /const cmdConexiones = async[^]*?owner: isOwnerDm\(inbound, vigilanteOwnerId\),\s+registro: conexiones,/,
    );
    expect(cli).not.toMatch(/const cmdConexiones = async[^]*?owner: true/);
    const registry = readFileSync(new URL('../src/channels/registry.ts', import.meta.url), 'utf8');
    expect(registry).toContain('onConexionesButton,');
  });
});
