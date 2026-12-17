import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkUpload,
  safeDownloadName,
  uploadApprovalLine,
  uploadStillAsApproved,
} from '../src/browser/files.js';
import {
  DOMAIN_GRANT_TTL_MS,
  DOMAIN_GRANTS_FILE,
  makeGrant,
  parseGrants,
  pruneGrants,
  revokeGrant,
} from '../src/browser/grants.js';
import { BrowserService, domainCovers } from '../src/browser/service.js';
import { configurarAdjuntos } from '../src/mail/adjuntos.js';
import { BROWSER_FREE_ACTIONS, Gate } from '../src/permissions.js';
import { describeBrowser } from './helpers/real-browser.js';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'pa-browser-ficheros-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  configurarAdjuntos(null);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('grants de dominio con caducidad', () => {
  it('no interpreta un sí antiguo sin modalidad como «Siempre»', () => {
    const now = 1_000_000;
    const row = {
      host: 'ejemplo.es',
      origin: 'https://ejemplo.es',
      grantedAt: now,
      expiresAt: now + DOMAIN_GRANT_TTL_MS,
    };
    expect(
      parseGrants(['Ejemplo.es', 'www.renfe.com', 42, row, { ...row, scope: 'once' }], now),
    ).toEqual([]);
    expect(parseGrants([{ ...row, scope: 'always' }], now)).toEqual([{ ...row, scope: 'always' }]);
  });

  it('descarta caducadas y caducidades absurdas', () => {
    const now = 10 * DOMAIN_GRANT_TTL_MS;
    expect(
      parseGrants(
        [
          {
            scope: 'always',
            origin: 'https://viejo.es',
            host: 'viejo.es',
            grantedAt: 0,
            expiresAt: DOMAIN_GRANT_TTL_MS,
          },
          {
            scope: 'always',
            host: 'eterno.es',
            origin: 'https://eterno.es',
            grantedAt: now,
            expiresAt: now + 100 * DOMAIN_GRANT_TTL_MS,
          },
          {
            scope: 'always',
            host: 'vivo.es',
            origin: 'https://vivo.es',
            grantedAt: now,
            expiresAt: now + DOMAIN_GRANT_TTL_MS,
          },
        ],
        now,
      ).map((g) => g.host),
    ).toEqual(['vivo.es']);
  });

  it('podar y revocar quitan también los subdominios concedidos', () => {
    const now = Date.now();
    const map = new Map(
      ['ejemplo.es', 'cuenta.ejemplo.es', 'otro.es'].map((h) => {
        const g = makeGrant(h, now);
        if (!g) throw new Error(h);
        return [g.host, g] as const;
      }),
    );
    expect(revokeGrant(map, 'ejemplo.es', domainCovers)).toEqual([
      'cuenta.ejemplo.es',
      'ejemplo.es',
    ]);
    expect([...map.keys()]).toEqual(['otro.es']);
    expect(pruneGrants(map, now + DOMAIN_GRANT_TTL_MS + 1)).toBe(true);
    expect(map.size).toBe(0);
  });

  it('el servicio lista y revoca sin sesión abierta, persistiendo', () => {
    const profilesDir = tmp();
    const now = Date.now();
    writeFileSync(
      join(profilesDir, DOMAIN_GRANTS_FILE),
      JSON.stringify({
        chat1: [makeGrant('ejemplo.es', now), makeGrant('cuenta.ejemplo.es', now)],
        chat2: [makeGrant('renfe.com', now)],
      }),
    );
    const service = new BrowserService({
      profilesDir,
      policy: { approve: async () => false },
    });
    expect(service.grantedDomains('chat1')).toEqual(['cuenta.ejemplo.es', 'ejemplo.es']);
    expect(service.revokeDomain('chat1', 'ejemplo.es')).toEqual([
      'cuenta.ejemplo.es',
      'ejemplo.es',
    ]);
    expect(service.grantedDomains('chat1')).toEqual([]);
    // El otro ámbito no se toca, ni se renueva su caducidad.
    const saved = JSON.parse(readFileSync(join(profilesDir, DOMAIN_GRANTS_FILE), 'utf8'));
    expect(saved.chat1).toEqual([]);
    expect(saved.chat2[0].host).toBe('renfe.com');
    expect(saved.chat2[0].expiresAt).toBe(now + DOMAIN_GRANT_TTL_MS);
  });
});

describe('nombre de descarga saneado', () => {
  it.each([
    ['factura.pdf', 'factura.pdf'],
    ['../../etc/passwd', 'passwd'],
    ['..\\..\\Windows\\evil.pdf', 'evil.pdf'],
    ['.oculto.pdf', 'oculto.pdf'],
    ['factura.pdf.exe', null],
    ['programa.msi', null],
    ['script.ps1', null],
    ['factura.exe.pdf', 'factura-exe.pdf'],
    ['', null],
    ['...', null],
  ])('%s -> %s', (input, expected) => {
    expect(safeDownloadName(input)).toBe(expected);
  });
});

