import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  codigoSalida,
  correrTunel,
  entornoAislado,
  lanzarProceso,
  leerArgumentos,
  // @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
} from '../scripts/tunel-viento.mjs';

const SHA = 'f'.repeat(40);
const pct = { n: 110, p50: '0.200', p95: '1.400' };
const area = { aciertos: 5, total: 5, fallos: [] };
const latProactividad = { medianaMs: 2, p90Ms: 4 };
const datos = {
  'qa/bench-agente.ts': [
    { sensibles: area, simples: area, compuestas: area, escalado: area, verificacion: area },
  ],
  'qa/bench-personal.mjs': [
    { samples: 11, marcas: 1008, bloqueo: latProactividad, ventana: latProactividad },
  ],
  'qa/bench-memoria-vigente.ts': [true, false].flatMap((porTema) =>
    [10, 128].map((expected) => ({ porTema, expected, n: 60, p50_ms: '0.1', p95_ms: '1.2' })),
  ),
  'qa/bench-voz-interrupcion.ts': [
    {
      n: 110,
      completas: 110,
      denegadasSinGesto: 2,
      pcmFinVozASttMs: pct,
      paredLocalDesdeSttSimuladoMs: {
        decision: pct,
        primeraTool: pct,
        verifica: pct,
        primerAudioSimulado: pct,
      },
    },
  ],
  'qa/bench-stardive.ts': [{ rpc_ms: pct, ciclo_5_rpc_ms: pct }, { gestos_extra: { tras_ttl: 1 } }],
};
const fila = (value: unknown) => `PA_TUNEL_RESULTADO ${JSON.stringify(value)}`;
type Resultado = {
  status?: number | null;
  stdout?: string;
  stderr?: string;
  error?: string;
  signal?: string;
};
type Opciones = { cwd: string; timeout: number; env: Record<string, string> };
type Respuesta = (archivo: string, args: string[], opcion: Opciones) => Resultado | undefined;

function lanzador(override?: Respuesta) {
  return vi.fn(async (exe: string, args: string[], opts: Opciones): Promise<Resultado> => {
    const control = override?.(exe, args, opts);
    if (control) return control;
    if (exe === 'git') {
      return {
        status: 0,
        stdout: args.includes('rev-parse') ? `${SHA}\n` : ' M docs/tunel-viento.md\n',
      };
    }
    if (exe.startsWith('python')) return { status: 0, stdout: 'Python 3.12.16\n' };
    const target = args.at(-1) as keyof typeof datos;
    return {
      status: 0,
      stdout: (datos[target] ?? []).map(fila).join('\n'),
      stderr: 'canario de salida descartada',
    };
  });
}
const opts = {
  existe: () => true,
  node: '24.22.1',
  plataforma: 'linux',
  ahora: () => 100,
};
type Banco = { id: string; estado: string; motivo?: string };

