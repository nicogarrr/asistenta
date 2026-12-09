import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signLinkProof } from '../src/alerts/link-gerarai.js';
import {
  fetchGerarAiAlertas,
  fetchGerarAiCartera,
  fetchGerarAiTesis,
  GERARAI_ALERTAS_PATH,
  GERARAI_CARTERA_PATH,
  GERARAI_MAX_ALERTAS,
  GERARAI_MAX_TESIS,
  GERARAI_TESIS_PATH,
  type GerarAiFetch,
  geraraiClientConfig,
  parseGerarAiAlertasBody,
  parseGerarAiCarteraBody,
  parseGerarAiTesisBody,
} from '../src/gerarai/client.js';

const SECRET = 's'.repeat(40);
const BASE = 'https://gerar.example.com';
const NOW = 1_700_000_000_000;

function stubFetch(
  body: unknown,
  status = 200,
  opts: { throws?: boolean; badJson?: boolean } = {},
) {
  const calls: Array<{ url: string; init: Parameters<GerarAiFetch>[1] }> = [];
  const f: GerarAiFetch = async (url, init) => {
    calls.push({ url, init });
    if (opts.throws) throw new Error('red caída');
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (opts.badJson) throw new Error('no json');
        return body;
      },
    };
  };
  return { calls, fetch: f };
}

const input = (fetch: GerarAiFetch) => ({
  config: { baseUrl: BASE, secret: SECRET },
  fetch,
  nowMs: () => NOW,
});

describe('cliente GerarAI: configuración', () => {
  it('acepta URL HTTPS y secreto de 32+', () => {
    expect(geraraiClientConfig('https://gerar.example.com/', SECRET)).toEqual({
      baseUrl: 'https://gerar.example.com',
      secret: SECRET,
    });
  });

  it('rechaza sin URL, con HTTP no local o con secreto corto', () => {
    expect(geraraiClientConfig(undefined, SECRET)).toBeNull();
    expect(geraraiClientConfig('http://gerar.example.com', SECRET)).toBeNull();
    expect(geraraiClientConfig(BASE, 'corto')).toBeNull();
    expect(geraraiClientConfig(BASE, undefined)).toBeNull();
  });
});

