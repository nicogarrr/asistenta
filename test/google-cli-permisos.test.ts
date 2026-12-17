import { beforeEach, describe, expect, it, vi } from 'vitest';
import { comandoConexiones } from '../src/conexiones/comando.js';
import { RegistroConexiones } from '../src/conexiones/ficha.js';
import { googleCommand } from '../src/google/cli.js';
import { GOOGLE_KEYS as K, GOOGLE_SCOPES as S, TOKEN_URL } from '../src/google/oauth.js';

// El flujo, la URL, las comprobaciones y el guardado son reales. Ni navegador,
// ni sockets: simulamos el navegador + Google al otro extremo del callback.
const servidor = vi.hoisted(() => ({ crear: vi.fn() }));
vi.mock('../src/node-http.js', () => ({ createServer: servidor.crear }));
beforeEach(() => {
  servidor.crear.mockReset().mockImplementation(() => ({
    listen: (_port: number, _host: string, ready: () => void) => ready(),
    address: () => ({ port: 4321 }),
    close: vi.fn(),
  }));
});

const cliente = { [K.clientId]: 'id-prueba', [K.clientSecret]: 'secreto-prueba' };
const json = JSON.stringify({
  installed: { client_id: 'id-prueba', client_secret: 'secreto-prueba' },
});
const cal = S.calendar[0] as string;
const editar = S.calendarWrite[0] as string;
const drive = S.drive[0] as string;
const gmail = S.gmailRead[0] as string;
const conectado = (scopes: string) => ({
  ...cliente,
  [K.refreshToken]: 'anterior',
  [K.scopes]: scopes,
});

function banco(inicial: Record<string, string> = cliente, respuesta: Record<string, unknown> = {}) {
  const datos = { ...inicial };
  const vault = {
    get: vi.fn(async (k: string) => datos[k]),
    set: vi.fn(async (k: string, v: string) => {
      datos[k] = v;
    }),
    setMany: vi.fn(async (v: Record<string, string>) => {
      Object.assign(datos, v);
    }),
    delete: vi.fn(async (k: string) => delete datos[k]),
  };
  const registro = new RegistroConexiones({ tokens: vault });
  const proveedor = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    Response.json({ refresh_token: 'nuevo-refresh', access_token: 'acceso-prueba', ...respuesta }),
  );
  const readText = vi.fn(async (_file: string) => json);
  const mensajes: string[] = [];
  const permisos: string[] = [];
  function print(linea: string) {
    mensajes.push(linea);
    if (!linea.startsWith('https://')) return;
    const url = new URL(linea.trim());
    permisos.push(url.searchParams.get('scope') ?? '');
    const callback = servidor.crear.mock.lastCall?.[0];
    const query = new URLSearchParams({
      state: url.searchParams.get('state') ?? '',
      code: 'simulado',
    });
    callback(
      { method: 'GET', url: `/?${query}` },
      { writeHead: vi.fn().mockReturnThis(), end: vi.fn() },
    );
  }
  const deps = { vault, fetch: proveedor as typeof fetch, readText, print };
  const google = (...args: string[]) => googleCommand(args, deps);
  const marco = (flag: string, ...args: string[]) =>
    comandoConexiones(['oauth', ...args], {
      ...deps,
      registro,
      leerToken: async () => '',
      preguntar: null,
      out: print,
      err: print,
      env: { PA_CONECTORES_OAUTH: flag },
    });
  return {
    datos,
    vault,
    registro,
    proveedor,
    readText,
    texto: () => mensajes.join('\n'),
    permisos,
    google,
    marco,
  };
}

