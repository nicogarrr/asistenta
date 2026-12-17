import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeYtdlpGuard } from '../src/media/ytdlp-guard.js';
import { selftestCommand } from '../src/selftest.js';
import { correrSondasRed, type SondaResultado } from '../src/selftest-red.js';

const okSondas = async (): Promise<SondaResultado[]> => [
  { nombre: 'web', estado: 'ok', detalle: 'x' },
];
const vaultOk = async (k: string): Promise<string | undefined> =>
  ({ 'telegram:botToken': 'tok', 'telegram:allowedUserIds': '42' })[k];

describe('pa selftest: huecos que pidio A1 (#2499)', () => {
  let dir: string;
  let repo: string;
  let enviados: string[];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pa-selftest-a1-'));
    repo = mkdtempSync(join(tmpdir(), 'pa-selftest-a1-repo-'));
    mkdirSync(join(repo, 'scripts', 'e2e'), { recursive: true });
    writeFileSync(join(repo, 'scripts', 'e2e', 'run.mjs'), '');
    writeFileSync(join(repo, 'scripts', 'e2e', 'bateria-qa.mjs'), '');
    enviados = [];
  });
  afterEach(async () => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
    await closeYtdlpGuard();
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
    log: () => undefined,
    sondas: okSondas,
    ...over,
  });
  const escribirLatest = () => {
    mkdirSync(join(dir, 'selftest'), { recursive: true });
    writeFileSync(
      join(dir, 'selftest', 'latest.json'),
      JSON.stringify({ summary: { global: { passes: 24, runs: 27 } } }),
    );
  };

  it('--only llega al runner como "--only <flujo>" y sin --only no hay ninguno', async () => {
    const argvs: string[][] = [];
    const run = (a: readonly string[]) => {
      argvs.push([...a]);
      return 0;
    };
    await selftestCommand(['--only', 'recordatorios'], deps({ run }));
    await selftestCommand([], deps({ run }));
    const i = argvs[0]?.indexOf('--only') ?? -1;
    expect(i).toBeGreaterThan(-1);
    expect(argvs[0]?.[i + 1]).toBe('recordatorios');
    expect(argvs[1]).not.toContain('--only');
  });

  it('el aviso de una pasada parcial no lleva los numeros globales; el global si', async () => {
    escribirLatest();
    await selftestCommand(['--only', 'tv'], deps({ run: () => 1 }));
    expect(enviados[0]).toContain('PARCIAL');
    expect(enviados[0]).not.toMatch(/\d+\/\d+ tiradas/);
    // Control: sin --only el mismo informe sale en el aviso (otra hora, otro sello).
    rmSync(join(dir, 'selftest', 'selftest-aviso.json'), { force: true });
    await selftestCommand([], deps({ run: () => 1 }));
    expect(enviados[1]).toContain('24/27 tiradas');
    expect(enviados[1]).not.toContain('PARCIAL');
  });

  it('--repeats 0 se rechaza con 2 sin correr la bateria (tambien negativo y decimal)', async () => {
    let corridas = 0;
    const run = () => {
      corridas++;
      return 0;
    };
    for (const r of ['0', '-1', '1.5']) {
      expect(await selftestCommand(['--repeats', r], deps({ run }))).toBe(2);
    }
    expect(corridas).toBe(0);
    expect(await selftestCommand(['--repeats', '1'], deps({ run }))).toBe(0);
    expect(corridas).toBe(1);
  });

  it('la sonda local marca FALLO si una peticion llega al servicio (hits > 0) y OK si no llega ninguna', async () => {
    // yt-dlp falso que ignora el proxy y pide la URL directamente: el servicio local la recibe.
    const malo = join(dir, 'ytdlp-malo.mjs');
    writeFileSync(
      malo,
      'fetch(process.argv.at(-1)).catch(() => {}).finally(() => process.exit(0));\n',
    );
    const bueno = join(dir, 'ytdlp-bueno.mjs');
    writeFileSync(bueno, 'process.exit(0);\n');
    const execImpl = ((file: string, args: readonly string[], opts: object, cb: () => void) =>
      execFile(process.execPath, [file, ...args], opts, cb)) as unknown as typeof execFile;
    const alcanzable = async () => false;
    const rMalo = await correrSondasRed({ stateDir: dir, alcanzable, ytdlp: malo, execImpl });
    expect(rMalo[2]?.estado).toBe('fallo');
    expect(rMalo[2]?.detalle).toMatch(/^1 peticiones llegaron/);
    const rBueno = await correrSondasRed({ stateDir: dir, alcanzable, ytdlp: bueno, execImpl });
    expect(rBueno[2]?.estado).toBe('ok');
    expect(rBueno[2]?.detalle).toContain('0 peticiones');
  }, 60_000);
});
