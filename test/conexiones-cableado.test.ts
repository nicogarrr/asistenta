import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChannelRegistry } from '../src/channels/registry.js';
import { HELP_SECTIONS } from '../src/channels/telegram-help.js';
import type { ChannelAdapter, ChannelHandlers } from '../src/channels/types.js';
import { RegistroConexiones, type TokenStore } from '../src/conexiones/ficha.js';
import { crearBotonConexiones } from '../src/conexiones/panel.js';

const harness = vi.hoisted(() => {
  const listeners = new Map<string, (ctx: unknown) => unknown>();
  const edits: string[] = [];
  const answers: Array<string | undefined> = [];
  const fallos = { entrega: false };
  const teclado = new Map<string, string>();
  class FakeBot {
    api = {
      config: { use: () => {} },
      setMyCommands: async () => true,
      setChatMenuButton: async () => true,
      editMessageText: async (
        _c: number,
        _m: number,
        text: string,
        opts?: { reply_markup?: import('grammy').InlineKeyboard },
      ) => {
        teclado.clear();
        for (const row of opts?.reply_markup?.inline_keyboard ?? []) {
          for (const b of row) if ('callback_data' in b) teclado.set(b.text, b.callback_data);
        }
        if (fallos.entrega) throw Object.assign(new Plain(), { error_code: 403 });
        edits.push(text);
        return true;
      },
      sendMessage: async (_c: number, text: string) => {
        if (fallos.entrega) throw Object.assign(new Plain(), { error_code: 403 });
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
  return { listeners, edits, answers, FakeBot, Plain, fallos, teclado };
});

vi.mock('grammy', async () => ({
  Bot: harness.FakeBot,
  GrammyError: harness.Plain,
  HttpError: harness.Plain,
  InlineKeyboard: (await vi.importActual<typeof import('grammy')>('grammy')).InlineKeyboard,
  InputFile: harness.Plain,
}));

import { TelegramChannel } from '../src/channels/telegram.js';
import { TELEGRAM_COMMANDS } from '../src/channels/telegram-commands.js';

afterEach(() => {
  harness.fallos.entrega = false;
  harness.teclado.clear();
  harness.listeners.clear();
  harness.edits.length = 0;
  harness.answers.length = 0;
});

async function pulsar(
  userId: number,
  data: string,
  onConexionesButton: unknown,
  extra: Record<string, unknown> = {},
) {
  const channel = new TelegramChannel({ token: 't', allowedUserIds: [7] });
  await channel.start({
    onMessage: () => {},
    log: () => {},
    onConexionesButton,
    ...extra,
  } as never);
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
  it.each(['manejador', 'entrega'])(
    'no registra la ficha ni el código del botón si falla: %s',
    async (fallo) => {
      const log = vi.fn();
      const prueba = 'cx:pr:github:prueba-de-un-uso';
      const baja = 'cx:baja:github:cuenta-local';
      harness.fallos.entrega = fallo === 'entrega';
      for (const data of [prueba, baja]) {
        await pulsar(
          7,
          data,
          async () => {
            if (fallo === 'manejador') throw new Error('simulado');
            return { text: 'estado sin datos', buttons: [] };
          },
          { log },
        );
      }
      const avisos = log.mock.calls.filter(([nivel]) => nivel === 'warn');
      expect(avisos).toHaveLength(2);
      for (const aviso of avisos) expect(aviso[2]).toEqual({ data: 'cx:' });
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/prueba-de-un-uso|cuenta-local/);
    },
  );

  it('el teclado de Telegram conserva el selector, la guía y la prueba de un solo uso', async () => {
    const tokens = { get: async () => 'prueba', set: async () => {}, delete: async () => true };
    const registro = new RegistroConexiones({ tokens });
    const onPress = crearBotonConexiones(registro, (p) => p.userId === '7' && p.chatId === '42');
    const proveedor = vi.fn(async () => Response.json([]));
    const boton = (label: string) => {
      const data = harness.teclado.get(label);
      if (!data) throw new Error(`No aparece «${label}»`);
      expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
      return data;
    };
    vi.stubGlobal('fetch', proveedor);
    try {
      await pulsar(7, 'cx:apps', onPress);
      await pulsar(7, boton('GitHub'), onPress);
      expect(harness.edits.at(-1)).toContain('pa conexiones conectar github');
      await registro.confirmar(registro.crear('github', 'cuenta').id, {
        alcances: ['leer'],
        recursos: ['grupo/uno'],
        token: 'prueba',
      });
      await pulsar(7, boton('Ya lo he hecho'), onPress);
      const prueba = boton('Probar lectura');
      await pulsar(99, prueba, onPress);
      expect(proveedor).not.toHaveBeenCalled();
      await pulsar(7, prueba, onPress);
      expect(harness.edits.at(-1)).toContain('Lectura de PR comprobada');
      await pulsar(7, prueba, onPress);
      expect(harness.edits.at(-1)).toContain('ya no es válido');
      expect(proveedor).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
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
    const comandosDirectoSrc = readFileSync(
      new URL('../src/daemon/comandos-directo.ts', import.meta.url),
      'utf8',
    );
    expect(cli).toMatch(
      /names: \['conexiones'\], run: \(inbound, args\) => cmdConexiones\(inbound, args\)/,
    );
    expect(cli).toMatch(
      /onConexionesButton: crearBotonConexiones\(conexiones, \(press\) =>\s+isOwnerDm\(press, vigilanteOwnerId\),?\s+\)/,
    );
    // El comando exige dueño en privado, no un owner fijo a true.
    expect(comandosDirectoSrc).toMatch(
      /const cmdConexiones = async[\s\S]*?owner: isOwnerDm\(inbound, vigilanteOwnerId\),\s+registro: conexiones,/,
    );
    expect(cli).not.toMatch(/const cmdConexiones = async[\s\S]*?owner: true/);
    const registry = readFileSync(new URL('../src/channels/registry.ts', import.meta.url), 'utf8');
    expect(registry).toContain('onConexionesButton,');
  });
  it('sin manejador de conexiones, un cx: NO cae al de /funciones', async () => {
    const funciones: unknown[] = [];
    await pulsar(7, 'cx:rt', undefined, {
      onFuncionesButton: async (press: unknown) => {
        funciones.push(press);
        return { text: 'funciones', buttons: [] };
      },
    });
    expect(funciones).toEqual([]);
    expect(harness.edits).toEqual([]);
  });
  it('el manejador del daemon reenvía cada press.data (ls, rv:<id>, rt) con la puerta del dueño', async () => {
    const mapa = new Map<string, string>();
    const tokens: TokenStore = {
      get: async (k) => mapa.get(k),
      set: async (k, v) => {
        mapa.set(k, v);
      },
      delete: async (k) => mapa.delete(k),
    };
    let n = 0;
    const reg = new RegistroConexiones({ tokens, newId: () => `c${++n}` });
    const f = reg.crear('github', 'a');
    await reg.confirmar(f.id, { alcances: ['leer'], recursos: [], token: 't-x' });
    const g = reg.crear('github', 'b');
    await reg.confirmar(g.id, { alcances: ['leer'], recursos: [], token: 't-y' });
    const boton = crearBotonConexiones(reg, (p) => p.userId === '7');
    const base = { channel: 'telegram', chatId: '42' };
    const ajeno = await boton({ ...base, userId: '9', data: `cx:rv:${f.id}` });
    expect(ajeno.buttons).toEqual([]);
    expect(reg.ver(f.id)?.estado).toBe('conectada');
    const lista = await boton({ ...base, userId: '7', data: 'cx:ls' });
    expect(lista.text.startsWith('Cuentas conectadas:')).toBe(true);
    expect(reg.ver(f.id)?.estado).toBe('conectada');
    await boton({ ...base, userId: '7', data: `cx:rv:${f.id}` });
    expect(reg.ver(f.id)?.estado).toBe('revocada');
    expect(reg.ver(g.id)?.estado).toBe('conectada');
    await boton({ ...base, userId: '7', data: 'cx:rt' });
    expect(reg.ver(g.id)?.estado).toBe('revocada');
  });
  it('la comprobación de dueño recibe el channel real del botón, no solo chatId y userId', async () => {
    const vistos: string[] = [];
    const reg = new RegistroConexiones({
      tokens: { get: async () => undefined, set: async () => {}, delete: async () => true },
    });
    const boton = crearBotonConexiones(reg, (p) => {
      vistos.push(`${p.channel}:${p.chatId}:${p.userId}`);
      return p.channel === 'telegram' && p.userId === '7';
    });
    const ok = await boton({ channel: 'telegram', chatId: '42', userId: '7', data: 'cx:ls' });
    expect(ok.text.startsWith('No hay ninguna cuenta conectada')).toBe(true);
    const otro = await boton({ channel: 'whatsapp', chatId: '42', userId: '7', data: 'cx:ls' });
    expect(otro.buttons).toEqual([]);
    expect(otro.text).not.toContain('cuenta conectada');
    expect(vistos).toEqual(['telegram:42:7', 'whatsapp:42:7']);
  });
  it('el registro de canales pasa onConexionesButton al adaptador y su respuesta vuelve', async () => {
    let got: ChannelHandlers | undefined;
    const adapter = {
      name: 'fake',
      account: 'a',
      start: async (h: ChannelHandlers) => {
        got = h;
      },
      stop: async () => {},
      send: async () => {},
      isReady: () => true,
    } as unknown as ChannelAdapter;
    const registry = new ChannelRegistry();
    registry.register(adapter);
    const vistos: string[] = [];
    await registry.startAll({
      onMessage: () => {},
      onConexionesButton: async (press: { data: string }) => {
        vistos.push(press.data);
        return { text: 'ok', buttons: [] };
      },
    } as unknown as ChannelHandlers);
    const r = await got?.onConexionesButton?.({
      channel: 'telegram',
      chatId: '42',
      userId: '7',
      data: 'cx:rv:abc',
    });
    expect(r).toEqual({ text: 'ok', buttons: [] });
    expect(vistos).toEqual(['cx:rv:abc']);
    const reg2 = new ChannelRegistry();
    reg2.register(adapter);
    await reg2.startAll({ onMessage: () => {} } as unknown as ChannelHandlers);
    expect(got?.onConexionesButton).toBeUndefined();
  });
  it('/conexiones está fijado en HELP_SECTIONS con su descripción', () => {
    const e = HELP_SECTIONS.flatMap((s) => s.entries).filter((x) => x.command === 'conexiones');
    expect(e).toHaveLength(1);
    expect(e[0]?.description).toBe('cuentas conectadas, con botones para revocarlas');
  });
});
