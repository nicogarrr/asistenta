import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Fase 4 del troceo de cli.ts (2026-12-13): briefing diario/proactividad,
// gimnasio, evolución, consolidación, retención y sus temporizadores viven
// en daemon/subsistemas-fondo.ts con dependencias inyectadas; cli.ts solo
// los cablea y recoge comandos y estado compartido. (Vigilancias y bandeja
// salieron en las fases 5/6, fusionadas en paralelo.)

describe('subsistemas de fondo fuera de cli.ts (fase 4)', () => {
  const cli = readFileSync(join(process.cwd(), 'src/cli.ts'), 'utf8');
  const fondo = readFileSync(join(process.cwd(), 'src/daemon/subsistemas-fondo.ts'), 'utf8');

  it('cli.ts cablea la factory y ya no contiene los cuerpos', () => {
    expect(cli).toContain('} = createSubsistemasFondo({');
    expect(cli).not.toContain('const runEvolveCycle = async');
    expect(cli).not.toContain('const cmdEvolucion = async');
    expect(cli).not.toContain('createBriefingDeps({');
    expect(fondo).toContain('const runEvolveCycle = async');
    expect(fondo).toContain('const cmdEvolucion = async');
    expect(fondo).toContain('createBriefingDeps({');
  });

  it('el módulo nuevo exporta su factory', async () => {
    const mod = await import('../src/daemon/subsistemas-fondo.js');
    expect(typeof mod.createSubsistemasFondo).toBe('function');
  });

  it('el estado de evolución vive en la factory, no en cli.ts', () => {
    expect(cli).not.toContain('let evolving');
    expect(cli).toContain('isEvolving()');
    expect(fondo).toContain('let evolving = false;');
    expect(fondo).toContain('isEvolving: () => evolving');
  });
});
