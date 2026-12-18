import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
import { diagnosticarStardive } from '../scripts/movil.mjs';
import type { PuenteMovil, SaludPuenteMovil } from '../src/movil/puente.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';

const execFileAsync = promisify(execFile);

const recursos: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (recursos.length > 0) {
    const limpiar = recursos.pop();
    if (limpiar) await limpiar();
  }
});

async function iniciarServidorSalud(opts: {
  tokenEsperado: string;
  backends?: string[];
  ocupado?: Record<string, boolean>;
}) {
  const servidor = createServer((req, res) => {
    if (req.url !== '/health') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false }));
      return;
    }
    if (req.headers.authorization !== `Bearer ${opts.tokenEsperado}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, texto: 'token del puente incorrecto' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        backends: opts.backends ?? ['android', 'iphone'],
        ocupado: opts.ocupado ?? { iphone: true, android: false },
      }),
    );
  });
  await new Promise<void>((resolve) => servidor.listen(0, '127.0.0.1', resolve));
  const direccion = servidor.address();
  if (!direccion || typeof direccion === 'string') {
    throw new Error('No se pudo obtener el puerto del servidor de prueba');
  }
  const url = `http://127.0.0.1:${direccion.port}`;
  const cerrar = () =>
    new Promise<void>((resolve) => {
      servidor.close(() => resolve());
    });
  recursos.push(cerrar);
  return { url, cerrar };
}

async function ejecutarMovilCli(
  args: string[],
  opts: { cwd?: string; env?: Record<string, string | undefined> } = {},
) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, ['scripts/movil.mjs', ...args], {
      cwd: opts.cwd ?? process.cwd(),
      env: { ...process.env, ...opts.env },
      timeout: 10_000,
    });
    return { code: 0, salida: `${stdout}\n${stderr}` };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof e.code === 'number' ? e.code : 1,
      salida: `${e.stdout ?? ''}\n${e.stderr ?? ''}`,
    };
  }
}

describe('movil_control estado con /health', () => {
  it('incluye resumen de /health y lo adjunta en details cuando salud() responde ok', async () => {
    const salud: SaludPuenteMovil = {
      ok: true,
      backends: ['android', 'iphone'],
      ocupado: { iphone: true, android: false },
    };
    const cliente = {
      llamar: async () => ({
        ok: true,
        entrega: 'hecho' as const,
        texto: 'iPhone conectado.',
      }),
      salud: async () => salud,
    } as unknown as PuenteMovil;

    const tool = createMovilControlTool(() => cliente);
    const resIphone = await tool.execute('e1', { plataforma: 'iphone', action: 'estado' });
    const textoIphone = (resIphone.content[0] as { text: string }).text;
    expect(textoIphone).toContain('iPhone conectado.');
    expect(textoIphone).toContain('Puente Stardive OK · backends: android, iphone · ocupado ahora mismo');
    expect(resIphone.details).toMatchObject({ entrega: 'hecho', salud });

    const resAndroid = await tool.execute('e2', { plataforma: 'android', action: 'estado' });
    const textoAndroid = (resAndroid.content[0] as { text: string }).text;
    expect(textoAndroid).toContain('Puente Stardive OK · backends: android, iphone');
    expect(textoAndroid).not.toContain('ocupado ahora mismo');
    expect(resAndroid.details).toMatchObject({ entrega: 'hecho', salud });
  });

  it('cuando !r.ok y salud() devuelve ok: false, sugiere npm run movil -- --salud', async () => {
    const cliente = {
      llamar: async () => ({
        ok: false,
        entrega: 'no-enviado' as const,
        texto: 'Fallo al consultar el dispositivo.',
      }),
      salud: async () => ({
        ok: false,
        backends: [],
        ocupado: {},
        error: 'El puente Stardive no responde.',
      }),
    } as unknown as PuenteMovil;

    const res = await createMovilControlTool(() => cliente).execute('e3', {
      plataforma: 'android',
      action: 'estado',
    });
    const texto = (res.content[0] as { text: string }).text;
    expect(texto).toContain('No se ha hecho: Fallo al consultar el dispositivo.');
    expect(texto).toContain('npm run movil');
    expect(texto).toContain('npm run movil -- --salud');
    expect(res.details).toMatchObject({ entrega: 'no-enviado' });
    expect(res.details).not.toHaveProperty('salud');
  });

  it('sigue funcionando sin fallar con mocks heredados sin método salud()', async () => {
    const clienteOk = {
      llamar: async () => ({
        ok: true,
        entrega: 'hecho' as const,
        texto: 'Android listo.',
      }),
    } as unknown as PuenteMovil;
    const resOk = await createMovilControlTool(() => clienteOk).execute('e4', {
      plataforma: 'android',
      action: 'estado',
    });
    expect((resOk.content[0] as { text: string }).text).toBe('Android listo.');
    expect(resOk.details).toEqual({ entrega: 'hecho' });

    const clienteErr = {
      llamar: async () => ({
        ok: false,
        entrega: 'no-enviado' as const,
        texto: 'Sin conexión.',
      }),
    } as unknown as PuenteMovil;
    const resErr = await createMovilControlTool(() => clienteErr).execute('e5', {
      plataforma: 'iphone',
      action: 'estado',
    });
    const textoErr = (resErr.content[0] as { text: string }).text;
    expect(textoErr).toContain('No se ha hecho: Sin conexión.');
    expect(textoErr).toContain('npm run movil -- --salud');
  });
});

