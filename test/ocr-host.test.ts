import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it } from 'vitest';
import { defaultOcrRunner, ps, setOcrPsRunnerForTests } from '../src/screen/ocr.js';
import { PsHost, resetPsLatency } from '../src/screen/ps-host.js';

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

  it('ps() usa el runner inyectado y mantiene la firma de siempre', async () => {
    setOcrPsRunnerForTests(async (script) => ({ stdout: `inyectado:${script}`, stderr: '' }));
    expect((await ps('sonda', 30_000)).stdout).toBe('inyectado:sonda');
    setOcrPsRunnerForTests(null);
  });
});
