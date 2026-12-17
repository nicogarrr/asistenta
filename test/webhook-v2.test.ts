import { createHash, createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { signWebhook, startWebhookServer, webhookConfig } from '../src/webhook.js';

const TOKEN = 'k'.repeat(30);
let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

const NOW = 1_800_000_000_000;
const ts = (ms = NOW) => String(Math.floor(ms / 1000));

async function server(signed = true, clock = { t: NOW }) {
  const fired: string[] = [];
  const s = await startWebhookServer({
    port: 0,
    token: TOKEN,
    allow: [],
    perMinute: 500,
    signed,
    now: () => clock.t,
    trigger: async (name) => {
      fired.push(name);
      return { status: 202, message: `lanzada "${name}"` };
    },
  });
  close = s.close;
  const call = (path: string, headers: Record<string, string>, body = '') =>
    fetch(`http://127.0.0.1:${s.port}${path}`, {
      method: 'POST',
      headers,
      body: body || undefined,
    });
  return { fired, call, clock };
}
const v2 = (path: string, body = '', t = ts()) => ({
  'x-webhook-timestamp': t,
  'x-webhook-signature-v2': signWebhook(TOKEN, t, 'POST', path, body),
});

describe('webhook firma V2 (PA_WEBHOOK_SIGNED=1)', () => {
  it('la config lo lee del entorno y es opt-in', () => {
    const base = { PA_WEBHOOK_PORT: '8787', PA_WEBHOOK_TOKEN: TOKEN };
    expect(webhookConfig(base)).toMatchObject({ signed: false });
    expect(webhookConfig({ ...base, PA_WEBHOOK_SIGNED: '1' })).toMatchObject({ signed: true });
    expect(webhookConfig({ ...base, PA_WEBHOOK_SIGNED: '0' })).toMatchObject({ signed: false });
    expect(webhookConfig({ ...base, PA_WEBHOOK_SIGNED: 'true' })).toEqual({
      error: expect.stringMatching(/PA_WEBHOOK_SIGNED.*1 o 0/),
    });
  });

  it('la firma cubre marca de tiempo, método, ruta y resumen del cuerpo', () => {
    const body = '{"a":1}';
    const digest = createHash('sha256').update(body).digest('hex');
    const want = createHmac('sha256', TOKEN).update(`${ts()}.POST./hook/x.${digest}`).digest('hex');
    expect(signWebhook(TOKEN, ts(), 'POST', '/hook/x', body)).toBe(want);
  });

  it('firma buena: lanza la rutina', async () => {
    const s = await server();
    const r = await s.call('/hook/resumen', v2('/hook/resumen', '{"a":1}'), '{"a":1}');
    expect(r.status).toBe(202);
    expect(s.fired).toEqual(['resumen']);
  });

  it('con el modo V2 el token Bearer a secas ya no vale', async () => {
    const s = await server();
    const r = await s.call('/hook/resumen', { authorization: `Bearer ${TOKEN}` });
    expect(r.status).toBe(401);
    expect(s.fired).toEqual([]);
  });

  it('una firma solo del cuerpo (sin marca de tiempo ni ruta) se rechaza', async () => {
    const s = await server();
    const old = createHmac('sha256', TOKEN).update('').digest('hex');
    const r = await s.call('/hook/resumen', {
      'x-webhook-signature': old,
      'x-webhook-signature-v2': old,
      'x-webhook-timestamp': ts(),
    });
    expect(r.status).toBe(401);
    expect(s.fired).toEqual([]);
  });

  it('sin cabeceras o con formato raro: 401', async () => {
    const s = await server();
    expect((await s.call('/hook/a', {})).status).toBe(401);
    const h = v2('/hook/a');
    expect(
      (await s.call('/hook/a', { 'x-webhook-timestamp': h['x-webhook-timestamp'] })).status,
    ).toBe(401);
    expect((await s.call('/hook/a', { ...h, 'x-webhook-signature-v2': 'zz' })).status).toBe(401);
    expect((await s.call('/hook/a', { ...h, 'x-webhook-timestamp': 'ayer' })).status).toBe(401);
    expect(s.fired).toEqual([]);
  });

  it('cuerpo cambiado: 401', async () => {
    const s = await server();
    const r = await s.call('/hook/a', v2('/hook/a', 'uno'), 'dos');
    expect(r.status).toBe(401);
  });

  it('firma de una ruta usada en otra: 401', async () => {
    const s = await server();
    const r = await s.call('/hook/b', v2('/hook/a'));
    expect(r.status).toBe(401);
    expect(s.fired).toEqual([]);
  });

  it('firma con otro secreto: 401', async () => {
    const s = await server();
    const t = ts();
    const r = await s.call('/hook/a', {
      'x-webhook-timestamp': t,
      'x-webhook-signature-v2': signWebhook('o'.repeat(30), t, 'POST', '/hook/a', ''),
    });
    expect(r.status).toBe(401);
  });

  it('marca de tiempo vieja o del futuro (más de 5 min): 401; dentro de la ventana: vale', async () => {
    const s = await server();
    const viejo = ts(NOW - 5 * 60_000 - 2000);
    const futuro = ts(NOW + 5 * 60_000 + 2000);
    expect((await s.call('/hook/a', v2('/hook/a', '', viejo))).status).toBe(401);
    expect((await s.call('/hook/a', v2('/hook/a', '', futuro))).status).toBe(401);
    expect((await s.call('/hook/a', v2('/hook/a', '', ts(NOW - 4 * 60_000)))).status).toBe(202);
  });

  it('la misma petición repetida se rechaza (replay), y caduca con la ventana', async () => {
    const s = await server();
    const h = v2('/hook/a');
    expect((await s.call('/hook/a', h)).status).toBe(202);
    expect((await s.call('/hook/a', h)).status).toBe(401);
    expect(s.fired).toEqual(['a']);
  });

  it('un 401 por firma mala no gasta el replay de una firma buena', async () => {
    const s = await server();
    const h = v2('/hook/a');
    await s.call('/hook/a', { ...h, 'x-webhook-signature-v2': 'f'.repeat(64) });
    expect((await s.call('/hook/a', h)).status).toBe(202);
  });

  it('cuerpo mayor que el tope: 413 aunque la firma sea buena', async () => {
    const s = await server();
    const big = 'x'.repeat(33 * 1024);
    expect((await s.call('/hook/a', v2('/hook/a', big), big)).status).toBe(413);
    expect(s.fired).toEqual([]);
  });

  it('sin el modo V2 todo sigue como antes: Bearer vale y las cabeceras V2 se ignoran', async () => {
    const s = await server(false);
    expect((await s.call('/hook/a', { authorization: `Bearer ${TOKEN}` })).status).toBe(202);
    expect((await s.call('/hook/a', v2('/hook/a'))).status).toBe(401);
  });
});
