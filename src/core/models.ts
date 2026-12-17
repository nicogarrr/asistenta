/**
 * Catalogo de capacidades y precios por endpoint/modelo.
 *
 * Los presets solo declaran lo que se ha verificado; cualquier valor puede
 * corregirse por entorno sin tocar codigo. La prioridad es deliberada:
 *
 *   1. variable de entorno (PA_CONTEXT_WINDOW, PA_MAX_OUTPUT_TOKENS,
 *      PA_PRICE_INPUT_PER_MTOK, PA_PRICE_OUTPUT_PER_MTOK)
 *   2. preset del proveedor/modelo
 *   3. defaults conservadores
 *
 * Los precios son EUR por millon de tokens. Un 0 en el catalogo NO significa
 * "gratis garantizado": los presets free/locales llevan 0, y cualquier modelo
 * puede ajustar su precio por entorno (`PA_PRICE_INPUT_PER_MTOK`, etc.).
 */

import { findProviderProfile, providerProfileForUrl } from './providers-catalog.js';

/** Presets soportados por config.ts (incluye proveedores cloud y locales). */
export type ModelPreset =
  | 'opencode'
  | 'opencode-local'
  | 'openrouter'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'groq'
  | 'deepseek'
  | 'xai'
  | 'mistral'
  | 'cerebras'
  | 'together'
  | 'fireworks'
  | 'deepinfra'
  | 'sambanova'
  | 'moonshot'
  | 'zhipu'
  | 'qwen'
  | 'perplexity'
  | 'huggingface'
  | 'ollama'
  | 'lmstudio'
  | 'llamacpp'
  | 'vllm'
  | 'tintero';

export interface ModelCaps {
  /** Modelo al que pertenecen estas capacidades. */
  id: string;
  /** Ventana total de contexto, en tokens. */
  contextWindow: number;
  /** Tope de tokens de salida por respuesta. */
  maxOutput: number;
  /** EUR por millon de tokens de entrada. */
  inputPerMTok: number;
  /** EUR por millon de tokens de salida. */
  outputPerMTok: number;
  /** EUR por millon de tokens leidos de cache; si falta, se aplica inputPerMTok. */
  cacheReadPerMTok?: number;
  /**
   * EUR por millon de tokens ESCRITOS en cache. Solo donde consta sobreprecio
   * (Anthropic ~1,25x la entrada); si falta, 0: la mayoria de caches
   * automaticas no cobran escritura aparte y no se inventa un precio.
   */
  cacheWritePerMTok?: number;
  supportsImages: boolean;
  reasoning: boolean;
}

/** Lo unico que hace falta de Config para resolver el preset; evita un ciclo de imports. */
export interface ModelConfigLike {
  providerPreset?: string | undefined;
  provider?: string | undefined;
  model?: string | undefined;
  baseUrl?: string | undefined;
}

const OPENCODE_CAPS: ModelCaps = {
  id: 'deepseek-v4.1-flash',
  contextWindow: 1_000_000,
  maxOutput: 384_000,
  inputPerMTok: 0.15,
  outputPerMTok: 0.6,
  cacheReadPerMTok: 0.003,
  supportsImages: true,
  reasoning: true,
};

const OPENCODE_LOCAL_CAPS: ModelCaps = {
  id: 'deepseek-v4.1-flash-free',
  contextWindow: 1_048_576,
  maxOutput: 32_000,
  inputPerMTok: 0,
  outputPerMTok: 0,
  supportsImages: true,
  reasoning: false,
};

const OPENROUTER_CAPS: ModelCaps = {
  id: 'thinkingmachines/inkling-small:free',
  contextWindow: 1_048_576,
  maxOutput: 32_000,
  inputPerMTok: 0,
  outputPerMTok: 0,
  supportsImages: true,
  reasoning: false,
};

const OPENAI_DEFAULT: ModelCaps = {
  id: 'gpt-4.1-mini',
  contextWindow: 1_047_576,
  maxOutput: 32_768,
  inputPerMTok: 0.37,
  outputPerMTok: 1.48,
  cacheReadPerMTok: 0.0925,
  supportsImages: true,
  reasoning: false,
};

const ANTHROPIC_DEFAULT: ModelCaps = {
  id: 'claude-sonnet-4-20250514',
  contextWindow: 200_000,
  maxOutput: 16_384,
  inputPerMTok: 2.75,
  outputPerMTok: 13.8,
  cacheReadPerMTok: 0.275,
  cacheWritePerMTok: 3.44,
  supportsImages: true,
  reasoning: true,
};

const GEMINI_DEFAULT: ModelCaps = {
  id: 'gemini-2.5-flash',
  contextWindow: 1_048_576,
  maxOutput: 65_536,
  inputPerMTok: 0.14,
  outputPerMTok: 0.55,
  cacheReadPerMTok: 0.035,
  supportsImages: true,
  reasoning: true,
};

