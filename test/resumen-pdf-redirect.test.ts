import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadPdf } from '../src/media/download.js';
import { getPdfText } from '../src/media/resumen-pdf.js';
import { createResumenPdfTool } from '../src/tools/resumen-pdf.js';

const PDF = Buffer.from(`%PDF-1.4\n${'x'.repeat(100)}`);
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });
const pdfRes = () =>
  new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } });

function chain(seen: string[]): typeof fetch {
  return (async (input: string | URL | Request) => {
    const u = String(input);
    seen.push(u);
    if (u.startsWith('https://1.1.1.1/start')) return redirect('https://8.8.8.8/actual.pdf');
    return pdfRes();
  }) as typeof fetch;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('downloadPdf con lista de hosts', () => {
  it('sin lista, la redirección pública sigue funcionando', async () => {
    const seen: string[] = [];
    const r = await downloadPdf('https://1.1.1.1/start.pdf', chain(seen), { curlFetch: null });
    expect(r.ok).toBe(true);
    expect(seen).toEqual(['https://1.1.1.1/start.pdf', 'https://8.8.8.8/actual.pdf']);
  });

  it('una redirección a un host pública pero fuera de la lista se bloquea sin pedirla', async () => {
    const seen: string[] = [];
    const r = await downloadPdf('https://1.1.1.1/start.pdf', chain(seen), {
      curlFetch: null,
      allowHost: (h) => h === '1.1.1.1',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('no permitida');
    expect(seen).toEqual(['https://1.1.1.1/start.pdf']);
  });

  it('si la lista incluye ambos hosts, pasa', async () => {
    const r = await downloadPdf('https://1.1.1.1/start.pdf', chain([]), {
      curlFetch: null,
      allowHost: (h) => h === '1.1.1.1' || h === '8.8.8.8',
    });
    expect(r.ok).toBe(true);
  });

  it('el reintento con curl-impersonate también respeta la lista en cada salto', async () => {
    const seen: string[] = [];
    const wall = (async () => new Response('blocked', { status: 403 })) as typeof fetch;
    const r = await downloadPdf('https://1.1.1.1/start.pdf', wall, {
      curlFetch: chain(seen),
      allowHost: (h) => h === '1.1.1.1',
    });
    expect(r.ok).toBe(false);
    expect(seen).toEqual(['https://1.1.1.1/start.pdf']);
  });

  it('el host inicial también se comprueba', async () => {
    const seen: string[] = [];
    const r = await downloadPdf('https://1.1.1.1/start.pdf', chain(seen), {
      curlFetch: null,
      allowHost: () => false,
    });
    expect(r.ok).toBe(false);
    expect(seen).toEqual([]);
  });
});

describe('resumen_pdf y PA_FETCH_ALLOWED_HOSTS en redirecciones', () => {
  it('getPdfText pasa allowHost al descargador', async () => {
    const download = vi.fn(async () => ({ ok: false as const, reason: 'x' }));
    const allowHost = () => true;
    await getPdfText('https://e.example/a.pdf', { download, allowHost });
    expect(download).toHaveBeenCalledWith('https://e.example/a.pdf', fetch, { allowHost });
  });

  it('la tool entrega la lista al descargador: un host fuera de ella no se alcanza', async () => {
    vi.stubEnv('PA_FETCH_ALLOWED_HOSTS', '1.1.1.1');
    const seen: string[] = [];
    const tool = createResumenPdfTool({
      allowUrl: async () => true,
      download: ((url: string, _f: typeof fetch, o: { allowHost?: (h: string) => boolean }) =>
        downloadPdf(url, chain(seen), { curlFetch: null, allowHost: o.allowHost })) as never,
      extract: async () => 'texto '.repeat(100),
    });
    const r = await tool.execute(
      '1',
      { url: 'https://1.1.1.1/start.pdf' },
      undefined as never,
      undefined as never,
    );
    expect(JSON.stringify(r)).toContain('No pude resumir el PDF');
    expect(seen).toEqual(['https://1.1.1.1/start.pdf']);
  });
});
