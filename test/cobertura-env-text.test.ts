import { describe, expect, it } from 'vitest';
import { envFileText } from '../src/env-text.js';

const le = (s: string) => Buffer.from(s, 'utf16le');

describe('envFileText', () => {
  it('lee utf8 plano sin cambios', () => {
    expect(envFileText(Buffer.from('A=1\nB=dos\n', 'utf8'))).toBe('A=1\nB=dos\n');
  });
  it('quita el BOM UTF-8 del Bloc de notas', () => {
    const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('A=1', 'utf8')]);
    expect(envFileText(buf)).toBe('A=1');
  });
  it('decodifica UTF-16LE con BOM (PowerShell 5)', () => {
    expect(envFileText(Buffer.concat([Buffer.from([0xff, 0xfe]), le('A=1\nB=ñ\n')]))).toBe(
      'A=1\nB=ñ\n',
    );
  });
  it('decodifica UTF-16BE con BOM', () => {
    const be = le('A=1');
    be.swap16();
    expect(envFileText(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toBe('A=1');
  });
  it('un buffer vacío no explota', () => {
    expect(envFileText(Buffer.alloc(0))).toBe('');
  });
});