describe('cliente GerarAI: firma y transporte', () => {
  it('firma GET con la misma HMAC de /link y cuerpo vacío', async () => {
    const { calls, fetch } = stubFetch({ version: 1, tesis: [] });
    const res = await fetchGerarAiTesis(input(fetch));
    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}${GERARAI_TESIS_PATH}`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.redirect).toBe('error');
    expect(calls[0]?.init.headers['x-asistenta-timestamp']).toBe('1700000000');
    expect(calls[0]?.init.headers['x-asistenta-signature']).toBe(
      signLinkProof(SECRET, '1700000000', ''),
    );
    expect(calls[0]?.init.headers['x-asistenta-signature']).toBe(
      createHmac('sha256', SECRET).update('1700000000.').digest('hex'),
    );
  });

  it('cada recurso va a su endpoint', async () => {
    const { calls, fetch } = stubFetch({ version: 1, posiciones: [] });
    await fetchGerarAiCartera(input(fetch));
    expect(calls[0]?.url).toBe(`${BASE}${GERARAI_CARTERA_PATH}`);
    const a = stubFetch({ version: 1, alertas: [] });
    await fetchGerarAiAlertas(input(a.fetch));
    expect(a.calls[0]?.url).toBe(`${BASE}${GERARAI_ALERTAS_PATH}`);
  });

  it('distingue 404 (endpoint inexistente) de 401 y de red caída', async () => {
    const noEndpoint = stubFetch({}, 404);
    expect(await fetchGerarAiTesis(input(noEndpoint.fetch))).toEqual({
      ok: false,
      error: 'sin-endpoint',
    });
    const noAuth = stubFetch({}, 401);
    expect(await fetchGerarAiTesis(input(noAuth.fetch))).toEqual({
      ok: false,
      error: 'no-autorizado',
    });
    const down = stubFetch({}, 200, { throws: true });
    expect(await fetchGerarAiTesis(input(down.fetch))).toEqual({ ok: false, error: 'no-llega' });
    const server = stubFetch({}, 500);
    expect(await fetchGerarAiTesis(input(server.fetch))).toEqual({
      ok: false,
      error: 'error-servidor',
    });
    const badJson = stubFetch({}, 200, { badJson: true });
    expect(await fetchGerarAiTesis(input(badJson.fetch))).toEqual({
      ok: false,
      error: 'respuesta-rara',
    });
  });
});

describe('cliente GerarAI: parsers', () => {
  it('tesis válida con alias en inglés y ticker en mayúsculas', () => {
    const out = parseGerarAiTesisBody({
      version: 1,
      tesis: [
        {
          id: 't1',
          title: 'Comprar SAN',
          ticker: 'san',
          status: 'publicada',
          summary: 'Barata por libros.',
          url: 'https://gerar.example.com/t/t1',
          updated_at: '2026-12-01',
        },
      ],
    });
    expect(out).toEqual([
      {
        id: 't1',
        titulo: 'Comprar SAN',
        ticker: 'SAN',
        estado: 'publicada',
        resumen: 'Barata por libros.',
        url: 'https://gerar.example.com/t/t1',
        actualizadaEn: '2026-12-01',
      },
    ]);
  });

  it('descarta tesis sin id o sin título y corta en el tope', () => {
    const many = Array.from({ length: GERARAI_MAX_TESIS + 5 }, (_, i) => ({
      id: `t${i}`,
      titulo: `Tesis ${i}`,
    }));
    const out = parseGerarAiTesisBody({
      tesis: [{ titulo: 'sin id' }, { id: 'x' }, ...many],
    });
    expect(out).toHaveLength(GERARAI_MAX_TESIS);
    expect(out[0]?.id).toBe('t0');
  });

  it('cartera: posiciones válidas, números no finitos fuera, total aparte', () => {
    const out = parseGerarAiCarteraBody({
      version: 1,
      valor_total_eur: 12345.67,
      posiciones: [
        { ticker: 'san', nombre: 'Banco Santander', cantidad: 100, valor_eur: 500, peso_pct: 4.1 },
        { ticker: 'sin-nada-más' },
        { nombre: 'sin ticker' },
        { ticker: 'MAL', valor_eur: Number.NaN },
        { ticker: 'INF', valor_eur: Number.POSITIVE_INFINITY },
      ],
    });
    expect(out.valorTotalEur).toBe(12345.67);
    expect(out.posiciones.map((p) => p.ticker)).toEqual(['SAN', 'SIN-NADA-MÁS', 'MAL', 'INF']);
    expect(out.posiciones[0]).toEqual({
      ticker: 'SAN',
      nombre: 'Banco Santander',
      cantidad: 100,
      valorEur: 500,
      pesoPct: 4.1,
    });
    expect(out.posiciones[2]).toEqual({ ticker: 'MAL' });
  });

  it('cartera sin posiciones es cartera vacía, no error', () => {
    expect(parseGerarAiCarteraBody({ version: 1 })).toEqual({ posiciones: [] });
    expect(parseGerarAiCarteraBody(null)).toEqual({ posiciones: [] });
    expect(parseGerarAiCarteraBody({ posiciones: 'no es lista' })).toEqual({ posiciones: [] });
  });

  it('alertas: severidad desconocida es info, y corta en el tope', () => {
    const out = parseGerarAiAlertasBody({
      alertas: [
        { id: 'a1', titulo: 'Caída', severidad: 'critical', texto: 'detalle' },
        { id: 'a2', titulo: 'Rara', severidad: 'urgentísima' },
        ...Array.from({ length: GERARAI_MAX_ALERTAS }, (_, i) => ({
          id: `a${i + 10}`,
          titulo: `Alerta ${i}`,
        })),
      ],
    });
    expect(out).toHaveLength(GERARAI_MAX_ALERTAS);
    expect(out[0]).toEqual({ id: 'a1', titulo: 'Caída', severidad: 'critical', texto: 'detalle' });
    expect(out[1]?.severidad).toBe('info');
  });

  it('descarta URL que no sea http(s) sin tirar la alerta', () => {
    const out = parseGerarAiAlertasBody({
      alertas: [{ id: 'a1', titulo: 'T', url: 'javascript:alert(1)' }],
    });
    expect(out).toEqual([{ id: 'a1', titulo: 'T', severidad: 'info' }]);
  });
});
