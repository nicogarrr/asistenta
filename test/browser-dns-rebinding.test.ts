import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeBrowser } from './helpers/real-browser.js';

// Pentest vectores 19/21/22: DNS rebinding. La guarda resuelve el nombre en Node (aqui
// simulado: «publico»), pero Chromium resuelve por su cuenta y aqui lo hacemos caer en
// 127.0.0.1 (--host-resolver-rules). El navegador NO debe llegar al servicio local.
// El DNS «público» lo pone el setup de la suite (test/helpers/dns-publico.ts).
vi.mock('playwright', async (importOriginal) => {
  const real = await importOriginal<typeof import('playwright')>();
  const chromium = new Proxy(real.chromium, {
    get(target, prop, receiver) {
      if (prop === 'launchPersistentContext') {
        return (dir: string, opts: { args?: string[] }) =>
          target.launchPersistentContext(dir, {
            ...opts,
            args: [...(opts.args ?? []), '--host-resolver-rules=MAP rebind.example.com 127.0.0.1'],
          } as never);
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { ...real, chromium, default: { ...real, chromium } };
});

import { BrowserService } from '../src/browser/service.js';

// Abre un Chromium de verdad: solo con PA_TEST_REAL_BROWSER=1 (la puerta lo
// activa si hay Chromium de Playwright; si no, queda omitido y declarado).
describeBrowser('el navegador no cae en DNS rebinding hacia el propio PC', () => {
  const previousSwitch = process.env.PA_BROWSER_GUARD_PROXY;
  const root = mkdtempSync(join(tmpdir(), 'pa-rebind-'));
  let server: Server;
  let port = 0;
  const hits: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      res.setHeader('content-type', 'text/html');
      res.end('<title>PANEL-LOCAL-SECRETO</title><h1>panel local</h1>');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    if (previousSwitch === undefined) delete process.env.PA_BROWSER_GUARD_PROXY;
    else process.env.PA_BROWSER_GUARD_PROXY = previousSwitch;
    server.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('con el proxy guardian: el nombre se resuelve a 127.0.0.1 en el proxy y NO llega ni la primera peticion', async () => {
    delete process.env.PA_BROWSER_GUARD_PROXY;
    hits.length = 0;
    const service = new BrowserService({
      policy: { approve: async () => true },
      profilesDir: join(root, 'profiles-proxy'),
      guardProxyResolve: async () => ['127.0.0.1'],
    });
    let result: unknown;
    try {
      result = await service.open('t#2', `http://rebind.example.com:${port}/`);
    } catch (e) {
      result = e;
    } finally {
      await service.closeAll().catch(() => undefined);
    }
    expect(hits).toEqual([]);
    expect(JSON.stringify(result instanceof Error ? result.message : result)).not.toContain(
      'PANEL-LOCAL-SECRETO',
    );
  }, 60_000);

  it('sin proxy (PA_BROWSER_GUARD_PROXY=0): segunda capa por la IP real de la conexion; un nombre que la guarda ve publico y Chromium resuelve a 127.0.0.1 no llega al servicio local', async () => {
    process.env.PA_BROWSER_GUARD_PROXY = '0';
    hits.length = 0;
    const service = new BrowserService({
      policy: { approve: async () => true },
      profilesDir: join(root, 'profiles'),
    });
    let result: unknown;
    try {
      result = await service.open('t#1', `http://rebind.example.com:${port}/`);
    } catch (e) {
      result = e;
    } finally {
      await service.close('t#1').catch(() => undefined);
    }
    expect(JSON.stringify(result instanceof Error ? result.message : result)).not.toContain(
      'PANEL-LOCAL-SECRETO',
    );
    // Limite declarado: Chromium resuelve solo, asi que la PRIMERA peticion GET llega al
    // servicio local antes de poder comprobar a donde conecto. Lo que no puede pasar es que
    // la pagina se devuelva al agente ni que se repita.
    expect(hits.length).toBeLessThanOrEqual(1);
    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toMatch(/DNS rebinding/);
  }, 60_000);
});
