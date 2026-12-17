import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Inbound } from '../src/channels/types.js';
import { browserSitesReply } from '../src/daemon/browser-sites.js';

const dm: Inbound = {
  channel: 'telegram',
  account: 'main',
  chatId: '42',
  userId: '42',
  text: '/permisos sitios',
  authorised: true,
  messageId: '9',
  receivedAt: new Date(0).toISOString(),
};
const origin = 'https://ejemplo.test:8443';
const request = `revocar ${origin}`;
const scope = 'telegram:main:42#main';

function setup() {
  const sitePermissions = vi.fn((_scope: string) => [
    { origin, scope: 'always' as const, expiresAt: Date.UTC(2026, 11, 17, 10, 30) },
  ]);
  const revokeOrigin = vi.fn((_scope: string, _origin: string) => true);
  const browser = { sitePermissions, revokeOrigin, automaticNavigation: false };
  const deps = {
    ownerId: 42,
    account: 'main',
    activeTopic: vi.fn<() => string | undefined>(),
    replyThread: vi.fn<() => string | undefined>(),
    browserFor: vi.fn(() => browser),
  };
  const run = (args = '', patch: Partial<Inbound> = {}) =>
    browserSitesReply({ ...dm, ...patch }, args, deps);
  return { browser, deps, run };
}

describe('permisos de navegación: solo dueño, hilo identificado y origen canónico', () => {
  it('lista y revoca en el hilo del dueño, sin exponer claves ni identificadores', () => {
    const { run, browser, deps } = setup();
    const list = run();
    expect(list.scope).toBe(scope);
    expect(list.text).toContain(origin);
    expect(list.text).toContain('Siempre hasta');
    expect(list.text).toContain('11:30:00');
    expect(list.text).not.toContain(scope);
    expect(browser.sitePermissions).toHaveBeenCalledWith(scope);
    expect(browser.revokeOrigin).not.toHaveBeenCalled();
    expect(run(request).text).toContain('solo en este hilo');
    expect(browser.revokeOrigin).toHaveBeenCalledExactlyOnceWith(scope, origin);
    expect(deps.browserFor).toHaveBeenCalledWith(scope);
  });

  it.each([
    { userId: '7' },
    { chatId: '7' },
    { chatId: '-42' },
    { account: 'otra' },
    { authorised: false },
    { isGroup: true },
    { channel: 'web' },
    { forwardedFrom: 'otro chat' },
    { threadId: '7#otro' },
  ] as Partial<Inbound>[])('no toca el navegador si no es el dueño en su cuenta: %j', (patch) => {
    const { run, deps } = setup();
    for (const args of ['', request]) {
      const result = run(args, patch);
      expect(result.scope).toBeUndefined();
      expect(result.text).not.toContain(origin);
    }
    expect(deps.browserFor).not.toHaveBeenCalled();
    expect(deps.activeTopic).not.toHaveBeenCalled();
  });

  it.each([
    'https://ejemplo.test/privado',
    'https://ejemplo.test/?dato=privado',
    'https://ejemplo.test?dato=privado',
    'https://ejemplo.test#privado',
    'https://privado@ejemplo.test',
    'https://ejemplo.test/..',
    'https://ejemplo.test:443',
    'https://*.ejemplo.test',
    'ejemplo.test',
    'https://ejemplo.test otro',
    'https://ejemplo.test\\privado',
    'file:///privado',
    'todo',
  ])('rechaza la entrada ambigua %s sin repetirla ni abrir el perfil', (bad) => {
    const { run, deps } = setup();
    expect(run(`revocar ${bad}`).text).not.toContain('privado');
    expect(deps.browserFor).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    'telegram:otra:42#main',
    'telegram:main:7#main',
    'telegram:main:42#otro#extra',
  ])('no cae en main si el hilo de la respuesta es inválido: %s', (reply) => {
    const { run, deps } = setup();
    deps.replyThread.mockReturnValue(reply);
    expect(run(request, { replyToMessageId: '6' }).text).toContain('identificar');
    expect(deps.browserFor).not.toHaveBeenCalled();
  });

  it('respeta tema, hilo de foro y respuesta guardada; ante conflicto no revoca', () => {
    const { run, browser, deps } = setup();
    run(request, { threadId: '8' });
    expect(browser.revokeOrigin).toHaveBeenLastCalledWith('telegram:main:42:8#t8', origin);
    deps.replyThread.mockReturnValue('telegram:main:42#m1');
    run(request, { replyToMessageId: '6' });
    expect(browser.revokeOrigin).toHaveBeenLastCalledWith('telegram:main:42#m1', origin);
    deps.activeTopic.mockReturnValue('viaje');
    expect(run(request, { replyToMessageId: '6' }).scope).toBeUndefined();
    expect(browser.revokeOrigin).toHaveBeenCalledTimes(2);
    run(request);
    expect(browser.revokeOrigin).toHaveBeenLastCalledWith('telegram:main:42#viaje', origin);
  });

  it('distingue un origen ausente, un fallo y el control automático sin revelar errores internos', () => {
    const { run, browser } = setup();
    browser.automaticNavigation = true;
    browser.revokeOrigin.mockReturnValueOnce(false);
    expect(run(request).text).toContain('No había');
    expect(run(request).text).toContain('automático');
    browser.revokeOrigin.mockImplementation(() => {
      throw new Error('privado');
    });
    const failed = run(request).text;
    expect(failed).toContain('No he podido');
    expect(failed).not.toContain('privado');
  });

  it('no corta los orígenes largos y la lista tiene continuación', () => {
    const { run, browser } = setup();
    browser.sitePermissions.mockReturnValue(
      Array.from({ length: 10 }, (_, i) => ({
        origin: `https://${i}.${'a'.repeat(60)}.ejemplo.test`,
        scope: 'always',
        expiresAt: Date.now() + 1_000,
      })),
    );
    expect(run().text).toContain('/permisos sitios 2');
    expect(run().text).not.toContain('https://9.');
    expect(run('2').text).toContain('https://9.');
  });

  it('está cableado como subcomando del dueño y no cita la URL de entrada', () => {
    const cli = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');
    const start = cli.indexOf('const cmdPermisos =');
    const end = cli.indexOf("if (permisosSub === 'preguntar')", start);
    const command = cli.slice(start, end);
    expect(command).toContain('isOwnerDm(inbound, vigilanteOwnerId)');
    expect(command).toContain("if (permisosSub === 'sitios')");
    expect(command).toContain('browserSitesReply(');
    expect(command).toContain('quote: false');
    expect(command).toContain('threadForSentIds(');
  });
});
