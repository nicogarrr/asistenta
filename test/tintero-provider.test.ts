import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, resetConfigForTests } from '../src/config.js';
import { resolveModelCaps } from '../src/core/models.js';
import { createProviderHandle, LOCAL_NO_KEY, resolveApiKey } from '../src/core/provider.js';
import {
  assertTinteroEnabled,
  findProviderProfile,
  parseModelSpec,
  tinteroEnabled,
  VALID_PROVIDER_PRESETS,
} from '../src/core/providers-catalog.js';

const savedEnv = { ...process.env };
beforeEach(() => {
  process.env = { ...savedEnv, PA_VAULT_BACKEND: 'portable' };
  for (const k of [
    'PA_TINTERO',
    'TINTERO_API_KEY',
    'PA_PROVIDER_PRESET',
    'PA_PROVIDER',
    'PA_MODEL',
    'PA_BASE_URL',
    'PA_API_KEY',
    'PA_EXTRA_API_KEYS',
    'PA_FALLBACK_MODEL',
    'PA_FALLBACK_MODELS',
    'PA_UTILITY_MODEL',
    'PA_MODELO_RAPIDO',
    'PA_MODELS',
  ]) {
    delete process.env[k];
  }
  resetConfigForTests();
});

afterEach(() => {
  process.env = { ...savedEnv };
  resetConfigForTests();
});

describe('Tintero (inferencia local en GPU, tras flag)', () => {
  it('está en el catálogo como local sin clave obligatoria, apagado por defecto', () => {
    const profile = findProviderProfile('tintero');
    expect(profile?.baseUrl).toBe('http://127.0.0.1:8085/v1');
    expect(profile?.defaultModel).toBe('qwen4');
    expect(profile?.api).toBe('openai-completions');
    expect(profile?.keyless).toBe(true);
    expect(profile?.envKeys).toEqual(['TINTERO_API_KEY']);
    expect(VALID_PROVIDER_PRESETS).toContain('tintero');
    expect(parseModelSpec('tintero:qwen4').profile?.id).toBe('tintero');
    expect(parseModelSpec('tintero:qwen4').modelId).toBe('qwen4');
    expect(tinteroEnabled({})).toBe(false);
    expect(tinteroEnabled({ PA_TINTERO: '0' })).toBe(false);
    expect(tinteroEnabled({ PA_TINTERO: '1' })).toBe(true);
    expect(() => assertTinteroEnabled({})).toThrow(/PA_TINTERO=1/);
  });

  it('el preset sin PA_TINTERO=1 falla cerrado en config', () => {
    process.env.PA_PROVIDER_PRESET = 'tintero';
    resetConfigForTests();
    expect(() => loadConfig()).toThrow(/PA_TINTERO=1/);
  });

  it('con PA_TINTERO=1 el preset resuelve a 127.0.0.1:8085 y qwen4', () => {
    process.env.PA_TINTERO = '1';
    process.env.PA_PROVIDER_PRESET = 'tintero';
    resetConfigForTests();
    const cfg = loadConfig();
    expect(cfg.providerPreset).toBe('tintero');
    expect(cfg.provider).toBe('tintero');
    expect(cfg.model).toBe('qwen4');
    expect(cfg.baseUrl).toBe('http://127.0.0.1:8085/v1');
  });

  it('el enrutado tintero:modelo sin flag también falla cerrado', async () => {
    process.env.PA_PROVIDER_PRESET = 'ollama';
    process.env.PA_UTILITY_MODEL = 'tintero:qwen4';
    resetConfigForTests();
    await expect(createProviderHandle(loadConfig())).rejects.toThrow(/PA_TINTERO=1/);
  });

  it('con flag, tintero sirve como utilidad junto a otro proveedor local', async () => {
    process.env.PA_TINTERO = '1';
    process.env.PA_PROVIDER_PRESET = 'ollama';
    process.env.PA_UTILITY_MODEL = 'tintero:qwen4';
    resetConfigForTests();
    const h = await createProviderHandle(loadConfig());
    expect(h.utilityFor?.().provider).toBe('tintero');
    expect(h.utilityFor?.().id).toBe('qwen4');
  });

  it('clave opcional: TINTERO_API_KEY si existe, si no, sin clave', async () => {
    const profile = findProviderProfile('tintero');
    await expect(resolveApiKey('http://127.0.0.1:8085/v1', profile)).resolves.toBe(LOCAL_NO_KEY);
    process.env.TINTERO_API_KEY = 'clave-local-de-prueba';
    await expect(resolveApiKey('http://127.0.0.1:8085/v1', profile)).resolves.toBe(
      'clave-local-de-prueba',
    );
  });

  it('capacidades locales: precio 0 y ventana conservadora', () => {
    const caps = resolveModelCaps({ providerPreset: 'tintero', model: 'qwen4' });
    expect(caps.id).toBe('qwen4');
    expect(caps.inputPerMTok).toBe(0);
    expect(caps.outputPerMTok).toBe(0);
    expect(caps.contextWindow).toBe(65_536);
    expect(resolveModelCaps({ baseUrl: 'http://127.0.0.1:8085/v1' }).id).toBe('qwen4');
  });
});
