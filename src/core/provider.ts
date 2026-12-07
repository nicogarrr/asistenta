import type { Model, MutableModels } from '@earendil-works/pi-ai';
import type { Config } from '../config.js';
import { log } from '../log.js';
import { vaultGet } from '../vault.js';
import { createGeminiSignatureFetch } from './gemini-signature.js';
import { createHy4ZeroFetch, HY4, HY4_BASE } from './hy4-zero.js';
import { KeyPool, parseExtraKeys } from './key-pool.js';
import { resolveModelCaps } from './models.js';

/**
 * Provider wiring.
 *
 * `space-bunny-free` is not in pi-ai's bundled catalog, so we register the model
 * ourselves against the OpenAI-compatible adapter. Two things this file is
 * responsible for that are easy to get wrong:
 *
 * 1. Auth goes through a custom `authContext`, not `process.env`. The key lives in
 *    the vault and is fetched per run, so rotating a secret does not need a restart.
 * 2. `auth` is `{ apiKey: ... }`. Passing the `ApiKeyAuth` object directly compiles
 *    fine and fails at request time with "Provider is not configured".
 */
export interface ProviderHandle {
  models: MutableModels;
  model: Model<string>;
  /** Stream function for the agent: adds the per-conversation session header Go requires. */
  streamFn: MutableModels['streamSimple'];
  /** The model with the Go client headers for one session (identity for other endpoints). */
  modelFor: (sessionId?: string) => Model<string>;
  /**
   * The configured quota fallback (config.fallbackModel), same endpoint and
   * auth, with the same per-session Go headers. Undefined when no fallback is
   * configured: agent code must not invent one.
   */
  fallbackFor?: (sessionId?: string) => Model<string>;
  /**
   * /modelo: un modelo ya registrado en este proveedor (PA_MODEL o
   * PA_FALLBACK_MODEL) por id, con las mismas cabeceras por sesión. Undefined
   * si el id no está registrado: nunca se inventa un modelo.
   */
  modelById?: (id: string, sessionId?: string) => Model<string> | undefined;
  /**
   * La cadena de respaldo en orden (PA_FALLBACK_MODEL y luego PA_FALLBACK_MODELS),
   * con las cabeceras por sesión. Ausente o vacía = sin respaldo.
   */
  fallbackChainFor?: (sessionId?: string) => Model<string>[];
  /**
   * PA_EXTRA_API_KEYS: aparca la clave en uso (429/cuota) y pasa a la siguiente.
   * false = no queda ninguna libre. Ausente = una sola clave.
   */
  rotateKey?: () => boolean;
  /**
   * PA_UTILITY_MODEL con las cabeceras por sesión: para resúmenes y extracción de
   * hechos. Ausente = se usa el principal.
   */
  utilityFor?: (sessionId?: string) => Model<string>;
}

/** PA_MODELO_RAPIDO si hay que registrarlo (no es el principal ni el respaldo). */
export function fastModelIds(
  config: Pick<Config, 'model' | 'fallbackModel' | 'fastModel'>,
): string[] {
  const id = config.fastModel?.trim() ?? '';
  return id === '' || id === config.model || id === config.fallbackModel ? [] : [id];
}

/** PA_UTILITY_MODEL si hay que registrarlo (no es el principal ni el respaldo). */
export function utilityModelIds(
  config: Pick<Config, 'model' | 'fallbackModel' | 'utilityModel'>,
): string[] {
  const id = config.utilityModel?.trim() ?? '';
  return id === '' || id === config.model || id === config.fallbackModel ? [] : [id];
}

/**
 * Modelos de respaldo en orden: PA_FALLBACK_MODEL y luego PA_FALLBACK_MODELS, sin
 * repetir ni el principal.
 */
