import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// qa/bench-turno.py no debe dejar daemon, fakellm ni carpeta temporal si lo cortan
// (Ctrl-C / SIGTERM) o si revienta con una excepcion.
const py = spawnSync('python3', ['--version']);
const ok = py.status === 0 && process.platform !== 'win32';
const SCRIPT = resolve(__dirname, '../qa/bench-turno.py');
const dirs = () => new Set(readdirSync(tmpdir()).filter((n) => n.startsWith('pa-bench-turno-')));
const vivos = (marca: string) =>
  spawnSync('ps', ['-eo', 'args'])
    .stdout.toString()
    .split('\n')
    .filter((l) => l.includes(marca));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!ok)('bench-turno.py limpia sus procesos y su carpeta', () => {
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    it(`al recibir ${sig} no quedan daemon, fakellm ni carpeta`, async () => {
      const build = mkdtempSync(join(tmpdir(), 'pa-fakebuild-'));
      // «cli.js» falso: se queda dormido y nunca crea el inbox, asi el bench espera.
      writeFileSync(join(build, 'cli.js'), 'setInterval(() => {}, 1000);\n');
      const antes = dirs();
      const hijo = spawn('python3', [SCRIPT, build, '1'], { stdio: 'ignore' });
      let W = '';
      for (let i = 0; i < 100 && !W; i++) {
        await sleep(100);
        W = [...dirs()].find((d) => !antes.has(d)) ?? '';
      }
      expect(W).not.toBe('');
      await sleep(1200); // daemon y fakellm ya lanzados
      expect(vivos(W).length).toBeGreaterThan(0);
      hijo.kill(sig);
      await new Promise((r) => hijo.once('exit', r));
      await sleep(300);
      expect(vivos(W)).toEqual([]);
      expect(existsSync(join(tmpdir(), W))).toBe(false);
    }, 20_000);
  }
});
