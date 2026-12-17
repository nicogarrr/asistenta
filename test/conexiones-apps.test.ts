import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PruebaDeps } from '../src/conexiones/comprobar.js';
import { type Conector, type Ficha, RegistroConexiones } from '../src/conexiones/ficha.js';
import { atenderConexiones, crearBotonConexiones, type Vista } from '../src/conexiones/panel.js';
import { GOOGLE_KEYS, GOOGLE_SCOPES } from '../src/google/oauth.js';

const FLAGS = { PA_CONECTORES_OAUTH: '1', PA_CONECTORES_REALES: '1' };
const PRIVADO = 'PRIVADO-de-prueba';
const boton = (v: Vista, label: string) => {
  const b = v.buttons.find((x) => x.label === label);
  if (!b) throw new Error(`No aparece «${label}»`);
  expect(Buffer.byteLength(b.action)).toBeLessThanOrEqual(64);
  return b.action;
};

function caso(over: PruebaDeps = {}) {
  const claves = new Map<string, string>([
    [GOOGLE_KEYS.clientId, 'cliente'],
    [GOOGLE_KEYS.clientSecret, PRIVADO],
    [GOOGLE_KEYS.refreshToken, PRIVADO],
    [
      GOOGLE_KEYS.scopes,
      [...GOOGLE_SCOPES.gmailRead, ...GOOGLE_SCOPES.calendar, ...GOOGLE_SCOPES.drive].join(' '),
    ],
  ]);
  const vault = {
    get: vi.fn(async (k: string) => claves.get(k)),
    set: vi.fn(async (k: string, v: string) => {
      claves.set(k, v);
    }),
    delete: vi.fn(async (k: string) => claves.delete(k)),
  };
  let n = 0;
  const registro = new RegistroConexiones({
    tokens: vault,
    newId: () => String(++n).padStart(40, 'a'),
  });
  const conectar = async (c: Conector, imap = false) => {
    const f = registro.crear(c, imap ? 'cuenta@example.test' : 'Cuenta');
    if (c === 'github' || c === 'mensajeria' || imap)
      return registro.confirmar(f.id, {
        alcances: ['leer'],
        recursos: c === 'github' ? ['grupo/uno', 'grupo/dos'] : [],
        token: c === 'mensajeria' ? '123456:abcdefghijklmnopqrstu' : PRIVADO,
      });
    return registro.confirmarVinculada(f.id);
  };
  const peticiones: string[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.hostname === 'oauth2.googleapis.com')
      return Response.json({ access_token: PRIVADO, expires_in: 3600 });
    peticiones.push(`${init?.method} ${u.pathname}${u.search}`);
    if (u.hostname === 'gmail.googleapis.com') return Response.json({ resultSizeEstimate: 0 });
    if (u.pathname.includes('/calendar/')) return Response.json({ kind: 'calendar#events' });
    if (u.pathname.includes('/drive/')) return Response.json({ kind: 'drive#fileList' });
    if (u.hostname === 'api.github.com') return Response.json([{ number: 17, title: PRIVADO }]);
    if (u.pathname.endsWith('/getMe'))
      return Response.json({ ok: true, result: { username: PRIVADO } });
    throw new Error('Destino inesperado');
  });
  const paso = (data?: string, owner = true) =>
    atenderConexiones({
      owner,
      registro,
      data,
      prueba: { env: FLAGS, fetch: fetchFn, googleVault: vault, ...over },
    });
  const abrir = async (label: string) => {
    const selector = await paso(boton(await paso(), 'Conectar una app'));
    return paso(boton(selector, label));
  };
  return { registro, claves, vault, peticiones, conectar, fetchFn, paso, abrir };
}

afterEach(() => vi.unstubAllGlobals());

