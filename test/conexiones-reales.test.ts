import { describe, expect, it } from 'vitest';
import { ApprovalBroker } from '../src/approvals/broker.js';
import { escaparConsultaDrive, leerDrive, resumirArchivos } from '../src/conexiones/drive.js';
import {
  type Conector,
  ConexionDenegada,
  RegistroConexiones,
  type TokenStore,
} from '../src/conexiones/ficha.js';
import type { BuscarCorreo } from '../src/conexiones/gmail.js';
import { leerMensajeria, resumirMensajes } from '../src/conexiones/mensajeria.js';
import {
  buscarUnificado,
  CATALOGO,
  conectoresRealesActivos,
  estadoConexiones,
  PropuestasEscritura,
} from '../src/conexiones/reales.js';
import { createConexionesLeerTool } from '../src/tools/conexiones-leer.js';

const ON = { PA_CONECTORES_REALES: '1' };
const OFF = {};
const TOKEN = 'token-de-prueba-no-real';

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

async function conectar(reg: RegistroConexiones, conector: Conector, cuenta = 'yo@example.test') {
  const f = reg.crear(conector, cuenta);
  await reg.confirmar(f.id, { alcances: ['leer'], token: TOKEN });
  return f.id;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('flag PA_CONECTORES_REALES', () => {
  it('apagado por defecto y solo el 1 exacto enciende', () => {
    expect(conectoresRealesActivos(OFF)).toBe(false);
    expect(conectoresRealesActivos({ PA_CONECTORES_REALES: '0' })).toBe(false);
    expect(conectoresRealesActivos({ PA_CONECTORES_REALES: 'true' })).toBe(false);
    expect(conectoresRealesActivos({ PA_CONECTORES_REALES: ' 1' })).toBe(false);
    expect(conectoresRealesActivos(ON)).toBe(true);
  });

  it('con el flag apagado no se lee Drive ni mensajería, ni se busca, ni se propone', async () => {
    const { reg } = registro();
    const drive = await conectar(reg, 'drive');
    const mensajeria = await conectar(reg, 'mensajeria');
    let red = 0;
    const fetchFn = (async () => {
      red++;
      return json({});
    }) as typeof fetch;
    await expect(leerDrive(reg, drive, 'x', { fetch: fetchFn, env: OFF })).rejects.toBeInstanceOf(
      ConexionDenegada,
    );
    await expect(
      leerMensajeria(reg, mensajeria, { fuente: async () => [], env: OFF }),
    ).rejects.toBeInstanceOf(ConexionDenegada);
    await expect(buscarUnificado(reg, 'factura', { env: OFF, fetchFn })).rejects.toBeInstanceOf(
      ConexionDenegada,
    );
    const broker = new ApprovalBroker();
    expect(() =>
      new PropuestasEscritura(broker, { env: OFF }).proponer({
        tipo: 'enviar_correo',
        destino: 'a@example.test',
        resumen: 'hola',
      }),
    ).toThrow(ConexionDenegada);
    expect(red).toBe(0);
    expect(broker.size).toBe(0);
    expect(reg.usos()).toHaveLength(0);
  });
});

describe('catálogo y estado de conexión', () => {
  it('catálogo unificado correo/calendario/Drive/mensajería, todo solo lectura y con gasto exacto', () => {
    const categorias = CATALOGO.map((e) => e.categoria);
    for (const c of ['correo', 'calendario', 'drive', 'mensajeria']) {
      expect(categorias).toContain(c);
    }
    const drive = CATALOGO.find((e) => e.conector === 'drive');
    expect(drive).toMatchObject({ requiereFlag: true, coste: '0 €' });
    expect(drive?.cuenta).toContain('drive.readonly');
    const mensajeria = CATALOGO.find((e) => e.conector === 'mensajeria');
    expect(mensajeria?.cuenta).toContain('WhatsApp no se activa');
    expect(mensajeria?.coste).toContain('0 €');
  });

  it('estado: apagado sin flag, sin_ficha, conectada y puedeLeer solo con flag si toca', async () => {
    const { reg } = registro();
    await conectar(reg, 'drive');
    await conectar(reg, 'gmail');
    const apagado = estadoConexiones(reg, OFF);
    expect(apagado.find((e) => e.conector === 'drive')).toMatchObject({ estado: 'apagado' });
    expect(apagado.find((e) => e.conector === 'drive')?.fichas[0]?.puedeLeer).toBe(false);
    expect(apagado.find((e) => e.conector === 'gmail')).toMatchObject({ estado: 'conectada' });
    expect(apagado.find((e) => e.conector === 'gmail')?.fichas[0]?.puedeLeer).toBe(true);
    expect(apagado.find((e) => e.conector === 'mensajeria')).toMatchObject({ estado: 'apagado' });

    const encendido = estadoConexiones(reg, ON);
    expect(encendido.find((e) => e.conector === 'drive')).toMatchObject({ estado: 'conectada' });
    expect(encendido.find((e) => e.conector === 'drive')?.fichas[0]?.puedeLeer).toBe(true);
    expect(encendido.find((e) => e.conector === 'mensajeria')).toMatchObject({
      estado: 'sin_ficha',
    });
    for (const e of encendido) {
      expect(e.soloLectura).toBe(true);
      expect(e.escritura).toBe('solo_propuesta_sin_ejecutor');
    }
    expect(JSON.stringify(encendido)).not.toContain(TOKEN);
  });

  it('las fichas drive/mensajeria siguen sin poder conceder escritura', async () => {
    const { reg } = registro();
    for (const conector of ['drive', 'mensajeria'] as const) {
      const f = reg.crear(conector, 'yo@example.test');
      await expect(
        reg.confirmar(f.id, { alcances: ['escribir'], token: TOKEN }),
      ).rejects.toBeInstanceOf(ConexionDenegada);
    }
  });
});

describe('Drive solo metadatos', () => {
  it('busca por nombre, pide solo campos de metadatos y no devuelve contenido', async () => {
    const { reg } = registro();
    const id = await conectar(reg, 'drive');
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(String(url));
      return json({
        files: [
          {
            name: 'Factura luz.pdf',
            mimeType: 'application/pdf',
            modifiedTime: '2026-12-01T10:00:00Z',
            size: '1234',
            description: 'SECRETO-CONTENIDO',
            webViewLink: 'https://example.test/secreto',
          },
        ],
      });
    }) as unknown as typeof fetch;
    const archivos = await leerDrive(reg, id, "factura 'luz'", { fetch: fetchFn, env: ON });
    expect(archivos).toEqual([
      {
        nombre: 'Factura luz.pdf',
        tipo: 'application/pdf',
        modificado: '2026-12-01T10:00:00Z',
        tamano: 1234,
      },
    ]);
    const url = new URL(urls[0] as string);
    expect(url.hostname).toBe('www.googleapis.com');
    expect(url.searchParams.get('fields')).toBe('files(name,mimeType,modifiedTime,size)');
    expect(url.searchParams.get('q')).toContain("name contains 'factura \\'luz\\''");
    expect(JSON.stringify(archivos)).not.toContain('SECRETO');
  });

  it('401 marca la ficha caducada; escaparConsultaDrive cierra el literal', async () => {
    const { reg } = registro();
    const id = await conectar(reg, 'drive');
    const fetchFn = (async () => json({}, 401)) as unknown as typeof fetch;
    await expect(leerDrive(reg, id, 'x', { fetch: fetchFn, env: ON })).rejects.toThrow(/401/);
    expect(reg.ver(id)?.estado).toBe('caducada');
    expect(escaparConsultaDrive("a'b\\c")).toBe("a\\'b\\\\c");
    expect(resumirArchivos([{ name: '' }, { name: 'ok' }])).toHaveLength(1);
  });
});

