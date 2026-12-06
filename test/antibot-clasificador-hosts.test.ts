import { describe, expect, it } from 'vitest';
import { classifyChallenge } from '../src/browser/service.js';

const sig = (over: Partial<{ url: string; title: string; text: string; frames: string[] }>) => ({
  url: 'https://tienda.example/',
  title: '',
  text: '',
  frames: [] as string[],
  ...over,
});

describe('classifyChallenge: el host decide, no la subcadena', () => {
  it('google.<tld>/sorry/ es un muro de Google', () => {
    expect(classifyChallenge(sig({ url: 'https://www.google.com/sorry/index?continue=x' }))).toBe(
      'recaptcha',
    );
    expect(classifyChallenge(sig({ url: 'https://google.es/sorry/index' }))).toBe('recaptcha');
  });

  it.each([
    'https://ipv4.google.com/sorry/index',
    'https://ipv6.google.com/sorry/index',
    'https://consent.google.com/sorry/index',
    'https://www.google.co.uk/sorry/index?continue=x',
    'https://www.google.com.mx/sorry/index',
    'https://www.google.de/sorry/index',
  ])('subdominios reales de Google: %s', (url) => {
    expect(classifyChallenge(sig({ url }))).toBe('recaptcha');
  });

  it('el punto final del host no esconde el desafío', () => {
    expect(classifyChallenge(sig({ url: 'https://www.google.com./sorry/index' }))).toBe(
      'recaptcha',
    );
    expect(
      classifyChallenge(
        sig({ title: 'Just a moment...', frames: ['https://challenges.cloudflare.com./x'] }),
      ),
    ).toBe('cloudflare');
  });

  it.each([
    'https://blog.example/post?u=google.com/sorry/x',
    'https://evil.example/google.com/sorry/',
    'https://notgoogle.com/sorry/x',
    'https://www.google.com/sorrynot',
    'https://google.com.evil.example/sorry/x',
    'https://www.google.com.evil.example/sorry/x',
    'https://sites.google.com/sorry/index',
    'https://google.evil/sorry/x',
  ])('%s no lo es', (url) => {
    expect(classifyChallenge(sig({ url }))).toBeNull();
  });

  it('un iframe de recaptcha en un dominio parecido no cuenta como recaptcha', () => {
    const r = classifyChallenge(
      sig({ title: 'Just a moment...', frames: ['https://notgoogle.com/recaptcha/api2/anchor'] }),
    );
    expect(r).toBe('verify_human');
  });

  it('el recaptcha de verdad con título de desafío sí', () => {
    expect(
      classifyChallenge(
        sig({
          title: 'Just a moment...',
          frames: ['https://www.google.com/recaptcha/api2/anchor'],
        }),
      ),
    ).toBe('recaptcha');
    expect(
      classifyChallenge(
        sig({ title: 'Just a moment...', frames: ['https://www.recaptcha.net/recaptcha/x'] }),
      ),
    ).toBe('recaptcha');
  });

  it('hcaptcha y cloudflare por host; un dominio que solo los contiene no vale', () => {
    expect(
      classifyChallenge(
        sig({ title: 'Just a moment...', frames: ['https://newassets.hcaptcha.com/x'] }),
      ),
    ).toBe('hcaptcha');
    expect(
      classifyChallenge(sig({ title: 'Just a moment...', frames: ['https://nothcaptcha.com/x'] })),
    ).toBe('verify_human');
    expect(
      classifyChallenge(
        sig({ title: 'Just a moment...', frames: ['https://challenges.cloudflare.com/x'] }),
      ),
    ).toBe('cloudflare');
    expect(
      classifyChallenge(
        sig({
          title: 'Just a moment...',
          frames: ['https://challenges.cloudflare.com.evil.example/x'],
        }),
      ),
    ).toBe('verify_human');
  });

  it('un widget en un formulario sin pinta de desafío no bloquea', () => {
    expect(
      classifyChallenge(
        sig({
          title: 'Contacto',
          text: 'Escríbenos',
          frames: ['https://www.google.com/recaptcha/api2/anchor'],
        }),
      ),
    ).toBeNull();
  });

  it('el título con espacio duro (nbsp) sigue siendo un desafío', () => {
    expect(classifyChallenge(sig({ title: 'Just\u00a0a moment...' }))).toBe('verify_human');
  });
});
