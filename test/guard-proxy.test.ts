import { createServer, request as httpRequest, type Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type GuardProxy, guardProxyEnabled, startGuardProxy } from '../src/browser/guard-proxy.js';

function viaProxy(proxy: GuardProxy, absolute: string): Promise<{ status: number; body: string }> {
  return new Promise((ok, fail) => {
    const req = httpRequest(
      { host: '127.0.0.1', port: proxy.port, method: 'GET', path: absolute },
      (res) => {
        let body = '';
        res.on('data', (d) => {
          body += d;
        });
        res.on('end', () => ok({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', fail);
    req.end();
  });
}

function connectVia(proxy: GuardProxy, target: string): Promise<string> {
  return new Promise((ok, fail) => {
    const s = connect(proxy.port, '127.0.0.1', () => {
      s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    let buf = '';
    s.on('data', (d) => {
      buf += d;
      if (buf.includes('\r\n\r\n')) {
        s.destroy();
        ok(buf.split('\r\n')[0] ?? '');
      }
    });
    s.on('error', fail);
    setTimeout(() => {
      s.destroy();
      fail(new Error('timeout'));
    }, 5000);
  });
}

describe('proxy guardian del navegador', () => {
  let server: Server;
  let port = 0;
  const hits: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      res.end('local-secreto');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.close();
  });

  it('un nombre que resuelve a IP privada recibe 403 y no abre conexion saliente', async () => {
    const proxy = await startGuardProxy({ resolve: async () => ['127.0.0.1'] });
    try {
      const r = await viaProxy(proxy, `http://rebind.example.com:${port}/x`);
      expect(r.status).toBe(403);
      expect(r.body).not.toContain('local-secreto');
      expect(hits).toEqual([]);
    } finally {
      await proxy.close();
    }
  });

  it('basta UNA IP privada entre varias para rechazar', async () => {
    const proxy = await startGuardProxy({ resolve: async () => ['93.184.216.34', '10.0.0.5'] });
    try {
      expect((await viaProxy(proxy, `http://mixto.example.com:${port}/`)).status).toBe(403);
      expect(hits).toEqual([]);
    } finally {
      await proxy.close();
    }
  });

  it('un literal privado y un nombre que no resuelve se rechazan (falla cerrado)', async () => {
    const proxy = await startGuardProxy({
      resolve: async () => {
        throw new Error('NXDOMAIN');
      },
    });
    try {
      expect((await viaProxy(proxy, `http://127.0.0.1:${port}/`)).status).toBe(403);
      expect((await viaProxy(proxy, `http://[::1]:${port}/`)).status).toBe(403);
      expect((await viaProxy(proxy, `http://no-existe.example.com:${port}/`)).status).toBe(403);
      expect(hits).toEqual([]);
    } finally {
      await proxy.close();
    }
  });

  it('CONNECT a destino privado recibe 403 (HTTPS y WebSocket no esquivan la guarda)', async () => {
    const proxy = await startGuardProxy({ resolve: async () => ['169.254.169.254'] });
    try {
      expect(await connectVia(proxy, 'meta.example.com:443')).toContain('403');
      expect(await connectVia(proxy, `127.0.0.1:${port}`)).toContain('403');
      expect(hits).toEqual([]);
    } finally {
      await proxy.close();
    }
  });

  it('escucha solo en loopback con puerto efimero y se cierra', async () => {
    const proxy = await startGuardProxy({ resolve: async () => [] });
    expect(proxy.url).toBe(`http://127.0.0.1:${proxy.port}`);
    expect(proxy.port).toBeGreaterThan(0);
    await proxy.close();
    await expect(viaProxy(proxy, 'http://x.example.com/')).rejects.toThrow();
  });

  it('con allowPrivate (solo sandbox) reenvia: el camino feliz funciona', async () => {
    const proxy = await startGuardProxy({ allowPrivate: true });
    try {
      const r = await viaProxy(proxy, `http://127.0.0.1:${port}/ok`);
      expect(r.status).toBe(200);
      expect(r.body).toBe('local-secreto');
    } finally {
      await proxy.close();
      hits.length = 0;
    }
  });

  it('el interruptor PA_BROWSER_GUARD_PROXY apaga el proxy', () => {
    expect(guardProxyEnabled({})).toBe(true);
    expect(guardProxyEnabled({ PA_BROWSER_GUARD_PROXY: '0' })).toBe(false);
    expect(guardProxyEnabled({ PA_BROWSER_GUARD_PROXY: 'off' })).toBe(false);
  });
});
