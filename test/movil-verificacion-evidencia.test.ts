import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { pasoMovil, unverifiedDone } from '../src/core/hecho.js';
import { encodePng } from '../src/entregables/png.js';
import { type PuenteFetch, PuenteMovil } from '../src/movil/puente.js';
import { GuardiaRunMovil } from '../src/movil/run-guard.js';
import { createMovilControlTool } from '../src/tools/movil-control.js';

const gesto = { plataforma: 'iphone', action: 'tocar', x: 10, y: 20, run_id: 'a' } as const;
const deslizar = { ...gesto, action: 'deslizar', x2: 10, y2: 5 } as const;
const leer = { plataforma: 'iphone', action: 'leer', run_id: 'a', verificacion: 'cambio' } as const;
const step = (action: string, r: unknown) => ({
  tool: 'movil_control',
  action,
  ok: true,
  movil: pasoMovil(action, r),
});

function simular(primeraLectura: Record<string, unknown>) {
  let lecturas = 0;
  let toques = 0;
  const fetcher: PuenteFetch = async (_, init) => {
    const { accion } = JSON.parse(init?.body ?? '{}');
    if (accion === 'tocar' || accion === 'deslizar') toques++;
    const respuesta =
      accion === 'leer' && ++lecturas === 1
        ? primeraLectura
        : { ok: true, entrega: 'hecho', texto: 'Resultado simulado' };
    return { ok: true, status: 200, text: async () => JSON.stringify(respuesta) };
  };
  const puente = new PuenteMovil('http://127.0.0.1', 'prueba', fetcher);
  const guardia = new GuardiaRunMovil();
  const tool = createMovilControlTool(() => puente, { guardia, cuentaAtrasMs: 0 });
  return { tool, guardia, toques: () => toques };
}

it('si falla look se puede verificar el gesto no final sin repetirlo', async () => {
  const { tool, guardia, toques } = simular({ ok: false, entrega: 'desconocido' });
  const entrada = await tool.execute('m', { ...deslizar, look: true });
  const paso = step('deslizar', entrada);
  expect(entrada.details).toMatchObject({ entrega: 'hecho', lecturaFallida: true });
  expect(unverifiedDone('Hecho', [paso])).toContain('pendiente');
  expect(guardia.estado('iphone').needs).toHaveLength(1);
  const bloqueado = await tool.execute('m2', deslizar);
  expect(bloqueado.details).toMatchObject({ entrega: 'no-enviado', duplicada: true });
  const ver = await tool.execute('l', leer);
  expect(unverifiedDone('Hecho', [paso, step('leer', ver)])).toBeNull();
  expect(toques()).toBe(1);
});

it.each([
  { ok: true },
  { ok: true, texto: '   ' },
  { ok: true, texto: 'No hay controles', lectura_disponible: false },
  { ok: true, texto: 'Sin elementos. Prueba pantalla.' },
  { ok: true, texto: 'Sin elementos con texto en pantalla.' },
  { ok: true, texto: 'sin lectura', entrega: 'desconocido' },
  { ok: true, texto: 'fallo', entrega: 'no-enviado' },
])('una respuesta de leer sin evidencia no confirma ni genera vista: %o', async (respuesta) => {
  const { tool, guardia, toques } = simular(respuesta);
  await tool.execute('m', { ...gesto, finalidad: 'confirmar', objetivo: 'prueba' });
  const r = await tool.execute('l', leer);
  expect(r.details).not.toHaveProperty('verificado');
  expect(r.details).not.toHaveProperty('vista');
  expect(guardia.estado('iphone').needs).toHaveLength(1);
  expect((await tool.execute('v', leer)).details).toMatchObject({ verificado: 'a' });
  expect(toques()).toBe(1);
});

it.each(['iphone', 'android'] as const)(
  'en %s un cambio fuera de buscar no verifica; el resultado visible sí',
  async (plataforma) => {
    const { tool, guardia, toques } = simular({ ok: true, texto: 'Otra notificación' });
    const final = { ...gesto, plataforma, finalidad: 'enviar', objetivo: 'prueba' } as const;
    const toque = step('tocar', await tool.execute('m', final));
    const filtro = { ...leer, plataforma, buscar: '  RESULTADO SIMULADO  ' };
    const sinCoincidencia = await tool.execute('l', filtro);
    expect(sinCoincidencia.details).not.toHaveProperty('verificado');
    expect(sinCoincidencia.details).toMatchObject({ problema_lectura: 'sin-coincidencias' });
    expect(sinCoincidencia.content[0]).toMatchObject({
      text: expect.stringContaining('Sin coincidencias'),
    });
    expect(guardia.estado(plataforma).needs.map((r) => r.runId)).toEqual(['a']);
    expect(unverifiedDone('Hecho', [toque, step('leer', sinCoincidencia)])).toContain('pendiente');
    expect((await tool.execute('repetir', final)).details).toMatchObject({ duplicada: true });

    const visible = await tool.execute('ver', filtro);
    expect(visible.details).toMatchObject({ verificado: 'a' });
    expect(guardia.estado(plataforma).needs).toEqual([]);
    expect(toques()).toBe(1);
  },
);

