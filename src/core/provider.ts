import type { Model, MutableModels } from '@earendil-works/pi-ai';
import type { Config } from '../config.js';
import { log } from '../log.js';
import { vaultGet } from '../vault.js';
import { createGeminiSignatureFetch } from './gemini-signature.js';
import { createHy4ZeroFetch, HY4, HY4_BASE } from './hy4-zero.js';
import { type KeyPool, parseExtraKeys, sharedKeyPool } from './key-pool.js';
import { resolveModelCaps } from './models.js';
import {
  assertTinteroEnabled,
  findProviderProfile,
  isLoopbackEndpoint,
  type ProviderApiKind,
  type ProviderProfile,
  parseModelSpec,
  providerProfileForUrl,
} from './providers-catalog.js';

/**
 * Provider wiring — universal API key & multi-provider edition.
 *
 * Soporta cualquier proveedor estándar (OpenCode Go, OpenRouter, OpenAI, Anthropic
 * nativo, Google Gemini, Groq, DeepSeek, xAI/Grok, Mistral, Cerebras, Together,
 * Fireworks, DeepInfra, SambaNova, Moonshot/Kimi, Zhipu/GLM, Qwen/DashScope,
 * Perplexity, HuggingFace), servidores locales sin clave (Ollama, LM Studio,
 * llama.cpp, vLLM, loopback) y enrutamiento heterogéneo `proveedor:modelo` en
 * `PA_FALLBACK_MODEL(S)`, `PA_MODELO_RAPIDO`, `PA_UTILITY_MODEL` y `PA_MODELS`.
 */
