import { afterEach, describe, expect, it, vi } from 'vitest';
import { comandoConexiones } from '../src/conexiones/comando.js';
import { diagnosticarConexiones } from '../src/conexiones/diagnostico.js';
import { RegistroConexiones } from '../src/conexiones/ficha.js';
import { atenderConexiones, CB_CONECTAR_GITHUB, CB_REVOCAR } from '../src/conexiones/panel.js';
import { estadoConexiones } from '../src/conexiones/reales.js';
import { GOOGLE_KEYS, GOOGLE_SCOPES } from '../src/google/oauth.js';
import { createConexionesLeerTool } from '../src/tools/conexiones-leer.js';

const gmail = GOOGLE_SCOPES.gmailRead[0] as string;
const calendario = GOOGLE_SCOPES.calendar[0] as string;

function caso(flag: string | undefined, concedidos = [gmail]) {
  const env = { PA_CONECTORES_OAUTH: flag };
  const valores = new Map<string, string>([
    [GOOGLE_KEYS.clientId, 'cliente-ficticio'],
    [GOOGLE_KEYS.clientSecret, 'secreto-ficticio'],
    [GOOGLE_KEYS.refreshToken, 'refresh-ficticio'],
    [GOOGLE_KEYS.scopes, concedidos.join(' ')],
  ]);
  const vault = {
    get: vi.fn(async (k: string) => valores.get(k)),
    set: vi.fn(async () => {}),
    delete: vi.fn(async () => true),
  };
  let n = 0;
  const registro = new RegistroConexiones({ tokens: vault, newId: () => `c${++n}` });
  const vincular = () => registro.confirmarVinculada(registro.crear('gmail', 'Google').id);
  const fetchFn = vi.fn(async (url: string | URL | Request) =>
    Response.json(
      String(url).includes('/token')
        ? { access_token: 'access-ficticio', expires_in: 3600 }
        : { messages: [] },
    ),
  );
  const tool = createConexionesLeerTool({ registro, env, googleVault: vault, fetchFn });
  const consultar = async (accion: string) => {
    const r = await tool.execute('id', { accion } as never);
    return (r.content[0] as { text: string }).text;
  };
  const cli = async (...args: string[]) => {
    const mensajes: string[] = [];
    const mostrar = (t: string) => void mensajes.push(t);
    const codigo = await comandoConexiones(args, {
      registro,
      env,
      vault,
      fetch: fetchFn,
      preguntar: null,
      leerToken: async () => '',
      out: mostrar,
      err: mostrar,
      flujoOAuth: async () => ({
        url: 'https://example.test/consent',
        done: Promise.resolve({ scopes: concedidos }),
      }),
    });
    return { codigo, texto: mensajes.join('') };
  };
  const diagnostico = () =>
    diagnosticarConexiones(registro, env).find((d) => d.conector === 'gmail');
  const catalogo = () => estadoConexiones(registro, env).find((d) => d.conector === 'gmail');
  return { registro, vincular, cli, consultar, diagnostico, catalogo, fetchFn, vault };
}

afterEach(() => vi.unstubAllEnvs());

