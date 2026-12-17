import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOMAIN_GRANT_TTL_MS, DOMAIN_GRANTS_FILE } from '../src/browser/grants.js';
import { BrowserService } from '../src/browser/service.js';
import type { ApprovalChoice } from '../src/channels/telegram.js';
import { askDomain } from '../src/daemon/browser-approval.js';
import { browserSitesReply } from '../src/daemon/browser-sites.js';

// Sin red ni Chromium. Cada goto pasa por la ruta de documentos del BrowserService
// real; la misma navegación debe consumir una sola respuesta, nunca dos.
const run = vi.hoisted(() => ({ redirects: [] as string[], fail: false }));
vi.mock('playwright', () => ({
  chromium: {
    launchPersistentContext: async () => {
      let route: (r: unknown) => Promise<void>;
      function page() {
        let current = 'about:blank';
        const frame = {};
        return {
          on() {},
          async addInitScript() {},
          async addScriptTag() {},
          mainFrame: () => frame,
          url: () => current,
          isClosed: () => false,
          async title() {
            return 'Sitio de prueba';
          },
          async goto(url: string) {
            if (run.fail) throw new Error('corte');
            for (const to of [url, ...run.redirects.splice(0)]) {
              const request = {
                url: () => new URL(to).href.split('#')[0],
                frame: () => frame,
                resourceType: () => 'document',
                isNavigationRequest: () => true,
              };
              await route({
                request: () => request,
                continue() {
                  current = to;
                },
                abort() {
                  throw new Error('rechazada');
                },
              });
            }
            return { status: () => 200 };
          },
        };
      }
      const pages = [page()];
      return {
        on() {},
        setDefaultTimeout() {},
        setDefaultNavigationTimeout() {},
        async close() {},
        route(_path: string, handler: typeof route) {
          route = handler;
        },
        pages: () => pages,
        async newPage() {
          const tab = page();
          pages.push(tab);
          return tab;
        },
      };
    },
  },
}));

const A = 'telegram:main:42#principal';
const url = 'https://ejemplo.test/ruta?q=x#detalle';
const services: BrowserService[] = [];
const once = { approved: true, scope: 'once' } as const;
const session = { approved: true, scope: 'session' } as const;
const always = { approved: true, scope: 'always' } as const;
const deny = { approved: false, scope: 'once' } as const;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pa-host-scope-'));
  run.redirects = [];
  run.fail = false;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(services.splice(0).map((s) => s.closeAll()));
  rmSync(dir, { recursive: true, force: true });
});

function make(...choices: ApprovalChoice[]) {
  const offerApproval = vi.fn(
    async (_id: string, _chatId: string, _question: string) => choices.shift() ?? deny,
  );
  const service = new BrowserService({
    profilesDir: dir,
    policy: {
      allowPrivateHosts: true,
      adSkipIntervalMs: 0,
      approve: (_scope, host, reason, origin) =>
        askDomain({ offerApproval }, '42', host, reason, origin),
    },
  });
  services.push(service);
  return { service, offerApproval };
}

