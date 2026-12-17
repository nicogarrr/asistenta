import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALERT_INGEST_PATH,
  type Alert,
  type AlertInbox,
  signAlert,
  startAlertInbox,
} from '../src/alerts/inbox.js';

const SECRET = 'test-secret-0123456789';
let inbox: AlertInbox | null = null;
afterEach(async () => {
  await inbox?.close();
  inbox = null;
});

function post(
  port: number,
  body: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(8).toString('hex');
  const sig = signAlert(SECRET, ts, nonce, body);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: ALERT_INGEST_PATH,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-alert-ts': ts,
          'x-alert-nonce': nonce,
          'x-alert-sig': sig,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => {
          data += c;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(data) }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('alert inbox: onDelivered', () => {
  it('llama al hook solo tras entregar, con la alerta ya validada', async () => {
    const delivered: Alert[] = [];
    inbox = startAlertInbox({
      port: 0,
      token: SECRET,
      send: async () => true,
      onDelivered: (a) => {
        delivered.push(a);
      },
    });
    if (!inbox) throw new Error('no arranco');
    await inbox.ready;
    const res = await post(
      inbox.port,
      JSON.stringify({
        id: 'a1',
        source: 'cavaai',
        severity: 'critical',
        title: 'Caída',
        text: 'x',
      }),
    );
    expect(res.status).toBe(202);
    await sleep(50);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({ id: 'a1', title: 'Caída', severity: 'critical' });
  });

  it('un duplicado no vuelve a llamar al hook', async () => {
    let calls = 0;
    inbox = startAlertInbox({
      port: 0,
      token: SECRET,
      send: async () => true,
      onDelivered: () => {
        calls++;
      },
    });
    if (!inbox) throw new Error('no arranco');
    await inbox.ready;
    const body = JSON.stringify({ id: 'a2', source: 'cavaai', severity: 'info', title: 'Aviso' });
    expect((await post(inbox.port, body)).status).toBe(202);
    expect((await post(inbox.port, body)).status).toBe(200);
    await sleep(50);
    expect(calls).toBe(1);
  });

  it('si la entrega falla no se llama al hook', async () => {
    let calls = 0;
    inbox = startAlertInbox({
      port: 0,
      token: SECRET,
      send: async () => false,
      onDelivered: () => {
        calls++;
      },
    });
    if (!inbox) throw new Error('no arranco');
    await inbox.ready;
    const res = await post(
      inbox.port,
      JSON.stringify({ id: 'a3', source: 'cavaai', severity: 'info', title: 'Aviso' }),
    );
    expect(res.status).toBe(503);
    await sleep(50);
    expect(calls).toBe(0);
  });

  it('un hook que falla no tumba la entrega ni la respuesta', async () => {
    inbox = startAlertInbox({
      port: 0,
      token: SECRET,
      send: async () => true,
      onDelivered: () => {
        throw new Error('el apunte ha fallado');
      },
    });
    if (!inbox) throw new Error('no arranco');
    await inbox.ready;
    const res = await post(
      inbox.port,
      JSON.stringify({ id: 'a4', source: 'cavaai', severity: 'info', title: 'Aviso' }),
    );
    expect(res.status).toBe(202);
  });
});
