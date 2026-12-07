import { describe, expect, it } from 'vitest';
import {
  fetchGerarAiResumen,
  type GerarAiResumenFetch,
  geraraiResumenConfigFromEnv,
  mockGerarAiResumen,
  parseGerarAiResumenBody,
  parseGerarAiResumenItem,
} from '../src/alerts/gerarai-resumen.js';
import { signLinkProof } from '../src/alerts/link-gerarai.js';
import { buildBriefing } from '../src/briefing.js';

const SECRET = 's'.repeat(40);
const BASE = 'https://gerar.example.com';

function okFetch(
  body: unknown,
  status = 200,
  calls: Array<{ url: string; init: Parameters<GerarAiResumenFetch>[1] }> = [],
): GerarAiResumenFetch {
  return async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
}

describe('config del puente GerarAI (PA_GERARAI_*)', () => {
  it('apagado por defecto: sin variable o con un valor que no se entiende', () => {
    expect(geraraiResumenConfigFromEnv({})).toBeNull();
    expect(geraraiResumenConfigFromEnv({ PA_GERARAI_RESUMEN: '0' })).toBeNull();
    expect(geraraiResumenConfigFromEnv({ PA_GERARAI_RESUMEN: 'quizas' })).toBeNull();
    expect(geraraiResumenConfigFromEnv({ PA_GERARAI_RESUMEN: '' })).toBeNull();
  });

  it('1/sí/on lo enciende con la URL normalizada', () => {
    for (const v of ['1', 'si', 'sí', 'on', 'true']) {
      expect(
        geraraiResumenConfigFromEnv({ PA_GERARAI_RESUMEN: v, PA_GERARAI_URL: `${BASE}/` }),
      ).toEqual({ mode: 'on', baseUrl: BASE });
    }
  });

  it('mock no necesita URL y on con URL inválida deja baseUrl en null', () => {
    expect(geraraiResumenConfigFromEnv({ PA_GERARAI_RESUMEN: 'mock' })).toEqual({
      mode: 'mock',
      baseUrl: null,
    });
    expect(
      geraraiResumenConfigFromEnv({
        PA_GERARAI_RESUMEN: '1',
        PA_GERARAI_URL: 'http://a.example.com',
      }),
    ).toEqual({ mode: 'on', baseUrl: null });
  });
});

