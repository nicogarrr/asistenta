import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { comandoConexiones } from '../src/conexiones/comando.js';
import { diagnosticarConexiones } from '../src/conexiones/diagnostico.js';
import { RegistroConexiones, type TokenStore } from '../src/conexiones/ficha.js';
import { fichaValida } from '../src/conexiones/persistencia.js';
import { createConexionesLeerTool } from '../src/tools/conexiones-leer.js';
import { renderPage } from '../src/webui/page.js';

/**
 * Frente D: ciclo completo conectar → diagnóstico → uso → error → desconectar
 * con mocks (sin cuentas ni red), más el panel a 390px y el primer uso
 * Capacitor. Antes, el consentimiento OAuth no creaba ficha: el diagnóstico
 * decía «sin conectar» y calendario/Drive por ficha eran inalcanzables.
 */
const AHORA = Date.parse('2026-12-13T01:30:00Z');
const FLAGS = { PA_CONECTORES_OAUTH: '1', PA_CONECTORES_REALES: '1' };

function setup() {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => mapa.get(k),
    set: async (k, v) => {
      mapa.set(k, v);
    },
    delete: async (k) => mapa.delete(k),
  };
  let n = 0;
  const registro = new RegistroConexiones({ tokens, newId: () => `d${++n}`, now: () => AHORA });
  const google = new Map<string, string>([
    ['google:clientId', 'cliente-de-prueba'],
    ['google:clientSecret', 'secreto-cliente'],
    ['google:refreshToken', 'refresh-de-prueba'],
    ['google:scopes', 'https://www.googleapis.com/auth/calendar.readonly'],
  ]);
  const vault = {
    get: async (k: string) => google.get(k),
    set: async (k: string, v: string) => {
      google.set(k, v);
    },
    delete: async (k: string) => google.delete(k),
  };
  const out: string[] = [];
  const err: string[] = [];
  const cli = (args: string[], env: Record<string, string | undefined> = FLAGS) =>
    comandoConexiones(args, {
      registro,
      leerToken: async () => '',
      preguntar: null,
      out: (t) => void out.push(t),
      err: (t) => void err.push(t),
      env: env as NodeJS.ProcessEnv,
      vault,
      flujoOAuth: async (scopes: string[]) => ({
        url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1',
        done: Promise.resolve({ scopes }),
      }),
    });
  return { registro, mapa, google, vault, out, err, cli };
}

