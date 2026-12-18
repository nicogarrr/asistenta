/**
 * «Abrir Orbit» en la bandeja de Windows: Orbit no tiene una dirección fija
 * (token por arranque), así que `pa orbit --abrir` abre su propia página en
 * el navegador y la bandeja nunca lee ni pasa ese token.
 */
import { describe, expect, it, vi } from 'vitest';
import { ORBIT_USAGE, orbitCommand } from '../src/orbit/cli.js';

function servidorFalso() {
  return vi.fn(async () => ({
    port: 8791,
    token: 'token-de-sesion',
    close: async () => {},
  }));
}

describe('pa orbit --abrir', () => {
  it('abre su dirección local con el token de sesión', async () => {
    const open = vi.fn(async (_url: string) => true);
    const lines: string[] = [];
    const code = await orbitCommand(['--abrir'], {
      start: servidorFalso(),
      open,
      print: (l) => lines.push(l),
      waitStop: async () => {},
    });
    expect(code).toBe(0);
    expect(open).toHaveBeenCalledWith('http://127.0.0.1:8791/?t=token-de-sesion');
    expect(ORBIT_USAGE).toContain('[--abrir]');
  });

  it('sin --abrir no abre el navegador (como siempre, imprime la dirección)', async () => {
    const open = vi.fn(async (_url: string) => true);
    const code = await orbitCommand([], {
      start: servidorFalso(),
      open,
      print: () => {},
      waitStop: async () => {},
    });
    expect(code).toBe(0);
    expect(open).not.toHaveBeenCalled();
  });

  it('si el navegador no se abre, lo dice y Orbit sigue en marcha', async () => {
    const open = vi.fn(async (_url: string) => false);
    const lines: string[] = [];
    const code = await orbitCommand(['--abrir'], {
      start: servidorFalso(),
      open,
      print: (l) => lines.push(l),
      waitStop: async () => {},
    });
    expect(code).toBe(0);
    expect(lines.join('\n')).toContain('No he podido abrir el navegador');
    expect(lines.join('\n')).toContain('http://127.0.0.1:8791/?t=token-de-sesion');
  });
});
