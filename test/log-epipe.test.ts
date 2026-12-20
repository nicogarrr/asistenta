import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const stateDir = mkdtempSync(join(tmpdir(), 'pa-log-epipe-'));
process.env.PA_STATE_DIR = stateDir;
delete process.env.PA_LOG_LEVEL;
delete process.env.PA_LOG_CONSOLE;

const { log, resetLogConsoleForTest, resetLogDedupe } = await import('../src/log.js');
const { localDay } = await import('../src/datecontext.js');

const todayFile = (): string => join(stateDir, 'log', `${localDay()}.jsonl`);

function pipeError(code: 'EPIPE' | 'ERR_STREAM_DESTROYED'): NodeJS.ErrnoException {
  const err = new Error(`${code}: broken pipe`) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

beforeEach(() => {
  resetLogConsoleForTest();
  resetLogDedupe();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetLogConsoleForTest();
});

afterAll(() => {
  rmSync(stateDir, { recursive: true, force: true });
});

describe('blindaje contra EPIPE en consola', () => {
  it('si process.stdout.write lanza EPIPE, log.info/warn no lanzan, siguen escribiendo en JSONL y dejan de escribir en consola', () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => {
      throw pipeError('EPIPE');
    });

    expect(() => log.info('primer aviso epipe', { paso: 1 })).not.toThrow();
    expect(() => log.warn('segundo aviso epipe', { paso: 2 })).not.toThrow();
    expect(() => log.info('tercer aviso epipe', { paso: 3 })).not.toThrow();

    // Tras el primer EPIPE deja de intentar escribir en stdout.
    expect(out).toHaveBeenCalledTimes(1);

    const disk = readFileSync(todayFile(), 'utf8');
    expect(disk).toContain('primer aviso epipe');
    expect(disk).toContain('segundo aviso epipe');
    expect(disk).toContain('tercer aviso epipe');
  });

  it('captura errores EPIPE y ERR_STREAM_DESTROYED emitidos asincronamente en stdout sin uncaughtException', () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    expect(() => process.stdout.emit('error', pipeError('EPIPE'))).not.toThrow();
    expect(() => log.info('tras error asincrono epipe')).not.toThrow();
    expect(out).not.toHaveBeenCalled();

    resetLogConsoleForTest();
    expect(() => process.stdout.emit('error', pipeError('ERR_STREAM_DESTROYED'))).not.toThrow();
    expect(() => log.warn('tras stream destroyed')).not.toThrow();
    expect(out).not.toHaveBeenCalled();

    const disk = readFileSync(todayFile(), 'utf8');
    expect(disk).toContain('tras error asincrono epipe');
    expect(disk).toContain('tras stream destroyed');
  });

  it('captura EPIPE en process.stderr al arrancar con PA_LOG_LEVEL invalido y errores asincronos en stderr', async () => {
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => {
      throw pipeError('EPIPE');
    });
    const prevLevel = process.env.PA_LOG_LEVEL;
    process.env.PA_LOG_LEVEL = 'nivel-raro';
    try {
      vi.resetModules();
      await expect(import('../src/log.js')).resolves.toBeDefined();
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(() => process.stderr.emit('error', pipeError('ERR_STREAM_DESTROYED'))).not.toThrow();
      expect(() => process.stderr.emit('error', pipeError('EPIPE'))).not.toThrow();
    } finally {
      if (prevLevel === undefined) delete process.env.PA_LOG_LEVEL;
      else process.env.PA_LOG_LEVEL = prevLevel;
      vi.resetModules();
    }
  });

  it('resetLogConsoleForTest vuelve a permitir escribir en consola tras un EPIPE', () => {
    const out = vi
      .spyOn(process.stdout, 'write')
      .mockImplementationOnce(() => {
        throw pipeError('EPIPE');
      })
      .mockImplementation(() => true);

    log.info('antes del reset epipe');
    log.info('con stdout roto epipe');
    expect(out).toHaveBeenCalledTimes(1);

    resetLogConsoleForTest();
    log.info('despues del reset epipe');
    expect(out).toHaveBeenCalledTimes(2);
  });
});
