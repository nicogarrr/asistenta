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

async function altaAprobada(site: string) {
  const v = memVault();
  await prepareSignup(site, ME, {}, v);
  await approveSignup(site, ME.email, v);
  return v;
}

const correo = (from: string, code = '482913', auth?: string[]) => {
  const host = /@([^\s,<>]+)/.exec(from)?.[1] ?? '';
  // DKIM válido del propio host del remitente: así un suplantado solo lo rechaza el filtro
  // de dominio (que es lo que se prueba), no la falta de firma.
  return {
    from,
    subject: 'Verifica tu cuenta',
    at: Date.now(),
    text: `Tu código es ${code}.`,
    auth: auth ?? (host ? [`mx.google.com; dkim=pass header.i=@${host}`] : []),
  };
};

describe('brand: cada segundo nivel del conjunto', () => {
  it.each([
    ['ejemplo.org.uk', 'ejemplo'],
    ['ejemplo.net.au', 'ejemplo'],
    ['ejemplo.gov.ar', 'ejemplo'],
    ['ejemplo.edu.mx', 'ejemplo'],
    ['ejemplo.ac.uk', 'ejemplo'],
    ['ejemplo.or.jp', 'ejemplo'],
    ['ejemplo.ne.jp', 'ejemplo'],
    ['ejemplo.go.jp', 'ejemplo'],
    ['ejemplo.gob.es', 'ejemplo'],
    ['ejemplo.com.mx', 'ejemplo'],
    ['ejemplo.co.uk', 'ejemplo'],
    // Un segundo nivel que no está en el conjunto no se salta nada.
    ['ejemplo.zz.uk', 'zz'],
  ])('%s -> %s', (d, b) => {
    expect(brand(d)).toBe(b);
  });
});

describe('senderMatches: el host del remitente, no la marca suelta', () => {
  it('acepta el dominio exacto y sus subdominios', () => {
    expect(senderMatches('no-reply@amazon.com', 'amazon.com')).toBe(true);
    expect(senderMatches('noreply@email.amazon.com', 'amazon.com')).toBe(true);
    expect(senderMatches('Amazon <no-reply@amazon.com>', 'amazon.com')).toBe(true);
  });
  it('rechaza la marca dentro de otro host', () => {
    expect(senderMatches('x@evil-amazon.com', 'amazon.com')).toBe(false);
    expect(senderMatches('x@amazon.com.evil.example', 'amazon.com')).toBe(false);
    expect(senderMatches('x@notgoogle.com', 'google.com')).toBe(false);
  });
  it('marca de exactamente 3 letras: mismo dominio o subdominio, nunca otro host', () => {
    expect(senderMatches('news@bbc.co.uk', 'bbc.co.uk')).toBe(true);
    expect(senderMatches('news@mail.bbc.co.uk', 'bbc.co.uk')).toBe(true);
    expect(senderMatches('x@bbc.co.uk.evil.com', 'bbc.co.uk')).toBe(false);
    expect(senderMatches('x@evil-bbc.co.uk', 'bbc.co.uk')).toBe(false);
  });
  it('marca corta: solo el dominio exacto (o subdominio)', () => {
    expect(senderMatches('info@ab.com', 'ab.com')).toBe(true);
    expect(senderMatches('info@mail.ab.com', 'ab.com')).toBe(true);
    expect(senderMatches('INFO@AB.COM', 'ab.com')).toBe(true);
    expect(senderMatches('x@ab.com.evil.com', 'ab.com')).toBe(false);
    expect(senderMatches('cab@fooab.com', 'ab.com')).toBe(false);
  });
  it('un From con dos direcciones se rechaza entero, aunque una sea del servicio', () => {
    expect(senderMatches('a@evil.com, b@ab.com', 'ab.com')).toBe(false);
    expect(senderMatches('b@ab.com, a@evil.com', 'ab.com')).toBe(false);
    expect(senderMatches('a@ab.com, b@mail.ab.com', 'ab.com')).toBe(false);
  });
  it('dominios de envío conocidos: solo los del servicio que los necesita', () => {
    expect(senderMatches('x@facebookmail.com', 'facebook.com')).toBe(true);
    expect(senderMatches('x@mail.facebookmail.com', 'facebook.com')).toBe(true);
    expect(senderMatches('x@facebookmail.com', 'instagram.com')).toBe(false);
    expect(senderMatches('x@paypal.com', 'paypal.es')).toBe(true);
    expect(senderMatches('x@paypal.com.evil.example', 'paypal.es')).toBe(false);
  });
  it('un From sin dirección no casa nada', () => {
    expect(senderMatches('amazon', 'amazon.com')).toBe(false);
    expect(senderMatches('', 'amazon.com')).toBe(false);
  });
});

