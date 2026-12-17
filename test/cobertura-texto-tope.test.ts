import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { leerAcotado, recortarBytes } from '../src/texto-tope.js';

const dir = mkdtempSync(join(tmpdir(), 'texto-tope-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('recortarBytes', () => {
  it('no toca un texto que cabe', () => {
    expect(recortarBytes('hola', 100)).toBe('hola');
    expect(recortarBytes('hola', 4)).toBe('hola');
  });
  it('nunca deja un carácter multibyte a medias', () => {
    // «á» son 2 bytes, «🎉» son 4: cortar dentro no puede soltar «�».
    expect(recortarBytes('aáb', 2)).toBe('a');
    expect(recortarBytes('ab🎉cd', 4)).toBe('ab');
    expect(recortarBytes('ab🎉cd', 5)).toBe('ab');
    expect(recortarBytes('ab🎉cd', 6)).toBe('ab🎉');
  });
  it('con 0 bytes devuelve vacío y limpia el borde', () => {
    expect(recortarBytes('hola', 0)).toBe('');
    expect(recortarBytes('hola   ', 7)).toBe('hola   '); // cabe: no se toca
    expect(recortarBytes('hola   x', 7)).toBe('hola'); // al cortar sí limpia el borde
  });
});

describe('leerAcotado', () => {
  it('devuelve null si no existe o no es un fichero', () => {
    expect(leerAcotado(join(dir, 'no-existo.txt'), 100)).toBeNull();
    mkdirSync(join(dir, 'carpeta'));
    expect(leerAcotado(join(dir, 'carpeta'), 100)).toBeNull();
  });
  it('lee entero un fichero pequeño y no lo marca truncado', () => {
    const f = join(dir, 'nota.txt');
    writeFileSync(f, 'lista de la compra');
    expect(leerAcotado(f, 100)).toEqual({
      text: 'lista de la compra',
      bytes: 18,
      truncated: false,
    });
  });
  it('de un fichero grande lee como mucho maxBytes y lo marca', () => {
    const f = join(dir, 'grande.txt');
    writeFileSync(f, 'x'.repeat(10_000));
    const r = leerAcotado(f, 500);
    expect(r?.truncated).toBe(true);
    expect(r?.bytes).toBe(10_000);
    expect(Buffer.byteLength(r?.text ?? '', 'utf8')).toBeLessThanOrEqual(500);
  });
  it('respeta el límite aunque el corte caiga dentro de un carácter', () => {
    const f = join(dir, 'acentos.txt');
    writeFileSync(f, 'á'.repeat(100)); // 200 bytes, cortes impares caen a medias
    const r = leerAcotado(f, 51);
    expect(r?.truncated).toBe(true);
    expect(Buffer.byteLength(r?.text ?? '', 'utf8')).toBeLessThanOrEqual(51);
    expect(r?.text).not.toContain('�');
  });
  it('quita el BOM y un fichero justo en el límite no cuenta como truncado', () => {
    const f = join(dir, 'bom.txt');
    // BOM explícito (EF BB BF, 3 bytes) + 97 de texto = 100 bytes en disco.
    writeFileSync(f, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('y'.repeat(97))]));
    const r = leerAcotado(f, 100);
    expect(r?.bytes).toBe(100);
    expect(r?.truncated).toBe(false);
    // Aserción real del contenido: el texto devuelto ya no lleva el BOM.
    expect(r?.text).toBe('y'.repeat(97));
    expect(r?.text?.charCodeAt(0)).toBe(0x79);
  });
});
