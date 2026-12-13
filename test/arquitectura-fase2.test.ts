import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Fase 2 del troceo de cli.ts (2026-12-12): briefingDeps, registro de
// herramientas por hilo, comandos correo/OCR/ojo y tool delegate viven en
// daemon/ con dependencias inyectadas; cli.ts solo los cablea.

describe('bloques cohesivos fuera de cli.ts (fase 2)', () => {
  const cli = readFileSync(join(process.cwd(), 'src/cli.ts'), 'utf8');

  it('cli.ts cablea las factories y ya no contiene los bloques', () => {
    for (const factory of ['createThreadTools({', 'createComandosCorreoOjo({']) {
      expect(cli).toContain(factory);
    }
    // Fase 4 del troceo: briefingDeps se cablea desde subsistemas-fondo.
    const fondo = readFileSync(
      join(process.cwd(), 'src/daemon/subsistemas-fondo.ts'),
      'utf8',
    );
    expect(fondo).toContain('createBriefingDeps({');
    for (const moved of [
      'const briefingDeps: DailyBriefingDeps = {',
      'const threadTools = (thread: Thread): AgentTool[] => {',
      'const cmdCorreo = async',
      'const cmdOjo = async',
      'let delegateWiring',
      'interface Thread {',
    ]) {
      expect(cli).not.toContain(moved);
    }
  });

  it('los módulos nuevos exportan sus factories', async () => {
    const briefing = await import('../src/daemon/briefing-deps.js');
    const tools = await import('../src/daemon/thread-tools.js');
    const comandos = await import('../src/daemon/comandos-correo-ojo.js');
    const delegate = await import('../src/daemon/delegate-tool.js');
    expect(typeof briefing.createBriefingDeps).toBe('function');
    expect(typeof tools.createThreadTools).toBe('function');
    expect(typeof comandos.createComandosCorreoOjo).toBe('function');
    expect(typeof delegate.delegateTool).toBe('function');
    expect(typeof delegate.defaultDelegateParentTools).toBe('function');
    expect(delegate.delegatePool()).toBeUndefined();
  });

  it('las deps tardías de threadTools se leen con getter (sin TDZ al registrar)', () => {
    // goalStore/routineRunner/personalAgenda nacen después del registro en
    // serveCommand: el call site los pasa con getter y thread-tools los
    // desestructura al construir las herramientas de un hilo, no antes.
    for (const late of ['goalStore', 'routineRunner', 'personalAgenda', 'vigilanteOwnerId']) {
      expect(cli).toContain(`get ${late}() {`);
    }
    const tools = readFileSync(join(process.cwd(), 'src/daemon/thread-tools.ts'), 'utf8');
    const body = tools.indexOf('const threadTools = (thread: Thread)');
    expect(tools.indexOf('} = deps;', body)).toBeGreaterThan(body);
  });
});
