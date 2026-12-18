import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  approvalCapableChannels,
  capabilitiesSummary,
  channelCapabilities,
} from '../src/channels/capabilities.js';
import { chunkForChannel, MessageGateway, parseApprovalReply } from '../src/channels/gateway.js';
import { MessageJournal } from '../src/channels/message-journal.js';
import { ChannelRegistry } from '../src/channels/registry.js';
import { parseSignalEnvelope, setupSignalChannel, signalConfig } from '../src/channels/signal.js';
import type { ChannelAdapter, ChannelHandlers, Inbound, Outbound } from '../src/channels/types.js';
import {
  parseWhatsAppWebhook,
  setupWhatsAppChannel,
  verifyWhatsAppSignature,
  whatsAppWebhookChallenge,
} from '../src/channels/whatsapp.js';

class Fake implements ChannelAdapter {
  sent: Outbound[] = [];
  handlers: ChannelHandlers | null = null;
  drafts: string[] = [];
  finished: string[] = [];
  readonly name: string;
  readonly account: string;
  private readonly draft: boolean;
  constructor(name: string, account = 'main', draft = false) {
    this.name = name;
    this.account = account;
    this.draft = draft;
  }
  async start(h: ChannelHandlers): Promise<void> {
    this.handlers = h;
  }
  async send(o: Outbound): Promise<string | null> {
    this.sent.push(o);
    return `id-${this.sent.length}`;
  }
  async stop(): Promise<void> {}
  isReady(): boolean {
    return this.handlers !== null;
  }
  // Firma real de Telegram; solo se usa si el fake se crea con draft=true.
  async streamDraft(_chat: number, _thread: string | undefined, text: string) {
    if (!this.draft) throw new Error('sin borrador');
    this.drafts.push(text);
    return 'draft-1';
  }
  async finishDraft(_chat: number, _id: string, text: string) {
    this.finished.push(text);
    return true;
  }
}

const handlers = (got: Inbound[] = []): ChannelHandlers =>
  ({
    onMessage: (m: Inbound) => void got.push(m),
    log: () => {},
  }) as unknown as ChannelHandlers;

const inbound = (over: Partial<Inbound> = {}): Inbound =>
  ({
    channel: 'whatsapp',
    account: '123',
    chatId: '34600000000',
    userId: '34600000000',
    text: 'hola',
    authorised: true,
    messageId: 'wamid.1',
    receivedAt: new Date().toISOString(),
    ...over,
  }) as Inbound;

const tmpJournal = () =>
  new MessageJournal(join(mkdtempSync(join(tmpdir(), 'pa-journal-')), 'j.jsonl'));

describe('tabla de capacidades', () => {
  it('telegram real; el resto tras flag apagado por defecto', () => {
    const caps = channelCapabilities({});
    expect(caps.map((c) => [c.channel, c.state])).toEqual([
      ['telegram', 'real'],
      ['correo', 'flag-apagado'],
      ['whatsapp', 'flag-apagado'],
      ['signal', 'flag-apagado'],
      ['slack', 'flag-apagado'],
      ['discord', 'flag-apagado'],
      ['matrix', 'flag-apagado'],
      ['webchat', 'flag-apagado'],
    ]);
    expect(capabilitiesSummary({})).toContain('Telegram real');
  });

  it('solo el «1» exacto enciende un canal (flag de seguridad)', () => {
    expect(channelCapabilities({ PA_WHATSAPP_CANAL: 'si' })[2]?.state).toBe('flag-apagado');
    expect(channelCapabilities({ PA_WHATSAPP_CANAL: '1' })[2]?.state).toBe('flag-encendido');
  });

  it('el correo nunca aprueba, aunque esté listo', () => {
    const ok = approvalCapableChannels(['telegram', 'correo', 'whatsapp'], {});
    expect(ok.map((c) => c.channel)).toEqual(['telegram', 'whatsapp']);
  });

  it('docs/mensajeria.md no se desincroniza de la tabla', () => {
    const doc = readFileSync(join(process.cwd(), 'docs/mensajeria.md'), 'utf8');
    for (const c of channelCapabilities({})) {
      expect(doc).toContain(c.label);
      if (c.flag) expect(doc).toContain(c.flag);
      expect(doc).toContain(String(c.maxTextChars));
    }
  });
});

