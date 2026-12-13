import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Fase 9 del troceo de cli.ts (2026-12-13): la captura del
// PC/página/tele, /screen, /watch, /topic, /topics y /learn viven en
// daemon/comandos-pantalla-temas.ts con dependencias inyectadas;
// cli.ts solo los cablea y los registra.

describe('pantalla, temas y /learn fuera de cli.ts (fase 9)', () => {
  const cli = readFileSync(join(process.cwd(), 'src/cli.ts'), 'utf8');
  const mod = readFileSync(join(process.cwd(), 'src/daemon/comandos-pantalla-temas.ts'), 'utf8');

  it('cli.ts cablea la factory y ya no contiene el cuerpo de los comandos', () => {
    expect(cli).toContain('createComandosPantallaTemas({');
    for (const cmd of [
      'sendScreenShot',
      'cmdScreenTv',
      'cmdScreen',
      'cmdWatch',
      'cmdTopic',
      'backToMainByWords',
      'forgetRuleByWords',
      'cmdTopics',
      'cmdLearn',
    ]) {
      expect(cli).not.toContain(`const ${cmd} = async (`);
      expect(mod).toContain(`const ${cmd} = async (`);
    }
  });

  it('los mapas compartidos entran inyectados, no se recrean', () => {
    expect(cli).toContain('watching,');
    expect(cli).toContain('activeTopic,');
    expect(mod).not.toContain('new Map<string, Promise<void>>()');
  });

  it('las dependencias tardías entran por getter (sin TDZ)', () => {
    expect(cli).toContain('get startLiveView()');
    expect(cli).toContain('get stopLiveView()');
    expect(cli).toContain('get enqueue()');
  });

  it('el módulo nuevo exporta su factory', async () => {
    const imported = await import('../src/daemon/comandos-pantalla-temas.js');
    expect(typeof imported.createComandosPantallaTemas).toBe('function');
  });
});
