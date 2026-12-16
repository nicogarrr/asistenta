import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error módulo .mjs sin declaración de tipos
import * as harness from '../scripts/e2e/qa-harness.mjs';
import { createTtsConVozLocal } from '../src/voice/voz-local.js';

const { assertOfflineCheckout, buildQaDaemonEnv, offlineHarnessEnv } = harness;

describe('validación N2 guionizada: aislamiento del proveedor', () => {
  it('conserva el entorno mínimo, no rutas, claves ni variantes del proveedor', () => {
    expect(
      offlineHarnessEnv(
        {
          Path: '/bin',
          SYSTEMROOT: 'directorio-sintetico',
          PA_PROVIDER: 'opencode-local',
          PA_PROVIDER_PRESET: 'opencode-go',
          PA_BASE_URL: 'http://127.0.0.1:1',
          PA_MODEL: 'modelo-sintetico',
          PA_FALLBACK_MODEL: 'groq:modelo-sintetico',
          PA_FALLBACK_MODELS: 'gemini:otro-sintetico',
          PA_UTILITY_MODEL: 'otro-sintetico',
          PA_MODELO_RAPIDO: 'otro-sintetico',
          PA_MODELS: 'otro-sintetico',
          PA_MODEL_VARIANT: 'max',
          PA_API_KEY: 'fake-only',
          PA_EXTRA_API_KEYS: 'fake-only',
          OPENCODE_GO_API_KEY: 'fake-only',
          NODE_OPTIONS: '--import /ruta-sintetica',
          HTTPS_PROXY: 'http://127.0.0.1:2',
        },
        { PA_SECRET_SITE_127_0_0_1_USERNAME: 'fixture' },
      ),
    ).toEqual({
      Path: '/bin',
      SYSTEMROOT: 'directorio-sintetico',
      PA_SECRET_SITE_127_0_0_1_USERNAME: 'fixture',
    });
  });

  it.each(['PA_PROVIDER', 'PA_BASE_URL', 'PA_FALLBACK_MODELS', 'OPENCODE_GO_API_KEY'])(
    'rechaza %s también cuando llega por configuración del caso',
    (key) => {
      expect(() => offlineHarnessEnv({}, { [key]: 'sintetico' })).toThrow('fixture local');
    },
  );

  it('el entorno final corta la precarga diferida y la inmediata de Windows', async () => {
    const opts = { stateDir: '/state-fixture', home: '/home-fixture', port: 34567 };
    const inherited = {
      PATH: '/bin',
      PA_VOZ_PRECALENTAR: '1',
      PA_TTS_LOCAL: 'supertonic-f2',
      PA_BASE_URL: 'http://127.0.0.1:1',
      PA_FALLBACK_MODELS: 'groq:sintetico',
    };
    const env = buildQaDaemonEnv(inherited, { ...opts, real: false, isolated: true });
    expect(env).toMatchObject({
      PA_VOZ_PRECALENTAR: '0',
      PA_TTS_LOCAL: 'off',
      PA_BASE_URL: 'http://127.0.0.1:34567/v1',
      PA_MODEL: 'test/model',
    });
    expect(env).not.toHaveProperty('PA_FALLBACK_MODELS');
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error('fixture sin red'));
    const tts = createTtsConVozLocal(env, {
      plataforma: 'win32',
      raiz: opts.home,
      respaldo: { name: 'fixture', speak: vi.fn() },
      descarga: { fetchImpl },
    });
    await expect(tts.precargar()).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(buildQaDaemonEnv(inherited, { ...opts, real: true, isolated: false })).toMatchObject({
      PA_VOZ_PRECALENTAR: '1',
      PA_TTS_LOCAL: 'supertonic-f2',
    });
  });

  it('los flags del proceso no bastan: rechaza el .env del checkout sin leerlo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qa-aislado-'));
    try {
      expect(() => assertOfflineCheckout(dir)).not.toThrow();
      writeFileSync(join(dir, '.env'), 'PA_FALLBACK_MODEL=groq:modelo-sintetico\n');
      expect(() => assertOfflineCheckout(dir)).toThrow('checkout sin .env');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
