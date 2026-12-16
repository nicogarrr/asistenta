// Re-emparejado: la tool tv guarda la client-key nueva en el vault.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Ningún control WebSocket puede escapar del fixture aunque se rompa el enrutado.
const openSocket = vi.hoisted(() => vi.fn());
vi.mock('ws', async (original) => {
  const impl = await original<typeof import('ws')>();
  class DeniedSocket {
    constructor() {
      openSocket();
      throw new Error('El fixture no admite sockets de control');
    }
  }
  return { ...impl, default: DeniedSocket, WebSocket: DeniedSocket };
});

vi.mock('../src/tv/auto-select.js', () => ({ ensureActiveTv: vi.fn(async () => ({})) }));

const vault = new Map<string, string>();
vi.mock('../src/vault.js', () => ({
  vaultGet: async (k: string) => vault.get(k),
  vaultSetMany: vi.fn(),
  vaultSet: async (k: string, v: string) => {
    vault.set(k, v);
  },
}));
// La tele «re-emparejada»: cada llamada SSAP entrega una clave nueva.
vi.mock('../src/tv/lgtv.js', async (orig) => {
  const real = await orig<typeof import('../src/tv/lgtv.js')>();
  return {
    ...real,
    tvRequest: vi.fn(
      async (
        _h: string,
        _k: string,
        _u: string,
        _p: unknown,
        deps: { onNewClientKey?: (k: string) => Promise<void> },
      ) => {
        await deps.onNewClientKey?.('CLAVE-NUEVA');
        return { returnValue: true, appId: 'netflix', appCategory: [] };
      },
    ),
    tvKey: vi.fn(
      async (
        _h: string,
        _k: string,
        _n: string,
        deps: { onNewClientKey?: (k: string) => Promise<void> },
      ) => {
        await deps.onNewClientKey?.('CLAVE-TECLA');
      },
    ),
  };
});

const { tvRequest } = await import('../src/tv/lgtv.js');
const { ensureActiveTv } = await import('../src/tv/auto-select.js');
const { tvToolDeps } = await import('../src/plugins/tv.js');
const { createTvTool, tvLastOrderAt } = await import('../src/tools/tv.js');

describe('la tool tv guarda la client-key si la tele se re-empareja', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vault.clear();
    vault.set('tv:host', '192.168.1.50');
    vault.set('tv:clientKey', 'VIEJA');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['samsung', true],
    ['samsung', false],
    ['roku', true],
    ['roku', false],
  ] as const)(
    'consulta estado natural %s (activa=%s) solo por GET, sin escribir ni abrir controles',
    async (brand, active) => {
      // El cliente solo acepta LAN. Este host ficticio no sale nunca del stub.
      const fixtureHost = '192.168.1.45';
      vault.set(
        'tv:tvs',
        JSON.stringify([
          { host: fixtureHost, name: 'Salón', brand, secure: '1', clientKey: 'ficticia' },
        ]),
      );
      if (active) {
        vault.set('tv:host', fixtureHost);
        vault.set('tv:activeBrand', brand);
      }
      const saved = [...vault];
      const kvSet = vi.fn();
      const get = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        expect(url.hostname).toBe(fixtureHost);
        expect(init?.method ?? 'GET').toBe('GET');
        if (brand === 'samsung' && url.pathname === '/api/v2/')
          return Response.json({ device: { PowerState: 'on' } });
        if (brand === 'samsung' && url.pathname.startsWith('/api/v2/applications/')) {
          return Response.json({
            visible: url.pathname.endsWith('3201907018807'),
            name: 'Netflix',
          });
        }
        if (brand === 'roku' && url.pathname === '/query/device-info')
          return new Response('<device-info><power-mode>PowerOn</power-mode></device-info>');
        if (brand === 'roku' && url.pathname === '/query/active-app')
          return new Response('<active-app><app id="12">Netflix</app></active-app>');
        if (brand === 'roku' && url.pathname === '/query/media-player')
          return new Response(
            '<player state="play"><position>28000 ms</position><duration>60000 ms</duration></player>',
          );
        throw new Error('Ruta no incluida en este fixture');
      });
      vi.stubGlobal('fetch', get);
      const setup = vi.fn();
      const lastOrder = tvLastOrderAt();
      const tool = createTvTool({
        ...tvToolDeps({ kvGet: vi.fn(), kvSet } as never),
        setupTv: setup,
      });
      const result = await tool.execute('lectura', {
        action: 'command',
        text: active ? '¿Qué está viendo?' : '¿Qué está viendo la tele del salón?',
      } as never);
      expect(JSON.stringify(result.content)).toContain(
        brand === 'roku' ? 'Roku: en pantalla está Netflix' : 'Samsung: en pantalla está Netflix',
      );
      expect(get.mock.calls.length).toBeGreaterThan(1);
      expect(openSocket).not.toHaveBeenCalled();
      expect(setup).not.toHaveBeenCalled();
      expect(ensureActiveTv).not.toHaveBeenCalled();
      expect(tvRequest).not.toHaveBeenCalled();
      expect(kvSet).not.toHaveBeenCalled();
      expect([...vault]).toEqual(saved);
      expect(tvLastOrderAt()).toBe(lastOrder);
    },
  );

  it('foreground y lista de apps de solo lectura no escriben en vault o caché', async () => {
    const kvSet = vi.fn();
    const deps = tvToolDeps({ kvGet: vi.fn(), kvSet } as never);
    await deps.foreground();
    await deps.apps({ readOnly: true });
    expect(vault.get('tv:clientKey')).toBe('VIEJA');
    expect(ensureActiveTv).not.toHaveBeenCalled();
    expect(kvSet).not.toHaveBeenCalled();
    for (const call of vi.mocked(tvRequest).mock.calls) {
      expect(call[4]).toMatchObject({ forbidRepair: true });
      expect(call[4]?.onNewClientKey).toBeUndefined();
    }
  });

  it('una tecla del mando tambien la guarda', async () => {
    const deps = tvToolDeps({ kvGet: vi.fn(), kvSet: vi.fn() } as never);
    await deps.key('HOME');
    expect(vault.get('tv:clientKey')).toBe('CLAVE-TECLA');
  });
});