describe('Conectar una app en el chat privado del dueño', () => {
  it('las cinco rutas se descubren sin abrir la bóveda; la autorización real se hace en el PC', async () => {
    const e = caso();
    const apps = await e.paso(boton(await e.paso(), 'Conectar una app'));
    expect(apps.buttons.map((b) => b.label)).toEqual([
      'GitHub',
      'Gmail',
      'Calendario',
      'Drive',
      'Telegram (bot)',
      'Volver',
    ]);
    for (const [label, comando] of [
      ['GitHub', 'conectar github dueño/repo'],
      ['Gmail', 'oauth conectar gmail'],
      ['Calendario', 'oauth conectar calendario'],
      ['Drive', 'oauth conectar drive'],
      ['Telegram (bot)', 'conectar mensajeria'],
    ] as const) {
      const v = await e.paso(boton(apps, label));
      expect(v.text).toContain(`pa conexiones ${comando}`);
      expect(v.buttons.some((b) => b.label === 'Probar lectura')).toBe(false);
      expect((await e.paso(boton(v, 'Otras apps'))).buttons).toEqual(apps.buttons);
    }
    expect(e.vault.get).not.toHaveBeenCalled();
    expect(e.fetchFn).not.toHaveBeenCalled();
    expect(e.registro.listar()).toHaveLength(0);
  });

  it.each([
    ['github', 'GitHub', '/repos/grupo/uno/pulls?state=open&per_page=1'],
    ['gmail', 'Gmail', '/gmail/v1/users/me/messages?maxResults=1&fields=resultSizeEstimate'],
    ['calendario', 'Calendario', '/calendar/v3/calendars/primary/events?maxResults=1&fields=kind'],
    ['drive', 'Drive', '/drive/v3/files?pageSize=1&fields=kind'],
    ['mensajeria', 'Telegram (bot)', '/getMe'],
  ] as const)(
    'alta en PC → actualizar → probar solo %s → baja cancelada',
    async (c, label, ruta) => {
      const e = caso();
      const guia = await e.abrir(label);
      const f = await e.conectar(c);
      const v = await e.paso(boton(guia, 'Ya lo he hecho'));
      const pr = boton(v, 'Probar lectura');
      expect((await e.paso(pr, false)).buttons).toEqual([]);
      await e.paso(`${pr}:extra`);
      await e.paso(pr.replace(`:${c}:`, ':inventada:'));
      await e.paso(boton(v, 'Cómo reconectar'));
      expect(e.fetchFn).not.toHaveBeenCalled();
      expect(e.vault.get).not.toHaveBeenCalled();
      const r = await e.paso(pr);
      expect(r.text).toMatch(/comprobada|reconocido el bot/);
      expect(JSON.stringify(r)).not.toMatch(/PRIVADO|@|abcdefghijkl/);
      expect(e.peticiones).toHaveLength(1);
      expect(e.peticiones[0]?.startsWith('GET ')).toBe(true);
      expect(e.peticiones[0]?.endsWith(ruta)).toBe(true);
      const confirmacion = await e.paso(boton(v, 'Desconectar…'));
      if (f.vinculada) expect(confirmacion.text).toContain('pa google desconectar');
      await e.paso(boton(confirmacion, 'Cancelar'));
      expect(e.registro.ver(f.id)?.estado).toBe('conectada');
      await e.paso(boton(confirmacion, 'Quitar ficha'));
      expect(e.registro.ver(f.id)?.estado).toBe('revocada');
      await e.paso(pr);
      expect(e.peticiones).toHaveLength(1);
    },
  );

  it('el callback del daemon deja navegar y probar al dueño, no a otra persona', async () => {
    const e = caso();
    vi.stubGlobal('fetch', e.fetchFn);
    await e.conectar('github');
    const onPress = crearBotonConexiones(
      e.registro,
      (p) => p.channel === 'telegram' && p.userId === '7' && p.chatId === '7',
    );
    const paso = (data: string, userId = '7') =>
      onPress({ channel: 'telegram', chatId: '7', userId, data });
    const seleccion = await paso(boton(await e.paso(), 'Conectar una app'));
    const vista = await paso(boton(seleccion, 'GitHub'));
    const prueba = boton(vista, 'Probar lectura');
    expect((await paso(prueba, '8')).buttons).toEqual([]);
    expect(e.fetchFn).not.toHaveBeenCalled();
    const resultado = await paso(prueba);
    expect(resultado.text).toContain('Lectura de PR comprobada');
    expect(JSON.stringify(resultado)).not.toContain(PRIVADO);
    expect(e.fetchFn).toHaveBeenCalledTimes(1);
  });

  it('una baja en el PC invalida el botón de Google del daemon antes de abrir la bóveda', async () => {
    const e = caso();
    let fichas: Ficha[] = [];
    const persistencia = {
      cargar: () => structuredClone(fichas),
      guardar: (fs: readonly Ficha[]) => {
        fichas = structuredClone([...fs]);
      },
    };
    const pc = new RegistroConexiones({ tokens: e.vault, persistencia });
    const f = await pc.confirmarVinculada(pc.crear('gmail', 'Cuenta').id);
    const registro = new RegistroConexiones({ tokens: e.vault, persistencia });
    const paso = (data: string) =>
      atenderConexiones({
        owner: true,
        data,
        registro,
        prueba: { env: FLAGS, googleVault: e.vault, fetch: e.fetchFn },
      });
    const prueba = boton(await paso('cx:app:gmail'), 'Probar lectura');
    await pc.revocar(f.id);
    e.vault.get.mockClear();
    const resultado = await paso(prueba);
    expect(resultado.text).not.toContain('Lectura comprobada');
    expect(e.vault.get).not.toHaveBeenCalled();
    expect(e.fetchFn).not.toHaveBeenCalled();
    expect(fichas[0]?.estado).toBe('revocada');
    expect((await paso('cx:app:gmail')).text).toContain('Sin ficha local');
  });

  it('no lee la otra cuenta ni agrega repositorios al cambiar de ficha', async () => {
    const e = caso();
    const primera = await e.conectar('github');
    const segunda = await e.registro.confirmar(e.registro.crear('github', 'Otra').id, {
      alcances: ['leer'],
      recursos: ['grupo/tres'],
      token: PRIVADO,
    });
    const a = await e.abrir('GitHub');
    expect(a.text).toContain(primera.id);
    const otra = a.buttons.find((b) => b.action.endsWith(segunda.id));
    if (!otra) throw new Error('No aparece la segunda ficha');
    const b = await e.paso(otra.action);
    expect(b.text).toContain(segunda.id);
    expect(e.fetchFn).not.toHaveBeenCalled();
    await e.paso(boton(b, 'Probar lectura'));
    expect(e.peticiones).toEqual(['GET /repos/grupo/tres/pulls?state=open&per_page=1']);
  });

  it('un botón inventado o ya utilizado no inicia una lectura', async () => {
    const e = caso();
    const f = await e.conectar('github');
    const original = boton(await e.abrir('GitHub'), 'Probar lectura');
    expect(original).not.toContain(f.id);
    for (const cb of [`cx:pr:github:${f.id}`, original.replace('github', 'gmail')]) {
      expect((await e.paso(cb)).text).toContain('ya no es válido');
    }
    expect(e.fetchFn).not.toHaveBeenCalled();
    expect((await e.paso(original)).text).toContain('comprobada');
    expect((await e.paso(original)).text).toContain('ya no es válido');
    expect(e.fetchFn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(e.registro.usos())).not.toContain(original.split(':').at(-1));
  });

  it.each(['caducidad', 'nueva cuenta de Google', 'flag desactivado'] as const)(
    'sin red al cambiar: %s. Un botón nuevo funciona sin volver a iniciar sesión',
    async (modo) => {
      const reloj = vi.spyOn(Date, 'now').mockReturnValue(50_000);
      const env = { ...FLAGS };
      let cambio = '1';
      try {
        const e = caso({ env, revision: () => cambio });
        await e.conectar('gmail');
        const pr = boton(await e.abrir('Gmail'), 'Probar lectura');
        if (modo === 'caducidad') reloj.mockReturnValue(170_000);
        if (modo === 'nueva cuenta de Google') {
          cambio = '2';
          e.claves.set(GOOGLE_KEYS.refreshToken, 'otra-cuenta');
        }
        if (modo === 'flag desactivado') env.PA_CONECTORES_OAUTH = '0';
        const r = await e.paso(pr);
        expect(r.text).toContain('Vuelve a abrir la ficha');
        expect(e.fetchFn).not.toHaveBeenCalled();
        expect(e.vault.get).not.toHaveBeenCalled();
        env.PA_CONECTORES_OAUTH = '1';
        const nuevo = boton(await e.paso(boton(r, 'Volver')), 'Probar lectura');
        expect(nuevo).not.toBe(pr);
        expect((await e.paso(nuevo)).text).toContain('Lectura comprobada');
        expect(e.peticiones).toHaveLength(1);
      } finally {
        reloj.mockRestore();
      }
    },
  );

  it('no envía la consulta de datos si se revoca al obtener el token', async () => {
    const e = caso();
    const f = await e.conectar('gmail');
    const pr = boton(await e.abrir('Gmail'), 'Probar lectura');
    e.fetchFn.mockImplementationOnce(async () => {
      await e.registro.revocar(f.id);
      return Response.json({ access_token: PRIVADO, expires_in: 3600 });
    });
    expect((await e.paso(pr)).text).not.toContain('comprobada');
    expect(e.fetchFn).toHaveBeenCalledTimes(1);
    expect(e.peticiones).toHaveLength(0);
  });

  it('Gmail por IMAP solo pide una cabecera y nunca publica el resultado', async () => {
    const buscarCorreo = vi.fn(async () => []);
    const e = caso({ buscarCorreo });
    await e.conectar('gmail', true);
    const r = await e.paso(boton(await e.abrir('Gmail'), 'Probar lectura'));
    expect(buscarCorreo).toHaveBeenCalledWith(expect.anything(), {}, 1, expect.any(Number), true);
    expect(r.text).toContain('IMAP comprobada');
    expect(JSON.stringify(r)).not.toMatch(/cuenta@|PRIVADO/);
    expect(e.fetchFn).not.toHaveBeenCalled();
  });

  it('el callback real respeta el dueño; no hay red con interruptor apagado ni sin permiso', async () => {
    const e = caso({ env: {} });
    const f = await e.conectar('gmail');
    const data = `cx:pr:gmail:${f.id}`;
    await e.paso(data);
    expect(e.vault.get).not.toHaveBeenCalled();
    const onPress = crearBotonConexiones(e.registro, (p) => p.userId === p.chatId);
    expect(
      (await onPress({ channel: 'telegram', chatId: '7', userId: '8', data })).buttons,
    ).toEqual([]);
    expect(e.fetchFn).not.toHaveBeenCalled();
    const sinPermiso = caso();
    sinPermiso.claves.set(GOOGLE_KEYS.scopes, '');
    await sinPermiso.conectar('gmail');
    const r = await sinPermiso.paso(boton(await sinPermiso.abrir('Gmail'), 'Probar lectura'));
    expect(r.text).toContain('Falta el permiso');
    expect(sinPermiso.fetchFn).not.toHaveBeenCalled();
    expect(sinPermiso.vault.set).not.toHaveBeenCalled();
  });

  it.each([401, 403, 429, 500, 200])(
    'GitHub no muestra éxito ni el error privado con respuesta inválida %i',
    async (status) => {
      const e = caso({ fetch: async () => new Response(PRIVADO, { status }) });
      await e.conectar('github');
      const r = await e.paso(boton(await e.abrir('GitHub'), 'Probar lectura'));
      expect(r.text).not.toMatch(/comprobada|PRIVADO/);
      const historial = await e.paso('cx:hs');
      expect(historial.text).toContain('prueba solicitada');
      expect(historial.text).not.toContain('hecho');
    },
  );

  it('doble pulsación y revocación en vuelo: una petición, ningún éxito tardío', async () => {
    const respuesta = Promise.withResolvers<Response>();
    const fetchFn = vi.fn(() => respuesta.promise);
    const e = caso({ fetch: fetchFn });
    const f = await e.conectar('github');
    const data = boton(await e.abrir('GitHub'), 'Probar lectura');
    const primero = e.paso(data);
    expect((await e.paso(data)).text).toContain('en curso');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await e.registro.revocar(f.id);
    respuesta.resolve(Response.json([]));
    expect((await primero).text).not.toContain('comprobada');
  });
});
