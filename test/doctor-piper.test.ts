import { describe, expect, it } from 'vitest';
import { createDefaultTts } from '../src/voice/piper.js';
import { voiceTtsDoctorValue } from '../src/voice/voz-local.js';

describe('pa doctor: Piper explícito', () => {
  const sapi = { name: 'SAPI', speak: async () => { throw new Error('no debe sintetizar'); } };
  const piper = { ...sapi, name: 'Piper' };

  for (const plataforma of ['win32', 'linux'] as const) {
    it(`distingue configuración de disponibilidad en ${plataforma}`, () => {
      const env = { PA_TTS: ' pIPer ', PA_PIPER_MODEL: 'example.onnx' };
      expect(createDefaultTts(env, { sapi, piper }).name).toBe('Piper');
      expect(voiceTtsDoctorValue(env, 'unused', plataforma)).toBe(
        'Piper (configurado; síntesis no comprobada)',
      );
    });

    it(`conserva el respaldo si falta el modelo en ${plataforma}`, () => {
      const env = { PA_TTS: 'piper', PA_PIPER_MODEL: '  ' };
      expect(createDefaultTts(env, { sapi, piper }).name).toBe('SAPI');
      expect(voiceTtsDoctorValue(env, 'unused', plataforma)).toBe(
        plataforma === 'win32' ? 'la voz de Windows (sin internet, gratis)' : 'voz del sistema',
      );
    });
  }
});