it.each([
  ['iphone', "StaticText, label: 'Cargando…' (sin coordenadas)", undefined, 'vista-en-transicion'],
  [
    'iphone',
    "Application, label: 'Viajes' centro (195, 422)\nStaticText, label: 'Cargando…' (sin coordenadas)",
    'Cargando',
    'vista-en-transicion',
  ],
  ['android', '«Loading...» centro (12, 14)', 'Loading', 'vista-en-transicion'],
  ['android', '«Cargando...» centro (12, 14)', 'Cargando', 'vista-en-transicion'],
  [
    'iphone',
    '«144» centro (11, 12)\nActivityIndicator centro (4, 5)',
    '144',
    'vista-en-transicion',
  ],
  ['iphone', 'Processing…', undefined, 'vista-en-transicion'],
  [
    'iphone',
    "Application, label: 'Viajes' centro (195, 422)\nStaticText, label: 'Otro' centro (144, 116)",
    '144',
    'sin-evidencia',
  ],
  ['android', '«Otro» centro (144, 116) [pulsable]', '144', 'sin-evidencia'],
  ['android', '«Otro» centro (144, 116) [pulsable]', 'pulsable', 'sin-evidencia'],
  ['iphone', "Button, label: 'Otro', id: 'pedido-144', centro (29, 116)", '144', 'sin-evidencia'],
  ['iphone', "Button, id: 'pedido-144', centro (29, 116)", undefined, 'sin-evidencia'],
  [
    'iphone',
    "Application, label: 'Viajes', centro (195, 422)\nButton, label: 'Atrás', centro (20, 32)",
    'Viajes',
    'sin-evidencia',
  ],
  [
    'iphone',
    'OCR local del iPhone. Comprueba la posición antes de tocar.\n«Otro» centro (10, 20)',
    'posición',
    'sin-evidencia',
  ],
  ['android', '«14:44» centro (144, 0)', undefined, 'sin-evidencia'],
  ['android', '«Pedido 1144» centro (10, 32)', '144', 'sin-evidencia'],
  ['iphone', "StaticText, label: '1.144 €', centro (24, 80)", '144', 'sin-evidencia'],
  ['iphone', "StaticText, label: '144 cortado centro (22, 32)", '144', 'lectura-incompleta'],
  ['android', '«144» centro (12,', '144', 'lectura-incompleta'],
] as const)(
  'conserva la lectura de %s sin acreditar el gesto con %s',
  async (plataforma, texto, buscar, motivo) => {
    const { tool, guardia, toques } = simular({ ok: true, texto });
    const toque = step(
      'tocar',
      await tool.execute('m', { ...gesto, plataforma, finalidad: 'enviar' }),
    );
    const lectura = await tool.execute('l', { ...leer, plataforma, buscar });
    expect(lectura.details).not.toHaveProperty('verificado');
    expect(lectura.details).toMatchObject({ problema_lectura: motivo, vista: expect.any(String) });
    expect(lectura.content[0]).toMatchObject({
      text: expect.stringContaining(buscar ?? texto),
    });
    expect(guardia.estado(plataforma).needs).toHaveLength(1);
    expect(unverifiedDone('Hecho', [toque, step('leer', lectura)])).toContain('pendiente');
    expect(toques()).toBe(1);
  },
);

it.each([
  ['iphone', "StaticText, label: '144', centro (22, 32)", '144'],
  ['iphone', "TextField, value: '0' (sin coordenadas)", '0'],
  ['iphone', "Button, label: 'Envío 144', id: 'interno', centro (12, 48)", 'envio 144'],
  [
    'iphone',
    'OCR local del iPhone. Comprueba la posición antes de tocar.\n«144» centro (22, 32)',
    '144',
  ],
  ['android', '«144» centro (22, 32) [pulsable]', '144'],
  ['android', '«Order 144 delivered» centro (22, 32)', 'delivered'],
  ['iphone', "StaticText, label: 'Total 14,40 €', centro (12, 48)", '14,40'],
  ['android', '«Descargando el mapa» centro (22, 32)', 'mapa'],
] as const)(
  'mantiene la cifra o el resultado visible en %s: %s',
  async (plataforma, texto, buscar) => {
    const { tool, guardia, toques } = simular({ ok: true, texto });
    await tool.execute('m', { ...gesto, plataforma, finalidad: 'confirmar' });
    const r = await tool.execute('l', { ...leer, plataforma, buscar });
    expect(r.details).toMatchObject({ verificado: 'a' });
    expect(guardia.estado(plataforma).needs).toEqual([]);
    expect(toques()).toBe(1);
  },
);