describe('consentimiento de navegación desde el daemon', () => {
  it.each([once, session])(
    '$scope no persiste al cerrar ni al guardar otro sitio',
    async (choice) => {
      const { service, offerApproval } = make(choice, always);
      await service.open(A, url);
      expect(offerApproval).toHaveBeenCalledTimes(1);
      await service.open(A, 'https://otro.test');
      await service.close(A);
      const fresh = make();
      expect(fresh.service.grantedDomains(A)).toEqual(['otro.test']);
      await expect(fresh.service.open(A, url)).rejects.toThrow(/autoriz/);
      expect(fresh.offerApproval).toHaveBeenCalledTimes(1);
    },
  );

  it('una vez no cubre otra navegación, ni en la misma pestaña ni en otra', async () => {
    const { service, offerApproval } = make(once, once);
    await service.open(A, url);
    await service.newTab(A, url);
    await expect(service.open(A, url)).rejects.toThrow(/autoriz/);
    expect(offerApproval).toHaveBeenCalledTimes(3);
  });

  it('el permiso se consume incluso si goto falla antes de la ruta', async () => {
    const { service } = make(once);
    run.fail = true;
    await expect(service.open(A, url)).rejects.toThrow('corte');
    run.fail = false;
    await expect(service.open(A, url)).rejects.toThrow(/autoriz/);
  });

  it('otro documento del mismo host no puede reutilizar la respuesta', async () => {
    const { service, offerApproval } = make(once);
    run.redirects.push('https://ejemplo.test/otra');
    await expect(service.open(A, url)).rejects.toThrow('rechazada');
    expect(offerApproval).toHaveBeenCalledTimes(2);
  });

  it('un salto aprobado una vez no deja permisos para ninguno de los dos hosts', async () => {
    const { service, offerApproval } = make(once, once);
    run.redirects.push('https://otro.test/fin');
    expect((await service.open(A, url)).url).toBe('https://otro.test/fin');
    expect(offerApproval).toHaveBeenCalledTimes(2);
    expect(service.grantedDomains(A)).toEqual([]);
  });

  it('por ahora caduca en 90 s, sin prórroga por uso', async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const { service, offerApproval } = make(session);
    await service.open(A, url);
    clock.mockReturnValue(now + 89_999);
    await service.open(A, url);
    expect(offerApproval).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(now + 90_000);
    await expect(service.open(A, url)).rejects.toThrow(/autoriz/);
  });

  it('siempre muestra el alcance, sobrevive al reinicio y no salta de host, cuenta o hilo', async () => {
    const { service, offerApproval } = make(always);
    await service.open(A, url);
    await service.closeAll();
    const fresh = make();
    await fresh.service.open(A, url);
    expect(fresh.offerApproval).not.toHaveBeenCalled();
    for (const [key, other] of [
      [A, 'https://cuenta.ejemplo.test/'],
      [A, 'https://www.ejemplo.test/'],
      [A, 'https://otro.test/'],
      [A, 'http://ejemplo.test/'],
      [A, 'https://ejemplo.test:8443/'],
      ['telegram:main:42#otro', url],
      ['telegram:otra:42#principal', url],
      ['telegram:main:43#principal', url],
    ] as const) {
      await expect(fresh.service.open(key, other)).rejects.toThrow(/autoriz/);
    }
    const question = offerApproval.mock.calls[0]?.[2];
    expect(question).toContain('ejemplo.test');
    expect(question).toContain('90 días');
    expect(question).toContain('/permisos sitios');
    expect(question).toContain('90 s');
    expect(question).not.toContain('q=x');
    expect(question).toContain('este hilo');
    expect(fresh.service.listDomainGrants(A)).toHaveLength(1);
  });

  it('caduca en disco y en sesión; no reaparece al cerrar otra instancia', async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const { service } = make(always);
    await service.open(A, url);
    clock.mockReturnValue(now + DOMAIN_GRANT_TTL_MS);
    await expect(service.open(A, url)).rejects.toThrow(/autoriz/);
    expect(make().service.grantedDomains(A)).toEqual([]);
  });

  it('una revocación en otra instancia corta el permiso y el cierre no lo restaura', async () => {
    const { service } = make(always);
    await service.open(A, url);
    expect(make().service.revokeDomain(A, 'ejemplo.test')).toEqual(['ejemplo.test']);
    await expect(service.open(A, url)).rejects.toThrow(/autoriz/);
    await service.close(A);
    expect(make().service.grantedDomains(A)).toEqual([]);
  });

  it.each(['cierre', 'revocación'])(
    'si llega un Siempre tras %s, no surte efecto',
    async (cancel) => {
      const { service, offerApproval } = make();
      const waiting = Promise.withResolvers<ApprovalChoice>();
      offerApproval.mockImplementationOnce(() => waiting.promise);
      const visit = service.open(A, url);
      await vi.waitFor(() => expect(offerApproval).toHaveBeenCalledOnce());
      if (cancel === 'cierre') await service.close(A);
      else service.revokeDomain(A, 'ejemplo.test');
      waiting.resolve(always);
      await expect(visit).rejects.toThrow(/autoriz/);
      expect(make().service.grantedDomains(A)).toEqual([]);
    },
  );

  it('un no, incluso si llega etiquetado always, no concede ni escribe nada', async () => {
    const { service } = make({ ...always, approved: false });
    await expect(service.open(A, url)).rejects.toThrow(/autoriz/);
    expect(existsSync(join(dir, DOMAIN_GRANTS_FILE))).toBe(false);
  });

  it('si el archivo no es legible, avisa y nunca guarda un permiso en memoria', async () => {
    const path = join(dir, DOMAIN_GRANTS_FILE);
    writeFileSync(path, '{');
    const { service } = make(always);
    expect((await service.open(A, url)).note).toContain('No he podido guardar');
    await expect(service.open(A, url)).rejects.toThrow(/autoriz/);
    expect(readFileSync(path, 'utf8')).toBe('{');
  });

  it.each([false, true])(
    'ni un sí sin modalidad ni el modo automático se guardan (auto=%s)',
    async (autoApprove) => {
      const service = new BrowserService({
        profilesDir: dir,
        policy: { approve: async () => true, autoApprove, allowPrivateHosts: true },
      });
      services.push(service);
      await service.open(A, url);
      await service.closeAll();
      await expect(make().service.open(A, url)).rejects.toThrow(/autoriz/);
    },
  );

  it('ninguna modalidad levanta el veto de un sitio sensible', async () => {
    const { service, offerApproval } = make(always);
    await expect(service.open(A, 'https://login.microsoftonline.com/')).rejects.toThrow(
      /sensibles/,
    );
    expect(offerApproval).not.toHaveBeenCalled();
  });

  it('los síes antiguos sin modalidad se conservan sin asumir Siempre', async () => {
    const file = join(dir, 'grants.json');
    const old = JSON.stringify({ [A]: ['ejemplo.test'] });
    writeFileSync(file, old);
    const { service } = make(deny, always);
    await expect(service.open(A, url)).rejects.toThrow(/autoriz/);
    await service.open(A, url);
    await service.close(A);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(old);
    expect(make().service.grantedDomains(A)).toEqual(['ejemplo.test']);
  });
});