describe('findSignupCode: suplantación de remitente', () => {
  it('el código lo da el correo del dominio, no el que llega antes suplantado', async () => {
    const v = await altaAprobada('ab.com');
    const r = await findSignupCode(
      'ab.com',
      async () => [
        { ...correo('x@ab.com.evil.com', '999999'), at: Date.now() + 1000 },
        correo('info@ab.com'),
      ],
      v,
    );
    expect(r).toMatch(/482913/);
    expect(r).not.toMatch(/999999/);
  });

  it('marca corta: solo correo suplantado, no da ningún código', async () => {
    const v = await altaAprobada('ab.com');
    const r = await findSignupCode('ab.com', async () => [correo('x@ab.com.evil.com')], v);
    expect(r).not.toMatch(/482913/);
    expect(r).toMatch(/Todavía no ha llegado/);
  });

  it('marca de 3 letras: solo correo suplantado, no da ningún código', async () => {
    const v = await altaAprobada('bbc.co.uk');
    const r = await findSignupCode('bbc.co.uk', async () => [correo('x@bbc.co.uk.evil.com')], v);
    expect(r).not.toMatch(/482913/);
    expect(r).toMatch(/Todavía no ha llegado/);
  });

  it('dominio de envío conocido: el código de facebookmail.com vale para facebook.com', async () => {
    const v = await altaAprobada('facebook.com');
    const r = await findSignupCode(
      'facebook.com',
      async () => [correo('security@facebookmail.com')],
      v,
    );
    expect(r).toMatch(/482913/);
  });

  it('un From con dos direcciones no canjea aunque una sea del servicio y firme bien', async () => {
    const v = await altaAprobada('paypal.es');
    const r = await findSignupCode(
      'paypal.es',
      async () => [
        correo('attacker@evil.example, forged@paypal.com', '482913', [
          'mx.google.com; dkim=pass header.i=@paypal.com',
        ]),
      ],
      v,
    );
    expect(r).not.toMatch(/482913/);
    expect(r).toMatch(/Todavía no ha llegado/);
  });

  it('sin dkim=pass de nuestro servidor no hay código (ausente, fail, desalineado o de otro authserv)', async () => {
    for (const auth of [
      [],
      ['mx.google.com; dkim=fail header.d=ab.com'],
      ['mx.google.com; dkim=pass header.d=evil.example'],
      ['evil-relay.example; dkim=pass header.d=ab.com'],
      ['mx.google.com; spf=pass smtp.mailfrom=ab.com'],
    ]) {
      const v = await altaAprobada('ab.com');
      const r = await findSignupCode(
        'ab.com',
        async () => [correo('info@ab.com', '482913', auth)],
        v,
      );
      expect(r).not.toMatch(/482913/);
      expect(r).toMatch(/Todavía no ha llegado/);
    }
  });

  it('subdominio firmado por el dominio padre sí vale (alineación hacia arriba)', async () => {
    const v = await altaAprobada('ab.com');
    const r = await findSignupCode(
      'ab.com',
      async () => [
        correo('noreply@email.ab.com', '482913', ['mx.google.com; dkim=pass header.d=ab.com']),
      ],
      v,
    );
    expect(r).toMatch(/482913/);
  });
});
