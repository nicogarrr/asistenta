import { describe, expect, it } from 'vitest';
import { trimForSpeech } from '../src/daemon/speech-text.js';
import { speakPhrases, splitPhrases } from '../src/voice/phrases.js';
import { speakWithin, type Tts } from '../src/voice/tts.js';

const omitted = '(bloque de codigo omitido)';

describe('voz: las cercas Markdown no se leen en voz alta', () => {
  it.each(['\n', '\r\n', '\r'])('respeta las pausas de las listas con %j', (eol) => {
    const text = ['Pasos:', '- Abre Ajustes', '- Pulsa Guardar', '- Vuelve al menú'].join(eol);
    expect(trimForSpeech(text)).toBe('Pasos: Abre Ajustes. Pulsa Guardar. Vuelve al menú');
  });

  it.each(['```ts', '~~~c++', '    ````markdown'])(
    'no recita el final de una respuesta truncada tras %s',
    (opening) => {
      expect(trimForSpeech(`Hecho.\n${opening}\nconst dato = 42;\nconsole.log(dato)`)).toBe(
        `Hecho. ${omitted}`,
      );
    },
  );

  it('solo cierra en una línea del mismo tipo y de longitud suficiente', () => {
    const text = [
      'Primero.',
      '````md',
      '```',
      '~~~',
      'const marca = "````";',
      '  `````  ',
      'Después.',
      '~~~py',
      'print(42)',
      '~~~',
      'Listo.',
    ].join('\n');
    expect(trimForSpeech(text)).toBe(`Primero. ${omitted}. Después. ${omitted}. Listo.`);
  });

  it('respeta el código breve, la prosa y los bloques de una línea', () => {
    expect(trimForSpeech('Usa `npm` y mira: ```prueba``` luego sigue.')).toBe(
      `Usa npm y mira: ${omitted} luego sigue.`,
    );
    expect(trimForSpeech('Mira: ```js\nalert(1)\n```\nVuelve.')).toBe(`Mira: ${omitted}. Vuelve.`);
    expect(trimForSpeech('Para abrirlo escribe ~~~ en una línea. Sigue.')).toContain('Sigue.');
  });

  it('conserva la explicación tras un bloque citado o introducido con dos puntos', () => {
    expect(trimForSpeech('Mira: ``` js\nalert(1)\n```\nVuelve.')).toBe(`Mira: ${omitted}. Vuelve.`);
    expect(trimForSpeech('> ~~~py\n> print(42)\n> ~~~\nVuelve.')).toBe(`${omitted}. Vuelve.`);
  });

  it('la nota de voz y el altavoz reciben el resumen posterior, no el listado largo', async () => {
    const input = ['Resumen.', '~~~ts', 'const dato = 42;'.repeat(100), '~~~', 'Todo listo.'].join(
      '\r\n',
    );
    const expected = `Resumen. ${omitted}. Todo listo.`;
    const tts: Tts = {
      name: 'simulada',
      speak: async (text) => ({
        text,
        data: Buffer.alloc(0),
        format: 'mp3',
        mimeType: 'audio/mpeg',
        durationSeconds: 0,
        truncated: false,
      }),
    };
    const note = await speakWithin(tts, trimForSpeech(input));
    expect(note?.text).toBe(expected);
    const played: string[] = [];
    const aloud = speakPhrases(splitPhrases(trimForSpeech(input)), {
      synth: async (phrase) => (await tts.speak(phrase)).text,
      play: (text) => {
        played.push(text);
        return { done: Promise.resolve(), stop() {} };
      },
      remove() {},
    });
    await aloud.done;
    expect(played.join(' ')).toBe(expected);
  });
});
