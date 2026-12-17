import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * El sidecar browserd (Camoufox) quedó huérfano al retirarse su único
 * consumidor (el vigilante de precios): ningún `src/*.ts` lo llamaba, pero
 * seguía instalándose, arrancando con Windows y documentando variables que
 * nadie leía. Decisión: retirarlo limpio en vez de cablearlo a ciegas como
 * motor anti-bloqueo (eso exigiría verificarlo en Windows con Camoufox real).
 * Lo único que queda es la limpieza de su tarea heredada al instalar o
 * desinstalar, para que un PC viejo no lo siga arrancando.
 */
const root = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('sin browserd huérfano', () => {
  it('no queda el sidecar ni su deploy', () => {
    expect(existsSync(join(root, 'browserd'))).toBe(false);
    expect(existsSync(join(root, 'deploy/browserd'))).toBe(false);
  });

  it('nada lo instala, lo arranca ni lo exige como requisito', () => {
    const install = read('deploy/windows/install-all.ps1');
    expect(install).not.toContain('start-browserd-hidden');
    expect(install).not.toContain('browserd\\.venv');
    expect(install).not.toMatch(/Register-ScheduledTask[^\n]*browserd/);
    // Solo limpieza de la tarea heredada.
    expect(install).toContain("Unregister-ScheduledTask -TaskName 'browserd-sidecar'");
    expect(read('deploy/windows/run-stack.ps1')).not.toContain('browserd');
    expect(read('deploy/windows/autostart-core.ps1')).not.toContain('browserd');
    expect(read('src/autostart.ts')).not.toContain('browserd');
    expect(read('scripts/windows-app/build-installer.mjs')).not.toContain("'browserd'");
  });

  it('.env.example ya no documenta variables que nadie lee', () => {
    const env = read('.env.example');
    expect(env).not.toMatch(/BROWSERD_|BROWSER_ENGINE/);
  });
});