describe('Google en el PC: importar no es autorizar', () => {
  it('solo guarda el par de escritorio, en bloque y sin abrir nada; repetir no lo vuelve a guardar', async () => {
    const b = banco({});
    expect(await b.google('importar', 'mi cliente.json')).toBe(0);
    expect(await b.google('importar', 'mi cliente.json')).toBe(0);
    expect(b.datos).toEqual(cliente);
    expect(b.vault.setMany).toHaveBeenCalledTimes(1);
    expect(b.vault.set).not.toHaveBeenCalled();
    expect(b.texto()).toContain('pa google conectar calendario');
    expect(b.texto()).not.toMatch(/id-prueba|secreto-prueba|https:|Google conectado|mi cliente/);
    expect(servidor.crear).not.toHaveBeenCalled();
    expect(b.proveedor).not.toHaveBeenCalled();
  });

  it.each([
    'null',
    '{}',
    '{"web":{}}',
    json.replace('secreto-prueba', '  '),
    json.replace('id-prueba', ''),
  ])('rechaza un cliente no válido (#%#) sin tocar la bóveda', async (texto) => {
    const b = banco({});
    b.readText.mockResolvedValue(texto);
    expect(await b.google('importar', 'cliente.json')).toBe(1);
    expect(b.datos).toEqual({});
    expect(b.texto()).not.toMatch(/id-prueba|secreto-prueba/);
    expect(servidor.crear).not.toHaveBeenCalled();
  });

  it('no repite datos del fichero en errores de lectura o de escritura', async () => {
    const b = banco({});
    b.readText.mockRejectedValueOnce(new Error('ruta privada'));
    b.vault.setMany.mockRejectedValueOnce(new Error('secreto-prueba'));
    expect(await b.google('importar', 'cliente.json')).toBe(1);
    expect(await b.google('importar', 'cliente.json')).toBe(1);
    expect(b.texto()).not.toMatch(/ruta privada|secreto-prueba/);
    expect(b.datos).toEqual({});
    expect(servidor.crear).not.toHaveBeenCalled();
  });

  it.each(['importar', 'conectar'])(
    'no cambia el cliente con permiso vivo al %s',
    async (orden) => {
      const previos = conectado(cal);
      const b = banco(previos);
      b.readText.mockResolvedValue(json.replace('id-prueba', 'otro'));
      expect(await b.google(orden, 'cliente.json')).toBe(1);
      expect(b.datos).toEqual(previos);
      expect(b.vault.setMany).not.toHaveBeenCalled();
      expect(servidor.crear).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['importar'],
    ['importar', 'https://ejemplo.test/cliente.json'],
    ['importar', '\\\\equipo\\privado\\cliente.json'],
    ['conectar', 'gmail'],
    ['conectar', 'calndario'],
    ['conectar', 'drive', 'drive'],
    ['conectar', 'drive', '--todo'],
    ['conectar', 'cliente.json', 'drive'],
    ['desconectar', 'drive'],
  ])('sintaxis incorrecta o Gmail fuera del marco: %s %s', async (...args) => {
    const b = banco();
    expect(await b.google(...args)).toBe(2);
    expect(b.vault.get).not.toHaveBeenCalled();
    expect(b.readText).not.toHaveBeenCalled();
    expect(servidor.crear).not.toHaveBeenCalled();
  });
});

