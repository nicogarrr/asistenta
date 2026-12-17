import { describe, expect, it, vi } from 'vitest';
import {
  cleanForTelegram,
  dropEnglishMonologue,
  telegramHtml,
} from '../src/channels/formatters.js';
import { log } from '../src/log.js';

describe('dropEnglishMonologue', () => {
  it('drops glued English reasoning before the Spanish answer', () => {
    const leaked =
      'I\'ll start by checking what I know about how to search Renfe trains.The skill says to use a "renfe" tool, but I don\'t have one. Let me go directly to the Renfe website with the browser.Ahora la fecha: sábado 10 de octubre de 2026.';
    expect(dropEnglishMonologue(leaked)).toBe('Ahora la fecha: sábado 10 de octubre de 2026.');
  });
  it('cuts a splice in the middle of a word', () => {
    const leaked =
      "Google bloqueó la búsqueda y no heGetting bogged down isn't the answer. I've been stuck in a loop of this and that without real progress.Google ha aceptado las cookies.";
    const out = dropEnglishMonologue(leaked);
    expect(out).not.toMatch(/bogged|stuck/);
    expect(out).toMatch(/Google ha aceptado las cookies\.$/);
  });
  it('leaves Spanish text, English-only replies and code alone', () => {
    const es = 'Amazon 235,54 € nuevo. MediaMarkt 285,00 €, envío gratis.';
    expect(dropEnglishMonologue(es)).toBe(es);
    const en = 'The price is 20 euros and the shipping is free for this item.';
    expect(dropEnglishMonologue(en)).toBe(en);
    const code = '```\nLet me go to the page and check this\n```\nHecho.';
    expect(dropEnglishMonologue(code)).toBe(code);
  });
  it('keeps legitimate English content (titles, out of stock)', () => {
    const real =
      'Resultado: The Pragmatic Programmer is out of stock in the store. Alternativa: 25,90 € en Casa del Libro.';
    expect(dropEnglishMonologue(real)).toBe(real);
    const title = 'Libro: The Lord of the Rings and the Return of the King. Precio: 12,50 €.';
    expect(dropEnglishMonologue(title)).toBe(title);
  });
  it('is applied by cleanForTelegram', () => {
    expect(
      cleanForTelegram(
        'Let me go directly to the Renfe website with the browser.Hay tren a las 9:00.',
      ),
    ).toBe('Hay tren a las 9:00.');
  });
});

describe('Telegram format: no se borra la respuesta por parecer razonamiento', () => {
  it.each([
    'I will send the report tomorrow. Thank you.',
    'I will check the details. Thanks!',
    "I can't promise a date yet. Can we meet at noon?",
    "I'll start by checking your booking tomorrow. Thank you.",
    'Versión en inglés:\nI will send the report tomorrow. Thank you.',
    'La respuesta fue: I will send the report tomorrow. ¿Te vale?',
    'Puedo revisar el informe. I will send the report tomorrow. Te aviso cuando esté.',
    'Let me go directly to the Renfe website with the browser. Hay tren a las 9:00.',
    'Let me go directly to the Renfe website with the browser.Thank you.',
    'Let me go directly to the Renfe website with the browser.Gracias, Jane, for the update.',
    'I will send the report tomorrow.Hay tren a las 9:00.',
    'El mensaje que quieres enviar:\n> Let me use the browser to check this.Hay tren a las 9:00.',
    'Versión en inglés:\nLet me use the browser to check this.Hay tren a las 9:00.',
    'Hola, Nicolás.\n\nLet me use the browser to check this.Hay tren a las 9:00.',
    'Let me use the browser to check this: https://example.org/report.Hay tren a las 9:00.',
    'En inglés: «Let me use the browser to check this.Hay tren a las 9:00.»',
    'En inglés:\n"Let me use the browser to check this.Hay tren a las 9:00."',
    '- Let me use the browser to check this.Hay tren a las 9:00.',
    'Puedo decirlo en inglés.\n\nA continuación, toma nota.',
  ])('preserva %j sin cambios', (reply) => {
    expect(dropEnglishMonologue(reply)).toBe(reply);
  });

  it.each(['~~~', '```'])('conserva el texto y los espacios dentro de %s', (fence) => {
    const payload = 'Let me use the browser to check this.Hay tren a las 9:00.\n\n\n  **x**';
    const reply = `Mira el ejemplo:\n\n${fence}text\n${payload}\n${fence}\n\nHecho.`;
    expect(dropEnglishMonologue(reply)).toBe(reply);
    const formatted = cleanForTelegram(reply, { keepMarks: true });
    expect(formatted).toBe(reply);
    expect(telegramHtml(formatted)).toContain(
      `<pre><code class="language-text">${payload}</code></pre>`,
    );
  });

  it('recorta solo el arranque interno pegado y deja los párrafos y la lista', () => {
    const kept = 'Hay dos trenes a las nueve.\n\n- 9:00\n- 9:15\n\nElige horario.';
    expect(dropEnglishMonologue(`Let me use the browser to look it up.${kept}`)).toBe(kept);
    expect(cleanForTelegram(`Let me use the browser to look it up.${kept}`)).toBe(kept);
  });

  it('no copia al registro el contenido que eliminó, ni deja un evento por fragmento', () => {
    const spy = vi.spyOn(log, 'info').mockImplementation(() => {});
    try {
      const reply = 'Let me use the browser to inspect PRIVATE_CANARY.Hay tren a las 9:00.';
      expect(dropEnglishMonologue(reply)).toBe('Hay tren a las 9:00.');
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
