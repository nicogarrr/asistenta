/**
 * Catálogo universal de proveedores LLM y resolución segura de API keys.
 *
 * Permite usar Asistenta con prácticamente cualquier proveedor y API key:
 * - Cloud: OpenCode Go, OpenRouter, OpenAI, Anthropic (nativo anthropic-messages),
 *   Google Gemini, Groq, DeepSeek, xAI (Grok), Mistral, Cerebras, Together,
 *   Fireworks, DeepInfra, SambaNova, Moonshot (Kimi), Zhipu (GLM), Qwen (DashScope),
 *   Perplexity, HuggingFace.
 * - Locales sin clave: Ollama, LM Studio, llama.cpp, vLLM, OpenCode Local y
 *   cualquier endpoint loopback (`127.0.0.1` / `localhost` / `[::1]`).
 * - Tintero (inferencia local en GPU, https://github.com/GodGMN/tintero):
 *   preset `tintero`, apagado por defecto; solo se usa con `PA_TINTERO=1`.
 * - Modo `PA_PROVIDER_PRESET=auto`: detecta el proveedor a partir de la clave
 *   presente en el entorno o del prefijo de `PA_API_KEY`.
 * - Enrutamiento multi-proveedor heterogéneo: `provider:model` en `PA_MODEL`,
 *   `PA_MODELO_RAPIDO`, `PA_UTILITY_MODEL`, `PA_FALLBACK_MODEL(S)` o `PA_MODELS`
 *   (p. ej. `PA_MODELO_RAPIDO=groq:llama-3.3-70b-versatile` o `ollama:qwen3:8b`).
 *
 * Invariante de seguridad estricta: la clave de un proveedor NUNCA se envía al
 * endpoint de otro. Un host custom desconocido falla cerrado salvo `PA_API_KEY`.
 */

import { envSwitch } from '../env-flags.js';

export type ProviderApiKind = 'openai-completions' | 'anthropic-messages';

export interface ProviderProfile {
  /** ID canónico del preset/proveedor. */
  readonly id: string;
  /** Alias aceptados en PA_PROVIDER_PRESET y en `provider:model`. */
  readonly aliases?: readonly string[];
  /** Nombre legible para errores y diagnóstico. */
  readonly label: string;
  /** ID registrado en pi-ai. */
  readonly providerId: string;
  /** Protocolo nativo de pi-ai. */
  readonly api: ProviderApiKind;
  /** URL base por defecto. */
  readonly baseUrl: string;
  /** Modelo por defecto del preset. */
  readonly defaultModel: string;
  /** Variant opcional (solo opencode-local). */
  readonly variant?: string;
  /** Variables de entorno aceptadas para su clave (en orden de prioridad). */
  readonly envKeys: readonly string[];
  /** Nombre de la entrada en el vault (si aplica). */
  readonly vaultKey?: string;
  /** Patrón estricto de host/URL para identificar este proveedor desde `PA_BASE_URL`. */
  readonly hostPattern?: RegExp;
  /** True si funciona sin API key (servidores locales). */
  readonly keyless?: boolean;
  /** Compat flags específicos de pi-ai para este proveedor. */
  readonly compat?: Readonly<Record<string, unknown>>;
  /**
   * Caché de prompt DECLARADA de este proveedor: qué mecanismo consta y cuál
   * no. 'unknown' es una respuesta válida y preferible a fingir soporte: el
   * prefijo estable (system + nota estable + herramientas append-only) ayuda
   * donde haya caché automática, pero no se promete ahorro donde no consta.
   */
  readonly promptCache: PromptCacheDecl;
  /**
   * Modelo rápido/barato SUGERIDO para PA_MODELO_RAPIDO en este proveedor
   * (del catálogo de precios de models.ts). Solo sugerencia documentada:
   * nunca se activa solo, bajar de modelo es decisión del dueño.
   */
  readonly fastModelHint?: string;
}