describe('scripts/movil.mjs --salud / --doctor', () => {
  it('devuelve exit 0 con /health 200 autenticado y nunca imprime el token secreto', async () => {
    const tokenSecreto = 'secreto-stardive-no-imprimir-9988';
    const { url } = await iniciarServidorSalud({
      tokenEsperado: tokenSecreto,
      backends: ['android', 'iphone'],
      ocupado: { iphone: true, android: false },
    });
    const dirTemp = mkdtempSync(join(tmpdir(), 'asistenta-movil-salud-'));
    recursos.push(() => rmSync(dirTemp, { recursive: true, force: true }));
    const envFile = join(dirTemp, '.env');
    writeFileSync(
      envFile,
      [
        'PA_MOVIL_PUENTE=1',
        `PA_MOVIL_PUENTE_TOKEN=${tokenSecreto}`,
        `PA_MOVIL_PUENTE_URL=${url}`,
      ].join('\n'),
      'utf8',
    );

    const { code, salida } = await ejecutarMovilCli(['--salud', `--env=${envFile}`, '--no-tools']);
    expect(code).toBe(0);
    expect(salida).toContain('PA_MOVIL_PUENTE_TOKEN: configurado');
    expect(salida).toContain('Puente Stardive (/health): OK');
    expect(salida).toContain('android, iphone');
    expect(salida).toContain('iphone=ocupado');
    expect(salida).not.toContain(tokenSecreto);
  });

  it('devuelve exit 1 cuando /health responde 401 y señala token distinto sin filtrar el token', async () => {
    const tokenServidor = 'token-real-del-puente-111';
    const tokenCliente = 'token-erroneo-cliente-222';
    const { url } = await iniciarServidorSalud({ tokenEsperado: tokenServidor });

    const { code, salida } = await ejecutarMovilCli(
      ['--doctor', `--url=${url}`, '--no-tools', `--env=${join(tmpdir(), 'inexistente.env')}`],
      {
        env: {
          PA_MOVIL_PUENTE: '1',
          PA_MOVIL_PUENTE_TOKEN: tokenCliente,
        },
      },
    );
    expect(code).toBe(1);
    expect(salida).toContain('401');
    expect(salida).toContain('token distinto entre .env y puente');
    expect(salida).not.toContain(tokenServidor);
    expect(salida).not.toContain(tokenCliente);
  });

  it('devuelve exit 1 cuando el puente no responde en la URL indicada', async () => {
    const srv = await iniciarServidorSalud({ tokenEsperado: 'x' });
    await srv.cerrar();

    const lineas: string[] = [];
    const errores: string[] = [];
    const res = await diagnosticarStardive({
      url: srv.url,
      envPath: join(tmpdir(), 'no-existe.env'),
      env: { PA_MOVIL_PUENTE: '1', PA_MOVIL_PUENTE_TOKEN: 'secreto-unreachable-333' },
      probeTools: false,
      log: (l: string) => lineas.push(l),
      errorLog: (l: string) => errores.push(l),
    });

    const salidaTotal = [...lineas, ...errores].join('\n');
    expect(res.exitCode).toBe(1);
    expect(res.ok).toBe(false);
    expect(salidaTotal).toContain(`no responde en ${srv.url}`);
    expect(salidaTotal).toContain('npm run movil');
    expect(salidaTotal).not.toContain('secreto-unreachable-333');
  });
});
