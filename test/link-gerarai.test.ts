import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildLinkProofBody,
  handleLinkCommand,
  type LinkFetch,
  normalizeGerarAiUrl,
  parseLinkCode,
  signLinkProof,
} from '../src/alerts/link-gerarai.js';

const CODE = 'A'.repeat(43);
const SECRET = 's'.repeat(40);
const ME = '123456789';

function base(over: Partial<Parameters<typeof handleLinkCommand>[0]> = {}) {
  const calls: Array<{ url: string; init: Parameters<LinkFetch>[1] }> = [];
  const f: LinkFetch = async (url, init) => {
    calls.push({ url, init });
    return { status: 200 };
  };
  return {
    calls,
    input: {
      args: CODE,
      chatId: ME,
      userId: ME,
      isGroup: false,
      isOwnerDm: true,
      secret: SECRET,
      baseUrl: 'https://gerar.example.com',
      fetch: f,
      nowMs: () => 1_700_000_000_000,
      ...over,
    },
  };
}

describe('/link de GerarAI', () => {
  it('acepta solo un token con la forma de GerarAI', () => {
    expect(parseLinkCode(` ${CODE} `)).toBe(CODE);
    expect(parseLinkCode('corto')).toBeNull();
    expect(parseLinkCode(`${CODE} extra`)).toBeNull();
    expect(parseLinkCode('A'.repeat(65))).toBeNull();
    expect(parseLinkCode(`${'A'.repeat(39)}!`)).toBeNull();
    expect(parseLinkCode('A'.repeat(40))).toBe('A'.repeat(40));
    expect(parseLinkCode('A'.repeat(64))).toBe('A'.repeat(64));
  });

  it('firma HMAC-SHA256 de timestamp.cuerpo en hex', () => {
    const body = buildLinkProofBody({ token: CODE, chatId: ME, userId: ME });
    const expected = createHmac('sha256', SECRET).update(`1700000000.${body}`).digest('hex');
    expect(signLinkProof(SECRET, '1700000000', body)).toBe(expected);
    expect(signLinkProof(SECRET, '1700000001', body)).not.toBe(expected);
    expect(signLinkProof('t'.repeat(40), '1700000000', body)).not.toBe(expected);
  });

  it('el cuerpo lleva ids como texto y chat privado', () => {
    expect(JSON.parse(buildLinkProofBody({ token: CODE, chatId: ME, userId: ME }))).toEqual({
      token: CODE,
      chat_id: ME,
      telegram_user_id: ME,
      chat_type: 'private',
    });
  });

  it('URL: HTTPS siempre, HTTP solo a loopback, sin credenciales ni query', () => {
    expect(normalizeGerarAiUrl('https://a.example.com/')).toBe('https://a.example.com');
    expect(normalizeGerarAiUrl('https://a.example.com/x/')).toBe('https://a.example.com/x');
    expect(normalizeGerarAiUrl('http://127.0.0.1:8000')).toBe('http://127.0.0.1:8000');
    expect(normalizeGerarAiUrl('http://localhost:8000')).toBe('http://localhost:8000');
    expect(normalizeGerarAiUrl('http://a.example.com')).toBeNull();
    expect(normalizeGerarAiUrl('http://192.168.1.5')).toBeNull();
    expect(normalizeGerarAiUrl('https://u:p@a.example.com')).toBeNull();
    expect(normalizeGerarAiUrl('https://a.example.com/?x=1')).toBeNull();
    expect(normalizeGerarAiUrl('ftp://a.example.com')).toBeNull();
    expect(normalizeGerarAiUrl('no es url')).toBeNull();
    expect(normalizeGerarAiUrl(undefined)).toBeNull();
  });

  it('envía la prueba firmada al endpoint y borra el mensaje', async () => {
    const { calls, input } = base();
    const r = await handleLinkCommand(input);
    expect(calls).toHaveLength(1);
    const c = calls[0];
    if (!c) throw new Error('sin llamada');
    expect(c.url).toBe('https://gerar.example.com/api/telegram/link-proof');
    expect(c.init.method).toBe('POST');
    expect(c.init.redirect).toBe('error');
    expect(c.init.headers['x-asistenta-timestamp']).toBe('1700000000');
    expect(c.init.headers['x-asistenta-signature']).toBe(
      signLinkProof(SECRET, '1700000000', c.init.body),
    );
    expect(c.init.headers['content-type']).toBe('application/json');
    expect(r.deleteOriginal).toBe(true);
    expect(r.reply).toContain('Prueba enviada');
  });

  it('rechaza grupos y chats donde chat.id != from.id sin llamar a la red', async () => {
    for (const over of [{ isGroup: true }, { chatId: '-100999' }, { userId: '5' }]) {
      const { calls, input } = base(over);
      const r = await handleLinkCommand(input);
      expect(calls).toHaveLength(0);
      expect(r.reply).toContain('chat privado');
      expect(r.deleteOriginal).toBe(true);
    }
  });

  it('solo el dueño: cualquier otro (o sin dato) no firma ni llama a la red', async () => {
    for (const isOwnerDm of [false, undefined as unknown as boolean]) {
      const { calls, input } = base({ isOwnerDm });
      const r = await handleLinkCommand(input);
      expect(calls).toHaveLength(0);
      expect(r.reply).toContain('dueño');
      expect(r.deleteOriginal).toBe(true);
      expect(r.reply).not.toContain(CODE);
    }
  });

  it('sin código válido no llama a la red ni borra', async () => {
    const { calls, input } = base({ args: 'hola' });
    const r = await handleLinkCommand(input);
    expect(calls).toHaveLength(0);
    expect(r.deleteOriginal).toBe(false);
    expect(r.reply).toContain('Uso: /link');
  });

  it('fail-closed sin secreto, con secreto corto o sin URL válida', async () => {
    for (const over of [
      { secret: undefined },
      { secret: 'x'.repeat(31) },
      { baseUrl: undefined },
      { baseUrl: 'http://gerar.example.com' },
    ]) {
      const { calls, input } = base(over);
      const r = await handleLinkCommand(input);
      expect(calls).toHaveLength(0);
      expect(r.deleteOriginal).toBe(false);
      expect(r.reply).toContain('falta configurar');
    }
    const { calls, input } = base({ secret: 'x'.repeat(32) });
    await handleLinkCommand(input);
    expect(calls).toHaveLength(1);
  });

  it('mapea las respuestas de GerarAI sin filtrar el código ni el secreto', async () => {
    const cases: Array<[number, string, boolean]> = [
      [401, 'rechazado', true],
      [403, 'rechazado', true],
      [404, 'no reconoce', true],
      [409, 'no reconoce', true],
      [410, 'no reconoce', true],
      [422, 'no reconoce', true],
      [500, 'error (500)', false],
      [429, 'error (429)', false],
    ];
    for (const [status, text, del] of cases) {
      const { input } = base({ fetch: async () => ({ status }) });
      const r = await handleLinkCommand(input);
      expect(r.reply).toContain(text);
      expect(r.deleteOriginal).toBe(del);
      expect(r.reply).not.toContain(CODE);
      expect(r.reply).not.toContain(SECRET);
    }
  });

  it('un fallo de red no filtra detalles y deja reintentar', async () => {
    const { input } = base({
      fetch: async () => {
        throw new Error(`connect ECONNREFUSED https://gerar.example.com ${CODE}`);
      },
    });
    const r = await handleLinkCommand(input);
    expect(r.reply).toContain('No he podido llegar');
    expect(r.reply).not.toContain(CODE);
    expect(r.reply).not.toContain('ECONNREFUSED');
    expect(r.deleteOriginal).toBe(false);
  });
});