const GROQ_DEFAULT: ModelCaps = {
  id: 'llama-3.3-70b-versatile',
  contextWindow: 128_000,
  maxOutput: 32_768,
  inputPerMTok: 0.55,
  outputPerMTok: 0.73,
  supportsImages: false,
  reasoning: false,
};

const DEEPSEEK_DEFAULT: ModelCaps = {
  id: 'deepseek-chat',
  contextWindow: 128_000,
  maxOutput: 8_192,
  inputPerMTok: 0.25,
  outputPerMTok: 1.0,
  cacheReadPerMTok: 0.025,
  supportsImages: false,
  reasoning: false,
};

const XAI_DEFAULT: ModelCaps = {
  id: 'grok-3-mini',
  contextWindow: 131_072,
  maxOutput: 16_384,
  inputPerMTok: 0.28,
  outputPerMTok: 0.46,
  supportsImages: true,
  reasoning: true,
};

const MISTRAL_DEFAULT: ModelCaps = {
  id: 'mistral-small-latest',
  contextWindow: 128_000,
  maxOutput: 16_384,
  inputPerMTok: 0.1,
  outputPerMTok: 0.3,
  supportsImages: true,
  reasoning: false,
};

const LOCAL_DEFAULT: ModelCaps = {
  id: 'qwen3:8b',
  contextWindow: 65_536,
  maxOutput: 8_192,
  inputPerMTok: 0,
  outputPerMTok: 0,
  supportsImages: false,
  reasoning: false,
};

const GENERIC_CLOUD_DEFAULT: ModelCaps = {
  id: 'default',
  contextWindow: 128_000,
  maxOutput: 16_384,
  inputPerMTok: 0,
  outputPerMTok: 0,
  supportsImages: true,
  reasoning: false,
};

/** Defaults si el preset no existe o el catalogo esta incompleto. */
export const DEFAULT_MODEL_CAPS: ModelCaps = { ...OPENCODE_CAPS, id: 'unknown' };

/**
 * Catalogo por endpoint y modelo. La clave '*' es el fallback del preset:
 * cualquier modelo no listado hereda esas capacidades.
 */
