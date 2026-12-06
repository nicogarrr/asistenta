import { describe, expect, it } from 'vitest';
import { isFetchable } from '../src/tools/fetch.js';

// isFetchable es el filtro léxico (agenda ICS y parsePublicUrl lo usan solo o antes del DNS).
// Los literales IPv6 que apuntan a una IPv4 privada o al propio equipo no pueden pasar.
describe('isFetchable: literales IPv6 que alcanzan red privada', () => {
  it.each([
    'http://[::1]/',
    'http://[::]/',
    'http://[0:0:0:0:0:0:0:1]/',
    'http://[::ffff:7f00:1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:a9fe:a9fe]/',
    'http://[::ffff:c0a8:1]/',
    'http://[::ffff:a00:1]/',
    'http://[::7f00:1]/',
    'http://[64:ff9b::7f00:1]/',
    'http://[2002:7f00:1::]/',
    'http://[2002:a00:1::]/',
  ])('rechaza %s', (url) => {
    expect(isFetchable(url)).toBe(false);
  });

  it.each([
    'https://[2606:4700:4700::1111]/',
    'https://[::ffff:808:808]/',
    'https://[64:ff9b::808:808]/',
    'https://8.8.8.8/',
    'https://example.com/',
    'https://fcbarcelona.com/',
    'https://fdic.gov/',
  ])('sigue aceptando %s', (url) => {
    expect(isFetchable(url)).toBe(true);
  });
});