export interface ProviderHandle {
  models: MutableModels;
  model: Model<string>;
  /** Stream function for the agent: adds Go headers, cacheRetention, and Gemini signature fix. */
  streamFn: MutableModels['streamSimple'];
  /** The model with the Go client headers for one session (identity for other endpoints). */
  modelFor: (sessionId?: string) => Model<string>;
  /** Configured quota fallback (config.fallbackModel). */
  fallbackFor?: (sessionId?: string) => Model<string>;
  /** /modelo: un modelo ya registrado por id (o spec `proveedor:modelo`), con cabeceras por sesión. */
  modelById?: (id: string, sessionId?: string) => Model<string> | undefined;
  /** Cadena de respaldo en orden (PA_FALLBACK_MODEL y luego PA_FALLBACK_MODELS). */
  fallbackChainFor?: (sessionId?: string) => Model<string>[];
  /** PA_EXTRA_API_KEYS: aparca la clave en uso (429/cuota) y pasa a la siguiente. */
  rotateKey?: () => boolean;
  /** PA_UTILITY_MODEL con cabeceras por sesión (resúmenes y extracción de hechos). */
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

/** True for Anthropic's native Messages API endpoint. */
export function isAnthropicEndpoint(baseUrl: string): boolean {
  return /^https:\/\/api\.anthropic\.com(\/|$)/.test(baseUrl);
}

export function goHeaders(sessionId: string | undefined): Record<string, string> {
  return {
    'User-Agent': CLIENT_USER_AGENT,
    'x-opencode-session': sessionId || DEFAULT_GO_SESSION,
  };
}

export const DEFAULT_GO_SESSION = 'pa-default';

export const GO_USAGE_URL = 'https://opencode.ai/inference/go/v1/usage';

/** Retención de Prompt Cache: 'short' por defecto (habilita cache_control / prompt_cache_key). */
export function resolveCacheRetentionEnv(): 'none' | 'short' | 'long' {
  const raw = process.env.PA_CACHE_RETENTION?.trim().toLowerCase();
  if (raw === 'none' || raw === 'off' || raw === '0') return 'none';
  if (raw === 'long') return 'long';
  return 'short';
}

/**
 * Retención efectiva para UN endpoint, según la caché declarada de su
 * proveedor (providers-catalog.ts). 'long' solo pasa donde consta retención
 * larga (OpenAI/Anthropic): pi traduciría 'long' a
 * `prompt_cache_retention: 24h` también en Groq/DeepSeek/Gemini/custom, y un
 * parámetro desconocido puede tumbar la petición con un 400. En el resto se
 * acota a 'short' (automática/passthrough: pi no manda marcadores y el
 * prefijo estable hace el trabajo; unknown: no se promete nada). 'none' del
 * dueño manda siempre.
 */
export function cacheRetentionFor(
  baseUrl: string,
  requested: 'none' | 'short' | 'long' = resolveCacheRetentionEnv(),
): 'none' | 'short' | 'long' {
  if (requested !== 'long') return requested;
  const profile = providerProfileForUrl(baseUrl);
  return profile?.promptCache.longRetention ? 'long' : 'short';
}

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

function buildModelEntry(opts: {
  id: string;
  provider: string;
  providerPreset?: string;
  baseUrl: string;
  api: ProviderApiKind;
  compat?: Readonly<Record<string, unknown>>;
  envOverrides: boolean;
}) {
  const c = resolveModelCaps(
    {
      providerPreset: opts.providerPreset,
      provider: opts.provider,
      baseUrl: opts.baseUrl,
      model: opts.id,
    },
    { envOverrides: opts.envOverrides },
  );
  const deepSeekV4Compat = /^deepseek-v4/i.test(opts.id.trim())
    ? {
        supportsStore: false,
        supportsStrictMode: true,
        maxTokensField: 'max_tokens',
        requiresReasoningContentOnAssistantMessages: true,
        thinkingFormat: 'deepseek',
      }
    : undefined;
  const baseCompat =
    opts.compat ?? (isGoogleEndpoint(opts.baseUrl) ? { supportsStore: false } : undefined);
  const compat =
    deepSeekV4Compat || baseCompat ? { ...deepSeekV4Compat, ...baseCompat } : undefined;
  return {
    id: opts.id,
    name: opts.id,
    api: opts.api,
    provider: opts.provider,
    baseUrl: opts.baseUrl,
    ...(compat ? { compat: { ...compat } } : {}),
    input: (c.supportsImages ? ['text', 'image'] : ['text']) as Array<'text' | 'image'>,
    reasoning: c.reasoning,
    contextWindow: c.contextWindow,
    maxTokens: c.maxOutput,
    cost: {
      input: c.inputPerMTok,
      output: c.outputPerMTok,
      cacheRead: c.cacheReadPerMTok ?? c.inputPerMTok,
      cacheWrite: c.cacheWritePerMTok ?? 0,
    },
  };
}

/**
 * pi-ai solo se carga al crear el proveedor del modelo: las órdenes `pa …` que no
 * hablan con el modelo no lo pagan al arrancar. El adaptador de Anthropic solo se
 * importa cuando algún modelo realmente usa `anthropic-messages`.
 */
async function loadPiAi(needAnthropic: boolean) {
  const [core, completions, catalog, anthropic] = await Promise.all([
    import('@earendil-works/pi-ai'),
    import('@earendil-works/pi-ai/api/openai-completions.lazy'),
    import('@earendil-works/pi-ai/models'),
    needAnthropic ? import('@earendil-works/pi-ai/api/anthropic-messages.lazy') : null,
  ]);
  return {
    createModels: core.createModels,
    envApiKeyAuth: core.envApiKeyAuth,
    normalizeContext: core.normalizeContext,
    openAICompletionsApi: completions.openAICompletionsApi,
    anthropicMessagesApi: anthropic?.anthropicMessagesApi,
    createProvider: catalog.createProvider,
  };
}

/** Sentinel usado por servidores locales sin autenticación (Ollama, LM Studio, llama.cpp, vLLM). */
export const LOCAL_NO_KEY = 'local-no-key';

export async function createProviderHandle(config: Config): Promise<ProviderHandle> {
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

  // Permite `PA_MODEL=anthropic:claude-sonnet-4-20250514` o `groq:llama-3.3-70b-versatile`.
  const parsedPrimary = parseModelSpec(config.model);
  const primaryProfile =
    parsedPrimary.profile ??
    providerProfileForUrl(config.baseUrl) ??
    findProviderProfile(config.providerPreset) ??
    findProviderProfile(config.provider);
  const primaryBaseUrl = parsedPrimary.profile ? parsedPrimary.profile.baseUrl : config.baseUrl;
  const primaryProviderId = parsedPrimary.profile
    ? parsedPrimary.profile.providerId
    : config.provider;
  const primaryModelId = parsedPrimary.modelId;
  const primaryApi: ProviderApiKind =
    isAnthropicEndpoint(primaryBaseUrl) || primaryProfile?.api === 'anthropic-messages'
      ? 'anthropic-messages'
      : 'openai-completions';

  // Recoge todos los modelos secundarios y separa los que van en el proveedor principal
  // de los modelos cross-provider (`proveedor:modelo`).
  const allSecondarySpecs = [
    ...new Set([
      ...(config.fallbackModel ? [config.fallbackModel] : []),
      ...fallbackChainIds(config),
      ...extraModelIds(config),
      ...utilityModelIds(config),
      ...fastModelIds(config),
    ]),
  ];

  // Tintero tras flag también por enrutado: preset, modelo principal o
  // cualquier secundario `tintero:modelo` sin PA_TINTERO=1 falla cerrado.
  if (
    primaryProfile?.id === 'tintero' ||
    allSecondarySpecs.some((s) => parseModelSpec(s).profile?.id === 'tintero')
  ) {
    assertTinteroEnabled(process.env);
  }

  const sameProviderSecondary: string[] = [];
  const crossByProvider = new Map<
    string,
    { profile: ProviderProfile; specs: Array<{ raw: string; modelId: string }> }
  >();
  // Mapa de spec original (p. ej. "groq:llama-3.3-70b-versatile" o "back-one") -> { providerId, modelId }
  const specLookup = new Map<string, { providerId: string; modelId: string; baseUrl: string }>();
  specLookup.set(config.model, {
    providerId: primaryProviderId,
    modelId: primaryModelId,
    baseUrl: primaryBaseUrl,
  });
  specLookup.set(primaryModelId, {
    providerId: primaryProviderId,
    modelId: primaryModelId,
    baseUrl: primaryBaseUrl,
  });

  for (const rawSpec of allSecondarySpecs) {
    const parsed = parseModelSpec(rawSpec);
    if (parsed.profile && parsed.profile.providerId !== primaryProviderId) {
      const bucket = crossByProvider.get(parsed.profile.providerId) ?? {
        profile: parsed.profile,
        specs: [],
      };
      if (!bucket.specs.some((s) => s.modelId === parsed.modelId)) {
        bucket.specs.push({ raw: rawSpec, modelId: parsed.modelId });
      }
      crossByProvider.set(parsed.profile.providerId, bucket);
      specLookup.set(rawSpec, {
        providerId: parsed.profile.providerId,
        modelId: parsed.modelId,
        baseUrl: parsed.profile.baseUrl,
      });
    } else {
      const cleanId = parsed.profile ? parsed.modelId : rawSpec;
      if (cleanId !== primaryModelId && !sameProviderSecondary.includes(cleanId)) {
        sameProviderSecondary.push(cleanId);
      }
      specLookup.set(rawSpec, {
        providerId: primaryProviderId,
        modelId: cleanId,
        baseUrl: primaryBaseUrl,
      });
    }
  }

  const needAnthropic =
    primaryApi === 'anthropic-messages' ||
    [...crossByProvider.values()].some((b) => b.profile.api === 'anthropic-messages');

  const {
    createModels,
    createProvider,
    envApiKeyAuth,
    openAICompletionsApi,
    anthropicMessagesApi,
  } = await loadPiAi(needAnthropic);

  // Claves del proveedor principal: KeyPool compartido por proceso para que un 429
  // en un hilo ponga la clave en descanso para todos los hilos/subagentes/rutinas.
  const primaryKey = await resolveApiKey(primaryBaseUrl, primaryProfile);
  const primaryKeys = sharedKeyPool(`${primaryProviderId}|${primaryBaseUrl}`, [
    primaryKey,
    ...(hy4 ? [] : parseExtraKeys(process.env.PA_EXTRA_API_KEYS)),
  ]);

  // Claves de proveedores secundarios (cross-provider): cada proveedor tiene su propia
  // clave aislada. Si un secundario no tiene clave, se avisa y se omite sin tumbar el principal.
  const authPools = new Map<string, KeyPool>();
  const envVarFor = (providerId: string): string =>
    `PA_POOL_KEY_${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
  authPools.set(envVarFor(primaryProviderId), primaryKeys);

  const readyCross: Array<{
    profile: ProviderProfile;
    specs: Array<{ raw: string; modelId: string }>;
  }> = [];
  for (const [, bucket] of crossByProvider) {
    try {
      const key = await resolveApiKey(bucket.profile.baseUrl, bucket.profile);
      const pool = sharedKeyPool(`${bucket.profile.providerId}|${bucket.profile.baseUrl}`, [key]);
      authPools.set(envVarFor(bucket.profile.providerId), pool);
      readyCross.push(bucket);
    } catch (err) {
      log.warn('cross-provider model skipped: missing API key', {
        provider: bucket.profile.id,
        models: bucket.specs.map((s) => s.raw),
        err: String(err).slice(0, 160),
      });
      for (const s of bucket.specs) specLookup.delete(s.raw);
    }
  }

  const models = createModels({
    authContext: {
      env: async (name: string) => authPools.get(name)?.current(),
      fileExists: async () => false,
    },
  });

  const primaryCompat = isGoogleEndpoint(primaryBaseUrl)
    ? { supportsStore: false }
    : primaryProfile?.compat;

  const primaryModels = [
    buildModelEntry({
      id: primaryModelId,
      provider: primaryProviderId,
      providerPreset: primaryProfile?.id ?? config.providerPreset,
      baseUrl: primaryBaseUrl,
      api: primaryApi,
      compat: primaryCompat,
      envOverrides: true,
    }),
    ...sameProviderSecondary.map((id) =>
      buildModelEntry({
        id,
        provider: primaryProviderId,
        providerPreset: primaryProfile?.id ?? config.providerPreset,
        baseUrl: primaryBaseUrl,
        api: primaryApi,
        compat: primaryCompat,
        envOverrides: false,
      }),
    ),
  ];

  const apiAdapters = (api: ProviderApiKind) =>
    api === 'anthropic-messages' && anthropicMessagesApi
      ? { 'anthropic-messages': anthropicMessagesApi() }
      : { 'openai-completions': openAICompletionsApi() };

  const provider = createProvider({
    id: primaryProviderId,
    name: primaryProviderId,
    baseUrl: primaryBaseUrl,
    auth: { apiKey: envApiKeyAuth('API key', [envVarFor(primaryProviderId)]) },
    models: primaryModels as never,
    api: apiAdapters(primaryApi) as never,
  });
  models.setProvider(provider);

  for (const bucket of readyCross) {
    const p = bucket.profile;
    const crossProvider = createProvider({
      id: p.providerId,
      name: p.providerId,
      baseUrl: p.baseUrl,
      auth: { apiKey: envApiKeyAuth(`${p.label} API key`, [envVarFor(p.providerId)]) },
      models: bucket.specs.map((s) =>
        buildModelEntry({
          id: s.modelId,
          provider: p.providerId,
          providerPreset: p.id,
          baseUrl: p.baseUrl,
          api: p.api,
          compat: p.compat,
          envOverrides: false,
        }),
      ) as never,
      api: apiAdapters(p.api) as never,
    });
    models.setProvider(crossProvider);
  }

  const model = models.getModel(primaryProviderId, primaryModelId);
  if (!model) {
    throw new Error(`model ${primaryProviderId}/${primaryModelId} not registered`);
  }

  const withHeadersFor = (m: Model<string>, sessionId?: string): Model<string> =>
    isOpenCodeEndpoint(m.baseUrl)
      ? ({ ...m, headers: { ...m.headers, ...goHeaders(sessionId) } } as Model<string>)
      : m;

  const modelFor = (sessionId?: string): Model<string> => withHeadersFor(model, sessionId);

  // Gemini 3.x: devuelve extra_content.google.thought_signature en línea por TransformStream.
  const hasAnyGoogle =
    isGoogleEndpoint(primaryBaseUrl) || readyCross.some((b) => isGoogleEndpoint(b.profile.baseUrl));
  const signatureFetch = hasAnyGoogle ? createGeminiSignatureFetch() : undefined;
  const hy4Fetch = hy4 ? createHy4ZeroFetch() : undefined;

  if (hy4Fetch) {
    const rawStream = models.streamSimple.bind(models);
    const rawComplete = models.completeSimple.bind(models);
    models.streamSimple = (m, context, options) =>
      rawStream(withHeadersFor(m, options?.sessionId), context, { ...options, fetch: hy4Fetch });
    models.completeSimple = (m, context, options) =>
      rawComplete(withHeadersFor(m, options?.sessionId), context, { ...options, fetch: hy4Fetch });
  }

  // La retención acotada por proveedor vale para TODA llamada, no solo el
  // stream del agente: resúmenes, extracción y demás fondo van por
  // models.completeSimple y antes heredaban el default de pi (o un
  // PI_CACHE_RETENTION=long del entorno) sin pasar por la cota.
  {
    const rawStream = models.streamSimple.bind(models);
    const rawComplete = models.completeSimple.bind(models);
    const withRetention = <O extends { cacheRetention?: 'none' | 'short' | 'long' }>(
      m: Model<string>,
      options: O | undefined,
    ): O =>
      ({
        ...options,
        cacheRetention: cacheRetentionFor(
          m.baseUrl,
          options?.cacheRetention ?? resolveCacheRetentionEnv(),
        ),
      }) as O;
    models.streamSimple = (m, context, options) => rawStream(m, context, withRetention(m, options));
    models.completeSimple = (m, context, options) =>
      rawComplete(m, context, withRetention(m, options));
  }

  const streamFn: ProviderHandle['streamFn'] = (m, context, options) => {
    const cacheRetention = cacheRetentionFor(
      m.baseUrl,
      options?.cacheRetention ?? resolveCacheRetentionEnv(),
    );
    const useGeminiSig = signatureFetch && isGoogleEndpoint(m.baseUrl) && !options?.fetch;
    const nextOptions = {
      ...options,
      cacheRetention,
      ...(hy4Fetch ? { fetch: hy4Fetch } : useGeminiSig ? { fetch: signatureFetch } : {}),
    };
    return models.streamSimple(withHeadersFor(m, options?.sessionId), context, nextOptions);
  };

  const resolveModelBySpec = (spec: string, sessionId?: string): Model<string> | undefined => {
    const hit = specLookup.get(spec);
    if (hit) {
      const m = models.getModel(hit.providerId, hit.modelId);
      return m ? withHeadersFor(m, sessionId) : undefined;
    }
    const direct = models.getModel(primaryProviderId, spec);
    return direct ? withHeadersFor(direct, sessionId) : undefined;
  };

  const fallback = config.fallbackModel ? resolveModelBySpec(config.fallbackModel) : undefined;
  if (config.fallbackModel && !fallback && !parseModelSpec(config.fallbackModel).profile) {
    throw new Error(`fallback model ${primaryProviderId}/${config.fallbackModel} not registered`);
  }
  const fallbackFor =
    config.fallbackModel && fallback
      ? (sessionId?: string): Model<string> =>
          resolveModelBySpec(config.fallbackModel as string, sessionId) ?? fallback
      : undefined;

  log.info('provider ready', {
    provider: primaryProviderId,
    model: primaryModelId,
    api: primaryApi,
    baseUrl: primaryBaseUrl,
    ...(readyCross.length ? { crossProviders: readyCross.map((b) => b.profile.id) } : {}),
  });

  const modelById = (id: string, sessionId?: string): Model<string> | undefined =>
    resolveModelBySpec(id, sessionId);

  const chainSpecs = fallbackChainIds(config).filter((s) => resolveModelBySpec(s) !== undefined);
  const fallbackChainFor = chainSpecs.length
    ? (sessionId?: string): Model<string>[] =>
        chainSpecs
          .map((s) => resolveModelBySpec(s, sessionId))
          .filter((m): m is Model<string> => m !== undefined)
    : undefined;

  const rotateKey =
    primaryKeys.size > 1
      ? (): boolean => {
          const moved = primaryKeys.rotate();
          log.warn(
            moved
              ? 'API key out of quota: switching to the next one'
              : 'every API key is out of quota',
            { key: primaryKeys.position, of: primaryKeys.size },
          );
          return moved;
        }
      : undefined;

  const utilityId = config.utilityModel?.trim() ?? '';
  const utilityResolved =
    utilityId && utilityId !== config.model ? resolveModelBySpec(utilityId) : undefined;
  const utilityFor = utilityResolved
    ? (sessionId?: string): Model<string> =>
        resolveModelBySpec(utilityId, sessionId) ?? utilityResolved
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
 * Comprueba que hay clave del modelo SIN abrir nada (ni red ni modelos).
 * Los servidores locales (`opencode-local`, Ollama, LM Studio, llama.cpp, vLLM, loopback)
 * no necesitan clave.
 */
export async function checkProviderKey(config: Config): Promise<void> {
  if (config.provider === 'opencode-local') return;
  const parsed = parseModelSpec(config.model ?? '');
  const profile =
    parsed.profile ??
    providerProfileForUrl(config.baseUrl) ??
    findProviderProfile(config.providerPreset) ??
    findProviderProfile(config.provider);
  if (profile?.id === 'tintero') assertTinteroEnabled(process.env);
  const url = parsed.profile ? parsed.profile.baseUrl : config.baseUrl;
  await resolveApiKey(url, profile);
}

/**
 * Resolución segura de API key por endpoint/proveedor.
 *
 * Reglas de seguridad inviolables:
 * - OpenCode (`isOpenCodeEndpoint`): `OPENCODE_GO_API_KEY` > vault `provider:apiKey` (nunca sale a terceros).
 * - OpenRouter (`isOpenRouterEndpoint`): vault `provider:openrouterKey` > `OPENROUTER_API_KEY` > `PA_API_KEY` (nunca OpenCode).
 * - Google Gemini (`isGoogleEndpoint`): vault `provider:geminiKey` > `GEMINI_API_KEY` / `GOOGLE_API_KEY` > `PA_API_KEY` (nunca OpenCode).
 * - Cualquier otro proveedor conocido (OpenAI, Anthropic, Groq, DeepSeek, xAI, Mistral, Cerebras, Together,
 *   Fireworks, DeepInfra, SambaNova, Moonshot, Zhipu, Qwen, Perplexity, HuggingFace):
 *   su env específica > su clave en vault > `PA_API_KEY` explícita (nunca OpenCode).
 * - Locales / loopback (Ollama, LM Studio, llama.cpp, vLLM, `127.0.0.1`, `localhost`):
 *   env opcional > `PA_API_KEY` opcional > `LOCAL_NO_KEY` (sin exigir clave).
 * - Endpoint remoto custom desconocido: solo `PA_API_KEY` explícita (falla cerrado).
 */
export async function resolveApiKey(
  baseUrl: string,
  profileHint?: ProviderProfile,
): Promise<string> {
  if (isOpenCodeEndpoint(baseUrl)) {
    const fromEnv = process.env.OPENCODE_GO_API_KEY?.trim();
    if (fromEnv) return fromEnv;
    const fromVault = await vaultGet('provider:apiKey');
    if (fromVault) return fromVault;
    throw new Error(
      'no API key: double-click instalar.bat or run `pa vault set-stdin provider:apiKey` or set OPENCODE_GO_API_KEY',
    );
  }
  if (isOpenRouterEndpoint(baseUrl)) {
    const fromVault = await vaultGet('provider:openrouterKey');
    if (fromVault) return fromVault;
    const fromEnv = process.env.OPENROUTER_API_KEY?.trim() || process.env.PA_API_KEY?.trim();
    if (fromEnv) return fromEnv;
    throw new Error(
      'no OpenRouter API key: run `pa vault set-stdin provider:openrouterKey` or set OPENROUTER_API_KEY',
    );
  }
  if (isGoogleEndpoint(baseUrl)) {
    const fromVault = await vaultGet('provider:geminiKey');
    if (fromVault) return fromVault;
    const fromEnv =
      process.env.GEMINI_API_KEY?.trim() ||
      process.env.GOOGLE_API_KEY?.trim() ||
      process.env.PA_API_KEY?.trim();
    if (fromEnv) return fromEnv;
    throw new Error(
      'no Gemini API key: run `pa vault set-stdin provider:geminiKey` or set GEMINI_API_KEY',
    );
  }

  // Servidores locales (Ollama, LM Studio, llama.cpp, vLLM o cualquier loopback): no exigen clave.
  if (profileHint?.keyless || isLoopbackEndpoint(baseUrl)) {
    for (const envName of profileHint?.envKeys ?? []) {
      const val = process.env[envName]?.trim();
      if (val) return val;
    }
    const explicit = process.env.PA_API_KEY?.trim();
    return explicit || LOCAL_NO_KEY;
  }

  // Cualquier otro proveedor cloud conocido (OpenAI, Anthropic, Groq, DeepSeek, xAI, Mistral, etc.)
  const known =
    providerProfileForUrl(baseUrl) ??
    (profileHint?.hostPattern?.test(baseUrl) ? profileHint : undefined);
  if (known) {
    for (const envName of known.envKeys) {
      const val = process.env[envName]?.trim();
      if (val) return val;
    }
    if (known.vaultKey) {
      const fromVault = await vaultGet(known.vaultKey);
      if (fromVault) return fromVault;
    }
    const explicit = process.env.PA_API_KEY?.trim();
    if (explicit) return explicit;
    const hintEnv = known.envKeys[0] ?? 'PA_API_KEY';
    const hintVault = known.vaultKey ? `run \`pa vault set-stdin ${known.vaultKey}\` or ` : '';
    throw new Error(`no ${known.label} API key: ${hintVault}set ${hintEnv} (or PA_API_KEY)`);
  }

