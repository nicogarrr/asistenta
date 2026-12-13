import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AURORA_ID,
  installedClients,
  MOONLIGHT_ID,
  openClient,
} from '../tools/tv-home/src/service/pc-game.js';

// Solo el contrato local de Luna. No hay TV, red, cuenta ni emparejamiento.
function webOS(inventory: unknown, launch: unknown = { returnValue: true }) {
  const calls: Array<{ uri: string; params: object }> = [];
  class Bridge {
    onservicecallback: ((s: string) => void) | null = null;
    call(uri: string, raw: string) {
      calls.push({ uri, params: JSON.parse(raw) });
      const reply = uri.endsWith('/listLaunchPoints') ? inventory : launch;
      if (reply !== undefined) {
        const send = () => this.onservicecallback?.(JSON.stringify(reply));
        if (reply === null) void Promise.resolve().then(send);
        else send();
      }
    }
  }
  vi.stubGlobal('window', { PalmServiceBridge: Bridge });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Jugar en PC desde webOS', () => {
  it('solo ofrece los dos ids de webOS, una vez, y espera una decisión antes de abrir', async () => {
    const calls = webOS({
      launchPoints: [
        { id: AURORA_ID },
        null,
        { id: 'preview', title: 'Moonlight TV' },
        { id: MOONLIGHT_ID },
        { id: MOONLIGHT_ID },
        { id: 'com.aurora.gamestream.dev' },
      ],
    });
    const clients = await installedClients();
    expect(clients.map((c) => c.id)).toEqual([MOONLIGHT_ID, AURORA_ID]);
    expect(calls).toEqual([
      { uri: 'luna://com.webos.applicationManager/listLaunchPoints', params: {} },
    ]);
    await openClient(clients, 1);
    expect(calls[1]).toEqual({
      uri: 'luna://com.webos.applicationManager/launch',
      params: { id: AURORA_ID, params: {} },
    });
  });

  it('con solo Aurora no intenta abrir Moonlight y sin clientes no lanza nada', async () => {
    const calls = webOS({ launchPoints: [{ id: AURORA_ID }] });
    await openClient(await installedClients(), 0);
    expect(calls[1]?.params).toEqual({ id: AURORA_ID, params: {} });
    const empty = webOS({ launchPoints: [] });
    const clients = await installedClients();
    expect(clients).toEqual([]);
    await expect(openClient(clients, 0)).rejects.toThrow();
    expect(empty).toHaveLength(1);
  });

  it.each([null, {}, { returnValue: false }, { launchPoints: 'sin inventario' }])(
    'no confunde una respuesta ilegible o denegada con una lista vacía: %j',
    async (response) => {
      vi.useFakeTimers();
      const calls = webOS(response);
      await expect(installedClients()).rejects.toThrow();
      expect(calls).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('una consulta sin respuesta caduca sin reintentar', async () => {
    vi.useFakeTimers();
    const calls = webOS(undefined);
    const rejected = expect(installedClients()).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(4001);
    await rejected;
    expect(calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([{}, { returnValue: false }])(
    'no confirma ni repite un lanzamiento incierto: %j',
    async (reply) => {
      const calls = webOS({ launchPoints: [{ id: MOONLIGHT_ID }] }, reply);
      await expect(openClient(await installedClients(), 0)).rejects.toThrow();
      expect(calls).toHaveLength(2);
    },
  );
});
