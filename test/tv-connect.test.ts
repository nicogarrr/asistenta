import { describe, expect, it } from 'vitest';
import type { TvMemoryState, TvToolDeps } from '../src/tools/tv.js';
import { createTvTool } from '../src/tools/tv.js';
import type { DiscoveredTv } from '../src/tv/discover.js';
import {
  isLgWebOsTv,
  isRoku,
  isSamsungTv,
  isSonyBravia,
  parseSsdpResponse,
} from '../src/tv/discover.js';
import { describeTvIntent, parseTvCommand } from '../src/tv/natural.js';
import type { KnownTv } from '../src/tv/registry.js';
import {
  macFromLgInfo,
  pairingErrorHint,
  platformGuide,
  runTvConnectionSetup,
  type SetupVault,
} from '../src/tv/setup.js';

function tv(
  ip: string,
  brand: DiscoveredTv['brand'],
  extra: Partial<DiscoveredTv> = {},
): DiscoveredTv {
  return { ip, brand, glasshouse: false, ...extra };
}

function fakeVault(entries: Record<string, string> = {}): SetupVault & {
  data: Map<string, string>;
  writes: Record<string, string>[];
} {
  const data = new Map<string, string>(Object.entries(entries));
  const writes: Record<string, string>[] = [];
  return {
    data,
    writes,
    vaultGet: async (k) => data.get(k),
    vaultSet: async (k, v) => {
      data.set(k, v);
    },
    vaultSetMany: async (e) => {
      writes.push(e);
      for (const [k, v] of Object.entries(e)) data.set(k, v);
    },
  };
}

const parsedRegistry = (v: SetupVault & { data: Map<string, string> }): KnownTv[] =>
  JSON.parse(v.data.get('tv:tvs') ?? '[]') as KnownTv[];

describe('discovery-response parsing (SSDP)', () => {
  it('lee LOCATION, SERVER y USN sin romperse con cabeceras raras', () => {
    expect(
      parseSsdpResponse(
        'HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.20:1876/dd.xml\r\nSERVER: WebOS/6.0 UPnP/1.0\r\nUSN: uuid:AB-1234::urn:x\r\n\r\n',
      ),
    ).toMatchObject({
      location: 'http://192.168.1.20:1876/dd.xml',
      server: 'WebOS/6.0 UPnP/1.0',
      usn: 'uuid:AB-1234::urn:x',
    });
    expect(parseSsdpResponse('')).toBeNull();
  });

  it('reconoce la marca por el anuncio', () => {
    expect(isLgWebOsTv({ server: 'WebOS/6.0 UPnP/1.0' })).toBe(true);
    expect(isSamsungTv({ manufacturer: 'Samsung Electronics', friendlyName: '[TV] Sala' })).toBe(
      true,
    );
    expect(isSamsungTv({ manufacturer: 'Samsung', friendlyName: 'Galaxy S24' })).toBe(false);
    expect(isRoku({ server: 'Roku/9.4' })).toBe(true);
    expect(isSonyBravia({ manufacturer: 'Sony' })).toBe(true);
  });
});

describe('la tele se conecta con palabras', () => {
  const cases: Array<[string, unknown]> = [
    ['conéctate a la TV', { action: 'connect' }],
    ['conecta la televisión', { action: 'connect' }],
    ['conectate a la tele', { action: 'connect' }],
    ['configura la tele', { action: 'connect' }],
    ['busca la tele', { action: 'connect' }],
    ['enciende la tele', { action: 'power', on: true }],
    ['conecta el móvil', null],
  ];
  for (const [text, expected] of cases) {
    it(`"${text}"`, () => {
      expect(parseTvCommand(text)).toEqual(expected);
    });
  }

  it('lo describe en castellano', () => {
    expect(describeTvIntent({ action: 'connect' })).toBe('conectar con la tele');
  });
});