describe('túnel de viento: manifiesto y estados', () => {
  it('solo admite bancos conocidos y no repite ni ejecuta argumentos como shell', () => {
    expect(leerArgumentos(['--solo=voz,stardive'])).toEqual({
      solo: ['voz', 'stardive'],
      sha: null,
    });
    for (const arg of ['--solo=', '--solo=voz,voz', '--solo=voz;curl', '--sha=fd']) {
      expect(() => leerArgumentos([arg])).toThrow();
    }
    expect(() => leerArgumentos(['--solo=voz', '--solo=turno'])).toThrow();
  });

  it('ejecuta los cinco bancos publicados una vez, con métricas, SHA y marca de cambios', async () => {
    const lanzar = lanzador();
    const informe = await correrTunel({}, { ...opts, lanzar });
    expect(informe).toMatchObject({
      sha: SHA,
      sha_origen: 'git',
      cambios_rastreados: true,
      semilla: null,
      estado: 'ok',
    });
    expect(informe.bancos.map((r: Banco) => r.id)).toEqual([
      'turno',
      'proactividad',
      'memoria',
      'voz',
      'stardive',
    ]);
    expect(informe.bancos.every((r: Banco) => r.estado === 'ok')).toBe(true);
    expect(informe.bancos[2].metricas).toHaveLength(4);
    expect(informe.bancos[3].metricas[0].pcmFinVozASttMs.p95).toBe('1.400');
    expect(codigoSalida(informe)).toBe(0);
    expect(lanzar.mock.calls.filter(([c]) => c === process.execPath)).toHaveLength(5);
    expect(JSON.stringify(informe)).not.toContain('canario de salida');
  });

  it('--solo hace visible lo que no se probó y no lanza Python ni otros casos', async () => {
    const lanzar = lanzador();
    const informe = await correrTunel({ solo: ['voz'] }, { ...opts, lanzar });
    expect(informe.estado).toBe('parcial');
    expect(informe.bancos.filter((r: Banco) => r.estado === 'no-ejecutado')).toHaveLength(4);
    expect(lanzar.mock.calls.filter(([c]) => c !== 'git')).toHaveLength(1);
    expect(codigoSalida(informe)).toBe(0); // pasó lo que pidió, no el túnel completo
  });

  it.each([
    ['sin tsx', { existe: (p: string) => !p.endsWith(join('tsx', 'package.json')) }, 'tsx local'],
    ['sin Node 24', { node: '22.10.0' }, 'Node 24'],
    [
      'sin archivo',
      { existe: (p: string) => !p.endsWith('bench-voz-interrupcion.ts') },
      'no existe',
    ],
  ])('marca no ejecutado %s, no verde', async (_, cambio, motivo) => {
    const lanzar = lanzador();
    const informe = await correrTunel({ solo: ['voz'] }, { ...opts, ...cambio, lanzar });
    expect(informe.bancos[3]).toMatchObject({
      estado: 'no-ejecutado',
      motivo: expect.stringContaining(motivo),
    });
    expect(lanzar.mock.calls.every(([c]) => c === 'git')).toBe(true);
    expect(codigoSalida(informe)).toBe(3);
  });

  it('marca Stardive no ejecutado en Windows si Python no cumple, sin llamar al puente', async () => {
    const lanzar = lanzador((exe) =>
      exe === 'python' ? { status: 0, stdout: 'Python 3.9.9' } : undefined,
    );
    const informe = await correrTunel(
      { solo: ['stardive'] },
      { ...opts, lanzar, plataforma: 'win32' },
    );
    expect(informe.bancos[4]).toMatchObject({
      estado: 'no-ejecutado',
      motivo: expect.stringContaining('Python'),
    });
    expect(lanzar.mock.calls.some(([c]) => c === process.execPath)).toBe(false);
    expect(codigoSalida(informe)).toBe(3);
  });

  it('si el banco falla aunque entregue métricas, no vende un verde ni deja de medir los demás', async () => {
    const lanzar = lanzador((_, args) =>
      args.includes('qa/bench-agente.ts')
        ? { status: 1, stdout: fila(datos['qa/bench-agente.ts'][0]) }
        : undefined,
    );
    const informe = await correrTunel({}, { ...opts, lanzar });
    expect(informe.bancos[0]).toMatchObject({ estado: 'fallo', motivo: 'salió con código 1' });
    expect(informe.bancos[4]).toMatchObject({ estado: 'ok' });
    expect(codigoSalida(informe)).toBe(1);
  });

  it.each([
    { error: 'tiempo agotado' },
    { signal: 'SIGTERM' },
    { status: 0, stdout: 'PA_TUNEL_RESULTADO INVALIDO' },
    { status: 0, stdout: fila({ ...datos['qa/bench-voz-interrupcion.ts'][0], n: 0 }) },
  ])('corte, timeout o métricas vacías no son éxitos', async (resultado) => {
    const lanzar = lanzador((_, a) =>
      a.includes('qa/bench-voz-interrupcion.ts') ? resultado : undefined,
    );
    const informe = await correrTunel({ solo: ['voz'] }, { ...opts, lanzar });
    expect(informe.bancos[3]).toMatchObject({ estado: 'fallo' });
    expect(codigoSalida(informe)).toBe(1);
  });

  it('no atribuye al runner un SHA declarado sin git y rechaza un SHA distinto si hay HEAD', async () => {
    const lanzar = lanzador((c) =>
      c === 'git' ? { status: 128, stderr: 'fuera del repo' } : undefined,
    );
    expect(await correrTunel({ sha: SHA, solo: ['turno'] }, { ...opts, lanzar })).toMatchObject({
      sha: SHA,
      sha_origen: 'declarado',
      cambios_rastreados: null,
    });
    expect(await correrTunel({ solo: ['turno'] }, { ...opts, lanzar })).toMatchObject({
      sha: null,
      sha_origen: 'desconocido',
    });
    await expect(
      correrTunel({ sha: '0'.repeat(40) }, { ...opts, lanzar: lanzador() }),
    ).rejects.toThrow('HEAD');
  });

  it('usa variables permitidas, estado temporal distinto por banco y lo limpia al acabar', async () => {
    const secrets = {
      Path: 'ruta',
      SystemRoot: 'C:\\Windows',
      NODE_OPTIONS: '--import remoto',
      PA_MOVIL_PUENTE_URL: 'https://no-usar.invalid',
      TELEGRAM_BOT_TOKEN: 'no-usar',
      PA_STATE_DIR: 'datos-reales',
      HOME: 'casa',
      HTTP_PROXY: 'no-usar',
      SSH_AUTH_SOCK: 'no-usar',
    };
    expect(entornoAislado(secrets, 'banco')).toMatchObject({
      PATH: 'ruta',
      HOME: 'banco',
      PA_STATE_DIR: join('banco', 'estado'),
    });
    const vistos: string[] = [];
    const lanzar = lanzador((c, args, { env }) => {
      expect(env.NODE_OPTIONS).toBeUndefined();
      expect(env.PA_MOVIL_PUENTE_URL).toBeUndefined();
      expect(env.TELEGRAM_BOT_TOKEN).toBeUndefined();
      expect(env.HTTP_PROXY).toBeUndefined();
      expect(env.SSH_AUTH_SOCK).toBeUndefined();
      if (c === process.execPath) {
        const home = env.HOME;
        expect(home).toBeTypeOf('string');
        if (!home) throw new Error('HOME esperado en entorno aislado');
        expect(existsSync(home)).toBe(true);
        expect(args.slice(0, 4)).toEqual([
          '--import',
          './scripts/tunel-viento-stdout.mjs',
          '--import',
          'tsx',
        ]);
        vistos.push(home);
      }
      return undefined;
    });
    await correrTunel({}, { ...opts, lanzar, envBase: secrets });
    expect(new Set(vistos).size).toBe(5);
    expect(vistos.every((d) => !existsSync(d))).toBe(true);
  });

  it('el preload formatea objetos y JSON existentes, sin evaluar cadenas', () => {
    const preload = new URL('../scripts/tunel-viento-stdout.mjs', import.meta.url).href;
    const r = spawnSync(
      process.execPath,
      [
        '--import',
        preload,
        '-e',
        'console.log({n:2}); console.log(JSON.stringify({n:3})); console.log("({n:4})");',
      ],
      { encoding: 'utf8', timeout: 5000 },
    );
    expect(r.status).toBe(0);
    expect(r.stdout.trim().split(/\r?\n/)).toEqual([fila({ n: 2 }), fila({ n: 3 }), '({n:4})']);
  });

  it('corta un subproceso local que excede su tiempo en lugar de inventar un resultado', async () => {
    const r = await lanzarProceso(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      cwd: process.cwd(),
      env: process.env,
      timeout: 50,
    });
    expect(r.status).not.toBe(0);
    expect(r.error).toBe('tiempo agotado');
  });
});
