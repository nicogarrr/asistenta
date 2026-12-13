import { describe, expect, it } from 'vitest';
import { renderPage } from '../src/webui/page.js';

describe('panel: botones de aprobación', () => {
  const html = renderPage();
  const regla = /\.aprobacion \.botones \{([^}]*)\}/.exec(html)?.[1] ?? '';

  it('van en rejilla de columnas iguales (Denegar no queda solo en otra fila)', () => {
    expect(regla).toContain('display: grid');
    expect(regla).toMatch(
      /grid-template-columns: repeat\(auto-fill, minmax\(min\(11\.5rem, 100%\), 1fr\)\)/,
    );
    expect(regla).not.toContain('flex-wrap');
  });

  it('a 390px el texto envuelve sin desbordar y el área táctil es de 44px', () => {
    expect(html).toMatch(
      /\.aprobacion \.botones button \{ white-space: normal; overflow-wrap: anywhere; \}/,
    );
    expect(html).toMatch(/\.aprobacion \.botones button \{[^}]*min-height: 44px/);
  });
});
