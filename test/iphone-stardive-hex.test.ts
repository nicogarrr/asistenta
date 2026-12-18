import { describe, expect, it } from 'vitest';
import { renderVozPage } from '../src/webui/voz-page.js';

// Stardive/Hex (16-dic-2026): Hex es un teclado de dictado gratuito y local en
// el iPhone; solo inserta texto donde está el cursor, no controla la pantalla.
// /voz necesita un cuadro de texto para que ese dictado entre por /api/chat sin
// claves ni nube. El control de pantalla sigue siendo el runner (WDA/iCTRL).

describe('/voz: dictado Hex gratuito sin claves', () => {
  it('hay cuadro de texto y botón de enviar para dictar con Hex', () => {
    const html = renderVozPage();
    expect(html).toContain('id="dictado-texto"');
    expect(html).toContain('Dicta con Hex o escribe aquí');
    expect(html).toContain('id="dictado-enviar"');
    expect(html).toContain('iPhone, Hex o Gboard');
  });

  it('el dictado entra por /api/chat con el token, como un turno normal', () => {
    const html = renderVozPage();
    expect(html).toContain("fetch('/api/chat'");
    expect(html).toContain("headers: cabeceras({ 'Content-Type': 'application/json' })");
    expect(html).toContain("credentials: 'same-origin'");
    expect(html).toContain('body: JSON.stringify({ text: texto })');
  });

  it('la respuesta se pinta y se lee si «Leer respuestas» está activo', () => {
    const html = renderVozPage();
    expect(html).toContain("linea('ella', respuesta)");
    expect(html).toContain('encolar(respuesta, null)');
  });

  it('sin token no envía nada y lo dice claro', () => {
    const html = renderVozPage();
    expect(html).toContain('if (sinSesion()) { decir(');
  });
});