describe('subida cercada como los adjuntos de correo', () => {
  const setup = () => {
    const root = tmp();
    const docs = join(root, 'Documents');
    const state = join(root, 'state');
    const creados = join(state, 'creados');
    mkdirSync(docs, { recursive: true });
    mkdirSync(creados, { recursive: true });
    configurarAdjuntos({ creadosDir: creados, stateDir: state, roots: [docs] });
    return { root, docs, state };
  };

  it('acepta de Documentos y rechaza secretos e internos', () => {
    const { docs, state } = setup();
    writeFileSync(join(docs, 'justificante.pdf'), 'pdf');
    writeFileSync(join(docs, 'clave.pem'), 'secreto');
    writeFileSync(join(state, 'vault.enc'), 'secreto');
    expect(checkUpload('justificante.pdf').ok).toBe(true);
    expect(checkUpload(join(docs, 'clave.pem')).ok).toBe(false);
    expect(checkUpload(join(state, 'vault.enc')).ok).toBe(false);
    expect(checkUpload('/etc/passwd').ok).toBe(false);
  });

  it('sin foto de aprobación no sube, y si cambia tras aprobar tampoco', () => {
    const { docs } = setup();
    const file = join(docs, 'justificante.pdf');
    writeFileSync(file, 'pdf');
    expect(uploadStillAsApproved('justificante.pdf').ok).toBe(false);
    const line = uploadApprovalLine('justificante.pdf');
    expect(line).toContain('justificante.pdf');
    expect(uploadStillAsApproved('justificante.pdf').ok).toBe(true);
    // Segunda vez sin aprobar de nuevo: la foto se gastó.
    expect(uploadStillAsApproved('justificante.pdf').ok).toBe(false);
    uploadApprovalLine('justificante.pdf');
    writeFileSync(file, 'pdf cambiado y mas largo');
    expect(uploadStillAsApproved('justificante.pdf').ok).toBe(false);
  });
});

describe('aprobación por acción sensible en el navegador', () => {
  const call = (args: Record<string, unknown>) => ({ tool: 'browser', args, actor: 'a' });
  const makeGate = (asked: string[], opts: { fullControl?: boolean } = {}) =>
    new Gate({
      allow: ['read'],
      allowActions: [...BROWSER_FREE_ACTIONS],
      fullControl: opts.fullControl ?? false,
      approver: (c) => {
        asked.push(String(c.args.action));
        return true;
      },
    });

  it.each([
    ['fill de vault', { action: 'fill', selector: '#p', secret_key: 'site:ejemplo.es:password' }],
    ['download', { action: 'download', selector: '#d', _target: 'a | Descargar PDF' }],
    ['upload', { action: 'upload', selector: '#f', file: 'justificante.pdf' }],
  ])('%s pregunta cada vez: ni memo, ni siempre, ni control total', async (_n, args) => {
    const asked: string[] = [];
    const gate = makeGate(asked, { fullControl: true });
    gate.setScope('s', 'browser', 'always');
    expect((await gate.check('s', call(args))).verdict).toBe('allow');
    expect((await gate.check('s', call(args))).verdict).toBe('allow');
    expect(asked).toHaveLength(2);
  });

  it('una acción libre sigue sin preguntar', async () => {
    const asked: string[] = [];
    const gate = makeGate(asked);
    const d = await gate.check('s', call({ action: 'snapshot' }));
    expect(d.verdict).toBe('allow');
    expect(asked).toEqual([]);
  });
});

describeBrowser('descarga y subida reales en Chromium', () => {
  it('descarga a la carpeta acotada y pone el fichero en el input', async () => {
    const { createServer } = await import('node:http');
    const server = createServer((req, res) => {
      if (req.url === '/fichero') {
        res.writeHead(200, {
          'content-type': 'application/pdf',
          'content-disposition': 'attachment; filename="factura.pdf"',
        });
        res.end('%PDF-falso');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(
        '<a id="dl" href="/fichero">Descargar factura</a>' +
          '<input id="up" type="file" aria-label="Justificante">',
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const profilesDir = tmp();
    const service = new BrowserService({
      profilesDir,
      policy: { autoApprove: true, allowPrivateHosts: true, approve: async () => true },
    });
    try {
      const port = (server.address() as { port: number }).port;
      await service.open('chat', `http://127.0.0.1:${port}/`);
      const dl = await service.download('chat', '#dl');
      expect(dl.ok).toBe(true);
      if (dl.ok) {
        expect(dl.name).toBe('factura.pdf');
        expect(readFileSync(dl.path, 'utf8')).toBe('%PDF-falso');
        expect(dl.path.startsWith(join(profilesDir, 'descargas'))).toBe(true);
        const up = await service.upload('chat', '#up', dl.path);
        expect(up.ok).toBe(true);
        const check = await service.execJs(
          'chat',
          "return document.querySelector('#up').files[0]?.name ?? 'sin fichero'",
        );
        expect(check.text).toContain('factura.pdf');
      }
    } finally {
      await service.closeAll().catch(() => undefined);
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 60_000);
});

describe('herramienta browser: gateHint de ficheros', () => {
  it('upload enseña el fichero exacto y download el destino acotado', async () => {
    const { createBrowserTool } = await import('../src/tools/browser.js');
    const root = tmp();
    const docs = join(root, 'Documents');
    mkdirSync(docs, { recursive: true });
    writeFileSync(join(docs, 'justificante.pdf'), 'pdf');
    configurarAdjuntos({
      creadosDir: join(root, 'creados'),
      stateDir: join(root, 'state'),
      roots: [docs],
    });
    const fake = {
      describeTarget: async () => 'input | file | Justificante',
      describeContext: async () => '',
      summarisePage: async () => '',
    };
    const tool = createBrowserTool(fake as never, () => 'chat');
    const up = await tool.gateHint({
      action: 'upload',
      selector: '#up',
      file: 'justificante.pdf',
    });
    expect(up).toContain('justificante.pdf');
    expect(up).toContain('Documents');
    const dl = await tool.gateHint({ action: 'download', selector: '#dl' });
    expect(dl).toContain('carpeta acotada');
  });
});
