import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  b64,
  buildOcrScript,
  defaultOcrRunner,
  ps,
  setOcrPsRunnerForTests,
} from '../src/screen/ocr.js';
import { PsHost, resetPsLatency } from '../src/screen/ps-host.js';
import { isWindows } from './helpers/platform.js';

/**
 * El OCR comparte el host persistente de PowerShell (ps-host.ts): antes cada
 * lectura de texto pagaba un `powershell.exe` frío (arranque + parseo, cientos
 * de ms), mientras verify y windows ya lo reutilizaban. Aquí se fija el
 * contrato del runner: host primero, caída al proceso de siempre sin repetir
 * efectos, y apagado tras 3 fallos.
 */

type Behaviour = (script: string, id: string, reply: (s: string) => void, kill: () => void) => void;

/** Hijo simulado que habla el protocolo de líneas del bootstrap (igual que en ps-host.test). */
function fakeChild(behaviour: Behaviour) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const proc = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr: new PassThrough(),
    kill: () => undefined,
  });
  const received: string[] = [];
  let buf = '';
  const kill = () => proc.emit('exit', 1);
  stdin.on('data', (d: Buffer) => {
    buf += d.toString();
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      const sp = line.indexOf(' ');
      const id = line.slice(0, sp);
      const script = Buffer.from(line.slice(sp + 1), 'base64').toString('utf8');
      received.push(script);
      behaviour(script, id, (s) => stdout.write(s), kill);
    }
  });
  return { proc: proc as never, received };
}

const eco: Behaviour = (script, id, reply) => {
  if (script.includes('HOSTREADY')) reply(`HOSTREADY\n\nHOSTDONE ${id} 0\n`);
  else if (script.includes('boom')) {
    const msg = Buffer.from('Excepción: boom').toString('base64');
    reply(`\nHOSTERR ${id} ${msg}\n\nHOSTDONE ${id} 1\n`);
  } else reply(`eco:${script}\n\nHOSTDONE ${id} 0\n`);
};

function contador() {
  const calls: string[] = [];
  return {
    calls,
    spawn: async (script: string) => {
      calls.push(script);
      return { stdout: `spawn:${script}`, stderr: '' };
    },
  };
}

describe('defaultOcrRunner: OCR sobre el host persistente', () => {
  beforeEach(() => {
    resetPsLatency();
    setOcrPsRunnerForTests(null);
  });

  it('con el host vivo, N OCR no arrancan NINGÚN proceso nuevo', async () => {
    let spawned = 0;
    const host = new PsHost({
      spawnHost: () => {
        spawned += 1;
        return fakeChild(eco).proc;
      },
    });
    const { calls, spawn } = contador();
    const run = defaultOcrRunner({}, host, spawn);
    for (let i = 0; i < 5; i++) {
      expect((await run(`ocr${i}`, 30_000)).stdout).toBe(`eco:ocr${i}\n`);
    }
    expect(spawned).toBe(1); // el arranque del host, una vez
    expect(calls).toEqual([]); // y cero procesos fríos
    host.close();
  });

  it('un error del script vuelve como stderr (el contrato de ps: no rechaza)', async () => {
    const host = new PsHost({ spawnHost: () => fakeChild(eco).proc });
    const run = defaultOcrRunner({}, host, contador().spawn);
    const r = await run('boom', 30_000);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('boom');
    host.close();
  });

  it('si el host no arranca, cae al proceso de siempre', async () => {
    const host = new PsHost({
      spawnHost: () => {
        throw new Error('ENOENT');
      },
    });
    const { calls, spawn } = contador();
    const run = defaultOcrRunner({}, host, spawn);
    expect((await run('ocr', 30_000)).stdout).toBe('spawn:ocr');
    expect(calls).toEqual(['ocr']);
  });

  it('si el host muere con el script enviado, cae al frío SIN reintentar por el host', async () => {
    const muere: Behaviour = (script, id, reply, kill) => {
      if (script.includes('HOSTREADY')) reply(`HOSTREADY\n\nHOSTDONE ${id} 0\n`);
      else kill();
    };
    const host = new PsHost({ spawnHost: () => fakeChild(muere).proc });
    const { calls, spawn } = contador();
    const run = defaultOcrRunner({}, host, spawn);
    // Solo lectura: la caída al frío no repite efectos; por el host, una sola vez.
    expect((await run('ocr', 30_000)).stdout).toBe('spawn:ocr');
    expect(calls).toEqual(['ocr']);
  });

  it('tras 3 fallos del host se apaga y las siguientes van directas al frío', async () => {
    let spawned = 0;
    const host = new PsHost({
      spawnHost: () => {
        spawned += 1;
        throw new Error('no');
      },
    });
    const { calls, spawn } = contador();
    const run = defaultOcrRunner({}, host, spawn);
    for (let i = 0; i < 5; i++) await run('ocr', 30_000);
    expect(spawned).toBe(3); // tres intentos de host y se apaga
    expect(calls).toHaveLength(5); // todas acaban en el camino de siempre
  });

  it('PA_PS_HOST=0 no usa el host', async () => {
    const { calls, spawn } = contador();
    const run = defaultOcrRunner({ PA_PS_HOST: '0' } as never, null, spawn);
    expect((await run('ocr', 30_000)).stdout).toBe('spawn:ocr');
    expect(calls).toEqual(['ocr']);
  });

  it('un PAOCR!ERR no tumba el host: el siguiente script corre en el MISMO PowerShell (R2)', async () => {
    // El comportamiento que rompía la v1: los retornos tempranos del script usaban
    // `exit 0`, que dentro del ScriptBlock del host habría terminado el proceso.
    const conErr: Behaviour = (script, id, reply) => {
      if (script.includes('HOSTREADY')) reply(`HOSTREADY\n\nHOSTDONE ${id} 0\n`);
      else if (script.includes('falla')) reply(`PAOCR!ERR|NO_ENGINE|eA==\n\nHOSTDONE ${id} 0\n`);
      else reply(`eco:${script}\n\nHOSTDONE ${id} 0\n`);
    };
    let spawned = 0;
    const host = new PsHost({
      spawnHost: () => {
        spawned += 1;
        return fakeChild(conErr).proc;
      },
    });
    const run = defaultOcrRunner({}, host, contador().spawn);
    const err = await run('falla', 30_000);
    expect(err.stdout).toContain('PAOCR!ERR|NO_ENGINE|');
    // Mismo host, mismo proceso: el script siguiente contesta.
    expect((await run('sigue', 30_000)).stdout).toBe('eco:sigue\n');
    expect(spawned).toBe(1);
    host.close();
  });

  it('ps() usa el runner inyectado y mantiene la firma de siempre', async () => {
    setOcrPsRunnerForTests(async (script) => ({ stdout: `inyectado:${script}`, stderr: '' }));
    expect((await ps('sonda', 30_000)).stdout).toBe('inyectado:sonda');
    setOcrPsRunnerForTests(null);
  });
});

