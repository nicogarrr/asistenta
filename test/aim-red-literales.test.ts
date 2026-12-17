import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AimSink } from '../src/aim/engine.js';
import {
  AIM_LOCK_WINDOW_MS,
  AIM_MAX_FAILURES,
  type AimServer,
  startAimServer,
} from '../src/aim/server.js';

/** Reservas de A1 sobre #2492: los literales del bloqueo por IP quedan fijados, no solo sus nombres. */
const sink: AimSink = {
  screen: { w: 1000, h: 500 },
  absolute: true,
  moveTo: () => undefined,
  down: () => undefined,
  up: () => undefined,
  right: () => undefined,
  scroll: () => undefined,
};

describe('bloqueo por IP de aim: literales fijados', () => {
  let srv: AimServer | undefined;
  afterEach(async () => {
    await srv?.close();
    srv = undefined;
  });
  const desde = (tok: string, ip: string) =>
    new Promise<WebSocket>((resolve, reject) => {
      const w = new WebSocket(`wss://127.0.0.1:${srv?.port}/ws?t=${tok}`, {
        rejectUnauthorized: false,
        localAddress: ip,
      });
      w.once('open', () => resolve(w));
      w.once('error', reject);
      w.once('unexpected-response', (_r, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    });
  const mala = async (ip: string, veces: number) => {
    for (let i = 0; i < veces; i++) await expect(desde('mala', ip)).rejects.toThrow();
  };

  it('los valores son 5 fallos y 5 minutos', () => {
    expect(AIM_MAX_FAILURES).toBe(5);
    expect(AIM_LOCK_WINDOW_MS).toBe(300_000);
  });

  it('4 fallos no bloquean y el quinto si', async () => {
    srv = await startAimServer({ sink, ips: ['127.0.0.1'], port: 0, token: 'buena1' });
    await mala('127.0.0.1', 4);
    (await desde('buena1', '127.0.0.1')).close();
    await mala('127.0.0.1', 1);
    await expect(desde('buena1', '127.0.0.1')).rejects.toThrow(/403/);
  });

  it('la ventana cuenta desde el PRIMER fallo: un fallo tardio no la renueva', async () => {
    let t = 1_000_000;
    srv = await startAimServer({
      sink,
      ips: ['127.0.0.1'],
      port: 0,
      token: 'buena1',
      now: () => t,
    });
    await mala('127.0.0.1', 4);
    t += 4 * 60_000;
    await mala('127.0.0.1', 1); // quinto fallo a los 4 min: bloquea
    await expect(desde('buena1', '127.0.0.1')).rejects.toThrow(/403/);
    t = 1_000_000 + 299_999; // aun dentro de la ventana del primer fallo
    await expect(desde('buena1', '127.0.0.1')).rejects.toThrow(/403/);
    t = 1_000_000 + 300_001; // pasada: se perdona aunque el ultimo fallo fue hace 1 min
    (await desde('buena1', '127.0.0.1')).close();
  });

  it('el tope por defecto es 256 IPs: la mas antigua sin bloqueo se olvida al llenarse', async () => {
    srv = await startAimServer({ sink, ips: ['127.0.0.1'], port: 0, token: 'buena1' });
    await mala('127.0.0.9', 4); // la mas antigua, a un fallo de bloquear
    for (let i = 0; i < 300; i++)
      await expect(
        desde('mala', `127.0.${1 + Math.floor(i / 250)}.${1 + (i % 250)}`),
      ).rejects.toThrow();
    await mala('127.0.0.9', 1); // si se hubiera recordado, este seria el quinto y bloquearia
    (await desde('buena1', '127.0.0.9')).close();
  }, 60_000);
});
