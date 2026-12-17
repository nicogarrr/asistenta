import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { LinkFetch } from '../src/alerts/link-gerarai.js';
import { TelegramChannel } from '../src/channels/telegram.js';
import { startText } from '../src/channels/telegram-help.js';
import { chatKey, type Inbound } from '../src/channels/types.js';
import {
  type ComandosCorreoOjoDeps,
  createComandosCorreoOjo,
  type SayFn,
} from '../src/daemon/comandos-correo-ojo.js';
import { type ComandosDirectoDeps, createComandosDirecto } from '../src/daemon/comandos-directo.js';
import { parseCommand } from '../src/daemon/command-parse.js';
import { buildCommandTable, dispatchCommand } from '../src/daemon/commands.js';
import { audioCaption, beginInbound, routeInboundControl } from '../src/daemon/inbound.js';

// Bot API y bóveda sintéticas. No hay polling, credenciales reales ni cuenta enlazada.
const bot = vi.hoisted(() => {
  const handlers = new Map<string, (ctx: unknown) => Promise<void>>();
  const remove = vi.fn(async (_chatId: number, _messageId: number) => true);
  class Bot {
    readonly api = {
      config: { use: () => ({}) },
      setMyCommands: async () => true,
      setChatMenuButton: async () => true,
      deleteMessage: remove,
    };
    on(event: string, handler: (ctx: unknown) => Promise<void>) {
      handlers.set(event, handler);
    }
    catch() {}
    start() {
      return new Promise<void>(() => {});
    }
    async stop() {}
  }
  return { handlers, remove, Bot, vaultGet: vi.fn<(key: string) => Promise<string | undefined>>() };
});
vi.mock('grammy', async (original) => ({
  ...(await original<typeof import('grammy')>()),
  Bot: bot.Bot,
}));
vi.mock('../src/vault.js', () => ({ vaultGet: bot.vaultGet, vaultSet: vi.fn() }));

const secret = 'solo-para-esta-prueba-'.repeat(2);
const url = 'https://gerar.example.invalid';
const code = `${'aB9_-'.repeat(8)}zX0`;
const link = `/start ga_${code}`;
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function setup({ failSend = false } = {}) {
  const channel = new TelegramChannel({ token: 'test', allowedUserIds: [7, 8], ownerUserId: 7 });
  onTestFinished(() => channel.stop());
  bot.vaultGet.mockImplementation(async (key) => {
    if (key === 'gerarai:url') return url;
    if (key === 'gerarai:link-secret') return secret;
    throw new Error('Clave no esperada');
  });
  const post = vi.fn<LinkFetch>(async () => ({ status: 204 }));
  vi.stubGlobal('fetch', post);
  const responses: Array<{ text: string; quote?: boolean }> = [];
  const say: SayFn = async (_inbound, text, opts) => {
    responses.push({ text, quote: opts?.quote });
    if (failSend) throw new Error('No se pudo responder');
    return null;
  };
  const shared = { say, telegram: channel, vigilanteOwnerId: 7 };
  const { cmdLink } = createComandosCorreoOjo(shared as ComandosCorreoOjoDeps);
  const { cmdStart } = createComandosDirecto(shared as ComandosDirectoDeps);
  const commands = buildCommandTable<Inbound>([
    { names: ['link'], run: cmdLink },
    { names: ['start'], run: cmdStart },
  ]);
  const log = vi.fn();
  const state = {
    seen: new Map<string, number>(),
    log: { info: log, warn: log },
    emitMessageTrigger: vi.fn(async () => {}),
    setLastChat: vi.fn(),
    recordAudio: vi.fn(),
  };
  const model = vi.fn();
  async function handle(m: Inbound) {
    const key = chatKey(m);
    if (!m.authorised || !beginInbound(m, key, state)) return;
    const result = await routeInboundControl(m, key, {
      mailReply: vi.fn(),
      consumeErase: () => null,
      eraseConfirmed: vi.fn(),
      eraseCancelled: vi.fn(),
      parseCommand,
      runCommand: (msg, command) =>
        dispatchCommand(commands, msg, command, async () => {
          throw new Error('Comando no registrado');
        }),
    });
    if (result === 'continue') model(m);
  }
  // La entrega del adaptador es asíncrona: esperar también el trabajo del daemon.
  const pending: Promise<void>[] = [];
  await channel.start({
    log,
    onMessage: (m) => {
      pending.push(handle(m));
    },
  });
  const reply = vi.fn(async () => ({}));
  async function receive(
    text: string,
    {
      user = 7,
      chat = user,
      group = false,
      id = 21,
      extra = {},
      edited = false,
    }: {
      user?: number;
      chat?: number;
      group?: boolean;
      id?: number;
      extra?: object;
      edited?: boolean;
    } = {},
  ) {
    const handler = bot.handlers.get(edited ? 'edited_message' : 'message');
    if (!handler) throw new Error('Falta el adaptador');
    await handler({
      me: { id: 555, username: 'test_bot', is_bot: true },
      from: { id: user, first_name: 'Nico' },
      chat: { id: chat, type: group ? 'group' : 'private' },
      reply,
      [edited ? 'editedMessage' : 'message']: { message_id: id, text, ...extra },
    });
    await Promise.all(pending);
  }
  function publicOutput() {
    return JSON.stringify([
      responses,
      reply.mock.calls,
      log.mock.calls,
      state.recordAudio.mock.calls,
      state.emitMessageTrigger.mock.calls,
      model.mock.calls,
    ]);
  }
  return { receive, responses, post, publicOutput, model };
}