export function fallbackChainIds(
  config: Pick<Config, 'model' | 'fallbackModel' | 'fallbackModels'>,
): string[] {
  const out: string[] = [];
  for (const raw of [config.fallbackModel ?? '', ...(config.fallbackModels ?? [])]) {
    const id = raw.trim();
    if (id === '' || id === config.model || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

/** Identifies this client to OpenCode Go (own user agent, never a generic SDK name). */
export const CLIENT_USER_AGENT = 'asistenta/1.0';

/** True for any OpenCode endpoint (Zen or Go): both document the own-UA + session rules. */
export function isOpenCodeEndpoint(baseUrl: string): boolean {
  return /^https:\/\/opencode\.ai\/(zen(\/|$)|inference\/go\/openai\/v1$)/.test(baseUrl);
}

/** True for the OpenRouter endpoint. */
export function isOpenRouterEndpoint(baseUrl: string): boolean {
  return /^https:\/\/openrouter\.ai(\/|$)/.test(baseUrl);
}

/** True for Google's Gemini endpoints (OpenAI-compatible layer or native). */
export function isGoogleEndpoint(baseUrl: string): boolean {
  return /^https:\/\/generativelanguage\.googleapis\.com(\/|$)/.test(baseUrl);
}

/**
 * OpenCode Go asks API clients to send their own user agent and a stable session id
 * in `x-opencode-session` for each conversation (https://opencode.ai/docs/go/).
 * Without it the endpoint answers 400 MissingSessionID. Only added for Go.
 */
export function goHeaders(sessionId: string | undefined): Record<string, string> {
  // La ruta nueva (/inference/go/openai/v1) exige la sesión (medido 7-dic-2026: sin ella, 400
  // MissingSessionID): si quien llama no da una, va una fija en vez de omitir la cabecera.
  return {
    'User-Agent': CLIENT_USER_AGENT,
    'x-opencode-session': sessionId || DEFAULT_GO_SESSION,
  };
}

export const DEFAULT_GO_SESSION = 'pa-default';

/**
 * Cuota/uso de Go y prueba de clave: 200 con clave válida, 401 con una inválida (medido
 * 7-dic-2026). La ruta nueva de chat NO tiene `{base}/usage` (404).
 */
export const GO_USAGE_URL = 'https://opencode.ai/inference/go/v1/usage';

/**
 * PA_MODELS (config.extraModels): ids que /modelo puede elegir además de
 * PA_MODEL y PA_FALLBACK_MODEL, sin repetir esos dos. Mismo endpoint y auth;
 * nunca se usan solos: solo si el dueño los elige.
 */
export function extraModelIds(
  config: Pick<Config, 'model' | 'fallbackModel' | 'extraModels'>,
): string[] {
  const taken = new Set([config.model, config.fallbackModel ?? '']);
  const out: string[] = [];
  for (const raw of config.extraModels ?? []) {
    const id = raw.trim();
    if (id === '' || taken.has(id)) continue;
    taken.add(id);
    out.push(id);
  }
  return out;
}

function extraModelDef(config: Config, id: string) {
  const c = resolveModelCaps({ ...config, model: id }, { envOverrides: false });
  return {
    id,
    name: id,
    api: 'openai-completions' as const,
    provider: config.provider,
    baseUrl: config.baseUrl,
    ...(isGoogleEndpoint(config.baseUrl) ? { compat: { supportsStore: false } } : {}),
    input: (c.supportsImages ? ['text', 'image'] : ['text']) as Array<'text' | 'image'>,
    reasoning: c.reasoning,
    contextWindow: c.contextWindow,
    maxTokens: c.maxOutput,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

/**
 * pi-ai (catálogo, cliente OpenAI) solo se carga al crear el proveedor del modelo:
 * las órdenes `pa …` que no hablan con el modelo no lo pagan al arrancar.
 */
async function loadPiAi() {
  const [core, completions, catalog] = await Promise.all([
    import('@earendil-works/pi-ai'),
    import('@earendil-works/pi-ai/api/openai-completions.lazy'),
    import('@earendil-works/pi-ai/models'),
  ]);
  return {
    createModels: core.createModels,
    envApiKeyAuth: core.envApiKeyAuth,
    normalizeContext: core.normalizeContext,
    openAICompletionsApi: completions.openAICompletionsApi,
    createProvider: catalog.createProvider,
  };
}

export async function createProviderHandle(config: Config): Promise<ProviderHandle> {
  if (
    process.env.PA_HY4_REPLACE_DEEPSEEK === '1' &&
    ['deepseek-v4.1-flash', 'deepseek-v4.1-flash-free'].includes(config.model) &&
    ['opencode', 'opencode-local'].includes(config.providerPreset ?? '')
  ) {
    // Operational ceiling, not the provider's unconfirmed contractual expiry.
    if (Date.now() >= Date.parse('2026-11-30T10:56:00Z')) {
      throw new Error('Promoción Hy4 terminada: no se restaura otro modelo automáticamente.');
    }
    config = {
      ...config,
      model: HY4,
      providerPreset: 'opencode',
      provider: 'opencode-go',
      baseUrl: HY4_BASE,
    };
  }
  if (config.provider === 'opencode-local') {
    return createLocalHandle(config);
  }
  const hy4 = config.model === HY4;
  if (hy4) {
    if (config.providerPreset !== 'opencode') throw new Error('Hy4 requiere OpenCode Go');
    config = {
      ...config,
      baseUrl: HY4_BASE,
      provider: 'opencode-go',
      fallbackModel: undefined,
      fallbackModels: undefined,
      extraModels: [],
      fastModel: undefined,
      utilityModel: undefined,
    };
  }
  const { createModels, createProvider, envApiKeyAuth, openAICompletionsApi } = await loadPiAi();
  // Capacidades del catalogo (env > preset > defaults). El modelo de fallback
  // puede tener otra ventana/precio y se resuelve por separado.
  const caps = resolveModelCaps(config);
  // PA_CONTEXT_WINDOW y compañía describen PA_MODEL: el respaldo usa su
  // propia ficha del catálogo, no la ventana del principal.
  const fallbackCaps =
    config.fallbackModel && config.fallbackModel !== config.model
      ? resolveModelCaps({ ...config, model: config.fallbackModel }, { envOverrides: false })
      : caps;
  // La clave de siempre primero; PA_EXTRA_API_KEYS son de reserva para el MISMO
  // endpoint y se turnan con 429/cuota (KeyPool). Se lee en cada petición.
  const keys = new KeyPool([
    await resolveApiKey(config.baseUrl),
    ...(hy4 ? [] : parseExtraKeys(process.env.PA_EXTRA_API_KEYS)),
  ]);

  const models = createModels({
    authContext: {
      env: async (name: string) => (name === 'OPENCODE_API_KEY' ? keys.current() : undefined),
      fileExists: async () => false,
    },
  });

  const provider = createProvider({
    id: config.provider,
    name: config.provider,
    baseUrl: config.baseUrl,
    auth: { apiKey: envApiKeyAuth('API key', ['OPENCODE_API_KEY']) },
    models: [
      {
        id: config.model,
        name: config.model,

        api: 'openai-completions',
        provider: config.provider,
        baseUrl: config.baseUrl,
        // Google rechaza el campo `store` con 400 ("Unknown name store") y la
        // autodeteccion de pi-ai no conoce ese endpoint: sin override manda
        // store:false y toda llamada falla. Verificado con llamada real
        // (400 con store, 200 sin el).
        ...(isGoogleEndpoint(config.baseUrl) ? { compat: { supportsStore: false } } : {}),
        // Image input is not optional here: computer use is the whole point.
        input: (caps.supportsImages ? ['text', 'image'] : ['text']) as Array<'text' | 'image'>,
        reasoning: caps.reasoning,
        contextWindow: caps.contextWindow,
        maxTokens: caps.maxOutput,
        // Unknown cost, not zero cost. See docs note: budget code must not treat 0 as free.
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
      // Quota fallback (P2-17): same endpoint, same auth, same capabilities as
      // the primary; only the model id changes. Registered here because pi-ai's
      // catalog does not know this provider's models.
      ...(config.fallbackModel
        ? [
            {
              id: config.fallbackModel,
              name: config.fallbackModel,
              api: 'openai-completions' as const,
              provider: config.provider,
              baseUrl: config.baseUrl,
              ...(isGoogleEndpoint(config.baseUrl) ? { compat: { supportsStore: false } } : {}),
              input: (fallbackCaps.supportsImages ? ['text', 'image'] : ['text']) as Array<
                'text' | 'image'
              >,
              reasoning: fallbackCaps.reasoning,
              contextWindow: fallbackCaps.contextWindow,
              maxTokens: fallbackCaps.maxOutput,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            },
          ]
        : []),
      // PA_FALLBACK_MODELS (el resto de la cadena de respaldo) y PA_MODELS (para
      // elegir con /modelo), cada uno con su ficha y registrado una sola vez.
      ...[
        ...new Set([
          ...fallbackChainIds(config).filter((id) => id !== config.fallbackModel),
          ...extraModelIds(config),
          ...utilityModelIds(config),
          ...fastModelIds(config),
        ]),
      ].map((id) => extraModelDef(config, id)),
    ],
    api: { 'openai-completions': openAICompletionsApi() },
  });

  models.setProvider(provider);
  const model = models.getModel(config.provider, config.model);
  if (!model) {
    throw new Error(`model ${config.provider}/${config.model} not registered`);
  }
  const go = isOpenCodeEndpoint(config.baseUrl);
  // Go needs its client + session headers on whatever model is being streamed,
  // including a fallback the agent swapped in mid-run. Wrapping the passed
  // model (instead of always the primary) is what makes the fallback effective
  // on Go endpoints; for the primary the result is identical to the old
  // override, since initialState.model carries no headers.
  const withGoHeaders = (m: Model<string>, sessionId?: string): Model<string> =>
    go ? ({ ...m, headers: { ...m.headers, ...goHeaders(sessionId) } } as Model<string>) : m;
  const modelFor = (sessionId?: string): Model<string> => withGoHeaders(model, sessionId);
  // Gemini 3.x: devolver extra_content.google.thought_signature de cada tool
  // call (si no, HTTP 400 tras la primera herramienta). Solo endpoints Google.
  const signatureFetch = isGoogleEndpoint(config.baseUrl)
    ? createGeminiSignatureFetch()
    : undefined;
  const hy4Fetch = hy4 ? createHy4ZeroFetch() : undefined;
  if (hy4Fetch) {
    // Summaries/fact extraction call models.completeSimple directly. Guard
    // the shared SDK entry points too, not only the interactive streamFn.
    const rawStream = models.streamSimple.bind(models);
    const rawComplete = models.completeSimple.bind(models);
    models.streamSimple = (m, context, options) =>
      rawStream(withGoHeaders(m, options?.sessionId), context, { ...options, fetch: hy4Fetch });
    models.completeSimple = (m, context, options) =>
      rawComplete(withGoHeaders(m, options?.sessionId), context, { ...options, fetch: hy4Fetch });
  }

  const streamFn: ProviderHandle['streamFn'] = (m, context, options) =>
    models.streamSimple(
      withGoHeaders(m, options?.sessionId),
      context,
      hy4Fetch
        ? { ...options, fetch: hy4Fetch }
        : signatureFetch && !options?.fetch
          ? { ...options, fetch: signatureFetch }
          : options,
    );
  const fallback = config.fallbackModel
    ? models.getModel(config.provider, config.fallbackModel)
    : undefined;
  if (config.fallbackModel && !fallback) {
    throw new Error(`fallback model ${config.provider}/${config.fallbackModel} not registered`);
  }
  const fallbackFor = fallback
    ? (sessionId?: string): Model<string> => withGoHeaders(fallback, sessionId)
    : undefined;
  log.info('provider ready', {
    provider: config.provider,
    model: config.model,
    baseUrl: config.baseUrl,
  });
  const modelById = (id: string, sessionId?: string): Model<string> | undefined => {
    const m = models.getModel(config.provider, id);
    return m ? withGoHeaders(m, sessionId) : undefined;
  };
  const chain = fallbackChainIds(config)
    .map((id) => models.getModel(config.provider, id))
    .filter((m): m is Model<string> => m !== undefined);
  const fallbackChainFor = chain.length
    ? (sessionId?: string): Model<string>[] => chain.map((m) => withGoHeaders(m, sessionId))
    : undefined;
  const rotateKey =
    keys.size > 1
      ? (): boolean => {
          const moved = keys.rotate();
          log.warn(
            moved
              ? 'API key out of quota: switching to the next one'
              : 'every API key is out of quota',
            { key: keys.position, of: keys.size },
          );
          return moved;
        }
      : undefined;
  const utilityId = config.utilityModel?.trim() ?? '';
  const utility =
    utilityId && utilityId !== config.model
      ? models.getModel(config.provider, utilityId)
      : undefined;
  const utilityFor = utility
    ? (sessionId?: string): Model<string> => withGoHeaders(utility, sessionId)
    : undefined;
  return {
    models,
    model,
    streamFn,
    modelFor,
    fallbackFor,
    modelById,
    fallbackChainFor,
    rotateKey,
    utilityFor,
  };
}

/**
 * Comprueba que hay clave del modelo SIN abrir nada (ni red ni modelos). `pa chat`
 * la llama antes de reservar recursos: si falta, sale al instante con el mensaje
 * de siempre en vez de retener la consola 15 s (la retención fail-closed de
 * controlled-daemon solo tiene sentido cuando ya se abrió algo). Mismo criterio
 * que createProviderHandle: `opencode-local` no necesita clave aquí.
 */
export async function checkProviderKey(config: Config): Promise<void> {
  if (config.provider === 'opencode-local') return;
  await resolveApiKey(config.baseUrl);
}

// Exportada para los tests de orden de resolución (env vs almacén).
export async function resolveApiKey(baseUrl: string): Promise<string> {
  if (isOpenRouterEndpoint(baseUrl)) {
    // Nunca la clave de OpenCode contra OpenRouter: seria un 401 y una fuga
    // del secreto a un tercero. Solo vault provider:openrouterKey o
    // OPENROUTER_API_KEY, con error claro si falta.
    const fromVault = await vaultGet('provider:openrouterKey');
    if (fromVault) return fromVault;
    const fromEnv = process.env.OPENROUTER_API_KEY;
    if (fromEnv) return fromEnv;
    throw new Error(
      'no OpenRouter API key: run `pa vault set-stdin provider:openrouterKey` or set OPENROUTER_API_KEY',
    );
  }
  if (isGoogleEndpoint(baseUrl)) {
    // Gemini: nunca la clave de OpenCode. Vault provider:geminiKey o
    // GEMINI_API_KEY/GOOGLE_API_KEY, con error claro si falta.
    const fromVault = await vaultGet('provider:geminiKey');
    if (fromVault) return fromVault;
    const fromEnv = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
    if (fromEnv) return fromEnv;
    throw new Error(
      'no Gemini API key: run `pa vault set-stdin provider:geminiKey` or set GEMINI_API_KEY',
    );
  }
  if (!isOpenCodeEndpoint(baseUrl)) {
    // Endpoint OpenAI-compatible custom (Cerebras, vLLM, ...): NUNCA la
    // clave de OpenCode ni vault provider:apiKey - un typo en PA_BASE_URL
    // enviaria el secreto OpenCode a un tercero (hallazgo auditor #103).
    // Falla cerrado si no hay PA_API_KEY explicita.
    if (process.env.PA_API_KEY) return process.env.PA_API_KEY;
    throw new Error(
      `no API key for custom endpoint ${baseUrl}: set PA_API_KEY (the OpenCode key is never sent to third-party endpoints)`,
    );
  }
  // La env manda sobre el almacén: una provider:apiKey vieja (p. ej. de la
  // época zen/v1) no puede tapar una OPENCODE_GO_API_KEY puesta a propósito
  // en el .env (bloqueo de Nico, 2-nov-2026: el 401 venía de la vieja).
  const fromEnv = process.env.OPENCODE_GO_API_KEY;
  if (fromEnv) return fromEnv;
  const fromVault = await vaultGet('provider:apiKey');
  if (fromVault) return fromVault;
  throw new Error(
    'no API key: double-click instalar.bat or run `pa vault set-stdin provider:apiKey` or set OPENCODE_GO_API_KEY',
  );
}

/**
 * Handle para `opencode serve` local: sin key aqui (la guarda el propio serve),
 * streamFn va al cliente local y completeSimple (resumenes y extraccion de
 * hechos) se rutea por el mismo stream porque serve NO habla OpenAI
 * chat-completions (medido: su API es de sesiones).
 */
async function createLocalHandle(config: Config): Promise<ProviderHandle> {
  const { createModels, createProvider, envApiKeyAuth, normalizeContext, openAICompletionsApi } =
    await loadPiAi();
  const { createOpenCodeLocalStream, DEFAULT_OPENCODE_LOCAL } = await import('./opencode-local.js');
  const caps = resolveModelCaps(config);
  // PA_CONTEXT_WINDOW y compañía describen PA_MODEL: el respaldo usa su
  // propia ficha del catálogo, no la ventana del principal.
  const fallbackCaps =
    config.fallbackModel && config.fallbackModel !== config.model
      ? resolveModelCaps({ ...config, model: config.fallbackModel }, { envOverrides: false })
      : caps;
  const stream = createOpenCodeLocalStream({
    url: config.baseUrl,
    model: config.model,
    variant: config.variant,
    ...DEFAULT_OPENCODE_LOCAL,
  });
  const models = createModels({
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  const provider = createProvider({
    id: config.provider,
    name: config.provider,
    baseUrl: config.baseUrl,
    auth: { apiKey: envApiKeyAuth('API key', ['OPENCODE_API_KEY']) },
    models: [
      {
        id: config.model,
        name: config.model,
        api: 'openai-completions',
        provider: config.provider,
        baseUrl: config.baseUrl,
        input: (caps.supportsImages ? ['text', 'image'] : ['text']) as Array<'text' | 'image'>,
        reasoning: caps.reasoning,
        contextWindow: caps.contextWindow,
        maxTokens: caps.maxOutput,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
      // Quota fallback (P2-17): the local serve exposes the -free siblings on
      // the same endpoint and auth, so the fallback is the same entry with a
      // different id. Without this registration the opencode-local preset -
      // the one with a default fallback - had none (auditor #162).
      ...(config.fallbackModel
        ? [
            {
              id: config.fallbackModel,
              name: config.fallbackModel,
              api: 'openai-completions' as const,
              provider: config.provider,
              baseUrl: config.baseUrl,
              input: (fallbackCaps.supportsImages ? ['text', 'image'] : ['text']) as Array<
                'text' | 'image'
              >,
              reasoning: fallbackCaps.reasoning,
              contextWindow: fallbackCaps.contextWindow,
              maxTokens: fallbackCaps.maxOutput,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            },
          ]
        : []),
      // PA_MODELS: otros modelos para elegir con /modelo, cada uno con su ficha.
      ...extraModelIds(config).map((id) => extraModelDef(config, id)),
    ],
    api: { 'openai-completions': openAICompletionsApi() },
  });
  models.setProvider(provider);
  const model = models.getModel(config.provider, config.model);
  if (!model) {
    throw new Error(`model ${config.provider}/${config.model} not registered`);
  }
  const localFallback = config.fallbackModel
    ? models.getModel(config.provider, config.fallbackModel)
    : undefined;
  if (config.fallbackModel && !localFallback) {
    throw new Error(`fallback model ${config.provider}/${config.fallbackModel} not registered`);
  }
  // Los resumenes y la extraccion de hechos llaman a models.completeSimple con
  // un Context simple: lo normalizamos y lo mandamos por el stream local.
  const originalComplete = models.completeSimple.bind(models);
  models.completeSimple = (async (
    m: Model<string>,
    ctx: Parameters<typeof originalComplete>[1],
    opts?: Parameters<typeof originalComplete>[2],
  ) => {
    if ((m as Model<string>).provider !== config.provider) return originalComplete(m, ctx, opts);
    const normalized = normalizeContext(ctx as never);
    const result = await stream(
      m as Model<'openai-completions'>,
      normalized,
      opts as never,
    ).result();
    return result as never;
  }) as typeof models.completeSimple;
  log.info('provider ready (opencode-local)', {
    provider: config.provider,
    model: config.model,
    baseUrl: config.baseUrl,
  });
  return {
    models,
    model,
    streamFn: (m, context, options) =>
      stream(m as Model<'openai-completions'>, context as never, options),
    modelFor: () => model,
    modelById: (id: string) => models.getModel(config.provider, id) ?? undefined,
    // No Go headers here: the local endpoint is never an OpenCode endpoint.
    fallbackFor: localFallback ? () => localFallback : undefined,
  };
}
