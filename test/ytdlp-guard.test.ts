import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type GuardProxy, startGuardProxy } from '../src/browser/guard-proxy.js';
import { downloadAudio, downloadVideo } from '../src/media/download.js';
import { getVideoText } from '../src/media/resumen-video.js';
import { fetchYoutubeTranscript } from '../src/media/transcript.js';
import { closeYtdlpGuard, ytdlpProxyArgs } from '../src/media/ytdlp-guard.js';

// Pentest vector 19: yt-dlp seguia manifiestos y redirecciones hacia la red interna.
// Aqui se usa el yt-dlp real contra un "sitio publico" simulado (el proxy cree que
// media.example.com es una IP publica y lo conecta al fixture local con el gancho `dial`).
const YTDLP = process.env.ASISTENTA_YTDLP || 'yt-dlp';
let haveYtdlp = true;
try {
  await new Promise<void>((ok, fail) =>
    execFile(YTDLP, ['--version'], (e) => (e ? fail(e) : ok())),
  );
} catch {
  haveYtdlp = false;
}
const d = describe.skipIf(!haveYtdlp);

function ytdlp(url: string, proxy: string): Promise<{ code: number; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'pa-ytg-'));
  return new Promise((ok) => {
    execFile(
      YTDLP,
      [
        '--no-warnings',
        '--no-progress',
        '--socket-timeout',
        '8',
        '--proxy',
        proxy,
        '-o',
        join(dir, 'o.%(ext)s'),
        '--',
        url,
      ],
      { timeout: 60_000 },
      (err, stdout, stderr) => {
        rmSync(dir, { recursive: true, force: true });
        ok({ code: err ? 1 : 0, out: `${stdout}${stderr}` });
      },
    );
  });
}

d('yt-dlp por el proxy guardian (vector 19)', () => {
  let publico: Server;
  let interno: Server;
  let proxy: GuardProxy;
  let pubPort = 0;
  let intPort = 0;
  const hitsPublico: string[] = [];
  const hitsInterno: string[] = [];

  beforeAll(async () => {
    interno = createServer((req, res) => {
      hitsInterno.push(req.url ?? '');
      res.end('SECRETO-INTERNO');
    });
    await new Promise<void>((r) => interno.listen(0, '127.0.0.1', r));
    intPort = (interno.address() as AddressInfo).port;
    publico = createServer((req, res) => {
      hitsPublico.push(req.url ?? '');
      const u = req.url ?? '';
      if (u === '/hls-interno.m3u8') {
        res.setHeader('content-type', 'application/vnd.apple.mpegurl');
        res.end(
          `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nhttp://127.0.0.1:${intPort}/seg.ts\n#EXT-X-ENDLIST\n`,
        );
      } else if (u === '/hls-publico.m3u8') {
        res.setHeader('content-type', 'application/vnd.apple.mpegurl');
        res.end(
          `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nhttp://media.example.com:${pubPort}/seg.ts\n#EXT-X-ENDLIST\n`,
        );
      } else if (u === '/redir.mp4') {
        res.writeHead(302, { location: `http://127.0.0.1:${intPort}/video.mp4` }).end();
      } else if (u === '/seg.ts') {
        res.end(Buffer.alloc(1500, 0x47));
      } else res.writeHead(404).end();
    });
    await new Promise<void>((r) => publico.listen(0, '127.0.0.1', r));
    pubPort = (publico.address() as AddressInfo).port;
    proxy = await startGuardProxy({
      resolve: async (h) => (h === 'media.example.com' ? ['93.184.216.34'] : ['127.0.0.1']),
      dial: (_ip, port) => connect(port, '127.0.0.1'),
    });
  });
  afterAll(async () => {
    await proxy.close();
    publico.close();
    interno.close();
    await closeYtdlpGuard();
  });

  it('control: un manifiesto cuyo segmento es publico SI se descarga por el proxy (no es vacuo)', async () => {
    hitsPublico.length = 0;
    await ytdlp(`http://media.example.com:${pubPort}/hls-publico.m3u8`, proxy.url);
    expect(hitsPublico).toContain('/hls-publico.m3u8');
    expect(hitsPublico).toContain('/seg.ts');
  }, 70_000);

  it('un manifiesto publico que apunta a 127.0.0.1 NO llega al servicio interno', async () => {
    hitsInterno.length = 0;
    const r = await ytdlp(`http://media.example.com:${pubPort}/hls-interno.m3u8`, proxy.url);
    expect(hitsInterno).toEqual([]);
    expect(r.out).not.toContain('SECRETO-INTERNO');
  }, 70_000);

  it('una redireccion publico -> 127.0.0.1 NO llega al servicio interno', async () => {
    hitsInterno.length = 0;
    await ytdlp(`http://media.example.com:${pubPort}/redir.mp4`, proxy.url);
    expect(hitsInterno).toEqual([]);
  }, 70_000);

  it('sin proxy (el comportamiento anterior) el mismo manifiesto SI llega adentro: el test detecta la brecha', async () => {
    hitsInterno.length = 0;
    const dir = mkdtempSync(join(tmpdir(), 'pa-ytg-'));
    await new Promise<void>((ok) =>
      execFile(
        YTDLP,
        [
          '--no-warnings',
          '--socket-timeout',
          '8',
          '-o',
          join(dir, 'o.%(ext)s'),
          '--',
          `http://127.0.0.1:${pubPort}/hls-interno.m3u8`,
        ],
        { timeout: 60_000 },
        () => ok(),
      ),
    );
    rmSync(dir, { recursive: true, force: true });
    expect(hitsInterno).toContain('/seg.ts');
  }, 70_000);

  it('el cableado: fetchYoutubeTranscript pasa --proxy a yt-dlp, y PA_YTDLP_GUARD_PROXY=0 lo quita', async () => {
    const vistos: string[][] = [];
    const runImpl = async (_f: string, args: string[]) => {
      vistos.push(args);
      return { stdout: '', stderr: '', code: 1 as const };
    };
    await fetchYoutubeTranscript('https://www.youtube.com/watch?v=dQw4w9WgXcQ', { runImpl });
    const i = vistos[0]?.indexOf('--proxy') ?? -1;
    expect(i).toBeGreaterThanOrEqual(0);
    expect(vistos[0]?.[i + 1]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await ytdlpProxyArgs({ PA_YTDLP_GUARD_PROXY: '0' })).toEqual([]);
  });

  it('el cableado: downloadVideo, downloadAudio y getVideoText pasan --proxy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-ytg-fake-'));
    try {
      const log = join(dir, 'args.txt');
      const fake = join(dir, 'fake-ytdlp.sh');
      writeFileSync(fake, `#!/bin/sh\necho "$@" >> ${log}\nexit 1\n`);
      chmodSync(fake, 0o755);
      const guard = async () => true;
      const fetchImpl = (async () => new Response('', { status: 200 })) as typeof fetch;
      const u = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
      await downloadVideo(u, fake, { guard, fetchImpl });
      await downloadAudio(u, fake, { guard, fetchImpl });
      const vistos: string[][] = [];
      await getVideoText(u, {
        ytdlp: fake,
        runImpl: (async (_f: string, a: string[]) => {
          vistos.push(a);
          return { stdout: '', stderr: '', code: 1 };
        }) as never,
      });
      const lineas = readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter((l) => !l.includes('--list-impersonate-targets'));
      const conProxy = lineas.filter((l) => /--proxy http:\/\/127\.0\.0\.1:\d+/.test(l));
      expect(lineas.length).toBeGreaterThanOrEqual(2);
      expect(conProxy.length).toBe(lineas.length);
      expect(vistos[0]).toContain('--proxy');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
