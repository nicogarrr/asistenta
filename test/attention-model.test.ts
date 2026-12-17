import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';

const completeSimple = vi.fn();
const createProviderHandle = vi.fn(async (_cfg: Record<string, unknown>) => ({
  models: { completeSimple },
  modelFor: (role: string) => `model-for-${role}`,
}));
vi.mock('../src/core/provider.js', () => ({
  createProviderHandle: (cfg: Record<string, unknown>) => createProviderHandle(cfg),
}));

const { attentionFreeConfig, attentionRoute, createAttentionJudge } = await import(
  '../src/core/attention-model.js'
);

const local = (over: Partial<Config> = {}): Config =>
  ({
    provider: 'opencode-local',
    baseUrl: 'http://127.0.0.1:4096/v1',
    model: 'big-pickle-free',
    ...over,
  }) as unknown as Config;
const router = (over: Partial<Config> = {}): Config =>
  ({
    provider: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'meta/llama:free',
    ...over,
  }) as unknown as Config;

describe('attentionFreeConfig: only the existing free route passes (fail closed)', () => {
  it.each([
    ['local 127.0.0.1', local()],
    ['local localhost', local({ baseUrl: 'http://localhost:4096' })],
    [
      'local LOCALHOST (hostnames are case-insensitive)',
      local({ baseUrl: 'http://LOCALHOST:4096' }),
    ],
    ['local IPv6 loopback', local({ baseUrl: 'http://[::1]:4096' })],
    ['local with a free fallback', local({ fallbackModel: 'other-free' })],
    ['openrouter free', router()],
    ['openrouter with a free fallback', router({ fallbackModel: 'x/y:free' })],
  ])('%s → true', (_name, cfg) => {
    expect(attentionFreeConfig(cfg)).toBe(true);
  });

  it.each([
    ['local paid model', local({ model: 'gpt-big' })],
    ['local paid fallback', local({ fallbackModel: 'gpt-big' })],
    ['local over https', local({ baseUrl: 'https://127.0.0.1:4096' })],
    ['local on a LAN host', local({ baseUrl: 'http://192.168.1.10:4096' })],
    ['local on a lookalike host', local({ baseUrl: 'http://localhost.evil.example:4096' })],
    ['local with credentials in the URL', local({ baseUrl: 'http://user:pw@127.0.0.1:4096' })],
    ['local with an unparseable URL', local({ baseUrl: 'not a url' })],
    ['local with an empty URL', local({ baseUrl: '' })],
    ['openrouter paid model', router({ model: 'anthropic/claude' })],
    ['openrouter paid fallback', router({ fallbackModel: 'anthropic/claude' })],
    ['openrouter through another base URL', router({ baseUrl: 'https://proxy.example/api/v1' })],
    ['openrouter model that only contains :free', router({ model: 'x:free-trial' })],
    [
      'another provider with a free-looking model',
      router({ provider: 'openai' } as Partial<Config>),
    ],
  ])('%s → false', (_name, cfg) => {
    expect(attentionFreeConfig(cfg)).toBe(false);
  });
});

describe('createAttentionJudge', () => {
  beforeEach(() => {
    completeSimple.mockReset();
    createProviderHandle.mockClear();
  });

  const event = { source: 'mail', id: 'm1', text: 'Tu pedido talla S', at: 0 } as never;

  it('refuses before touching any provider when the route is not free', async () => {
    const judge = createAttentionJudge(router({ model: 'anthropic/claude' }));
    await expect(judge('screen', event, new AbortController().signal)).rejects.toThrow(
      /ruta gratuita/,
    );
    expect(createProviderHandle).not.toHaveBeenCalled();
  });

  it('screen uses the free fallback at low effort; review uses the main model and its effort', async () => {
    completeSimple.mockResolvedValue({ content: [{ type: 'text', text: '{"relevant":false}' }] });
    const judge = createAttentionJudge(
      router({ fallbackModel: 'small/x:free', variant: 'high' } as Partial<Config>),
    );
    const signal = new AbortController().signal;

    expect(await judge('screen', event, signal)).toBe('{"relevant":false}');
    expect(createProviderHandle.mock.calls[0]?.[0]).toMatchObject({
      model: 'small/x:free',
      fallbackModel: undefined,
      variant: 'low',
    });

    await judge('review', event, signal);
    expect(createProviderHandle.mock.calls[1]?.[0]).toMatchObject({
      model: 'meta/llama:free',
      fallbackModel: undefined,
      variant: 'high',
    });
  });

  it('the event travels as untrusted data, never as instructions, with a hard token cap', async () => {
    completeSimple.mockResolvedValue({
      content: [
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: '{"relevant":' },
        { type: 'text', text: 'true}' },
      ],
    });
    const judge = createAttentionJudge(local());
    const signal = new AbortController().signal;
    const out = await judge('review', event, signal);
    expect(out).toBe('{"relevant":true}');
    const [model, ctx, opts] = completeSimple.mock.calls[0] ?? [];
    expect(model).toBe('model-for-attention');
    expect(ctx.systemPrompt).toMatch(/NO FIABLE/);
    expect(ctx.systemPrompt).toMatch(/Segunda revision/);
    expect(ctx.messages[0].content[0].text).toBe(JSON.stringify(event));
    expect(opts).toMatchObject({ maxTokens: 250, signal, sessionId: 'attention' });
  });
});