describe('mensajería solo metadatos, WhatsApp no activado', () => {
  it('sin fuente no lee nada aunque haya ficha y flag', async () => {
    const { reg } = registro();
    const id = await conectar(reg, 'mensajeria');
    await expect(leerMensajeria(reg, id, { env: ON })).rejects.toThrow(/no está activada/);
    expect(reg.usos()).toHaveLength(0);
  });

  it('con fuente mock devuelve canal/chat/fecha, sin texto y con tope', async () => {
    const { reg } = registro();
    const id = await conectar(reg, 'mensajeria');
    const mensajes = await leerMensajeria(reg, id, {
      env: ON,
      fuente: async (token) => {
        expect(token).toBe(TOKEN);
        return [
          { canal: 'telegram', chat: 'Nico', fecha: '2026-12-12T10:00:00Z' },
          { canal: 'telegram', chat: '  Grupo\nfamilia ', fecha: 'no-es-fecha' },
        ];
      },
    });
    expect(mensajes).toEqual([
      { canal: 'telegram', chat: 'Nico', fecha: '2026-12-12T10:00:00Z' },
      { canal: 'telegram', chat: 'Grupo familia', fecha: null },
    ]);
    expect(resumirMensajes([{ canal: 'telegram', chat: 'x', fecha: null }])).toHaveLength(1);
  });
});

