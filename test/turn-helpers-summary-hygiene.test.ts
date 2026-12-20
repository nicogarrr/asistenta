import { describe, expect, it } from 'vitest';
import { summarizeToolUse } from '../src/daemon/turn-helpers.js';

describe('summarizeToolUse: higiene del resumen de herramientas', () => {
  it('elimina etiquetas de protocolo/XML sin dejar marcas crudas', () => {
    expect(summarizeToolUse('<think>plan</think> abriendo correo')).toBe('abriendo correo');
    expect(
      summarizeToolUse(
        '<thinking>paso</thinking><thought>idea</thought><reasoning>ok</reasoning> consultando',
      ),
    ).toBe('consultando');
    expect(
      summarizeToolUse(
        '<function_calls><invoke name="mail"><tool_call>leer</tool_call><tool_result>listo</tool_result><mcp_output>ok</mcp_output></invoke></function_calls>',
      ),
    ).toBe('leer listo ok');
  });

  it('oculta razonamiento anidado o incompleto sin comerse etiquetas ajenas', () => {
    expect(
      summarizeToolUse('Leyendo <think>privado <think>interno</think> aun privado</think> correo'),
    ).toBe('Leyendo correo');
    expect(summarizeToolUse('Leyendo <reasoning>texto incompleto')).toBe('Leyendo');
    expect(summarizeToolUse('Leyendo <reasoning')).toBe('Leyendo');
    expect(summarizeToolUse('<thoughts>texto ordinario</thoughts>')).toBe('<thoughts>texto ordinario</thoughts>');
  });
  it('trunca volcados #< CLIXML conservando el prefijo útil o usando el respaldo', () => {
    expect(
      summarizeToolUse('leyendo buzón #< CLIXML\r\n<Objs Version="1.1.0.1"><Obj S="error"></Obj>'),
    ).toBe('leyendo buzón');
    expect(summarizeToolUse('#< CLIXML\r\n<Objs Version="1.1.0.1"><Obj S="progress"></Obj>')).toBe(
      'trabajando en ello',
    );
  });

  it('elimina caracteres de control ASCII y colapsa espacios', () => {
    expect(summarizeToolUse('hola\u0000\u0007\n\t  mundo\u001f\u007f!')).toBe('hola mundo !');
  });

  it('tapa secretos Bearer, claves sk- y URLs largas con tokens antes de recortar', () => {
    const bearer = `llamando API con Bearer ${'a'.repeat(110)} y más texto`;
    const resBearer = summarizeToolUse(bearer);
    expect(resBearer).toContain('Bearer [redacted]');
    expect(resBearer).not.toContain('aaaaaaaaaa');

    const sk = `clave sk-${'xYz9'.repeat(25)} usada`;
    const resSk = summarizeToolUse(sk);
    expect(resSk).toContain('[redacted]');
    expect(resSk).not.toContain('xYz9');

    const url = `abriendo https://api.ejemplo.es/v1/recurso/muy/largo/${'segmento/'.repeat(12)}?token=secreto123456`;
    const resUrl = summarizeToolUse(url);
    expect(resUrl).toBe('abriendo https://api.ejemplo.es/…');
    expect(resUrl).not.toContain('secreto123456');
  });

  it('respeta el tope de 120 caracteres sin partir pares sustitutos ni emojis', () => {
    const bordePartido = `${'a'.repeat(119)}🚀`;
    const resPartido = summarizeToolUse(bordePartido);
    expect(resPartido).toBe('a'.repeat(119));
    expect(resPartido.length).toBe(119);

    const bordeEntero = `${'a'.repeat(118)}🚀`;
    const resEntero = summarizeToolUse(bordeEntero);
    expect(resEntero).toBe(bordeEntero);
    expect(resEntero.length).toBe(120);
  });

  it('devuelve «trabajando en ello» cuando el resumen queda vacío', () => {
    expect(summarizeToolUse('')).toBe('trabajando en ello');
    expect(summarizeToolUse('   \n\t\r  ')).toBe('trabajando en ello');
    expect(summarizeToolUse('<think></think>\u0000\u0007')).toBe('trabajando en ello');
  });
});
