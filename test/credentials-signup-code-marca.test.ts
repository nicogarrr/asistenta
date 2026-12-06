import { describe, expect, it } from 'vitest';
import { approveSignup, prepareSignup } from '../src/credentials/signup.js';
import { brand, findSignupCode, senderMatches } from '../src/credentials/signup-code.js';
import type { VaultOps } from '../src/credentials/store.js';

function memVault(): VaultOps {
  const map = new Map<string, string>();
  return {
    get: async (k) => map.get(k),
    set: async (k, v) => {
      map.set(k, v);
    },
    delete: async (k) => map.delete(k),
    list: async () => [...map.keys()],
  };
}
const ME = { name: 'Nico García', email: 'nico@example.com' };

describe('brand: la marca de un dominio', () => {
  it.each([
    ['wallapop.es', 'wallapop'],
    ['mail.wallapop.es', 'wallapop'],
    ['amazon.co.uk', 'amazon'],
    ['bbc.co.uk', 'bbc'],
    ['foo.com.mx', 'foo'],
    ['ejemplo.gob.es', 'ejemplo'],
    ['shop.example.org', 'example'],
    ['x.com', 'x'],
    ['blog.net.com', 'net'],
    ['co.uk', 'co'],
    ['localhost', 'localhost'],
  ])('%s -> %s', (d, b) => {
    expect(brand(d)).toBe(b);
  });
});

describe('senderMatches', () => {
  it('amazon.co.uk no acepta a cualquiera que lleve «co»', () => {
    expect(senderMatches('no-reply@amazon.co.uk', 'amazon.co.uk')).toBe(true);
    expect(senderMatches('security@accounts.google.com', 'amazon.co.uk')).toBe(false);
    expect(senderMatches('hola@coinbase.com', 'amazon.co.uk')).toBe(false);
  });
  it('una marca corta exige el dominio entero', () => {
    expect(senderMatches('info@x.com', 'x.com')).toBe(true);
    expect(senderMatches('noreply@xbox.com', 'x.com')).toBe(false);
    expect(senderMatches('hola@x.company.es', 'x.com')).toBe(false);
    expect(senderMatches('Ana <ana@x.com>', 'x.com')).toBe(true);
    expect(senderMatches('cab@foo.com', 'ab.com')).toBe(false);
    expect(senderMatches('info@ab.com', 'ab.com')).toBe(true);
    expect(senderMatches('hola@xcom.es', 'x.com')).toBe(false);
  });
});

describe('findSignupCode con dominio de dos niveles', () => {
  it('no devuelve el código de otro servicio', async () => {
    const v = memVault();
    await prepareSignup('amazon.co.uk', ME, {}, v);
    await approveSignup('amazon.co.uk', ME.email, v);
    const r = await findSignupCode(
      'amazon.co.uk',
      async () => [
        {
          from: 'Google <noreply@accounts.google.com>',
          subject: 'Código de verificación',
          at: Date.now(),
          text: 'Tu código de verificación es 111222',
          // DKIM válido de Google: lo rechaza el filtro de dominio, no la falta de firma.
          auth: ['mx.google.com; dkim=pass header.i=@accounts.google.com'],
        },
        {
          from: 'Amazon <no-reply@amazon.co.uk>',
          subject: 'Verifica',
          at: Date.now(),
          text: 'Tu código es 482913',
          auth: ['mx.google.com; dkim=pass header.i=@amazon.co.uk'],
        },
      ],
      v,
    );
    expect(r).toMatch(/482913/);
    expect(r).not.toMatch(/111222/);
  });

  it('solo hay correo de otro servicio: no da su código', async () => {
    const v = memVault();
    await prepareSignup('amazon.co.uk', ME, {}, v);
    await approveSignup('amazon.co.uk', ME.email, v);
    const r = await findSignupCode(
      'amazon.co.uk',
      async () => [
        {
          from: 'noreply@accounts.google.com',
          subject: 'Código',
          at: Date.now(),
          text: 'código 111222',
          auth: ['mx.google.com; dkim=pass header.i=@accounts.google.com'],
        },
      ],
      v,
    );
    expect(r).not.toMatch(/111222/);
    expect(r).toMatch(/Todavía no ha llegado/);
  });
});