it.each([
  { texto: 'Resultado 144', lectura_incompleta: true },
  { texto: 'Resultado 144', lectura_incompleta: 'false' },
  { texto: `Resultado 144\n${'x'.repeat(12_000)}` },
])('una lectura parcial nunca cierra el pendiente (caso %#)', async (respuesta) => {
  const { tool, guardia } = simular({ ok: true, ...respuesta });
  await tool.execute('m', { ...gesto, finalidad: 'enviar' });
  const r = await tool.execute('l', { ...leer, buscar: '144' });
  expect(r.details).toMatchObject({ problema_lectura: 'lectura-incompleta' });
  expect(guardia.estado('iphone').needs).toHaveLength(1);
});

it('una lectura normal no oculta transiciones, recortes ni coincidencias de posición', async () => {
  const texto = '«Cargando…» centro (144, 10)';
  const { tool, toques } = simular({ ok: true, texto, lectura_incompleta: true });
  const r = await tool.execute('m', { plataforma: 'android', action: 'leer', buscar: '144' });
  expect(r.content[0]).toMatchObject({ text: expect.stringContaining(texto) });
  expect(r.details).toMatchObject({ vista: expect.any(String) });
  expect(r.details).not.toHaveProperty('problema_lectura');
  expect(r.details).not.toHaveProperty('verificado');
  expect(toques()).toBe(0);
});

it.each(['desconocido', 'no-enviado'])(
  'una entrega %s contradictoria con ok no permite repetir el toque',
  async (entrega) => {
    let llamadas = 0;
    const bridge = new PuenteMovil('http://127.0.0.1', 'prueba', async () => {
      llamadas++;
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, entrega }) };
    });
    const tool = createMovilControlTool(() => bridge, {
      guardia: new GuardiaRunMovil(),
      cuentaAtrasMs: 0,
    });
    const final = { ...gesto, finalidad: 'confirmar', objetivo: 'prueba' } as const;
    const inicial = await tool.execute('m', final);
    expect(inicial.details).toMatchObject({ entrega: 'desconocido', estado_run: 'needs' });
    const repetir = await tool.execute('m2', { ...final, run_id: 'b' });
    expect(repetir.details).toMatchObject({ entrega: 'no-enviado', duplicada: true });
    expect(llamadas).toBe(1);
  },
);

it.each(['corregir', 'cancelar'])(
  'si se decide %s durante look, se descarta la vista tardía sin repetir el gesto',
  async (via) => {
    const guardia = new GuardiaRunMovil();
    const ctl = new AbortController();
    const llamadas: string[] = [];
    const bridge = new PuenteMovil('http://127.0.0.1', 'prueba', async (_, init) => {
      const { accion } = JSON.parse(init?.body ?? '{}');
      llamadas.push(accion);
      if (accion === 'leer') {
        if (via === 'corregir') guardia.revocarPorCorreccion('iphone');
        else ctl.abort();
      }
      return { ok: true, status: 200, text: async () => '{"ok":true,"texto":"Vista tardía"}' };
    });
    const tool = createMovilControlTool(() => bridge, { guardia });
    const r = await tool.execute('m', { ...deslizar, look: true }, ctl.signal);
    expect(r.details).toMatchObject({
      entrega: 'hecho',
      lecturaFallida: true,
      estado_run: 'needs',
    });
    expect(r.details).not.toHaveProperty('vista');
    expect(llamadas).toEqual(['deslizar', 'leer']);
  },
);

it('frena el toque si una vista antigua solo era un aviso sin controles', async () => {
  const texto = 'Sin elementos. Prueba pantalla.';
  const { tool, toques } = simular({ ok: true, texto });
  const vista = createHash('sha256').update('iphone\0').update(texto).digest('hex').slice(0, 20);
  const r = await tool.execute('m', { ...gesto, vista });
  expect(r.details).toMatchObject({ entrega: 'no-enviado', vistaInvalida: true });
  expect(toques()).toBe(0);
});

const pngBueno = encodePng(1, 1, new Uint8Array([0x3e, 0x8d, 0xaf]));
const base64Bueno = pngBueno.toString('base64');