describe('revocación de permisos de navegador por origen', () => {
  it('el dueño consulta y revoca navegaciones sin revelar la ruta ni afectar al otro origen', async () => {
    const { service, offerApproval } = make(always, session);
    await service.open(A, url);
    await service.open(A, 'https://otro.test/cuenta?dato=privado');
    const dm = {
      channel: 'telegram',
      account: 'main',
      chatId: '42',
      userId: '42',
      authorised: true,
      text: '/permisos sitios',
      messageId: '8',
      receivedAt: new Date(0).toISOString(),
    };
    const command = (args: string) =>
      browserSitesReply(dm, args, {
        ownerId: 42,
        account: 'main',
        activeTopic: () => 'principal',
        replyThread: () => undefined,
        browserFor: () => service,
      });
    const result = command('');
    expect(result.scope).toBe(A);
    expect(result.text).toContain('Siempre hasta');
    expect(result.text).toContain('Por ahora hasta');
    expect(result.text).toContain('https://ejemplo.test');
    expect(result.text).not.toMatch(/q=x|\/ruta|detalle|privado|cuenta/);
    expect(command(`revocar ${url}`).text).not.toContain('q=x');
    expect(service.sitePermissions(A)).toHaveLength(2);
    expect(command('revocar https://ejemplo.test').text).toContain('He retirado');
    await service.open(A, 'https://otro.test');
    expect(offerApproval).toHaveBeenCalledTimes(2);
    await expect(service.open(A, url)).rejects.toThrow(/autoriz/);
    expect(command('').text).not.toContain('`https://ejemplo.test`');
  });

  it('solo retira el protocolo, dominio y puerto elegidos sin tocar otras cuentas ni otros hilos', async () => {
    const target = 'https://ejemplo.test';
    const keep = [
      'http://ejemplo.test',
      'https://ejemplo.test:8443',
      'https://www.ejemplo.test',
      'https://cuenta.ejemplo.test',
    ];
    const others = [
      'telegram:main:42#otro',
      'telegram:otra:42#principal',
      'telegram:main:7#principal',
    ];
    const { service } = make(always, ...keep.map(() => always), ...others.map(() => always));
    for (const origin of [target, ...keep]) await service.open(A, origin);
    for (const other of others) await service.open(other, target);
    const second = make().service;
    expect(second.sitePermissions(A)).toHaveLength(5);
    expect(second.revokeOrigin(A, target)).toBe(true);
    expect(second.revokeOrigin(A, target)).toBe(false);
    await expect(service.open(A, url)).rejects.toThrow(/autoriz/);
    await service.closeAll();
    const fresh = make();
    expect(
      fresh.service
        .sitePermissions(A)
        .map((g) => g.origin)
        .sort(),
    ).toEqual(keep.sort());
    for (const other of others) await fresh.service.open(other, target);
    expect(fresh.offerApproval).not.toHaveBeenCalled();
    await expect(fresh.service.open(A, url)).rejects.toThrow(/autoriz/);
  });

  it('otro servicio del proceso retira el permiso temporal sin dejar nada en disco', async () => {
    const { service } = make(session, session);
    await service.open(A, url);
    await service.open(A, 'https://otro.test');
    const second = make().service;
    expect(second.sitePermissions(A)).toHaveLength(2);
    expect(second.sitePermissions(A)[0]?.scope).toBe('session');
    expect(second.revokeOrigin(A, 'https://ejemplo.test')).toBe(true);
    await expect(service.open(A, url)).rejects.toThrow(/autoriz/);
    await service.open(A, 'https://otro.test');
    expect(existsSync(join(dir, DOMAIN_GRANTS_FILE))).toBe(false);
    await service.close(A);
    expect(second.sitePermissions(A)).toEqual([]);
  });

  it('una respuesta tardía no repone lo retirado; no cancela otro origen', async () => {
    const here = make(),
      other = make();
    const answer = Promise.withResolvers<ApprovalChoice>();
    here.offerApproval.mockImplementationOnce(() => answer.promise);
    other.offerApproval.mockImplementationOnce(() => answer.promise);
    const first = here.service.open(A, url);
    const second = other.service.open(A, 'https://otro.test');
    await vi.waitFor(() => {
      expect(here.offerApproval).toHaveBeenCalledOnce();
      expect(other.offerApproval).toHaveBeenCalledOnce();
    });
    expect(make().service.revokeOrigin(A, 'https://ejemplo.test')).toBe(true);
    answer.resolve(always);
    await expect(first).rejects.toThrow(/autoriz/);
    await second;
    expect(make().service.grantedDomains(A)).toEqual(['otro.test']);
  });

  it('el origen no acepta rutas ni consultas y no reescribe datos ajenos ni archivos ilegibles', async () => {
    const { service } = make(always);
    await service.open(A, url);
    const file = join(dir, DOMAIN_GRANTS_FILE);
    const original = JSON.parse(readFileSync(file, 'utf8'));
    const other = { origin: 'https://otro.test', scope: 'pendiente', futureField: 1 };
    original[A].push(other);
    writeFileSync(file, JSON.stringify(original));
    expect(service.revokeOrigin(A, url)).toBe(false);
    expect(service.revokeOrigin(A, 'https://ejemplo.test')).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))[A]).toEqual([other]);
    writeFileSync(file, '{');
    expect(() => service.sitePermissions(A)).toThrow();
    expect(() => service.revokeOrigin(A, 'https://ejemplo.test')).toThrow();
    expect(readFileSync(file, 'utf8')).toBe('{');
  });
});
