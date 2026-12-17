import { createServer, request as httpRequest } from 'node:http';
import { type AddressInfo, connect, type Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import { startGuardProxy } from '../src/browser/guard-proxy.js';

// Auditor 5 sobre #2489: close() no cerraba las conexiones salientes (HTTP ni CONNECT).
// Aqui el destino acepta y no responde nunca; tras close() no debe quedar ninguna abierta.
async function esperar(cond: () => boolean, ms = 3000): Promise<void> {
  const fin = Date.now() + ms;
  while (!cond() && Date.now() < fin) await new Promise((r) => setTimeout(r, 20));
}

describe('startGuardProxy().close() cierra las conexiones salientes', () => {
  it('HTTP: el destino que no responde pierde la conexion', async () => {
    const abiertas = new Set<Socket>();
    const dest = createServer(() => undefined); // nunca responde
    dest.on('connection', (s) => {
      abiertas.add(s);
      s.on('close', () => abiertas.delete(s));
    });
    await new Promise<void>((ok) => dest.listen(0, '127.0.0.1', () => ok()));
    const dport = (dest.address() as AddressInfo).port;
    const proxy = await startGuardProxy({ allowPrivate: true });
    const req = httpRequest({
      host: '127.0.0.1',
      port: proxy.port,
      path: `http://127.0.0.1:${dport}/x`,
    });
    req.on('error', () => undefined);
    req.end();
    await esperar(() => abiertas.size === 1);
    expect(abiertas.size).toBe(1);
    await proxy.close();
    await esperar(() => abiertas.size === 0);
    expect(abiertas.size).toBe(0);
    dest.close();
  });

  it('CONNECT: el tunel hacia un destino mudo tambien se cierra', async () => {
    const abiertas = new Set<Socket>();
    const dest = createServer();
    dest.on('connection', (s) => {
      abiertas.add(s);
      s.on('close', () => abiertas.delete(s));
    });
    await new Promise<void>((ok) => dest.listen(0, '127.0.0.1', () => ok()));
    const dport = (dest.address() as AddressInfo).port;
    const proxy = await startGuardProxy({ allowPrivate: true });
    const c = connect(proxy.port, '127.0.0.1', () =>
      c.write(`CONNECT 127.0.0.1:${dport} HTTP/1.1\r\nHost: x\r\n\r\n`),
    );
    c.on('error', () => undefined);
    await esperar(() => abiertas.size === 1);
    expect(abiertas.size).toBe(1);
    await proxy.close();
    await esperar(() => abiertas.size === 0);
    expect(abiertas.size).toBe(0);
    c.destroy();
    dest.close();
  });
});
