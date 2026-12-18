/**
 * «Llamar a Asistenta» en la bandeja de Windows: `pa panel voz` abre la
 * pantalla de voz del panel local (/voz) ya con el token, sin que la bandeja
 * lo lea ni lo pase. El destino es una lista cerrada, no una ruta libre.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { panelCommand } from '../src/panel-abrir.js';
import { panelTokenPath } from '../src/panel-token.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function stateDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'pa-panel-llamar-'));
  dirs.push(d);
  return d;
}

describe('pa panel voz (llamar desde la bandeja)', () => {
  it('abre /voz en 127.0.0.1 con el token y no lo imprime', async () => {
    const dir = stateDir();
    const open = vi.fn(async (_url: string) => true);
    const lines: string[] = [];
    expect(
      await panelCommand({ env: {}, stateDir: dir, open, print: (l) => lines.push(l) }, ['voz']),
    ).toBe(0);
    const token = readFileSync(panelTokenPath(dir), 'utf8').trim();
    expect(open).toHaveBeenCalledWith(
      `http://127.0.0.1:8787/voz#paToken=${encodeURIComponent(token)}`,
    );
    expect(lines.join('\n')).toContain('Abriendo la llamada: http://127.0.0.1:8787/voz');
    expect(lines.join('\n')).not.toContain(token);
  });

  it('panel apagado: motivo claro, no abre nada', async () => {
    const open = vi.fn(async (_url: string) => true);
    const lines: string[] = [];
    expect(
      await panelCommand(
        { env: { PA_WEB_PORT: '0' }, stateDir: stateDir(), open, print: (l) => lines.push(l) },
        ['voz'],
      ),
    ).toBe(1);
    expect(open).not.toHaveBeenCalled();
    expect(lines[0]).toContain('El panel está apagado');
  });

  it('destino fuera de la lista cerrada: uso y no abre nada', async () => {
    const open = vi.fn(async (_url: string) => true);
    const lines: string[] = [];
    for (const args of [['../etc'], ['voz', 'extra'], ['https://ejemplo.test']]) {
      expect(
        await panelCommand(
          { env: {}, stateDir: stateDir(), open, print: (l) => lines.push(l) },
          args,
        ),
      ).toBe(1);
    }
    expect(open).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('Uso: pa panel [voz]');
  });

  it('la bandeja llega por la entrada ligera y /voz guarda el token como el panel', () => {
    // Sin cargar cli.ts: pa-ligero reenvía el destino a panelCommand tal cual.
    const ligero = readFileSync('src/pa-ligero.ts', 'utf8');
    expect(ligero).toContain("if (command === 'panel')");
    expect(ligero).toContain('panelCommand(');
    // Primera llamada en un navegador nuevo: /voz acepta #paToken=… (y el ?token= antiguo), lo guarda
    // y lo quita de la barra de direcciones, igual que la página del panel.
    const voz = readFileSync('src/webui/voz-page.ts', 'utf8');
    expect(voz).toContain("ancla.indexOf('#paToken=') === 0");
    expect(voz).toContain("parametros.get('token')");
    expect(voz).toContain('localStorage.setItem(CLAVE, token)');
    expect(voz).toContain("parametros.delete('token')");
  });
});
