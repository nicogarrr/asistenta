import { describe, expect, it } from 'vitest';
import { chatStreamFilter, cleanChatText } from '../src/core/chat-clean.js';
import { chatReplyText, friendlyModelError } from '../src/core/friendly-error.js';
import { type PanelChatThread, runPanelChat } from '../src/daemon/panel-chat.js';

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

describe('chat-clean: protocol blocks, DeepSeek/Qwen tokens y ruido cero', () => {
  it.each([
    ['<thought>pensando</thought>', ''],
    ['<reflection>revisando</reflection>', ''],
    ['<analysis>analizando</analysis>', ''],
    ['<scratchpad>borrador</scratchpad>', ''],
    ['<internal>nota interna</internal>', ''],
    ['<tool_code>print(1)</tool_code>', ''],
    ['<tool_output>ok</tool_output>', ''],
    ['<function_call>{"name":"x"}</function_call>', ''],
    ['<function_calls><invoke name="ls"/></function_calls>', ''],
    ['<invoke name="shell">ls -la</invoke>', ''],
    ['<mcp_output server="x">resultado</mcp_output>', ''],
    ['<antml:function_calls><antml:invoke name="sh"/></antml:function_calls>', ''],
    ['<antml:invoke name="sh">cmd</antml:invoke>', ''],
    ['<tool_call id="1">\n{"cmd":"ls"}\n</tool_call>', ''],
    ['<tool_call id="1" />', ''],
    ['<THINK   >\noculto\n</think >', ''],
  ])('filtra etiqueta estándar o con atributos %s en cualquier corte', (block) => {
    checkEverySplit(`Hola\n  ${block}¿Seguimos?`, 'Hola\n¿Seguimos?');
  });

  it('filtra bloques DeepSeek DSML (pipe fullwidth y ASCII)', () => {
    checkEverySplit(
      'Inicio\n<｜DSML｜function_calls>\n<｜DSML｜invoke name="shell">\n</｜DSML｜invoke>\n</｜DSML｜function_calls>Fin.',
      'Inicio\nFin.',
    );
    checkEverySplit(
      'Inicio\n<|DSML|function_calls>\ncuerpo\n</|DSML|function_calls>Fin.',
      'Inicio\nFin.',
    );
  });

  it('filtra bloques DeepSeek tool▁calls▁begin/end y thought', () => {
    checkEverySplit(
      'Hola\n<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>shell\n{"a":1}<｜tool▁call▁end｜><｜tool▁calls▁end｜>Listo.',
      'Hola\nListo.',
    );
    checkEverySplit(
      'Hola\n<｜tool▁call▁begin｜>datos<｜tool▁call▁end｜>Listo.',
      'Hola\nListo.',
    );
    checkEverySplit('Hola\n<｜thought｜>interno\nlargo</｜thought｜>Listo.', 'Hola\nListo.');
    checkEverySplit('Hola\n<｜thought｜>interno<｜/thought｜>Listo.', 'Hola\nListo.');
  });

  it.each([
    '</think>',
    '</thinking>',
    '</thought>',
    '</reasoning>',
    '</tool_call>',
    '</tool_result>',
    '</function_calls>',
    '</invoke>',
    '</mcp_output>',
    '</｜DSML｜function_calls>',
    '</|DSML|function_calls>',
  ])('elimina cierre huérfano %s en su propia línea y conserva ejemplos con texto', (tag) => {
    checkEverySplit(`Uno.\n  ${tag}  \nDos.`, 'Uno.\nDos.');
    checkEverySplit(`Uno.\n${tag} es un ejemplo.\nDos.`, `Uno.\n${tag} es un ejemplo.\nDos.`);
  });

  it.each([
    '<|end_of_turn|>',
    '<|end|>',
    '<｜end▁of▁sentence｜>',
    '<｜begin▁of▁sentence｜>',
  ])('elimina token suelto %s y respeta ejemplo al inicio de línea', (token) => {
    checkEverySplit(`Uno.\n  ${token}\n${token} es un ejemplo.`, `Uno.\n${token} es un ejemplo.`);
  });

  it('limpia tokens especiales pegados al final de línea sin tocar el inicio', () => {
    expect(cleanChatText('Hola<｜end▁of▁sentence｜>')).toBe('Hola');
    expect(cleanChatText('Listo.<|im_end|><|endoftext|>')).toBe('Listo.');
    expect(cleanChatText('Bien<|eot_id|><|end_of_turn|><|end|>')).toBe('Bien');
    expect(cleanChatText('Inicio<｜begin▁of▁sentence｜>  ')).toBe('Inicio');
    expect(cleanChatText('<|im_end|> es un ejemplo.')).toBe('<|im_end|> es un ejemplo.');
  });

  it('elimina líneas sueltas con JSON de llamada a herramienta y conserva JSON normal', () => {
    const raw = [
      'Resultado:',
      '{"name":"shell","arguments":{"command":"ls"}}',
      '{"name":"read","parameters":{"path":"a.txt"}}',
      '{"name":"run","args":[1]}',
      '{"tool":"browser","action":"click"}',
      '{"tool":"bash","input":"pwd"}',
      '{"tool":"x","args":{}}',
      '{"type":"function","function":{"name":"f"}}',
      '{"type":"tool_use","name":"t"}',
      '{"status":"ok","count":2}',
    ].join('\n');
    expect(cleanChatText(raw)).toBe('Resultado:\n{"status":"ok","count":2}');
  });

  it('elimina prefijos filtrados de transporte y rol al inicio de la respuesta', () => {
    expect(cleanChatText('[Por voz desde /voz] Hola')).toBe('Hola');
    expect(cleanChatText('[Por voz desde /voz (panel)] [nota de voz transcrita]: asistente: Hola')).toBe(
      'Hola',
    );
    expect(cleanChatText('[nota de voz transcrita] — Assistant: Todo listo.')).toBe('Todo listo.');
    expect(cleanChatText('Asistente: Te ayudo con eso.')).toBe('Te ayudo con eso.');
    expect(cleanChatText('Dile al asistente: gracias.')).toBe('Dile al asistente: gracias.');
  });

  it('conserva intacto todo ruido dentro de bloques de código cercados', () => {
    const fenced = [
      '```xml',
      '<tool_call id="1">{"x":1}</tool_call>',
      '<｜DSML｜function_calls>',
      '</｜DSML｜function_calls>',
      '</think>',
      'Hola<｜end▁of▁sentence｜>',
      '{"name":"shell","arguments":{"command":"ls"}}',
      '```',
    ].join('\n');
    expect(cleanChatText(fenced)).toBe(fenced);
    checkEverySplit(`${fenced}\n<mcp_output server="s">oculto</mcp_output>Listo.`, `${fenced}\nListo.`);
  });
});

