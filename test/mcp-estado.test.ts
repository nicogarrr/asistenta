import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as tools from '../src/mcp/tools.js';

// /mcp estado: pantalla de solo lectura con los servidores MCP, si arrancaron y cuántas tools
// publican. No depende de PA_MCP_RESOURCES, no conecta con nadie y no enseña secretos.
type Mod = typeof tools;
const m = tools as Partial<Mod>;
type Row = {
  name: string;
  kind: 'stdio' | 'http';
  state: 'en marcha' | 'omitido';
  published: number;
  total: number;
  error?: string;
};
const st = (rows: Row[]) => m.mcpCommandText?.('estado', { env: {}, status: rows } as never);

describe('/mcp estado', () => {
  it('sin servidores lo dice y cómo configurarlos', async () => {
    const out = await st([]);
    expect(out).toMatch(/No hay ningún servidor MCP configurado/);
    expect(out).toMatch(/PA_MCP_SERVERS/);
  });

  it('lista cada servidor con tipo, estado y tools publicadas de las que anuncia', async () => {
    const out = (await st([
      { name: 'agenda', kind: 'stdio', state: 'en marcha', published: 2, total: 5 },
      {
        name: 'web',
        kind: 'http',
        state: 'omitido',
        published: 0,
        total: 0,
        error: 'connect ECONNREFUSED',
      },
    ])) as string;
    expect(out).toContain('agenda (local): en marcha, 2 de 5 tools publicadas');
    expect(out).toContain('web (HTTP): no arrancó (connect ECONNREFUSED)');
  });

  it('el error se acorta, va en una línea y no deja pasar saltos de línea', async () => {
    const out = (await st([
      {
        name: 'x',
        kind: 'stdio',
        state: 'omitido',
        published: 0,
        total: 0,
        error: `a\nb ${'palabra '.repeat(40)}`,
      },
    ])) as string;
    expect(out.split('\n').filter((l) => l.startsWith('x ')).length).toBe(1);
    expect(out).toContain(
      `x (local): no arrancó (${`a b ${'palabra '.repeat(40)}`.slice(0, 79)}…)`,
    );
  });

  it('es de solo lectura: no hay subcomandos que cambien nada', async () => {
    for (const a of ['quitar x', 'apagar x', 'añadir x']) {
      expect(
        await m.mcpCommandText?.(a, { env: { PA_MCP_RESOURCES: '1' }, status: [] } as never),
      ).toBe(m.MCP_COMMAND_USAGE);
    }
  });

  it('el uso menciona estado', () => {
    expect(m.MCP_COMMAND_USAGE).toMatch(/estado/);
  });

  it('createMcpTools registra un servidor que no arranca', async () => {
    await tools.createMcpTools(
      [{ name: 'roto-estado', command: '/no/existe/jamas', args: [] } as never],
      [],
    );
    const rows = tools.mcpStatusRows();
    const r = rows.find((x) => x.name === 'roto-estado');
    expect(r).toMatchObject({ kind: 'stdio', state: 'omitido', published: 0 });
    expect(r?.error).toBeTruthy();
  });

  it('un servidor con allowedTools publica menos de las que anuncia', async () => {
    const fixture = fileURLToPath(new URL('./fixtures/mcp-echo-server.mjs', import.meta.url));
    await tools.createMcpTools(
      [
        {
          name: 'eco-estado',
          command: process.execPath,
          args: [fixture],
          allowedTools: ['echo'],
        } as never,
      ],
      [],
      { resources: false },
    );
    const r = tools.mcpStatusRows().find((x) => x.name === 'eco-estado');
    expect(r).toMatchObject({ kind: 'stdio', state: 'en marcha', published: 1, total: 2 });
  });

  it('un servidor HTTP que no responde sale como HTTP', async () => {
    await tools.createMcpTools(
      [],
      [{ name: 'web-estado', url: 'http://127.0.0.1:9/mcp', timeoutMs: 500 } as never],
      { resources: false },
    );
    const r = tools.mcpStatusRows().find((x) => x.name === 'web-estado');
    expect(r).toMatchObject({ kind: 'http', state: 'omitido' });
  });

  it('un servidor en marcha sin tools publicadas sigue saliendo en marcha', async () => {
    const out = await st([
      { name: 'vacio', kind: 'stdio', state: 'en marcha', published: 0, total: 3 },
    ]);
    expect(out).toContain('vacio (local): en marcha, 0 de 3 tools publicadas');
  });

  it('el nombre no puede traer saltos de línea', async () => {
    const out = (await st([
      { name: 'a\nb', kind: 'stdio', state: 'en marcha', published: 1, total: 1 },
    ])) as string;
    expect(out.split('\n')).toHaveLength(2);
  });

  describe('el error remoto no enseña credenciales', () => {
    const show = async (error: string) =>
      (await st([
        { name: 'r', kind: 'http', state: 'omitido', published: 0, total: 0, error },
      ])) as string;
    const casos: Array<[string, string, string]> = [
      ['Bearer', 'JSON-RPC -32001: Bearer abcDEF123456', 'abcDEF123456'],
      ['sk-', 'invalid key sk-proj-1234567890abcdef', 'sk-proj'],
      ['ghp_', 'bad credentials ghp_1234567890abcdef', 'ghp_1234'],
      ['query de URL', 'fallo en https://api.example.com/mcp?token=SECRETVALUE&x=1', 'SECRETVALUE'],
      [
        'ruta de URL',
        'fallo en https://api.example.com/v1/clave-en-la-ruta/mcp',
        'clave-en-la-ruta',
      ],
      ['userinfo', 'https://usuario:PASSWD99@host.example/mcp', 'PASSWD99'],
      [
        'otro esquema con userinfo',
        'no conecta con postgres://usuario:PW123@db.example/x',
        'PW123',
      ],
      ['otro esquema con query', 'falló wss://h.example/p?key=SEKRET', 'SEKRET'],
      ['clave=valor', 'api_key=valorsecreto', 'valorsecreto'],
      ['cadena opaca larga', 'rechazado: 9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c', '9f8a7b6c5d4e3f2a'],
      ['JWT', 'bad eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc', 'eyJhbGci'],
    ];
    it.each(casos)('%s', async (_n, error, secreto) => {
      const out = await show(error);
      expect(out).not.toContain(secreto);
      expect(out).toMatch(/no arrancó/);
    });
    it('se conserva lo útil: el origen de la URL y el texto normal', async () => {
      const out = await show('connect ECONNREFUSED a https://api.example.com/mcp?x=1');
      expect(out).toContain('connect ECONNREFUSED');
      expect(out).toContain('https://api.example.com');
      expect(out).not.toContain('/mcp');
    });
    it('la clave no se cuela por el recorte a 80 caracteres', async () => {
      const out = await show(`${'x '.repeat(35)}Bearer abcDEF123456789`);
      expect(out).not.toMatch(/abcDEF/);
    });
  });
});
