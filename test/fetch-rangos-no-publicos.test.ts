import { describe, expect, it } from 'vitest';
import { isPublicIp } from '../src/tools/fetch.js';

describe('isPublicIp: rangos que no son Internet público', () => {
  it.each([
    '64:ff9b:1::7f00:1', // NAT64 local con 127.0.0.1
    '64:ff9b:1:ffff:ffff:ffff:a00:1', // último grupo del /48 variable
    '64:ff9b:1:1::1',
    '2001::1', // Teredo
    '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    '2001:0:8000::1', // mitad alta del /32
    '2001:db8::1',
    '2001:db8:ffff::1',
    '100::1',
    '100::ffff:ffff:ffff:ffff',
    '192.0.2.200', // mitad alta del /24
    '198.51.100.200',
    '203.0.113.200',
    '192.88.99.200',
    '192.0.2.1',
    '198.51.100.7',
    '203.0.113.9',
    '192.88.99.1',
  ])('rechaza %s', (ip) => {
    expect(isPublicIp(ip)).toBe(false);
  });

  it.each([
    '2001:1::1', // fuera de 2001::/32
    '2001:db9::1', // justo después de 2001:db8::/32
    '100:0:0:1::1', // fuera de 100::/64
    '64:ff9b:2::1', // fuera de 64:ff9b:1::/48
    '64:ff9b:0:1::1', // fuera del /48 (y no es 64:ff9b::/96)
    '203.0.112.1',
    '192.88.98.1',
    '192.0.3.1',
    '198.51.101.1',
    '203.0.114.1',
    '192.88.100.1',
    // Formas que se parecen a SIIT / IPv4-mapped pero no lo son: se aceptan por rangos.
    '::ffff:100:7f00:1', // grupo 5 distinto de 0
    '0:0:0:1:ffff:0:7f00:1', // grupo 3 distinto de 0
    '1:0:0:0:ffff:0:7f00:1',
  ])('acepta %s', (ip) => {
    expect(isPublicIp(ip)).toBe(true);
  });
});
