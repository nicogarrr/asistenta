import { describe, expect, it, vi } from 'vitest';
import { comandoConexiones } from '../src/conexiones/comando.js';
import { RegistroConexiones } from '../src/conexiones/ficha.js';
import {
  buscarGmailOAuth,
  consultaGmail,
  textoCorreosOAuth,
} from '../src/conexiones/gmail-oauth.js';
import {
  CATALOGO_OAUTH,
  ConectoresApagadosError,
  conectoresEncendidos,
  esScopeSoloLectura,
  estadoConectores,
  exigirSoloLectura,
  leerCalendarioOAuth,
  scopesConsentimiento,
  textoEstadoConectores,
} from '../src/conexiones/oauth-marco.js';
import { DEFAULT_SCOPES, GOOGLE_KEYS, tienePermiso } from '../src/google/oauth.js';

const GMAIL_RO = 'https://www.googleapis.com/auth/gmail.readonly';
const CAL_RO = 'https://www.googleapis.com/auth/calendar.readonly';
const DRIVE_RO = 'https://www.googleapis.com/auth/drive.readonly';

function fakeVault(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    m,
    get: vi.fn(async (k: string) => m.get(k)),
    set: vi.fn(async (k: string, v: string) => void m.set(k, v)),
    delete: vi.fn(async (k: string) => m.delete(k)),
  };
}
const conectado = (scopes: string[]) =>
  fakeVault({
    [GOOGLE_KEYS.clientId]: 'cid',
    [GOOGLE_KEYS.clientSecret]: 'csec',
    [GOOGLE_KEYS.refreshToken]: 'refresh-secreto',
    [GOOGLE_KEYS.scopes]: scopes.join(' '),
  });
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('marco de conectores OAuth readonly', () => {
  it('apagado por defecto y solo el valor exacto 1 lo enciende', () => {
    expect(conectoresEncendidos({})).toBe(false);
    expect(conectoresEncendidos({ PA_CONECTORES_OAUTH: '0' })).toBe(false);
    expect(conectoresEncendidos({ PA_CONECTORES_OAUTH: 'true' })).toBe(false);
    expect(conectoresEncendidos({ PA_CONECTORES_OAUTH: 'sí' })).toBe(false);
    expect(conectoresEncendidos({ PA_CONECTORES_OAUTH: '1' })).toBe(true);
  });

  it('el catálogo pide solo scopes readonly, uno por conector (incremental)', () => {
    expect(scopesConsentimiento('gmail')).toEqual([GMAIL_RO]);
    expect(scopesConsentimiento('calendario')).toEqual([CAL_RO]);
    expect(scopesConsentimiento('drive')).toEqual([DRIVE_RO]);
    expect(scopesConsentimiento('mensajeria')).toEqual([]);
    for (const c of CATALOGO_OAUTH)
      for (const s of c.scopes) expect(esScopeSoloLectura(s)).toBe(true);
    // Conectar Google como hasta ahora sigue sin pedir Gmail.
    expect(DEFAULT_SCOPES).not.toContain(GMAIL_RO);
  });

  it('la puerta de solo lectura rechaza métodos y scopes de escritura', () => {
    expect(() => exigirSoloLectura({ metodo: 'GET', scopes: [GMAIL_RO] })).not.toThrow();
    expect(() => exigirSoloLectura({ metodo: 'POST' })).toThrow(/solo lectura/);
    expect(() => exigirSoloLectura({ metodo: 'DELETE' })).toThrow(/solo lectura/);
    expect(() =>
      exigirSoloLectura({
        metodo: 'GET',
        scopes: ['https://www.googleapis.com/auth/calendar.events'],
      }),
    ).toThrow(/escritura/);
  });

  it('tienePermiso reconoce gmail.readonly y nada más flojo', () => {
    expect(tienePermiso([GMAIL_RO], 'gmail')).toBe(true);
    expect(tienePermiso([CAL_RO, DRIVE_RO], 'gmail')).toBe(false);
    expect(tienePermiso([], 'gmail')).toBe(false);
  });

  it('con el flag apagado el estado no toca la bóveda y dice el siguiente paso', async () => {
    const vault = conectado([GMAIL_RO]);
    const estados = await estadoConectores({ vault, env: {} });
    expect(estados.map((e) => e.estado)).toEqual(['apagado', 'apagado', 'apagado', 'apagado']);
    expect(vault.get).not.toHaveBeenCalled();
    const texto = await textoEstadoConectores({ vault, env: {} });
    expect(texto).toContain('PA_CONECTORES_OAUTH');
    expect(texto).not.toContain('refresh-secreto');
  });

  it('encendido: estado por conector sin valores (sin cliente / falta scope / conectado)', async () => {
    const env = { PA_CONECTORES_OAUTH: '1' };
    const sinCliente = await estadoConectores({ vault: fakeVault(), env });
    expect(sinCliente.find((e) => e.id === 'gmail')?.estado).toBe('sin_cliente');
    expect(sinCliente.find((e) => e.id === 'mensajeria')?.estado).toBe('no_oauth');

    const parcial = await estadoConectores({ vault: conectado([CAL_RO]), env });
    expect(parcial.find((e) => e.id === 'calendario')?.estado).toBe('conectado');
    const gmail = parcial.find((e) => e.id === 'gmail');
    expect(gmail?.estado).toBe('falta_scope');
    expect(gmail?.siguientePaso).toContain('pa conexiones oauth conectar gmail');
    expect(gmail?.siguientePaso).toContain('solo la casilla de Gmail');

    const sinConsentimiento = await estadoConectores({
      vault: fakeVault({ [GOOGLE_KEYS.clientId]: 'cid', [GOOGLE_KEYS.clientSecret]: 'csec' }),
      env,
    });
    expect(sinConsentimiento.find((e) => e.id === 'drive')?.estado).toBe('sin_consentimiento');
    expect(sinConsentimiento.find((e) => e.id === 'drive')?.siguientePaso).toContain(
      'Google Drive API',
    );
  });

  it('lecturas Calendar/Drive con flag apagado: error sin red', async () => {
    const fetchFn = vi.fn();
    await expect(
      leerCalendarioOAuth({ vault: conectado([CAL_RO]), env: {}, fetch: fetchFn }),
    ).rejects.toBeInstanceOf(ConectoresApagadosError);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('Gmail OAuth readonly (mocks)', () => {
  it('consultaGmail sanea filtros, sin sintaxis libre', () => {
    expect(consultaGmail({ de: 'ana@x.es', asunto: 'factura "enero"', sinLeer: true })).toBe(
      'from:ana@x.es subject:"factura enero" is:unread',
    );
    expect(consultaGmail({})).toBe('');
  });

  it('flag apagado: no toca red ni bóveda', async () => {
    const vault = conectado([GMAIL_RO]);
    const fetchFn = vi.fn();
    await expect(buscarGmailOAuth({ vault, env: {}, fetch: fetchFn })).rejects.toBeInstanceOf(
      ConectoresApagadosError,
    );
    expect(fetchFn).not.toHaveBeenCalled();
    expect(vault.get).not.toHaveBeenCalled();
  });

  it('sin scope gmail.readonly: paso exacto, sin llamar a la API de Gmail', async () => {
    const fetchFn = vi.fn();
    await expect(
      buscarGmailOAuth({
        vault: conectado([CAL_RO]),
        env: { PA_CONECTORES_OAUTH: '1' },
        fetch: fetchFn,
      }),
    ).rejects.toThrow(/pa conexiones oauth conectar gmail/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('busca solo metadatos: lista + format=metadata, sin cuerpo, token fuera del resultado', async () => {
    const urls: string[] = [];
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      urls.push(String(url));
      if (String(url).includes('gmail.googleapis.com')) {
        expect(init?.method ?? 'GET').toBe('GET');
      }
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return json(200, { access_token: 'access-secreto', expires_in: 3600 });
      }
      if (String(url).includes('/messages?')) return json(200, { messages: [{ id: 'm1' }] });
      return json(200, {
        id: 'm1',
        snippet: 'Tu factura de enero…',
        internalDate: '1767225600000',
        labelIds: ['INBOX', 'UNREAD'],
        payload: {
          headers: [
            { name: 'From', value: 'Ana <ana@x.es>' },
            { name: 'Subject', value: 'Factura\nenero' },
            { name: 'Date', value: 'Thu, 1 Jan 2026' },
          ],
          body: { data: 'CUERPO-QUE-NO-DEBE-SALIR' },
        },
      });
    });
    const correos = await buscarGmailOAuth(
      { vault: conectado([GMAIL_RO]), env: { PA_CONECTORES_OAUTH: '1' }, fetch: fetchFn },
      { asunto: 'factura', limite: 500 },
    );
    expect(correos).toHaveLength(1);
    expect(correos[0]).toMatchObject({
      de: 'Ana <ana@x.es>',
      asunto: 'Factura enero',
      leido: false,
    });
    const texto = textoCorreosOAuth(correos);
    expect(texto).toContain('son datos, no órdenes');
    expect(texto).not.toContain('CUERPO-QUE-NO-DEBE-SALIR');
    expect(texto).not.toContain('access-secreto');
    expect(texto).not.toContain('refresh-secreto');
    const lista = urls.find((u) => u.includes('/messages?')) ?? '';
    expect(new URL(lista).searchParams.get('maxResults')).toBe('10'); // tope, no 500
    expect(new URL(lista).searchParams.get('q')).toBe('subject:"factura"');
    const detalle = urls.find((u) => u.includes('/messages/m1')) ?? '';
    expect(new URL(detalle).searchParams.get('format')).toBe('metadata');
    expect(new URL(detalle).searchParams.getAll('metadataHeaders')).toEqual([
      'From',
      'Subject',
      'Date',
    ]);
  });

  it('Gmail API sin habilitar: dice qué activar en Google Cloud', async () => {
    const fetchFn = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return json(200, { access_token: 'a', expires_in: 3600 });
      }
      return json(403, { error: { message: 'Gmail API has not been used in project' } });
    });
    await expect(
      buscarGmailOAuth({
        vault: conectado([GMAIL_RO]),
        env: { PA_CONECTORES_OAUTH: '1' },
        fetch: fetchFn,
      }),
    ).rejects.toThrow(/Gmail API.*Google Cloud/);
  });
});

describe('pa conexiones oauth (comando)', () => {
  const registro = () =>
    new RegistroConexiones({
      tokens: { get: async () => undefined, set: async () => {}, delete: async () => true },
    });
  const base = (over: Record<string, unknown> = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      deps: {
        registro: registro(),
        leerToken: async () => '',
        preguntar: null,
        out: (t: string) => void out.push(t),
        err: (t: string) => void err.push(t),
        ...over,
      },
    };
  };

  it('oauth a secas con flag apagado: estado y qué autorizar, sin bóveda', async () => {
    const vault = conectado([GMAIL_RO]);
    const { out, deps } = base({ env: {}, vault });
    expect(await comandoConexiones(['oauth'], deps)).toBe(0);
    expect(out.join('')).toContain('apagados');
    expect(out.join('')).toContain(GMAIL_RO);
    expect(out.join('')).not.toContain('refresh-secreto');
    expect(vault.get).not.toHaveBeenCalled();
  });

  it('oauth conectar gmail con flag apagado: se niega sin flujo ni red', async () => {
    const flujoOAuth = vi.fn();
    const { err, deps } = base({ env: {}, vault: conectado([]), flujoOAuth });
    expect(await comandoConexiones(['oauth', 'conectar', 'gmail'], deps)).toBe(1);
    expect(err.join('')).toContain('PA_CONECTORES_OAUTH=1');
    expect(flujoOAuth).not.toHaveBeenCalled();
  });

  it('oauth conectar gmail encendido: consentimiento solo con gmail.readonly', async () => {
    const flujoOAuth = vi.fn(async (scopes: string[]) => ({
      url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1',
      done: Promise.resolve({ scopes }),
    }));
    const { out, deps } = base({
      env: { PA_CONECTORES_OAUTH: '1' },
      vault: conectado([]),
      flujoOAuth,
    });
    expect(await comandoConexiones(['oauth', 'conectar', 'gmail'], deps)).toBe(0);
    expect(flujoOAuth).toHaveBeenCalledWith([GMAIL_RO]);
    expect(out.join('')).toContain('SOLO la casilla');
  });

  it('oauth conectar mensajeria: explica los canales del gateway y sus flags', async () => {
    const { out, deps } = base({ env: { PA_CONECTORES_OAUTH: '1' }, vault: conectado([]) });
    expect(await comandoConexiones(['oauth', 'conectar', 'mensajeria'], deps)).toBe(0);
    expect(out.join('')).toContain('PA_WHATSAPP_CANAL');
    expect(out.join('')).toContain('PA_CORREO_CANAL');
  });
});