  // Endpoint remoto custom desconocido: falla cerrado salvo PA_API_KEY explícita.
  if (process.env.PA_API_KEY?.trim()) return process.env.PA_API_KEY.trim();
  throw new Error(
    `no API key for custom endpoint ${baseUrl}: set PA_API_KEY (the OpenCode key is never sent to third-party endpoints)`,
  );
}

/**
 * Handle para `opencode serve` local: sin key aquí (la guarda el propio serve),
 * streamFn va al cliente local y completeSimple se rutea por el mismo stream.
 * Registra también fallbackChain, utilityModel y fastModel (antes omitidos).
 */
async function createLocalHandle(config: Config): Promise<ProviderHandle> {
  const { createModels, createProvider, envApiKeyAuth, normalizeContext, openAICompletionsApi } =
    await loadPiAi(false);
  const { createOpenCodeLocalStream, DEFAULT_OPENCODE_LOCAL } = await import('./opencode-local.js');
  const stream = createOpenCodeLocalStream({
    url: config.baseUrl,
    model: config.model,
    variant: config.variant,
    ...DEFAULT_OPENCODE_LOCAL,
  });
  const models = createModels({
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  const extraIds = [
    ...new Set([
      ...(config.fallbackModel && config.fallbackModel !== config.model
        ? [config.fallbackModel]
        : []),
      ...fallbackChainIds(config),
      ...extraModelIds(config),
      ...utilityModelIds(config),
      ...fastModelIds(config),
    ]),
  ];
  const provider = createProvider({
    id: config.provider,
    name: config.provider,
    baseUrl: config.baseUrl,
    auth: { apiKey: envApiKeyAuth('API key', ['OPENCODE_API_KEY']) },
    models: [
      buildModelEntry({
        id: config.model,
        provider: config.provider,
        providerPreset: 'opencode-local',
        baseUrl: config.baseUrl,
        api: 'openai-completions',
        envOverrides: true,
      }),
      ...extraIds.map((id) =>
        buildModelEntry({
          id,
          provider: config.provider,
          providerPreset: 'opencode-local',
          baseUrl: config.baseUrl,
          api: 'openai-completions',
          envOverrides: false,
        }),
      ),
    ] as never,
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
  const localChain = fallbackChainIds(config)
    .map((id) => models.getModel(config.provider, id))
    .filter((m): m is Model<string> => m !== undefined);
  const localUtilityId = config.utilityModel?.trim() ?? '';
  const localUtility =
    localUtilityId && localUtilityId !== config.model
      ? models.getModel(config.provider, localUtilityId)
      : undefined;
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
    fallbackFor: localFallback ? () => localFallback : undefined,
    fallbackChainFor: localChain.length ? () => localChain : undefined,
    utilityFor: localUtility ? () => localUtility : undefined,
  };
}
