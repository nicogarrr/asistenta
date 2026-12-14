import { describe, expect, it } from 'vitest';
import { stripMarks, telegramHtml } from '../src/channels/formatters.js';
import { chunkText } from '../src/channels/telegram.js';

const para = (n: number, word: string) => Array.from({ length: n }, () => word).join(' ');

describe('chunkText corta en fronteras naturales', () => {
  it('un salto no consume el primer espacio de la línea siguiente', () => {
    expect(chunkText('123456789\n una línea', 12)).toEqual(['123456789', ' una línea']);
  });

  it('si solo cabe la apertura tras la prosa, pasa al trozo que contiene el código', () => {
    const intro = 'i'.repeat(3988);
    const text = [intro, '```py', ' print(42)', '```'].join('\n');
    const parts = chunkText(text, 4000, { marks: true, utf16: true });
    expect(parts.map(telegramHtml)).toEqual([
      intro,
      '<pre><code class="language-py"> print(42)</code></pre>',
    ]);
  });

  it.each(['', '\n\nFin.'])(
    'no reabre un bloque vacío al cortar justo antes del cierre %j',
    (suffix) => {
      const line = 'x'.repeat(3989);
      const text = `~~~~ts\n${line}\n~~~~${suffix}`;
      const parts = chunkText(text, 4000, { marks: true, utf16: true });
      expect(parts.map(telegramHtml)).toEqual([
        `<pre><code class="language-ts">${line}</code></pre>`,
        ...(suffix ? ['Fin.'] : []),
      ]);
    },
  );

  it.each(['\n', '\r\n'])(
    'conserva sangría y líneas en blanco en cada corte de código (%j)',
    (eol) => {
      const lines = Array.from({ length: 10 }, (_, n) => [
        `def f${n}():  `,
        ' return "🙂"  ',
        '',
        '\t ',
        '',
      ]).flat();
      lines.push(' fin');
      const text = ['```py', ...lines, '```'].join(eol);
      const parts = chunkText(text, 64, { marks: true, utf16: true });
      expect(parts.length).toBeGreaterThan(2);
      for (const part of parts) expect(part.length).toBeLessThanOrEqual(64);
      const bodies = parts.map((part) => {
        const html = telegramHtml(part);
        const match = /^<pre><code class="language-py">([\s\S]*)<\/code><\/pre>$/.exec(html);
        expect(match).not.toBeNull();
        const plain = stripMarks(part).replace(/\r\n/g, '\n').split('\n').slice(1, -1).join('\n');
        expect(match?.[1]).toBe(plain);
        return plain;
      });
      expect(bodies.join('\n')).toBe(lines.join('\n'));
    },
  );

  it('un corte a mitad de una línea de código no recorta sus espacios', () => {
    const line = `const texto = "${'palabra   '.repeat(22)}";`;
    const parts = chunkText(['```', line, '```'].join('\n'), 42, { marks: true });
    expect(parts.length).toBeGreaterThan(2);
    const bodies = parts.map((p) => telegramHtml(p).replace(/^<pre>|<\/pre>$/g, ''));
    expect(bodies.join('')).toBe(line);
  });

  it('parte entre párrafos, no a mitad de palabra', () => {
    const a = `${para(60, 'recordatorio')}.`;
    const b = `${para(60, 'calendario')}.`;
    const parts = chunkText(`${a}\n\n${b}`, 1000);
    expect(parts).toEqual([a, b]);
  });

  it('sin párrafos, corta en un final de frase', () => {
    const s1 = `${para(40, 'uno')}.`;
    const s2 = `${para(40, 'dos')}.`;
    const parts = chunkText(`${s1} ${s2}`, 200);
    expect(parts[0]?.endsWith('.')).toBe(true);
    for (const p of parts) expect(Array.from(p).length).toBeLessThanOrEqual(200);
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(`${s1} ${s2}`);
  });

  it('una sola frase larga se corta en un espacio, nunca dentro de una palabra', () => {
    const text = para(500, 'palabra');
    const parts = chunkText(text, 300);
    for (const p of parts) {
      expect(Array.from(p).length).toBeLessThanOrEqual(300);
      expect(p.startsWith('palabra')).toBe(true);
      expect(p.endsWith('palabra')).toBe(true);
    }
    expect(parts.join(' ')).toBe(text);
  });

  it('un bloque de código partido se cierra y se reabre', () => {
    const code = Array.from({ length: 80 }, (_, i) => `const linea${i} = ${i};`).join('\n');
    const text = `Aquí va el código:\n\n\`\`\`\n${code}\n\`\`\`\n\nFin.`;
    const parts = chunkText(text, 600);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(Array.from(p).length).toBeLessThanOrEqual(600);
      expect((p.match(/^```/gm) ?? []).length % 2).toBe(0);
    }
    expect(parts.at(-1)?.endsWith('Fin.')).toBe(true);
  });

  it('respeta el tope de Telegram con texto real largo', () => {
    const text = Array.from({ length: 30 }, (_, i) => `Párrafo ${i}. ${para(40, 'texto')}.`).join(
      '\n\n',
    );
    const parts = chunkText(text, 4000);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(Array.from(p).length).toBeLessThanOrEqual(4000);
      expect(p.startsWith('Párrafo')).toBe(true);
    }
  });
});
