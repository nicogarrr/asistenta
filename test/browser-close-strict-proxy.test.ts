import { mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { expect, vi } from 'vitest';
import { BrowserService } from '../src/browser/service.js';
import { itBrowser } from './helpers/real-browser.js';

// Auditor 5 sobre #2489: si el cierre estricto de una sesion falla, el proxy guardian
// debe cerrarse igualmente (antes el await de las sesiones lo saltaba).
function puertoAbierto(port: number): Promise<boolean> {
  return new Promise((ok) => {
    const s = connect(port, '127.0.0.1', () => {
      s.destroy();
      ok(true);
    });
    s.on('error', () => ok(false));
  });
}

vi.mock('node:dns/promises', () => ({
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}));

itBrowser(
  'closeAll(strict) cierra el proxy guardian aunque falle el cierre de una sesion',
  async () => {
    delete process.env.PA_BROWSER_GUARD_PROXY;
    const root = mkdtempSync(join(tmpdir(), 'pa-strict-proxy-'));
    const originals: Array<() => Promise<void>> = [];
    let proxyPort = 0;
    const launch = chromium.launchPersistentContext.bind(chromium);
    const spy = vi
      .spyOn(chromium, 'launchPersistentContext')
      .mockImplementation(async (dir, options) => {
        const server = options?.proxy?.server;
        if (server) proxyPort = Number(new URL(server).port);
        const context = await launch(dir, options);
        originals.push(context.close.bind(context));
        vi.spyOn(context, 'close').mockRejectedValue(new Error('fixture context close failed'));
        return context;
      });
    try {
      const service = new BrowserService({
        profilesDir: root,
        policy: { autoApprove: true, adSkipIntervalMs: 0, approve: async () => true },
        guardProxyResolve: async () => ['127.0.0.1'],
      });
      await service.open('strict', 'http://rebind.example.com/').catch((e) => e);
      expect(proxyPort).toBeGreaterThan(0);
      expect(await puertoAbierto(proxyPort)).toBe(true);
      await expect(service.closeAll(true)).rejects.toThrow('cierre del navegador');
      expect(await puertoAbierto(proxyPort)).toBe(false);
    } finally {
      spy.mockRestore();
      for (const close of originals) await close();

      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);