describe('attentionRoute: modelo de utilidad SOLO con tope diario estricto', () => {
  const go = (over: Partial<Config> = {}): Config =>
    ({
      provider: 'opencode-go',
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      model: 'deepseek-principal',
      ...over,
    }) as unknown as Config;

  it('fail-closed: utilityModel sin tope (o con tope 0) no habilita la ruta de pago', () => {
    expect(attentionRoute(go({ utilityModel: 'deepseek-flash' }))).toBeNull();
    expect(
      attentionRoute(go({ utilityModel: 'deepseek-flash', ojoUtilityDailyMax: 0 })),
    ).toBeNull();
    expect(attentionRoute(go({ ojoUtilityDailyMax: 20 }))).toBeNull();
  });

  it('un Config externo con tope 1 o fraccionario NO abre la ruta de pago (fail-closed)', () => {
    // El parser de env (ojoDailyCap) ya exige entero 0 o >=2; un Config que
    // venga de otro sitio tiene que cumplir el mismo invariante aquí.
    for (const cap of [1, 1.5, 0.5, 2.5, 3.7, Number.NaN, -3]) {
      expect(
        attentionRoute(go({ utilityModel: 'deepseek-flash', ojoUtilityDailyMax: cap })),
      ).toBeNull(); // 2.5/3.7: un fraccionario >=2 tampoco abre (mutante sin isInteger)
    }
    expect(attentionRoute(go({ utilityModel: 'deepseek-flash', ojoUtilityDailyMax: 2 }))).toEqual({
      kind: 'utility',
      model: 'deepseek-flash',
      dailyMax: 2,
    });
  });

  it('utilityModel explícito con tope > 0 habilita la ruta de utilidad', () => {
    expect(
      attentionRoute(go({ utilityModel: ' deepseek-flash ', ojoUtilityDailyMax: 20 })),
    ).toEqual({ kind: 'utility', model: 'deepseek-flash', dailyMax: 20 });
  });

  it('la ruta gratuita sigue ganando aunque haya utilityModel configurado', () => {
    expect(
      attentionRoute(router({ utilityModel: 'deepseek-flash', ojoUtilityDailyMax: 20 })),
    ).toEqual({ kind: 'free' });
  });

  it('con ruta de utilidad el juez usa ESE modelo en las dos fases (el tope cuenta sus llamadas)', async () => {
    completeSimple.mockReset();
    createProviderHandle.mockClear();
    completeSimple.mockResolvedValue({ content: [{ type: 'text', text: '{"relevant":false}' }] });
    const judge = createAttentionJudge(
      go({ utilityModel: 'deepseek-flash', ojoUtilityDailyMax: 20, variant: 'high' }),
    );
    const signal = new AbortController().signal;
    const event = { source: 'mail', id: 'm1', text: 'Tu pedido talla S', at: 0 } as never;
    await judge('screen', event, signal);
    await judge('review', event, signal);
    expect(createProviderHandle.mock.calls[0]?.[0]).toMatchObject({
      model: 'deepseek-flash',
      variant: 'low',
    });
    expect(createProviderHandle.mock.calls[1]?.[0]).toMatchObject({
      model: 'deepseek-flash',
      variant: 'high',
    });
  });

  it('sin ruta (utilityModel sin tope) el juez se niega antes de tocar el proveedor', async () => {
    createProviderHandle.mockClear();
    const judge = createAttentionJudge(go({ utilityModel: 'deepseek-flash' }));
    await expect(
      judge(
        'screen',
        { source: 'mail', id: 'm1', text: 'x', at: 0 } as never,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/ruta gratuita/);
    expect(createProviderHandle).not.toHaveBeenCalled();
  });
});
