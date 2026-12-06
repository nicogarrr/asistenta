import { describe, expect, it } from 'vitest';
import { audioFilename, filenameFrom, safeFilename } from '../src/media/download.js';

describe('nombres reservados de Windows', () => {
  it.each([
    ['CON', '_CON'],
    ['con.pdf', '_con.pdf'],
    ['NUL.tar.pdf', '_NUL.tar.pdf'],
    ['Prn', '_Prn'],
    ['aux.txt', '_aux.txt'],
    ['COM1', '_COM1'],
    ['com9.pdf', '_com9.pdf'],
    ['LPT3.pdf', '_LPT3.pdf'],
    ['COM\u00b9.pdf', '_COM\u00b9.pdf'],
    ['CON .pdf', '_CON .pdf'],
    ['COM0', '_COM0'],
    ['lpt0.pdf', '_lpt0.pdf'],
    ['COM\u00b2', '_COM\u00b2'],
    ['COM\u00b3.pdf', '_COM\u00b3.pdf'],
    ['LPT\u00b9', '_LPT\u00b9'],
    ['LPT\u00b2', '_LPT\u00b2'],
    ['LPT\u00b3.pdf', '_LPT\u00b3.pdf'],
  ])('%s -> %s', (entrada, salida) => {
    expect(safeFilename(entrada)).toBe(salida);
  });

  it.each([
    'CONTRATO.pdf',
    'console.pdf',
    'communion',
    'com10.pdf',
    'lpt.pdf',
    'com.pdf',
    'nulo',
    'a.con.pdf',
    'auxiliar.pdf',
  ])('%s no se toca', (n) => {
    expect(safeFilename(n)).toBe(n);
  });

  it('filenameFrom y audioFilename lo aplican', () => {
    const u = new URL('https://x.es/a.pdf');
    expect(filenameFrom('attachment; filename="CON.pdf"', u)).toBe('_CON.pdf');
    expect(filenameFrom('attachment; filename="nul"', u)).toBe('_nul.pdf');
    expect(audioFilename('AUX')).toBe('_AUX.mp3');
  });

  it('respeta el tope de longitud tras el prefijo', () => {
    expect(Array.from(safeFilename(`con.${'a'.repeat(300)}`, 20)).length).toBeLessThanOrEqual(20);
  });
});
