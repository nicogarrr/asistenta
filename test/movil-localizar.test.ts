import { afterEach, expect, it, vi } from 'vitest';
import { pasoMovil } from '../src/core/hecho.js';
import { type PuenteFetch, PuenteMovil } from '../src/movil/puente.js';
import { GuardiaRunMovil } from '../src/movil/run-guard.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';

const consulta = { plataforma: 'iphone', action: 'leer', localizar: 'Estación' } as const;
const propuesta = { unidad: 'puntos', x: 190, y: 316, ancho: 390, alto: 844 };

function banco(
  activar = '1',
  responder: (solicitud: string) => unknown = (solicitud) => ({
    ok: true,
    solicitud,
    propuesta,
  }),
) {
  vi.stubEnv('PA_MOVIL_VISION_LOCAL', activar);
  const guardia = new GuardiaRunMovil();
  const llamadas: Parameters<PuenteFetch>[1][] = [];
  const simular: PuenteFetch = async (_, init) => {
    llamadas.push(init);
    const { solicitud } = JSON.parse(init?.body ?? '{}');
    return { ok: true, status: 200, text: async () => JSON.stringify(responder(solicitud)) };
  };
  const puente = new PuenteMovil('http://127.0.0.1', 'token-de-prueba', simular);
  return { tool: createMovilControlTool(() => puente, { guardia }), llamadas, guardia };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each(['', 'true', '0'])('sin alta explícita (%s) ni esquema ni RPC', async (valor) => {
  const { tool, llamadas } = banco(valor);
  expect(tool.parameters.properties).not.toHaveProperty('localizar');
  expect((await tool.execute('l', consulta)).details).toEqual({ sinPropuesta: true });
  expect(llamadas).toEqual([]);
});

it('solo propone coordenadas: sin gesto, vista, recibo ni verificación', async () => {
  const { tool, llamadas, guardia } = banco('1', (solicitud) => ({
    ok: true,
    solicitud,
    propuesta,
    texto: 'privado',
    imagen_png_base64: 'privado',
  }));
  expect(tool.parameters.properties).toHaveProperty('localizar');
  const run = guardia.intentar({
    recurso: 'iphone',
    accion: 'tocar',
    finalidad: 'enviar',
    runId: 'previo',
  });
  expect(run.tipo).toBe('ok');
  guardia.completar('previo', 'hecho');
  const antes = guardia.estado('iphone');
  expect(antes.needs).toHaveLength(1);
  const r = await tool.execute('l', consulta);
  expect(r.details).toEqual({ propuesta: { unidad: 'puntos', x: 190, y: 316 } });
  expect(JSON.stringify(r)).not.toMatch(/privado|token-de-prueba|Estación/);
  expect(pasoMovil('leer', r)).toBeUndefined();
  expect(guardia.estado('iphone')).toEqual(antes);
  expect(llamadas).toHaveLength(1);
  expect(llamadas[0]?.headers).not.toHaveProperty('X-Stardive-Confirmado');
  expect(llamadas[0]?.redirect).toBe('error');
  expect(JSON.parse(llamadas[0]?.body ?? '{}')).toEqual({
    plataforma: 'iphone',
    accion: 'localizar',
    nombre: 'Estación',
    solicitud: expect.stringMatching(/^[a-f0-9]{32}$/),
  });
});

it('no combina localización con un gesto, filtro, corrección o acuse', async () => {
  const { tool, llamadas, guardia } = banco();
  for (const extra of [
    { action: 'tocar', x: 1, y: 1 },
    { action: 'pantalla' },
    { plataforma: 'android' },
    { correccion: true },
    { verificacion: 'cambio' },
    { run_id: 'p' },
    { buscar: 'Estación' },
    { localizar: '' },
    { localizar: '123456' },
    { localizar: 'A\nB' },
    { localizar: 'a'.repeat(81) },
  ] as const) {
    const r = await tool.execute('l', { ...consulta, ...extra });
    expect(r.details).toEqual({ sinPropuesta: true });
  }
  expect(guardia.epocaActual('iphone')).toBe(0);
  expect(llamadas).toEqual([]);
});

it('sin retroceder a leer, pantalla ni tocar ante un puente antiguo o una respuesta ajena', async () => {
  for (const cambio of [
    { ok: false },
    { entrega: 'hecho' },
    { solicitud: 'anterior' },
    { propuesta: undefined, texto: 'privado' },
    { propuesta: null },
    { propuesta: { ...propuesta, unidad: 'pixeles' } },
    { propuesta: { ...propuesta, x: 390 } },
    { propuesta: { ...propuesta, y: 1.5 } },
  ]) {
    const { tool, llamadas } = banco('1', (solicitud) => ({
      ok: true,
      solicitud,
      propuesta,
      ...cambio,
    }));
    const r = await tool.execute('l', consulta);
    expect(r.details).toEqual({ sinPropuesta: true });
    expect(JSON.stringify(r)).not.toContain('privado');
    expect(llamadas).toHaveLength(1);
  }
});

it.each(['corrección', 'cancelación', 'gesto', 'android', 'tiempo'])(
  'vigencia durante el RPC: %s',
  async (evento) => {
    const abort = new AbortController();
    const reloj = vi.spyOn(performance, 'now').mockReturnValue(0);
    const { tool, guardia, llamadas } = banco('1', (solicitud) => {
      if (evento === 'corrección') guardia.revocarPorCorreccion('iphone');
      if (evento === 'cancelación') abort.abort();
      if (evento === 'tiempo') reloj.mockReturnValue(12_001);
      if (evento === 'gesto' || evento === 'android') {
        const recurso = evento === 'android' ? 'android' : 'iphone';
        guardia.intentar({ recurso, accion: 'inicio', runId: 'otro' });
        guardia.completar('otro', 'hecho');
      }
      return { ok: true, solicitud, propuesta };
    });
    const r = await tool.execute('l', consulta, abort.signal);
    expect(llamadas).toHaveLength(1);
    if (evento === 'android') expect(r.details).toHaveProperty('propuesta');
    else expect(r.details).toEqual({ sinPropuesta: true });
  },
);

it('si ya hay un gesto no se inicia ni se encola la localización', async () => {
  const { tool, guardia, llamadas } = banco();
  guardia.intentar({ recurso: 'iphone', accion: 'inicio', runId: 'en-curso' });
  expect((await tool.execute('l', consulta)).details).toEqual({ sinPropuesta: true });
  guardia.completar('en-curso', 'hecho');
  expect(llamadas).toEqual([]);
});
