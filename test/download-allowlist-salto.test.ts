import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  downloadAudio,
  downloadFromLink,
  downloadVideo,
  guardWithAllowHost,
} from '../src/media/download.js';

const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

function chain(seen: string[]): typeof fetch {
  return (async (input: string | URL | Request) => {
    const u = String(input);
    seen.push(u);
    if (u.startsWith('https://1.1.1.1/start')) return redirect('https://8.8.8.8/actual');
    return new Response('ok', { status: 200 });
  }) as typeof fetch;
}
const only = (host: string) => (h: string) => h === host;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('descargas y PA_FETCH_ALLOWED_HOSTS por salto', () => {
  for (const [name, fn] of [
    ['downloadVideo', downloadVideo],
    ['downloadAudio', downloadAudio],
  ] as const) {
    it(`${name}: una redirección fuera de la lista se corta sin pedir ese host`, async () => {
      const seen: string[] = [];
      const r = await fn('https://1.1.1.1/start', 'yt-dlp-no-existe', {
        fetchImpl: chain(seen),
        allowHost: only('1.1.1.1'),
      });
      expect(r.ok).toBe(false);
      expect(seen).toEqual(['https://1.1.1.1/start']);
    });

    it(`${name}: el host inicial fuera de la lista ni se pide`, async () => {
      const seen: string[] = [];
      const r = await fn('https://1.1.1.1/start', 'yt-dlp-no-existe', {
        fetchImpl: chain(seen),
        allowHost: () => false,
      });
      expect(r.ok).toBe(false);
      expect(seen).toEqual([]);
    });
  }

  it('guardWithAllowHost: sin lista deja la puerta tal cual; con lista exige las dos', async () => {
    const pass = async () => true;
    const deny = async () => false;
    expect(guardWithAllowHost(pass, undefined)).toBe(pass);
    expect(guardWithAllowHost(undefined, undefined)).toBeUndefined();
    expect(await guardWithAllowHost(deny, () => true)?.('https://a.example/x')).toBe(false);
    expect(await guardWithAllowHost(pass, () => false)?.('https://a.example/x')).toBe(false);
    expect(await guardWithAllowHost(pass, () => true)?.('https://a.example/x')).toBe(true);
    expect(await guardWithAllowHost(pass, () => true)?.('no es url')).toBe(false);
  });

  it('downloadFromLink lee PA_FETCH_ALLOWED_HOSTS: video, audio y pdf', async () => {
    vi.stubEnv('PA_FETCH_ALLOWED_HOSTS', '1.1.1.1');
    for (const [kind, url] of [
      ['video', 'https://1.1.1.1/start'],
      ['audio', 'https://1.1.1.1/start'],
      ['pdf', 'https://1.1.1.1/start.pdf'],
      ['auto', 'https://1.1.1.1/start.pdf'],
    ] as const) {
      const seen: string[] = [];
      vi.stubGlobal('fetch', chain(seen));
      const r = await downloadFromLink(url, kind, { ytdlp: 'yt-dlp-no-existe' });
      expect(r.ok, kind).toBe(false);
      expect(seen, kind).toEqual([url]);
    }
  });

  it('un host fuera de la lista en el enlace inicial no hace ninguna petición', async () => {
    vi.stubEnv('PA_FETCH_ALLOWED_HOSTS', 'example.com');
    const seen: string[] = [];
    vi.stubGlobal('fetch', chain(seen));
    const r = await downloadFromLink('https://8.8.8.8/a.pdf', 'pdf');
    expect(r.ok).toBe(false);
    expect(seen).toEqual([]);
  });
});