describe('journal de mensajes', () => {
  it('deduplica entrantes entre reinicios y no guarda el texto', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'pa-journal-')), 'j.jsonl');
    const j1 = new MessageJournal(file);
    const entry = {
      channel: 'whatsapp',
      account: '123',
      chatId: '346',
      messageId: 'wamid.1',
      text: 'secreto de prueba',
    };
    expect(j1.claimInbound(entry)).toBe('nuevo');
    expect(j1.claimInbound(entry)).toBe('duplicado');
    const j2 = new MessageJournal(file); // reinicio
    expect(j2.claimInbound(entry)).toBe('duplicado');
    expect(readFileSync(file, 'utf8')).not.toContain('secreto de prueba');
  });

  it('apunta salientes enviados y fallidos', () => {
    const j = tmpJournal();
    j.recordOutbound({
      channel: 'signal',
      account: '+346',
      chatId: '+347',
      messageId: '9',
      text: 'hola',
      ok: true,
    });
    j.recordOutbound({
      channel: 'signal',
      account: '+346',
      chatId: '+347',
      messageId: null,
      text: 'hola',
      ok: false,
      detail: 'puente caído',
    });
    expect(j.recent().map((e) => e.state)).toEqual(['enviado', 'fallido']);
  });
});

describe('gateway', () => {
  it('trocea al tope del canal y deja los botones en el último trozo', async () => {
    const reg = new ChannelRegistry();
    const tg = new Fake('telegram');
    reg.register(tg);
    await reg.startAll(handlers());
    const gw = new MessageGateway({ registry: reg, env: {} });
    const text = `${'a '.repeat(3_000)}fin`;
    await gw.send({
      channel: 'telegram',
      account: 'main',
      chatId: '1',
      text,
      buttons: [{ label: 'Sí', action: 'approve:x' }],
    });
    expect(tg.sent.length).toBeGreaterThan(1);
    expect(tg.sent.every((s) => s.text.length <= 4_096)).toBe(true);
    expect(tg.sent.slice(0, -1).every((s) => !s.buttons)).toBe(true);
    expect(tg.sent.at(-1)?.buttons).toHaveLength(1);
  });

  it('botones en un canal sin botones: error claro, nada enviado', async () => {
    const reg = new ChannelRegistry();
    const mail = new Fake('correo');
    reg.register(mail);
    await reg.startAll(handlers());
    const gw = new MessageGateway({ registry: reg, env: {} });
    await expect(
      gw.send({
        channel: 'correo',
        account: 'main',
        chatId: 'a@b.es',
        text: '¿sí?',
        buttons: [{ label: 'Sí', action: 'approve:x' }],
      }),
    ).rejects.toThrow(/no tiene botones/);
    expect(mail.sent).toHaveLength(0);
  });

  it('chunkForChannel respeta saltos y topes', () => {
    expect(chunkForChannel('hola', 10)).toEqual(['hola']);
    const chunks = chunkForChannel('uno dos tres cuatro cinco', 9);
    expect(chunks.every((c) => c.length <= 9)).toBe(true);
    expect(chunks.join(' ')).toBe('uno dos tres cuatro cinco');
  });

  async function* deltas(parts: string[]) {
    for (const p of parts) yield p;
  }

  it('streaming en canal no editable: un solo envío final', async () => {
    const reg = new ChannelRegistry();
    const wa = new Fake('whatsapp', '123');
    reg.register(wa);
    await reg.startAll(handlers());
    const gw = new MessageGateway({ registry: reg, env: {} });
    const id = await gw.stream(
      { channel: 'whatsapp', account: '123', chatId: '346' },
      deltas(['Hola ', 'mundo']),
    );
    expect(id).toBe('id-1');
    expect(wa.sent.map((s) => s.text)).toEqual(['Hola mundo']);
  });

  it('streaming en telegram: borrador vivo y cierre sin doble envío', async () => {
    const reg = new ChannelRegistry();
    const tg = new Fake('telegram', 'main', true);
    reg.register(tg);
    await reg.startAll(handlers());
    const gw = new MessageGateway({ registry: reg, env: {} });
    const long = 'x'.repeat(80);
    const id = await gw.stream(
      { channel: 'telegram', account: 'main', chatId: '42' },
      deltas([long, ' y más texto para cerrar la respuesta']),
      { delayMs: 0, minChars: 10 },
    );
    expect(id).toBe('draft-1');
    expect(tg.finished).toHaveLength(1);
    expect(tg.sent).toHaveLength(0); // nada duplicado por el camino normal
  });
});

