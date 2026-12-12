import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Fase 3 del troceo de cli.ts (2026-12-13): el turno del daemon
// (runTurnInner) vive en daemon/run-turn.ts con dependencias inyectadas;
// cli.ts solo lo cablea y lo envuelve en el punto de control de /deshacer.

describe('el turno fuera de cli.ts (fase 3)', () => {
  const cli = readFileSync(join(process.cwd(), 'src/cli.ts'), 'utf8');
  const turn = readFileSync(join(process.cwd(), 'src/daemon/run-turn.ts'), 'utf8');

  it('cli.ts cablea la factory y ya no contiene el cuerpo del turno', () => {
    expect(cli).toContain('const runTurnInner = createRunTurn({');
    expect(cli).not.toContain('const runTurnInner = async (');
    // El punto de control de /deshacer sigue envolviendo el turno en cli.ts.
    expect(cli).toContain('const runTurn: typeof runTurnInner =');
    expect(turn).toContain('const runTurnInner = async (');
  });

  it('el módulo nuevo exporta su factory', async () => {
    const mod = await import('../src/daemon/run-turn.js');
    expect(typeof mod.createRunTurn).toBe('function');
  });

  it('el estado del aviso de presupuesto vive en la factory, no en cli.ts', () => {
    // budgetWarnedDay solo lo leía/escribía el turno: una sola instancia,
    // misma semántica que el `let` de serveCommand.
    expect(cli).not.toContain('budgetWarnedDay');
    expect(turn).toContain("let budgetWarnedDay = '';");
  });
});