describe('búsqueda unificada sin cuerpos ni contenido', () => {
  it('junta correo/calendario/Drive/mensajería por metadatos y declara cada fuente', async () => {
    const { reg } = registro();
    await conectar(reg, 'gmail');
    await conectar(reg, 'calendario');
    await conectar(reg, 'drive');
    await conectar(reg, 'mensajeria');
    const buscarCorreo: BuscarCorreo = async (
      _cuenta,
      consulta,
      _limite,
      _plazo,
      soloCabeceras,
    ) => {
      expect(soloCabeceras).toBe(true);
      expect(consulta).toEqual({ subject: 'factura' });
      return [
        {
          from: 'luz@example.test',
          subject: 'Tu factura de diciembre',
          at: Date.parse('2026-12-10T09:00:00Z'),
          seen: false,
          text: 'CUERPO-SECRETO',
        } as never,
      ];
    };
    const fetchFn = (async (url: string) => {
      const u = new URL(String(url));
      if (u.pathname.includes('/calendar/')) {
        return json({
          items: [
            {
              status: 'confirmed',
              summary: 'Pagar factura',
              start: { dateTime: '2026-12-13T10:00:00Z' },
              end: { dateTime: '2026-12-13T11:00:00Z' },
              description: 'CUERPO-SECRETO',
            },
            {
              status: 'confirmed',
              summary: 'Cumpleaños',
              start: { dateTime: '2026-12-14T10:00:00Z' },
            },
          ],
        });
      }
      return json({
        files: [
          {
            name: 'factura-diciembre.pdf',
            mimeType: 'application/pdf',
            modifiedTime: '2026-12-11T10:00:00Z',
            size: '10',
          },
        ],
      });
    }) as unknown as typeof fetch;
    const fuentes = await buscarUnificado(reg, 'factura', {
      env: ON,
      buscarCorreo,
      fetchFn,
      now: () => Date.parse('2026-12-12T00:00:00Z'),
      fuenteMensajeria: async () => [
        { canal: 'telegram', chat: 'Factura grupo', fecha: '2026-12-12T08:00:00Z' },
        { canal: 'telegram', chat: 'Otro chat', fecha: null },
      ],
    });
    expect(fuentes.map((f) => [f.fuente, f.estado, f.resultados.length])).toEqual([
      ['correo', 'ok', 1],
      ['calendario', 'ok', 1],
      ['drive', 'ok', 1],
      ['mensajeria', 'ok', 1],
    ]);
    expect(JSON.stringify(fuentes)).not.toContain('CUERPO-SECRETO');
    expect(JSON.stringify(fuentes)).not.toContain(TOKEN);
  });

  it('sin fichas declara sin_ficha_conectada; mensajería sin fuente, no_activada; consulta corta deniega', async () => {
    const { reg } = registro();
    await conectar(reg, 'mensajeria');
    const fuentes = await buscarUnificado(reg, 'factura', { env: ON });
    expect(fuentes.map((f) => f.estado)).toEqual([
      'sin_ficha_conectada',
      'sin_ficha_conectada',
      'sin_ficha_conectada',
      'no_activada',
    ]);
    await expect(buscarUnificado(reg, 'x', { env: ON })).rejects.toBeInstanceOf(ConexionDenegada);
  });
});

