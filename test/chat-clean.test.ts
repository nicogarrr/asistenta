import { expect, it } from 'vitest';
import { chatStreamFilter, cleanChatText } from '../src/core/chat-clean.js';
import { chatReplyText, friendlyModelError } from '../src/core/friendly-error.js';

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
