import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { capabilitiesFor } from '../src/channels/capabilities.js';
import {
  parseWhatsAppWebhook,
  WhatsAppChannel,
  type WhatsAppConfig,
} from '../src/channels/whatsapp.js';
import { esDmDuenoMensajeria, esHiloDuenoMensajeria } from '../src/memory/superficies.js';
import { comandoPersonalChat } from '../src/personal/chat.js';
import { notaPersonalDesdeEstado } from '../src/personal/contexto.js';
import {
  consentir,
  PREGUNTAS_ENTREVISTA,
  responderEntrevista,
} from '../src/personal/entrevista.js';
import { AlmacenPersonal, estadoVacio } from '../src/personal/estado.js';
import { correrEvalsPersonales } from '../src/personal/evals.js';
import { botonesFeedback, parseAccionFeedback } from '../src/personal/feedback.js';

/**
 * Mensajería del dueño tras flag (orden 2026-12-13): WhatsApp con botones
 * interactivos (útil/no útil), reacciones y citas; el dueño reconocido en
 * WhatsApp/Signal para perfil aplicado y `/personal`, fail-closed sin
 * flag; evals personales sobre esa superficie. Sin cuentas: todo falso.
 */

const DUENO = '34600000000';
const WA_ENV = {
  PA_WHATSAPP_CANAL: '1',
  PA_WHATSAPP_CANAL_DUENO: DUENO,
  PA_SIGNAL_CANAL: '1',
  PA_SIGNAL_CANAL_DUENO: `+${DUENO}`,
};
const WA_CONFIG: WhatsAppConfig = {
  phoneNumberId: '123',
  token: 'token-de-prueba',
  appSecret: 'secreto-de-prueba',
  verifyToken: 'verifica',
  ownerNumbers: [DUENO],
};

const webhook = (messages: unknown[]) => ({
  entry: [{ changes: [{ value: { messages } }] }],
});
const base = { from: DUENO, timestamp: '1765600000' };

describe('whatsapp: botones, reacciones y citas entrantes', () => {
  it('la pulsación de botón entra como texto con su acción y cita', () => {
    const [m] = parseWhatsAppWebhook(
      webhook([
        {
          ...base,
          id: 'wamid.2',
          type: 'interactive',
          context: { id: 'wamid.1' },
          interactive: {
            type: 'button_reply',
            button_reply: { id: 'fb:util:resumen-1', title: '👍 Útil' },
          },
        },
      ]),
      WA_CONFIG,
    );
    expect(m?.text).toBe('👍 Útil [fb:util:resumen-1]');
    expect(m?.replyToMessageId).toBe('wamid.1');
    expect(m?.authorised).toBe(true);
  });

  it('reacción y respuesta citada citan el mensaje original', () => {
    const msgs = parseWhatsAppWebhook(
      webhook([
        {
          ...base,
          id: 'wamid.3',
          type: 'reaction',
          reaction: { message_id: 'wamid.1', emoji: '👎' },
        },
        { ...base, id: 'wamid.4', type: 'text', context: { id: 'wamid.1' }, text: { body: 'eso' } },
      ]),
      WA_CONFIG,
    );
    expect(msgs[0]?.text).toBe('[Reacción 👎 a tu mensaje]');
    expect(msgs[0]?.replyToMessageId).toBe('wamid.1');
    expect(msgs[1]?.replyToMessageId).toBe('wamid.1');
  });

  it('un timestamp corrupto no tumba el lote ni inventa fecha', () => {
    const [m] = parseWhatsAppWebhook(
      webhook([
        { ...base, id: 'wamid.5', timestamp: 'ayer', type: 'text', text: { body: 'hola' } },
      ]),
      WA_CONFIG,
    );
    expect(m?.text).toBe('hola');
    expect(m?.sentAt).toBeUndefined();
  });
});

describe('whatsapp: envío con botones interactivos', () => {
  function canal() {
    const enviados: Array<Record<string, unknown>> = [];
    const ch = new WhatsAppChannel(WA_CONFIG, async (_url, init) => {
      enviados.push(JSON.parse(init.body) as Record<string, unknown>);
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.9' }] }) };
    });
    return { ch, enviados };
  }

  it('útil/no útil salen como interactivo con cita; la tabla lo declara', async () => {
    const { ch, enviados } = canal();
    const id = await ch.send({
      channel: 'whatsapp',
      account: '123',
      chatId: DUENO,
      text: 'Hecho: resumen enviado. ¿Te ha servido?',
      buttons: botonesFeedback('resumen-1'),
      replyToMessageId: 'wamid.1',
    });
    expect(id).toBe('wamid.9');
    expect(enviados[0]).toMatchObject({
      type: 'interactive',
      context: { message_id: 'wamid.1' },
      interactive: {
        type: 'button',
        action: {
          buttons: [
            { type: 'reply', reply: { id: 'fb:util:resumen-1', title: '👍 Útil' } },
            { type: 'reply', reply: { id: 'fb:no-util:resumen-1', title: '👎 No útil' } },
          ],
        },
      },
    });
    expect(capabilitiesFor('whatsapp', WA_ENV)?.buttons).toBe(true);
    // Las aprobaciones siguen por código, nunca por botón.
    expect(capabilitiesFor('whatsapp', WA_ENV)?.approvals).toBe('codigo');
  });

  it('más de 3 botones: error claro y nada enviado', async () => {
    const { ch, enviados } = canal();
    await expect(
      ch.send({
        channel: 'whatsapp',
        account: '123',
        chatId: DUENO,
        text: 'elige',
        buttons: [1, 2, 3, 4].map((n) => ({ label: `Opción ${n}`, action: `op:${n}` })),
      }),
    ).rejects.toThrow(/como mucho 3 botones/);
    expect(enviados).toHaveLength(0);
  });

  it('sin botones sigue siendo texto plano de siempre', async () => {
    const { ch, enviados } = canal();
    await ch.send({ channel: 'whatsapp', account: '123', chatId: DUENO, text: 'hola' });
    expect(enviados[0]).toMatchObject({ type: 'text', text: { body: 'hola' } });
  });
});