describe('Google: cada permiso se elige y se confirma antes de sustituir el anterior', () => {
  it.each([
    { args: [], scope: cal },
    { args: ['cliente.json'], scope: cal },
    { args: ['calendario'], scope: cal },
    { args: ['editar-calendario'], scope: editar },
    { args: ['contactos'], scope: S.contacts[0] },
    { args: ['drive'], scope: drive },
    { args: ['calendario', 'drive'], scope: `${cal} ${drive}` },
  ])('solo los permisos solicitados: $args', async ({ args, scope }) => {
    const b = banco(args[0] === 'cliente.json' ? {} : cliente, { scope });
    expect(await b.google('conectar', ...args)).toBe(0);
    expect(b.permisos).toEqual([scope]);
    expect(b.proveedor).toHaveBeenCalledTimes(1);
    expect(b.proveedor.mock.calls[0]?.[0]).toBe(TOKEN_URL);
    expect(b.proveedor.mock.calls[0]?.[1]?.redirect).toBe('error');
    expect(b.texto()).not.toContain('include_granted_scopes');
    expect(b.datos).toEqual({ ...cliente, [K.scopes]: scope, [K.refreshToken]: 'nuevo-refresh' });
    expect(b.texto()).not.toMatch(
      /secreto-prueba|acceso-prueba|nuevo-refresh|Ya uso|marc[aá].*todas/,
    );
  });

  it('si scope se omite conserva el significado de RFC 6749 §5.1, no lo confunde con scope vacío', async () => {
    const b = banco();
    expect(await b.google('conectar', 'drive')).toBe(0);
    expect(b.datos[K.scopes]).toBe(drive);
  });

  it.each([
    { scope: cal },
    { scope: drive },
    { scope: '' },
    { scope: null },
    { scope: `${cal} ${drive} ${editar}` },
    { refresh_token: '' },
    { access_token: '' },
  ])('permiso parcial, ajeno o inválido (#%#): ni éxito ni sustitución', async (respuesta) => {
    const anterior = conectado(cal);
    const b = banco(anterior, respuesta);
    expect(await b.google('conectar', 'calendario', 'drive')).toBe(1);
    expect(b.proveedor).toHaveBeenCalledTimes(1);
    expect(b.datos).toEqual(anterior);
    expect(b.vault.setMany).not.toHaveBeenCalled();
    expect(b.texto()).not.toMatch(/Google conectado|nuevo-refresh|anterior-refresh/);
  });

  it('pide nombrar las funciones previas y guarda juntas solo las confirmadas', async () => {
    const anterior = conectado(cal);
    const b = banco(anterior, { scope: `${cal} ${drive}` });
    expect(await b.google('conectar', 'drive')).toBe(1);
    expect(b.texto()).toContain('pa google conectar calendario drive');
    expect(b.datos).toEqual(anterior);
    expect(servidor.crear).not.toHaveBeenCalled();
    expect(await b.google('conectar', 'calendario', 'drive')).toBe(0);
    expect(b.vault.setMany).toHaveBeenCalledTimes(1);
    expect(b.datos[K.scopes]).toBe(`${cal} ${drive}`);
  });

  it.each([K.refreshToken, K.clientId, K.clientSecret, K.scopes])(
    'no resucita un permiso si cambia %s con el navegador abierto',
    async (clave) => {
      const b = banco(conectado(cal));
      b.proveedor.mockImplementationOnce(async () => {
        b.datos[clave] = 'distinto';
        return Response.json({
          refresh_token: 'nuevo-refresh',
          access_token: 'acceso-prueba',
          scope: cal,
        });
      });
      expect(await b.google('conectar', 'calendario')).toBe(1);
      expect(b.datos[clave]).toBe('distinto');
      expect(b.vault.setMany).not.toHaveBeenCalled();
    },
  );

  it('un error del proveedor no filtra valores internos ni modifica el permiso', async () => {
    const b = banco(conectado(cal));
    b.proveedor.mockRejectedValueOnce(new Error('secreto-prueba'));
    expect(await b.google('conectar', 'calendario')).toBe(1);
    expect(b.texto()).not.toContain('secreto-prueba');
    expect(b.datos).toEqual(conectado(cal));
  });

  it('una escritura fallida no anuncia el permiso ni imprime datos internos', async () => {
    const b = banco(conectado(cal));
    b.vault.setMany.mockRejectedValueOnce(new Error('nuevo-refresh'));
    expect(await b.google('conectar', 'calendario')).toBe(1);
    expect(b.texto()).not.toMatch(/nuevo-refresh|Google conectado/);
    expect(b.datos).toEqual(conectado(cal));
  });
});

