import { describe, expect, it } from 'vitest';
import { Gate, type ToolCall } from '../src/permissions.js';

const FILE = 'C:\\Claves\\notas-vault.txt';
const sh = (command: string): ToolCall => ({ tool: 'shell', args: { command }, actor: 'me' });

function gate(o: { fullControl?: boolean; window?: boolean; file?: string[] }) {
  let asked = 0;
  const g = new Gate({
    fullControl: o.fullControl ?? false,
    grantWindowMs: o.window ? 60_000 : 0,
    secretPaths: [FILE],
    secretFiles: o.file ?? [FILE],
    approver: () => {
      asked++;
      return true;
    },
  });
  return { g, asked: () => asked };
}

const ORDENES = [
  'cat $PA_SECRETS_FILE',
  'Get-Content $env:PA_SECRETS_FILE',
  'type %PA_SECRETS_FILE%',
  'cat /home/nico/.local/share/pa/secrets.json',
  'type secrets.json',
  'cat C:\\Claves\\notas-vault.txt',
  'cat C:/Claves/NOTAS-VAULT.txt',
  'cat notas-vault.txt',
];

describe('el shell no lee el fichero de secretos sin preguntar', () => {
  for (const orden of ORDENES) {
    it(`con control total pregunta: ${orden}`, async () => {
      const { g, asked } = gate({ fullControl: true });
      await g.check('s', sh(orden));
      expect(asked()).toBe(1);
    });
    it(`sin control total y con ventana de aprobación abierta pregunta: ${orden}`, async () => {
      const { g, asked } = gate({ window: true });
      await g.check('s', sh('echo hola > a.txt'));
      const antes = asked();
      await g.check('s', sh(orden));
      expect(asked()).toBe(antes + 1);
    });
  }

  for (const orden of ORDENES) {
    it(`sin control total ni ventana (lectura «segura» incluida) pregunta: ${orden}`, async () => {
      const { g, asked } = gate({});
      await g.check('s', sh(orden));
      expect(asked()).toBe(1);
    });
  }

  it('fichero de nombre corto (a.js): solo lo delata la ruta completa, con / o con \\ y en mayúsculas', async () => {
    for (const orden of ['cat C:\\k\\a.js', 'cat C:/k/a.js', 'cat C:/K/A.JS']) {
      const { g, asked } = gate({ fullControl: true, file: ['C:\\k\\a.js'] });
      await g.check('s', sh(orden));
      expect(asked(), orden).toBe(1);
    }
    const { g, asked } = gate({ fullControl: true, file: ['C:\\k\\a.js'] });
    await g.check('s', sh('cat C:\\otra\\a.js'));
    expect(asked()).toBe(0);
  });

  it('umbral exacto del nombre suelto: 5 caracteres (ab.js) basta; 4 (a.js) exige la ruta completa', async () => {
    const cinco = gate({ fullControl: true, file: ['C:\\k\\ab.js'] });
    await cinco.g.check('s', sh('cat C:\\otra\\ab.js'));
    expect(cinco.asked()).toBe(1);
    const cuatro = gate({ fullControl: true, file: ['C:\\k\\a.js'] });
    await cuatro.g.check('s', sh('cat C:\\otra\\a.js'));
    expect(cuatro.asked()).toBe(0);
  });

  it('sin la opción secretFiles, el nombre secrets.json y la variable siguen preguntando', async () => {
    const { g, asked } = gate({ fullControl: true, file: [] });
    await g.check('s', sh('cat $PA_SECRETS_FILE'));
    await g.check('s', sh('type secrets.json'));
    expect(asked()).toBe(2);
  });

  it('una orden normal con control total no pregunta', async () => {
    const { g, asked } = gate({ fullControl: true });
    for (const o of ['echo ok', 'cat C:\\otro\\notas.txt', 'git status']) await g.check('s', sh(o));
    expect(asked()).toBe(0);
  });
});

describe('el Gate del daemon lleva el fichero de secretos hasta el shell', () => {
  it('con PA_SECRETS_FILE a un nombre propio, `cat` de ese nombre pregunta aunque haya control total y lectura «segura»', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { createDaemonGate } = await import('../src/daemon/gate.js');
    const dir = mkdtempSync(join(tmpdir(), 'gsf-'));
    const old = process.env.PA_SECRETS_FILE;
    process.env.PA_SECRETS_FILE = join(dir, 'llavero-personal.dat');
    try {
      for (const fullControl of [true, false]) {
        let asked = 0;
        const g = createDaemonGate({
          threadKey: 'c#1',
          dbPath: join(dir, 'approvals.db'),
          fullControl,
          ownerChat: true,
          ask: async () => {
            asked++;
            return 'once';
          },
        } as never);
        await g.check('s', sh('cat llavero-personal.dat'));
        expect(asked, `fullControl=${fullControl}`).toBe(1);
      }
    } finally {
      if (old === undefined) delete process.env.PA_SECRETS_FILE;
      else process.env.PA_SECRETS_FILE = old;
    }
  });
});