describe('setup guiado: 0, 1 y varias teles', () => {
  it('sin ninguna tele: mensaje accionable y no escribe nada', async () => {
    const vault = fakeVault();
    const r = await runTvConnectionSetup({ discover: async () => [], vault });
    expect(r.status).toBe('none');
    expect(r.message).toContain('No veo ninguna tele LG');
    expect(r.message).toMatch(/misma wifi|firewall/i);
    expect(vault.writes).toEqual([]);
  });

  it('una sola LG: empareja, guarda la activa y el registro (nombre, modelo, uuid)', async () => {
    const vault = fakeVault();
    const paired: string[] = [];
    const r = await runTvConnectionSetup({
      vault,
      discover: async () => [
        tv('192.168.1.40', 'lg', {
          name: '[LG] webOS TV Salón',
          model: '43UP75',
          uuid: 'abc-123',
        }),
      ],
      pairLg: async (host) => {
        paired.push(host);
        return { clientKey: 'key-40', secure: true };
      },
      readLgMac: async () => 'a8:23:fe:01:02:03',
    });
    expect(r.status).toBe('connected');
    expect(r.host).toBe('192.168.1.40');
    expect(r.message).toContain('Ya está conectada');
    expect(paired).toEqual(['192.168.1.40']);
    expect(vault.data.get('tv:host')).toBe('192.168.1.40');
    expect(vault.data.get('tv:clientKey')).toBe('key-40');
    expect(vault.data.get('tv:secure')).toBe('1');
    expect(vault.data.get('tv:activeBrand')).toBe('lg');
    expect(vault.data.get('tv:mac')).toBe('a8:23:fe:01:02:03');
    expect(parsedRegistry(vault).find((t) => t.host === '192.168.1.40')).toMatchObject({
      name: '[LG] webOS TV Salón',
      model: '43UP75',
      uuid: 'abc-123',
      clientKey: 'key-40',
    });
  });

  it('un solo Roku: se guarda sin emparejar (API abierta) y queda activo', async () => {
    const vault = fakeVault();
    let paired = false;
    const r = await runTvConnectionSetup({
      vault,
      discover: async () => [tv('192.168.1.61', 'roku')],
      pairLg: async () => {
        paired = true;
        return { clientKey: 'no', secure: true };
      },
      rokuInfo: async () => ({
        name: 'Roku del salón',
        model: '3810X',
        serial: 'SERIAL1',
        mac: 'aa:bb:cc:dd:ee:61',
      }),
    });
    expect(r.status).toBe('connected');
    expect(paired).toBe(false);
    expect(vault.data.get('tv:activeBrand')).toBe('roku');
    expect(vault.data.get('tv:mac')).toBe('aa:bb:cc:dd:ee:61');
    const entry = parsedRegistry(vault).find((t) => t.host === '192.168.1.61');
    expect(entry).toMatchObject({ brand: 'roku', name: 'Roku del salón', clientKey: '' });
    expect(entry?.uuid).toBe('roku-serial1');
  });

  it('una sola Samsung: guarda el token del aviso «Permitir»', async () => {
    const vault = fakeVault();
    const r = await runTvConnectionSetup({
      vault,
      discover: async () => [tv('192.168.1.70', 'samsung')],
      pairSamsung: async () => ({
        token: 'tok-samsung',
        info: { name: 'Samsung Salón', model: 'QE55', mac: 'aa:bb:cc:dd:ee:70', tokenAuth: true },
      }),
    });
    expect(r.status).toBe('connected');
    expect(vault.data.get('tv:activeBrand')).toBe('samsung');
    expect(parsedRegistry(vault).find((t) => t.host === '192.168.1.70')).toMatchObject({
      brand: 'samsung',
      clientKey: 'tok-samsung',
      name: 'Samsung Salón',
    });
  });

  it('varias teles nuevas: las lista y no empareja ninguna', async () => {
    const vault = fakeVault();
    let paired = false;
    const r = await runTvConnectionSetup({
      vault,
      discover: async () => [tv('192.168.1.40', 'lg'), tv('192.168.1.41', 'lg')],
      pairLg: async () => {
        paired = true;
        return { clientKey: 'x', secure: true };
      },
    });
    expect(r.status).toBe('multiple');
    expect(r.message).toContain('pa tv setup 192.168.1.41');
    expect(paired).toBe(false);
    expect(vault.writes).toEqual([]);
  });

  it('una ya emparejada que responde: la activa sin volver a emparejar', async () => {
    const knownTv: KnownTv = {
      host: '192.168.1.40',
      brand: 'lg',
      name: 'Salón',
      clientKey: 'key-40',
      secure: '1',
    };
    const vault = fakeVault({
      'tv:host': '192.168.1.99',
      'tv:clientKey': 'otra',
      'tv:tvs': JSON.stringify([knownTv]),
    });
    let paired = false;
    const r = await runTvConnectionSetup({
      vault,
      discover: async () => [tv('192.168.1.40', 'lg')],
      pairLg: async () => {
        paired = true;
        return { clientKey: 'no', secure: true };
      },
    });
    expect(r.status).toBe('connected');
    expect(paired).toBe(false);
    expect(vault.data.get('tv:host')).toBe('192.168.1.40');
    expect(vault.data.get('tv:clientKey')).toBe('key-40');
  });

  it('emparejamiento fallido: dice qué hacer y no guarda nada', async () => {
    const vault = fakeVault();
    const r = await runTvConnectionSetup({
      vault,
      discover: async () => [tv('192.168.1.40', 'lg')],
      pairLg: async () => {
        throw new Error(
          'La TV no respondio en 120s: en el primer emparejamiento hay que ACEPTAR el aviso.',
        );
      },
    });
    expect(r.status).toBe('failed');
    expect(r.message).toContain('No he podido conectar');
    expect(r.message).toMatch(/Aceptar\/Permitir|modo desarrollador/i);
    expect(vault.writes).toEqual([]);
  });
});