describe('propuestas de escritura: aprobación única y sin ejecutor', () => {
  it('aprobar una vez deja aprobada_sin_ejecutor y ejecutada false; no admite session/always', () => {
    const broker = new ApprovalBroker();
    const propuestas = new PropuestasEscritura(broker, { env: ON, now: () => 5 });
    const p = propuestas.proponer({
      tipo: 'enviar_correo',
      destino: 'a@example.test',
      resumen: 'Responder la factura',
    });
    expect(p).toMatchObject({ estado: 'pendiente', ejecutada: false, creadaEn: 5 });
    const pendiente = broker.get(p.id);
    expect(pendiente?.onceOnly).toBe(true);
    expect(pendiente?.question).toContain('no se ejecutará');
    // Ni «por ahora» ni «siempre»: la propuesta sigue pendiente.
    expect(broker.resolve(p.id, 'session')).toBe(false);
    expect(broker.resolve(p.id, 'always')).toBe(false);
    expect(propuestas.ver(p.id)?.estado).toBe('pendiente');
    expect(broker.resolve(p.id, 'once')).toBe(true);
    expect(propuestas.ver(p.id)).toMatchObject({
      estado: 'aprobada_sin_ejecutor',
      ejecutada: false,
    });
    // Segunda decisión imposible: aprobación única de verdad.
    expect(broker.resolve(p.id, 'once')).toBe(false);
  });

  it('denegar deja denegada; tipo desconocido o sin destino/resumen deniega sin registrar', () => {
    const broker = new ApprovalBroker();
    const propuestas = new PropuestasEscritura(broker, { env: ON });
    const p = propuestas.proponer({
      tipo: 'crear_evento',
      destino: 'Calendario',
      resumen: 'Dentista mañana',
    });
    expect(broker.resolve(p.id, 'deny')).toBe(true);
    expect(propuestas.ver(p.id)?.estado).toBe('denegada');
    expect(() =>
      propuestas.proponer({ tipo: 'borrar_todo' as never, destino: 'x', resumen: 'y' }),
    ).toThrow(ConexionDenegada);
    expect(() =>
      propuestas.proponer({ tipo: 'enviar_mensaje', destino: ' ', resumen: 'y' }),
    ).toThrow(ConexionDenegada);
    expect(broker.size).toBe(0);
  });
});

describe('herramienta conexiones_leer cableada tras el flag', () => {
  const texto = (r: { content: Array<{ type: string; text?: string }> }) =>
    r.content.map((c) => c.text ?? '').join('\n');

  it('catalogo visible; buscar y proponer deniegan con el flag apagado', async () => {
    const { reg } = registro();
    const broker = new ApprovalBroker();
    const tool = createConexionesLeerTool({ registro: reg, broker, env: OFF });
    const catalogo = texto(await tool.execute('t1', { accion: 'catalogo' }));
    expect(catalogo).toContain('Drive');
    expect(catalogo).toContain('apagado');
    expect(catalogo).toContain('sin ejecutor');
    const buscar = texto(await tool.execute('t2', { accion: 'buscar', consulta: 'factura' }));
    expect(buscar).toContain('apagados');
    const proponer = texto(
      await tool.execute('t3', {
        accion: 'proponer',
        tipo: 'enviar_correo',
        destino: 'a@example.test',
        resumen: 'hola',
      }),
    );
    expect(proponer).toContain('apagados');
    expect(broker.size).toBe(0);
  });

  it('con el flag encendido proponer registra aprobación única y no ejecuta', async () => {
    const { reg } = registro();
    const broker = new ApprovalBroker();
    const tool = createConexionesLeerTool({ registro: reg, broker, env: ON });
    const salida = texto(
      await tool.execute('t1', {
        accion: 'proponer',
        tipo: 'enviar_mensaje',
        destino: 'Nico',
        resumen: 'Avisar de la factura',
      }),
    );
    expect(salida).toContain('no se ejecutará');
    expect(broker.size).toBe(1);
    expect(broker.list()[0]?.onceOnly).toBe(true);
  });
});