describe('Gmail OAuth: lo que ve el dueño coincide con la ruta de lectura', () => {
  it.each([undefined, '0', 'true', ' 1'])(
    'con ficha guardada pero OAuth=%s no promete acceso',
    async (flag) => {
      vi.stubEnv('PA_CONECTORES_OAUTH', flag);
      const c = caso(flag);
      const ficha = c.vincular();
      const panel = (data?: string) =>
        atenderConexiones({ owner: true, registro: c.registro, data });
      expect(await c.consultar('correo_oauth')).toContain('PA_CONECTORES_OAUTH=1');
      expect(c.diagnostico()).toMatchObject({
        semaforo: 'falta_flag',
        paso: expect.stringContaining('PA_CONECTORES_OAUTH=1'),
      });
      expect(c.catalogo()).toMatchObject({ estado: 'apagado', fichas: [{ puedeLeer: false }] });
      for (const vista of [
        (await c.cli()).texto,
        (await c.cli('diagnostico')).texto,
        (await panel()).text,
        (await panel(CB_CONECTAR_GITHUB)).text,
        await c.consultar('lista'),
        await c.consultar('catalogo'),
      ]) {
        expect(vista).toMatch(/gmail[^\n]*apagad/i);
        expect(vista).not.toMatch(/✓ Gmail|Gmail[^\n]*conectada ✓|ficticio|@/i);
      }
      expect(c.registro.ver(ficha.id)).toEqual(ficha);
      expect(c.vault.get).not.toHaveBeenCalled();
      expect(c.fetchFn).not.toHaveBeenCalled();
    },
  );

  it.each([{ scopes: [] }, { scopes: [calendario] }])(
    'sin el permiso solicitado no crea una ficha verde: %j',
    async ({ scopes }) => {
      const c = caso('1', scopes);
      const r = await c.cli('oauth', 'conectar', 'gmail');
      expect(r.codigo).toBe(1);
      expect(r.texto).toContain('pa conexiones oauth conectar gmail');
      expect(r.texto).not.toMatch(/Listo:|ficticio/);
      expect(c.registro.listar()).toHaveLength(0);
      expect(c.fetchFn).not.toHaveBeenCalled();
    },
  );

  it('el diagnóstico pasivo no decide si sigue vigente el permiso; el comando OAuth sí comprueba el local', async () => {
    const c = caso('1', [calendario]);
    const ficha = c.vincular();
    expect(c.diagnostico()).toMatchObject({
      semaforo: 'revisar',
      paso: expect.stringContaining('pa conexiones oauth'),
    });
    expect(await c.consultar('lista')).toContain('sin verificar');
    const catalogo = await c.consultar('catalogo');
    expect(catalogo).toContain('sin verificar');
    expect(catalogo).toContain('correo_oauth');
    expect(catalogo).not.toContain('contraseña de aplicación');
    expect(c.vault.get).not.toHaveBeenCalled();
    expect((await c.cli('oauth')).texto).toContain('pa conexiones oauth conectar gmail');
    expect(await c.consultar('correo_oauth')).toContain('pa conexiones oauth conectar gmail');
    c.registro.marcarCaducada(ficha.id);
    expect(c.diagnostico()?.paso).toContain('pa conexiones oauth conectar gmail');
    expect(c.diagnostico()?.paso).not.toContain('contraseña');
    expect(c.fetchFn).not.toHaveBeenCalled();
    const v = await atenderConexiones({
      owner: true,
      registro: c.registro,
      data: CB_REVOCAR + ficha.id,
    });
    expect(v.text).toContain('pa google desconectar');
    expect(v.text).not.toContain('Ya no puedo leerla');
    expect(c.registro.ver(ficha.id)?.estado).toBe('revocada');
    expect(c.diagnostico()?.semaforo).not.toBe('conectado');
  });

  it('un Gmail IMAP utilizable no queda tapado por una ficha OAuth apagada', async () => {
    const c = caso('0');
    c.vincular();
    const otra = c.registro.crear('gmail', 'IMAP');
    await c.registro.confirmar(otra.id, { alcances: ['leer'], token: 'ficticio' });
    expect(c.diagnostico()).toMatchObject({
      semaforo: 'conectado',
      estado: expect.stringContaining('IMAP'),
    });
    expect(c.catalogo()).toMatchObject({
      estado: 'conectada',
      fichas: [{ puedeLeer: false }, { puedeLeer: true }],
    });
  });

  it('con permiso explícito y activo conserva el alta y la lectura por API', async () => {
    const c = caso('1', [calendario, gmail]);
    const alta = await c.cli('oauth', 'conectar', 'gmail');
    expect(alta.codigo).toBe(0);
    expect(alta.texto).toContain('Permiso de lectura registrado');
    expect(alta.texto).not.toMatch(/ficticio|@/);
    expect(c.registro.listar()).toMatchObject([{ estado: 'conectada', vinculada: 'google_oauth' }]);
    expect((await c.cli('oauth')).texto).toMatch(/Gmail[^\n]*conectado/);
    expect(c.fetchFn).not.toHaveBeenCalled();
    expect(await c.consultar('correo_oauth')).toContain('No encuentro correos');
    expect(c.fetchFn).toHaveBeenCalledTimes(2);
    const baja = await c.cli('desconectar', 'c1', '--si');
    expect(baja.codigo).toBe(0);
    expect(baja.texto).toContain('permiso compartido de Google');
    expect(baja.texto).not.toMatch(/token local borrado|ficticio|@/);
    expect(c.vault.delete).not.toHaveBeenCalledWith(GOOGLE_KEYS.refreshToken);
  });
});
