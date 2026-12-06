import { describe, expect, it } from 'vitest';
import { normalizeDomain } from '../src/gestor/login.js';

describe('normalizeDomain: lo que lee el navegador', () => {
  it.each([
    ['evil.com#@bank.com', 'evil.com'],
    ['evil.com?x=@bank.com', 'evil.com'],
    ['evil.com/x@bank.com', 'evil.com'],
    ['evil.com\\@bank.com', 'evil.com'],
    ['https://evil.com#@bank.com', 'evil.com'],
    ['bank.com@evil.com', 'evil.com'],
    ['https://bank.com@evil.com', 'evil.com'],
  ])('%s -> %s', (entrada, salida) => {
    expect(normalizeDomain(entrada)).toBe(salida);
  });

  it.each([
    ['bücher.de', 'xn--bcher-kva.de'],
    ['https://bücher.de/x', 'xn--bcher-kva.de'],
    ['BÜCHER.de', 'xn--bcher-kva.de'],
    ['xn--bcher-kva.de', 'xn--bcher-kva.de'],
  ])('IDN %s -> %s', (entrada, salida) => {
    expect(normalizeDomain(entrada)).toBe(salida);
  });

  it('los casos de siempre no cambian', () => {
    expect(normalizeDomain('Wallapop.ES')).toBe('wallapop.es');
    expect(normalizeDomain(' bank.com ')).toBe('bank.com');
    expect(normalizeDomain('bank.com:8443')).toBe('bank.com');
    expect(normalizeDomain('user:pw@bank.com')).toBe('bank.com');
    expect(normalizeDomain('https://www.bank.com/login?x=1')).toBe('bank.com');
    expect(normalizeDomain('bank.com.')).toBe('bank.com');
    expect(normalizeDomain('a_b.com')).toBeNull();
    expect(normalizeDomain('bank .com')).toBeNull();
    expect(normalizeDomain('a..b')).toBeNull();
    expect(normalizeDomain('')).toBeNull();
  });
});