/**
 * Mecanismo de caché de prompt de un proveedor:
 * - 'cache-control': breakpoints explícitos (Anthropic; pi los pone).
 * - 'prompt-cache-key': automática + clave de afinidad (OpenAI; pi la manda).
 * - 'automatic': prefijo automático sin marcadores (DeepSeek, Gemini…).
 * - 'passthrough': depende del modelo de detrás (OpenRouter, OpenCode Go).
 * - 'local-prefix': reutilización KV local, sin factura (Ollama, vLLM…).
 * - 'unknown': no consta; no se promete nada.
 */
export type PromptCacheKind =
  | 'cache-control'
  | 'prompt-cache-key'
  | 'automatic'
  | 'passthrough'
  | 'local-prefix'
  | 'unknown';

export interface PromptCacheDecl {
  readonly kind: PromptCacheKind;
  /**
   * true solo si consta retención larga (OpenAI 24h en modelos compatibles,
   * Anthropic ttl 1h). Sin esto, PA_CACHE_RETENTION=long se acota a 'short':
   * pi mandaría `prompt_cache_retention: 24h` a proveedores que pueden
   * rechazar el parámetro desconocido.
   */
  readonly longRetention?: boolean;
  readonly note: string;
}

export const PROVIDER_PROFILES: readonly ProviderProfile[] = [
  {
    id: 'opencode',
    aliases: ['opencode-go'],
    label: 'OpenCode Go',
    providerId: 'opencode-go',
    api: 'openai-completions',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    defaultModel: 'deepseek-v4.1-flash',
    promptCache: {
      kind: 'passthrough',
      note: 'depende del modelo servido por Go; la sesión x-opencode-session da afinidad, el descuento de lectura no está garantizado por modelo',
    },
    envKeys: ['OPENCODE_GO_API_KEY'],
    vaultKey: 'provider:apiKey',
    hostPattern: /^https:\/\/opencode\.ai\/(zen(\/|$)|inference\/go\/openai\/v1$)/,
  },
  {
    id: 'opencode-local',
    label: 'OpenCode Local',
    providerId: 'opencode-local',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:4096',
    defaultModel: 'deepseek-v4.1-flash-free',
    promptCache: {
      kind: 'local-prefix',
      note: 'serve local: reutilización del prefijo en la máquina, sin factura por token',
    },
    variant: 'max',
    envKeys: [],
    keyless: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    providerId: 'openrouter',
    api: 'openai-completions',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'thinkingmachines/inkling-small:free',
    promptCache: {
      kind: 'passthrough',
      note: 'depende del proveedor de detrás; pi pone cache_control en modelos anthropic/* y x-session-id de afinidad',
    },
    envKeys: ['OPENROUTER_API_KEY'],
    vaultKey: 'provider:openrouterKey',
    hostPattern: /^https:\/\/openrouter\.ai(\/|$)/,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    providerId: 'openai',
    api: 'openai-completions',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
    promptCache: {
      kind: 'prompt-cache-key',
      longRetention: true,
      note: 'caché automática de prefijo + prompt_cache_key por sesión; retención 24h solo en modelos compatibles',
    },
    fastModelHint: 'gpt-4.1-nano',
    envKeys: ['OPENAI_API_KEY'],
    vaultKey: 'provider:openaiKey',
    hostPattern: /^https:\/\/api\.openai\.com(\/|$)/,
  },
  {
    id: 'anthropic',
    aliases: ['claude'],
    label: 'Anthropic',
    providerId: 'anthropic',
    api: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-20250514',
    promptCache: {
      kind: 'cache-control',
      longRetention: true,
      note: 'breakpoints cache_control explícitos (pi: system, última herramienta y último mensaje); escritura ~1,25x, lectura ~0,1x',
    },
    fastModelHint: 'claude-3-5-haiku-latest',
    envKeys: ['ANTHROPIC_API_KEY'],
    vaultKey: 'provider:anthropicKey',
    hostPattern: /^https:\/\/api\.anthropic\.com(\/|$)/,
  },
  {
    id: 'gemini',
    aliases: ['google'],
    label: 'Google Gemini',
    providerId: 'google',
    api: 'openai-completions',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    defaultModel: 'gemini-2.5-flash',
    promptCache: {
      kind: 'automatic',
      note: 'caché implícita en modelos 2.5+ con prefijo común; sin marcadores por esta vía OpenAI-compatible',
    },
    fastModelHint: 'gemini-2.5-flash-lite',
    envKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    vaultKey: 'provider:geminiKey',
    hostPattern: /^https:\/\/generativelanguage\.googleapis\.com(\/|$)/,
    compat: { supportsStore: false },
  },
  {
    id: 'groq',
    label: 'Groq',
    providerId: 'groq',
    api: 'openai-completions',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    promptCache: {
      kind: 'automatic',
      note: 'caché de prompt automática en modelos compatibles; sin marcadores',
    },
    fastModelHint: 'llama-3.1-8b-instant',
    envKeys: ['GROQ_API_KEY'],
    vaultKey: 'provider:groqKey',
    hostPattern: /^https:\/\/api\.groq\.com(\/|$)/,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    providerId: 'deepseek',
    api: 'openai-completions',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    promptCache: {
      kind: 'automatic',
      note: 'caché en disco automática por prefijo; acierto reportado como prompt_cache_hit_tokens',
    },
    envKeys: ['DEEPSEEK_API_KEY'],
    vaultKey: 'provider:deepseekKey',
    hostPattern: /^https:\/\/api\.deepseek\.com(\/|$)/,
    compat: { thinkingFormat: 'deepseek' },
  },
  {
    id: 'xai',
    aliases: ['grok'],
    label: 'xAI (Grok)',
    providerId: 'xai',
    api: 'openai-completions',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3-mini',
    promptCache: {
      kind: 'automatic',
      note: 'caché de prompt automática por prefijo; sin marcadores',
    },
    envKeys: ['XAI_API_KEY', 'GROK_API_KEY'],
    vaultKey: 'provider:xaiKey',
    hostPattern: /^https:\/\/api\.x\.ai(\/|$)/,
  },
  {
    id: 'mistral',
    label: 'Mistral',
    providerId: 'mistral',
    api: 'openai-completions',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-small-latest',
    promptCache: {
      kind: 'unknown',
      note: 'no consta caché de prompt por esta vía; no se promete ahorro',
    },
    envKeys: ['MISTRAL_API_KEY'],
    vaultKey: 'provider:mistralKey',
    hostPattern: /^https:\/\/api\.mistral\.ai(\/|$)/,
  },
  {
    id: 'cerebras',
    label: 'Cerebras',
    providerId: 'cerebras',
    api: 'openai-completions',
    baseUrl: 'https://api.cerebras.ai/v1',
    defaultModel: 'llama-3.3-70b',
    promptCache: {
      kind: 'unknown',
      note: 'no consta caché de prompt por esta vía; no se promete ahorro',
    },
    envKeys: ['CEREBRAS_API_KEY'],
    vaultKey: 'provider:cerebrasKey',
    hostPattern: /^https:\/\/api\.cerebras\.ai(\/|$)/,
  },
  {
    id: 'together',
    label: 'Together AI',
    providerId: 'together',
    api: 'openai-completions',
    baseUrl: 'https://api.together.xyz/v1',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    promptCache: {
      kind: 'unknown',
      note: 'no consta caché de prompt por esta vía; no se promete ahorro',
    },
    envKeys: ['TOGETHER_API_KEY'],
    vaultKey: 'provider:togetherKey',
    hostPattern: /^https:\/\/api\.together\.xyz(\/|$)/,
  },
  {
    id: 'fireworks',
    label: 'Fireworks AI',
    providerId: 'fireworks',
    api: 'openai-completions',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    defaultModel: 'accounts/fireworks/models/deepseek-v3',
    promptCache: {
      kind: 'automatic',
      note: 'caché de prompt automática por prefijo; sin marcadores',
    },
    envKeys: ['FIREWORKS_API_KEY'],
    vaultKey: 'provider:fireworksKey',
    hostPattern: /^https:\/\/api\.fireworks\.ai(\/|$)/,
  },
  {
    id: 'deepinfra',
    label: 'DeepInfra',
    providerId: 'deepinfra',
    api: 'openai-completions',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    promptCache: {
      kind: 'unknown',
      note: 'no consta caché de prompt por esta vía; no se promete ahorro',
    },
    envKeys: ['DEEPINFRA_API_KEY'],
    vaultKey: 'provider:deepinfraKey',
    hostPattern: /^https:\/\/api\.deepinfra\.com(\/|$)/,
  },
  {
    id: 'sambanova',
    label: 'SambaNova',
    providerId: 'sambanova',
    api: 'openai-completions',
    baseUrl: 'https://api.sambanova.ai/v1',
    defaultModel: 'Meta-Llama-3.3-70B-Instruct',
    promptCache: {
      kind: 'unknown',
      note: 'no consta caché de prompt por esta vía; no se promete ahorro',
    },
    envKeys: ['SAMBANOVA_API_KEY'],
    vaultKey: 'provider:sambanovaKey',
    hostPattern: /^https:\/\/api\.sambanova\.ai(\/|$)/,
  },
  {
    id: 'moonshot',
    aliases: ['kimi'],
    label: 'Moonshot (Kimi)',
    providerId: 'moonshot',
    api: 'openai-completions',
    baseUrl: 'https://api.moonshot.ai/v1',
    defaultModel: 'kimi-k2-0711-preview',
    promptCache: {
      kind: 'automatic',
      note: 'caché de contexto automática por prefijo; acierto en usage.cached_tokens',
    },
    envKeys: ['MOONSHOT_API_KEY'],
    vaultKey: 'provider:moonshotKey',
    hostPattern: /^https:\/\/api\.moonshot\.(ai|cn)(\/|$)/,
  },
  {
    id: 'zhipu',
    aliases: ['glm', 'zai'],
    label: 'Zhipu (GLM)',
    providerId: 'zhipu',
    api: 'openai-completions',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4.5-flash',
    promptCache: {
      kind: 'unknown',
      note: 'no consta caché de prompt por esta vía; no se promete ahorro',
    },
    envKeys: ['ZHIPU_API_KEY', 'ZAI_API_KEY'],
    vaultKey: 'provider:zhipuKey',
    hostPattern: /^https:\/\/(open\.bigmodel\.cn|api\.z\.ai)(\/|$)/,
  },
  {
    id: 'qwen',
    aliases: ['dashscope'],
    label: 'Qwen (DashScope)',
    providerId: 'qwen',
    api: 'openai-completions',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    promptCache: {
      kind: 'automatic',
      note: 'caché de contexto implícita por prefijo en DashScope; sin marcadores por esta vía',
    },
    envKeys: ['DASHSCOPE_API_KEY', 'QWEN_API_KEY'],
    vaultKey: 'provider:qwenKey',
    hostPattern: /^https:\/\/dashscope(?:-intl)?\.aliyuncs\.com(\/|$)/,
  },
  {
    id: 'perplexity',
    label: 'Perplexity',
    providerId: 'perplexity',
    api: 'openai-completions',
    baseUrl: 'https://api.perplexity.ai',
    defaultModel: 'sonar',
    promptCache: {
      kind: 'unknown',
      note: 'búsqueda con modelo: no consta caché de prompt; no se promete ahorro',
    },
    envKeys: ['PERPLEXITY_API_KEY'],
    vaultKey: 'provider:perplexityKey',
    hostPattern: /^https:\/\/api\.perplexity\.ai(\/|$)/,
  },
  {
    id: 'huggingface',
    aliases: ['hf'],
    label: 'HuggingFace',
    providerId: 'huggingface',
    api: 'openai-completions',
    baseUrl: 'https://router.huggingface.co/v1',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    promptCache: {
      kind: 'unknown',
      note: 'depende del proveedor de detrás del router; no se promete ahorro',
    },
    envKeys: ['HF_TOKEN', 'HUGGINGFACE_API_KEY'],
    vaultKey: 'provider:hfKey',
    hostPattern: /^https:\/\/router\.huggingface\.co(\/|$)/,
  },
  {
    id: 'ollama',
    label: 'Ollama (local)',
    providerId: 'ollama',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen3:8b',
    promptCache: {
      kind: 'local-prefix',
      note: 'KV local reutilizable entre turnos del mismo prefijo; sin factura',
    },
    envKeys: ['OLLAMA_API_KEY'],
    keyless: true,
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (local)',
    providerId: 'lmstudio',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: 'local-model',
    promptCache: {
      kind: 'local-prefix',
      note: 'KV local reutilizable entre turnos del mismo prefijo; sin factura',
    },
    envKeys: ['LMSTUDIO_API_KEY'],
    keyless: true,
  },
  {
    id: 'llamacpp',
    aliases: ['llama-cpp', 'llama.cpp'],
    label: 'llama.cpp (local)',
    providerId: 'llamacpp',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:8080/v1',
    defaultModel: 'local-model',
    promptCache: { kind: 'local-prefix', note: 'caché de prompt local de llama.cpp; sin factura' },
    envKeys: ['PA_API_KEY'],
    keyless: true,
  },
  {
    id: 'vllm',
    label: 'vLLM (local)',
    providerId: 'vllm',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:8000/v1',
    defaultModel: 'local-model',
    promptCache: {
      kind: 'local-prefix',
      note: 'prefix caching de vLLM si está activado en el servidor; sin factura',
    },
    envKeys: ['VLLM_API_KEY', 'PA_API_KEY'],
    keyless: true,
  },
  {
    // Tintero (GodGMN/tintero, MIT): servidor local de inferencia para
    // Qwen4-35B-A3B / Inkling-2-Mini en GPU NVIDIA/AMD/Apple Silicon, con API
    // compatible con OpenAI en 127.0.0.1:8085 por defecto. Apagado por
    // defecto: exige PA_TINTERO=1 (ver assertTinteroEnabled). La clave es
    // opcional y solo la suya (TINTERO_API_KEY, si el servidor la exige).
    // Nunca se envía `ablate`: la abliteración en tiempo de ejecución de
    // Tintero queda fuera de Asistenta.
    id: 'tintero',
    label: 'Tintero (local, GPU)',
    providerId: 'tintero',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:8085/v1',
    defaultModel: 'qwen4',
    promptCache: {
      kind: 'local-prefix',
      note: 'KV local en la GPU del dueño; sin factura por token',
    },
    envKeys: ['TINTERO_API_KEY'],
    keyless: true,
  },
];

