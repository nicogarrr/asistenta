import { describe, expect, it } from 'vitest';
import { isPublicIp } from '../src/tools/fetch.js';

describe('isPublicIp: formas IPv6 que alcanzan una IPv4 privada o son site-local', () => {
  it.each([
    '::ffff:0:7f00:1', // SIIT -> 127.0.0.1
    '::ffff:0:a9fe:a9fe', // SIIT -> 169.254.169.254
    '::ffff:0:10.0.0.1',
    'fec0::1',
    'febf::1',
    'fef0::1', // último cuarto de fec0::/10
  ])('rechaza %s', (ip) => {
    expect(isPublicIp(ip)).toBe(false);
  });

  it.each([
    '::ffff:0:808:808',
    '::ffff:1:7f00:1',
    '::ffff:0:8.8.8.8',
    '2606:4700:4700::1111',
    'fe7f::1',
  ])('acepta %s', (ip) => {
    // ::ffff:1:… no es SIIT (el grupo 6 no es 0); fe7f::1 queda fuera de fe80::/10 y fec0::/10.
    expect(isPublicIp(ip)).toBe(true);
  });
});
