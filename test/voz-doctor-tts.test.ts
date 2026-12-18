import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  carpetaVozLocal,
  VOCES_LOCALES,
  type VozLocal,
  voiceTtsDoctorValue,
} from '../src/voice/voz-local.js';

const tmpRaices: string[] = [];
function nuevaRaiz(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pa-voz-doctor-'));
  tmpRaices.push(dir);
  return dir;
}

function instalarVozFalsa(raiz: string, voz: VozLocal): void {
  const dir = carpetaVozLocal(raiz, voz);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.ok'), voz.sha256);
  if (voz.motor === 'supertonic') {
    for (const f of [
      'duration_predictor.int8.onnx',
      'text_encoder.int8.onnx',
      'vector_estimator.int8.onnx',
      'vocoder.int8.onnx',
      'tts.json',
      'unicode_indexer.bin',
      'voice.bin',
    ]) {
      writeFileSync(join(dir, f), 'ok');
    }
    return;
  }
  mkdirSync(join(dir, 'espeak-ng-data'), { recursive: true });
  writeFileSync(join(dir, voz.onnx), 'ok');
  writeFileSync(join(dir, 'tokens.txt'), 'ok');
  if (voz.motor === 'kokoro') {
    writeFileSync(join(dir, 'voices.bin'), 'ok');
  }
}

afterAll(() => {
  for (const r of tmpRaices) rmSync(r, { recursive: true, force: true });
});

describe('voiceTtsDoctorValue', () => {
  it('apagada en Windows devuelve la voz de Windows; en otros sistemas, voz del sistema', () => {
    const r = nuevaRaiz();
    expect(voiceTtsDoctorValue({ PA_TTS_LOCAL: 'off' }, r, 'win32')).toBe(
      'la voz de Windows (sin internet, gratis)',
    );
    expect(voiceTtsDoctorValue({ PA_TTS: 'piper' }, r, 'win32')).toBe(
      'la voz de Windows (sin internet, gratis)',
    );
    expect(voiceTtsDoctorValue({ PA_TTS: 'sapi' }, r, 'win32')).toBe(
      'la voz de Windows (sin internet, gratis)',
    );
    expect(voiceTtsDoctorValue({}, r, 'linux')).toBe('voz del sistema');
  });

  it('con voz local lista la muestra junto al respaldo correspondiente', () => {
    const r = nuevaRaiz();
    const supertonic = VOCES_LOCALES['supertonic-f2'];
    const sharvard = VOCES_LOCALES.sharvard;
    if (!supertonic || !sharvard) throw new Error('VOCES_LOCALES incompleto');

    instalarVozFalsa(r, supertonic);
    expect(voiceTtsDoctorValue({}, r, 'win32')).toBe(
      'supertonic-f2 (local neuronal, sin internet, gratis; respaldo: la voz de Windows)',
    );

    instalarVozFalsa(r, sharvard);
    expect(voiceTtsDoctorValue({ PA_TTS_LOCAL: 'sharvard' }, r, 'linux')).toBe(
      'sharvard (local neuronal, sin internet, gratis; respaldo: sistema)',
    );
  });

  it('configurada pero aun sin descargar indica estado pendiente y respaldo (o puente si esta listo)', () => {
    const r = nuevaRaiz();
    expect(voiceTtsDoctorValue({}, r, 'win32')).toBe(
      'supertonic-f2 (aún sin descargar; respaldo: la voz de Windows)',
    );
    expect(voiceTtsDoctorValue({ PA_TTS_LOCAL: 'sharvard' }, r, 'linux')).toBe(
      'sharvard (aún sin descargar; respaldo: sistema)',
    );

    const kokoro = VOCES_LOCALES.kokoro;
    if (!kokoro) throw new Error('kokoro faltante');
    instalarVozFalsa(r, kokoro);
    expect(voiceTtsDoctorValue({}, r, 'win32')).toBe(
      'kokoro (local neuronal, sin internet, gratis; supertonic-f2 aún sin descargar; respaldo: la voz de Windows)',
    );
  });
});
