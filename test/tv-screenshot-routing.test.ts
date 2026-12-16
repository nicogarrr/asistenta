import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { wantsScreenshot, wantsTvScreenshot } from '../src/cli.js';

/**
 * «enséñame la pantalla de la TV» y «ponme un vídeo» cumplían wantsScreenshot() y el
 * daemon mandaba la pantalla del PC. La tele va por cmdScreenTv (SSAP); el PC sigue
 * por sendScreenShot. La decisión está en runTurnInner (src/daemon/run-turn.ts).
 */
describe('captura: tele vs PC', () => {
  it('las peticiones de la tele van por cmdScreenTv', () => {
    for (const phrase of [
      'enséñame la pantalla de la TV',
      'pantalla de la tele',
      'captura de la tv',
      'muéstrame la tele',
      'ponme un video',
      'ponme un vídeo en la tele',
    ]) {
      expect(wantsTvScreenshot(phrase), phrase).toBe(true);
    }
  });

  it('el PC y una captura normal siguen por la captura del PC', () => {
    for (const phrase of [
      'pantalla del pc',
      'enséñame la pantalla del ordenador',
      'captura de pantalla',
      'pásame una captura',
      'ponme un video en el pc',
    ]) {
      expect(wantsTvScreenshot(phrase), phrase).toBe(false);
    }
    expect(wantsScreenshot('enséñame la pantalla de la TV')).toBe(true);
    expect(wantsScreenshot('enséñame la pantalla del ordenador')).toBe(true);
  });

  it('runTurnInner elige cmdScreenTv antes que sendScreenShot', () => {
    const cli = readFileSync(new URL('../src/daemon/run-turn.ts', import.meta.url), 'utf8');
    expect(cli).toMatch(
      /if \(!out && !opts\.backgroundReceipt && wantsScreenshot\(inbound\.text\)\) \{/,
    );
    expect(cli).toMatch(
      /if \(wantsTvScreenshot\(inbound\.text\)\) \{[\s\S]{0,500}?cmdScreenTv\(inbound\)/,
    );
    expect(cli).toMatch(
      /else \{[\s\S]{0,500}?sendScreenShot\(inbound, 'Así está el PC ahora mismo\.'/,
    );
  });
});

it.each([
  'captura de mi iPhone',
  'muéstrame la pantalla del móvil',
  'ponme un vídeo en Android',
  'captura del teléfono',
  'captura del iPad',
])('no envía el escritorio ni la TV al pedir %s', (phrase) => {
  expect(wantsScreenshot(phrase)).toBe(false);
  expect(wantsTvScreenshot(phrase)).toBe(false);
});