describe('Telegram → GerarAI, comando privado antes del modelo', () => {
  it('el enlace tras /start normal pasa una vez por /link y solo propone un candidato', async () => {
    const h = await setup();
    await h.receive('/start', { id: 20 });
    await h.receive(link);
    await h.receive(link);
    expect(h.responses[0]?.text).toBe(startText('Nico'));
    expect(h.responses).toHaveLength(2);
    expect(h.responses[1]).toEqual({
      text: expect.stringMatching(/candidato.*confírmalo.*no se enviará/),
      quote: false,
    });
    expect(h.model).not.toHaveBeenCalled();
    expect(h.post).toHaveBeenCalledTimes(1);
    const proof = h.post.mock.calls[0];
    if (!proof) throw new Error('No se envió la prueba');
    const [target, init] = proof;
    expect(target).toBe(`${url}/api/telegram/link-proof`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(JSON.parse(init.body)).toEqual({
      token: code,
      chat_id: '7',
      telegram_user_id: '7',
      chat_type: 'private',
    });
    const ts = init.headers['x-asistenta-timestamp'];
    expect(ts).toMatch(/^\d+$/);
    expect(init.headers['x-asistenta-signature']).toBe(
      createHmac('sha256', secret).update(`${ts}.${init.body}`).digest('hex'),
    );
    expect(bot.remove.mock.calls).toEqual([[7, 21]]);
    expect(h.publicOutput()).not.toContain(code);
    expect(h.publicOutput()).not.toContain(secret);
  });

  it('respeta /link antiguo, @bot y las demás bienvenidas', () => {
    expect(parseCommand(`/START@test_bot\n ga_${code}`)).toEqual({ name: 'link', args: code });
    expect(parseCommand(`/link@test_bot ${code}`)).toEqual({ name: 'link', args: code });
    for (const args of ['', 'otro', code, `GA_${code}`]) {
      expect(parseCommand(`/start ${args}`)).toEqual({ name: 'start', args });
    }
  });

  it('no usa la tolerancia de /link (40–64) para un enlace truncado, largo o manipulado', async () => {
    const h = await setup();
    for (const [i, arg] of [
      '',
      code.slice(1),
      `${code}a`,
      `${code}=`,
      `${code} extra`,
      `/${code.slice(1)}`,
    ].entries()) {
      await h.receive(`/start ga_${arg}`, { id: i + 1 });
    }
    expect(h.responses).toHaveLength(6);
    expect(h.responses.every((r) => !r.quote && r.text.includes('GerarAI'))).toBe(true);
    expect(h.post).not.toHaveBeenCalled();
    expect(bot.vaultGet).not.toHaveBeenCalled();
    expect(h.model).not.toHaveBeenCalled();
    expect(h.publicOutput()).not.toContain(code.slice(1));
  });

  it('sin consulta a la bóveda para un grupo, otro autorizado, un id distinto o un extraño', async () => {
    const h = await setup();
    const extra = { reply_to_message: { from: { id: 555, is_bot: true } } };
    await h.receive(`/start@test_bot ga_${code}`, { group: true, chat: -123, extra });
    await h.receive(link, { user: 8 });
    await h.receive(link, { user: 7, chat: 9 });
    await h.receive(link, { user: 99 });
    // Incluso un update incoherente marcado como grupo con chat_id igual al del dueño.
    await h.receive(`/start@test_bot ga_${code}`, { group: true, extra });
    expect(h.responses.length).toBe(4);
    expect(h.post).not.toHaveBeenCalled();
    expect(bot.vaultGet).not.toHaveBeenCalled();
    expect(h.model).not.toHaveBeenCalled();
    expect(h.publicOutput()).not.toContain(code);
  });

  it('no reenvía al modelo ni conserva el código como pie, reenvío, edición o cita', async () => {
    const h = await setup();
    expect(audioCaption(`  /start@test_bot ga_${code}`)).toBeUndefined();
    await h.receive(link, { extra: { forward_origin: { type: 'hidden_user' } } });
    await h.receive(link, { id: 22, edited: true });
    await h.receive('', {
      id: 23,
      extra: { text: undefined, caption: link, audio: { file_id: 'audio' } },
    });
    expect(h.model).not.toHaveBeenCalled();
    expect(h.publicOutput()).not.toContain('Mandar corregido');
    await h.receive('¿Y ahora?', {
      id: 24,
      extra: { reply_to_message: { text: link, message_id: 21 }, quote: { text: code } },
    });
    expect(h.model).toHaveBeenCalledTimes(1);
    expect(h.publicOutput()).not.toContain(code);
    expect(h.post).not.toHaveBeenCalled();
  });

  it('si no está configurado no intenta conectar ni dice que haya un candidato', async () => {
    const h = await setup();
    bot.vaultGet.mockResolvedValueOnce(undefined);
    await h.receive(link);
    expect(h.responses[0]?.text).toContain('falta configurar');
    expect(h.post).not.toHaveBeenCalled();
    expect(h.publicOutput()).not.toContain(code);
  });

  it.each(['start', 'link'])(
    '409 en /%s: pide otro código y retira el mensaje sin citarlo',
    async (command) => {
      const h = await setup();
      h.post.mockResolvedValueOnce({ status: 409 });
      const text = command === 'start' ? link : `/link ${code}`;
      await h.receive(text);
      await h.receive(text);
      expect(h.post).toHaveBeenCalledTimes(1);
      expect(h.responses).toEqual([
        { text: expect.stringMatching(/caducó.*ya se usó.*Genera uno nuevo/), quote: false },
      ]);
      expect(h.responses[0]?.text).not.toMatch(/\d|mismo código|candidato/);
      expect(bot.remove.mock.calls).toEqual([[7, 21]]);
      expect(h.publicOutput()).not.toContain(code);
      expect(h.publicOutput()).not.toContain(secret);
      expect(h.model).not.toHaveBeenCalled();
    },
  );

  it('una prueba ya usada no se repite aunque falle el aviso de Telegram', async () => {
    const h = await setup({ failSend: true });
    h.post.mockResolvedValueOnce({ status: 410 });
    await expect(h.receive(link)).rejects.toThrow('No se pudo responder');
    expect(h.responses[0]?.text).toContain('Genera uno nuevo');
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(bot.remove.mock.calls).toEqual([[7, 21]]);
    expect(h.publicOutput()).not.toContain(code);
  });

  it('error transitorio: ningún eco ni borrado; una nueva pulsación sí reintenta', async () => {
    const h = await setup();
    h.post.mockRejectedValueOnce(new Error(code));
    await h.receive(link);
    expect(h.responses[0]).toMatchObject({
      text: expect.stringContaining('No he podido llegar'),
      quote: false,
    });
    expect(bot.remove).not.toHaveBeenCalled();
    await h.receive(link, { id: 22 });
    expect(h.post).toHaveBeenCalledTimes(2);
    expect(bot.remove.mock.calls).toEqual([[7, 22]]);
    expect(h.publicOutput()).not.toContain(code);
  });
});