// Verificación EN WINDOWS pedida por la auditoría (R1): con el host persistente,
// la imagen se puede borrar justo después de cada lectura (el stream quedó
// dispuesto) y los handles del PowerShell no crecen con lecturas repetidas.
// En el sandbox (Linux) se salta: corre en el PC de Nico.
describe.skipIf(!isWindows)('ocr con host persistente (live, Windows)', () => {
  it('la imagen se libera al acabar y los handles no crecen con varias lecturas', async () => {
    const { execFileSync } = await import('node:child_process');
    const { readFileSync } = await import('node:fs');
    const dir = mkdtempSync(join(tmpdir(), 'pa-ocr-live-'));
    try {
      // PNG 64x64 con texto, pintado con el propio Windows (sin dependencias).
      const png = join(dir, 'uno.png');
      const pngPs = png.replace(/\\/g, '\\\\');
      execFileSync('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Add-Type -AssemblyName System.Drawing; $b = New-Object System.Drawing.Bitmap 64, 64; ` +
          `$g = [System.Drawing.Graphics]::FromImage($b); $g.Clear([System.Drawing.Color]::White); ` +
          `$g.DrawString('Hola', [System.Drawing.Font]::new('Arial', 20), [System.Drawing.Brushes]::Black, 4, 4); ` +
          `$b.Save('${pngPs}'); $g.Dispose(); $b.Dispose()`,
      ]);
      const bytes = readFileSync(png);
      const handles = async () => {
        const r = await ps(
          '([System.Diagnostics.Process]::GetCurrentProcess()).HandleCount',
          10_000,
        );
        return Number(r.stdout.trim());
      };
      // Primera lectura (arranca el host) y borrado INMEDIATO: si el stream
      // quedara abierto, unlinkSync falla en Windows con EPERM/EBUSY.
      const r1 = await ps(buildOcrScript(b64(png)), 30_000);
      expect(r1.stdout).toContain('PAOCR!OK|');
      unlinkSync(png);
      const h1 = await handles();
      // Cinco lecturas más, cada una con su fichero borrado al instante.
      for (let i = 0; i < 5; i++) {
        const copia = join(dir, `c${i}.png`);
        writeFileSync(copia, bytes);
        const r = await ps(buildOcrScript(b64(copia)), 30_000);
        expect(r.stdout).toContain('PAOCR!OK|');
        unlinkSync(copia);
      }
      const h2 = await handles();
      // Holgura para el jitter del GC de .NET; una fuga de stream+bitmap por
      // lectura sería un crecimiento claro y monótono.
      expect(h2 - h1).toBeLessThan(50);

      // Camino ERR en vivo (auditoría): una lectura que falla (fichero no
      // decodificable, el camino PAOCR!ERR|FAILED con return+finally) NO tumba
      // el host: la siguiente lectura sale OK y en el MISMO proceso ($PID).
      // NO_ENGINE no se puede forzar en una máquina con paquete de idioma; el
      // camino FAILED comparte la mecánica de salida (return + finally).
      const pid = async () => Number((await ps('$PID', 10_000)).stdout.trim());
      const pidAntes = await pid();
      const malo = join(dir, 'malo.txt');
      writeFileSync(malo, 'esto no es una imagen');
      const rErr = await ps(buildOcrScript(b64(malo)), 30_000);
      expect(rErr.stdout).toContain('PAOCR!ERR|');
      const ok2 = join(dir, 'ok2.png');
      writeFileSync(ok2, bytes);
      const rOk = await ps(buildOcrScript(b64(ok2)), 30_000);
      expect(rOk.stdout).toContain('PAOCR!OK|');
      expect(await pid()).toBe(pidAntes); // mismo PowerShell tras el ERR
      setOcrPsRunnerForTests(null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
