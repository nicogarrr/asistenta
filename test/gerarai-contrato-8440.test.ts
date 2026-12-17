/**
 * Contrato extremo a extremo Asistenta ↔ GerarAI (#8440), con mock.
 *
 * El mock reproduce la semántica que GerarAI expone en su main tras
 * ASISTENTA_LECTURA_ENABLED (apagado por defecto): firma v2 método+ruta
 * HMAC-SHA256(secreto, `${timestamp}.GET.${ruta}.`), ventana ±120 s, secreto
 * de lectura para tesis/cartera/alertas y secreto de resumen propio para
 * /resumen, 404 con el flag apagado, 503 sin secreto en GerarAI, 401 firma
 * mala o caducada, 403 sin chat vinculado confirmado. Los payloads son las
 * formas reales de #8440 (tesis publicadas, cartera sin total si falta un
 * valor en EUR, alertas con severidad, resumen con items).
 *
 * Nada de red ni secretos reales: todo es fixture local.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fetchGerarAiResumen } from '../src/alerts/gerarai-resumen.js';
import { geraraiLecturaV2Enabled, signGerarAiReadProof } from '../src/alerts/link-gerarai.js';
import {
  fetchGerarAiAlertas,
  fetchGerarAiCartera,
  fetchGerarAiTesis,
  type GerarAiFetch,
  geraraiClientConfig,
} from '../src/gerarai/client.js';

const BASE = 'https://gerar.example.com';
const LECTURA = 'lectura-'.repeat(5); // 40
const RESUMEN = 'resumen-'.repeat(5); // 40
const LINK = 'link-'.repeat(8); // 40
const NOW_S = 1_700_000_000;
const NOW = NOW_S * 1000;

interface MockOpts {
  enabled?: boolean;
  lecturaSecret?: string | null;
  resumenSecret?: string | null;
  vinculado?: boolean;
}

const PAYLOADS: Record<string, unknown> = {
  '/api/asistenta/tesis': {
    version: 1,
    tesis: [
      {
        id: '42',
        titulo: 'Inditex (ITX)',
        ticker: 'ITX',
        estado: 'published',
        actualizada_en: '2026-12-10T09:00:00+00:00',
        resumen: 'Foso y caja.',
      },
    ],
  },
  '/api/asistenta/cartera': {
    version: 1,
    posiciones: [
      {
        ticker: 'ITX',
        nombre: 'Inditex',
        cantidad: 10,
        valor_eur: 500.5,
        peso_pct: 100,
        tesis_id: '42',
      },
      // Sin valor en EUR: GerarAI no inventa total ni peso.
      { ticker: 'ASTS', nombre: 'AST SpaceMobile', cantidad: 3 },
    ],
    actualizado_en: '2026-12-12T18:00:00+00:00',
  },
  '/api/asistenta/alertas': {
    version: 1,
    alertas: [
      {
        id: '7',
        titulo: 'Tesis rota',
        severidad: 'critical',
        fecha: '2026-12-12T10:00:00+00:00',
        texto: 'Supuesto cambiado.',
      },
    ],
  },
  '/api/asistenta/resumen': {
    version: 1,
    items: [
      { title: 'Tesis rota', kind: 'alerta', note: 'Supuesto cambiado.' },
      { title: 'Inditex (ITX)', kind: 'novedad', note: 'Foso y caja.', ticker: 'ITX' },
    ],
  },
};

/** Mock fiel a #8440: verifica la firma como GerarAI, no como el cliente. */
function mockGerarAi(opts: MockOpts = {}): GerarAiFetch {
  const enabled = opts.enabled ?? true;
  const vinculado = opts.vinculado ?? true;
  return async (url, init) => {
    const path = new URL(url).pathname;
    const reply = (status: number, body: unknown) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    });
    if (!enabled) return reply(404, { detail: 'No encontrado' });
    const secret =
      path === '/api/asistenta/resumen'
        ? 'resumenSecret' in opts
          ? opts.resumenSecret
          : RESUMEN
        : 'lecturaSecret' in opts
          ? opts.lecturaSecret
          : LECTURA;
    if (!secret || secret.length < 32) {
      return reply(503, { detail: 'Lectura de Asistenta sin configurar' });
    }
    const ts = init.headers['x-asistenta-timestamp'] ?? '';
    const sig = init.headers['x-asistenta-signature'] ?? '';
    if (!ts || !sig || Math.abs(NOW_S - Number(ts)) > 120) {
      return reply(401, { detail: 'Firma de lectura caducada' });
    }
    const expected = createHmac('sha256', secret).update(`${ts}.GET.${path}.`).digest('hex');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return reply(401, { detail: 'Firma de lectura no valida' });
    }
    if (!vinculado) {
      return reply(403, { detail: 'Sin chat vinculado confirmado para la lectura' });
    }
    const payload = PAYLOADS[path];
    return payload ? reply(200, payload) : reply(404, { detail: 'No encontrado' });
  };
}

function v2Config() {
  const config = geraraiClientConfig(BASE, LINK, { v2: true, lecturaSecret: LECTURA });
  if (!config) throw new Error('config v2');
  return config;
}

