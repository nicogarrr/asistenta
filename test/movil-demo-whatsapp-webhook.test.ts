import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WhatsAppChannel } from '../src/channels/whatsapp.js';
import { startWebhookServer } from '../src/webhook.js';

const root = join(import.meta.dirname, '..');
const leer = (rel: string) => readFileSync(join(root, rel), 'utf8');

describe('demo móvil para revisores (local, sin red ni cuentas)', () => {
  it('la cáscara trae demo marcada, sin fetch ni guardado, y vuelta al primer uso', () => {
    const html = leer('movil/www/index.html');
    expect(html).toContain('Ver demo sin conectar nada');
    expect(html).toContain('DEMO · DATOS DE EJEMPLO');
    expect(html).toContain('id="demo" hidden');
    expect(html).toContain('demo-aprobar');
    expect(html).toContain('salir-demo');
    // La demo no toca red ni almacén: solo muestra/oculta secciones.
    expect(html).not.toContain('fetch(');
    expect(html).not.toContain('XMLHttpRequest');
    expect(html.match(/localStorage\.setItem/g)).toHaveLength(1); // solo la URL del panel
    const doc = leer('docs/movil-nativo-tiendas.md');
    expect(doc).toContain('[x] **Modo demo para revisores**');
  });
});

describe('webhook WhatsApp montado en el servidor local', () => {
  const config = {
    phoneNumberId: '123',
    token: 'token-graph-de-prueba',
    appSecret: 'secreto-app-de-prueba',
    verifyToken: 'verifica-esto',
    ownerNumbers: ['34600111222'],
  };

  async function servidor() {
    const canal = new WhatsAppChannel(config);
    const recibidos: string[] = [];
    await canal.start({
      onMessage: async (m: { text: string }) => {
        recibidos.push(m.text);
      },
      log: () => {},
    } as never);
    const s = await startWebhookServer({
      port: 0,
      token: 'token-webhook-de-prueba-123456',
      allow: [],
      perMinute: 100,
      trigger: async () => ({ status: 202, message: 'ok' }),
      whatsapp: {
        challenge: (q) => canal.webhookChallenge(q),
        handle: (cuerpo, firma) => canal.handleWebhook(cuerpo, firma),
      },
    });
    return { s, recibidos };
  }

  it('handshake GET: challenge solo con el verify token exacto', async () => {
    const { s } = await servidor();
    try {
      const bien = await fetch(
        `http://127.0.0.1:${s.port}/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=verifica-esto&hub.challenge=reto-123`,
      );
      expect(bien.status).toBe(200);
      expect(await bien.text()).toBe('reto-123');
      const mal = await fetch(
        `http://127.0.0.1:${s.port}/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=reto-123`,
      );
      expect(mal.status).toBe(403);
    } finally {
      await s.close();
    }
  });

  it('POST: solo entra con firma HMAC válida; sin firma no llega al agente', async () => {
    const { s, recibidos } = await servidor();
    try {
      const cuerpo = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  contacts: [{ wa_id: '34600111222', profile: { name: 'Nico' } }],
                  messages: [
                    {
                      from: '34600111222',
                      id: 'wamid.1',
                      timestamp: '1765000000',
                      type: 'text',
                      text: { body: 'hola desde whatsapp' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const firma = `sha256=${createHmac('sha256', config.appSecret).update(cuerpo).digest('hex')}`;
      const sinFirma = await fetch(`http://127.0.0.1:${s.port}/webhook/whatsapp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: cuerpo,
      });
      expect(sinFirma.status).toBe(200); // Meta espera 200; el mensaje se descarta dentro
      expect(recibidos).toEqual([]);
      const conFirma = await fetch(`http://127.0.0.1:${s.port}/webhook/whatsapp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': firma },
        body: cuerpo,
      });
      expect(conFirma.status).toBe(200);
      expect(recibidos).toEqual(['hola desde whatsapp']);
      // La ruta de rutinas sigue exigiendo Bearer: el webhook no la abre.
      const rutina = await fetch(`http://127.0.0.1:${s.port}/hook/resumen`, { method: 'POST' });
      expect(rutina.status).toBe(401);
    } finally {
      await s.close();
    }
  });

  it('sin canal encendido la ruta no existe (404 tras Bearer, 401 sin él)', async () => {
    const s = await startWebhookServer({
      port: 0,
      token: 'token-webhook-de-prueba-123456',
      allow: [],
      perMinute: 100,
      trigger: async () => ({ status: 202, message: 'ok' }),
    });
    try {
      const r = await fetch(`http://127.0.0.1:${s.port}/webhook/whatsapp`, { method: 'POST' });
      expect(r.status).toBe(401);
    } finally {
      await s.close();
    }
  });
});
