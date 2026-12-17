import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lateSlot } from '../src/daemon/shutdown-late.js';

// Fase 1 del troceo de cli.ts (auditoría de arquitectura 2026-12-12):
// cola pura fuera, guarda con trinquete y apagado sin TDZ.

describe('lateSlot: apagado durante el arranque (TDZ)', () => {
  it('antes de que nazca el subsistema, el apagado no toca nada ni lanza', async () => {
    // Réplica del patrón de onShutdown: el lifecycle se instala primero y
    // los subsistemas se crean después. Con referencias directas a su
    // `const`, esta primera llamada era un ReferenceError (TDZ).
    const vigilante = lateSlot<{ stop(): Promise<void> }>();
    const stopWake = lateSlot<() => Promise<void>>();
    const onShutdown = async (): Promise<void> => {
      const drain = vigilante.get()?.stop();
      await stopWake.get()?.();
      await drain;
    };
    await expect(onShutdown()).resolves.toBeUndefined();
  });

  it('con el arranque completo, para lo registrado y en orden', async () => {
    const calls: string[] = [];
    const vigilante = lateSlot<{ stop(): Promise<void> }>();
    const stopWake = lateSlot<() => Promise<void>>();
    const onShutdown = async (): Promise<void> => {
      const drain = vigilante.get()?.stop();
      await stopWake.get()?.();
      await drain;
    };
    vigilante.set({
      stop: async () => {
        calls.push('vigilante');
      },
    });
    stopWake.set(async () => {
      calls.push('wake');
    });
    await onShutdown();
    expect(calls).toEqual(['vigilante', 'wake']);
  });
});

describe('onShutdown de serveCommand sin referencias adelantadas', () => {
  const cli = readFileSync(join(process.cwd(), 'src/cli.ts'), 'utf8');
  const start = cli.indexOf('const lateVigilante = lateSlot');
  const end = cli.indexOf('control?.attach(lifecycle);', start);
  const shutdown = cli.slice(start, end);

  it('el bloque de apagado existe y usa los slots', () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    for (const slot of [
      'lateVigilante',
      'lateMailIdle',
      'lateAttention',
      'lateDownloadsCtl',
      'lateRoutineRunner',
      'lateGoalDeliveryTimer',
      'lateStopConversation',
      'lateStopWake',
      'lateStopTvButton',
      'lateStopAlerts',
    ]) {
      expect(shutdown).toContain(`${slot}.get()`);
      // Cada slot se rellena al nacer su subsistema, fuera del apagado.
      expect(cli).toContain(`${slot}.set(`);
    }
  });

  it('ningún subsistema tardío se referencia por su const en el apagado', () => {
    for (const direct of [
      /\bvigilante\.stop\(\)/,
      /\bmailIdle\.stop\(\)/,
      /\battention\.stop\(\)/,
      /\bdownloadsCtl\.stop\(\)/,
      /\broutineRunner\.stop\(\)/,
      /clearInterval\(goalDeliveryTimer\)/,
      /\bconversationOn = false/,
      /\bendSession\('apagado'\)/,
      /\bstopWake\(\)/,
      /\bstopTvButton\(true\)/,
      /\bstopAlerts\(\)/,
    ]) {
      expect(shutdown).not.toMatch(direct);
    }
  });
});

describe('guarda de arquitectura con trinquete', () => {
  it('qa/arquitectura.mjs pasa: cli/serve/fan-out/ciclos dentro de presupuesto', () => {
    const out = execFileSync(process.execPath, ['qa/arquitectura.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    expect(out).toContain('arquitectura: cli.ts');
  });
});

describe('cola pura fuera de cli.ts, reexportada sin cambiar imports', () => {
  it('los helpers viven en daemon/ y cli.ts los reexporta', async () => {
    const daemon = await import('../src/daemon/turn-helpers.js');
    const album = await import('../src/daemon/album.js');
    const watch = await import('../src/daemon/watch-replies.js');
    const parse = await import('../src/daemon/command-parse.js');
    expect(daemon.instinctsFromTurn('prefiero esto', [])).toHaveLength(1);
    expect(album.albumVideosNote(2)).toContain('2');
    expect(typeof watch.formatWatchList).toBe('function');
    expect(parse.parseCommand('/vigila x')).toEqual({ name: 'vigila', args: 'x' });
    // La identidad cli.js === daemon/ la cubren los tests que ya importan
    // estos helpers desde cli.js; aquí basta que el reexport exista.
    const cli = readFileSync(join(process.cwd(), 'src/cli.ts'), 'utf8');
    for (const mod of [
      './daemon/album.js',
      './daemon/command-parse.js',
      './daemon/owner-notices.js',
      './daemon/turn-helpers.js',
      './daemon/watch-buttons.js',
      './daemon/watch-replies.js',
    ]) {
      expect(cli).toContain(`from '${mod}'`);
    }
  });
});
