import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import {
  type AddressInfo,
  connect,
  type Server as NetServer,
  createServer as netServer,
  type Socket,
} from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { type GuardProxy, startGuardProxy } from '../src/browser/guard-proxy.js';
import { closeYtdlpGuard, ytdlpProxyArgs } from '../src/media/ytdlp-guard.js';

/** IP publica de documentacion que isPublicIp acepta; nunca se conecta a ella (dial la redirige). */
const PUBLICA = '93.184.216.34';

const cerrar: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cerrar.length) await cerrar.pop()?.();
  await closeYtdlpGuard();
});

/** Servidor TCP de eco que anota lo que recibe. */
async function eco(): Promise<{ port: number; recibido: Buffer[]; srv: NetServer }> {
  const recibido: Buffer[] = [];
  const srv = netServer((s) => {
    s.on('data', (d) => {
      recibido.push(d);
      s.write(Buffer.concat([Buffer.from('eco:'), d]));
    });
    s.on('error', () => undefined);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  cerrar.push(() => new Promise<void>((r) => srv.close(() => r())));
  return { port: (srv.address() as AddressInfo).port, recibido, srv };
}

function conectar(
  proxy: GuardProxy,
  escrito: string,
): Promise<{ socket: Socket; leido: () => string }> {
  return new Promise((ok, fail) => {
    const socket = connect(proxy.port, '127.0.0.1', () => socket.write(escrito));
    let buf = '';
    socket.on('data', (d) => {
      buf += d;
    });
    socket.on('error', () => undefined);
    cerrar.push(() => {
      socket.destroy();
    });
    setTimeout(() => ok({ socket, leido: () => buf }), 400);
    setTimeout(() => fail(new Error('timeout')), 5000).unref();
  });
}

describe('proxy guardian: tunel CONNECT', () => {
  it('abre el tunel a la IP resuelta una vez, pasa los bytes en los dos sentidos y el cuerpo pegado al CONNECT', async () => {
    const e = await eco();
    const dials: Array<[string, number]> = [];
    let resoluciones = 0;
    const proxy = await startGuardProxy({
      resolve: async () => {
        resoluciones += 1;
        // Una segunda resolucion devolveria una IP local: el proxy no debe hacerla.
        return resoluciones === 1 ? [PUBLICA] : ['127.0.0.1'];
      },
      dial: (ip, port) => {
        dials.push([ip, port]);
        return connect(e.port, '127.0.0.1');
      },
    });
    cerrar.push(() => proxy.close());
    const c = await conectar(
      proxy,
      'CONNECT sitio.test:443 HTTP/1.1\r\nHost: sitio.test:443\r\n\r\nHOLA',
    );
    expect(c.leido()).toContain('HTTP/1.1 200 Connection Established');
    // 'HOLA' viajo pegado a la cabecera CONNECT (head) y llego al destino.
    expect(Buffer.concat(e.recibido).toString()).toContain('HOLA');
    c.socket.write('segundo');
    await new Promise((r) => setTimeout(r, 300));
    expect(c.leido()).toContain('eco:segundo');
    expect(dials).toEqual([[PUBLICA, 443]]);
    expect(resoluciones).toBe(1);
  });

  it('un CONNECT a un destino privado recibe 403 y no marca ninguna conexion saliente', async () => {
    let dials = 0;
    const proxy = await startGuardProxy({
      resolve: async () => ['127.0.0.1'],
      dial: () => {
        dials += 1;
        return connect(1, '127.0.0.1');
      },
    });
    cerrar.push(() => proxy.close());
    const c = await conectar(
      proxy,
      'CONNECT local.test:443 HTTP/1.1\r\nHost: local.test:443\r\n\r\n',
    );
    expect(c.leido()).toContain('403');
    expect(dials).toBe(0);
  });

  it('close() corta un tunel abierto', async () => {
    const e = await eco();
    const proxy = await startGuardProxy({
      resolve: async () => [PUBLICA],
      dial: () => connect(e.port, '127.0.0.1'),
    });
    const c = await conectar(
      proxy,
      'CONNECT sitio.test:443 HTTP/1.1\r\nHost: sitio.test:443\r\n\r\n',
    );
    expect(c.leido()).toContain('200');
    const cerrado = new Promise<void>((r) => c.socket.once('close', () => r()));
    void proxy.close();
    await Promise.race([
      cerrado,
      new Promise((_, f) => setTimeout(() => f(new Error('el tunel sigue abierto')), 3000)),
    ]);
    expect(c.socket.destroyed).toBe(true);
  });
});

describe('proxy compartido de yt-dlp: reuso y unref', () => {
  it('dos llamadas comparten el mismo proxy y tras cerrarlo se crea otro', async () => {
    const a = await ytdlpProxyArgs({});
    const b = await ytdlpProxyArgs({});
    expect(a[0]).toBe('--proxy');
    expect(b).toEqual(a);
    await closeYtdlpGuard();
    const c = await ytdlpProxyArgs({});
    expect(c[1]).not.toBe(a[1]);
  });

  it('apagado por PA_YTDLP_GUARD_PROXY=0 no arranca ningun proxy', async () => {
    expect(await ytdlpProxyArgs({ PA_YTDLP_GUARD_PROXY: '0' })).toEqual([]);
  });

  function hijo(unref: boolean): { p: ChildProcess; salida: () => string } {
    const dir = mkdtempSync(join(tmpdir(), 'gp-'));
    const f = join(dir, 'h.mts');
    const mod = join(import.meta.dirname, '..', 'src', 'browser', 'guard-proxy.ts');
    writeFileSync(
      f,
      [
        "import { existsSync } from 'node:fs';",
        "import { registerHooks } from 'node:module';",
        "import { fileURLToPath } from 'node:url';",
        'registerHooks({',
        '  resolve(specifier, ctx, next) {',
        "    if (specifier.endsWith('.js') && ctx.parentURL?.startsWith('file:')) {",
        "      const u = new URL(specifier.slice(0, -3) + '.ts', ctx.parentURL);",
        '      if (existsSync(fileURLToPath(u))) return next(u.href, ctx);',
        '    }',
        '    return next(specifier, ctx);',
        '  },',
        '});',
        `const { startGuardProxy } = await import(${JSON.stringify(pathToFileURL(mod).href)});`,
        `await startGuardProxy({ unref: ${unref} });`,
        "console.log('listo');",
        '',
      ].join('\n'),
    );
    const p = spawn(process.execPath, ['--experimental-strip-types', f], {
      cwd: join(import.meta.dirname, '..'),
    });
    let out = '';
    p.stdout?.on('data', (d) => {
      out += d;
    });
    cerrar.push(() => {
      p.kill('SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    });
    return { p, salida: () => out };
  }

  it('con unref el proceso termina solo aunque el proxy siga abierto', async () => {
    const { p, salida } = hijo(true);
    const code = await Promise.race([
      new Promise<number | null>((r) => p.once('exit', (c) => r(c))),
      new Promise<string>((r) => setTimeout(() => r('colgado'), 15000)),
    ]);
    expect(salida()).toContain('listo');
    expect(code).toBe(0);
  }, 20000);

  it('control: sin unref el proceso sigue vivo con el proxy abierto', async () => {
    const { p, salida } = hijo(false);
    await new Promise((r) => setTimeout(r, 6000));
    expect(salida()).toContain('listo');
    expect(p.exitCode).toBeNull();
  }, 20000);
});
