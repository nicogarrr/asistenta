import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { PuenteMovil } from '../src/movil/puente.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';

it('TypeScript y Python por HTTP local con ambos teléfonos simulados', async () => {
  const token = randomUUID();
  const proc = spawn(
    process.platform === 'win32' ? 'python' : 'python3',
    ['-X', 'utf8', 'deploy/stardive/windows/puente.py', '--mock', '--puerto', '0'],
    { env: { ...process.env, PA_MOVIL_PUENTE_TOKEN: token } },
  );
  try {
    const [line] = await once(proc.stdout, 'data', { signal: AbortSignal.timeout(10000) });
    const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (!url) throw Error('Sin puerto');
    const bridge = new PuenteMovil(url, token);
    const tool = createMovilControlTool(() => bridge);
    for (const plataforma of ['iphone', 'android'] as const) {
      const r = await tool.execute('1', { plataforma, action: 'leer' });
      expect(r.content[0]).toMatchObject({ text: expect.stringContaining('Aceptar') });
      const vista = (r.details as { vista: string }).vista;
      expect(vista).toMatch(/^[a-f0-9]{20}$/);
      const real = await tool.execute('2', {
        plataforma,
        action: 'tocar',
        x: 100,
        y: 200,
        vista,
        look: true,
      });
      expect(real.details).toMatchObject({ entrega: 'hecho', vista });
      expect(real.content[0]).toMatchObject({ text: expect.stringContaining('Aceptar') });
      const stale = await tool.execute('3', {
        plataforma,
        action: 'tocar',
        x: 100,
        y: 200,
        vista: '0'.repeat(20),
      });
      expect(stale.details).toMatchObject({ entrega: 'no-enviado', vistaInvalida: true });
    }
    const req = { plataforma: 'iphone', accion: 'inicio' } as const;
    expect((await new PuenteMovil(url, 'bad').llamar(req)).ok).toBe(false);
    expect((await bridge.llamar(req, AbortSignal.abort())).entrega).toBe('no-enviado');
    expect(
      (
        await fetch(`${url}/rpc`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: JSON.stringify(req),
        })
      ).status,
    ).toBe(403);
  } finally {
    proc.kill();
  }
}, 20000);
