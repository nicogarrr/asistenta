import { describe, expect, it } from 'vitest';
import { comandoConexiones } from '../src/conexiones/comando.js';
import { conectarMensajeria } from '../src/conexiones/conectar.js';
import { diagnosticarConexiones } from '../src/conexiones/diagnostico.js';
import { ConexionDenegada, RegistroConexiones, type TokenStore } from '../src/conexiones/ficha.js';
import {
  fuenteTelegramMensajeria,
  leerMensajeria,
  probarBotTelegram,
} from '../src/conexiones/mensajeria.js';
import { createConexionesLeerTool } from '../src/tools/conexiones-leer.js';

const ON = { PA_CONECTORES_REALES: '1' };
const TOKEN = '123456789:AAEtoken-de-prueba-no-real-1234567890';

function registro() {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => mapa.get(k),
    set: async (k, v) => {
      mapa.set(k, v);
    },
    delete: async (k) => mapa.delete(k),
  };
  let n = 0;
  const reg = new RegistroConexiones({ tokens, now: () => 1_000_000, newId: () => `c${++n}` });
  return { reg, mapa };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const fetchBot = (urls: string[]) =>
  (async (url: string) => {
    urls.push(String(url));
    if (String(url).includes('/getMe')) {
      return json({ ok: true, result: { username: 'asistenta_meta_bot', first_name: 'Meta' } });
    }
    return json({
      ok: true,
      result: [
        {
          update_id: 7,
          message: {
            date: 1_765_000_000,
            text: 'TEXTO-SECRETO-DEL-MENSAJE',
            chat: { title: 'Grupo factura', type: 'group' },
            from: { first_name: 'Ana' },
          },
        },
        {
          update_id: 8,
          message: {
            date: 1_765_000_100,
            text: 'otro secreto',
            chat: { first_name: 'Luis', type: 'private' },
          },
        },
        { update_id: 9, my_chat_member: { chat: { title: 'Sin mensaje' } } },
      ],
    });
  }) as unknown as typeof fetch;

describe('mensajería Telegram dedicada tras PA_CONECTORES_REALES', () => {
  it('con el flag apagado, conectar se niega antes de pedir token y sin red', async () => {
    const { reg, mapa } = registro();
    let red = 0;
    let pedido = 0;
    await expect(
      conectarMensajeria({
        registro: reg,
        env: {},
        leerToken: async () => {
          pedido++;
          return TOKEN;
        },
        confirmar: async () => true,
        decir: () => {},
        fetch: (async () => {
          red++;
          return json({});
        }) as unknown as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(ConexionDenegada);
    expect(pedido).toBe(0);
    expect(red).toBe(0);
    expect(reg.listar()).toEqual([]);
    expect(mapa.size).toBe(0);
  });

  it('conectar prueba getMe, pide sí y guarda la ficha; sin sí no guarda nada', async () => {
    const { reg, mapa } = registro();
    const urls: string[] = [];
    const base = {
      registro: reg,
      env: ON,
      leerToken: async () => TOKEN,
      decir: () => {},
      fetch: fetchBot(urls),
    };
    const cancelada = await conectarMensajeria({ ...base, confirmar: async () => false });
    expect(cancelada).toEqual({ conectada: false, motivo: 'cancelada' });
    expect(reg.listar()).toEqual([]);
    expect(mapa.size).toBe(0);

    const r = await conectarMensajeria({ ...base, confirmar: async () => true });
    expect(r.conectada).toBe(true);
    if (r.conectada) {
      expect(r.ficha).toMatchObject({
        conector: 'mensajeria',
        cuenta: '@asistenta_meta_bot',
        estado: 'conectada',
        alcances: ['leer'],
      });
    }
    expect(urls.every((u) => u.startsWith('https://api.telegram.org/bot'))).toBe(true);
    expect(JSON.stringify(reg.listar())).not.toContain(TOKEN);
  });

  it('la fuente lee metadatos con getUpdates sin offset y nunca el texto', async () => {
    const { reg } = registro();
    const f = reg.crear('mensajeria', '@asistenta_meta_bot');
    await reg.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
    const urls: string[] = [];
    const mensajes = await leerMensajeria(reg, f.id, {
      env: ON,
      fuente: fuenteTelegramMensajeria(fetchBot(urls)),
    });
    expect(mensajes).toEqual([
      {
        canal: 'telegram',
        chat: 'Grupo factura',
        fecha: new Date(1_765_000_000_000).toISOString(),
      },
      { canal: 'telegram', chat: 'Luis', fecha: new Date(1_765_000_100_000).toISOString() },
    ]);
    expect(JSON.stringify(mensajes)).not.toContain('SECRETO');
    const url = new URL(urls[0] ?? '');
    expect(url.pathname.endsWith('/getUpdates')).toBe(true);
    expect(url.searchParams.has('offset')).toBe(false);
    expect(url.searchParams.get('timeout')).toBe('0');
  });

  it('409 (bot en uso) y token con mal formato fallan sin filtrar el token', async () => {
    const conflicto = (async () => json({ ok: false }, 409)) as unknown as typeof fetch;
    await expect(probarBotTelegram(TOKEN, conflicto)).rejects.toThrow(/bot dedicado/);
    await expect(probarBotTelegram(TOKEN, conflicto)).rejects.not.toThrow(TOKEN);
    let red = 0;
    await expect(
      probarBotTelegram('no-es-un-token', (async () => {
        red++;
        return json({});
      }) as unknown as typeof fetch),
    ).rejects.toBeInstanceOf(ConexionDenegada);
    expect(red).toBe(0);
  });

  it('la herramienta conexiones_leer busca en mensajería con la fuente real por defecto', async () => {
    const { reg } = registro();
    const f = reg.crear('mensajeria', '@asistenta_meta_bot');
    await reg.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
    const urls: string[] = [];
    const tool = createConexionesLeerTool({ registro: reg, env: ON, fetchFn: fetchBot(urls) });
    const r = await tool.execute('t1', { accion: 'buscar', consulta: 'factura' });
    const texto = JSON.stringify(r);
    expect(texto).toContain('Grupo factura');
    expect(texto).not.toContain('TEXTO-SECRETO');
    expect(texto).not.toContain(TOKEN);
    expect(urls.some((u) => u.includes('/getUpdates'))).toBe(true);
  });

  it('comando y diagnóstico apuntan al comando real de conexión', async () => {
    const { reg } = registro();
    const salida: string[] = [];
    const codigo = await comandoConexiones(['conectar', 'mensajeria', '--si'], {
      registro: reg,
      env: ON,
      leerToken: async () => TOKEN,
      preguntar: null,
      out: (t) => salida.push(t),
      err: (t) => salida.push(t),
      fetch: fetchBot([]),
    });
    expect(codigo).toBe(0);
    expect(reg.listar()[0]).toMatchObject({ conector: 'mensajeria', estado: 'conectada' });
    expect(salida.join('')).not.toContain(TOKEN);

    const { reg: vacio } = registro();
    const diag = diagnosticarConexiones(vacio, ON).find((d) => d.conector === 'mensajeria');
    expect(diag?.paso).toContain('pa conexiones conectar mensajeria');
  });
});