describe('aprobaciones por canal', () => {
  it('parseApprovalReply: solo autorizado y solo canales de código', () => {
    expect(parseApprovalReply(inbound({ text: 'APROBAR abc123' }), {})).toEqual({
      id: 'abc123',
      approved: true,
    });
    expect(parseApprovalReply(inbound({ text: 'DENEGAR abc123' }), {})?.approved).toBe(false);
    expect(
      parseApprovalReply(inbound({ text: 'APROBAR abc123', authorised: false }), {}),
    ).toBeNull();
    expect(
      parseApprovalReply(inbound({ text: 'APROBAR abc123', channel: 'correo' }), {}),
    ).toBeNull();
    expect(parseApprovalReply(inbound({ text: 'apruebo eso' }), {})).toBeNull();
  });

  it('el registry consume el código pendiente y no abre turno; duplicado fuera', async () => {
    const journal = tmpJournal();
    const reg = new ChannelRegistry({ journal, env: {} });
    const wa = new Fake('whatsapp', '123');
    reg.register(wa);
    const got: Inbound[] = [];
    await reg.startAll(handlers(got));
    const pending = reg.requestApproval({
      id: 'abc123',
      origin: inbound(),
      tool: 'bash',
      reason: 'prueba',
      summary: 'ls',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await wa.handlers?.onMessage(inbound({ text: 'APROBAR abc123', messageId: 'wamid.2' }));
    await expect(pending).resolves.toBe(true);
    expect(got).toHaveLength(0);
    // Reentrega del mismo mensaje: el journal lo descarta.
    await wa.handlers?.onMessage(inbound({ text: 'hola otra vez', messageId: 'wamid.3' }));
    await wa.handlers?.onMessage(inbound({ text: 'hola otra vez', messageId: 'wamid.3' }));
    expect(got).toHaveLength(1);
  });

  it('con solo correo listo la aprobación no se despacha', async () => {
    const reg = new ChannelRegistry({ env: {} });
    const mail = new Fake('correo');
    reg.register(mail);
    let dispatched = 0;
    await reg.startAll({
      ...handlers(),
      onApprovalNeeded: () => void dispatched++,
    } as ChannelHandlers);
    const pending = reg.requestApproval({
      id: 'xyz789',
      origin: inbound({ channel: 'correo' }),
      tool: 'bash',
      reason: 'prueba',
      summary: 'ls',
      expiresAt: new Date(Date.now() + 30).toISOString(),
    });
    await expect(pending).resolves.toBe(false); // caduca sin aprobar: fail-closed
    expect(dispatched).toBe(0);
  });
});

const WA_ENV = {
  PA_WHATSAPP_CANAL: '1',
  PA_WHATSAPP_PHONE_ID: '123',
  PA_WHATSAPP_TOKEN: 'tok',
  PA_WHATSAPP_APP_SECRET: 'secreto',
  PA_WHATSAPP_VERIFY_TOKEN: 'verifica',
  PA_WHATSAPP_CANAL_DUENO: '34600000000',
};

describe('whatsapp tras flag', () => {
  it('apagado por defecto y sin config no hay canal', () => {
    expect(setupWhatsAppChannel({}).channel).toBeNull();
    expect(setupWhatsAppChannel({ PA_WHATSAPP_CANAL: '1' }).channel).toBeNull();
    expect(setupWhatsAppChannel(WA_ENV).channel).not.toBeNull();
  });

  it('webhook: challenge, firma y parseo con lista del dueño', () => {
    expect(
      whatsAppWebhookChallenge(
        { 'hub.mode': 'subscribe', 'hub.verify_token': 'verifica', 'hub.challenge': '42' },
        'verifica',
      ),
    ).toBe('42');
    expect(whatsAppWebhookChallenge({ 'hub.mode': 'subscribe' }, 'verifica')).toBeNull();
    const body = JSON.stringify({ entry: [] });
    const sig = `sha256=${createHmac('sha256', 'secreto').update(body).digest('hex')}`;
    expect(verifyWhatsAppSignature(body, sig, 'secreto')).toBe(true);
    expect(verifyWhatsAppSignature(body, 'sha256=00', 'secreto')).toBe(false);

    const { channel } = setupWhatsAppChannel(WA_ENV);
    expect(channel).not.toBeNull();
    const msgs = parseWhatsAppWebhook(
      {
        entry: [
          {
            changes: [
              {
                value: {
                  contacts: [{ wa_id: '34600000000', profile: { name: 'Nico' } }],
                  messages: [
                    { from: '34600000000', id: 'wamid.1', type: 'text', text: { body: 'hola' } },
                    {
                      from: '34999999999',
                      id: 'wamid.2',
                      type: 'text',
                      text: { body: 'soy otro' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
      {
        phoneNumberId: '123',
        token: 't',
        appSecret: 's',
        verifyToken: 'v',
        ownerNumbers: ['34600000000'],
      },
    );
    expect(msgs.map((m) => [m.text, m.authorised])).toEqual([
      ['hola', true],
      ['soy otro', false],
    ]);
  });

  it('envía por la Graph API con fetch inyectado', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const { channel } = setupWhatsAppChannel(WA_ENV, async (url, init) => {
      calls.push({ url, body: init.body });
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.out' }] }) };
    });
    const id = await channel?.send({
      channel: 'whatsapp',
      account: '123',
      chatId: '+34 600 000 000',
      text: '**hola**',
      format: 'marks',
    });
    expect(id).toBe('wamid.out');
    expect(calls[0]?.url).toContain('/123/messages');
    expect(calls[0]?.body).toContain('34600000000');
    expect(calls[0]?.body).not.toContain('**');
  });
});

const SIGNAL_ENV = {
  PA_SIGNAL_CANAL: '1',
  PA_SIGNAL_NUMERO: '+34600000000',
  PA_SIGNAL_CANAL_DUENO: '+34600000000',
};

describe('signal tras flag', () => {
  it('apagado por defecto; puente remoto rechazado sin opt-in', () => {
    expect(setupSignalChannel({}).channel).toBeNull();
    expect(setupSignalChannel(SIGNAL_ENV).channel).not.toBeNull();
    const remote = signalConfig({ ...SIGNAL_ENV, PA_SIGNAL_PUENTE: 'https://ejemplo.es:8080' });
    expect(remote.config).toBeNull();
    const remoteOk = signalConfig({
      ...SIGNAL_ENV,
      PA_SIGNAL_PUENTE: 'https://ejemplo.es:8080',
      PA_SIGNAL_PUENTE_REMOTO: '1',
    });
    expect(remoteOk.config).not.toBeNull();
  });

  it('parsea sobres, ignora syncMessage y marca autorizado solo al dueño', () => {
    const cfg = {
      bridgeUrl: 'http://127.0.0.1:8080',
      number: '+34600000000',
      ownerNumbers: ['+34600000000'],
    };
    const msg = parseSignalEnvelope(
      {
        envelope: {
          sourceNumber: '+34600000000',
          timestamp: 1_700_000_000_000,
          dataMessage: { message: 'hola', timestamp: 1_700_000_000_000 },
        },
      },
      cfg,
    );
    expect(msg?.authorised).toBe(true);
    expect(msg?.text).toBe('hola');
    expect(
      parseSignalEnvelope({ envelope: { sourceNumber: '+346', syncMessage: {} } }, cfg),
    ).toBeNull();
    const other = parseSignalEnvelope(
      { envelope: { sourceNumber: '+34999999999', dataMessage: { message: 'ey' } } },
      cfg,
    );
    expect(other?.authorised).toBe(false);
  });

  it('sondea el puente y envía por /v2/send con fetch inyectado', async () => {
    const calls: string[] = [];
    const { channel } = setupSignalChannel(SIGNAL_ENV, async (url, init) => {
      calls.push(`${init.method} ${url}`);
      if (url.includes('/v1/receive/')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              envelope: {
                sourceNumber: '+34600000000',
                timestamp: 1,
                dataMessage: { message: 'hola', timestamp: 1 },
              },
            },
          ],
        };
      }
      return { ok: true, status: 201, json: async () => ({ timestamp: 99 }) };
    });
    const got: Inbound[] = [];
    await channel?.start(handlers(got));
    expect(got.map((m) => m.text)).toEqual(['hola']);
    const id = await channel?.send({
      channel: 'signal',
      account: '+34600000000',
      chatId: '+34600000000',
      text: 'respuesta',
    });
    expect(id).toBe('99');
    expect(calls.some((c) => c.includes('/v2/send'))).toBe(true);
    await channel?.stop();
  });
});
