import { describe, expect, it } from 'vitest';
import { ChannelRegistry } from '../src/channels/registry.js';
import type { ChannelAdapter, ChannelHandlers, Inbound, Outbound } from '../src/channels/types.js';

class Fake implements ChannelAdapter {
  started = 0;
  stopped = 0;
  handlers: ChannelHandlers | null = null;
  sent: Outbound[] = [];
  readonly name: string;
  readonly account: string;
  private failStart: boolean;
  constructor(name: string, account: string, failStart = false) {
    this.name = name;
    this.account = account;
    this.failStart = failStart;
  }
  async start(h: ChannelHandlers): Promise<void> {
    this.started++;
    if (this.failStart) throw new Error('sin red');
    this.handlers = h;
  }
  async send(o: Outbound): Promise<string | null> {
    this.sent.push(o);
    return null;
  }
  async stop(): Promise<void> {
    this.stopped++;
  }
  isReady(): boolean {
    return this.started > 0 && this.stopped === 0;
  }
}

const inbound = { text: 'hola' } as unknown as Inbound;
function handlers(got: Inbound[] = []): ChannelHandlers {
  return {
    onMessage: (m: Inbound) => void got.push(m),
    onPollingLost: () => {},
  } as unknown as ChannelHandlers;
}

describe('canal nuevo sin reiniciar', () => {
  it('addLive registra y arranca con los mismos manejadores que los demás', async () => {
    const reg = new ChannelRegistry();
    const first = new Fake('telegram', 'main');
    reg.register(first);
    const got: Inbound[] = [];
    await reg.startAll(handlers(got));
    const extra = new Fake('email', 'casa');
    await reg.addLive(extra);
    expect(extra.started).toBe(1);
    expect(first.started).toBe(1);
    expect(reg.get('email', 'casa')).toBe(extra);
    await extra.handlers?.onMessage(inbound);
    expect(got).toHaveLength(1);
    await reg.broadcast({ channel: 'email', chatId: 'x', text: 'ey' } as never);
    expect(extra.sent).toHaveLength(1);
  });

  it('antes de startAll no vale: avisa en castellano y no registra nada', async () => {
    const reg = new ChannelRegistry();
    const a = new Fake('email', 'casa');
    await expect(reg.addLive(a)).rejects.toThrow(/aún no han arrancado/);
    expect(reg.all()).toHaveLength(0);
    expect(a.started).toBe(0);
  });

  it('el mismo canal y cuenta dos veces no arranca otro socket', async () => {
    const reg = new ChannelRegistry();
    await reg.startAll(handlers());
    await reg.addLive(new Fake('email', 'casa'));
    const dup = new Fake('email', 'casa');
    await expect(reg.addLive(dup)).rejects.toThrow(/already registered/);
    expect(dup.started).toBe(0);
    expect(reg.all()).toHaveLength(1);
  });

  it('si no arranca, no queda a medias: se quita, se para y el error sube', async () => {
    const reg = new ChannelRegistry();
    await reg.startAll(handlers());
    const bad = new Fake('email', 'casa', true);
    await expect(reg.addLive(bad)).rejects.toThrow('sin red');
    expect(reg.get('email', 'casa')).toBeUndefined();
    expect(bad.stopped).toBe(1);
    // Se puede reintentar con otro adaptador.
    await reg.addLive(new Fake('email', 'casa'));
    expect(reg.get('email', 'casa')).toBeDefined();
  });

  it('removeLive para y borra solo ese canal; uno que no existe da false', async () => {
    const reg = new ChannelRegistry();
    const keep = new Fake('telegram', 'main');
    reg.register(keep);
    await reg.startAll(handlers());
    const extra = new Fake('email', 'casa');
    await reg.addLive(extra);
    expect(await reg.removeLive('email', 'casa')).toBe(true);
    expect(extra.stopped).toBe(1);
    expect(keep.stopped).toBe(0);
    expect(reg.get('email', 'casa')).toBeUndefined();
    expect(reg.get('telegram', 'main')).toBe(keep);
    expect(await reg.removeLive('email', 'casa')).toBe(false);
  });

  it('un canal que falla al parar tampoco se queda registrado', async () => {
    const reg = new ChannelRegistry();
    await reg.startAll(handlers());
    const extra = new Fake('email', 'casa');
    extra.stop = async () => {
      throw new Error('colgado');
    };
    await reg.addLive(extra);
    expect(await reg.removeLive('email', 'casa')).toBe(true);
    expect(reg.all()).toHaveLength(0);
  });
});
