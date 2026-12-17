import { expect, it } from 'vitest';
import { chatStreamFilter, cleanChatText } from '../src/core/chat-clean.js';
import { chatReplyText, friendlyModelError } from '../src/core/friendly-error.js';
import { DraftStream } from '../src/daemon/telegram-stream.js';

it('keeps protocol content out of all draft splits', () => {
  const input =
    'Hola\n  <think>privado\nen dos líneas</think><tool_call>{"id":1}</tool_call>¿Me das permiso?';
  for (let i = 0; i <= input.length; i++) {
    const filter = chatStreamFilter();
    expect(filter(input.slice(0, i)) + filter(input.slice(i))).toBe('Hola\n¿Me das permiso?');
  }
  const filter = chatStreamFilter();
  expect([...input].map((c) => filter(c)).join('')).toBe('Hola\n¿Me das permiso?');
});
it('keeps code, inline examples, repeated list items and blank lines inside code', () => {
  const code =
    'Usa `<think>`.\n```xml\n<think>literal</think>\n\n\n  x\n```\n- Una entrada.\n- Una entrada.';
  expect(cleanChatText(code)).toBe(code);
  const filter = chatStreamFilter();
  expect([...code].map((c) => filter(c)).join('')).toBe(code);
});
it('removes duplicated prose and provider debris while preserving warnings', () => {
  expect(
    cleanChatText(
      'Ya está listo.\r\nYa está listo.\n\n\n[object Object]\nFalta verificar.\n<|im_end|>',
    ),
  ).toBe('Ya está listo.\n\nFalta verificar.');
});
it('falls back to the real error if reasoning was cut short', () => {
  expect(chatReplyText({ text: '<thinking>oculto', error: 'fetch failed' })).toBe(
    friendlyModelError('fetch failed'),
  );
  expect(cleanChatText('2 < 3\n<nombre>')).toBe('2 < 3\n<nombre>');
});

function checkEverySplit(raw: string, expected: string) {
  expect(cleanChatText(raw)).toBe(expected.trim());
  for (let i = 0; i <= raw.length; i++) {
    const filter = chatStreamFilter();
    const prefix = filter(raw.slice(0, i)) + filter('');
    expect(expected.startsWith(prefix), `delta ${i}`).toBe(true);
    expect(prefix + filter(raw.slice(i)), `split ${i}`).toBe(expected);
  }
  const filter = chatStreamFilter();
  expect([...raw].map((c) => filter(c)).join('')).toBe(expected);
}

it.each(['\r', '\r\n', '\n'])('hides protocol after %j before publishing a delta', (eol) => {
  checkEverySplit(
    `Listo.${eol}  <TOOL_RESULT>interno${eol}dato</tool_result>¿Lo envío?`,
    'Listo.\n¿Lo envío?',
  );
});

it.each(['`', '~'])('distinguishes a nested example from a closing %s fence', (mark) => {
  for (const inner of [mark.repeat(3), `${mark.repeat(4)}xml`, mark === '`' ? '~~~~' : '````']) {
    const block = [
      `${mark.repeat(4)}md`,
      inner,
      '<think>literal</think>',
      '',
      '',
      '[object Object]',
      `${mark.repeat(5)}  `,
    ].join('\n');
    checkEverySplit(
      `${block}\n<think>interno</think>Archivo: https://example.org/a.pdf`,
      `${block}\nArchivo: https://example.org/a.pdf`,
    );
  }
});

it.each(['<|im_end|>', '<|endoftext|>', '<|eot_id|>', '[object Object]'])(
  'hides standalone %s in drafts but keeps examples and warnings',
  (token) => {
    const example = `${token} es un ejemplo.\n⚠️ Falta verificar.`;
    checkEverySplit(`Listo.\n  ${token} \n${example}`, `Listo.\n${example}`);
    expect(chatReplyText({ text: token, error: 'fetch failed' })).toBe(
      friendlyModelError('fetch failed'),
    );
  },
);

it('keeps the existing draft id and publishes no hidden chunks', async () => {
  const edits: string[] = [];
  const draft = new DraftStream({
    minChars: 1,
    delayMs: 0,
    stream: async (text) => {
      edits.push(text);
      return '42';
    },
  });
  const filter = chatStreamFilter();
  for (const chunk of [
    'Ver informe.\r',
    '<tool_',
    'result>dato',
    '</tool_result>',
    '¿Lo envío?\n',
    '<|im_end|>',
  ]) {
    draft.delta(filter(chunk));
    await draft.settle();
  }
  expect(await draft.settle()).toBe('42');
  expect(edits).toEqual(['Ver informe.', 'Ver informe.\n¿Lo envío?']);
});