function puenteConCaptura(captura: unknown) {
  const acciones: string[] = [];
  const guardia = new GuardiaRunMovil();
  const puente = new PuenteMovil('http://127.0.0.1', 'token-de-prueba', async (_, init) => {
    const { accion } = JSON.parse(init?.body ?? '{}');
    acciones.push(accion);
    if (captura === 'puente-no-disponible' && accion === 'pantalla') {
      throw Object.assign(new Error('Puente ficticio desconectado'), { code: 'ECONNREFUSED' });
    }
    const respuesta = {
      ok: true,
      texto: 'Respuesta ficticia',
      ...(accion === 'pantalla' && captura !== undefined ? { imagen_png_base64: captura } : {}),
    };
    return { ok: true, status: 200, text: async () => JSON.stringify(respuesta) };
  });
  const tool = createMovilControlTool(() => puente, { guardia, cuentaAtrasMs: 0 });
  return { acciones, guardia, tool };
}

const resultadoPantalla = { ...leer, action: 'pantalla' } as const;

const corrupto = Buffer.from(pngBueno);
corrupto[41] = (corrupto[41] ?? 0) ^ 1;

it.each([
  ['ausente', undefined, 'sin-captura'],
  ['vacía', '', 'sin-captura'],
  ['texto base64', 'aG9sYQ==', 'captura-invalida'],
  ['base64 no válido', '!!!=', 'captura-invalida'],
  [
    'base64 no canónico',
    `${base64Bueno.slice(0, 20)}    ${base64Bueno.slice(20)}`,
    'captura-invalida',
  ],
  ['solo firma PNG', 'iVBORw0KGgo=', 'captura-invalida'],
  [
    'cabecera e IEND sin datos',
    Buffer.concat([pngBueno.subarray(0, 33), pngBueno.subarray(-12)]).toString('base64'),
    'captura-invalida',
  ],
  ['PNG truncado', pngBueno.subarray(0, -4).toString('base64'), 'captura-invalida'],
  ['CRC de datos incorrecto', corrupto.toString('base64'), 'captura-invalida'],
])('una captura %s no verifica ni reintenta', async (_, captura, problema) => {
  const { acciones, guardia, tool } = puenteConCaptura(captura);
  await tool.execute('m', { ...gesto, finalidad: 'enviar', objetivo: 'prueba local' });
  const antes = acciones.length;
  const r = await tool.execute('v', resultadoPantalla);
  expect(r.details).not.toHaveProperty('verificado');
  expect(r.details).toMatchObject({ problema_lectura: problema });
  expect(r.content.every((c) => c.type !== 'image')).toBe(true);
  expect(guardia.estado('iphone').needs).toHaveLength(1);
  expect(acciones.slice(antes)).toEqual(['pantalla']);
});

it('un PNG estructuralmente válido conserva la lectura y correlación con el run', async () => {
  const { acciones, guardia, tool } = puenteConCaptura(pngBueno.toString('base64'));
  await tool.execute('m', { ...gesto, finalidad: 'enviar', objetivo: 'prueba local' });
  const r = await tool.execute('v', resultadoPantalla);
  expect(r.details).toMatchObject({ entrega: 'hecho', verificado: 'a' });
  expect(r.content).toContainEqual({
    type: 'image',
    mimeType: 'image/png',
    data: pngBueno.toString('base64'),
  });
  expect(guardia.estado('iphone').needs).toEqual([]);
  expect(acciones).toEqual(['tocar', 'pantalla']);
});

it('una captura sin evidencia se distingue de no llegar al puente', async () => {
  const { acciones, tool } = puenteConCaptura('puente-no-disponible');
  const r = await tool.execute('v', resultadoPantalla);
  expect(r.details).toMatchObject({ entrega: 'no-enviado' });
  expect(r.details).not.toHaveProperty('problema_lectura');
  expect(r.details).not.toHaveProperty('verificado');
  expect(r.content[0]).toMatchObject({
    type: 'text',
    text: expect.stringMatching(/puente Stardive no responde/),
  });
  expect(acciones).toEqual(['pantalla']);
});

it('el árbol vacío tiene un problema de evidencia sin certificar ni repetir', async () => {
  const { tool, toques } = simular({ ok: true, texto: 'Sin elementos. Prueba pantalla.' });
  await tool.execute('m', { ...gesto, finalidad: 'enviar', objetivo: 'prueba local' });
  const r = await tool.execute('v', leer);
  expect(r.details).toMatchObject({ problema_lectura: 'sin-controles' });
  expect(r.details).not.toHaveProperty('verificado');
  expect(toques()).toBe(1);
});