describe('frente D: ciclo OAuth completo con mocks', () => {
  it('conectar crea ficha vinculada sin duplicar token; diagnóstico verde; uso lee; 401 caduca; desconectar corta', async () => {
    const e = setup();
    expect(await e.cli(['oauth', 'conectar', 'calendario'])).toBe(0);
    const ficha = e.registro.listar().find((f) => f.conector === 'calendario');
    expect(ficha).toMatchObject({ estado: 'conectada', vinculada: 'google_oauth' });
    // Sin token propio en el registro de conexiones.
    expect([...e.mapa.keys()]).toEqual([]);
    // Reconectar no duplica la ficha vinculada.
    expect(await e.cli(['oauth', 'conectar', 'calendario'])).toBe(0);
    expect(e.registro.listar().filter((f) => f.conector === 'calendario')).toHaveLength(1);

    const diag = diagnosticarConexiones(e.registro, FLAGS);
    expect(diag.find((d) => d.conector === 'calendario')).toMatchObject({
      semaforo: 'conectado',
      paso: null,
    });
    // CLI diagnostico: mismo semáforo, sin secretos.
    e.out.length = 0;
    expect(await e.cli(['diagnostico'])).toBe(0);
    expect(e.out.join('')).toContain('Diagnóstico de cuentas');
    expect(e.out.join('')).not.toContain('refresh-de-prueba');

    // Uso: la herramienta resuelve el access token desde la bóveda Google.
    let calendarioStatus = 200;
    const llamadas: string[] = [];
    const fetchFn = (async (url: string) => {
      llamadas.push(String(url));
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return new Response(
          JSON.stringify({ access_token: 'access-de-prueba', expires_in: 3600 }),
          {
            status: 200,
          },
        );
      }
      if (calendarioStatus !== 200) return new Response('{}', { status: calendarioStatus });
      return new Response(
        JSON.stringify({
          items: [
            {
              summary: 'Dentista',
              start: { dateTime: '2026-12-14T10:00:00+01:00' },
              end: { dateTime: '2026-12-14T11:00:00+01:00' },
            },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const tool = createConexionesLeerTool({
      registro: e.registro,
      fetchFn,
      now: () => AHORA,
      env: FLAGS,
      googleVault: e.vault,
    });
    const texto = async (args: Record<string, unknown>) => {
      const r = await tool.execute('t', args as never);
      return (r.content[0] as { text: string }).text;
    };
    const id = ficha?.id as string;
    expect(await texto({ accion: 'calendario', ficha: id })).toContain('Dentista');
    expect(llamadas.some((u) => u.includes('calendar/v3'))).toBe(true);

    // Error: 401 del proveedor caduca la ficha y el diagnóstico pide reconsentir.
    calendarioStatus = 401;
    const tool2 = createConexionesLeerTool({
      registro: e.registro,
      fetchFn,
      now: () => AHORA,
      env: FLAGS,
      googleVault: e.vault,
    });
    const r2 = await tool2.execute('t', { accion: 'calendario', ficha: id } as never);
    expect((r2.content[0] as { text: string }).text).not.toContain('access-de-prueba');
    expect(e.registro.ver(id)?.estado).toBe('caducada');
    const diag2 = diagnosticarConexiones(e.registro, FLAGS);
    expect(diag2.find((d) => d.conector === 'calendario')?.paso).toContain('Reconéctala');

    // Desconectar por CLI con confirmación explícita; después no sale llamada.
    expect(await e.cli(['desconectar', id])).toBe(1); // sin terminal ni --si
    expect(e.registro.ver(id)?.estado).toBe('caducada');
    e.out.length = 0;
    expect(await e.cli(['desconectar', id, '--si'])).toBe(0);
    expect(e.out.join('')).toContain('pa google desconectar');
    expect(e.registro.ver(id)?.estado).toBe('revocada');
    const antes = llamadas.length;
    expect(await texto({ accion: 'calendario', ficha: id })).toContain('revocada');
    expect(llamadas.length).toBe(antes);
    // Id inexistente: error claro, código 2.
    expect(await e.cli(['desconectar', 'nope', '--si'])).toBe(2);
  });

  it('flag OAuth apagado: la ficha vinculada no lee y no caduca', async () => {
    const e = setup();
    await e.cli(['oauth', 'conectar', 'drive']);
    const ficha = e.registro.listar().find((f) => f.conector === 'drive');
    const fetchFn = (async () => {
      throw new Error('no debe salir red');
    }) as unknown as typeof fetch;
    const tool = createConexionesLeerTool({
      registro: e.registro,
      fetchFn,
      now: () => AHORA,
      env: { PA_CONECTORES_REALES: '1' },
      googleVault: e.vault,
    });
    const r = await tool.execute('t', { accion: 'buscar', consulta: 'factura' } as never);
    expect((r.content[0] as { text: string }).text).toContain('drive: error');
    expect(e.registro.ver(ficha?.id as string)?.estado).toBe('conectada');
  });

  it('diagnóstico veraz: Drive pide los dos flags; revocada no finge verde y mensajería ya tiene fuente', async () => {
    const e = setup();
    await e.cli(['oauth', 'conectar', 'drive']);
    const soloOauth = diagnosticarConexiones(e.registro, { PA_CONECTORES_OAUTH: '1' });
    expect(soloOauth.find((d) => d.conector === 'drive')).toMatchObject({
      semaforo: 'falta_flag',
    });
    expect(soloOauth.find((d) => d.conector === 'drive')?.paso).toContain('PA_CONECTORES_REALES=1');
    const mensajeria = diagnosticarConexiones(e.registro, FLAGS).find(
      (d) => d.conector === 'mensajeria',
    );
    // La fuente (bot dedicado) ya va inyectada: lista para conectar en un paso.
    expect(mensajeria?.semaforo).toBe('listo');
    expect(mensajeria?.paso).toContain('pa conexiones conectar mensajeria');
    // Declarando que no hay fuente, sigue sin fingir verde.
    const sinFuente = diagnosticarConexiones(e.registro, FLAGS, { fuenteMensajeria: false }).find(
      (d) => d.conector === 'mensajeria',
    );
    expect(sinFuente?.semaforo).toBe('revisar');
    // Revocada: se declara, no vuelve a «sin conectar» a secas.
    const gh = e.registro.crear('github', 'GitHub');
    await e.registro.confirmar(gh.id, { alcances: ['leer'], recursos: ['a/b'], token: 'x' });
    await e.registro.revocar(gh.id);
    const diagGh = diagnosticarConexiones(e.registro, FLAGS).find((d) => d.conector === 'github');
    expect(diagGh?.estado).toContain('revocada por ti');
    expect(diagGh?.paso).toContain('Vuelve a conectarla');
  });

  it('persistencia: vinculada solo sobrevive en conectores Google', () => {
    const base = {
      id: 'd1',
      cuenta: 'Google (OAuth solo lectura)',
      estado: 'conectada',
      alcances: ['leer'],
      recursos: [],
      conectadaEn: 1,
      ultimoUso: null,
      revocadaEn: null,
      tokenSinBorrar: false,
      vinculada: 'google_oauth',
    };
    expect(fichaValida({ ...base, conector: 'calendario' })?.vinculada).toBe('google_oauth');
    expect(fichaValida({ ...base, conector: 'github' })?.vinculada).toBeUndefined();
    expect(fichaValida({ ...base, conector: 'mensajeria' })?.vinculada).toBeUndefined();
  });
});

describe('frente D: panel a 390px y primer uso Capacitor', () => {
  it('aprobaciones: una columna sin desbordar, botones táctiles 44px y texto que envuelve', () => {
    const html = renderPage();
    expect(html).toContain('minmax(min(11.5rem, 100%), 1fr)');
    expect(html).toContain(
      '.aprobacion .botones button { padding: 8px 12px; font-size: 14px; min-height: 44px; }',
    );
    expect(html).toContain('white-space: normal; overflow-wrap: anywhere');
    expect(html).not.toContain('.aprobacion .botones button { white-space: nowrap; }');
    // Guía/push: botones que envuelven y no desbordan a 390px.
    expect(html).toContain('.guia button { max-width: 100%');
    expect(html).toContain('flex-wrap: wrap; }');
  });

  it('Capacitor: Enter entra, sin autocapitalizar, token nunca guardado', () => {
    const www = readFileSync(join(process.cwd(), 'movil/www/index.html'), 'utf8');
    expect(www).toContain("ev.key === 'Enter'");
    expect(www).toContain('autocapitalize="none"');
    expect(www).toContain('enterkeyhint="go"');
    expect(www).toContain('localStorage.setItem(CLAVE_URL, base)');
    expect(www).not.toContain('setItem(CLAVE_TOKEN');
    expect(www).not.toMatch(/localStorage\.setItem\([^,]+,\s*token/);
  });
});
