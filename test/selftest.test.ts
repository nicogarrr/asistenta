import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { selftestCommand } from '../src/selftest.js';
import type { SondaResultado } from '../src/selftest-red.js';
import { textoSondas } from '../src/selftest-red.js';

const okSondas = async (): Promise<SondaResultado[]> => [
  { nombre: 'web', estado: 'ok', detalle: 'x' },
];
const vaultOk = async (k: string): Promise<string | undefined> =>
  ({ 'telegram:botToken': 'tok', 'telegram:allowedUserIds': '42' })[k];

describe('pa selftest', () => {
  let dir: string;
  let repo: string;
  let enviados: string[];
  let logs: string[];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pa-selftest-'));
    repo = mkdtempSync(join(tmpdir(), 'pa-selftest-repo-'));
    mkdirSync(join(repo, 'scripts', 'e2e'), { recursive: true });
    writeFileSync(join(repo, 'scripts', 'e2e', 'run.mjs'), '');
    writeFileSync(join(repo, 'scripts', 'e2e', 'bateria-qa.mjs'), '');
    enviados = [];
    logs = [];
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });
  const deps = (over: Record<string, unknown> = {}) => ({
    stateDir: dir,
    repoRoot: repo,
    run: () => 0,
    vaultGet: vaultOk,
    send: async (_c: string, t: string) => {
      enviados.push(t);
    },
    now: () => 10_000_000,
    log: (l: string) => logs.push(l),
    sondas: okSondas,
    ...over,
  });

  it('pasa los umbrales 95/100/0 al runner y deja la salida en <estado>/selftest', async () => {
    let argv: readonly string[] = [];
    const code = await selftestCommand(
      ['--repeats', '5'],
      deps({
        run: (a: readonly string[]) => {
          argv = a;
          return 0;
        },
      }),
    );
    expect(code).toBe(0);
    const j = argv.join(' ');
    expect(j).toContain('--min-global 0.95');
    expect(j).toContain('--min-critical 1');
    expect(j).toContain('--max-flaky 0');
    expect(j).toContain('--repeats 5');
    expect(j).toContain(join(dir, 'selftest'));
    expect(enviados).toEqual([]);
  });

  it('si cumple no avisa; si NO cumple avisa a Nico una vez y el sello se escribe antes', async () => {
    const code = await selftestCommand([], deps({ run: () => 1 }));
    expect(code).toBe(1);
    expect(enviados).toHaveLength(1);
    expect(enviados[0]).toContain('NO CUMPLE');
    expect(existsSync(join(dir, 'selftest', 'selftest-aviso.json'))).toBe(true);
  });

  it('como mucho un aviso por hora; pasada la hora vuelve a avisar', async () => {
    await selftestCommand([], deps({ run: () => 1 }));
    await selftestCommand([], deps({ run: () => 1, now: () => 10_000_000 + 30 * 60_000 }));
    expect(enviados).toHaveLength(1);
    await selftestCommand([], deps({ run: () => 1, now: () => 10_000_000 + 61 * 60_000 }));
    expect(enviados).toHaveLength(2);
  });

  it('un sello con fecha muy futura se ignora (reloj corregido)', async () => {
    mkdirSync(join(dir, 'selftest'), { recursive: true });
    writeFileSync(
      join(dir, 'selftest', 'selftest-aviso.json'),
      JSON.stringify({ last: 10_000_000 + 5 * 3_600_000 }),
    );
    await selftestCommand([], deps({ run: () => 1 }));
    expect(enviados).toHaveLength(1);
  });

  it('si el envío falla el sello ya está escrito: no se repite en la siguiente', async () => {
    const d = deps({
      run: () => 1,
      send: async () => {
        throw new Error('telegram caído');
      },
    });
    await selftestCommand([], d);
    await selftestCommand([], d);
    expect(logs.join('\n')).toContain('Telegram falló');
    expect(
      JSON.parse(readFileSync(join(dir, 'selftest', 'selftest-aviso.json'), 'utf8')).last,
    ).toBe(10_000_000);
  });

  it('--no-aviso no avisa, y una pasada --only se avisa como PARCIAL', async () => {
    await selftestCommand(['--no-aviso'], deps({ run: () => 1 }));
    expect(enviados).toEqual([]);
    await selftestCommand(['--only', 'tv'], deps({ run: () => 1 }));
    expect(enviados[0]).toContain('PARCIAL');
  });

  it('código 2 (batería mal armada) no avisa y no corre las sondas', async () => {
    let sondas = 0;
    const code = await selftestCommand(
      [],
      deps({
        run: () => 2,
        sondas: async () => {
          sondas++;
          return [];
        },
      }),
    );
    expect(code).toBe(2);
    expect(sondas).toBe(0);
    expect(enviados).toEqual([]);
  });

  it('una sonda de red que FALLA con red hace que no cumpla y se avisa; sin red no cuenta', async () => {
    const falla = async (): Promise<SondaResultado[]> => [
      { nombre: 'YouTube', estado: 'fallo', detalle: 'HTTP 403' },
    ];
    expect(await selftestCommand([], deps({ sondas: falla }))).toBe(1);
    expect(enviados[0]).toContain('sondas de red real');
    enviados.length = 0;
    const sinRed = async (): Promise<SondaResultado[]> => [
      { nombre: 'YouTube', estado: 'sin-red', detalle: 'sin internet' },
    ];
    expect(await selftestCommand([], deps({ sondas: sinRed }))).toBe(0);
    expect(enviados).toEqual([]);
  });

  it('--sin-red salta las sondas', async () => {
    let n = 0;
    await selftestCommand(
      ['--sin-red'],
      deps({
        sondas: async () => {
          n++;
          return [];
        },
      }),
    );
    expect(n).toBe(0);
  });

  it('argumentos raros: ayuda, repeats inválido y falta de batería', async () => {
    expect(await selftestCommand(['--help'], deps())).toBe(0);
    expect(await selftestCommand(['--repeats', 'abc'], deps())).toBe(2);
    expect(await selftestCommand(['--nope'], deps())).toBe(2);
    expect(await selftestCommand([], deps({ repoRoot: join(dir, 'no-existe') }))).toBe(2);
  });

  it('textoSondas rotula OK, FALLO y SIN RED', () => {
    const t = textoSondas([
      { nombre: 'a', estado: 'ok', detalle: '1' },
      { nombre: 'b', estado: 'fallo', detalle: '2' },
      { nombre: 'c', estado: 'sin-red', detalle: '3' },
    ]);
    expect(t).toContain('[OK] a');
    expect(t).toContain('[FALLO] b');
    expect(t).toContain('[SIN RED] c');
  });
});
