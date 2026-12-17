import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Fase 5 del troceo de cli.ts (2026-12-13): los comandos de rutinas/cron/
// agenda y los de vigila/precio/investiga viven en daemon/comandos-rutinas.ts
// y daemon/comandos-vigila.ts con dependencias inyectadas; cli.ts solo los
// cablea. Las dependencias tardías de rutinas (bandejaStore,
// briefingWeather, enqueue, runTurn) entran por getter y se leen de `deps`
// en cada uso: misma semántica tardía del closure, sin TDZ.

describe('comandos de rutinas y vigila fuera de cli.ts (fase 5)', () => {
  const cli = readFileSync(join(process.cwd(), 'src/cli.ts'), 'utf8');
  const rutinas = readFileSync(join(process.cwd(), 'src/daemon/comandos-rutinas.ts'), 'utf8');
  const vigila = readFileSync(join(process.cwd(), 'src/daemon/comandos-vigila.ts'), 'utf8');

  it('cli.ts cablea las factories y ya no contiene los cuerpos', () => {
    expect(cli).toContain('createComandosRutinas({');
    expect(cli).toContain('createComandosVigila({');
    expect(cli).not.toContain('const cmdRoutine = async (');
    expect(cli).not.toContain('const cmdVigila = async (');
    expect(cli).not.toContain('const cmdInvestiga = async (');
    expect(rutinas).toContain('const cmdRoutine = async (');
    expect(rutinas).toContain('const cmdCron = async (');
    expect(vigila).toContain('const cmdVigila = async (');
    expect(vigila).toContain('const cmdInvestiga = async (');
  });

  it('los módulos nuevos exportan sus factories', async () => {
    const r = await import('../src/daemon/comandos-rutinas.js');
    const v = await import('../src/daemon/comandos-vigila.js');
    expect(typeof r.createComandosRutinas).toBe('function');
    expect(typeof v.createComandosVigila).toBe('function');
  });

  it('las dependencias tardías de rutinas se leen de deps en cada uso', () => {
    expect(cli).toContain('get bandejaStore() {');
    expect(cli).toContain('get runTurn() {');
    expect(rutinas).toContain('deps.bandejaStore');
    expect(rutinas).toContain('deps.runTurn(');
    expect(rutinas).toContain('deps.enqueue(');
  });
});