export const MODEL_CATALOG: Readonly<Record<ModelPreset, Readonly<Record<string, ModelCaps>>>> = {
  opencode: {
    [OPENCODE_CAPS.id]: OPENCODE_CAPS,
    '*': OPENCODE_CAPS,
  },
  'opencode-local': {
    [OPENCODE_LOCAL_CAPS.id]: OPENCODE_LOCAL_CAPS,
    '*': OPENCODE_LOCAL_CAPS,
  },
  openrouter: {
    [OPENROUTER_CAPS.id]: OPENROUTER_CAPS,
    '*': OPENROUTER_CAPS,
  },
  openai: {
    'gpt-4.1': {
      ...OPENAI_DEFAULT,
      id: 'gpt-4.1',
      inputPerMTok: 1.85,
      outputPerMTok: 7.4,
      cacheReadPerMTok: 0.4625,
    },
    'gpt-4.1-mini': OPENAI_DEFAULT,
    'gpt-4.1-nano': {
      ...OPENAI_DEFAULT,
      id: 'gpt-4.1-nano',
      inputPerMTok: 0.09,
      outputPerMTok: 0.37,
      cacheReadPerMTok: 0.0225,
    },
    'gpt-4o': {
      ...OPENAI_DEFAULT,
      id: 'gpt-4o',
      contextWindow: 128_000,
      maxOutput: 16_384,
      inputPerMTok: 2.3,
      outputPerMTok: 9.2,
      cacheReadPerMTok: 0.575,
    },
    'gpt-4o-mini': {
      ...OPENAI_DEFAULT,
      id: 'gpt-4o-mini',
      contextWindow: 128_000,
      maxOutput: 16_384,
      inputPerMTok: 0.14,
      outputPerMTok: 0.55,
      cacheReadPerMTok: 0.035,
    },
    'o3-mini': {
      ...OPENAI_DEFAULT,
      id: 'o3-mini',
      contextWindow: 200_000,
      maxOutput: 100_000,
      supportsImages: false,
      reasoning: true,
      inputPerMTok: 1.0,
      outputPerMTok: 4.05,
      cacheReadPerMTok: 0.25,
    },
    'o4-mini': {
      ...OPENAI_DEFAULT,
      id: 'o4-mini',
      contextWindow: 200_000,
      maxOutput: 100_000,
      reasoning: true,
      inputPerMTok: 1.0,
      outputPerMTok: 4.05,
      cacheReadPerMTok: 0.25,
    },
    '*': OPENAI_DEFAULT,
  },
  anthropic: {
    'claude-sonnet-4-20250514': ANTHROPIC_DEFAULT,
    'claude-opus-4-20250514': {
      ...ANTHROPIC_DEFAULT,
      id: 'claude-opus-4-20250514',
      inputPerMTok: 13.8,
      outputPerMTok: 69.0,
      cacheReadPerMTok: 1.38,
      cacheWritePerMTok: 17.25,
    },
    'claude-3-7-sonnet-latest': { ...ANTHROPIC_DEFAULT, id: 'claude-3-7-sonnet-latest' },
    'claude-3-5-haiku-latest': {
      ...ANTHROPIC_DEFAULT,
      id: 'claude-3-5-haiku-latest',
      reasoning: false,
      inputPerMTok: 0.74,
      outputPerMTok: 3.7,
      cacheReadPerMTok: 0.074,
      cacheWritePerMTok: 0.93,
    },
    '*': ANTHROPIC_DEFAULT,
  },
  gemini: {
    'gemini-2.5-flash': GEMINI_DEFAULT,
    'gemini-2.5-flash-lite': {
      ...GEMINI_DEFAULT,
      id: 'gemini-2.5-flash-lite',
      inputPerMTok: 0.09,
      outputPerMTok: 0.37,
      cacheReadPerMTok: 0.0225,
    },
    'gemini-2.5-pro': {
      ...GEMINI_DEFAULT,
      id: 'gemini-2.5-pro',
      inputPerMTok: 1.15,
      outputPerMTok: 9.2,
      cacheReadPerMTok: 0.2875,
    },
    '*': GEMINI_DEFAULT,
  },
  groq: {
    'llama-3.3-70b-versatile': GROQ_DEFAULT,
    'llama-3.1-8b-instant': {
      ...GROQ_DEFAULT,
      id: 'llama-3.1-8b-instant',
      maxOutput: 8_192,
      inputPerMTok: 0.05,
      outputPerMTok: 0.08,
    },
    '*': GROQ_DEFAULT,
  },
  deepseek: {
    'deepseek-chat': DEEPSEEK_DEFAULT,
    'deepseek-reasoner': {
      ...DEEPSEEK_DEFAULT,
      id: 'deepseek-reasoner',
      reasoning: true,
      inputPerMTok: 0.5,
      outputPerMTok: 2.0,
      cacheReadPerMTok: 0.05,
    },
    '*': DEEPSEEK_DEFAULT,
  },
  xai: {
    'grok-3': { ...XAI_DEFAULT, id: 'grok-3', inputPerMTok: 2.75, outputPerMTok: 13.8 },
    'grok-3-mini': XAI_DEFAULT,
    'grok-4': {
      ...XAI_DEFAULT,
      id: 'grok-4',
      contextWindow: 256_000,
      inputPerMTok: 2.75,
      outputPerMTok: 13.8,
    },
    '*': XAI_DEFAULT,
  },
  mistral: {
    'mistral-small-latest': MISTRAL_DEFAULT,
    'mistral-large-latest': {
      ...MISTRAL_DEFAULT,
      id: 'mistral-large-latest',
      inputPerMTok: 1.85,
      outputPerMTok: 5.5,
    },
    '*': MISTRAL_DEFAULT,
  },
  cerebras: { '*': { ...GENERIC_CLOUD_DEFAULT, id: 'llama-3.3-70b', supportsImages: false } },
  together: { '*': { ...GENERIC_CLOUD_DEFAULT, id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' } },
  fireworks: { '*': { ...GENERIC_CLOUD_DEFAULT, id: 'accounts/fireworks/models/deepseek-v3' } },
  deepinfra: { '*': { ...GENERIC_CLOUD_DEFAULT, id: 'deepseek-ai/DeepSeek-V3' } },
  sambanova: {
    '*': { ...GENERIC_CLOUD_DEFAULT, id: 'Meta-Llama-3.3-70B-Instruct', supportsImages: false },
  },
  moonshot: {
    '*': { ...GENERIC_CLOUD_DEFAULT, id: 'kimi-k2-0711-preview', contextWindow: 256_000 },
  },
  zhipu: { '*': { ...GENERIC_CLOUD_DEFAULT, id: 'glm-4.5-flash' } },
  qwen: { '*': { ...GENERIC_CLOUD_DEFAULT, id: 'qwen-plus' } },
  perplexity: { '*': { ...GENERIC_CLOUD_DEFAULT, id: 'sonar', supportsImages: false } },
  huggingface: { '*': { ...GENERIC_CLOUD_DEFAULT, id: 'Qwen/Qwen2.5-72B-Instruct' } },
  ollama: { '*': LOCAL_DEFAULT },
  lmstudio: { '*': { ...LOCAL_DEFAULT, id: 'local-model' } },
  llamacpp: { '*': { ...LOCAL_DEFAULT, id: 'local-model' } },
  vllm: { '*': { ...LOCAL_DEFAULT, id: 'local-model' } },
  // Tintero sirve Qwen4-35B-A3B (hasta 131K según preset/hardware) o
  // Inkling-2-Mini; se declara la ventana local conservadora y se corrige
  // con PA_CONTEXT_WINDOW según la GPU. Precio 0: inferencia en casa.
  tintero: { '*': { ...LOCAL_DEFAULT, id: 'qwen4' } },
};

/** Numero de entorno finito; `min` excluye valores absurdos (una ventana de 0). */
function envNumber(name: string, min: number): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min) return undefined;
  return parsed;
}

