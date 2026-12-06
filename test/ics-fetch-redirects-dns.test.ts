import { describe, expect, it } from 'vitest';
import { fetchIcsText } from '../src/agenda/ics-fetch.js';

const ICS = 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n';
const PUBLICA = async () => ['93.184.216.34'];

type Res = {
  ok: boolean;
  status: number;
  headers: { get(n: string): string | null };
  text(): Promise<string>;
};
const ok = (): Res => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  text: async () => ICS,
});
const redirect = (to: string | null, status = 302): Res => ({
  ok: false,
  status,
  headers: { get: (n) => (n.toLowerCase() === 'location' ? to : null) },
  text: async () => '',
});

/** fetch falso que sirve respuestas por URL y apunta qué pidió. */
function fake(routes: Record<string, Res>) {
  const pedidas: string[] = [];
  const modos: string[] = [];
  const fetchImpl = async (url: string, init: { redirect: string }) => {
    pedidas.push(url);
    modos.push(init.redirect);
    const r = routes[url];
    if (!r) throw new Error(`ruta inesperada ${url}`);
    return r;
  };
  return { fetchImpl, pedidas, modos };
}

describe('fetchIcsText: redirecciones y DNS', () => {
  it('sigue un salto a otro host público, pidiendo siempre redirect manual', async () => {
    const f = fake({
      'https://a.example/x.ics': redirect('https://b.example/y.ics'),
      'https://b.example/y.ics': ok(),
    });
    await expect(fetchIcsText('https://a.example/x.ics', { ...f, resolve: PUBLICA })).resolves.toBe(
      ICS,
    );
    expect(f.pedidas).toEqual(['https://a.example/x.ics', 'https://b.example/y.ics']);
    expect(f.modos).toEqual(['manual', 'manual']);
  });

  it('resuelve una Location relativa contra la URL actual', async () => {
    const f = fake({
      'https://a.example/dir/x.ics': redirect('/otra/y.ics', 301),
      'https://a.example/otra/y.ics': ok(),
    });
    await expect(
      fetchIcsText('https://a.example/dir/x.ics', { ...f, resolve: PUBLICA }),
    ).resolves.toBe(ICS);
  });

  it.each([
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1:8080/',
    'http://[::1]/',
    'http://10.0.0.5/cal.ics',
  ])('un 302 hacia %s se corta sin pedirlo', async (destino) => {
    const f = fake({ 'https://a.example/x.ics': redirect(destino) });
    await expect(
      fetchIcsText('https://a.example/x.ics', { ...f, resolve: PUBLICA }),
    ).rejects.toThrow('no es una dirección pública');
    expect(f.pedidas).toEqual(['https://a.example/x.ics']);
  });

  it('un salto a un nombre que resuelve a IP privada se corta (DNS)', async () => {
    const f = fake({
      'https://a.example/x.ics': redirect('https://interno.example/y.ics'),
      'https://interno.example/y.ics': ok(),
    });
    const resolve = async (h: string) =>
      h === 'interno.example' ? ['10.1.2.3'] : ['93.184.216.34'];
    await expect(fetchIcsText('https://a.example/x.ics', { ...f, resolve })).rejects.toThrow(
      'no es una dirección pública',
    );
    expect(f.pedidas).toEqual(['https://a.example/x.ics']);
  });

  it('la URL inicial que resuelve a una IP privada no se pide', async () => {
    const f = fake({ 'https://a.example/x.ics': ok() });
    await expect(
      fetchIcsText('https://a.example/x.ics', { ...f, resolve: async () => ['192.168.1.9'] }),
    ).rejects.toThrow('no es una dirección pública');
    expect(f.pedidas).toEqual([]);
  });

  it('un nombre que no resuelve falla cerrado', async () => {
    const f = fake({ 'https://a.example/x.ics': ok() });
    await expect(
      fetchIcsText('https://a.example/x.ics', {
        ...f,
        resolve: async () => {
          throw new Error('ENOTFOUND');
        },
      }),
    ).rejects.toThrow('no es una dirección pública');
    expect(f.pedidas).toEqual([]);
  });

  it('corta un bucle de redirecciones tras 5 saltos', async () => {
    const f = fake({ 'https://a.example/x.ics': redirect('https://a.example/x.ics') });
    await expect(
      fetchIcsText('https://a.example/x.ics', { ...f, resolve: PUBLICA }),
    ).rejects.toThrow('redirige demasiadas veces');
    expect(f.pedidas).toHaveLength(6);
  });

  it('una redirección sin Location da un error claro', async () => {
    const f = fake({ 'https://a.example/x.ics': redirect(null) });
    await expect(
      fetchIcsText('https://a.example/x.ics', { ...f, resolve: PUBLICA }),
    ).rejects.toThrow('respondido 302 sin destino');
  });

  it('un 404 sigue dando el error de siempre', async () => {
    const f = fake({
      'https://a.example/x.ics': {
        ok: false,
        status: 404,
        headers: { get: () => null },
        text: async () => '',
      },
    });
    await expect(
      fetchIcsText('https://a.example/x.ics', { ...f, resolve: PUBLICA }),
    ).rejects.toThrow('ha respondido 404');
  });

  it.each([301, 302, 303, 307, 308])('sigue una redirección %i', async (status) => {
    const f = fake({
      'https://a.example/x.ics': redirect('https://b.example/y.ics', status),
      'https://b.example/y.ics': ok(),
    });
    await expect(fetchIcsText('https://a.example/x.ics', { ...f, resolve: PUBLICA })).resolves.toBe(
      ICS,
    );
    expect(f.pedidas).toHaveLength(2);
  });

  it.each([303, 307, 308])('un %i hacia la red local también se corta', async (status) => {
    const f = fake({ 'https://a.example/x.ics': redirect('http://127.0.0.1/x.ics', status) });
    await expect(
      fetchIcsText('https://a.example/x.ics', { ...f, resolve: PUBLICA }),
    ).rejects.toThrow();
    expect(f.pedidas).toEqual(['https://a.example/x.ics']);
  });

  it('una Location relativa en el segundo salto se resuelve contra el salto actual, no contra la URL inicial', async () => {
    const f = fake({
      'https://a.example/uno/x.ics': redirect('https://b.example/dos/y.ics'),
      'https://b.example/dos/y.ics': redirect('z.ics', 307),
      'https://b.example/dos/z.ics': ok(),
    });
    await expect(
      fetchIcsText('https://a.example/uno/x.ics', { ...f, resolve: PUBLICA }),
    ).resolves.toBe(ICS);
    expect(f.pedidas).toEqual([
      'https://a.example/uno/x.ics',
      'https://b.example/dos/y.ics',
      'https://b.example/dos/z.ics',
    ]);
  });
});
