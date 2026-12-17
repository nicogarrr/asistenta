import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Fase 6 del troceo de cli.ts (2026-12-13): la bandeja del daemon (store,
// cola de procesado, digest de la noche, /bandeja y captura de lo que llega
// a secas) vive en daemon/bandeja-daemon.ts con dependencias inyectadas;
// cli.ts solo la cablea y usa el store en /previsto y los comandos en la
// tabla y en el routing de entrada.

describe('la bandeja fuera de cli.ts (fase 6)', () => {
  const cli = readFileSync(join(process.cwd(), 'src/cli.ts'), 'utf8');
  const bandeja = readFileSync(join(process.cwd(), 'src/daemon/bandeja-daemon.ts'), 'utf8');

  it('cli.ts cablea la factory y ya no contiene el cuerpo de la bandeja', () => {
    expect(cli).toContain('createBandejaDaemon({');
    expect(cli).not.toContain('const cmdBandeja = async (');
    expect(cli).not.toContain('new BandejaQueue(');
    expect(bandeja).toContain('const cmdBandeja = async (');
    expect(bandeja).toContain('new BandejaQueue(');
  });

  it('el arranque conserva su orden: timer del digest y resume al crear', () => {
    const timer = bandeja.indexOf('startDigestTimer(bandejaDeps);');
    const resume = bandeja.indexOf('bandejaQueue.resume()');
    const cmd = bandeja.indexOf('const cmdBandeja = async (');
    expect(timer).toBeGreaterThan(-1);
    expect(resume).toBeGreaterThan(timer);
    expect(cmd).toBeGreaterThan(resume);
  });

  it('el módulo nuevo exporta su factory', async () => {
    const mod = await import('../src/daemon/bandeja-daemon.js');
    expect(typeof mod.createBandejaDaemon).toBe('function');
  });
});