/** Preset efectivo: el explicito manda; si falta se infiere del endpoint/provider. */
function resolvePreset(config: ModelConfigLike): ModelPreset {
  const explicit = config.providerPreset?.trim().toLowerCase();
  if (explicit) {
    const prof = findProviderProfile(explicit);
    if (prof && prof.id in MODEL_CATALOG) return prof.id as ModelPreset;
  }
  const provider = config.provider?.trim().toLowerCase() ?? '';
  if (provider) {
    if (provider.startsWith('opencode') && provider !== 'opencode-local') return 'opencode';
    const prof = findProviderProfile(provider);
    if (prof && prof.id in MODEL_CATALOG) return prof.id as ModelPreset;
  }
  const baseUrl = config.baseUrl?.trim() ?? '';
  if (baseUrl) {
    const lower = baseUrl.toLowerCase();
    if (lower.includes('127.0.0.1:4096') || lower.includes('localhost:4096')) {
      return 'opencode-local';
    }
    if (lower.includes(':11434')) return 'ollama';
    if (lower.includes(':1234')) return 'lmstudio';
    if (lower.includes(':8085')) return 'tintero';
    const byUrl = providerProfileForUrl(baseUrl);
    if (byUrl && byUrl.id in MODEL_CATALOG) return byUrl.id as ModelPreset;
  }
  return 'opencode';
}

/** Busca un modelo por id exacto en cualquier preset (para uso sin config completa). */
function findModelEntry(model: string): ModelCaps | undefined {
  for (const table of Object.values(MODEL_CATALOG)) {
    const hit = table[model];
    if (hit) return hit;
  }
  return undefined;
}

/** Precio explícito del catálogo de ese endpoint, no el comodín de un modelo desconocido. */
export function hasCatalogPricing(baseUrl: string, model: string): boolean {
  const preset = providerProfileForUrl(baseUrl)?.id;
  return (
    preset !== undefined &&
    Object.hasOwn(MODEL_CATALOG, preset) &&
    model !== '*' &&
    Object.hasOwn(MODEL_CATALOG[preset as ModelPreset], model)
  );
}

/**
 * Resuelve contexto, salida, precios y capacidades para un modelo.
 *
 * Acepta un Config completo o solo `{ model }` (usage.ts lo llama asi). Los
 * overrides de entorno se leen en cada llamada, no al importar el modulo: un
 * test o un reinicio del daemon no arrastran valores viejos.
 */
export function resolveModelCaps(
  config: ModelConfigLike = {},
  opts: {
    /**
     * false: ignora PA_CONTEXT_WINDOW/PA_MAX_OUTPUT_TOKENS/PA_PRICE_*. Esas
     * variables describen PA_MODEL; otro modelo (el de /modelo o el de
     * respaldo) toma sus datos del catálogo.
     */
    envOverrides?: boolean;
  } = {},
): ModelCaps {
  const env = opts.envOverrides !== false;
  const preset = resolvePreset(config);
  const requested = config.model?.trim() ?? '';
  const table = MODEL_CATALOG[preset];
  const entry =
    (requested ? table[requested] : undefined) ??
    (requested ? findModelEntry(requested) : undefined) ??
    table['*'] ??
    DEFAULT_MODEL_CAPS;

  const contextWindow =
    (env ? envNumber('PA_CONTEXT_WINDOW', 1) : undefined) ?? entry.contextWindow;
  const maxOutput = (env ? envNumber('PA_MAX_OUTPUT_TOKENS', 1) : undefined) ?? entry.maxOutput;
  const envInput = env ? envNumber('PA_PRICE_INPUT_PER_MTOK', 0) : undefined;
  const inputPerMTok = envInput ?? entry.inputPerMTok;
  const outputPerMTok =
    (env ? envNumber('PA_PRICE_OUTPUT_PER_MTOK', 0) : undefined) ?? entry.outputPerMTok;

  const caps: ModelCaps = {
    ...entry,
    id: requested || entry.id,
    contextWindow,
    maxOutput,
    inputPerMTok,
    outputPerMTok,
  };
  if (envInput !== undefined) delete caps.cacheReadPerMTok;
  return caps;
}