describe('Marco de solo lectura', () => {
  it('al faltar el cliente indica cómo importarlo, no un permiso de calendario', async () => {
    const b = banco({});
    expect(await b.marco('1', 'conectar', 'gmail')).toBe(1);
    expect(await b.marco('1')).toBe(0);
    expect(b.texto()).toContain('pa google importar');
    expect(b.texto()).not.toContain('pa google conectar <ruta');
    expect(servidor.crear).not.toHaveBeenCalled();
  });

  it('un cliente a medias sigue necesitando el JSON, no más permisos', async () => {
    const b = banco({ [K.clientId]: 'id-prueba' });
    expect(await b.marco('1')).toBe(0);
    expect(b.texto()).toContain('pa google importar');
    expect(b.texto()).not.toContain('sin_consentimiento');
  });

  it('solo el flag exacto autoriza el flujo y solo para lecturas', async () => {
    const b = banco();
    expect(await b.marco('true', 'conectar', 'gmail', 'drive')).toBe(1);
    expect(await b.marco('1', 'conectar', 'gmail', 'editar-calendario')).toBe(2);
    expect(await b.marco('1', 'conectar', 'gmail', 'mensajeria')).toBe(2);
    expect(b.vault.get).not.toHaveBeenCalled();
    expect(servidor.crear).not.toHaveBeenCalled();
  });

  it('conserva Gmail sin pedir escritura al añadir Drive de forma explícita', async () => {
    const b = banco(conectado(gmail), { scope: `${gmail} ${drive}` });
    expect(await b.marco('1', 'conectar', 'drive')).toBe(1);
    expect(servidor.crear).not.toHaveBeenCalled();
    expect(b.texto()).toContain('pa conexiones oauth conectar gmail drive');
    expect(await b.marco('1', 'conectar', 'gmail', 'drive')).toBe(0);
    expect(b.permisos).toEqual([`${gmail} ${drive}`]);
    expect(b.registro.listar().map((f) => f.conector)).toEqual(['gmail', 'drive']);
  });

  it('una respuesta solo con el permiso previo no sustituye el token ni da de alta fichas', async () => {
    const b = banco(conectado(gmail), { scope: gmail });
    expect(await b.marco('1', 'conectar', 'gmail', 'drive')).toBe(1);
    expect(b.proveedor).toHaveBeenCalledTimes(1);
    expect(b.datos).toEqual(conectado(gmail));
    expect(b.registro.listar()).toHaveLength(0);
  });

  it.each([editar, S.contacts[0] as string, '', 'desconocido'])(
    'no propone combinaciones imposibles para Gmail (#%#)',
    async (previo) => {
      const b = banco(conectado(previo));
      expect(await b.marco('1', 'conectar', 'gmail')).toBe(1);
      expect(b.texto()).toMatch(/no hay una combinación segura/i);
      expect(b.texto()).not.toContain('pa conexiones oauth conectar');
      expect(b.datos).toEqual(conectado(previo));
      expect(b.registro.listar()).toHaveLength(0);
      expect(servidor.crear).not.toHaveBeenCalled();
    },
  );
});

it('matriz: no arrastra ni pierde permisos en 704 combinaciones de origen y destino', async () => {
  const alcance: Record<string, string> = {
    calendario: cal,
    drive,
    gmail,
    contactos: S.contacts[0],
    'editar-calendario': editar,
  };
  const combinaciones = (ids: string[]) =>
    Array.from({ length: 2 ** ids.length }, (_, mask) =>
      ids.filter((_, i) => (mask & (1 << i)) !== 0),
    );
  const permisos = (ids: string[]) => ids.map((id) => alcance[id]).join(' ');
  let compatibles = 0;
  let incompatibles = 0;
  for (const marco of [false, true]) {
    const opciones = marco
      ? ['calendario', 'drive', 'gmail']
      : ['calendario', 'drive', 'contactos', 'editar-calendario'];
    for (const destino of combinaciones(opciones).slice(1)) {
      for (const origen of combinaciones(Object.keys(alcance))) {
        const anterior = origen.length ? conectado(permisos(origen)) : cliente;
        const b = banco(anterior, { scope: permisos(destino) });
        const codigo = marco
          ? await b.marco('1', 'conectar', ...destino)
          : await b.google('conectar', ...destino);
        if (origen.every((id) => destino.includes(id))) {
          compatibles++;
          expect(codigo).toBe(0);
          expect(b.permisos).toEqual([permisos(destino)]);
          expect(b.datos[K.scopes]).toBe(permisos(destino));
          expect(b.proveedor).toHaveBeenCalledTimes(1);
        } else {
          incompatibles++;
          expect(codigo).toBe(1);
          expect(b.datos).toEqual(anterior);
          expect(b.permisos).toEqual([]);
          expect(b.proveedor).not.toHaveBeenCalled();
          expect(b.registro.listar()).toHaveLength(0);
        }
      }
    }
  }
  expect({ compatibles, incompatibles }).toEqual({ compatibles: 106, incompatibles: 598 });
});