describe('mensajes por plataforma y fallos típicos', () => {
  it('cada marca explica qué activar en la tele', () => {
    expect(platformGuide('lg')).toMatch(/aviso|emparejamiento/i);
    expect(platformGuide('lg')).toContain('modo desarrollador');
    expect(platformGuide('samsung')).toContain('Permitir');
    expect(platformGuide('roku')).toContain('Control por apps móviles');
    expect(platformGuide('sony')).toContain('PSK');
  });

  it('distingue timeout, rechazo y tele inalcanzable/puerto cerrado', () => {
    expect(pairingErrorHint('La TV no respondio en 120s', 'lg')).toMatch(/Aceptar\/Permitir/);
    expect(
      pairingErrorHint('La TV rechazo el registro: 401 insufficient permissions', 'lg'),
    ).toMatch(/rechazado/i);
    expect(pairingErrorHint('connect ECONNREFUSED 192.168.1.40:3001', 'lg')).toMatch(
      /firewall|3000\/3001/i,
    );
  });

  it('la MAC de la LG se lee del cable o de la wifi, con la misma validación', () => {
    expect(
      macFromLgInfo({
        wiredInfo: { macAddress: '69:e3:ed:6b:a4:4b' },
        wifiInfo: { macAddress: 'a8:23:fe:01:02:03' },
      }),
    ).toBe('a8:23:fe:01:02:03');
    expect(
      macFromLgInfo({
        wiredInfo: { macAddress: '01:00:5e:00:00:01' },
        wifiInfo: { macAddress: '00:00:00:00:00:00' },
      }),
    ).toBeNull();
  });
});

type ToolResult = {
  content: ({ type: string; text?: string } | { type: string; data: string })[];
  details: Record<string, unknown>;
};

const textOf = (content: ToolResult['content']): string =>
  content
    .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
    .map((c) => c.text)
    .join(' ');

function baseDeps(over: Partial<TvToolDeps> = {}): { deps: TvToolDeps; calls: string[] } {
  const calls: string[] = [];
  const state = { v: null as TvMemoryState | null };
  const deps: TvToolDeps = {
    shot: async () => ({ image: Buffer.from([0xff, 0xd8, 0xff]), mimeType: 'image/jpeg' }),
    foreground: async () => ({ appId: 'netflix', category: [] }),
    apps: async () => [],
    launch: async (id) => void calls.push(`launch:${id}`),
    key: async (n) => void calls.push(`key:${n}`),
    toast: async (m) => void calls.push(`toast:${m}`),
    power: async (on) => void calls.push(`power:${on}`),
    saveFrame: () => 'C:/state/tv.jpg',
    getState: () => state.v,
    setState: (s) => {
      state.v = s;
    },
    ...over,
  };
  return { deps, calls };
}

const run = (deps: TvToolDeps, args: Record<string, unknown>) =>
  createTvTool(deps).execute('id', args as never) as unknown as Promise<ToolResult>;

describe('la tool tv solo intenta el setup cuando se le pide conectar', () => {
  it('un «conéctate a la TV» ejecuta el setup y responde con el resultado', async () => {
    let setups = 0;
    const { deps } = baseDeps({
      setupTv: async () => {
        setups += 1;
        return {
          status: 'connected',
          found: [tv('192.168.1.40', 'lg')],
          host: '192.168.1.40',
          brand: 'lg',
          message: 'Ya está conectada la tele LG webOS en 192.168.1.40.',
        };
      },
    });
    const r = await run(deps, { action: 'command', text: 'conéctate a la TV' });
    expect(setups).toBe(1);
    expect(textOf(r.content)).toContain('Ya está conectada la tele');
    expect(r.details).toMatchObject({ action: 'connect', status: 'connected' });
  });

  it('si el setup no encuentra tele, devuelve los pasos en vez de un fallo técnico', async () => {
    const { deps } = baseDeps({
      setupTv: async () => ({
        status: 'none',
        found: [],
        message: 'No veo ninguna tele LG encendida en esta red. ¿Está en la misma wifi?',
      }),
    });
    const r = await run(deps, { action: 'command', text: 'conecta la televisión' });
    expect(textOf(r.content)).toContain('No veo ninguna tele LG');
  });

  it.each(['screenshot', 'status', 'apps', 'power'])(
    '%s sin configuración no descubre, no empareja y no guarda nada',
    async (action) => {
      const effects: string[] = [];
      const noPair = async () => {
        throw new Error('La tele no esta emparejada. Usa pa tv setup <ip>.');
      };
      const { deps } = baseDeps({
        shot: noPair,
        status: noPair,
        apps: noPair,
        power: noPair,
        setupTv: async () => {
          effects.push('setup');
          return { status: 'connected', found: [], message: 'conectada' };
        },
        saveFrame: () => {
          effects.push('captura');
          return 'fixture.jpg';
        },
        setState: () => {
          effects.push('estado');
        },
      });
      await expect(run(deps, { action, on: true })).rejects.toThrow(/pa tv setup/);
      expect(effects).toEqual([]);
    },
  );

  it('un fallo que no es «sin emparejar» no dispara el setup', async () => {
    let setups = 0;
    const { deps } = baseDeps({
      power: async () => {
        throw new Error('No se pudo conectar con la TV en 192.168.1.40');
      },
      setupTv: async () => {
        setups += 1;
        return { status: 'connected', found: [], message: 'x' };
      },
    });
    await expect(run(deps, { action: 'power', on: true })).rejects.toThrow(/No se pudo conectar/);
    expect(setups).toBe(0);
  });
});