describe('cliente GerarAI (solo lectura)', () => {
  it('pide GET al endpoint con la firma HMAC (misma que /link, cuerpo vacío)', async () => {
    const calls: Array<{ url: string; init: Parameters<GerarAiResumenFetch>[1] }> = [];
    const items = await fetchGerarAiResumen({
      baseUrl: BASE,
      secret: SECRET,
      fetch: okFetch({ version: 1, items: [{ title: 'Tesis X', kind: 'novedad' }] }, 200, calls),
      nowMs: () => 1_700_000_000_000,
    });
    expect(items).toEqual([{ title: 'Tesis X', kind: 'novedad' }]);
    expect(calls).toHaveLength(1);
    const c = calls[0];
    if (!c) throw new Error('sin llamada');
    expect(c.url).toBe(`${BASE}/api/asistenta/resumen`);
    expect(c.init.method).toBe('GET');
    expect(c.init.redirect).toBe('error');
    expect(c.init.headers.accept).toBe('application/json');
    expect(c.init.headers['x-asistenta-timestamp']).toBe('1700000000');
    expect(c.init.headers['x-asistenta-signature']).toBe(signLinkProof(SECRET, '1700000000', ''));
    expect('body' in c.init).toBe(false);
  });

  it('nunca lanza: GerarAI caído, HTTP no-2xx o JSON raro devuelven []', async () => {
    const warns: string[] = [];
    const warn = (msg: string) => {
      warns.push(msg);
    };
    const cases: Array<Parameters<typeof fetchGerarAiResumen>[0]> = [
      {
        baseUrl: BASE,
        secret: SECRET,
        fetch: async () => {
          throw new Error('ECONNREFUSED');
        },
        warn,
      },
      { baseUrl: BASE, secret: SECRET, fetch: okFetch({ error: 'caído' }, 500), warn },
      { baseUrl: BASE, secret: SECRET, fetch: okFetch({ error: 'no existe' }, 404), warn },
      {
        baseUrl: BASE,
        secret: SECRET,
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => {
            throw new Error('mal json');
          },
        }),
        warn,
      },
      { baseUrl: BASE, secret: SECRET, fetch: okFetch('no es un objeto'), warn },
      { baseUrl: BASE, secret: SECRET, fetch: okFetch({ version: 1 }), warn },
    ];
    for (const input of cases) {
      await expect(fetchGerarAiResumen(input)).resolves.toEqual([]);
    }
    expect(warns.length).toBeGreaterThan(0);
    // El secreto no sale en ningún aviso ni se envía a terceros.
    expect(warns.join(' ')).not.toContain(SECRET);
  });

  it('fail-closed sin URL válida o con secreto corto, sin llamar a la red', async () => {
    const calls: Array<unknown> = [];
    const fetch: GerarAiResumenFetch = async () => {
      calls.push(1);
      return { ok: true, status: 200, json: async () => ({ items: [] }) };
    };
    for (const input of [
      { baseUrl: 'http://a.example.com', secret: SECRET, fetch },
      { baseUrl: BASE, secret: 'x'.repeat(31), fetch },
      { baseUrl: BASE, secret: '', fetch },
    ]) {
      await expect(fetchGerarAiResumen(input)).resolves.toEqual([]);
    }
    expect(calls).toHaveLength(0);
  });

  it('un GerarAI colgado se corta por timeout y devuelve []', async () => {
    const hanging: GerarAiResumenFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener(
          'abort',
          () => reject(new DOMException('aborted', 'AbortError')),
          { once: true },
        );
      });
    await expect(
      fetchGerarAiResumen({ baseUrl: BASE, secret: SECRET, fetch: hanging, timeoutMs: 10 }),
    ).resolves.toEqual([]);
  });

  it('el parseo es defensivo: como mucho 5, sin título no vale, kind raro es novedad', () => {
    expect(
      parseGerarAiResumenBody({
        version: 1,
        items: [
          {
            title: '  Tesis A  ',
            kind: 'alerta',
            note: 'ojo',
            ticker: 'ACME',
            url: 'https://g.example/t/1',
          },
          { title: 'Tesis B', kind: 'otra cosa' },
          { title: '' },
          { note: 'sin título' },
          'ni siquiera un objeto',
          { title: 'Tesis C', url: 'javascript:alert(1)' },
          { title: 'Tesis D' },
          { title: 'Tesis E' },
          { title: 'Tesis F' },
          { title: 'Tesis G de más' },
        ],
      }),
    ).toEqual([
      {
        title: 'Tesis A',
        kind: 'alerta',
        note: 'ojo',
        ticker: 'ACME',
        url: 'https://g.example/t/1',
      },
      { title: 'Tesis B', kind: 'novedad' },
      { title: 'Tesis C', kind: 'novedad' },
      { title: 'Tesis D', kind: 'novedad' },
      { title: 'Tesis E', kind: 'novedad' },
    ]);
    expect(parseGerarAiResumenItem(null)).toBeNull();
    expect(parseGerarAiResumenItem({ title: '  ' })).toBeNull();
  });

  it('el mock son datos de ejemplo marcados como demo, nunca reales', () => {
    const items = mockGerarAiResumen();
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.demo).toBe(true);
      expect(item.title.length).toBeGreaterThan(0);
    }
  });
});

describe('sección GerarAI en el briefing', () => {
  const input = (over: Record<string, unknown> = {}) => ({
    greeting: 'Buenos días',
    today: new Date(2026, 9, 30, 8, 0, 0, 0),
    routines: [],
    followups: [],
    reminders: [],
    agenda: [],
    ...over,
  });

  it('sale al final, tras Precios; la alerta con ⚠️ y la demo marcada', () => {
    const text = buildBriefing(
      input({
        watches: [{ label: 'Libro', lastCents: 100, targetCents: 200 }],
        gerarai: [
          { title: 'Tesis X', kind: 'alerta', note: 'ha saltado el aviso' },
          { title: 'Tesis Y', kind: 'novedad' },
          { title: 'Tesis de ejemplo', kind: 'novedad', demo: true },
        ],
      }),
    );
    expect(text).toContain(
      '\nGerarAI\n- ⚠️ Tesis X: ha saltado el aviso\n- Tesis Y\n- [demo] Tesis de ejemplo',
    );
    expect(text.indexOf('\nPrecios\n')).toBeLessThan(text.indexOf('\nGerarAI\n'));
  });

  it('sin tesis no hay sección ni huecos', () => {
    const text = buildBriefing(input({ gerarai: [] }));
    expect(text).not.toContain('GerarAI');
    const text2 = buildBriefing(input({}));
    expect(text2).not.toContain('GerarAI');
  });
});
