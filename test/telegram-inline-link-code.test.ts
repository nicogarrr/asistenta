import { describe, expect, it } from 'vitest';
import { cleanForTelegram, stripMarks, telegramHtml } from '../src/channels/formatters.js';

const url = 'https://fuentes.example/estado_(2027)?lang=es&v=1';
const href = 'https://fuentes.example/estado_(2027)?lang=es&amp;v=1';

describe('una cita con código en la etiqueta conserva su enlace en Telegram', () => {
  it.each([
    ['Manual de `pa status`', 'Manual de pa status'],
    ['Compare `a < b && b > c`', 'Compare a &lt; b &amp;&amp; b &gt; c'],
    ['Comando `**literal**` y **aviso**', 'Comando **literal** y <b>aviso</b>'],
    ['`/inicio` / `--ayuda`', '/inicio / --ayuda'],
  ])('mantiene la etiqueta visible sin anidar código en el enlace: %s', (label, visible) => {
    const reply = `Fuente: [${label}](${url}).`;
    expect(telegramHtml(cleanForTelegram(reply, { keepMarks: true }))).toBe(
      `Fuente: <a href="${href}">${visible}</a>.`,
    );
  });

  it('nunca convierte una plantilla Markdown que está dentro de código en un enlace', () => {
    const reply =
      '`[plantilla](https://fuentes.example/demo)` y vale [ver `pa status`](https://fuentes.example/real)';
    expect(telegramHtml(reply)).toBe(
      '<code>[plantilla](https://fuentes.example/demo)</code> y vale <a href="https://fuentes.example/real">ver pa status</a>',
    );
  });

  it('un enlace dentro de una cerca se muestra literalmente sin activar la URL', () => {
    const line = '[ver `estado`](https://fuentes.example/no-activar)';
    const fenced = ['```md', line, '```'].join('\n');
    expect(telegramHtml(fenced)).toBe(`<pre><code class="language-md">${line}</code></pre>`);
    expect(telegramHtml(fenced)).not.toContain('<a');
  });

  it('conserva envueltos los links normales y el código separado', () => {
    expect(telegramHtml(`**[Fuente](${url})** y \`a < 6\``)).toBe(
      `<b><a href="${href}">Fuente</a></b> y <code>a &lt; 6</code>`,
    );
  });

  it('no activa esquemas no HTTP ni toca el fallback de texto plano', () => {
    const reply = '[ver `estado`](tg://example)';
    expect(telegramHtml(reply)).not.toContain('<a');
    expect(stripMarks(`[ver \`estado\`](${url})`)).toBe(`ver estado (${url})`);
  });
});
