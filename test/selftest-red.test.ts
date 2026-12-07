import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { closeYtdlpGuard } from '../src/media/ytdlp-guard.js';
import { correrSondasRed } from '../src/selftest-red.js';

let hayYtdlp = true;
try {
  execFileSync(process.env.ASISTENTA_YTDLP || 'yt-dlp', ['--version'], { stdio: 'ignore' });
} catch {
  hayYtdlp = false;
}

describe('sondas de red real de pa selftest', () => {
  it('sin internet, web y YouTube salen SIN RED (no fallo) y la sonda local se mide de verdad', async () => {
    const rs = await correrSondasRed({ stateDir: '/tmp', alcanzable: async () => false });
    await closeYtdlpGuard();
    expect(rs.map((r) => r.estado).slice(0, 2)).toEqual(['sin-red', 'sin-red']);
    if (hayYtdlp) {
      expect(rs[2]?.estado).toBe('ok');
      expect(rs[2]?.detalle).toContain('0 peticiones');
    }
  }, 60_000);

  it('el interruptor apagado hace FALLAR la sonda local (no se vende como cerrado)', async () => {
    const prev = process.env.PA_YTDLP_GUARD_PROXY;
    process.env.PA_YTDLP_GUARD_PROXY = '0';
    try {
      const rs = await correrSondasRed({ stateDir: '/tmp', alcanzable: async () => false });
      expect(rs[2]?.estado).toBe('fallo');
    } finally {
      if (prev === undefined) delete process.env.PA_YTDLP_GUARD_PROXY;
      else process.env.PA_YTDLP_GUARD_PROXY = prev;
    }
  }, 60_000);
});