describe('panel-chat y friendly-error con limpieza de ruido', () => {
  it('runPanelChat limpia ruido de protocolo en answer y note antes de deduplicar', async () => {
    const thread: PanelChatThread = {
      key: 'panel',
      generation: 0,
      tail: Promise.resolve(),
      active: false,
    };
    const reply = await runPanelChat(thread, 'hola', {
      remember: () => {},
      runTurn: async (_t, _text, out) => {
        out.note('<think>oculto</think>Aviso importante.<｜end▁of▁sentence｜>');
        out.note('Aviso importante.');
        out.answer('[Por voz desde /voz] <tool_call id="1">{}</tool_call>Respuesta final.<|im_end|>');
      },
    });
    expect(reply.text).toBe('Respuesta final.\n\nAviso importante.');
  });

  it('chatReplyText cae a friendlyModelError cuando la respuesta es HTML o JSON de error crudo', () => {
    const html = '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head></html>';
    expect(chatReplyText({ text: html, error: null })).toBe(friendlyModelError(html));

    const htmlTag = '<html><body>503 Service Unavailable</body></html>';
    expect(chatReplyText({ text: htmlTag, error: null })).toBe(friendlyModelError(htmlTag));

    const jsonErr = '{"error":{"message":"rate limit exceeded","code":429}}';
    expect(chatReplyText({ text: jsonErr, error: null })).toBe(friendlyModelError(jsonErr));

    const jsonErrors = '{"errors":[{"message":"unauthorized 401"}],"status":401}';
    expect(chatReplyText({ text: jsonErrors, error: null })).toBe(friendlyModelError(jsonErrors));

    expect(chatReplyText({ text: html, error: 'fetch failed' })).toBe(
      friendlyModelError('fetch failed'),
    );

    const fencedHtml = '```html\n<!DOCTYPE html><html></html>\n```';
    expect(chatReplyText({ text: fencedHtml, error: null })).toBe(fencedHtml);

    const largeJson = '{"a":1,"b":2,"c":3,"d":4,"error":false}';
    expect(chatReplyText({ text: largeJson, error: null })).toBe(largeJson);
  });
});