describe('dueño por mensajería tras flag (perfil y /personal)', () => {
  const dm = { channel: 'whatsapp', chatId: DUENO, userId: DUENO, authorised: true };

  it('DM autorizado con flag y número en la lista: dueño', () => {
    expect(esDmDuenoMensajeria(dm, WA_ENV)).toBe(true);
    expect(
      esDmDuenoMensajeria(
        { channel: 'signal', chatId: `+${DUENO}`, userId: `+${DUENO}`, authorised: true },
        WA_ENV,
      ),
    ).toBe(true);
  });

  it('fail-closed: sin flag, fuera de lista, no autorizado o grupo', () => {
    expect(esDmDuenoMensajeria(dm, { ...WA_ENV, PA_WHATSAPP_CANAL: '0' })).toBe(false);
    expect(esDmDuenoMensajeria(dm, {})).toBe(false);
    expect(esDmDuenoMensajeria({ ...dm, authorised: false }, WA_ENV)).toBe(false);
    const otro = '34611111111';
    expect(
      esDmDuenoMensajeria(
        { channel: 'whatsapp', chatId: otro, userId: otro, authorised: true },
        WA_ENV,
      ),
    ).toBe(false);
    expect(
      esDmDuenoMensajeria(
        { channel: 'signal', chatId: 'group:abc', userId: `+${DUENO}`, authorised: true },
        WA_ENV,
      ),
    ).toBe(false);
    expect(esDmDuenoMensajeria({ ...dm, channel: 'telegram' }, WA_ENV)).toBe(false);
  });

  it('por hilo (rutinas/voz sobre ese hilo) la misma regla', () => {
    expect(esHiloDuenoMensajeria(`whatsapp:123:${DUENO}`, WA_ENV)).toBe(true);
    expect(esHiloDuenoMensajeria(`signal:+${DUENO}:+${DUENO}`, WA_ENV)).toBe(true);
    expect(esHiloDuenoMensajeria(`whatsapp:123:${DUENO}`, {})).toBe(false);
    expect(esHiloDuenoMensajeria('signal:+34600000000:group:abc', WA_ENV)).toBe(false);
    expect(esHiloDuenoMensajeria('whatsapp:123:34611111111', WA_ENV)).toBe(false);
  });
});

describe('feedback útil/no útil desde mensajería', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  it('botonesFeedback y su lectura son ida y vuelta', () => {
    const [util, noUtil] = botonesFeedback('resumen 1/x');
    expect(util && parseAccionFeedback(util.action)).toEqual({
      veredicto: 'util',
      accionId: 'resumen-1-x',
    });
    expect(noUtil && parseAccionFeedback(noUtil.action)?.veredicto).toBe('no-util');
    expect(parseAccionFeedback('approve:x')).toBeNull();
  });

  it('«👍 Útil» y «👎 No útil …» registran feedback hablando', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mensajeria-dueno-'));
    dirs.push(dir);
    const r1 = comandoPersonalChat('👍 Útil', dir);
    expect(r1.texto).toContain('útil');
    const r2 = comandoPersonalChat('👎 No útil más corto la próxima vez', dir);
    // Sin consentimiento de aprendizaje la corrección no se aprende, pero
    // el feedback queda guardado y se dice por qué (puerta de feedback.ts).
    expect(r2.texto).toContain('Feedback guardado');
    const estado = new AlmacenPersonal(dir).cargar();
    expect(estado.feedback.map((f) => f.veredicto)).toEqual(['util', 'no-util']);
    expect(estado.feedback[1]?.correccion).toBe('más corto la próxima vez');
  });
});

describe('perfil aplicado con evals en la superficie nueva', () => {
  it('consentido aplica en el hilo del dueño whatsapp; sin flag, no', () => {
    let e = estadoVacio();
    for (const p of PREGUNTAS_ENTREVISTA) {
      e = responderEntrevista(e, `respuesta de ${p.id}`, '2026-12-13T00:00:00.000Z');
    }
    e = consentir(e, 'estilo', true);
    // La puerta del turno (run-turn) inyecta la nota solo en hilo del dueño.
    const notaEn = (threadKey: string, env: Record<string, string | undefined>) =>
      esHiloDuenoMensajeria(threadKey, env) ? notaPersonalDesdeEstado(e, 'responde') : '';
    expect(notaEn(`whatsapp:123:${DUENO}`, WA_ENV)).toContain('respuesta de longitud');
    expect(notaEn(`whatsapp:123:${DUENO}`, {})).toBe('');
    expect(notaEn('whatsapp:123:34611111111', WA_ENV)).toBe('');
    // Y la batería personal sigue verde midiendo esa misma nota.
    const informe = correrEvalsPersonales(e);
    expect(informe.nota).toBe(1);
    expect(informe.fallos).toEqual([]);
  });
});
