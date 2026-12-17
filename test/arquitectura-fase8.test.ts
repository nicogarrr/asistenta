import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Fase 8 del troceo de cli.ts (2026-12-13): la vista en directo y los
// comandos /camera, /mic, /play, /status, /help, /conexiones,
// /funciones, /expertos y /start viven en daemon/comandos-directo.ts
// con dependencias inyectadas; cli.ts solo los cablea y los registra.

describe('directo y catálogo fuera de cli.ts (fase 8)', () => {
  const cli = readFileSync(join(process.cwd(), 'src/cli.ts'), 'utf8');
  const mod = readFileSync(join(process.cwd(), 'src/daemon/comandos-directo.ts'), 'utf8');

  it('cli.ts cablea la factory y ya no contiene el cuerpo de los comandos', () => {
    expect(cli).toContain('createComandosDirecto({');
    for (const cmd of [
      'startLiveView',
      'cmdCamera',
      'cmdMic',
      'cmdPlay',
      'cmdStatus',
      'cmdHelp',
      'cmdConexiones',
      'cmdFunciones',
      'cmdExpertos',
      'cmdStart',
    ]) {
      expect(cli).not.toContain(`const ${cmd} = async (`);
      expect(mod).toContain(`const ${cmd} = async (`);
    }
  });

  it('los mapas compartidos entran inyectados, no se recrean', () => {
    expect(cli).toContain('liveViews,');
    expect(cli).toContain('statusOn,');
    expect(mod).not.toContain('new Map<string, { timer');
  });

  it('el módulo nuevo exporta su factory', async () => {
    const imported = await import('../src/daemon/comandos-directo.js');
    expect(typeof imported.createComandosDirecto).toBe('function');
  });
});