/** Tintero nace apagado: solo `PA_TINTERO=1` (o sí/true/on) lo enciende. */
export function tinteroEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return envSwitch(env.PA_TINTERO, false);
}

/** Falla cerrado si se pide Tintero sin encender su flag. */
export function assertTinteroEnabled(
  env: Record<string, string | undefined> = process.env,
): void {
  if (!tinteroEnabled(env)) {
    throw new Error(
      'Tintero está apagado por defecto: pon PA_TINTERO=1 para usar el preset tintero ' +
        '(servidor local en http://127.0.0.1:8085/v1; guía en docs/tintero-local.md)',
    );
  }
}

const BY_NAME = new Map<string, ProviderProfile>();
for (const p of PROVIDER_PROFILES) {
  BY_NAME.set(p.id, p);
  BY_NAME.set(p.providerId, p);
  for (const a of p.aliases ?? []) BY_NAME.set(a, p);
}

/** Todos los nombres/alias válidos para `PA_PROVIDER_PRESET` (más `'auto'`). */
export const VALID_PROVIDER_PRESETS: readonly string[] = [
  'auto',
  ...new Set(PROVIDER_PROFILES.flatMap((p) => [p.id, ...(p.aliases ?? [])])),
];

/** Busca un perfil por nombre de preset o alias (insensible a mayúsculas). */
export function findProviderProfile(name: string | undefined): ProviderProfile | undefined {
  const key = name?.trim().toLowerCase();
  return key ? BY_NAME.get(key) : undefined;
}