describe('contrato GerarAI #8440 (mock fiel, firma método+ruta)', () => {
  it('flag exacto: solo «1» enciende v2', () => {
    expect(geraraiLecturaV2Enabled({ PA_GERARAI_LECTURA_V2: '1' })).toBe(true);
    expect(geraraiLecturaV2Enabled({ PA_GERARAI_LECTURA_V2: ' 1 ' })).toBe(true);
    for (const v of ['true', 'on', 'sí', 'si', '0', '']) {
      expect(geraraiLecturaV2Enabled({ PA_GERARAI_LECTURA_V2: v })).toBe(false);
    }
    expect(geraraiLecturaV2Enabled({})).toBe(false);
  });

  it('tesis/cartera/alertas con firma v2 y payloads reales de #8440', async () => {
    const fetch = mockGerarAi();
    const input = { config: v2Config(), fetch, nowMs: () => NOW };

    const tesis = await fetchGerarAiTesis(input);
    expect(tesis).toEqual({
      ok: true,
      data: [
        {
          id: '42',
          titulo: 'Inditex (ITX)',
          ticker: 'ITX',
          estado: 'published',
          resumen: 'Foso y caja.',
          actualizadaEn: '2026-12-10T09:00:00+00:00',
        },
      ],
    });

    const cartera = await fetchGerarAiCartera(input);
    if (!cartera.ok) throw new Error('cartera');
    expect(cartera.data.posiciones).toHaveLength(2);
    expect(cartera.data.posiciones[0]).toMatchObject({
      ticker: 'ITX',
      valorEur: 500.5,
      pesoPct: 100,
      tesisId: '42',
    });
    // Sin valor EUR no hay total inventado.
    expect(cartera.data.valorTotalEur).toBeUndefined();
    expect(cartera.data.posiciones[1]?.valorEur).toBeUndefined();

    const alertas = await fetchGerarAiAlertas(input);
    expect(alertas).toEqual({
      ok: true,
      data: [
        {
          id: '7',
          titulo: 'Tesis rota',
          severidad: 'critical',
          texto: 'Supuesto cambiado.',
          fecha: '2026-12-12T10:00:00+00:00',
        },
      ],
    });
  });

  it('resumen firma v2 con SU secreto, no con el de lectura', async () => {
    const items = await fetchGerarAiResumen({
      baseUrl: BASE,
      secret: RESUMEN,
      fetch: mockGerarAi(),
      nowMs: () => NOW,
      v2: true,
    });
    expect(items).toEqual([
      { title: 'Tesis rota', kind: 'alerta', note: 'Supuesto cambiado.' },
      { title: 'Inditex (ITX)', kind: 'novedad', note: 'Foso y caja.', ticker: 'ITX' },
    ]);
    // Con el secreto de lectura, GerarAI rechaza y la sección se omite.
    const warns: string[] = [];
    const mal = await fetchGerarAiResumen({
      baseUrl: BASE,
      secret: LECTURA,
      fetch: mockGerarAi(),
      nowMs: () => NOW,
      v2: true,
      warn: (m) => warns.push(m),
    });
    expect(mal).toEqual([]);
    expect(warns.join(' ')).toMatch(/401/);
  });

  it('una firma capturada de /tesis no vale para /cartera', async () => {
    const ts = String(NOW_S);
    const sigTesis = signGerarAiReadProof(LECTURA, ts, 'GET', '/api/asistenta/tesis');
    const fetch = mockGerarAi();
    const replay = await fetch(`${BASE}/api/asistenta/cartera`, {
      method: 'GET',
      headers: { 'x-asistenta-timestamp': ts, 'x-asistenta-signature': sigTesis },
      redirect: 'error',
      signal: AbortSignal.timeout(1000),
    });
    expect(replay.status).toBe(401);
  });

  it('firma v1 (sin flag) la rechaza GerarAI: no-autorizado', async () => {
    const v1 = geraraiClientConfig(BASE, LECTURA, { v2: false });
    if (!v1) throw new Error('config v1');
    const res = await fetchGerarAiTesis({
      config: v1,
      fetch: mockGerarAi(),
      nowMs: () => NOW,
    });
    expect(res).toEqual({ ok: false, error: 'no-autorizado' });
  });

  it('cada código de #8440 se traduce a su arreglo, sin mezclarlos', async () => {
    const input = { config: v2Config(), nowMs: () => NOW };
    // Flag apagado en GerarAI: 404 aunque la firma sea buena.
    expect(await fetchGerarAiTesis({ ...input, fetch: mockGerarAi({ enabled: false }) })).toEqual({
      ok: false,
      error: 'sin-endpoint',
    });
    // Sin secreto en GerarAI: 503.
    expect(
      await fetchGerarAiTesis({ ...input, fetch: mockGerarAi({ lecturaSecret: null }) }),
    ).toEqual({ ok: false, error: 'sin-configurar-remoto' });
    // Sin chat vinculado confirmado: 403, no es la firma.
    expect(
      await fetchGerarAiCartera({ ...input, fetch: mockGerarAi({ vinculado: false }) }),
    ).toEqual({ ok: false, error: 'sin-vinculo' });
    // Reloj fuera de la ventana de ±120 s: 401.
    expect(
      await fetchGerarAiAlertas({
        config: v2Config(),
        fetch: mockGerarAi(),
        nowMs: () => NOW + 121_000,
      }),
    ).toEqual({ ok: false, error: 'no-autorizado' });
  });

  it('conector opcional: GerarAI caído no lanza ni bloquea, se dice y ya', async () => {
    const caido: GerarAiFetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    expect(await fetchGerarAiTesis({ config: v2Config(), fetch: caido, nowMs: () => NOW })).toEqual(
      { ok: false, error: 'no-llega' },
    );
    const items = await fetchGerarAiResumen({
      baseUrl: BASE,
      secret: RESUMEN,
      fetch: caido,
      nowMs: () => NOW,
      v2: true,
    });
    expect(items).toEqual([]);
  });
});