/** Identifica el proveedor a partir de su URL base (solo hosts oficiales conocidos). */
export function providerProfileForUrl(baseUrl: string): ProviderProfile | undefined {
  for (const p of PROVIDER_PROFILES) {
    if (p.hostPattern?.test(baseUrl)) return p;
  }
  return undefined;
}

/** True si la URL apunta al propio equipo (Ollama, LM Studio, llama.cpp, vLLM). */
export function isLoopbackEndpoint(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Infere proveedor a partir del prefijo estándar de una API key pegada en `PA_API_KEY`.
 * Solo cubre prefijos inequívocos; nunca adivina claves ambiguas.
 */
export function detectProviderFromApiKey(apiKey: string | undefined): ProviderProfile | undefined {
  const k = apiKey?.trim() ?? '';
  if (!k) return undefined;
  if (k.startsWith('sk-ant-')) return findProviderProfile('anthropic');
  if (k.startsWith('sk-or-v1-') || k.startsWith('sk-or-')) return findProviderProfile('openrouter');
  if (k.startsWith('gsk_')) return findProviderProfile('groq');
  if (k.startsWith('AIza')) return findProviderProfile('gemini');
  if (k.startsWith('xai-')) return findProviderProfile('xai');
  if (k.startsWith('hf_')) return findProviderProfile('huggingface');
  if (k.startsWith('csk-')) return findProviderProfile('cerebras');
  if (k.startsWith('pplx-')) return findProviderProfile('perplexity');
  if (k.startsWith('fw_')) return findProviderProfile('fireworks');
  if (k.startsWith('sk-proj-') || k.startsWith('sk-svcacct-')) return findProviderProfile('openai');
  return undefined;
}

/**
 * Detecta el proveedor automáticamente cuando `PA_PROVIDER_PRESET=auto`:
 * 1. Prefijo de `PA_API_KEY` (si el usuario pegó cualquier clave conocida en `PA_API_KEY`).
 * 2. Variable de entorno específica de proveedor presente en `env`.
 * 3. Fallback conservador a `opencode`.
 */
export function autoDetectProviderProfile(
  env: Record<string, string | undefined> = process.env,
): ProviderProfile {
  const fromKey = detectProviderFromApiKey(env.PA_API_KEY);
  if (fromKey) return fromKey;
  const checkOrder = [
    'opencode',
    'anthropic',
    'openai',
    'gemini',
    'openrouter',
    'groq',
    'deepseek',
    'xai',
    'mistral',
    'cerebras',
    'together',
    'fireworks',
    'deepinfra',
    'sambanova',
    'moonshot',
    'zhipu',
    'qwen',
    'perplexity',
    'huggingface',
  ];
  for (const id of checkOrder) {
    const p = findProviderProfile(id);
    if (p?.envKeys.some((k) => Boolean(env[k]?.trim()))) return p;
  }
  return findProviderProfile('opencode') as ProviderProfile;
}

export interface ParsedModelSpec {
  /** Perfil del proveedor cuando el spec llevaba prefijo `proveedor:modelo` conocido. */
  profile?: ProviderProfile;
  /** ID limpio del modelo para enviar al proveedor (sin prefijo `proveedor:`). */
  modelId: string;
  /** Spec original normalizado (clave estable en `/modelo`). */
  raw: string;
}

/**
 * Parsea un spec de modelo que puede llevar prefijo de proveedor conocido para
 * enrutamiento heterogéneo (`anthropic:claude-sonnet-4-20250514`, `groq:llama-3.3-70b-versatile`,
 * `ollama:qwen3:8b`, `openai:gpt-4.1-mini`).
 *
 * Respeta modelos de OpenRouter con `:` al final (`thinkingmachines/inkling-small:free`)
 * y nombres de modelos sin prefijo: solo divide cuando lo anterior al primer `:` coincide
 * exactamente con un proveedor conocido del catálogo.
 */
export function parseModelSpec(raw: string): ParsedModelSpec {
  const trimmed = raw.trim();
  const colon = trimmed.indexOf(':');
  if (colon > 0 && colon < trimmed.length - 1) {
    const prefix = trimmed.slice(0, colon).toLowerCase();
    const rest = trimmed.slice(colon + 1).trim();
    const profile = findProviderProfile(prefix);
    if (profile && rest) {
      return { profile, modelId: rest, raw: trimmed };
    }
  }
  return { modelId: trimmed, raw: trimmed };
}
